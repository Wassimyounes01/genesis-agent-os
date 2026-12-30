#!/usr/bin/env node
'use strict';
/**
 * bin/frontier-autopilot.cjs — Unified Zero-Dependency CLI for Frontier Prompting & Autopilot Kit
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { auditFrontierPrompt, auditAgentsRoster, buildValidFrontierFixture } = require('../lib/frontier-audit.cjs');
const { verifyProvenance } = require('../lib/claim-provenance.cjs');
const { scanBlastRadius } = require('../lib/blast-radar.cjs');
const scarLedger = require('../lib/scar-ledger.cjs');
const checkpoint = require('../lib/resume-checkpoint.cjs');
const { decidePivot } = require('../lib/midtask-pivot.cjs');
const { diffPromptPrefix, estimateQuotaBurn } = require('../lib/quota-telemetry.cjs');
const { discoverEnvironment } = require('../lib/tool-discovery.cjs');
const { generateHoldouts } = require('../lib/holdout-generator.cjs');
const { exportAdkWorkflow } = require('../lib/adk-export.cjs');
const gepa = require('../lib/gepa-reflect.cjs');
const { runRedteamSuite } = require('../lib/redteam-fuzzer.cjs');

const PKG_ROOT = path.resolve(__dirname, '..');
const AGENT_TEMPLATES = path.join(PKG_ROOT, 'templates', 'agents');

function parseArgs(argv) {
  const positionals = [];
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function out(data, flags, lineFn) {
  if (flags.json) process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  else lineFn(data);
}

function printHelp() {
  process.stdout.write([
    'frontier-autopilot v1.0.0 — Zero-Dependency Frontier Prompting & Autopilot Kit',
    '',
    'Usage: frontier-autopilot <command> [args] [--root <dir>] [--json]',
    '',
    'Commands:',
    '  init [--force]                                    Scaffold .autopilot/ scars & .agents/agents/*.md',
    '  audit-prompt <file.md> [--min-unasked N]          Run 12-gate frontier prompt audit (KV prefix, Neon hygiene)',
    '  audit-agents [dir]                                Audit .agents/agents/*.md sandbox & model floor compliance',
    '  provenance <file.md> [--receipt <log>]            Verify path:line, #Lstart-Lend, PASS ratios & SHA-256 digests',
    '  blast-radar <file...>                             Scan static coupling, top 3 riskiest files & runnable checks',
    '  scars <init|match|record|prevent>                 Manage persistent scar immune memory ledger',
    '  checkpoint <save|resume>                          Save <2KB SHA-256 handoff checkpoint or verify resume drift',
    '  pivot --trigger <name> [...]                      Compute deterministic mid-task recovery plan',
    '  telemetry <diff <a.md> <b.md>|burn>               Measure KV-cache common prefix & estimate quota multiplier',
    '  discover [--write]                                Read-only binary, agent, skill & env-presence radar',
    '  holdouts [--seed N] [--count N]                   Generate deterministic unseen adversarial evaluation cases',
    '  export-adk [--task name] [--out file.py]          Export ADK 2.0 JoinNode + Verdict Python workflow',
    '  gepa <diagnose <file.md>|frontier>                Diagnose prompt failures & prune Pareto frontier',
    '  redteam                                           Run 12 live adversarial attacks across enforcement modules',
    '  demo                                              Run offline E2E walkthrough inside a clean temp directory',
    '  verify                                            Execute full 12-module red-team & E2E verification gate',
    '',
  ].join('\n'));
}

function cmdInit(root, flags) {
  const force = Boolean(flags.force);
  const scarRes = scarLedger.initLedger({ root });
  const targetAgentsDir = path.join(root, '.agents', 'agents');
  fs.mkdirSync(targetAgentsDir, { recursive: true });
  const copied = [];
  for (const name of fs.readdirSync(AGENT_TEMPLATES)) {
    const dest = path.join(targetAgentsDir, name);
    if (!fs.existsSync(dest) || force) {
      fs.copyFileSync(path.join(AGENT_TEMPLATES, name), dest);
      copied.push(name);
    }
  }
  const res = { ok: true, root, scarsSeeded: scarRes.total, agentsWritten: copied };
  if (!flags.silent) {
    out(res, flags, r => process.stdout.write(`Initialized .autopilot (${r.scarsSeeded} scars) and .agents/agents (${r.agentsWritten.length} written)\n`));
  }
  return 0;
}

function runDemo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpa-demo-'));
  try {
    cmdInit(tmp, { silent: true });
    const fixturePath = path.join(tmp, 'FRONTIER-PROMPT.md');
    const targetLib = path.join(tmp, 'lib', 'claim-provenance.cjs');
    fs.mkdirSync(path.dirname(targetLib), { recursive: true });
    fs.copyFileSync(path.join(PKG_ROOT, 'lib', 'claim-provenance.cjs'), targetLib);
    fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'bin', 'frontier-autopilot.cjs'), '// stub\n', 'utf8');
    for (const mod of ['blast-radar.cjs', 'scar-ledger.cjs', 'resume-checkpoint.cjs', 'redteam-fuzzer.cjs']) {
      fs.copyFileSync(path.join(PKG_ROOT, 'lib', mod), path.join(tmp, 'lib', mod));
    }
    const fixture = buildValidFrontierFixture() + '\n\nCited evidence: `lib/claim-provenance.cjs:1-20` passes 1/1 PASS.\n';
    fs.writeFileSync(fixturePath, fixture, 'utf8');

    const a = auditFrontierPrompt(fixturePath, fixture, { root: tmp, strict: true, minUnasked: 5 });
    const ag = auditAgentsRoster(path.join(tmp, '.agents', 'agents'));
    const pv = verifyProvenance(fixture, { root: tmp, baseDir: tmp });
    const br = scanBlastRadius([targetLib], { root: tmp });
    const cp = checkpoint.saveCheckpoint({ goal: 'Demo', nextStep: 'Verify', verifiedCommands: ['npm test'], trackedFiles: [targetLib] }, { root: tmp });
    const rs = checkpoint.resumeCheckpoint({ root: tmp });
    const piv = decidePivot({ trigger: 'verifier_reject', rejectRound: 2 }, { root: tmp });
    const hld = generateHoldouts({ seed: 20261126, count: 8 });
    const adk = exportAdkWorkflow({ taskName: 'demo_flow' });
    const rt = runRedteamSuite();

    const checks = {
      audit12Gates: a.ok && a.passedGates === 12,
      agents4Sandboxed: ag.ok && ag.agentsChecked === 4,
      provenancePass: pv.ok,
      blastRadarOk: br.ok,
      checkpointFresh: cp.ok && rs.verificationFresh === true,
      pivotMax2Escalate: piv.action === 'ESCALATE_TO_OWNER',
      holdouts8Unseen: hld.ok && hld.categoriesCovered === 8,
      adkJoinNode: adk.code.includes('JoinNode') && adk.code.includes('MAX_REJECT_ROUNDS = 2'),
      redteam12Blocked: rt.ok && rt.blockedCount === 12,
    };
    return { ok: Object.values(checks).every(Boolean), checks, checkpointBytes: cp.bytes, redteamBlocked: rt.blockedCount };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv) {
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];
  if (!cmd || cmd === 'help' || flags.help || flags.h) { printHelp(); return 0; }
  const root = path.resolve(flags.root || process.cwd());

  if (cmd === 'init') return cmdInit(root, flags);
  if (cmd === 'audit-prompt') {
    const file = positionals[1];
    if (!file || !fs.existsSync(path.resolve(root, file))) { console.error('Prompt file not found'); return 2; }
    const abs = path.resolve(root, file);
    const res = auditFrontierPrompt(abs, fs.readFileSync(abs, 'utf8'), { root, strict: true, minUnasked: flags['min-unasked'] || 5 });
    out(res, flags, r => console.log(`audit-prompt: ${r.ok ? 'PASS' : 'FAIL'} (${r.passedGates}/12 gates, cacheRatio=${r.cachePrefixRatio})`));
    return res.code;
  }
  if (cmd === 'audit-agents') {
    const dir = positionals[1] ? path.resolve(root, positionals[1]) : path.join(root, '.agents', 'agents');
    const res = auditAgentsRoster(dir);
    out(res, flags, r => console.log(`audit-agents: ${r.ok ? 'PASS' : 'FAIL'} (${r.agentsChecked} agents)`));
    return res.code;
  }
  if (cmd === 'provenance') {
    const file = positionals[1];
    if (!file || !fs.existsSync(path.resolve(root, file))) { console.error('Target file not found'); return 2; }
    const abs = path.resolve(root, file);
    const receiptText = flags.receipt && fs.existsSync(path.resolve(root, flags.receipt))
      ? fs.readFileSync(path.resolve(root, flags.receipt), 'utf8')
      : null;
    const res = verifyProvenance(fs.readFileSync(abs, 'utf8'), { root, baseDir: path.dirname(abs), receiptText });
    out(res, flags, r => console.log(`provenance: ${r.ok ? 'PASS' : 'FAIL'} (${r.counts.verifiedCitations}/${r.counts.citations} citations, failures=${r.counts.failures})`));
    return res.exitCode;
  }
  if (cmd === 'blast-radar') {
    const res = scanBlastRadius(positionals.slice(1), { root });
    out(res, flags, r => console.log(r.blastSummary10Lines));
    return res.exitCode;
  }
  if (cmd === 'scars') {
    const sub = positionals[1];
    if (sub === 'init') { const r = scarLedger.initLedger({ root }); out(r, flags, x => console.log(`scars init: ${x.total} scars`)); return 0; }
    if (sub === 'match') { const hits = scarLedger.matchScars(positionals.slice(2).join(' '), { root }); out(hits, flags, h => console.log(`scars match: ${h.length} hit(s)`)); return 0; }
    if (sub === 'record') { const r = scarLedger.recordScar({ id: flags.id, tags: flags.tags, symptom: flags.symptom, guard: flags.guard }, { root }); out(r, flags, x => console.log(x.ok ? `Recorded ${x.entry.id}` : x.error)); return r.exitCode; }
    if (sub === 'prevent') { const r = scarLedger.recordPrevention(positionals[2] || flags.id, { root }); out(r, flags, x => console.log(x.ok ? `Prevented ${x.id}: ${x.preventedCount}` : x.error)); return r.exitCode; }
    console.error('scars requires init|match|record|prevent'); return 2;
  }
  if (cmd === 'checkpoint') {
    const sub = positionals[1];
    if (sub === 'save') {
      const r = checkpoint.saveCheckpoint({ goal: flags.goal, nextStep: flags.next, contextPct: flags['context-pct'], verifiedCommands: flags.verified ? String(flags.verified).split(';') : [], trackedFiles: flags.files ? String(flags.files).split(',') : [] }, { root, file: flags.file });
      out(r, flags, x => console.log(x.ok ? `checkpoint saved (${x.bytes}B)` : x.error));
      return r.exitCode;
    }
    if (sub === 'resume') {
      const r = checkpoint.resumeCheckpoint({ root, file: flags.file });
      out(r, flags, x => console.log(`checkpoint resume: fresh=${x.verificationFresh}, drifted=${(x.driftedFiles || []).length}`));
      return r.exitCode;
    }
    return 2;
  }
  if (cmd === 'pivot') {
    const r = decidePivot({ trigger: flags.trigger, rejectRound: flags['reject-round'], contextPct: flags['context-pct'], quotaMultiplier: flags['quota-x'], quotaWarningIssued: Boolean(flags['quota-warned']), attempt: flags.attempt, errorText: flags.error }, { root });
    out(r, flags, x => console.log(x.ok ? `pivot [${x.trigger}] -> ${x.action}` : x.error));
    return r.exitCode;
  }
  if (cmd === 'telemetry') {
    const sub = positionals[1];
    if (sub === 'diff' && positionals[2] && positionals[3]) {
      const a = path.resolve(root, positionals[2]);
      const b = path.resolve(root, positionals[3]);
      if (!fs.existsSync(a) || !fs.existsSync(b)) return 2;
      const r = diffPromptPrefix(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'));
      out(r, flags, x => console.log(`telemetry diff: ${x.status} (prefixTokens=${x.commonPrefixTokens})`));
      return r.exitCode;
    }
    if (sub === 'burn') {
      const r = estimateQuotaBurn({ reasoningEffort: flags.effort, workerCount: flags.workers, rejectRounds: flags.rounds, quotaWarningIssued: Boolean(flags.warned) });
      out(r, flags, x => console.log(`telemetry burn: ${x.quotaMultiplier}x (blocked=${x.blockedByPolicy})`));
      return r.exitCode;
    }
    return 2;
  }
  if (cmd === 'discover') {
    const r = discoverEnvironment({ root });
    if (r.ok && flags.write) {
      const outPath = path.join(root, '.autopilot', 'env-snapshot.json');
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(r.snapshot, null, 2) + '\n', 'utf8');
    }
    out(r, flags, x => console.log(x.ok ? `discover: PASS (agents=${x.snapshot.surfaces.agentsCount}, node=${x.snapshot.platform.nodeVersion})` : x.error));
    return r.exitCode;
  }
  if (cmd === 'holdouts') {
    const r = generateHoldouts({ seed: flags.seed, count: flags.count, publicPath: flags.public });
    out(r, flags, x => console.log(x.ok ? `holdouts: PASS (seed=${x.seed}, count=${x.count}, categories=${x.categoriesCovered})` : x.error));
    return r.exitCode;
  }
  if (cmd === 'export-adk') {
    const r = exportAdkWorkflow({ taskName: flags.task, outPath: flags.out });
    out(r, flags, x => console.log(`export-adk: PASS (${x.bytes}B${x.outPath ? ` -> ${x.outPath}` : ''})`));
    return 0;
  }
  if (cmd === 'gepa') {
    const sub = positionals[1];
    if (sub === 'diagnose' && positionals[2]) {
      const abs = path.resolve(root, positionals[2]);
      if (!fs.existsSync(abs)) return 2;
      const r = gepa.diagnosePromptTrace(abs, fs.readFileSync(abs, 'utf8'), { root });
      out(r, flags, x => console.log(`gepa diagnose: ${x.gateScore}/${x.totalGates} gates (${x.proposals.length} proposals)`));
      return 0;
    }
    if (sub === 'frontier') {
      const fr = gepa.computeParetoFrontier([
        { id: 'v1', gateScore: 8, cachePrefixRatio: 0.2, evalPassRate: 0.8, estTokens: 2200 },
        { id: 'v2', gateScore: 12, cachePrefixRatio: 0.4, evalPassRate: 1.0, estTokens: 1900 },
      ]);
      out({ frontierIds: fr.map(c => c.id), frontier: fr }, flags, x => console.log(`gepa frontier: ${x.frontierIds.join(', ')}`));
      return 0;
    }
    return 2;
  }
  if (cmd === 'redteam') {
    const r = runRedteamSuite();
    out(r, flags, x => console.log(`redteam: ${x.blockedCount}/${x.total} attacks BLOCKED`));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'demo') {
    const r = runDemo();
    out(r, flags, x => console.log(`Frontier Autopilot Kit demo: ${x.ok ? 'PASS' : 'FAIL'} (redteam=${x.redteamBlocked}/12, checkpoint=${x.checkpointBytes}B)`));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'verify') {
    const demo = runDemo();
    const rt = runRedteamSuite();
    const ok = demo.ok && rt.ok;
    out({ ok, demo, redteam: { ok: rt.ok, blockedCount: rt.blockedCount, total: rt.total } }, flags, () => {
      console.log(`Frontier Autopilot Kit verify: ${ok ? 'PASS' : 'FAIL'} (demo=${demo.ok ? 'PASS' : 'FAIL'}, redteam=${rt.blockedCount}/${rt.total} BLOCKED)`);
    });
    return ok ? 0 : 1;
  }

  console.error(`Unknown command: ${cmd}`);
  return 2;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main, runDemo };
