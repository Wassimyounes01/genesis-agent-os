'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const exporter = path.join(root, 'scripts/export-frontier.cjs');

function inventory(folder, prefix = '') {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(e => {
    const file = path.join(folder, e.name);
    assert.ok(!e.isSymbolicLink());
    return e.isDirectory() ? inventory(file, prefix + e.name + '/') : [prefix + e.name];
  }).sort();
}

test('standalone build is reproducible and preserves the original command and package API', t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'frontier-package-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const dirs = ['first kit', 'second kit'].map(n => path.join(work, n));
  for (const dir of dirs) {
    const result = JSON.parse(execFileSync(process.execPath, [exporter, dir], { cwd: work, encoding: 'utf8' }));
    assert.equal(result.files, 26);
  }
  const [a, b] = dirs;
  const files = inventory(a);
  assert.deepEqual(files, inventory(b));
  assert.equal(files.length, 26);
  assert.equal(files.filter(f => f.startsWith('lib/')).length, 12);
  assert.equal(files.filter(f => f.startsWith('templates/agents/')).length, 4);
  for (const f of files) {
    assert.deepEqual(fs.readFileSync(path.join(a, f)), fs.readFileSync(path.join(b, f)), f);
    if (!['package.json', 'LICENSE', 'LICENSE.genesis', 'README.md'].includes(f)) {
      assert.deepEqual(fs.readFileSync(path.join(a, f)), fs.readFileSync(path.join(root, f)), f);
    }
  }
  for (const [dest, source] of [['LICENSE', 'LICENSE.frontier'], ['LICENSE.genesis', 'LICENSE'], ['README.md', 'frontier.md']]) {
    assert.deepEqual(fs.readFileSync(path.join(a, dest)), fs.readFileSync(path.join(root, source)));
  }
  const pkg = require(path.join(a, 'package.json'));
  assert.equal(pkg.name, 'frontier-prompting-autopilot-kit');
  assert.equal(pkg.main, './lib/frontier-audit.cjs');
  assert.equal(typeof require(a).auditFrontierPrompt, 'function');
  assert.equal(pkg.bin['frontier-autopilot'], require('../package.json').bin['frontier-autopilot']);
  const cli = pkg.bin['frontier-autopilot'];
  const demo = JSON.parse(execFileSync(process.execPath, [cli, 'demo', '--json'], { cwd: a, encoding: 'utf8' }));
  assert.equal(demo.ok, true);
  const args = [cli, 'provenance', 'examples/frontier/outdated.md', '--receipt', 'examples/frontier/receipt.txt', '--json'];
  for (const cwd of [root, a]) {
    const fail = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assert.deepEqual(JSON.parse(fail.stdout).failures.map(item => item.kind), ['line-out-of-range', 'receipt-mismatch']);
  }
});

test('an existing directory is never overwritten and a missing argument fails', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontier-occupied-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'README.md'), 'my notes');
  for (const args of [[dir], [], [dir, 'extra']]) {
    const run = spawnSync(process.execPath, [exporter, ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Destination already exists|Usage/);
  }
  assert.deepEqual(inventory(dir), ['README.md']);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'my notes');
});
