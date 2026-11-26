#!/usr/bin/env node
'use strict';
/**
 * bin/genesis-agent-os.cjs — Unified CLI for Genesis Agent OS.
 *
 * Works in any directory (--root <dir> or process.cwd()) on Windows, macOS, and Linux
 * with zero runtime npm dependencies (Node.js >= 20).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveRoot,
  statePaths,
  relPosix,
  sha256,
  atomicWriteJson,
  atomicWriteText,
} = require('../lib/fs-safe.cjs');
const { buildCapabilityIndex } = require('../lib/capability-index.cjs');
const { routeQuery } = require('../lib/instant-router.cjs');
const { compileExecutionPlan } = require('../lib/layer-orchestrator.cjs');
const { compileTaskPrompt } = require('../lib/task-prompt-compiler.cjs');
const { lintPromptFile } = require('../lib/prompt-lint.cjs');
const { validateSwarmPlan, runSwarmSelftest } = require('../lib/swarm-contract.cjs');
const rlEngine = require('../lib/rl-engine.cjs');
const teachBus = require('../lib/teach-bus.cjs');
const { auditWorkspace, auditOrganization, verifyPlanSafe } = require('../lib/workspace-audit.cjs');
const { runPromptEval } = require('../lib/prompt-eval.cjs');
const frontierAudit = require('../lib/frontier-audit.cjs');
const claimProvenance = require('../lib/claim-provenance.cjs');
const blastRadar = require('../lib/blast-radar.cjs');
const scarLedger = require('../lib/scar-ledger.cjs');
const resumeCp = require('../lib/resume-checkpoint.cjs');
const midtaskPivot = require('../lib/midtask-pivot.cjs');
const quotaTelemetry = require('../lib/quota-telemetry.cjs');
const toolDiscovery = require('../lib/tool-discovery.cjs');
const holdoutGen = require('../lib/holdout-generator.cjs');
const adkExport = require('../lib/adk-export.cjs');
const gepaReflect = require('../lib/gepa-reflect.cjs');
const redteamFuzzer = require('../lib/redteam-fuzzer.cjs');

const PKG_ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(PKG_ROOT, 'templates');

function parseArgs(argv) {
  const positionals = [];
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function flagBool(flags, name) {
  const v = flags[name];
  if (v === true) return true;
  if (typeof v === 'string') return !['false', '0', 'no'].includes(v.toLowerCase());
  return false;
}

function flagStr(flags, name, fallback = undefined) {
  const v = flags[name];
  if (typeof v === 'string') return v;
  return fallback;
}

function flagNum(flags, name, fallback = undefined) {
  const v = flags[name];
  if (v === undefined || v === true) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

function printHelp() {
  process.stdout.write([
    'genesis-agent-os v2.0.0 — Portable Zero-Dependency Agent Operating System',
    '',
    'Usage: genesis-agent-os <command> [args] [--root <dir>] [--json]',
    '',
    'Commands:',
    '  init [--force] [--no-rules]                         Scaffold <root>/.agent-os/, .agents/agents/*.md & rules',
    '  index [--write]                                     Build metadata-only capability index (< 150 ms)',
    '  route "<query>" [--compact]                         Sub-50ms inverted-index + RL-weighted capability router',
    '  compile "<objective>" [--compact] [--scenario <s>]  Compile 6-layer execution blueprint (L0..L5)',
    '  prompt "<objective>" [--tier auto|micro|standard|full] [--out <file>] [--lint]',
    '                                                      Compile proportional disk-verified Genesis task prompt',
    '  lint <file.md> [--min-unasked <N>] [--tier <t>]     Non-vacuous 8-gate prompt, link, density & freshness linter',
    '  audit [--fail-on P0|P1|P2|P3|any]                   Audit rule caps (24KB/20k-tok), links, stubs, model floor, .bak',
    '  organize [--write] [--verify-safe]                  Reversible dry-run clutter planner with traversal guard',
    '  swarm-check --plan <file.json> | --selftest         Pre-flight multi-agent swarm contract validator',
    '  rl <score|record|rank|waste|rollback> [flags]       Deterministic anti-gaming RL reward & policy store',
    '  teach <add|pull|endorse|refute|distill> [flags]     Bounded real-time peer-teaching bus',
    '  eval [--write]                                      Run 20 public behavioral regression cases',
    '  frontier-audit <file.md> [--min-unasked <N>]        Run 12-gate frontier prompt audit (KV prefix, Neon hygiene)',
    '  audit-agents [dir]                                  Audit .agents/agents/*.md sandbox & model floor compliance',
    '  provenance <file.md> [--receipt <log>]              Verify path:line, #L links, PASS ratios & SHA-256 digests',
    '  blast-radar <file...>                               Scan static coupling, top 3 riskiest files & test checks',
    '  scars <init|match|record|prevent>                   Persistent scar & regression immune ledger',
    '  checkpoint <save|resume>                            Sub-2KB SHA-256 handoff checkpoints & drift detection',
    '  pivot --trigger <name> [...]                        6-trigger deterministic mid-task adaptation controller',
    '  telemetry <diff <a.md> <b.md>|burn>                 KV-cache prefix telemetry & 4-5x quota burn estimator',
    '  discover [--write]                                  Read-only binary, agent & presence-only env snapshot',
    '  holdouts [--seed N] [--count N]                     Seeded 8-category unseen adversarial evaluation cases',
    '  export-adk [--task name] [--out file.py]            Export ADK 2.0 JoinNode + Verdict Python workflow',
    '  gepa <diagnose <file.md>|frontier>                  Trace failure diagnosis & non-vacuous Pareto frontier',
    '  redteam                                             Run 12 adversarial attacks across all enforcement gates',
    '  demo                                                Run full offline E2E walkthrough in a fresh temp folder',
    '  verify                                              Run swarm + 20 evals + 12 redteam + 12-gate + temp E2E demo',
    '',
  ].join('\n'));
}

function initWorkspace(root, opts = {}) {
  const wsRoot = resolveRoot(root);
  const paths = statePaths(wsRoot);
  const force = opts.force === true;
  const skipRules = opts.skipRules === true;
  const created = [];
  const skipped = [];

  fs.mkdirSync(paths.stateDir, { recursive: true });

  const writeIfAllowed = (abs, content, isJson = false) => {
    if (fs.existsSync(abs) && !force) {
      skipped.push(relPosix(wsRoot, abs));
      return;
    }
    if (isJson) atomicWriteJson(abs, content);
    else atomicWriteText(abs, content);
    created.push(relPosix(wsRoot, abs));
  };

  writeIfAllowed(
    paths.configPath,
    {
      schema: 'genesis-agent-os-config-v1',
      version: 1,
      createdAt: new Date().toISOString(),
      modelFloor: 'pro',
      maxNativeSlots: 4,
      maxExternalLanes: 1,
      ruleByteCap: 24000,
      rulesTokenCap: 20000,
    },
    true
  );
  writeIfAllowed(paths.rlStorePath, rlEngine.createEmptyStore(), true);
  writeIfAllowed(paths.teachBusPath, teachBus.createEmptyBus(), true);

  if (!skipRules) {
    const agentsTpl = fs.readFileSync(path.join(TEMPLATES_DIR, 'AGENTS.md.template'), 'utf8');
    const claudeTpl = fs.readFileSync(path.join(TEMPLATES_DIR, 'CLAUDE.md.template'), 'utf8');
    writeIfAllowed(path.join(wsRoot, 'AGENTS.md'), agentsTpl, false);
    writeIfAllowed(path.join(wsRoot, 'CLAUDE.md'), claudeTpl, false);
    const agentTemplatesDir = path.join(TEMPLATES_DIR, 'agents');
    if (fs.existsSync(agentTemplatesDir)) {
      const destAgentsDir = path.join(wsRoot, '.agents', 'agents');
      fs.mkdirSync(destAgentsDir, { recursive: true });
      for (const f of fs.readdirSync(agentTemplatesDir)) {
        writeIfAllowed(path.join(destAgentsDir, f), fs.readFileSync(path.join(agentTemplatesDir, f), 'utf8'), false);
      }
    }
  }
  scarLedger.initLedger({ root: wsRoot, stateDir: paths.stateDir });

  return { ok: true, root: wsRoot, stateDir: relPosix(wsRoot, paths.stateDir), created, skipped };
}

function cmdInit(root, flags) {
  const out = initWorkspace(root, {
    force: flagBool(flags, 'force'),
    skipRules: flagBool(flags, 'no-rules'),
  });
  if (flagBool(flags, 'json')) printJson(out);
  else {
    process.stdout.write(`Initialized Genesis Agent OS in ${out.root}\n`);
    process.stdout.write(`  Created (${out.created.length}): ${out.created.join(', ') || 'none'}\n`);
    if (out.skipped.length) process.stdout.write(`  Preserved existing (${out.skipped.length}): ${out.skipped.join(', ')}\n`);
  }
  return 0;
}

function cmdIndex(root, flags) {
  const { index, written } = buildCapabilityIndex({ root, write: flagBool(flags, 'write') });
  if (flagBool(flags, 'json')) {
    printJson({ ok: true, buildDurationMs: index.buildDurationMs, counts: index.counts, written });
  } else {
    const c = index.counts;
    process.stdout.write(
      `Indexed workspace in ${index.buildDurationMs} ms: ${c.rules} rules, ${c.skills} skills, ${c.agents} agents, ${c.docs} docs, ${c.packages} packages, ${c.scripts} scripts (${c.invertedTerms} terms)\n`
    );
    if (written) {
      process.stdout.write(`  Wrote ${written.indexPath} (${written.indexBytes} B) and ${written.markdownPath} (${written.markdownBytes} B)\n`);
    }
  }
  return 0;
}

function cmdRoute(root, positionals, flags) {
  const query = positionals.slice(1).join(' ').trim();
  if (!query) {
    process.stderr.write('Usage: genesis-agent-os route "<query>" [--compact] [--json]\n');
    return 2;
  }
  const res = routeQuery(query, { root, compact: flagBool(flags, 'compact') });
  if (flagBool(flags, 'json')) printJson(res);
  else if (flagBool(flags, 'compact')) process.stdout.write(res.compact + '\n');
  else {
    process.stdout.write(res.compact + '\n');
    if (res.topScripts.length) {
      process.stdout.write(`Scripts: ${res.topScripts.map(s => s.path).join(', ')}\n`);
    }
  }
  return 0;
}

function cmdCompile(root, positionals, flags) {
  const objective = positionals.slice(1).join(' ').trim();
  if (!objective) {
    process.stderr.write('Usage: genesis-agent-os compile "<objective>" [--compact] [--json] [--scenario <name>]\n');
    return 2;
  }
  const ownedFiles = flagStr(flags, 'owned') ? flagStr(flags, 'owned').split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const bp = compileExecutionPlan(objective, {
    root,
    scenario: flagStr(flags, 'scenario'),
    ownedFiles,
    compact: flagBool(flags, 'compact'),
  });
  if (flagBool(flags, 'json')) printJson(bp);
  else process.stdout.write(bp.compact + '\n');
  return bp.L1_scenario.contractValid ? 0 : 1;
}

function cmdPrompt(root, positionals, flags) {
  const objective = positionals.slice(1).join(' ').trim();
  if (!objective) {
    process.stderr.write('Usage: genesis-agent-os prompt "<objective>" [--tier auto|micro|standard|full] [--out <file>] [--lint]\n');
    return 2;
  }
  const ownedFiles = flagStr(flags, 'owned') ? flagStr(flags, 'owned').split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const res = compileTaskPrompt(objective, {
    root,
    tier: flagStr(flags, 'tier', 'auto'),
    out: flagStr(flags, 'out'),
    lint: flagBool(flags, 'lint') || true,
    ownedFiles,
  });
  if (flagBool(flags, 'json')) {
    printJson(res);
  } else if (res.outPath) {
    process.stdout.write(`Wrote ${res.outPath} (${res.metrics.bytes} B, tier=${res.tier}, lint=${res.lint ? res.lint.msg : 'skipped'})\n`);
  } else {
    process.stdout.write(res.markdown);
    if (flagBool(flags, 'lint') && res.lint) {
      process.stderr.write(`\n[lint] ${res.lint.msg}\n`);
    }
  }
  return res.lint && !res.lint.ok ? res.lint.code : 0;
}

function cmdLint(root, positionals, flags) {
  const file = positionals[1];
  if (!file) {
    process.stderr.write('Usage: genesis-agent-os lint <file.md> [--min-unasked <N>] [--tier micro|standard|full] [--json]\n');
    return 2;
  }
  const res = lintPromptFile(file, {
    root,
    minUnasked: flagNum(flags, 'min-unasked', 5),
    tier: flagStr(flags, 'tier'),
  });
  if (flagBool(flags, 'json')) printJson(res);
  else {
    process.stdout.write(res.msg + '\n');
    for (const f of (res.findings || [])) process.stdout.write(`  - ${f}\n`);
  }
  return res.code;
}

function cmdAudit(root, flags) {
  const res = auditWorkspace({ root, failOn: flagStr(flags, 'fail-on') });
  if (flagBool(flags, 'json')) printJson(res);
  else {
    const s = res.summary;
    process.stdout.write(
      `Audit (${res.durationMs} ms, ${res.filesScanned} files): ${s.totalFindings} finding(s) [P0=${s.bySeverity.P0} P1=${s.bySeverity.P1} P2=${s.bySeverity.P2} P3=${s.bySeverity.P3}] · core=${s.totalCoreBytes}B (~${s.totalCoreTokens} tok)\n`
    );
    for (const f of res.findings.slice(0, 30)) {
      process.stdout.write(`  [${f.severity}] ${f.code} (${f.file}): ${f.detail}\n`);
    }
  }
  return res.exitCode;
}

function cmdOrganize(root, flags) {
  const { plan, writtenPath } = auditOrganization({ root, write: flagBool(flags, 'write') });
  const doVerify = flagBool(flags, 'verify-safe');
  const safety = doVerify ? verifyPlanSafe(plan, { root, allowEmpty: true }) : plan.safetyVerification;
  if (flagBool(flags, 'json')) {
    printJson({ plan, writtenPath, safety });
  } else {
    const s = plan.summary;
    process.stdout.write(
      `Organize dry-run (${plan.durationMs} ms, 0 files mutated): ${s.totalProposedActions} proposed action(s), ${s.reclaimableBytes} B (~${s.reclaimableEstTokens} est. tok) reclaimable\n`
    );
    process.stdout.write(`  Empty stubs: ${s.emptySkillStubsCount} | .bak/.proposed: ${s.bakAndProposedCount} | >24KB nested rules: ${s.nestedOver24KBCount}\n`);
    if (writtenPath) process.stdout.write(`  Plan written to: ${writtenPath}\n`);
    if (doVerify) {
      process.stdout.write(`  verifyPlanSafe: ${safety.safe ? 'PASS' : 'FAIL'} (checked=${safety.checkedActionCount}, violations=${safety.violations.length})\n`);
    }
  }
  return safety.safe ? 0 : (safety.code || 1);
}

function cmdSwarmCheck(root, flags) {
  if (flagBool(flags, 'selftest')) {
    const st = runSwarmSelftest();
    if (flagBool(flags, 'json')) printJson(st);
    else {
      for (const c of st.checks) process.stdout.write(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' :: ' + c.detail : ''}\n`);
      process.stdout.write(`swarm-check selftest: ${st.passed}/${st.total} passed\n`);
    }
    return st.ok ? 0 : 1;
  }
  const planFile = flagStr(flags, 'plan');
  if (!planFile) {
    process.stderr.write('Usage: genesis-agent-os swarm-check --plan <file.json> | --selftest\n');
    return 2;
  }
  const abs = path.isAbsolute(planFile) ? planFile : path.resolve(resolveRoot(root), planFile);
  if (!fs.existsSync(abs)) {
    process.stderr.write(`Plan file not found: ${abs}\n`);
    return 2;
  }
  const plan = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const res = validateSwarmPlan(plan);
  if (flagBool(flags, 'json')) printJson(res);
  else {
    process.stdout.write(`swarm-check: ${res.ok ? 'PASS' : 'FAIL'} (${res.workersChecked} workers checked, ${res.findings.length} findings)\n`);
    for (const f of res.findings) process.stdout.write(`  - ${f}\n`);
  }
  return res.code;
}

function cmdRl(root, positionals, flags) {
  const sub = positionals[1];
  const asJson = flagBool(flags, 'json');
  const parseWaste = () => {
    const w = flagStr(flags, 'waste');
    if (!w) return undefined;
    return w.split(',').map(s => s.trim()).filter(Boolean);
  };

  try {
    if (sub === 'score') {
      const res = rlEngine.computeReward({
        authorAgent: flagStr(flags, 'author', 'author-1'),
        verifierAgent: flagStr(flags, 'verifier', null),
        verified: flagBool(flags, 'verified'),
        requiredChecksPassed: flagNum(flags, 'passed', 0),
        requiredChecksTotal: flagNum(flags, 'total', 0),
        floorMarginNorm: flagNum(flags, 'margin', 0),
        errorsCount: flagNum(flags, 'errors', 0),
        wasteEvents: parseWaste(),
        evidenceHash: flagStr(flags, 'evidence', null),
        evidencePath: flagStr(flags, 'evidence-file', null),
        verifyEvidenceFile: flagBool(flags, 'verify-file'),
      });
      if (asJson) printJson(res);
      else process.stdout.write(`RL score: reward=${res.reward} status=${res.status} capped=${res.positiveCreditCapped} reasons=[${res.gateReasons.join(',')}]\n`);
      return 0;
    }
    if (sub === 'record') {
      const res = rlEngine.recordOutcome({
        utilityId: flagStr(flags, 'utility'),
        domain: flagStr(flags, 'domain', 'general'),
        taskId: flagStr(flags, 'task'),
        authorAgent: flagStr(flags, 'author'),
        verifierAgent: flagStr(flags, 'verifier', null),
        verified: flagBool(flags, 'verified'),
        requiredChecksPassed: flagNum(flags, 'passed', 0),
        requiredChecksTotal: flagNum(flags, 'total', 0),
        floorMarginNorm: flagNum(flags, 'margin', 0),
        errorsCount: flagNum(flags, 'errors', 0),
        wasteEvents: parseWaste(),
        evidenceHash: flagStr(flags, 'evidence', null),
        evidencePath: flagStr(flags, 'evidence-file', null),
        verifyEvidenceFile: flagBool(flags, 'verify-file'),
      }, { root });
      if (asJson) printJson(res);
      else process.stdout.write(`Recorded ${res.episode.episodeId}: reward=${res.episode.reward} status=${res.episode.status} utilityStatus=${res.utility.status}\n`);
      return 0;
    }
    if (sub === 'rank') {
      const res = rlEngine.rankUtilities({
        root,
        domain: flagStr(flags, 'domain', '*'),
        includeDemoted: flagBool(flags, 'include-demoted'),
        limit: flagNum(flags, 'limit', 20),
      });
      if (asJson) printJson(res);
      else {
        process.stdout.write(`RL Rank (domain=${res.domain}, episodes=${res.totalEpisodes}):\n`);
        for (const u of res.utilities) {
          process.stdout.write(`  - ${u.id} [${u.status}] avg=${u.avgReward} ema=${u.emaReward} ucb=${u.ucbScore} tasks=${u.distinctVerifiedTasks}\n`);
        }
      }
      return 0;
    }
    if (sub === 'waste') {
      const res = rlEngine.wasteReport({ root });
      if (asJson) printJson(res);
      else {
        process.stdout.write(`RL Waste Report: ${res.totalEvents} event(s), totalPenalty=${res.totalPenalty}\n`);
        for (const it of res.items) {
          process.stdout.write(`  - ${it.type}: count=${it.count} penalty=${it.totalPenalty} -> ${it.remediation}\n`);
        }
      }
      return 0;
    }
    if (sub === 'rollback') {
      const res = rlEngine.rollbackUtility(flagStr(flags, 'utility'), flagStr(flags, 'reason', 'manual rollback'), { root });
      if (asJson) printJson(res);
      else process.stdout.write(`Rolled back ${res.id}: ${res.previousStatus} -> ${res.status} (${res.reason})\n`);
      return 0;
    }
    process.stderr.write('Usage: genesis-agent-os rl <score|record|rank|waste|rollback> [flags]\n');
    return 2;
  } catch (err) {
    if (asJson) printJson({ ok: false, code: err.code || 'ERROR', error: err.message });
    else process.stderr.write(`RL error: ${err.message}\n`);
    return 1;
  }
}

function cmdTeach(root, positionals, flags) {
  const sub = positionals[1];
  const asJson = flagBool(flags, 'json');
  try {
    if (sub === 'add') {
      const rec = teachBus.addLesson({
        id: flagStr(flags, 'id'),
        domain: flagStr(flags, 'domain', 'general'),
        teacherAgent: flagStr(flags, 'teacher'),
        triggerTags: flagStr(flags, 'tags', ''),
        doRule: flagStr(flags, 'do'),
        dontRule: flagStr(flags, 'dont'),
        evidenceHash: flagStr(flags, 'evidence'),
        boardSeq: flagNum(flags, 'seq', null),
      }, { root });
      if (asJson) printJson(rec);
      else process.stdout.write(`Added lesson ${rec.id} [${rec.status}] (${rec.domain})\n`);
      return 0;
    }
    if (sub === 'pull') {
      const res = teachBus.pullLessons({
        domain: flagStr(flags, 'domain', '*'),
        tags: flagStr(flags, 'tags', ''),
        query: flagStr(flags, 'query', ''),
        limit: flagNum(flags, 'limit', 3),
      }, { root });
      if (asJson) printJson(res);
      else process.stdout.write((res.formatted || '(no matching peer lessons)') + `\n[${res.count} lesson(s), ~${res.estTokens}/${res.maxTokens} est. tok]\n`);
      return 0;
    }
    if (sub === 'endorse') {
      const res = teachBus.endorseLesson({
        id: flagStr(flags, 'id'),
        verifierAgent: flagStr(flags, 'verifier'),
        taskId: flagStr(flags, 'task'),
        evidenceHash: flagStr(flags, 'evidence'),
        note: flagStr(flags, 'note'),
      }, { root });
      if (asJson) printJson(res);
      else process.stdout.write(`Endorsed ${res.id}: ${res.previousStatus} -> ${res.status} (${res.distinctTaskEndorsements} distinct tasks)\n`);
      return 0;
    }
    if (sub === 'refute') {
      const res = teachBus.refuteLesson({
        id: flagStr(flags, 'id'),
        verifierAgent: flagStr(flags, 'verifier'),
        reason: flagStr(flags, 'reason'),
        taskId: flagStr(flags, 'task'),
        evidenceHash: flagStr(flags, 'evidence'),
      }, { root });
      if (asJson) printJson(res);
      else process.stdout.write(`Refuted ${res.id}: ${res.previousStatus} -> ${res.status}\n`);
      return 0;
    }
    if (sub === 'distill') {
      const res = teachBus.distillLessons({ root, maxBytes: flagNum(flags, 'max-bytes', 2000) });
      if (asJson) printJson(res);
      else process.stdout.write(res.markdown);
      return 0;
    }
    process.stderr.write('Usage: genesis-agent-os teach <add|pull|endorse|refute|distill> [flags]\n');
    return 2;
  } catch (err) {
    if (asJson) printJson({ ok: false, code: err.code || 'ERROR', error: err.message });
    else process.stderr.write(`Teach error: ${err.message}\n`);
    return 1;
  }
}

function cmdEval(root, flags) {
  const res = runPromptEval({ root, write: flagBool(flags, 'write') });
  if (flagBool(flags, 'json')) printJson(res);
  else {
    process.stdout.write(
      `Eval (${res.evaluationScope}, holdoutUnseenVerified=${res.holdoutUnseenVerified}): ${res.passedCases}/${res.totalCases} passed (${res.totalChecksRun} checks in ${res.durationMs} ms)\n`
    );
    for (const r of res.results) {
      if (!r.pass) process.stdout.write(`  FAIL ${r.id}: ${r.failures.join('; ')}\n`);
    }
  }
  return res.code;
}

/**
 * Full offline E2E walkthrough inside a fresh temp directory (cleaned up automatically).
 */
function runDemoWalkthrough() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-agent-os-demo-'));
  try {
    // Seed a realistic mini project inside the fresh temp workspace
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.agents/skills/code-review'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.claude/agents'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0', scripts: { test: 'node --check src/parser.cjs' } }, null, 2));
    fs.writeFileSync(path.join(tmpDir, 'README.md'), '# Demo App\nPortable sample repository for Genesis Agent OS.\n');
    fs.writeFileSync(path.join(tmpDir, 'src/parser.cjs'), 'module.exports = { parse: x => String(x).trim() };\n');
    fs.writeFileSync(path.join(tmpDir, 'src/renderer.cjs'), 'module.exports = { render: x => `[${x}]` };\n');
    fs.writeFileSync(path.join(tmpDir, 'src/legacy.bak'), 'old backup\n');
    fs.writeFileSync(
      path.join(tmpDir, '.agents/skills/code-review/SKILL.md'),
      '---\nname: code-review\ndescription: Independent verification workflow for parser and renderer changes.\n---\n# Code Review\nRun checks before sign-off.\n'
    );
    fs.writeFileSync(
      path.join(tmpDir, '.claude/agents/verifier.md'),
      '---\nname: verifier\nmodel: inherit\ndescription: Independent high-tier verifier agent.\n---\n# Verifier\n'
    );

    // 1. init + index
    initWorkspace(tmpDir, { force: false, skipRules: false });
    const indexed = buildCapabilityIndex({ root: tmpDir, write: true });

    // 2. route (< 50 ms, < 350 compact tokens)
    const routed = routeQuery('implement parser and renderer with code-review', { root: tmpDir, compact: true });

    // 3. compile 6-layer execution blueprint
    const blueprint = compileExecutionPlan('Implement parser and renderer in parallel', {
      root: tmpDir,
      ownedFiles: ['src/parser.cjs', 'src/renderer.cjs'],
    });

    // 4. prompt (micro + full) + 8-gate lint
    const micro = compileTaskPrompt('Change one visible label', { root: tmpDir, tier: 'auto', lint: true, ownedFiles: ['src/parser.cjs'] });
    const full = compileTaskPrompt('Implement parser and renderer in parallel', { root: tmpDir, tier: 'full', lint: true, ownedFiles: ['src/parser.cjs', 'src/renderer.cjs'] });

    // 5. RL anti-gaming record (3 distinct verified tasks -> active) + teach bus add/endorse/pull/distill
    const ev1 = sha256('demo-evidence-1');
    const ev2 = sha256('demo-evidence-2');
    const ev3 = sha256('demo-evidence-3');
    rlEngine.recordOutcome({ utilityId: 'skill:code-review', domain: 'verification', taskId: 'demo-1', authorAgent: 'author-1', verifierAgent: 'verifier-1', verified: true, requiredChecksPassed: 3, requiredChecksTotal: 3, evidenceHash: ev1 }, { root: tmpDir });
    rlEngine.recordOutcome({ utilityId: 'skill:code-review', domain: 'verification', taskId: 'demo-2', authorAgent: 'author-1', verifierAgent: 'verifier-1', verified: true, requiredChecksPassed: 3, requiredChecksTotal: 3, evidenceHash: ev2 }, { root: tmpDir });
    const rl3 = rlEngine.recordOutcome({ utilityId: 'skill:code-review', domain: 'verification', taskId: 'demo-3', authorAgent: 'author-1', verifierAgent: 'verifier-1', verified: true, requiredChecksPassed: 3, requiredChecksTotal: 3, evidenceHash: ev3 }, { root: tmpDir });

    const lesson = teachBus.addLesson({
      domain: 'verification',
      teacherAgent: 'author-1',
      triggerTags: ['parser', 'renderer', 'verification'],
      doRule: 'Keep parallel parser and renderer ownership strictly disjoint with workspace share',
      dontRule: 'Do not self-grade or share write ownership in the same wave',
      evidenceHash: ev1,
    }, { root: tmpDir });
    const endorsed = teachBus.endorseLesson({ id: lesson.id, verifierAgent: 'verifier-1', taskId: 'demo-1', evidenceHash: ev1 }, { root: tmpDir });
    const pulled = teachBus.pullLessons({ domain: 'verification', query: 'parser' }, { root: tmpDir });
    const digest = teachBus.distillLessons({ root: tmpDir });

    // 6. audit + organize --verify-safe
    const audited = auditWorkspace({ root: tmpDir });
    const organized = auditOrganization({ root: tmpDir, write: true });
    const safeCheck = verifyPlanSafe(organized.plan, { root: tmpDir, allowEmpty: false });

    const checks = {
      indexBuilt: indexed.index.counts.skills === 1 && indexed.index.counts.agents === 1,
      routeFastAndCompact: routed.latencyMs < 50 && routed.compactEstTokens < 350,
      blueprintValid: blueprint.L1_scenario.contractValid === true && blueprint.L1_scenario.scenario === 'parallel-swarm-2',
      microValid: micro.tier === 'micro' && micro.metrics.bytes <= 3072 && micro.lint.ok === true,
      fullValid: full.tier === 'full' && full.lint.ok === true && full.lint.passedGates === 8,
      rlPromoted: rl3.utility.status === 'active' && rl3.utility.distinctVerifiedTasks === 3,
      teachVerifiedAndBounded: endorsed.status === 'verified' && pulled.estTokens <= 180 && digest.bytes < 2048,
      auditFoundBak: audited.summary.bakClutterCount === 1,
      organizeSafeDryRun: organized.plan.filesMutatedOnDisk === 0 && safeCheck.safe === true,
    };

    const ok = Object.values(checks).every(Boolean);
    return {
      ok,
      tempCleaned: true,
      indexMs: indexed.index.buildDurationMs,
      routeMs: routed.latencyMs,
      compactTokens: routed.compactEstTokens,
      microBytes: micro.metrics.bytes,
      fullBytes: full.metrics.bytes,
      checks,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function cmdDemo(flags) {
  const res = runDemoWalkthrough();
  if (flagBool(flags, 'json')) printJson(res);
  else {
    process.stdout.write(`Genesis Agent OS offline temp-dir E2E demo: ${res.ok ? 'PASS' : 'FAIL'}\n`);
    process.stdout.write(`  index=${res.indexMs}ms | route=${res.routeMs}ms (${res.compactTokens} tok) | micro=${res.microBytes}B | full=${res.fullBytes}B\n`);
    for (const [k, v] of Object.entries(res.checks)) {
      process.stdout.write(`  ${v ? 'PASS' : 'FAIL'} ${k}\n`);
    }
  }
  return res.ok ? 0 : 1;
}

function cmdVerify(flags) {
  const swarm = runSwarmSelftest();
  const evalRes = runPromptEval();
  const demo = runDemoWalkthrough();
  const rt = redteamFuzzer.runRedteamSuite();
  const frAudit = frontierAudit.auditFrontierPrompt('fixture.md', frontierAudit.buildValidFrontierFixture(), { verifyPaths: false });
  const ok = swarm.ok && evalRes.ok && demo.ok && rt.ok && frAudit.ok;
  const summary = {
    ok,
    swarmSelftest: { ok: swarm.ok, passed: swarm.passed, total: swarm.total },
    promptEval: {
      ok: evalRes.ok,
      passedCases: evalRes.passedCases,
      totalCases: evalRes.totalCases,
      totalChecksRun: evalRes.totalChecksRun,
      evaluationScope: evalRes.evaluationScope,
      holdoutUnseenVerified: evalRes.holdoutUnseenVerified,
    },
    redteam: { ok: rt.ok, blockedCount: rt.blockedCount, total: rt.total },
    frontier12Gates: { ok: frAudit.ok, passedGates: frAudit.passedGates, totalGates: frAudit.totalGates },
    tempDemo: { ok: demo.ok, routeMs: demo.routeMs, compactTokens: demo.compactTokens, checks: demo.checks },
  };
  if (flagBool(flags, 'json')) printJson(summary);
  else {
    process.stdout.write(`Genesis Agent OS v2.0 verify: ${ok ? 'PASS' : 'FAIL'}\n`);
    process.stdout.write(`  swarm-contract selftest: ${swarm.passed}/${swarm.total}\n`);
    process.stdout.write(`  20-case public eval:     ${evalRes.passedCases}/${evalRes.totalCases} (${evalRes.totalChecksRun} assertions; ${evalRes.evaluationScope})\n`);
    process.stdout.write(`  redteam adversarial:     ${rt.blockedCount}/${rt.total} BLOCKED\n`);
    process.stdout.write(`  12-gate frontier audit:  ${frAudit.passedGates}/${frAudit.totalGates} PASS\n`);
    process.stdout.write(`  temp-dir E2E demo:       ${demo.ok ? 'PASS' : 'FAIL'} (route=${demo.routeMs}ms, compact=${demo.compactTokens} tok)\n`);
  }
  return ok ? 0 : 1;
}

function cmdV2Frontier(cmd, root, positionals, flags) {
  const stateDir = statePaths(root).stateDir;
  const emit = (r, msgFn) => {
    if (flagBool(flags, 'json')) printJson(r);
    else msgFn(r);
  };
  if (cmd === 'frontier-audit') {
    const file = positionals[1];
    if (!file || !fs.existsSync(path.resolve(root, file))) return 2;
    const abs = path.resolve(root, file);
    const r = frontierAudit.auditFrontierPrompt(abs, fs.readFileSync(abs, 'utf8'), { root, strict: true, minUnasked: flagNum(flags, 'min-unasked', 5) });
    emit(r, x => process.stdout.write(`frontier-audit: ${x.ok ? 'PASS' : 'FAIL'} (${x.passedGates}/12 gates)\n`));
    return r.code;
  }
  if (cmd === 'audit-agents') {
    const dir = positionals[1] ? path.resolve(root, positionals[1]) : path.join(root, '.agents', 'agents');
    const r = frontierAudit.auditAgentsRoster(dir);
    emit(r, x => process.stdout.write(`audit-agents: ${x.ok ? 'PASS' : 'FAIL'} (${x.agentsChecked} agents)\n`));
    return r.code;
  }
  if (cmd === 'provenance') {
    const file = positionals[1];
    if (!file || !fs.existsSync(path.resolve(root, file))) return 2;
    const abs = path.resolve(root, file);
    const rcp = flagStr(flags, 'receipt');
    const receiptText = rcp && fs.existsSync(path.resolve(root, rcp)) ? fs.readFileSync(path.resolve(root, rcp), 'utf8') : null;
    const r = claimProvenance.verifyProvenance(fs.readFileSync(abs, 'utf8'), { root, baseDir: path.dirname(abs), receiptText });
    emit(r, x => process.stdout.write(`provenance: ${x.ok ? 'PASS' : 'FAIL'} (${x.counts.verifiedCitations}/${x.counts.citations} citations)\n`));
    return r.exitCode;
  }
  if (cmd === 'blast-radar') {
    const r = blastRadar.scanBlastRadius(positionals.slice(1), { root });
    emit(r, x => process.stdout.write(x.blastSummary10Lines + '\n'));
    return r.exitCode;
  }
  if (cmd === 'scars') {
    const sub = positionals[1];
    if (sub === 'init') { const r = scarLedger.initLedger({ root, stateDir }); emit(r, x => process.stdout.write(`scars init: ${x.total} scars\n`)); return 0; }
    if (sub === 'match') { const h = scarLedger.matchScars(positionals.slice(2).join(' '), { root, stateDir }); emit(h, x => process.stdout.write(`scars match: ${x.length} hit(s)\n`)); return 0; }
    if (sub === 'record') { const r = scarLedger.recordScar({ id: flags.id, tags: flags.tags, symptom: flags.symptom, guard: flags.guard }, { root, stateDir }); emit(r, x => process.stdout.write(x.ok ? `Recorded ${x.entry.id}\n` : `${x.error}\n`)); return r.exitCode; }
    if (sub === 'prevent') { const r = scarLedger.recordPrevention(positionals[2] || flags.id, { root, stateDir }); emit(r, x => process.stdout.write(x.ok ? `Prevented ${x.id}: ${x.preventedCount}\n` : `${x.error}\n`)); return r.exitCode; }
    return 2;
  }
  if (cmd === 'checkpoint') {
    const sub = positionals[1];
    if (sub === 'save') {
      const r = resumeCp.saveCheckpoint({ goal: flags.goal, nextStep: flags.next, contextPct: flags['context-pct'], verifiedCommands: flags.verified ? String(flags.verified).split(';') : [], trackedFiles: flags.files ? String(flags.files).split(',') : [] }, { root, stateDir, file: flags.file });
      emit(r, x => process.stdout.write(x.ok ? `checkpoint saved (${x.bytes}B)\n` : `${x.error}\n`));
      return r.exitCode;
    }
    if (sub === 'resume') {
      const r = resumeCp.resumeCheckpoint({ root, stateDir, file: flags.file });
      emit(r, x => process.stdout.write(`checkpoint resume: fresh=${x.verificationFresh}, drifted=${(x.driftedFiles || []).length}\n`));
      return r.exitCode;
    }
    return 2;
  }
  if (cmd === 'pivot') {
    const r = midtaskPivot.decidePivot({ trigger: flags.trigger, rejectRound: flags['reject-round'], contextPct: flags['context-pct'], quotaMultiplier: flags['quota-x'], quotaWarningIssued: flagBool(flags, 'quota-warned'), attempt: flags.attempt, errorText: flags.error }, { root, stateDir });
    emit(r, x => process.stdout.write(x.ok ? `pivot [${x.trigger}] -> ${x.action}\n` : `${x.error}\n`));
    return r.exitCode;
  }
  if (cmd === 'telemetry') {
    const sub = positionals[1];
    if (sub === 'diff' && positionals[2] && positionals[3]) {
      const a = path.resolve(root, positionals[2]);
      const b = path.resolve(root, positionals[3]);
      if (!fs.existsSync(a) || !fs.existsSync(b)) return 2;
      const r = quotaTelemetry.diffPromptPrefix(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'));
      emit(r, x => process.stdout.write(`telemetry diff: ${x.status} (prefixTokens=${x.commonPrefixTokens})\n`));
      return r.exitCode;
    }
    if (sub === 'burn') {
      const r = quotaTelemetry.estimateQuotaBurn({ reasoningEffort: flags.effort, workerCount: flags.workers, rejectRounds: flags.rounds, quotaWarningIssued: flagBool(flags, 'warned') });
      emit(r, x => process.stdout.write(`telemetry burn: ${x.quotaMultiplier}x (blocked=${x.blockedByPolicy})\n`));
      return r.exitCode;
    }
    return 2;
  }
  if (cmd === 'discover') {
    const r = toolDiscovery.discoverEnvironment({ root });
    if (r.ok && flagBool(flags, 'write')) {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'env-snapshot.json'), JSON.stringify(r.snapshot, null, 2) + '\n', 'utf8');
    }
    emit(r, x => process.stdout.write(x.ok ? `discover: PASS (agents=${x.snapshot.surfaces.agentsCount})\n` : `${x.error}\n`));
    return r.exitCode;
  }
  if (cmd === 'holdouts') {
    const r = holdoutGen.generateHoldouts({ seed: flags.seed, count: flags.count, publicPath: flags.public });
    emit(r, x => process.stdout.write(x.ok ? `holdouts: PASS (seed=${x.seed}, count=${x.count}, categories=${x.categoriesCovered})\n` : `${x.error}\n`));
    return r.exitCode;
  }
  if (cmd === 'export-adk') {
    const r = adkExport.exportAdkWorkflow({ taskName: flags.task, outPath: flags.out });
    emit(r, x => process.stdout.write(`export-adk: PASS (${x.bytes}B)\n`));
    return 0;
  }
  if (cmd === 'gepa') {
    const sub = positionals[1];
    if (sub === 'diagnose' && positionals[2]) {
      const abs = path.resolve(root, positionals[2]);
      if (!fs.existsSync(abs)) return 2;
      const r = gepaReflect.diagnosePromptTrace(abs, fs.readFileSync(abs, 'utf8'), { root });
      emit(r, x => process.stdout.write(`gepa diagnose: ${x.gateScore}/${x.totalGates}\n`));
      return 0;
    }
    if (sub === 'frontier') {
      const fr = gepaReflect.computeParetoFrontier([
        { id: 'v1', gateScore: 8, cachePrefixRatio: 0.2, evalPassRate: 0.8, estTokens: 2200 },
        { id: 'v2', gateScore: 12, cachePrefixRatio: 0.4, evalPassRate: 1.0, estTokens: 1900 },
      ]);
      emit({ frontierIds: fr.map(c => c.id), frontier: fr }, x => process.stdout.write(`gepa frontier: ${x.frontierIds.join(', ')}\n`));
      return 0;
    }
    return 2;
  }
  if (cmd === 'redteam') {
    const r = redteamFuzzer.runRedteamSuite();
    emit(r, x => process.stdout.write(`redteam: ${x.blockedCount}/${x.total} BLOCKED\n`));
    return r.ok ? 0 : 1;
  }
  return null;
}

function main(argv) {
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];
  if (!cmd || cmd === 'help' || flagBool(flags, 'help') || flagBool(flags, 'h')) {
    printHelp();
    return 0;
  }
  const root = flagStr(flags, 'root', process.cwd());
  const v2Code = cmdV2Frontier(cmd, root, positionals, flags);
  if (v2Code !== null) return v2Code;

  switch (cmd) {
    case 'init': return cmdInit(root, flags);
    case 'index': return cmdIndex(root, flags);
    case 'route': return cmdRoute(root, positionals, flags);
    case 'compile': return cmdCompile(root, positionals, flags);
    case 'prompt': return cmdPrompt(root, positionals, flags);
    case 'lint': return cmdLint(root, positionals, flags);
    case 'audit': return cmdAudit(root, flags);
    case 'organize': return cmdOrganize(root, flags);
    case 'swarm-check': return cmdSwarmCheck(root, flags);
    case 'rl': return cmdRl(root, positionals, flags);
    case 'teach': return cmdTeach(root, positionals, flags);
    case 'eval': return cmdEval(root, flags);
    case 'demo': return cmdDemo(flags);
    case 'verify': return cmdVerify(flags);
    default:
      process.stderr.write(`Unknown command: ${cmd}\nRun "genesis-agent-os --help" for usage.\n`);
      return 2;
  }
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main, runDemoWalkthrough };
