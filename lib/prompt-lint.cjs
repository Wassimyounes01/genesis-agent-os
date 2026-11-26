'use strict';
/**
 * lib/prompt-lint.cjs — Non-Vacuous 8-Gate Prompt, Link, Density & Freshness Linter.
 *
 * Enforces 8 non-vacuous gates on standard/full Genesis prompts (and proportional micro checks):
 *   G1 ground_truth              — Measured Baseline section with concrete numeric denominators
 *   G2 reuse_receipt             — Checked index/router receipt (CAPABILITY-INDEX / route / index)
 *   G3 boundaries_and_invariants — Paired Good (Invariant) + Bad (Counterexample) + quoted loophole tell
 *   G4 unasked_tasks             — >= minUnasked unique rows with concrete file paths, zero scaffold boilerplate
 *   G5 orchestration_packets     — Disjoint parallel Owned Files, <=4 native slots, independent verifier, Re-plan if
 *   G6 acceptance_and_rollback   — Executable verification commands + rollback/restore contract
 *   G7 density_and_links         — Tiered byte/line/density caps, 100% resolved backtick paths & markdown links, zero TODO/TBD
 *   G8 policy_freshness          — Blocks unannotated model-floor downgrades (flash/flash_lite/sonnet/haiku)
 *
 * Exit codes: 0 = PASS, 1 = FAIL (gate findings), 2 = CANNOT CONCLUDE (empty/unreadable/0 mechanisms checked).
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  resolveRoot,
  toPosix,
  measureDensity,
} = require('./fs-safe.cjs');

const EXT_LIST = 'jsonl|json|cjs|mjs|mts|js|ts|tsx|jsx|ps1|py|sh|bat|cmd|md|mdc|flag|yaml|yml|toml|html|css';
const PATH_TOKEN_RE = new RegExp(
  `((?:[A-Za-z]:[\\\\/])?[A-Za-z0-9_.\\-/\\\\*]+\\.(?:${EXT_LIST}))(?=$|[#\\s\`"',;:)\\]])(?:#[^\\s\`]*)?`,
  'gi'
);
const FRAMEWORK_PROPER_NOUN_RE = /^(?:next|node|react|vue|three|express|d3|chart|vite|electron|nuxt|svelte|angular|ember|alpine|solid|discord|socket|mermaid|prism|pdf|lodash|axios|cheerio|puppeteer|playwright)\.js$/i;
const TEMPLATE_PATH_RE = /(?:YYYY|MM-DD|<[^>]+>|\{[^}]+\}|example\.|your-|placeholder)/i;

const TIER_LIMITS = Object.freeze({
  micro: Object.freeze({ maxBytes: 3072, maxNormLines: 75, maxDensityRatio: 2.6 }),
  standard: Object.freeze({ maxBytes: 24000, maxNormLines: 380, maxDensityRatio: 2.6 }),
  full: Object.freeze({ maxBytes: 42000, maxNormLines: 600, maxDensityRatio: 3.2 }),
});

const HISTORICAL_BANNER_RE = /\b(?:HISTORICAL|SUPERSEDED|ARCHIVED?\s+RECORD)\b/i;
const EXEMPT_CONTEXT_RE = /\b(?:supersed(?:e|ed|es|ing)|legacy|stale|drift|violation|violations|forbidden|block(?:ed|s|ing)?|reject(?:ed|s|ing)?|disabled|defect|defects|replaces?|replaced|audit|historical|deprecated|flag(?:s|ged|ging)?|bad\s*\(counterexample\)|counterexample|never\s+(?:downgrade|silently)|do\s+not\s+(?:use|downgrade|pin)|anti-pattern|detect(?:s|ed|ing)?|without\s+explicit)\b/i;

const DRIFT_RULES = Object.freeze([
  { id: 'model-floor-downgrade', re: /\bmodel\s*:\s*["']?(?:sonnet|haiku|flash|flash_lite|gpt-3\.5)["']?\b/i, msg: 'Agent/worker model floor downgrade violates High/Pro floor' },
  { id: 'subagent-flash-downgrade', re: /\bModel\s*:\s*["'](?:flash|flash_lite|haiku|sonnet)["']/i, msg: 'Subagent invocation downgrades below High/Pro floor' },
  { id: 'prescriptive-cheap-downgrade', re: /\b(?:route\s+all\s+\w+\s+to|downgrade\s+to)\s+(?:flash|flash_lite|haiku|sonnet|gpt-3\.5)\b/i, msg: 'Unannotated directive downgrading below High/Pro floor' },
]);

function stripFencedCodeBlocks(text) {
  return String(text || '').replace(/^```[^\n]*\r?\n[\s\S]*?^```\s*$/gm, '');
}

/**
 * Split markdown into heading sections (`##` and `###`).
 */
function splitSections(text) {
  const lines = String(text || '').split(/\r?\n/);
  const sections = [];
  let cur = { heading: '(preamble)', level: 0, lines: [] };
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,4})\s+(.+)$/.exec(line);
    if (m) {
      sections.push({ heading: cur.heading, level: cur.level, body: cur.lines.join('\n') });
      cur = { heading: m[2].trim(), level: m[1].length, lines: [] };
    } else {
      cur.lines.push(line);
    }
  }
  sections.push({ heading: cur.heading, level: cur.level, body: cur.lines.join('\n') });
  return sections;
}

/**
 * Parse markdown pipe tables inside a section body (skipping header and divider rows).
 */
function parseTableRows(body) {
  const rows = [];
  const lines = String(body || '').split(/\r?\n/);
  let inTable = false;
  let sawDivider = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('|') || !line.endsWith('|')) {
      inTable = false;
      sawDivider = false;
      continue;
    }
    const cols = line.slice(1, -1).split('|').map(c => c.trim());
    if (!inTable) {
      inTable = true;
      sawDivider = false;
      continue; // header row
    }
    if (!sawDivider && cols.every(c => /^:?-{2,}:?$/.test(c))) {
      sawDivider = true;
      continue;
    }
    rows.push(cols);
  }
  return rows;
}

/**
 * Extract concrete file/path citations from inline backticks outside fenced code blocks.
 */
function extractBacktickPaths(text) {
  const concrete = new Set();
  const templates = new Set();
  const noFences = stripFencedCodeBlocks(text);

  for (const spanMatch of noFences.matchAll(/`([^`\r\n]+)`/g)) {
    const rawSpan = spanMatch[1].trim();
    if (!rawSpan || /^https?:\/\//i.test(rawSpan)) continue;
    const cleanedSpan = rawSpan.replace(/\{[^}]+\}[\\/][A-Za-z0-9_.\-/\\]+/g, (m) => {
      templates.add(m);
      return ' ';
    });
    for (const tokenMatch of cleanedSpan.matchAll(PATH_TOKEN_RE)) {
      const candidate = tokenMatch[1].trim().replace(/^['"(]+|['"),;:]+$/g, '');
      if (!candidate || candidate.includes('://')) continue;
      if (candidate.startsWith('/') && !candidate.startsWith('//')) continue;
      if (/^(?:\.[A-Za-z0-9]+)+$/.test(candidate)) continue;
      if (FRAMEWORK_PROPER_NOUN_RE.test(path.basename(candidate))) continue;
      if (TEMPLATE_PATH_RE.test(candidate)) {
        templates.add(candidate);
        continue;
      }
      if (/[\[\]{}()+^$?<>|"]/.test(candidate)) continue;
      concrete.add(candidate);
    }
  }
  return { concrete: [...concrete].sort(), templates: [...templates].sort() };
}

/**
 * Extract markdown links `[label](href)` outside fenced code blocks.
 */
function extractMarkdownLinks(text) {
  const relative = [];
  const fileUris = [];
  const lines = String(text || '').split(/\r?\n/);
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const unbackticked = line.replace(/`[^`]*`/g, '');
    for (const m of unbackticked.matchAll(/!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const label = m[1];
      const href = m[2].trim();
      if (!href || href.startsWith('#') || /^(?:https?|mailto|tel|data):/i.test(href)) continue;
      if (/^file:\/\//i.test(href)) {
        fileUris.push({ href, line: i + 1 });
        continue;
      }
      const target = decodeURIComponent(href.split('#')[0].split('?')[0]);
      if (!target) continue;
      relative.push({ label, href, target, line: i + 1 });
    }
  }
  return { relative, fileUris };
}

function matchGlobInDir(absPattern) {
  const dir = path.dirname(absPattern);
  const base = path.basename(absPattern);
  const regex = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
  try {
    const entries = fs.readdirSync(dir);
    const hit = entries.find(name => regex.test(name));
    return hit ? path.join(dir, hit) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a cited path relative to doc home directory or target workspace root.
 */
function resolveDocPath(rawRel, homeDir, wsRoot) {
  const norm = toPosix(rawRel).replace(/^\.\//, '');
  if (!norm) return null;
  const bases = [
    homeDir,
    wsRoot,
    path.join(wsRoot, 'lib'),
    path.join(wsRoot, 'src'),
    path.join(wsRoot, 'scripts'),
    path.join(wsRoot, 'bin'),
    path.join(wsRoot, 'docs'),
    path.join(wsRoot, 'tests'),
    path.join(wsRoot, 'templates'),
    path.join(wsRoot, '.agent-os'),
    path.join(wsRoot, '.agents/skills'),
    path.join(wsRoot, '.claude/skills'),
    path.join(wsRoot, '.claude/agents'),
  ].filter(Boolean);

  const seen = new Set();
  for (const base of bases) {
    const abs = path.resolve(base, norm);
    const key = abs.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (norm.includes('*')) {
      const hit = matchGlobInDir(abs);
      if (hit) return hit;
    } else if (fs.existsSync(abs)) {
      return abs;
    }
  }
  return null;
}

/**
 * Check policy freshness (G8) across prescriptive lines.
 */
function checkPolicyFreshness(text) {
  const lines = String(text || '').split(/\r?\n/);
  const head = lines.slice(0, 15).join('\n');
  if (HISTORICAL_BANNER_RE.test(head)) return { skippedHistorical: true, hits: [] };

  const hits = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (EXEMPT_CONTEXT_RE.test(line)) continue;
    for (const rule of DRIFT_RULES) {
      const m = rule.re.exec(line);
      if (m) hits.push({ line: i + 1, rule: rule.id, match: m[0], message: rule.msg });
    }
  }
  return { skippedHistorical: false, hits };
}

/**
 * Lint a markdown prompt file or text against all 8 non-vacuous gates (or micro contract).
 * @param {string} docPath
 * @param {string} text
 * @param {{ root?: string, minUnasked?: number, tier?: 'micro'|'standard'|'full' }} [options]
 */
function lintPrompt(docPath, text, options = {}) {
  const wsRoot = resolveRoot(options.root);
  const minUnasked = Number.isFinite(options.minUnasked) ? options.minUnasked : 5;
  const detectedTier = /\btier\s*:\s*(micro|standard|full)\b/i.exec(String(text || '').slice(0, 1200))?.[1]?.toLowerCase();
  const tierName = options.tier || detectedTier || 'standard';
  const limits = TIER_LIMITS[tierName] || TIER_LIMITS.standard;
  const metrics = measureDensity(text);

  if (typeof text !== 'string' || !text.trim()) {
    return {
      code: 2,
      ok: false,
      msg: `CANNOT CONCLUDE ${path.basename(docPath || 'prompt')}: empty or unreadable prompt`,
      tier: tierName,
      gates: {},
      passedGates: 0,
      totalGates: tierName === 'micro' ? 4 : 8,
      findings: ['Empty or missing prompt document'],
      mechanisms: { extracted: 0, resolved: 0, missing: [], templatesSkipped: 0 },
      links: { checked: 0, broken: [], fileUris: [] },
      drift: { skippedHistorical: false, hits: [] },
      metrics,
    };
  }

  const homeDir = docPath ? path.dirname(path.resolve(wsRoot, docPath)) : wsRoot;
  const backticks = extractBacktickPaths(text);
  const links = extractMarkdownLinks(text);
  const totalMechanisms = backticks.concrete.length + links.relative.length;

  if (totalMechanisms === 0) {
    return {
      code: 2,
      ok: false,
      msg: `CANNOT CONCLUDE ${path.basename(docPath || 'prompt')}: 0 extractable mechanisms or links (vacuous check refused)`,
      tier: tierName,
      gates: {},
      passedGates: 0,
      totalGates: tierName === 'micro' ? 4 : 8,
      findings: ['0 extractable concrete paths or relative links; vacuous check refused.'],
      mechanisms: { extracted: 0, resolved: 0, missing: [], templatesSkipped: backticks.templates.length },
      links: { checked: 0, broken: [], fileUris: links.fileUris },
      drift: { skippedHistorical: false, hits: [] },
      metrics,
    };
  }

  const missingMechs = [];
  for (const m of backticks.concrete) {
    if (!resolveDocPath(m, homeDir, wsRoot)) missingMechs.push(m);
  }
  const brokenLinks = [];
  for (const lnk of links.relative) {
    const abs = path.resolve(homeDir, lnk.target);
    if (!fs.existsSync(abs)) brokenLinks.push({ line: lnk.line, href: lnk.href, resolved: abs });
  }

  const cleanForTodo = stripFencedCodeBlocks(text).replace(/`[^`]+`/g, '');
  const todoHits = cleanForTodo.match(/\b(?:TODO|TBD|FIXME)\b/g) || [];
  const drift = checkPolicyFreshness(text);

  const overBytes = metrics.bytes > limits.maxBytes;
  const overNorm = metrics.normalizedLines > limits.maxNormLines;
  const overDensity = metrics.rawLines >= 40 && metrics.densityRatio > limits.maxDensityRatio;

  // Proportional Micro Tier (<= 3 KB solo micro-contract)
  if (tierName === 'micro') {
    const findings = [];
    const hasExecCmd = /\b(?:node|python|npm|npx|pytest|bash|sh|genesis-agent-os)\s+[^\n`]+|\.(?:cjs|mjs|js|ts|py|sh)\b/i.test(text);
    const hasRollback = /\b(?:rollback|restore|revert|non-destructive|backup)\w*\b/i.test(text);
    const g6 = hasExecCmd && hasRollback;
    const g7 = !overBytes && !overNorm && !overDensity && missingMechs.length === 0 && brokenLinks.length === 0 && links.fileUris.length === 0 && todoHits.length === 0;
    const g8 = drift.hits.length === 0;
    const noSwarmBloat = !/PKT-A|Five Preregistered Unasked Tasks/i.test(text);

    if (!g6) findings.push('G6 (acceptance_and_rollback): micro-contract missing verification command or rollback note.');
    if (overBytes) findings.push(`G7 (density): ${metrics.bytes}B exceeds micro ceiling (${limits.maxBytes}B).`);
    if (missingMechs.length) findings.push(`G7 (dead_paths): ${missingMechs.length} unresolved path(s): ${missingMechs.join(', ')}`);
    if (brokenLinks.length) findings.push(`G7 (broken_links): ${brokenLinks.length} broken link(s).`);
    if (todoHits.length) findings.push(`G7 (placeholders): forbidden markers (${todoHits.join(', ')}).`);
    if (!g8) findings.push(`G8 (policy_freshness): ${drift.hits.length} model-floor drift hit(s).`);
    if (!noSwarmBloat) findings.push('Micro contract must not embed heavy multi-worker swarm packet boilerplate.');

    const gates = {
      micro_scope_no_bloat: noSwarmBloat,
      acceptance_and_rollback: g6,
      density_and_links: g7,
      policy_freshness: g8,
    };
    const passedCount = Object.values(gates).filter(Boolean).length;
    const passed = findings.length === 0;
    return {
      code: passed ? 0 : 1,
      ok: passed,
      msg: passed
        ? `PASS ${path.basename(docPath || 'prompt')}: 4/4 micro gates (${metrics.bytes}B), ${backticks.concrete.length}/${backticks.concrete.length} paths resolve.`
        : `FAIL ${path.basename(docPath || 'prompt')}: ${passedCount}/4 micro gates passed, ${findings.length} finding(s).`,
      tier: tierName,
      gates,
      passedGates: passedCount,
      totalGates: 4,
      findings,
      unaskedTaskCount: 0,
      packetCount: 0,
      ownershipCollisions: [],
      mechanisms: {
        extracted: backticks.concrete.length,
        resolved: backticks.concrete.length - missingMechs.length,
        missing: missingMechs,
        templatesSkipped: backticks.templates.length,
      },
      links: { checked: links.relative.length, broken: brokenLinks, fileUris: links.fileUris },
      drift,
      metrics,
    };
  }

  // Standard / Full 8-Gate Evaluation
  const sections = splitSections(text);
  const findings = [];

  // G1: Ground Truth / Measured Baseline with numeric denominators
  const gtSections = sections.filter(s => /(ground\s+truth|baseline|measured)/i.test(s.heading));
  const gtHasMetric = gtSections.some(s =>
    /\b\d[\d,]*(?:\.\d+)?\s*(?:files?|dirs?|directories|lines?|bytes?|KB|MB|tokens?|prompts?|skills?|agents?|rules?|tests?|scripts?|checks?|%|ms|docs?|packages?)\b/i.test(s.body) &&
    (parseTableRows(s.body).length > 0 || (s.body.match(/\b\d[\d,]*/g) || []).length >= 3)
  );
  const g1 = gtSections.length > 0 && gtHasMetric;
  if (!g1) findings.push('G1 (ground_truth): missing Ground Truth / Measured Baseline section with concrete numeric denominators.');

  // G2: Reuse Receipt citing capability discovery / index / router
  const reuseSections = sections.filter(s => /reuse/i.test(s.heading));
  const g2 = reuseSections.some(s =>
    /(capability-index|CAPABILITY-INDEX\.md|instant-router|genesis-agent-os\s+(?:index|route)|\.agent-os\/|index\s+--write|route\s+)/i.test(s.body)
  );
  if (!g2) findings.push('G2 (reuse_receipt): missing Reuse Receipt referencing checked workspace index/router receipts.');

  // G3: Boundaries + Paired Good/Bad + Quoted Loophole/Self-Observation Tell
  const boundSections = sections.filter(s => /(boundar|safety|invariant|counterexample)/i.test(s.heading));
  const boundBody = boundSections.map(s => s.body).join('\n');
  const hasPairedGood = /\*\*Good\b|\bGood\s*\(Invariant\)|\bInvariant\s*:/i.test(boundBody);
  const hasPairedBad = /\*\*Bad\b|\bBad\s*\(Counterexample\)|\bCounterexample\s*:/i.test(boundBody);
  const hasLoopholeOrTell = /["“][^"”\n]{12,}["”]/.test(boundBody) &&
    /\b(?:loophole|excuse|reframing|rationaliz\w*|self-observation|tell|evade|stop\s+signal|refuse\s+signal)\b/i.test(boundBody);
  const g3 = boundSections.length > 0 && hasPairedGood && hasPairedBad && hasLoopholeOrTell;
  if (!g3) {
    const reasons = [];
    if (boundSections.length === 0) reasons.push('no Boundaries/Safety/Invariant heading');
    if (!hasPairedGood || !hasPairedBad) reasons.push('missing paired Good (Invariant) and Bad (Counterexample)');
    if (!hasLoopholeOrTell) reasons.push('missing quoted loophole excuse or self-observation tell');
    findings.push(`G3 (boundaries_and_invariants): ${reasons.join('; ')}.`);
  }

  // G4: Unasked Tasks (>= minUnasked unique rows with concrete file path and verification check)
  const unaskedSections = sections.filter(s => /unasked/i.test(s.heading));
  const unaskedRows = unaskedSections.flatMap(s => parseTableRows(s.body));
  const boilerplateHits = [];
  const seenTaskKeys = new Set();
  const duplicateRows = [];
  const concretePathRe = new RegExp(`[A-Za-z0-9_.\\-/\\\\]+\\.(?:${EXT_LIST})\\b`, 'i');
  const validUnaskedRows = [];

  for (const cols of unaskedRows) {
    const joined = cols.join(' ');
    if (/Preregistered Unasked Task \d+|Concrete failure-mode fix or automated guard/i.test(joined)) {
      boilerplateHits.push(cols[1] || joined.slice(0, 40));
      continue;
    }
    const ownedCol = cols.length >= 4 ? cols[3] : joined;
    const hasConcretePath = concretePathRe.test(ownedCol);
    const hasVerifyCol = cols.length >= 5 ? cols[4].trim().length >= 8 : (cols.length >= 4 && cols[cols.length - 1].trim().length >= 8);
    const taskKey = (cols[1] || cols[0] || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (taskKey && seenTaskKeys.has(taskKey)) {
      duplicateRows.push(taskKey);
      continue;
    }
    if (taskKey) seenTaskKeys.add(taskKey);
    if (cols.length >= 4 && hasConcretePath && hasVerifyCol) validUnaskedRows.push(cols);
  }
  const g4 = validUnaskedRows.length >= minUnasked && boilerplateHits.length === 0 && duplicateRows.length === 0;
  if (!g4) {
    const details = [`${validUnaskedRows.length}/${minUnasked} valid concrete rows`];
    if (boilerplateHits.length) details.push(`scaffold boilerplate rejected (${boilerplateHits.length})`);
    if (duplicateRows.length) details.push(`duplicate rows (${duplicateRows.join(', ')})`);
    findings.push(`G4 (unasked_tasks): ${details.join('; ')}.`);
  }

  // G5: Orchestration Packets (disjoint Owned Files, independent verifier, Re-plan if, slot cap)
  const pktSections = sections.filter(s => /(packet|orchestrat|blueprint|execution)/i.test(s.heading));
  const pktBody = pktSections.map(s => s.body).join('\n');
  const pktRows = pktSections.flatMap(s => parseTableRows(s.body)).filter(cols => /PKT-/i.test(cols[0] || ''));
  const hasVerifierPacket = pktRows.some(cols => /independent_review|verifier|auditor|review/i.test(cols.slice(1, 3).join(' ')));
  const hasReplanTrigger = /(re-?plan if|stop condition)/i.test(pktBody);
  const hasAuthorNeVerifier = /(?:author\s*!=\s*(?:verifier|grader|reviewer)|independent\s+(?:review|verifier|auditor))/i.test(pktBody);

  const writeOwners = new Map();
  const ownershipCollisions = [];
  for (const cols of pktRows) {
    const pktId = (cols[0] || '').replace(/\*/g, '').trim();
    const roleText = `${cols[1] || ''} ${(cols[2] || '').replace(/author\s*!=\s*(?:verifier|grader|reviewer)/gi, '')}`;
    const isReadOnly = /\b(?:independent_review|read[- ]only|verifier|auditor|discovery)\b/i.test(roleText) &&
      !/\b(?:author|implement|write|code|build)\b/i.test(roleText);
    if (isReadOnly) continue;
    const ownedCell = cols[3] || '';
    const waveMatch = /\bwave\s*(\d+)\b/i.exec(cols.join(' '));
    const wave = waveMatch ? waveMatch[1] : 'default';
    for (const pm of ownedCell.matchAll(PATH_TOKEN_RE)) {
      const f = toPosix(pm[1]).toLowerCase();
      if (TEMPLATE_PATH_RE.test(f) || f.includes('*')) continue;
      const key = `${wave}::${f}`;
      if (writeOwners.has(key) && writeOwners.get(key) !== pktId) {
        ownershipCollisions.push(`${f} claimed by ${writeOwners.get(key)} and ${pktId}`);
      } else {
        writeOwners.set(key, pktId);
      }
    }
  }
  const slotViolation = /\b(?:[5-9]|[1-9]\d+)\s+(?:concurrent\s+|parallel\s+)?native\s+(?:slots?|agents?|workers?)\b/i.test(pktBody);
  const g5 = pktRows.length >= 2 && hasVerifierPacket && hasReplanTrigger && hasAuthorNeVerifier && ownershipCollisions.length === 0 && !slotViolation;
  if (!g5) {
    const reasons = [];
    if (pktRows.length < 2) reasons.push(`only ${pktRows.length} PKT-* rows (need >=2)`);
    if (!hasVerifierPacket) reasons.push('missing independent verifier/review packet');
    if (!hasReplanTrigger) reasons.push('missing Re-plan if / stop condition');
    if (!hasAuthorNeVerifier) reasons.push('missing author != verifier separation');
    if (ownershipCollisions.length) reasons.push(`parallel Owned Files collision: ${ownershipCollisions.join('; ')}`);
    if (slotViolation) reasons.push('exceeds 4 native slot cap');
    findings.push(`G5 (orchestration_packets): ${reasons.join('; ')}.`);
  }

  // G6: Acceptance Commands & Rollback Contract
  const accSections = sections.filter(s => /(acceptance|verification|rollback|restor|runbook)/i.test(s.heading));
  const accText = accSections.map(s => s.body).join('\n');
  const hasExecCmd = /\b(?:node|python|npm|npx|pytest|bash|sh|genesis-agent-os)\s+[^\n`]+|\.(?:cjs|mjs|js|ts|py|sh)\b/i.test(accText);
  const hasRollback = /\b(?:rollback|restore|revert|non-destructive|backup)\w*\b/i.test(accText);
  const g6 = accSections.length > 0 && hasExecCmd && hasRollback;
  if (!g6) findings.push('G6 (acceptance_and_rollback): missing executable verification commands or Rollback/Restore contract inside Acceptance section.');

  // G7: Density, Links, Dead Paths & No Placeholders
  const g7 = !overBytes && !overNorm && !overDensity && missingMechs.length === 0 && brokenLinks.length === 0 && links.fileUris.length === 0 && todoHits.length === 0;
  if (!g7) {
    if (overBytes) findings.push(`G7 (density): ${metrics.bytes}B exceeds ${tierName} ceiling (${limits.maxBytes}B).`);
    if (overNorm) findings.push(`G7 (density): ${metrics.normalizedLines} norm100 lines exceeds ${tierName} ceiling (${limits.maxNormLines}).`);
    if (overDensity) findings.push(`G7 (density): wall-of-text density ratio ${metrics.densityRatio} > ${limits.maxDensityRatio}.`);
    if (missingMechs.length) findings.push(`G7 (dead_paths): ${missingMechs.length}/${backticks.concrete.length} unresolved path(s): ${missingMechs.slice(0, 8).join(', ')}`);
    if (brokenLinks.length) findings.push(`G7 (broken_links): ${brokenLinks.length}/${links.relative.length} broken link(s): ${brokenLinks.slice(0, 6).map(b => `L${b.line}:${b.href}`).join(', ')}`);
    if (links.fileUris.length) findings.push(`G7 (file_uri): ${links.fileUris.length} non-portable file:/// link(s).`);
    if (todoHits.length) findings.push(`G7 (placeholders): forbidden unfinished markers (${todoHits.join(', ')}).`);
  }

  // G8: Policy Freshness
  const g8 = drift.hits.length === 0;
  if (!g8) {
    findings.push(`G8 (policy_freshness): ${drift.hits.length} model-floor drift hit(s): ${drift.hits.slice(0, 6).map(h => `L${h.line}:${h.rule}`).join(', ')}`);
  }

  const gates = {
    ground_truth: g1,
    reuse_receipt: g2,
    boundaries_and_invariants: g3,
    unasked_tasks: g4,
    orchestration_packets: g5,
    acceptance_and_rollback: g6,
    density_and_links: g7,
    policy_freshness: g8,
  };
  const passedCount = Object.values(gates).filter(Boolean).length;
  const passed = findings.length === 0;

  return {
    code: passed ? 0 : 1,
    ok: passed,
    msg: passed
      ? `PASS ${path.basename(docPath || 'prompt')}: 8/8 gates (${tierName}), ${backticks.concrete.length}/${backticks.concrete.length} paths + ${links.relative.length}/${links.relative.length} links resolve, ${validUnaskedRows.length} unasked tasks, ${pktRows.length} packets.`
      : `FAIL ${path.basename(docPath || 'prompt')}: ${passedCount}/8 gates passed, ${findings.length} finding(s).`,
    tier: tierName,
    gates,
    passedGates: passedCount,
    totalGates: 8,
    findings,
    unaskedTaskCount: validUnaskedRows.length,
    packetCount: pktRows.length,
    ownershipCollisions,
    mechanisms: {
      extracted: backticks.concrete.length,
      resolved: backticks.concrete.length - missingMechs.length,
      missing: missingMechs,
      templatesSkipped: backticks.templates.length,
    },
    links: { checked: links.relative.length, broken: brokenLinks, fileUris: links.fileUris },
    drift,
    metrics,
  };
}

function lintPromptFile(filePath, options = {}) {
  const wsRoot = resolveRoot(options.root);
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(wsRoot, filePath);
  if (!fs.existsSync(abs)) {
    return {
      code: 2,
      ok: false,
      msg: `CANNOT CONCLUDE ${filePath}: file not found`,
      findings: [`File not found: ${filePath}`],
      gates: {},
      passedGates: 0,
      totalGates: 8,
    };
  }
  const text = fs.readFileSync(abs, 'utf8');
  return lintPrompt(abs, text, { ...options, root: wsRoot });
}

module.exports = {
  TIER_LIMITS,
  splitSections,
  parseTableRows,
  extractBacktickPaths,
  extractMarkdownLinks,
  resolveDocPath,
  checkPolicyFreshness,
  lintPrompt,
  lintPromptFile,
};
