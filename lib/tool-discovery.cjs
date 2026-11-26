'use strict';
/**
 * lib/tool-discovery.cjs — Strictly Read-Only Environment & Presence-Only Credential Radar
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SECRET_LEAK_RE = /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})/;
const ENV_KEYS = ['GITHUB_TOKEN', 'GH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
const BINARIES = ['node', 'npm', 'git', 'python', 'gh'];

function probeBinary(name) {
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', timeout: 1200, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    return { available: Boolean(first), path: first || null };
  } catch {
    return { available: false, path: null };
  }
}

function inspectEnvPresence(env = process.env, root = process.cwd()) {
  const processEnv = {};
  for (const k of ENV_KEYS) {
    processEnv[k] = typeof env[k] === 'string' && env[k].trim().length > 0 ? 'SET' : 'MISSING';
  }
  const dotEnvKeys = {};
  const envFile = path.join(path.resolve(root), '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z][A-Z0-9_]{2,})\s*=\s*(.*)$/);
      if (m) dotEnvKeys[m[1]] = m[2].trim().length > 0 ? 'SET_IN_DOTENV' : 'EMPTY_IN_DOTENV';
    }
  }
  return { processEnv, dotEnvKeys };
}

function discoverEnvironment(opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const binaries = {};
  for (const b of opts.binaries || BINARIES) binaries[b] = probeBinary(b);

  const agentsDir = path.join(root, '.agents', 'agents');
  const agents = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).filter(f => f.endsWith('.md')).sort() : [];
  const skillsDir = path.join(root, '.agents', 'skills');
  const skills = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
    : [];

  const snapshot = {
    version: 1,
    readOnly: true,
    generatedAt: new Date().toISOString(),
    platform: { os: process.platform, arch: process.arch, nodeVersion: process.version },
    binaries,
    surfaces: { agentsCount: agents.length, agents, skillsCount: skills.length },
    credentials: inspectEnvPresence(opts.env || process.env, root),
  };

  if (SECRET_LEAK_RE.test(JSON.stringify(snapshot))) {
    return { ok: false, exitCode: 1, error: 'Sanitizer blocked unexpected secret pattern inside capability snapshot' };
  }
  return { ok: true, exitCode: 0, snapshot };
}

module.exports = { discoverEnvironment, inspectEnvPresence };
