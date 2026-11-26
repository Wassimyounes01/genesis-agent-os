'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { sha256 } = require('../lib/fs-safe.cjs');
const { auditWorkspace, auditOrganization, verifyPlanSafe } = require('../lib/workspace-audit.cjs');
const { runPromptEval, EVALUATION_SCOPE } = require('../lib/prompt-eval.cjs');

const PKG_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(PKG_ROOT, 'bin/genesis-agent-os.cjs');
const PUBLISH_PATH = path.join(PKG_ROOT, 'scripts/publish-github-api.cjs');

function runCli(args, cwd = PKG_ROOT) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('workspace-audit catches rule caps, broken links, empty stubs, model floor drift, .bak clutter, and blocks traversal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaos-audit-'));
  try {
    fs.mkdirSync(path.join(dir, '.claude/skills/empty-stub'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\nSee [missing](missing-doc.md).\n' + 'x'.repeat(24500));
    fs.writeFileSync(path.join(dir, '.claude/agents/bad-agent.md'), '---\nname: bad-agent\nmodel: sonnet\n---\n# Bad\n');
    fs.writeFileSync(path.join(dir, 'src/old.cjs.bak'), 'backup\n');
    fs.writeFileSync(path.join(dir, 'src/live.cjs'), 'module.exports = 1;\n');

    const audited = auditWorkspace({ root: dir, failOn: 'P1' });
    const codes = new Set(audited.findings.map(f => f.code));
    assert.ok(codes.has('rule-over-24kb'));
    assert.ok(codes.has('broken-rule-link'));
    assert.ok(codes.has('empty-skill-stub'));
    assert.ok(codes.has('agent-model-floor-violation'));
    assert.ok(codes.has('bak-or-proposed-clutter'));
    assert.equal(audited.exitCode, 1);

    // Organize produces reversible dry-run plan (0 files mutated on disk)
    const { plan } = auditOrganization({ root: dir, write: true });
    assert.equal(plan.filesMutatedOnDisk, 0);
    assert.equal(plan.dryRunOnly, true);
    assert.equal(plan.summary.emptySkillStubsCount, 1);
    assert.equal(plan.summary.bakAndProposedCount, 1);
    assert.equal(plan.safetyVerification.safe, true);
    assert.ok(fs.existsSync(path.join(dir, 'src/old.cjs.bak')), 'dry-run must never delete files');

    // Path traversal & protected file attacks must be rejected by verifyPlanSafe
    for (const badPath of ['../AGENTS.md', 'src/../AGENTS.md', 'src//old.cjs.bak', 'src/./old.cjs.bak', 'AGENTS.md', 'GENESIS-HISTORY.md']) {
      const v = verifyPlanSafe({ actions: [{ path: badPath, action: 'safe_archive' }] }, { root: dir });
      assert.equal(v.safe, false, `expected verifyPlanSafe to reject ${badPath}`);
      assert.equal(v.code, 1);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prompt-eval runs all 20 public regression cases with explicit non-holdout honesty scope', () => {
  const res = runPromptEval();
  assert.equal(res.ok, true, JSON.stringify(res.results.filter(r => !r.pass)));
  assert.equal(res.totalCases, 20);
  assert.equal(res.passedCases, 20);
  assert.equal(res.evaluationScope, EVALUATION_SCOPE);
  assert.equal(res.holdoutUnseenVerified, false);
});

test('live CLI subprocess executes every subcommand cleanly inside a fresh temp user folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaos-cli-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents/skills/test-guard'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'user-cli-test', version: '1.0.0' }));
    fs.writeFileSync(path.join(dir, 'src/alpha.cjs'), 'module.exports = { a: 1 };\n');
    fs.writeFileSync(path.join(dir, 'src/beta.cjs'), 'module.exports = { b: 2 };\n');
    fs.writeFileSync(path.join(dir, 'src/old.bak'), 'stale\n');
    fs.writeFileSync(path.join(dir, '.agents/skills/test-guard/SKILL.md'), '---\nname: test-guard\ndescription: Guard tests.\n---\n# Guard\n');

    const initOut = JSON.parse(runCli(['init', '--root', dir, '--json']));
    assert.equal(initOut.ok, true);
    assert.ok(fs.existsSync(path.join(dir, 'AGENTS.md')));
    assert.ok(fs.existsSync(path.join(dir, 'CLAUDE.md')));

    const idxOut = JSON.parse(runCli(['index', '--write', '--root', dir, '--json']));
    assert.equal(idxOut.ok, true);
    assert.equal(idxOut.counts.skills, 1);

    const routeOut = JSON.parse(runCli(['route', 'guard tests for alpha', '--compact', '--root', dir, '--json']));
    assert.ok(routeOut.latencyMs < 50);
    assert.ok(routeOut.compactEstTokens < 350);

    const compOut = JSON.parse(runCli(['compile', 'implement alpha and beta in parallel', '--owned', 'src/alpha.cjs,src/beta.cjs', '--root', dir, '--json']));
    assert.equal(compOut.L1_scenario.contractValid, true);
    assert.equal(compOut.L1_scenario.scenario, 'parallel-swarm-2');

    const promptOut = JSON.parse(runCli(['prompt', 'implement alpha and beta in parallel', '--tier', 'full', '--owned', 'src/alpha.cjs,src/beta.cjs', '--out', 'GENESIS-CLI.md', '--lint', '--root', dir, '--json']));
    assert.equal(promptOut.lint.ok, true);
    assert.equal(promptOut.lint.passedGates, 8);

    const lintOut = JSON.parse(runCli(['lint', 'GENESIS-CLI.md', '--min-unasked', '5', '--root', dir, '--json']));
    assert.equal(lintOut.ok, true);
    assert.equal(lintOut.passedGates, 8);

    const auditOut = JSON.parse(runCli(['audit', '--root', dir, '--json']));
    assert.equal(auditOut.summary.bakClutterCount, 1);

    const orgOut = JSON.parse(runCli(['organize', '--write', '--verify-safe', '--root', dir, '--json']));
    assert.equal(orgOut.safety.safe, true);
    assert.equal(orgOut.plan.filesMutatedOnDisk, 0);

    const swarmOut = JSON.parse(runCli(['swarm-check', '--selftest', '--json']));
    assert.equal(swarmOut.ok, true);

    const ev = sha256('cli-evidence');
    const rlScore = JSON.parse(runCli(['rl', 'score', '--author', 'a1', '--verifier', 'v1', '--verified', '--passed', '3', '--total', '3', '--evidence', ev, '--json']));
    assert.equal(rlScore.status, 'verified');
    assert.ok(rlScore.reward > 0);

    const rlRec = JSON.parse(runCli(['rl', 'record', '--utility', 'skill:test-guard', '--domain', 'verification', '--task', 'cli-1', '--author', 'a1', '--verifier', 'v1', '--verified', '--passed', '3', '--total', '3', '--waste', 'repeated_read', '--evidence', ev, '--root', dir, '--json']));
    assert.equal(rlRec.episode.status, 'verified');
    assert.ok(rlRec.episode.reward > 0);

    const rlRank = JSON.parse(runCli(['rl', 'rank', '--domain', 'verification', '--root', dir, '--json']));
    assert.equal(rlRank.utilities.length, 1);

    const rlWaste = JSON.parse(runCli(['rl', 'waste', '--root', dir, '--json']));
    assert.equal(rlWaste.totalEvents, 1);

    const rlRb = JSON.parse(runCli(['rl', 'rollback', '--utility', 'skill:test-guard', '--reason', 'cli rollback check', '--root', dir, '--json']));
    assert.equal(rlRb.status, 'demoted');

    const teachAdd = JSON.parse(runCli(['teach', 'add', '--domain', 'verification', '--teacher', 'a1', '--tags', 'alpha,tests', '--do', 'Run node --check before handoff', '--dont', 'Never self-endorse', '--evidence', ev, '--root', dir, '--json']));
    assert.equal(teachAdd.status, 'live-hint');

    const teachEnd = JSON.parse(runCli(['teach', 'endorse', '--id', teachAdd.id, '--verifier', 'v1', '--task', 'cli-1', '--evidence', ev, '--root', dir, '--json']));
    assert.equal(teachEnd.status, 'verified');

    const teachPull = JSON.parse(runCli(['teach', 'pull', '--domain', 'verification', '--tags', 'alpha', '--root', dir, '--json']));
    assert.equal(teachPull.count, 1);
    assert.ok(teachPull.estTokens <= 180);

    const teachDistill = JSON.parse(runCli(['teach', 'distill', '--root', dir, '--json']));
    assert.ok(teachDistill.bytes < 2048);

    const teachRefute = JSON.parse(runCli(['teach', 'refute', '--id', teachAdd.id, '--verifier', 'v2', '--reason', 'superseded by stricter rule', '--root', dir, '--json']));
    assert.equal(teachRefute.status, 'refuted');

    const evalOut = JSON.parse(runCli(['eval', '--json']));
    assert.equal(evalOut.passedCases, 20);

    const demoOut = JSON.parse(runCli(['demo', '--json']));
    assert.equal(demoOut.ok, true);

    const verifyOut = JSON.parse(runCli(['verify', '--json']));
    assert.equal(verifyOut.ok, true);

    // GitHub API publisher dry-run works offline with zero tokens
    const pubOut = JSON.parse(execFileSync(process.execPath, [PUBLISH_PATH, '--dry-run', '--json'], { cwd: PKG_ROOT, encoding: 'utf8' }));
    assert.equal(pubOut.ok, true);
    assert.equal(pubOut.dryRun, true);
    assert.ok(pubOut.plan.fileCount >= 20);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
