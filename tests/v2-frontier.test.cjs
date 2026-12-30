'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PKG_ROOT = path.resolve(__dirname, '..');
const BIN = path.join(PKG_ROOT, 'bin', 'genesis-agent-os.cjs');

test('genesis-agent-os v2.0 verify passes swarm, 20 evals, 12 redteam attacks, 12-gate frontier, and E2E demo', () => {
  const out = execFileSync(process.execPath, [BIN, 'verify', '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.redteam.blockedCount, 12);
  assert.equal(parsed.frontier12Gates.passedGates, 12);
});

test('genesis-agent-os v2.0 CLI subcommands execute cleanly inside an isolated workspace', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gaos-v2-'));
  try {
    execFileSync(process.execPath, [BIN, 'init', '--root', tmp], { encoding: 'utf8' });
    assert.equal(fs.existsSync(path.join(tmp, '.agents', 'agents', 'verifier.md')), true);
    const ag = JSON.parse(execFileSync(process.execPath, [BIN, 'audit-agents', '--root', tmp, '--json'], { encoding: 'utf8' }));
    assert.equal(ag.ok, true);
    const hld = JSON.parse(execFileSync(process.execPath, [BIN, 'holdouts', '--seed', '1234', '--json'], { encoding: 'utf8' }));
    assert.equal(hld.holdoutUnseenVerified, false);
    assert.equal(hld.categoriesCovered, 8);
    const rt = JSON.parse(execFileSync(process.execPath, [BIN, 'redteam', '--json'], { encoding: 'utf8' }));
    assert.equal(rt.blockedCount, 12);
    const adk = JSON.parse(execFileSync(process.execPath, [BIN, 'export-adk', '--task', 'v2_flow', '--json'], { encoding: 'utf8' }));
    assert.ok(adk.code.includes('JoinNode'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('genesis-agent-os v2.0 package contains 0 seller/personal markers or secrets', () => {
  const piiRe = new RegExp([
    'wass' + 'im', 'youn' + 'es', 'flux' + 'growth', 'flux' + 'ai', 'Pulse' + 'FormData',
    'marketingskills' + '-main', 'CLAUDE' + ' CODES', 'ghp_' + '[A-Za-z0-9]{20,}',
  ].join('|'), 'i');
  function walk(dir, acc = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git') continue; // Local checkout metadata is outside the distributed package.
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, acc);
      else if (e.isFile()) acc.push(f);
    }
    return acc;
  }
  for (const file of walk(PKG_ROOT)) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(piiRe.test(content), false, `Found forbidden marker in ${path.relative(PKG_ROOT, file)}`);
  }
});
