'use strict';
/**
 * lib/rl-engine.cjs — Deterministic Anti-Gaming RL Reward Engine & Policy Store.
 *
 * Computes bounded rewards R(tau) in [-1.0, +1.0] with hard anti-gaming gates:
 *   1. Self-grading rejection: authorAgent === verifierAgent throws SELF_GRADING_FORBIDDEN.
 *   2. Verification gate: verified !== true OR requiredChecksPassed < requiredChecksTotal (or total <= 0)
 *      caps positive quality credit at 0 (status: 'unverified' or 'failed').
 *   3. Evidence gate: valid non-zero 64-hex SHA-256 evidenceHash required for positive credit
 *      (with optional live file verification on disk).
 *   4. 7 explicit waste penalties for unproductive agent churn.
 *
 * Maintains bounded <root>/.agent-os/rl-policy-store.json (max 200 utilities, max 100 episodes)
 * with EMA reward (alpha = 0.35), UCB1 exploration (c = 0.4), 3-distinct-task promotion lifecycle,
 * and automatic demotion (rollback) on regression.
 *
 * Scope honesty: workflow/routing utility reinforcement only (never modifies LLM weights).
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  statePaths,
  sha256,
  isValidSha256,
  atomicWriteJson,
  makeError,
} = require('./fs-safe.cjs');

const SCHEMA_VERSION = 'genesis-agent-os-rl-store-v1';
const MAX_UTILITIES = 200;
const MAX_EPISODES = 100;
const EMA_ALPHA = 0.35;
const UCB_EXPLORATION_C = 0.4;
const PROMOTE_MIN_DISTINCT_TASKS = 3;
const PROMOTE_MIN_AVG_REWARD = 0.55;
const DEMOTE_AVG_REWARD_THRESHOLD = 0.2;
const DEMOTE_CONSECUTIVE_FAILURES = 2;

const WASTE_PENALTIES = Object.freeze({
  repeated_read: 0.06,
  broad_disk_scan: 0.15,
  unused_loaded_skill: 0.05,
  redundant_search: 0.06,
  over_budget_context: 0.10,
  idle_worker_churn: 0.08,
  verifier_bounce: 0.08,
});

const WASTE_REMEDIATIONS = Object.freeze({
  repeated_read: 'Read target ranges once and reuse cached excerpts within the task.',
  broad_disk_scan: 'Query .agent-os/capability-index.json via route instead of recursive full-tree scans.',
  unused_loaded_skill: 'Use progressive disclosure; load only routed top-3 SKILL.md entries.',
  redundant_search: 'Batch independent search queries in parallel and reuse prior hits.',
  over_budget_context: 'Keep read shortlists <= 6 files and compact from cached evidence by 75% budget.',
  idle_worker_churn: 'Wait asynchronously instead of polling loops and spawn workers only for parallel slices.',
  verifier_bounce: 'Run local syntax and unit test checks before handing off to an independent verifier.',
});

const IDENTIFIER_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/i;

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function assertPlainObject(val, label) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw makeError('INVALID_INPUT', `${label} must be a plain object`);
  }
}

function cleanAgent(value, label, required = true) {
  if (value === undefined || value === null || value === '') {
    if (!required) return null;
    throw makeError('INVALID_INPUT', `${label} must be a non-empty string`);
  }
  if (typeof value !== 'string') throw makeError('INVALID_INPUT', `${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw makeError('INVALID_INPUT', `${label} must be a valid trimmed identifier`);
  }
  return trimmed;
}

function cleanId(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER_RE.test(value.trim())) {
    throw makeError('INVALID_INPUT', `${label} must be a valid identifier (alphanumeric, . _ : / -)`);
  }
  return value.trim();
}

function cleanDomain(value, fallback = 'general') {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') throw makeError('INVALID_INPUT', 'domain must be a string');
  const d = value.trim().toLowerCase();
  if (!/^[a-z0-9*][a-z0-9._-]{0,63}$/.test(d)) {
    throw makeError('INVALID_INPUT', `invalid domain: ${value}`);
  }
  return d;
}

function emptyWasteTallies() {
  const out = {};
  for (const k of Object.keys(WASTE_PENALTIES)) out[k] = 0;
  return out;
}

function normalizeWasteEvents(wasteEvents) {
  const breakdown = {};
  let totalPenalty = 0;
  let totalEvents = 0;
  if (wasteEvents === undefined || wasteEvents === null) {
    return { breakdown, totalPenalty: 0, totalEvents: 0 };
  }
  const addWaste = (type, count) => {
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(WASTE_PENALTIES, type)) {
      throw makeError('UNKNOWN_WASTE_EVENT', `Unknown waste event type: ${String(type)}`);
    }
    const n = count === undefined ? 1 : Number(count);
    if (!Number.isInteger(n) || n < 0 || n > 1000) {
      throw makeError('INVALID_INPUT', `Waste count for ${type} must be an integer in [0, 1000]`);
    }
    if (n === 0) return;
    breakdown[type] = (breakdown[type] || 0) + n;
    totalEvents += n;
    totalPenalty += WASTE_PENALTIES[type] * n;
  };

  if (Array.isArray(wasteEvents)) {
    for (const item of wasteEvents) {
      if (typeof item === 'string') addWaste(item.trim(), 1);
      else if (item && typeof item === 'object' && !Array.isArray(item)) {
        addWaste(String(item.type || '').trim(), item.count === undefined ? 1 : item.count);
      } else {
        throw makeError('INVALID_INPUT', 'Each wasteEvents item must be a string or { type, count }');
      }
    }
  } else if (typeof wasteEvents === 'object') {
    for (const [k, v] of Object.entries(wasteEvents)) addWaste(k.trim(), v);
  } else {
    throw makeError('INVALID_INPUT', 'wasteEvents must be an array or plain object');
  }
  return { breakdown, totalPenalty: round6(totalPenalty), totalEvents };
}

/**
 * Compute deterministic anti-gaming reward R(tau) in [-1.0, +1.0].
 */
function computeReward(input) {
  assertPlainObject(input, 'input');

  const authorAgent = cleanAgent(input.authorAgent, 'authorAgent', true);
  const verifierAgent = cleanAgent(input.verifierAgent, 'verifierAgent', false);

  // Hard Gate 1: Self-grading forbidden
  if (verifierAgent !== null && authorAgent.toLowerCase() === verifierAgent.toLowerCase()) {
    throw makeError(
      'SELF_GRADING_FORBIDDEN',
      `authorAgent (${authorAgent}) must not equal verifierAgent (${verifierAgent})`
    );
  }

  const verified = input.verified === true;
  if (verified && verifierAgent === null) {
    throw makeError('VERIFIER_REQUIRED', 'verifierAgent is required when verified === true');
  }

  const requiredChecksTotal = Number(input.requiredChecksTotal ?? 0);
  const requiredChecksPassed = Number(input.requiredChecksPassed ?? 0);
  if (!Number.isInteger(requiredChecksTotal) || requiredChecksTotal < 0) {
    throw makeError('INVALID_INPUT', 'requiredChecksTotal must be a non-negative integer');
  }
  if (!Number.isInteger(requiredChecksPassed) || requiredChecksPassed < 0 || requiredChecksPassed > requiredChecksTotal) {
    throw makeError('INVALID_INPUT', 'requiredChecksPassed must be an integer in [0, requiredChecksTotal]');
  }

  const rawFloorMargin = input.floorMarginNorm == null ? 0 : Number(input.floorMarginNorm);
  if (!Number.isFinite(rawFloorMargin)) throw makeError('INVALID_INPUT', 'floorMarginNorm must be finite');
  const floorMarginNorm = round6(clamp(rawFloorMargin, -1, 1));

  const errorsCount = input.errorsCount == null ? 0 : Number(input.errorsCount);
  if (!Number.isFinite(errorsCount) || errorsCount < 0) {
    throw makeError('INVALID_INPUT', 'errorsCount must be a non-negative finite number');
  }

  const waste = normalizeWasteEvents(input.wasteEvents);
  const evidenceHash = typeof input.evidenceHash === 'string' ? input.evidenceHash.trim().toLowerCase() : null;
  const hasValidEvidence = isValidSha256(evidenceHash);

  const passRatio = requiredChecksTotal > 0 ? round6(clamp(requiredChecksPassed / requiredChecksTotal, 0, 1)) : 0;
  const passCredit = round6(0.65 * passRatio);
  const floorCredit = round6(0.15 * floorMarginNorm);
  const rawQualityCredit = round6(passCredit + floorCredit);
  const errorPenalty = round6(0.15 * Math.min(1, errorsCount / 3));
  const wastePenalty = waste.totalPenalty;
  const rawReward = round6(clamp(rawQualityCredit - errorPenalty - wastePenalty, -1, 1));

  const gateReasons = [];
  let status = 'verified';
  let positiveCreditCapped = false;

  if (!verified) {
    status = 'unverified';
    positiveCreditCapped = true;
    gateReasons.push('UNVERIFIED_OUTCOME');
  }
  if (requiredChecksTotal <= 0 || requiredChecksPassed < requiredChecksTotal) {
    status = verified ? 'failed' : 'unverified';
    positiveCreditCapped = true;
    gateReasons.push('REQUIRED_CHECKS_INCOMPLETE');
  }
  if (!hasValidEvidence) {
    if (status === 'verified') status = 'unverified';
    positiveCreditCapped = true;
    gateReasons.push('MISSING_OR_INVALID_EVIDENCE_SHA256');
  }

  if (input.evidencePath && input.verifyEvidenceFile === true) {
    const resolved = path.resolve(input.evidencePath);
    if (!fs.existsSync(resolved)) {
      if (status === 'verified') status = 'unverified';
      positiveCreditCapped = true;
      gateReasons.push('EVIDENCE_FILE_MISSING');
    } else {
      const actualHash = sha256(fs.readFileSync(resolved));
      if (!evidenceHash || actualHash !== evidenceHash) {
        if (status === 'verified') status = 'unverified';
        positiveCreditCapped = true;
        gateReasons.push('EVIDENCE_SHA256_MISMATCH');
      }
    }
  }

  const effectiveQualityCredit = positiveCreditCapped ? Math.min(0, rawQualityCredit) : rawQualityCredit;
  let reward = round6(clamp(effectiveQualityCredit - errorPenalty - wastePenalty, -1, 1));
  if (positiveCreditCapped && reward > 0) reward = 0;

  return {
    reward,
    rawReward,
    status,
    positiveCreditCapped,
    gateReasons,
    components: {
      passRatio,
      passCredit,
      floorMarginNorm,
      floorCredit,
      rawQualityCredit,
      qualityCredit: round6(effectiveQualityCredit),
      errorsCount,
      errorPenalty,
      wastePenalty,
      wasteEventsCount: waste.totalEvents,
      wasteBreakdown: waste.breakdown,
    },
    evidenceHash: hasValidEvidence ? evidenceHash : null,
    authorAgent,
    verifierAgent,
  };
}

function createEmptyStore() {
  return {
    schema: SCHEMA_VERSION,
    version: 1,
    updatedAt: new Date().toISOString(),
    scopeNote: 'Workflow and routing utility reinforcement only; does not modify model weights.',
    config: {
      emaAlpha: EMA_ALPHA,
      ucbExplorationC: UCB_EXPLORATION_C,
      maxUtilities: MAX_UTILITIES,
      maxEpisodes: MAX_EPISODES,
      promoteMinDistinctVerifiedTasks: PROMOTE_MIN_DISTINCT_TASKS,
      promoteMinAvgReward: PROMOTE_MIN_AVG_REWARD,
      demoteAvgRewardThreshold: DEMOTE_AVG_REWARD_THRESHOLD,
      demoteConsecutiveFailures: DEMOTE_CONSECUTIVE_FAILURES,
    },
    totals: {
      episodesRecorded: 0,
      verifiedEpisodes: 0,
      failedEpisodes: 0,
      unverifiedEpisodes: 0,
    },
    wasteTallies: emptyWasteTallies(),
    utilities: {},
    episodes: [],
  };
}

function resolveStorePath(opts = {}) {
  if (opts.storePath) return path.resolve(opts.storePath);
  return statePaths(opts.root).rlStorePath;
}

function validateStoreObject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw makeError('MALFORMED_STORE', 'RL policy store must be a JSON object');
  }
  if (data.schema !== SCHEMA_VERSION) {
    throw makeError('MALFORMED_STORE', `Expected schema ${SCHEMA_VERSION}, got ${String(data.schema)}`);
  }
  if (!data.utilities || typeof data.utilities !== 'object' || Array.isArray(data.utilities)) {
    throw makeError('MALFORMED_STORE', 'store.utilities must be a plain object');
  }
  if (!Array.isArray(data.episodes)) {
    throw makeError('MALFORMED_STORE', 'store.episodes must be an array');
  }
  if (Object.keys(data.utilities).length > MAX_UTILITIES) {
    throw makeError('MALFORMED_STORE', `store.utilities exceeds cap (${MAX_UTILITIES})`);
  }
  if (data.episodes.length > MAX_EPISODES) {
    throw makeError('MALFORMED_STORE', `store.episodes exceeds cap (${MAX_EPISODES})`);
  }
  return data;
}

function loadStore(opts = {}) {
  const filePath = resolveStorePath(opts);
  if (!fs.existsSync(filePath)) {
    if (opts.strict === true) throw makeError('STORE_NOT_FOUND', `RL policy store not found at ${filePath}`);
    return createEmptyStore();
  }
  return validateStoreObject(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

function saveStore(store, opts = {}) {
  validateStoreObject(store);
  const filePath = resolveStorePath(opts);
  atomicWriteJson(filePath, store);
  return filePath;
}

function evictUtilityIfNeeded(store, incomingId) {
  const ids = Object.keys(store.utilities);
  if (ids.includes(incomingId) || ids.length < MAX_UTILITIES) return;
  const prio = { demoted: 0, candidate: 1, active: 2 };
  ids.sort((a, b) => {
    const ua = store.utilities[a];
    const ub = store.utilities[b];
    const sp = (prio[ua.status] ?? 1) - (prio[ub.status] ?? 1);
    if (sp !== 0) return sp;
    if (ua.pulls !== ub.pulls) return ua.pulls - ub.pulls;
    return String(ua.updatedAt || '').localeCompare(String(ub.updatedAt || ''));
  });
  delete store.utilities[ids[0]];
}

function computeUcbScore(utility, totalPulls) {
  const pulls = Math.max(1, Number(utility.pulls || 0));
  const n = Math.max(2, Number(totalPulls || 0) + 1);
  const explorationBonus = round6(UCB_EXPLORATION_C * Math.sqrt(Math.log(n) / pulls));
  return {
    explorationBonus,
    ucbScore: round6(Number(utility.emaReward || 0) + explorationBonus),
  };
}

/**
 * Record an outcome episode, enforce anti-gaming gates, update EMA/UCB1/waste tallies,
 * and evaluate 3-distinct-task promotion or automatic demotion.
 */
function recordOutcome(input, opts = {}) {
  assertPlainObject(input, 'input');
  const utilityId = cleanId(input.utilityId || input.id, 'utilityId');
  const domain = cleanDomain(input.domain, 'general');
  const taskId = cleanId(input.taskId, 'taskId');
  const kind = typeof input.kind === 'string' && input.kind.trim() ? input.kind.trim().slice(0, 40) : 'utility';
  const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 140) : utilityId;

  const scored = computeReward(input);
  const store = loadStore(opts);
  const now = input.recordedAt && Number.isFinite(Date.parse(input.recordedAt))
    ? new Date(input.recordedAt).toISOString()
    : new Date().toISOString();

  evictUtilityIfNeeded(store, utilityId);

  let u = store.utilities[utilityId];
  if (!u) {
    u = {
      id: utilityId,
      domain,
      kind,
      label,
      status: 'candidate',
      pulls: 0,
      emaReward: 0,
      avgReward: 0,
      rewardSum: 0,
      distinctVerifiedTaskIds: [],
      distinctVerifiedTasks: 0,
      recentWindow: [],
      recentFailures: 0,
      consecutiveFailures: 0,
      lastReward: 0,
      lastStatus: null,
      lastTaskId: null,
      lastEvidenceHash: null,
      lastAuthorAgent: null,
      lastVerifierAgent: null,
      wasteTallies: emptyWasteTallies(),
      promotionHistory: [],
      updatedAt: now,
    };
    store.utilities[utilityId] = u;
  } else {
    u.domain = domain;
    if (input.kind) u.kind = kind;
    if (input.label) u.label = label;
  }

  const prevStatus = u.status;
  u.pulls += 1;
  u.rewardSum = round6(u.rewardSum + scored.reward);
  u.avgReward = round6(u.rewardSum / u.pulls);
  u.emaReward = u.pulls === 1
    ? scored.reward
    : round6(EMA_ALPHA * scored.reward + (1 - EMA_ALPHA) * u.emaReward);

  u.lastReward = scored.reward;
  u.lastStatus = scored.status;
  u.lastTaskId = taskId;
  u.lastEvidenceHash = scored.evidenceHash;
  u.lastAuthorAgent = scored.authorAgent;
  u.lastVerifierAgent = scored.verifierAgent;
  u.updatedAt = now;

  if (!u.wasteTallies) u.wasteTallies = emptyWasteTallies();
  if (!store.wasteTallies) store.wasteTallies = emptyWasteTallies();
  for (const [wType, count] of Object.entries(scored.components.wasteBreakdown)) {
    u.wasteTallies[wType] = (u.wasteTallies[wType] || 0) + count;
    store.wasteTallies[wType] = (store.wasteTallies[wType] || 0) + count;
  }

  const isVerifiedPass = scored.status === 'verified' && !scored.positiveCreditCapped;
  if (isVerifiedPass) {
    u.consecutiveFailures = 0;
    u.recentWindow.push('pass');
    if (!u.distinctVerifiedTaskIds.includes(taskId)) {
      u.distinctVerifiedTaskIds.push(taskId);
      if (u.distinctVerifiedTaskIds.length > 50) u.distinctVerifiedTaskIds = u.distinctVerifiedTaskIds.slice(-50);
      u.distinctVerifiedTasks = Math.max(u.distinctVerifiedTasks + 1, u.distinctVerifiedTaskIds.length);
    }
  } else {
    u.consecutiveFailures += 1;
    u.recentWindow.push('fail');
  }
  u.recentWindow = u.recentWindow.slice(-PROMOTE_MIN_DISTINCT_TASKS);
  u.recentFailures = u.recentWindow.filter(x => x !== 'pass').length;

  let transition = null;
  if (u.avgReward < DEMOTE_AVG_REWARD_THRESHOLD || u.consecutiveFailures >= DEMOTE_CONSECUTIVE_FAILURES) {
    if (u.status !== 'demoted') {
      const reasons = [];
      if (u.avgReward < DEMOTE_AVG_REWARD_THRESHOLD) reasons.push(`avgReward ${u.avgReward} < ${DEMOTE_AVG_REWARD_THRESHOLD}`);
      if (u.consecutiveFailures >= DEMOTE_CONSECUTIVE_FAILURES) reasons.push(`consecutiveFailures ${u.consecutiveFailures} >= ${DEMOTE_CONSECUTIVE_FAILURES}`);
      u.status = 'demoted';
      u.rolledBackAt = now;
      u.rollbackReason = `auto-demoted: ${reasons.join('; ')}`;
      transition = { at: now, from: prevStatus, to: 'demoted', reason: u.rollbackReason, taskId, evidenceHash: scored.evidenceHash };
      u.promotionHistory.push(transition);
    }
  } else if (
    u.status === 'candidate' &&
    u.distinctVerifiedTasks >= PROMOTE_MIN_DISTINCT_TASKS &&
    u.avgReward >= PROMOTE_MIN_AVG_REWARD &&
    u.recentFailures === 0
  ) {
    u.status = 'active';
    transition = {
      at: now,
      from: prevStatus,
      to: 'active',
      reason: `promoted: distinctVerifiedTasks=${u.distinctVerifiedTasks}, avgReward=${u.avgReward}, recentFailures=0`,
      taskId,
      evidenceHash: scored.evidenceHash,
    };
    u.promotionHistory.push(transition);
  }
  if (u.promotionHistory.length > 20) u.promotionHistory = u.promotionHistory.slice(-20);

  store.totals.episodesRecorded += 1;
  if (scored.status === 'verified') store.totals.verifiedEpisodes += 1;
  else if (scored.status === 'failed') store.totals.failedEpisodes += 1;
  else store.totals.unverifiedEpisodes += 1;

  const episode = {
    episodeId: `ep-${store.totals.episodesRecorded}-${taskId}`,
    recordedAt: now,
    utilityId,
    domain,
    taskId,
    authorAgent: scored.authorAgent,
    verifierAgent: scored.verifierAgent,
    status: scored.status,
    reward: scored.reward,
    positiveCreditCapped: scored.positiveCreditCapped,
    gateReasons: scored.gateReasons,
    evidenceHash: scored.evidenceHash,
    wasteBreakdown: scored.components.wasteBreakdown,
    wastePenalty: scored.components.wastePenalty,
    utilityStatusAfter: u.status,
  };
  store.episodes.push(episode);
  if (store.episodes.length > MAX_EPISODES) store.episodes = store.episodes.slice(-MAX_EPISODES);

  store.updatedAt = now;
  const { explorationBonus, ucbScore } = computeUcbScore(u, store.totals.episodesRecorded);
  u.ucbScore = ucbScore;

  if (opts.persist !== false) saveStore(store, opts);
  return { episode, scored, utility: u, transition, explorationBonus, ucbScore };
}

/**
 * Rank utilities by UCB1 + promotion status for a domain (or all domains).
 */
function rankUtilities(opts = {}) {
  const store = loadStore(opts);
  const domain = opts.domain && opts.domain !== '*' && opts.domain !== 'all' ? cleanDomain(opts.domain) : null;
  const includeDemoted = opts.includeDemoted === true;
  const totalPulls = Math.max(1, store.totals.episodesRecorded || 0);
  const statusWeight = { active: 0.25, candidate: 0, demoted: -0.6 };

  const ranked = Object.values(store.utilities)
    .filter(u => (!domain || u.domain === domain) && (includeDemoted || u.status !== 'demoted'))
    .map((u) => {
      const { explorationBonus, ucbScore } = computeUcbScore(u, totalPulls);
      const effectiveScore = round6(ucbScore + (statusWeight[u.status] ?? 0));
      return {
        id: u.id,
        domain: u.domain,
        status: u.status,
        pulls: u.pulls,
        avgReward: u.avgReward,
        emaReward: u.emaReward,
        explorationBonus,
        ucbScore,
        effectiveScore,
        distinctVerifiedTasks: u.distinctVerifiedTasks,
      };
    })
    .sort((a, b) => b.effectiveScore - a.effectiveScore);

  return {
    domain: domain || '*',
    totalEpisodes: store.totals.episodesRecorded,
    count: ranked.length,
    utilities: ranked.slice(0, Number(opts.limit || 20)),
  };
}

/**
 * Summarize global and per-type waste events with concrete remediations.
 */
function wasteReport(opts = {}) {
  const store = loadStore(opts);
  const items = Object.entries(WASTE_PENALTIES).map(([type, unitPenalty]) => {
    const count = Number(store.wasteTallies?.[type] || 0);
    return {
      type,
      count,
      unitPenalty,
      totalPenalty: round6(count * unitPenalty),
      remediation: WASTE_REMEDIATIONS[type],
    };
  }).sort((a, b) => b.totalPenalty - a.totalPenalty);

  const totalEvents = items.reduce((acc, x) => acc + x.count, 0);
  const totalPenalty = round6(items.reduce((acc, x) => acc + x.totalPenalty, 0));
  return { totalEvents, totalPenalty, items };
}

/**
 * Explicitly demote (roll back) a utility by id.
 */
function rollbackUtility(utilityId, reason, opts = {}) {
  const id = cleanId(utilityId, 'utilityId');
  const why = String(reason || 'manual rollback').trim().slice(0, 200);
  const store = loadStore(opts);
  const u = store.utilities[id];
  if (!u) throw makeError('UTILITY_NOT_FOUND', `Utility not found: ${id}`);
  const prevStatus = u.status;
  const now = new Date().toISOString();
  u.status = 'demoted';
  u.rolledBackAt = now;
  u.rollbackReason = why;
  u.updatedAt = now;
  u.promotionHistory.push({ at: now, from: prevStatus, to: 'demoted', reason: why });
  store.updatedAt = now;
  if (opts.persist !== false) saveStore(store, opts);
  return { ok: true, id, previousStatus: prevStatus, status: 'demoted', reason: why };
}

module.exports = {
  SCHEMA_VERSION,
  WASTE_PENALTIES,
  WASTE_REMEDIATIONS,
  computeReward,
  createEmptyStore,
  loadStore,
  saveStore,
  recordOutcome,
  rankUtilities,
  wasteReport,
  rollbackUtility,
};
