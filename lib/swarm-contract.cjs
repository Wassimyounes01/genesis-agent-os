'use strict';
/**
 * lib/swarm-contract.cjs — Pre-Flight Multi-Agent Swarm Contract & Handoff Validator.
 *
 * Enforces:
 *   1. Disjoint ownedFiles across parallel author packets in the same wave (exact + prefix overlap)
 *   2. Capacity cap: <= 4 native slots per wave (1 coordinator + <= 3 active native workers) + <= 1 external lane
 *   3. High/Pro model floor: blocks flash / flash_lite / sonnet / haiku / mini-only without explicit approval
 *   4. Parallel author isolation: parallel authors in the same wave MUST use workspace: "share" or "branch"
 *   5. Independent verifier contract: author !== verifier, defaultVerdict === "refuted", minChecks >= 3
 *   6. Compaction hygiene: <= 60% prepare, <= 75% compact, cache-only mode, agents never start local daemons
 *   7. Handoff freshness: #seq reference, valid 64-hex SHA-256 digests, exit receipts, upstream change invalidation
 *
 * Exit codes: 0 = PASS, 1 = contract violation, 2 = invalid/unreadable/vacuous input.
 */
const {
  inspectSafeRelPath,
  normComparePath,
  pathsOverlap,
  isValidSha256,
} = require('./fs-safe.cjs');

const DEFAULT_CONTRACT_POLICY = Object.freeze({
  schema: 'genesis-agent-os-swarm-contract-v1',
  capacity: Object.freeze({
    maxNativeSlots: 4,
    maxExternalLanes: 1,
  }),
  modelFloor: Object.freeze({
    defaultTier: 'pro',
    blockedModelPatterns: Object.freeze([
      '\\bflash(?:_lite|-lite)?\\b',
      '\\bsonnet\\b',
      '\\bhaiku\\b',
      '\\bgpt-3\\.5\\b',
      '\\bmini-only\\b',
    ]),
  }),
  verifierContract: Object.freeze({
    authorMustNotEqualVerifier: true,
    defaultVerdict: 'refuted',
    minChecks: 3,
  }),
  compactionPolicy: Object.freeze({
    prepareHandoffPct: 60,
    compactTriggerPct: 75,
    compactMode: 'cache-only',
  }),
  protectedPaths: Object.freeze([
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    'LICENSE',
    '.agent-os/pause.flag',
  ]),
});

/**
 * Validate a multi-agent swarm execution plan.
 * @param {object} plan
 * @param {object} [policy]
 */
function validateSwarmPlan(plan, policy = DEFAULT_CONTRACT_POLICY) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.workers) || plan.workers.length === 0) {
    return {
      code: 2,
      ok: false,
      workersChecked: 0,
      findings: ['Empty or missing workers array (vacuous plan refused).'],
    };
  }

  const findings = [];
  const blockedRes = (policy.modelFloor?.blockedModelPatterns || DEFAULT_CONTRACT_POLICY.modelFloor.blockedModelPatterns)
    .map(p => new RegExp(p, 'i'));
  const maxNativeSlots = policy.capacity?.maxNativeSlots ?? 4;
  const maxExternalLanes = policy.capacity?.maxExternalLanes ?? 1;
  const minVerifierChecks = policy.verifierContract?.minChecks ?? 3;

  // Group workers by wave
  const waves = new Map();
  for (const w of plan.workers) {
    const wave = String(w.wave ?? 1);
    if (!waves.has(wave)) waves.set(wave, []);
    waves.get(wave).push(w);
  }

  for (const [wave, list] of waves.entries()) {
    const activeNative = list.filter(
      w => (w.lane || 'native') === 'native' && !(w.role === 'monitor' && w.idleOnWait === true)
    );
    const nativeSlots = 1 + activeNative.length; // +1 coordinator
    if (nativeSlots > maxNativeSlots) {
      findings.push(
        `Wave ${wave}: ${nativeSlots} native slots (1 coordinator + ${activeNative.length} workers) exceeds maxNativeSlots=${maxNativeSlots}`
      );
    }

    const externalWorkers = list.filter(w => w.lane === 'external');
    if (externalWorkers.length > maxExternalLanes) {
      findings.push(
        `Wave ${wave}: ${externalWorkers.length} external lanes exceeds maxExternalLanes=${maxExternalLanes}`
      );
    }

    // Disjoint ownedFiles + workspace isolation for parallel authors in the same wave
    const authors = list.filter(w => w.role === 'author' || w.writesFiles === true);
    for (let i = 0; i < authors.length; i++) {
      const aFiles = authors[i].ownedFiles || [];
      for (let j = i + 1; j < authors.length; j++) {
        const bFiles = authors[j].ownedFiles || [];
        for (const fa of aFiles) {
          for (const fb of bFiles) {
            if (pathsOverlap(fa, fb)) {
              findings.push(
                `Wave ${wave}: ownedFiles collision between ${authors[i].name} (${fa}) and ${authors[j].name} (${fb})`
              );
            }
          }
        }
      }
      const ws = authors[i].workspace || 'inherit';
      if (authors.length > 1 && ws !== 'share' && ws !== 'branch') {
        findings.push(
          `Wave ${wave}: parallel author ${authors[i].name} uses workspace="${ws}" (parallel authors must use workspace:"share" or "branch")`
        );
      }
    }
  }

  // Per-worker guards: High/Pro model floor, safe ownedFiles paths, protected paths
  const protectedList = policy.protectedPaths || DEFAULT_CONTRACT_POLICY.protectedPaths;
  for (const w of plan.workers) {
    if (!w.name || typeof w.name !== 'string') {
      findings.push('Worker entry is missing a valid string name');
      continue;
    }
    const model = w.model ? String(w.model).trim() : '';
    if (model && (w.lane || 'native') === 'native') {
      const hit = blockedRes.find(re => re.test(model));
      if (hit && !(w.explicitUserDowngrade === true && w.userApprovalRef)) {
        findings.push(`Worker ${w.name}: model "${model}" violates High/Pro model floor`);
      }
    }
    if (w.startsLocalDaemon === true || w.startsOllama === true) {
      findings.push(`Worker ${w.name}: agents must not launch background inference daemons`);
    }
    for (const f of (w.ownedFiles || [])) {
      const check = inspectSafeRelPath(f);
      if (!check.ok) {
        findings.push(`Worker ${w.name}: unsafe ownedFiles path "${f}" (${check.reason})`);
        continue;
      }
      if (normComparePath(f).endsWith('pause.flag')) {
        findings.push(`Worker ${w.name}: forbidden write ownership of pause.flag (${f})`);
      }
      if (plan.nonDestructiveMode === true) {
        for (const prot of protectedList) {
          if (pathsOverlap(f, prot)) {
            findings.push(`Worker ${w.name}: non-destructive mode forbids editing protected path ${f} (matches ${prot})`);
          }
        }
      }
    }
  }

  // Independent Verifier Contract
  const authorsAll = plan.workers.filter(w => w.role === 'author' || w.writesFiles === true);
  const verifiers = plan.workers.filter(w => w.role === 'verifier' || w.role === 'independent_review');
  if (authorsAll.length > 0 && plan.substantial !== false) {
    if (verifiers.length === 0) {
      findings.push('Substantial plan with author(s) lacks an independent verifier worker');
    }
    for (const v of verifiers) {
      if (authorsAll.some(a => String(a.name).toLowerCase() === String(v.name).toLowerCase())) {
        findings.push(`Verifier ${v.name} also acts as author (violates author != verifier)`);
      }
      if (v.defaultVerdict !== 'refuted') {
        findings.push(`Verifier ${v.name}: defaultVerdict must be "refuted" (got "${v.defaultVerdict || ''}")`);
      }
      if (!Number.isFinite(v.minChecks) || v.minChecks < minVerifierChecks) {
        findings.push(`Verifier ${v.name}: minChecks=${v.minChecks} < required ${minVerifierChecks}`);
      }
      if (!Array.isArray(v.verifyCommands) || v.verifyCommands.length === 0) {
        findings.push(`Verifier ${v.name}: missing verifyCommands`);
      }
    }
  }

  // Compaction policy checks
  if (plan.compaction && typeof plan.compaction === 'object') {
    const c = plan.compaction;
    if (Number.isFinite(c.prepareHandoffPct) && c.prepareHandoffPct > 60) {
      findings.push(`Compaction prepareHandoffPct=${c.prepareHandoffPct} > 60`);
    }
    if (Number.isFinite(c.compactTriggerPct) && c.compactTriggerPct > 75) {
      findings.push(`Compaction compactTriggerPct=${c.compactTriggerPct} > 75`);
    }
    if (c.compactMode && c.compactMode !== 'cache-only') {
      findings.push(`Compaction compactMode="${c.compactMode}" must be "cache-only"`);
    }
    if (c.waitForEmbeddings === true) {
      findings.push('Compaction must never wait on unavailable embeddings');
    }
  }

  return {
    code: findings.length === 0 ? 0 : 1,
    ok: findings.length === 0,
    workersChecked: plan.workers.length,
    findings,
  };
}

/**
 * Validate a swarm handoff receipt (#seq, SHA-256 digests, exit codes, peer addressing, freshness).
 * @param {object} handoff
 * @param {Record<string, string>} [priorReceipts]
 */
function validateHandoff(handoff, priorReceipts = {}) {
  if (!handoff || typeof handoff !== 'object') {
    return { code: 2, ok: false, artifactsChecked: 0, commandsChecked: 0, findings: ['Empty or invalid handoff object.'] };
  }
  const findings = [];
  if (!handoff.from || !handoff.to) findings.push('Handoff missing from/to agent names');
  if (handoff.kind === 'peer_handoff' && Array.isArray(handoff.mentions) && handoff.mentions.includes('@coordinator')) {
    findings.push('Peer handoff must not CC @coordinator (use @name strictly as wakeup doorbell)');
  }
  if (!Number.isInteger(handoff.boardSeq) || handoff.boardSeq <= 0) {
    findings.push('Handoff missing positive integer boardSeq (#seq reference)');
  }
  if (handoff.author && handoff.verifier && String(handoff.author).toLowerCase() === String(handoff.verifier).toLowerCase()) {
    findings.push(`Handoff author (${handoff.author}) equals verifier (${handoff.verifier})`);
  }

  const artifacts = handoff.artifacts || {};
  const artifactKeys = Object.keys(artifacts);
  if (artifactKeys.length === 0) {
    findings.push('Handoff declares 0 artifact SHA-256 hashes');
  }
  for (const [file, digest] of Object.entries(artifacts)) {
    if (!isValidSha256(digest)) {
      findings.push(`Invalid SHA-256 digest for ${file}: "${digest}"`);
    }
  }

  if (handoff.upstreamHashes && typeof handoff.upstreamHashes === 'object') {
    for (const [file, expectedHash] of Object.entries(handoff.upstreamHashes)) {
      if (priorReceipts[file] && priorReceipts[file] !== expectedHash) {
        findings.push(
          `Stale upstream evidence for ${file}: handoff based on ${String(expectedHash).slice(0, 12)}, current is ${String(priorReceipts[file]).slice(0, 12)}`
        );
      }
    }
  }

  const cmds = Array.isArray(handoff.verifiedCommands) ? handoff.verifiedCommands : [];
  if (cmds.length === 0) {
    findings.push('Handoff missing verifiedCommands receipts');
  } else {
    for (const c of cmds) {
      if (!c.cmd || typeof c.exitCode !== 'number') {
        findings.push('Malformed verifiedCommand entry (needs cmd and numeric exitCode)');
      } else if (c.exitCode !== 0 && handoff.status === 'done') {
        findings.push(`Handoff claims done despite non-zero command exit (${c.exitCode}): ${c.cmd}`);
      }
    }
  }

  return {
    code: findings.length === 0 ? 0 : 1,
    ok: findings.length === 0,
    artifactsChecked: artifactKeys.length,
    commandsChecked: cmds.length,
    findings,
  };
}

/**
 * Self-contained contract selftest verifying positive & negative controls.
 */
function runSwarmSelftest() {
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail: ok ? '' : detail });

  const validPlan = {
    substantial: true,
    compaction: { prepareHandoffPct: 60, compactTriggerPct: 75, compactMode: 'cache-only', waitForEmbeddings: false },
    workers: [
      { name: 'author-a', role: 'author', wave: 1, lane: 'native', model: 'pro', workspace: 'share', ownedFiles: ['src/parser.cjs'] },
      { name: 'author-b', role: 'author', wave: 1, lane: 'native', model: 'pro', workspace: 'share', ownedFiles: ['src/renderer.cjs'] },
      {
        name: 'verifier-1',
        role: 'verifier',
        wave: 2,
        lane: 'native',
        model: 'pro',
        workspace: 'inherit',
        defaultVerdict: 'refuted',
        minChecks: 3,
        verifyCommands: ['node --test tests/*.test.cjs'],
      },
    ],
  };
  const rValid = validateSwarmPlan(validPlan);
  check('accepts valid disjoint share parallel plan', rValid.code === 0 && rValid.ok, JSON.stringify(rValid.findings));

  const colliding = structuredClone(validPlan);
  colliding.workers[1].ownedFiles = ['src/parser.cjs'];
  const rCollide = validateSwarmPlan(colliding);
  check('rejects colliding parallel ownedFiles', rCollide.code === 1 && rCollide.findings.some(f => /collision/i.test(f)));

  const overflow = structuredClone(validPlan);
  overflow.workers.push(
    { name: 'author-c', role: 'author', wave: 1, lane: 'native', model: 'pro', workspace: 'share', ownedFiles: ['src/c.cjs'] },
    { name: 'author-d', role: 'author', wave: 1, lane: 'native', model: 'pro', workspace: 'share', ownedFiles: ['src/d.cjs'] }
  );
  const rOver = validateSwarmPlan(overflow);
  check('rejects >4 native slots in one wave', rOver.code === 1 && rOver.findings.some(f => /maxNativeSlots=4/.test(f)));

  const downgraded = structuredClone(validPlan);
  downgraded.workers[0].model = 'flash';
  const rDown = validateSwarmPlan(downgraded);
  check('rejects flash model floor downgrade', rDown.code === 1 && rDown.findings.some(f => /model floor/i.test(f)));

  const noShare = structuredClone(validPlan);
  noShare.workers[0].workspace = 'inherit';
  const rShare = validateSwarmPlan(noShare);
  check('rejects parallel authors without workspace:share', rShare.code === 1 && rShare.findings.some(f => /workspace/i.test(f)));

  const selfGrade = structuredClone(validPlan);
  selfGrade.workers[2].name = 'author-a';
  const rSelf = validateSwarmPlan(selfGrade);
  check('rejects author === verifier', rSelf.code === 1 && rSelf.findings.some(f => /author != verifier/i.test(f)));

  const validShaA = 'a'.repeat(64);
  const validShaB = 'b'.repeat(64);
  const rHandoffStale = validateHandoff(
    {
      from: 'author-a',
      to: 'verifier-1',
      kind: 'peer_handoff',
      mentions: ['@verifier-1'],
      author: 'author-a',
      verifier: 'verifier-1',
      boardSeq: 12,
      status: 'done',
      artifacts: { 'src/parser.cjs': validShaA },
      upstreamHashes: { 'AGENTS.md': validShaA },
      verifiedCommands: [{ cmd: 'node --check src/parser.cjs', exitCode: 0 }],
    },
    { 'AGENTS.md': validShaB }
  );
  check('rejects stale upstream SHA-256 handoff', rHandoffStale.code === 1 && rHandoffStale.findings.some(f => /Stale upstream/i.test(f)));

  const passed = checks.filter(c => c.ok).length;
  return { ok: passed === checks.length, passed, total: checks.length, checks };
}

module.exports = {
  DEFAULT_CONTRACT_POLICY,
  validateSwarmPlan,
  validateHandoff,
  runSwarmSelftest,
  pathsOverlap,
};
