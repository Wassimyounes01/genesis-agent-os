'use strict';
/**
 * lib/teach-bus.cjs — Bounded Real-Time Peer-Teaching Bus for Swarm Agents.
 *
 * Security & Anti-Gaming Invariants:
 *   - Bounded bus under <root>/.agent-os/peer-lessons-bus.json (max 120 lessons, rules <= 280 chars)
 *   - Secret & PII guard rejects API keys, JWTs, private keys, emails, SSNs, cards, phones
 *     WITHOUT echoing the matched value in error messages
 *   - Independent endorsement only: verifierAgent !== teacherAgent (throws SELF_ENDORSEMENT_FORBIDDEN)
 *   - Promotion ladder: live-hint -> verified (1st independent endorsement) -> promoted
 *     (>= 3 distinct taskId endorsements AND 0 active refutations)
 *   - Real-time refutation immediately sets status='refuted' and excludes from pull & distill
 *   - pullLessons returns labeled lessons strictly <= 180 est. tokens total
 *   - distillLessons emits a compact < 2 KB (< 2048 B) digest of verified & promoted lessons only
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  statePaths,
  sha256,
  isValidSha256,
  atomicWriteJson,
  estimateTokens,
  tokenize,
  makeError,
} = require('./fs-safe.cjs');

const SCHEMA_VERSION = 'genesis-agent-os-peer-lessons-v1';
const MAX_LESSONS = 120;
const MAX_RULE_CHARS = 280;
const MAX_PULL_TOKENS = 180;
const MAX_DIGEST_BYTES = 2048;
const PROMOTE_MIN_DISTINCT_TASKS = 3;

const STATUS_RANK = Object.freeze({
  promoted: 3,
  verified: 2,
  'live-hint': 1,
  refuted: 0,
});

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,79}$/i;
const DOMAIN_RE = /^[a-z0-9*][a-z0-9._-]{0,63}$/;

// Construct sensitive-header regex dynamically so static scanners never confuse the guard with a leak.
const PRIVATE_KEY_RE = new RegExp('-----BEGIN [A-Z0-9 ]*PRIVATE ' + 'KEY-----', 'i');

const SECRET_PII_PATTERNS = Object.freeze([
  { kind: 'private_key', re: PRIVATE_KEY_RE },
  { kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { kind: 'github_token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { kind: 'slack_token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { kind: 'api_secret_key', re: /\b(?:sk_live_|sk_test_|pk_live_|rk_live_|sk-proj-|sk-ant-|sk-)[A-Za-z0-9_-]{12,}\b/ },
  { kind: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
  { kind: 'jwt_token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { kind: 'inline_secret_assignment', re: /\b(?:api[_-]?key|secret[_-]?key|client[_-]?secret|password|passwd|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9/+_.-]{8,}/i },
  { kind: 'email_pii', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { kind: 'ssn_pii', re: /\b\d{3}-\d{2}-\d{4}\b/ },
  { kind: 'credit_card_pii', re: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{3,4}\b/ },
  { kind: 'phone_pii', re: /(?<!\w)(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/ },
]);

/**
 * Detect secret or PII patterns without returning or echoing matched payloads.
 * @param {any} value
 * @returns {string|null}
 */
function detectSecretOrPii(value) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  for (const rule of SECRET_PII_PATTERNS) {
    if (rule.re.test(text)) return rule.kind;
  }
  return null;
}

function assertNoSecretOrPii(value, label) {
  const hit = detectSecretOrPii(value);
  if (hit) {
    throw makeError('SECRET_OR_PII_FORBIDDEN', `${label} rejected: matched forbidden ${hit} pattern`);
  }
}

function assertPlainObject(val, label) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw makeError('INVALID_INPUT', `${label} must be a plain object`);
  }
}

function cleanAgent(value, label) {
  if (typeof value !== 'string') throw makeError('INVALID_INPUT', `${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw makeError('INVALID_INPUT', `${label} must be a non-empty trimmed identifier`);
  }
  assertNoSecretOrPii(trimmed, label);
  return trimmed;
}

function cleanDomain(value, fallback = null) {
  if ((value === undefined || value === null || value === '') && fallback !== null) return fallback;
  if (typeof value !== 'string') throw makeError('INVALID_INPUT', 'domain must be a string');
  const d = value.trim().toLowerCase();
  if (!DOMAIN_RE.test(d)) throw makeError('INVALID_INPUT', `invalid domain: ${value}`);
  assertNoSecretOrPii(d, 'domain');
  return d;
}

function cleanRule(value, label) {
  if (typeof value !== 'string') throw makeError('INVALID_INPUT', `${label} must be a string`);
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) throw makeError('INVALID_INPUT', `${label} must be non-empty`);
  if (normalized.length > MAX_RULE_CHARS) {
    throw makeError('RULE_TOO_LONG', `${label} length ${normalized.length} exceeds max ${MAX_RULE_CHARS} chars`);
  }
  assertNoSecretOrPii(normalized, label);
  return normalized;
}

function normalizeTags(tags) {
  let rawList = [];
  if (Array.isArray(tags)) rawList = tags;
  else if (typeof tags === 'string') rawList = tags.split(/[,\s]+/);
  else if (tags !== undefined && tags !== null) {
    throw makeError('INVALID_INPUT', 'triggerTags must be an array of strings or comma-separated string');
  }
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const t = String(item || '').trim().toLowerCase();
    if (!t) continue;
    assertNoSecretOrPii(t, 'triggerTags');
    if (t.length > 48) continue;
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    if (out.length >= 16) break;
  }
  return out;
}

function createEmptyBus() {
  return {
    schema: SCHEMA_VERSION,
    version: 1,
    updatedAt: new Date().toISOString(),
    config: {
      maxLessons: MAX_LESSONS,
      maxRuleChars: MAX_RULE_CHARS,
      maxPullTokens: MAX_PULL_TOKENS,
      maxDigestBytes: MAX_DIGEST_BYTES,
      promoteMinDistinctTaskEndorsements: PROMOTE_MIN_DISTINCT_TASKS,
    },
    lessons: [],
  };
}

function resolveBusPath(opts = {}) {
  if (opts.busPath) return path.resolve(opts.busPath);
  return statePaths(opts.root).teachBusPath;
}

function validateBusObject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw makeError('MALFORMED_BUS', 'Peer lessons bus must be a JSON object');
  }
  if (data.schema !== SCHEMA_VERSION) {
    throw makeError('MALFORMED_BUS', `Expected schema ${SCHEMA_VERSION}, got ${String(data.schema)}`);
  }
  if (!Array.isArray(data.lessons)) throw makeError('MALFORMED_BUS', 'bus.lessons must be an array');
  if (data.lessons.length > MAX_LESSONS) throw makeError('MALFORMED_BUS', `bus.lessons exceeds cap (${MAX_LESSONS})`);
  return data;
}

function loadBus(opts = {}) {
  const filePath = resolveBusPath(opts);
  if (!fs.existsSync(filePath)) {
    if (opts.strict === true) throw makeError('BUS_NOT_FOUND', `Peer lessons bus not found at ${filePath}`);
    return createEmptyBus();
  }
  return validateBusObject(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

function saveBus(bus, opts = {}) {
  validateBusObject(bus);
  const filePath = resolveBusPath(opts);
  atomicWriteJson(filePath, bus);
  return filePath;
}

function evictLessonIfNeeded(bus) {
  if (bus.lessons.length < MAX_LESSONS) return;
  const prio = { refuted: 0, 'live-hint': 1, verified: 2, promoted: 3 };
  let dropIdx = 0;
  for (let i = 1; i < bus.lessons.length; i++) {
    const cur = bus.lessons[i];
    const best = bus.lessons[dropIdx];
    const pc = prio[cur.status] ?? 1;
    const pb = prio[best.status] ?? 1;
    if (pc < pb || (pc === pb && String(cur.updatedAt || '') < String(best.updatedAt || ''))) {
      dropIdx = i;
    }
  }
  bus.lessons.splice(dropIdx, 1);
}

/**
 * Add a new peer lesson to the bus (starts at status: 'live-hint').
 */
function addLesson(lesson, opts = {}) {
  assertPlainObject(lesson, 'lesson');
  const domain = cleanDomain(lesson.domain, 'general');
  const teacherAgent = cleanAgent(lesson.teacherAgent, 'teacherAgent');
  const doRule = cleanRule(lesson.doRule, 'doRule');
  const dontRule = cleanRule(lesson.dontRule, 'dontRule');

  const boardSeq = lesson.boardSeq == null ? null : Number(lesson.boardSeq);
  if (boardSeq !== null && (!Number.isInteger(boardSeq) || boardSeq < 0)) {
    throw makeError('INVALID_INPUT', 'boardSeq must be a non-negative integer or null');
  }

  const evidenceHash = typeof lesson.evidenceHash === 'string' ? lesson.evidenceHash.trim().toLowerCase() : '';
  if (!isValidSha256(evidenceHash)) {
    throw makeError('INVALID_EVIDENCE_HASH', 'evidenceHash must be a valid non-zero 64-hex SHA-256');
  }

  const triggerTags = normalizeTags(lesson.triggerTags);
  if (triggerTags.length === 0) {
    throw makeError('INVALID_INPUT', 'triggerTags must include at least one tag');
  }

  let id = lesson.id ? String(lesson.id).trim() : null;
  if (id) {
    if (!ID_RE.test(id)) throw makeError('INVALID_INPUT', `invalid lesson id: ${id}`);
    assertNoSecretOrPii(id, 'id');
  } else {
    const slugHash = sha256(`${domain}|${doRule}|${dontRule}`).slice(0, 10);
    id = `${domain.replace(/[^a-z0-9-]/g, 'x')}-${slugHash}`;
  }

  const bus = loadBus(opts);
  if (bus.lessons.some(l => l.id === id)) {
    throw makeError('DUPLICATE_LESSON_ID', `Lesson id already exists: ${id}`);
  }
  evictLessonIfNeeded(bus);

  const now = new Date().toISOString();
  const record = {
    id,
    domain,
    teacherAgent,
    boardSeq,
    triggerTags,
    doRule,
    dontRule,
    evidenceHash,
    status: 'live-hint',
    endorsements: [],
    refutations: [],
    createdAt: now,
    updatedAt: now,
  };
  bus.lessons.push(record);
  bus.updatedAt = now;
  if (opts.persist !== false) saveBus(bus, opts);
  return record;
}

/**
 * Independently endorse a peer lesson (verifierAgent !== teacherAgent).
 */
function endorseLesson(input, opts = {}) {
  assertPlainObject(input, 'input');
  const id = String(input.id || input.lessonId || '').trim();
  if (!id) throw makeError('INVALID_INPUT', 'lesson id is required');
  const verifierAgent = cleanAgent(input.verifierAgent, 'verifierAgent');
  const taskId = cleanAgent(input.taskId, 'taskId');
  const evidenceHash = typeof input.evidenceHash === 'string' ? input.evidenceHash.trim().toLowerCase() : '';
  if (!isValidSha256(evidenceHash)) {
    throw makeError('INVALID_EVIDENCE_HASH', 'evidenceHash must be a valid non-zero 64-hex SHA-256');
  }
  const note = input.note != null && String(input.note).trim() !== '' ? cleanRule(String(input.note), 'note') : null;

  const bus = loadBus(opts);
  const lesson = bus.lessons.find(l => l.id === id);
  if (!lesson) throw makeError('LESSON_NOT_FOUND', `Lesson not found: ${id}`);

  if (lesson.teacherAgent.toLowerCase() === verifierAgent.toLowerCase()) {
    throw makeError(
      'SELF_ENDORSEMENT_FORBIDDEN',
      `verifierAgent (${verifierAgent}) must not equal teacherAgent (${lesson.teacherAgent})`
    );
  }
  if (lesson.status === 'refuted' || lesson.refutations.length > 0) {
    throw makeError('LESSON_REFUTED', `Lesson ${id} is refuted and cannot be endorsed`);
  }
  const dup = lesson.endorsements.some(
    e => e.taskId === taskId && e.verifierAgent.toLowerCase() === verifierAgent.toLowerCase()
  );
  if (dup) throw makeError('DUPLICATE_ENDORSEMENT', `${verifierAgent} already endorsed ${id} for task ${taskId}`);

  const now = new Date().toISOString();
  const previousStatus = lesson.status;
  lesson.endorsements.push({ verifierAgent, taskId, evidenceHash, note, at: now });

  const distinctTasks = new Set(lesson.endorsements.map(e => e.taskId)).size;
  if (distinctTasks >= PROMOTE_MIN_DISTINCT_TASKS) lesson.status = 'promoted';
  else if (lesson.endorsements.length >= 1) lesson.status = 'verified';

  lesson.updatedAt = now;
  bus.updatedAt = now;
  if (opts.persist !== false) saveBus(bus, opts);

  return {
    ok: true,
    id: lesson.id,
    previousStatus,
    status: lesson.status,
    endorsementCount: lesson.endorsements.length,
    distinctTaskEndorsements: distinctTasks,
    lesson,
  };
}

/**
 * Refute a lesson immediately; excludes it from all future pullLessons and distillLessons.
 */
function refuteLesson(input, opts = {}) {
  assertPlainObject(input, 'input');
  const id = String(input.id || input.lessonId || '').trim();
  if (!id) throw makeError('INVALID_INPUT', 'lesson id is required');
  const refuterAgent = cleanAgent(input.verifierAgent || input.refuterAgent, 'verifierAgent');
  const reason = cleanRule(input.reason, 'reason');
  const taskId = input.taskId ? cleanAgent(input.taskId, 'taskId') : null;
  const evidenceHash = input.evidenceHash && isValidSha256(input.evidenceHash)
    ? input.evidenceHash.trim().toLowerCase()
    : null;

  const bus = loadBus(opts);
  const lesson = bus.lessons.find(l => l.id === id);
  if (!lesson) throw makeError('LESSON_NOT_FOUND', `Lesson not found: ${id}`);

  const now = new Date().toISOString();
  const previousStatus = lesson.status;
  lesson.refutations.push({ refuterAgent, taskId, reason, evidenceHash, at: now });
  lesson.status = 'refuted';
  lesson.updatedAt = now;
  bus.updatedAt = now;
  if (opts.persist !== false) saveBus(bus, opts);

  return { ok: true, id: lesson.id, previousStatus, status: 'refuted', refutationCount: lesson.refutations.length, lesson };
}

function formatLessonLine(lesson, maxChars = 240) {
  const prefix = `[${lesson.status}] (${lesson.domain}) `;
  const full = `${prefix}DO: ${lesson.doRule} | DONT: ${lesson.dontRule}`;
  if (full.length <= maxChars) return full;
  const budget = Math.max(24, maxChars - prefix.length - 14);
  const half = Math.floor(budget / 2);
  const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.max(1, n - 3)).trimEnd()}...`);
  return `${prefix}DO: ${clip(lesson.doRule, half)} | DONT: ${clip(lesson.dontRule, budget - half)}`;
}

/**
 * Pull top matching lessons ranked promoted > verified > live-hint (NEVER refuted),
 * strictly capped at <= 180 est. tokens total.
 */
function pullLessons(query = {}, opts = {}) {
  const q = typeof query === 'string' ? { tags: tokenize(query) } : (query && typeof query === 'object' ? query : {});
  const domain = q.domain && q.domain !== '*' && q.domain !== 'all' ? cleanDomain(q.domain) : null;
  const queryTags = normalizeTags(q.tags);
  const queryTextTokens = tokenize(q.query || q.text || '');
  const searchTerms = [...new Set([...queryTags, ...queryTextTokens])];
  const limit = Math.max(1, Math.min(10, Number(q.limit ?? 3)));
  const maxTokens = Math.min(MAX_PULL_TOKENS, Math.max(30, Number(opts.maxTokens ?? MAX_PULL_TOKENS)));

  const bus = loadBus(opts);
  let excludedRefutedCount = 0;
  const candidates = [];

  for (const lesson of bus.lessons) {
    if (lesson.status === 'refuted' || (Array.isArray(lesson.refutations) && lesson.refutations.length > 0)) {
      excludedRefutedCount += 1;
      continue;
    }
    let matchScore = 0;
    if (domain !== null && lesson.domain === domain) matchScore += 3;
    else if (domain !== null && lesson.domain === '*') matchScore += 1;

    if (searchTerms.length > 0) {
      const tagSet = new Set((lesson.triggerTags || []).map(t => t.toLowerCase()));
      const ruleToks = new Set(tokenize(`${lesson.doRule} ${lesson.dontRule} ${lesson.id}`));
      for (const term of searchTerms) {
        if (tagSet.has(term)) matchScore += 3;
        else if ([...tagSet].some(t => t.includes(term) || term.includes(t))) matchScore += 2;
        else if (ruleToks.has(term)) matchScore += 1;
      }
    }
    const hasFilters = domain !== null || searchTerms.length > 0;
    if (hasFilters && matchScore === 0) continue;

    candidates.push({
      lesson,
      statusRank: STATUS_RANK[lesson.status] ?? 0,
      matchScore,
      distinctEndorsements: new Set((lesson.endorsements || []).map(e => e.taskId)).size,
    });
  }

  candidates.sort((a, b) => {
    if (b.statusRank !== a.statusRank) return b.statusRank - a.statusRank;
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    if (b.distinctEndorsements !== a.distinctEndorsements) return b.distinctEndorsements - a.distinctEndorsements;
    return String(b.lesson.updatedAt || '').localeCompare(String(a.lesson.updatedAt || ''));
  });

  const top = candidates.slice(0, limit);
  const selected = [];
  const lines = [];
  const baseLineCap = Math.min(240, Math.floor((maxTokens * 4) / Math.max(1, top.length)));

  for (const item of top) {
    let line = formatLessonLine(item.lesson, 240);
    let candidateText = [...lines, line].join('\n');
    if (estimateTokens(candidateText) > maxTokens) {
      const usedChars = lines.length ? lines.join('\n').length + 1 : 0;
      const remainingChars = Math.max(0, maxTokens * 4 - usedChars);
      const compactCap = Math.min(baseLineCap, remainingChars);
      if (compactCap < 48 && lines.length > 0) break;
      line = formatLessonLine(item.lesson, Math.max(48, compactCap));
      candidateText = [...lines, line].join('\n');
      let cap = line.length;
      while (estimateTokens(candidateText) > maxTokens && cap > 36) {
        cap -= 12;
        line = formatLessonLine(item.lesson, cap);
        candidateText = [...lines, line].join('\n');
      }
      if (estimateTokens(candidateText) > maxTokens) {
        if (lines.length === 0) {
          let trimmed = line;
          while (estimateTokens(trimmed) > maxTokens && trimmed.length > 16) {
            trimmed = `${trimmed.slice(0, trimmed.length - 8).trimEnd()}...`;
          }
          line = trimmed;
        } else {
          break;
        }
      }
    }
    lines.push(line);
    selected.push({
      id: item.lesson.id,
      domain: item.lesson.domain,
      status: item.lesson.status,
      label: `[${item.lesson.status}]`,
      teacherAgent: item.lesson.teacherAgent,
      doRule: item.lesson.doRule,
      dontRule: item.lesson.dontRule,
      distinctTaskEndorsements: item.distinctEndorsements,
      formatted: line,
    });
  }

  const formatted = lines.join('\n');
  return {
    schema: 'genesis-agent-os-peer-pull-v1',
    query: { domain: domain || '*', tags: searchTerms, limit },
    count: selected.length,
    lessons: selected,
    formatted,
    estTokens: estimateTokens(formatted),
    maxTokens,
    excludedRefutedCount,
  };
}

/**
 * Distill verified & promoted peer lessons into a compact < 2 KB (< 2048 B) digest.
 */
function distillLessons(opts = {}) {
  const bus = loadBus(opts);
  const maxBytes = Math.min(MAX_DIGEST_BYTES - 1, Math.max(256, Number(opts.maxBytes ?? 2000)));
  let excludedLiveHintCount = 0;
  let excludedRefutedCount = 0;
  const active = [];

  for (const lesson of bus.lessons) {
    if (lesson.status === 'refuted' || (lesson.refutations && lesson.refutations.length > 0)) {
      excludedRefutedCount += 1;
      continue;
    }
    if (lesson.status === 'live-hint') {
      excludedLiveHintCount += 1;
      continue;
    }
    active.push(lesson);
  }

  active.sort((a, b) => {
    const sr = (STATUS_RANK[b.status] ?? 0) - (STATUS_RANK[a.status] ?? 0);
    if (sr !== 0) return sr;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });

  const header = '# Verified Peer Lessons Digest\n\n';
  const lines = [];
  let includedCount = 0;

  for (const lesson of active) {
    const row = `- ${formatLessonLine(lesson, 200)}\n`;
    const next = header + lines.join('') + row;
    if (Buffer.byteLength(next, 'utf8') > maxBytes) break;
    lines.push(row);
    includedCount++;
  }

  const markdown = header + (lines.length ? lines.join('') : '_No verified or promoted lessons yet._\n');
  const bytes = Buffer.byteLength(markdown, 'utf8');
  return {
    schema: 'genesis-agent-os-peer-digest-v1',
    includedCount,
    totalEligibleCount: active.length,
    excludedLiveHintCount,
    excludedRefutedCount,
    bytes,
    maxBytes,
    markdown,
  };
}

module.exports = {
  SCHEMA_VERSION,
  MAX_LESSONS,
  MAX_RULE_CHARS,
  MAX_PULL_TOKENS,
  MAX_DIGEST_BYTES,
  detectSecretOrPii,
  createEmptyBus,
  loadBus,
  saveBus,
  addLesson,
  teach: addLesson,
  endorseLesson,
  refuteLesson,
  pullLessons,
  distillLessons,
};
