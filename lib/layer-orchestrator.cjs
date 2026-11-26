'use strict';
/**
 * lib/layer-orchestrator.cjs — 6-Layer Execution Blueprint Compiler (L0..L5).
 *
 * Compiles any natural-language task objective into a deterministic, contract-validated
 * 6-layer execution blueprint for ANY user workspace (--root <dir>):
 *   - L0_route:                  sub-50ms capability match (domain, top-3 skills/agents/docs/scripts, latencyMs)
 *   - L1_scenario:               topology selection (solo-fast | paired-author-verifier | parallel-swarm-2 |
 *                                parallel-swarm-3) + external lane eligibility + live swarm-contract.cjs validation
 *   - L2_contextAndWasteGuards:  <= 6 file progressive-disclosure shortlist + explicit waste guards
 *   - L3_peerLessons:            top <= 3 peer lessons from teach-bus.cjs ([promoted]/[verified]/[live-hint])
 *   - L4_verificationAndReward:  author != verifier, defaultVerdict='refuted', minChecks>=3, RL reward command
 *   - L5_recursiveCloseout:      post-task rl record + teach add/endorse + index refresh commands
 */
const { performance } = require('node:perf_hooks');
const { resolveRoot, estimateTokens } = require('./fs-safe.cjs');
const { routeQuery } = require('./instant-router.cjs');
const { validateSwarmPlan } = require('./swarm-contract.cjs');
const { pullLessons } = require('./teach-bus.cjs');

const SCENARIOS = Object.freeze([
  'solo-fast',
  'paired-author-verifier',
  'parallel-swarm-2',
  'parallel-swarm-3',
]);

const WASTE_GUARDS = Object.freeze([
  {
    id: 'no_broad_disk_scan',
    rule: 'Query .agent-os/capability-index.json via route instead of recursively scanning the entire workspace.',
  },
  {
    id: 'no_bulk_skill_loading',
    rule: 'Use progressive disclosure; load at most the routed top-3 SKILL.md files.',
  },
  {
    id: 'no_repeated_reads',
    rule: 'Batch independent reads in parallel and reuse cached file ranges within the same task.',
  },
  {
    id: 'compact_at_75pct_cache_only',
    rule: 'Prepare handoff by 60% context budget; compact at 75% strictly from cached evidence.',
  },
]);

const SENSITIVE_RE = /\b(secret|secrets|credential|credentials|password|api[_ -]?key|customer|customers|pii|email|smtp|imap|inbox|outreach|stripe|payment|checkout|deploy|production|terraform|tax|pause\.flag|claude\.md|agents\.md)\b/i;
const CODE_ELIGIBLE_RE = /\b(code|script|scripts|test|tests|unit|refactor|module|parser|renderer|helper|cli|function|implement|build|fix|patch|validator|lint|audit|compiler|index|router|engine|bus)\b/i;
const TRIVIAL_MICRO_EDIT_RE = /\b(?:one\s+(?:visible\s+)?(?:label|typo|word|line|copy|string|comment|title|heading|button|color|text)|single\s+(?:label|typo|word|line|file|text|string)|minor\s+(?:typo|wording|copy|label)|rename\s+(?:one|a\s+single)\s+\w+|fix\s+(?:a|one)\s+typo)\b/i;
const NON_TRIVIAL_SCOPE_RE = /\b(?:parallel|swarm|multi[- ]?agent|multi[- ]?subsystem|across\s+all|subsystem|migrat(?:e|ion)|schema|architecture|refactor|pipeline|suite|security|email|deploy|production|audit\s+all)\b/i;
const READ_ONLY_RE = /^(?:inspect|explain|list|show|summarize|check|status|read|find|locate|route|audit)\b/i;

function slugify(text) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return s || 'task';
}

function isTrivialSingleEdit(objective, opts = {}) {
  const text = String(objective || '').trim();
  const owned = Array.isArray(opts.ownedFiles) ? opts.ownedFiles.filter(Boolean) : [];
  if (owned.length > 1) return false;
  if (NON_TRIVIAL_SCOPE_RE.test(text)) return false;
  return TRIVIAL_MICRO_EDIT_RE.test(text);
}

function selectScenario(objective, route, opts = {}) {
  if (opts.scenario && SCENARIOS.includes(opts.scenario)) {
    return { scenario: opts.scenario, reason: `Explicit --scenario ${opts.scenario} override.` };
  }
  const text = String(objective || '').trim();
  const owned = Array.isArray(opts.ownedFiles) ? opts.ownedFiles.filter(Boolean) : [];

  if (isTrivialSingleEdit(text, opts)) {
    return { scenario: 'solo-fast', reason: 'Single-scope micro edit; zero multi-worker ceremony needed.' };
  }
  if (READ_ONLY_RE.test(text) && !/\b(?:parallel|swarm|and\s+(?:fix|build|implement|edit|update|migrate))\b/i.test(text)) {
    return { scenario: 'solo-fast', reason: 'Read-only discovery or inspection objective.' };
  }
  if (owned.length >= 3 || /\b(?:3\s+workers?|three\s+(?:parallel|independent)|full\s+swarm|multi[- ]?subsystem|across\s+all)\b/i.test(text)) {
    return { scenario: 'parallel-swarm-3', reason: '3+ independent workstreams warrant 3 parallel authors + verifier.' };
  }
  if (owned.length === 2 || /\b(?:parallel|swarm|multi[- ]?agent|independent\s+\w+\s+and\s+\w+|two\s+workers?)\b/i.test(text)) {
    return { scenario: 'parallel-swarm-2', reason: '2 independent parallel streams with disjoint ownership.' };
  }
  return { scenario: 'paired-author-verifier', reason: 'Focused change stream paired with independent verification.' };
}

function inferPromptTier(scenario, objective, opts = {}) {
  const explicit = typeof opts.tier === 'string' ? opts.tier.trim().toLowerCase() : '';
  if (explicit === 'micro' || explicit === 'standard' || explicit === 'full') return explicit;
  if (scenario === 'parallel-swarm-2' || scenario === 'parallel-swarm-3') return 'full';
  if (scenario === 'solo-fast' || isTrivialSingleEdit(objective, opts)) return 'micro';
  return 'standard';
}

function evaluateExternalLane(objective, route) {
  const text = String(objective || '');
  const sensitive = SENSITIVE_RE.test(text) || route.domain === 'security' || route.domain === 'release';
  if (sensitive) {
    return {
      eligible: false,
      maxExternalLanes: 1,
      reason: 'Blocked: sensitive, secret, credential, outbound, or release-critical scope stays on host.',
    };
  }
  const codeLike = CODE_ELIGIBLE_RE.test(text);
  return {
    eligible: codeLike,
    maxExternalLanes: 1,
    reason: codeLike
      ? 'Eligible for 1 optional bounded external helper lane with host acceptance.'
      : 'Keep on native host lane (non-code or exploratory scope).',
  };
}

function buildSwarmContract(scenario, route, opts = {}) {
  const owned = Array.isArray(opts.ownedFiles) && opts.ownedFiles.length
    ? opts.ownedFiles.filter(Boolean)
    : route.readShortlist.filter(p => !/^(?:AGENTS|CLAUDE|GEMINI)\.md$/i.test(p));

  const fallbackFiles = ['src/module-a.cjs', 'src/module-b.cjs', 'src/module-c.cjs'];
  const pickFile = (idx) => owned[idx] || fallbackFiles[idx] || `src/slice-${idx + 1}.cjs`;

  const verifyCmds = ['genesis-agent-os verify --root .'];
  if (route.topScripts.some(s => s.isTest)) {
    verifyCmds.unshift('node --test tests/*.test.cjs');
  }

  const compaction = {
    prepareHandoffPct: 60,
    compactTriggerPct: 75,
    compactMode: 'cache-only',
    waitForEmbeddings: false,
  };

  if (scenario === 'solo-fast') {
    return {
      substantial: false,
      compaction,
      workers: [
        {
          name: 'solo-operator',
          role: 'author',
          wave: 1,
          lane: 'native',
          model: 'pro',
          workspace: 'inherit',
          writesFiles: false,
          startsLocalDaemon: false,
          ownedFiles: [pickFile(0)],
        },
      ],
    };
  }

  if (scenario === 'paired-author-verifier') {
    return {
      substantial: true,
      compaction,
      workers: [
        {
          name: 'author-main',
          role: 'author',
          wave: 1,
          lane: 'native',
          model: 'pro',
          workspace: 'inherit',
          writesFiles: true,
          startsLocalDaemon: false,
          ownedFiles: [pickFile(0)],
        },
        {
          name: 'verifier-main',
          role: 'verifier',
          wave: 2,
          lane: 'native',
          model: 'pro',
          workspace: 'inherit',
          writesFiles: false,
          startsLocalDaemon: false,
          defaultVerdict: 'refuted',
          minChecks: 3,
          verifyCommands: verifyCmds,
        },
      ],
    };
  }

  const authorCount = scenario === 'parallel-swarm-3' ? 3 : 2;
  const workers = [];
  for (let i = 0; i < authorCount; i++) {
    workers.push({
      name: `author-${i + 1}`,
      role: 'author',
      wave: 1,
      lane: 'native',
      model: 'pro',
      workspace: 'share',
      writesFiles: true,
      startsLocalDaemon: false,
      ownedFiles: [pickFile(i)],
    });
  }
  workers.push({
    name: 'verifier-final',
    role: 'verifier',
    wave: 2,
    lane: 'native',
    model: 'pro',
    workspace: 'inherit',
    writesFiles: false,
    startsLocalDaemon: false,
    defaultVerdict: 'refuted',
    minChecks: 3,
    verifyCommands: verifyCmds,
  });

  return { substantial: true, compaction, workers };
}

function formatCompactBlueprint(bp) {
  const s = bp.L1_scenario;
  const lines = [
    `BLUEPRINT task=${bp.taskId} scenario=${s.scenario} tier=${bp.recommendedPromptTier} contract=${s.contractValid ? 'VALID' : 'INVALID'} (${bp.compileMs}ms)`,
    `L0 Route: domain=${bp.L0_route.domain} latency=${bp.L0_route.latencyMs}ms skills=[${bp.L0_route.topSkills.map(x => x.id).join(', ') || 'none'}]`,
    `L1 Workers(${s.swarmContract.workers.length}): ${s.swarmContract.workers.map(w => `${w.name}:${w.role}@w${w.wave}(${w.workspace})`).join(', ')} | extLane=${s.externalLane.eligible ? 'eligible' : 'blocked'}`,
    `L2 Read(${bp.L2_contextAndWasteGuards.readShortlist.length}): ${bp.L2_contextAndWasteGuards.readShortlist.join(', ') || 'none'}`,
    `L3 Lessons(${bp.L3_peerLessons.count}): ${bp.L3_peerLessons.lessons.map(l => `${l.label} ${l.id}`).join(', ') || 'none'}`,
    `L4 Verify: author!=verifier default=refuted minChecks=3`,
    `L5 Closeout: ${bp.L5_recursiveCloseout.commands.rlRecord}`,
  ];
  return lines.join('\n');
}

/**
 * Compile a 6-layer execution blueprint for any objective in any workspace root.
 * @param {string} objective
 * @param {{ root?: string, scenario?: string, ownedFiles?: string[], compact?: boolean }} [opts]
 */
function compileExecutionPlan(objective, opts = {}) {
  const t0 = performance.now();
  const wsRoot = resolveRoot(opts.root);
  const cleanObjective = String(objective || '').trim() || 'Inspect workspace capabilities';
  const taskId = `task-${slugify(cleanObjective)}`;

  // L0: Sub-50ms capability routing
  const route = routeQuery(cleanObjective, { root: wsRoot });

  // L1: Scenario selection + live pre-flight swarm contract validation
  const picked = selectScenario(cleanObjective, route, opts);
  const externalLane = evaluateExternalLane(cleanObjective, route);
  const swarmContract = buildSwarmContract(picked.scenario, route, opts);
  const contractCheck = validateSwarmPlan(swarmContract);

  // L2: Progressive-disclosure shortlist + explicit waste guards
  const L2_contextAndWasteGuards = {
    maxReadFiles: 6,
    readShortlist: route.readShortlist.slice(0, 6),
    tokenSavings: route.tokenSavings,
    compactionPolicy: swarmContract.compaction,
    wasteGuards: WASTE_GUARDS,
  };

  // L3: Bounded peer lessons (<= 180 est. tokens)
  const pulled = pullLessons({ domain: route.domain, query: cleanObjective, limit: 3 }, { root: wsRoot });
  const L3_peerLessons = {
    count: pulled.count,
    estTokens: pulled.estTokens,
    maxTokens: pulled.maxTokens,
    lessons: pulled.lessons,
    formatted: pulled.formatted,
  };

  // L4: Independent verification & anti-gaming reward contract
  const verifierWorker = swarmContract.workers.find(w => w.role === 'verifier') || null;
  const L4_verificationAndReward = {
    authorMustNotEqualVerifier: true,
    defaultVerdict: 'refuted',
    minChecks: 3,
    requireEvidenceSha256: true,
    verifierAgent: verifierWorker ? verifierWorker.name : 'independent-verifier',
    verifyCommands: verifierWorker ? verifierWorker.verifyCommands : ['genesis-agent-os verify --root .'],
    rewardFormula: 'clamp(0.65*passRatio + 0.15*floorMarginNorm - 0.15*min(1,errors/3) - wastePenalty, -1, 1)',
  };

  // L5: Recursive closeout commands
  const L5_recursiveCloseout = {
    stopWhenVerified: true,
    commands: {
      rlRecord: `genesis-agent-os rl record --utility ${route.domain}-workflow --domain ${route.domain} --task ${taskId} --author author-1 --verifier ${L4_verificationAndReward.verifierAgent} --verified --passed 3 --total 3 --evidence <sha256>`,
      teachAdd: `genesis-agent-os teach add --domain ${route.domain} --teacher author-1 --tags ${route.domain},verified --do "<rule>" --dont "<anti-pattern>" --evidence <sha256>`,
      indexRefresh: 'genesis-agent-os index --write',
    },
  };

  const recommendedPromptTier = inferPromptTier(picked.scenario, cleanObjective, opts);
  const compileMs = Number((performance.now() - t0).toFixed(2));

  const blueprint = {
    schema: 'genesis-agent-os-blueprint-v1',
    taskId,
    objective: cleanObjective,
    recommendedPromptTier,
    compileMs,
    L0_route: {
      domain: route.domain,
      latencyMs: route.latencyMs,
      topSkills: route.topSkills.map(s => ({ id: s.id, path: s.path, score: s.score })),
      topAgents: route.topAgents.map(a => ({ id: a.id, path: a.path, model: a.model, score: a.score })),
      topDocs: route.topDocs.map(d => ({ path: d.path, title: d.title, score: d.score })),
      topScripts: route.topScripts.map(sc => ({ path: sc.path, score: sc.score })),
    },
    L1_scenario: {
      scenario: picked.scenario,
      reason: picked.reason,
      externalLane,
      swarmContract,
      contractValid: contractCheck.ok,
      contractFindings: contractCheck.findings,
    },
    L2_contextAndWasteGuards,
    L3_peerLessons,
    L4_verificationAndReward,
    L5_recursiveCloseout,
  };

  blueprint.compact = formatCompactBlueprint(blueprint);
  blueprint.compactEstTokens = estimateTokens(blueprint.compact);
  return blueprint;
}

module.exports = {
  SCENARIOS,
  WASTE_GUARDS,
  isTrivialSingleEdit,
  inferPromptTier,
  selectScenario,
  compileExecutionPlan,
  formatCompactBlueprint,
};
