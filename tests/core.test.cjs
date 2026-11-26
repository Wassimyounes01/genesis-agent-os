'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fsSafe = require('../lib/fs-safe.cjs');
const capIndex = require('../lib/capability-index.cjs');
const swarm = require('../lib/swarm-contract.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('fs-safe blocks leading/mid-path traversal, double slashes, dot segments, and absolute paths', () => {
  const unsafe = [
    '../AGENTS.md',
    'src/../AGENTS.md',
    'a/b/../../secret.txt',
    'src//parser.cjs',
    'src/./parser.cjs',
    './src/parser.cjs',
    '/etc/passwd',
    'C:\\Windows\\System32\\cmd.exe',
    'src/file\u0000.cjs',
  ];
  for (const p of unsafe) {
    const res = fsSafe.inspectSafeRelPath(p);
    assert.equal(res.ok, false, `expected unsafe path to be rejected: ${p}`);
  }
  const ok = fsSafe.inspectSafeRelPath('src/parser.cjs');
  assert.equal(ok.ok, true);
  assert.equal(ok.normalized, 'src/parser.cjs');
});

test('fs-safe multiFileDigest is deterministic regardless of input file order', () => {
  const dir = makeTempDir('gaos-digest-');
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'beta\n');
    const d1 = fsSafe.multiFileDigest(dir, ['b.txt', 'a.txt']);
    const d2 = fsSafe.multiFileDigest(dir, ['a.txt', 'b.txt']);
    assert.equal(d1.digest, d2.digest);
    assert.match(d1.digest, /^[a-f0-9]{64}$/);
    assert.ok(d1.recipe.includes('sorted-posix-relpath'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('capability-index auto-discovers skills, agents, rules, docs, packages in fresh temp dir in < 150ms', () => {
  const dir = makeTempDir('gaos-index-');
  try {
    fs.mkdirSync(path.join(dir, '.agents/skills/review-gate'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude/skills/deploy-safe'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'skills/local-helper'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.cursor/rules'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules/ignored-pkg'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\nKeep edits scoped.\n');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Constitution\nVerify independently.\n');
    fs.writeFileSync(path.join(dir, '.cursor/rules/style.mdc'), '# Style Rule\nUse strict mode.\n');
    fs.writeFileSync(path.join(dir, '.agents/skills/review-gate/SKILL.md'), '---\nname: review-gate\ndescription: Independent review workflow.\n---\n# Review\n');
    fs.writeFileSync(path.join(dir, '.claude/skills/deploy-safe/SKILL.md'), '---\nname: deploy-safe\ndescription: Safe deployment checklist.\n---\n# Deploy\n');
    fs.writeFileSync(path.join(dir, 'skills/local-helper/SKILL.md'), '---\nname: local-helper\ndescription: Local workspace helper.\n---\n# Helper\n');
    fs.writeFileSync(path.join(dir, '.claude/agents/auditor.md'), '---\nname: auditor\nmodel: inherit\ndescription: Independent auditor.\n---\n# Auditor\n');
    fs.writeFileSync(path.join(dir, 'docs/architecture.md'), '# Architecture\nSix layers.\n');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sample-user-repo', version: '1.0.0', scripts: { test: 'node --test' } }));
    // Ignored build/vendor directories must never pollute the index
    fs.writeFileSync(path.join(dir, 'node_modules/ignored-pkg/package.json'), JSON.stringify({ name: 'ignored-pkg', version: '1.0.0' }));
    fs.writeFileSync(path.join(dir, 'dist/compiled.js'), 'console.log(1);\n');

    const { index, written } = capIndex.buildCapabilityIndex({ root: dir, write: true });
    assert.ok(index.buildDurationMs < 150, `expected <150ms build, got ${index.buildDurationMs}ms`);
    assert.equal(index.counts.skills, 3);
    assert.equal(index.counts.agents, 1);
    assert.equal(index.counts.rules, 3);
    assert.equal(index.counts.docs, 1);
    assert.equal(index.counts.packages, 1);
    assert.equal(index.packages[0].name, 'sample-user-repo');
    assert.equal(written.indexPath, '.agent-os/capability-index.json');
    assert.equal(written.markdownPath, 'CAPABILITY-INDEX.md');
    assert.ok(fs.existsSync(path.join(dir, '.agent-os/capability-index.json')));
    assert.ok(fs.existsSync(path.join(dir, 'CAPABILITY-INDEX.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('swarm-contract selftest and extra negative controls pass', () => {
  const st = swarm.runSwarmSelftest();
  assert.equal(st.ok, true, JSON.stringify(st.checks));
  assert.ok(st.passed >= 7);

  // External lane cap (> 1 external lane in a wave rejected)
  const extOverflow = swarm.validateSwarmPlan({
    substantial: false,
    workers: [
      { name: 'ext-1', role: 'author', wave: 1, lane: 'external', workspace: 'share', ownedFiles: ['src/a.cjs'] },
      { name: 'ext-2', role: 'author', wave: 1, lane: 'external', workspace: 'share', ownedFiles: ['src/b.cjs'] },
    ],
  });
  assert.equal(extOverflow.code, 1);
  assert.ok(extOverflow.findings.some(f => /maxExternalLanes=1/.test(f)));

  // Empty plan is refused vacuously (code 2)
  const empty = swarm.validateSwarmPlan({ workers: [] });
  assert.equal(empty.code, 2);
});
