'use strict';
/**
 * lib/blast-radar.cjs — Portable Pre-Edit Static Coupling & Blast-Radius Scanner
 */
const fs = require('node:fs');
const path = require('node:path');

const SCAN_EXTS = new Set(['.cjs', '.mjs', '.js', '.ts', '.md', '.json', '.ps1']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out']);
const PROTECTED_RE = /(?:pipeline-map\.json|pause\.flag|^AGENTS\.md$|^CLAUDE\.md$|^GEMINI\.md$)/i;

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (SCAN_EXTS.has(path.extname(ent.name).toLowerCase())) out.push(full);
  }
  return out;
}

function scanBlastRadius(rawTargets, opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const targets = Array.isArray(rawTargets) ? rawTargets : [rawTargets];
  const resolved = [];
  const missing = [];

  for (const t of targets.filter(Boolean)) {
    const abs = path.isAbsolute(t) ? path.normalize(t) : path.resolve(root, t);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      if (!opts.allowMissing) missing.push(t);
    } else {
      resolved.push(abs);
    }
  }

  if (missing.length > 0 || resolved.length === 0) {
    return {
      ok: false,
      exitCode: missing.length > 0 ? 1 : 2,
      error: missing.length > 0 ? `Missing target(s): ${missing.join(', ')}` : 'No targets provided',
      coupledFiles: [],
      topRiskiest: [],
      recommendedChecks: [],
      blastSummary10Lines: 'BLAST RADAR ERROR: Missing or empty target(s)',
    };
  }

  const targetSet = new Set(resolved.map(p => path.normalize(p)));
  const candidates = opts.candidateFiles || walkFiles(root);
  const matchers = resolved.map(abs => ({
    abs,
    rel: path.relative(root, abs).replace(/\\/g, '/'),
    base: path.basename(abs),
  }));

  const coupledFiles = [];
  for (const cand of candidates) {
    if (targetSet.has(path.normalize(cand))) continue;
    const relPath = path.relative(root, cand).replace(/\\/g, '/');
    const lines = fs.readFileSync(cand, 'utf8').split(/\r?\n/);
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      for (const t of matchers) {
        if (lines[i].includes(t.rel) || lines[i].includes(t.base)) {
          matches.push({
            line: i + 1,
            kind: /(?:require\(|import\s+)/.test(lines[i]) ? 'import' : 'reference',
            excerpt: lines[i].trim().slice(0, 100),
          });
          break;
        }
      }
    }
    if (matches.length === 0) continue;
    const isTest = /\.test\.[cm]?js$/i.test(cand);
    const isProtected = PROTECTED_RE.test(relPath);
    const importCount = matches.filter(m => m.kind === 'import').length;
    const riskScore = matches.length * 2 + importCount * 5 + (isProtected ? 12 : 0) + (isTest ? 3 : 0);
    coupledFiles.push({ file: cand, relPath, matchCount: matches.length, isTest, isProtected, riskScore, matches: matches.slice(0, 6) });
  }

  coupledFiles.sort((a, b) => b.riskScore - a.riskScore || a.relPath.localeCompare(b.relPath));
  const topRiskiest = coupledFiles.slice(0, 3).map(c => ({
    relPath: c.relPath,
    riskScore: c.riskScore,
    isProtected: c.isProtected,
    firstLine: c.matches[0] ? c.matches[0].line : 1,
  }));

  const checks = new Set();
  for (const t of resolved) {
    if (/\.(cjs|js|mjs)$/i.test(t) && !/\.test\.(cjs|js|mjs)$/i.test(t)) {
      const stemTest = t.replace(/\.(cjs|js|mjs)$/, '.test.$1');
      if (fs.existsSync(stemTest)) checks.add(`node --test "${path.relative(root, stemTest).replace(/\\/g, '/')}"`);
    }
  }
  for (const c of coupledFiles) {
    if (c.isTest) checks.add(`node --test "${c.relPath}"`);
  }
  const recommendedChecks = Array.from(checks).slice(0, 6);
  const blastSummary10Lines = [
    `BLAST RADAR (${matchers.map(m => m.base).join(', ')}): ${coupledFiles.length} coupled files`,
    ...topRiskiest.map((r, i) => `  #${i + 1} [score=${r.riskScore}${r.isProtected ? ',PROTECTED' : ''}] ${r.relPath}:${r.firstLine}`),
    recommendedChecks.length ? `  Checks: ${recommendedChecks.slice(0, 3).join(' ; ')}` : '  Checks: run package test suite',
  ].slice(0, 10).join('\n');

  return { ok: true, exitCode: 0, targets: matchers.map(m => m.rel), coupledFiles, topRiskiest, recommendedChecks, blastSummary10Lines };
}

module.exports = { scanBlastRadius };
