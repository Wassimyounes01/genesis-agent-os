'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { sha256 } = require('../lib/fs-safe.cjs');
const { buildCapabilityIndex } = require('../lib/capability-index.cjs');
const { routeQuery, COMPACT_TOKEN_BUDGET } = require('../lib/instant-router.cjs');
const { compileExecutionPlan } = require('../lib/layer-orchestrator.cjs');
const { compileTaskPrompt } = require('../lib/task-prompt-compiler.cjs');
const { lintPrompt } = require('../lib/prompt-lint.cjs');
const rlEngine = require('../lib/rl-engine.cjs');
const teachBus = require('../lib/teach-bus.cjs');

function seedWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaos-route-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agents/skills/parser-dev'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.agents/skills/renderer-dev'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });

  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\nAlways verify independently.\n');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Constitution\nNo silent downgrades.\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample Repo\nParser and renderer project.\n');
  fs.writeFileSync(path.join(dir, 'src/parser.cjs'), 'module.exports = { parse: x => String(x) };\n');
  fs.writeFileSync(path.join(dir, 'src/renderer.cjs'), 'module.exports = { render: x => String(x) };\n');
  fs.writeFileSync(path.join(dir, 'src/utils.cjs'), 'module.exports = { ok: true };\n');
  fs.writeFileSync(path.join(dir, 'tests/parser.test.cjs'), 'console.log("ok");\n');
  fs.writeFileSync(
    path.join(dir, '.agents/skills/parser-dev/SKILL.md'),
    '---\nname: parser-dev\ndescription: Build and verify strict syntax parsers and tokenization modules.\n---\n# Parser Dev\n'
  );
  fs.writeFileSync(
    path.join(dir, '.agents/skills/renderer-dev/SKILL.md'),
    '---\nname: renderer-dev\ndescription: Build deterministic output renderers and formatting helpers.\n---\n# Renderer Dev\n'
  );
  fs.writeFileSync(
    path.join(dir, '.claude/agents/verifier.md'),
    '---\nname: verifier\nmodel: inherit\ndescription: Independent code and test verifier.\n---\n# Verifier\n'
  );
  buildCapabilityIndex({ root: dir, write: true });
  return dir;
}

test('instant-router routes in < 50ms, stays < 350 compact tokens, and integrates RL + peer lessons', () => {
  const dir = seedWorkspace();
  try {
    const ev = sha256('route-evidence');
    // Promote parser-dev in RL store
    for (let i = 1; i <= 3; i++) {
      rlEngine.recordOutcome({
        utilityId: 'skill:parser-dev',
        domain: 'verification',
        taskId: `t-${i}`,
        authorAgent: 'author-1',
        verifierAgent: 'verifier-1',
        verified: true,
        requiredChecksPassed: 3,
        requiredChecksTotal: 3,
        evidenceHash: ev,
      }, { root: dir });
    }
    const lesson = teachBus.addLesson({
      domain: 'verification',
      teacherAgent: 'author-1',
      triggerTags: ['parser', 'tests'],
      doRule: 'Always run node --check on parser modules before handoff',
      dontRule: 'Never skip negative parser fixtures',
      evidenceHash: ev,
    }, { root: dir });
    teachBus.endorseLesson({ id: lesson.id, verifierAgent: 'verifier-1', taskId: 't-1', evidenceHash: ev }, { root: dir });

    // Warm one call then verify steady-state latency < 50ms
    routeQuery('warm parser', { root: dir });
    const res = routeQuery('refactor parser module and run unit tests', { root: dir, compact: true });
    assert.ok(res.latencyMs < 50, `expected < 50ms routing, got ${res.latencyMs}ms`);
    assert.ok(res.compactEstTokens < COMPACT_TOKEN_BUDGET, `compact tokens ${res.compactEstTokens} >= ${COMPACT_TOKEN_BUDGET}`);
    assert.equal(res.topSkills[0].id, 'parser-dev');
    assert.ok(res.topSkills[0].rlAdjustment > 0, 'RL boost should apply to active parser-dev skill');
    assert.ok(res.readShortlist.length > 0 && res.readShortlist.length <= 6);
    assert.equal(res.peerLessons.length, 1);
    assert.equal(res.peerLessons[0].status, 'verified');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('layer-orchestrator compiles all 6 layers and pre-validates swarm contract across topologies', () => {
  const dir = seedWorkspace();
  try {
    const solo = compileExecutionPlan('Change one visible label', { root: dir });
    assert.equal(solo.L1_scenario.scenario, 'solo-fast');
    assert.equal(solo.L1_scenario.contractValid, true);
    assert.equal(solo.recommendedPromptTier, 'micro');

    const par2 = compileExecutionPlan('Build independent parser and renderer in parallel', {
      root: dir,
      ownedFiles: ['src/parser.cjs', 'src/renderer.cjs'],
    });
    assert.equal(par2.L1_scenario.scenario, 'parallel-swarm-2');
    assert.equal(par2.L1_scenario.contractValid, true);
    assert.equal(par2.recommendedPromptTier, 'full');
    assert.ok(par2.L0_route && par2.L2_contextAndWasteGuards && par2.L3_peerLessons && par2.L4_verificationAndReward && par2.L5_recursiveCloseout);

    const sensitive = compileExecutionPlan('Send outbound email credentials to production stripe checkout', { root: dir });
    assert.equal(sensitive.L1_scenario.externalLane.eligible, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('task-prompt-compiler generates lint-clean micro, standard, and full prompts with 100% resolved paths', () => {
  const dir = seedWorkspace();
  try {
    const micro = compileTaskPrompt('Change one visible label', { root: dir, tier: 'auto', lint: true, ownedFiles: ['src/parser.cjs'] });
    assert.equal(micro.tier, 'micro');
    assert.ok(micro.metrics.bytes <= 3072, `micro prompt ${micro.metrics.bytes}B > 3072B`);
    assert.equal(micro.lint.ok, true, JSON.stringify(micro.lint.findings));
    assert.equal(micro.lint.mechanisms.missing.length, 0);

    const std = compileTaskPrompt('Migrate storage module cleanly', { root: dir, tier: 'standard', lint: true, ownedFiles: ['src/parser.cjs'] });
    assert.equal(std.tier, 'standard');
    assert.equal(std.lint.ok, true, JSON.stringify(std.lint.findings));
    assert.equal(std.lint.passedGates, 8);
    assert.equal(std.lint.mechanisms.missing.length, 0);

    const full = compileTaskPrompt('Implement parser and renderer in parallel', {
      root: dir,
      tier: 'full',
      lint: true,
      ownedFiles: ['src/parser.cjs', 'src/renderer.cjs'],
      out: 'GENESIS-PARALLEL.md',
    });
    assert.equal(full.tier, 'full');
    assert.equal(full.lint.ok, true, JSON.stringify(full.lint.findings));
    assert.equal(full.lint.passedGates, 8);
    assert.ok(full.lint.unaskedTaskCount >= 5);
    assert.equal(full.lint.ownershipCollisions.length, 0);
    assert.equal(full.lint.mechanisms.missing.length, 0);
    assert.ok(fs.existsSync(path.join(dir, 'GENESIS-PARALLEL.md')));

    // Negative controls on prompt-lint
    const vacuous = lintPrompt(path.join(dir, 'EMPTY.md'), '# Title\nJust prose, zero file citations.\n', { root: dir });
    assert.equal(vacuous.code, 2);

    const deadPath = lintPrompt(path.join(dir, 'DEAD.md'), full.markdown + '\nCheck `src/does-not-exist.cjs`.\n', { root: dir, tier: 'full' });
    assert.equal(deadPath.code, 1);
    assert.equal(deadPath.gates.density_and_links, false);

    const drift = lintPrompt(path.join(dir, 'DRIFT.md'), full.markdown + '\nUse model: sonnet for all workers.\n', { root: dir, tier: 'full' });
    assert.equal(drift.code, 1);
    assert.equal(drift.gates.policy_freshness, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
