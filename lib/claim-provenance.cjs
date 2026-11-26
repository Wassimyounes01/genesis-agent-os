'use strict';
/**
 * lib/claim-provenance.cjs — Portable Claim & 1-Based Line-Range Provenance Guard
 */
const fs = require('node:fs');
const path = require('node:path');

function decodeSafe(str) {
  try { return decodeURIComponent(str); } catch { return str; }
}

function resolveTarget(rawPath, baseDir, rootDir) {
  if (!rawPath) return null;
  let cleaned = decodeSafe(String(rawPath).trim().replace(/^file:\/\/\//i, '')).replace(/\\/g, '/');
  if (/^\/[A-Za-z]:\//.test(cleaned)) cleaned = cleaned.slice(1);
  const cands = path.isAbsolute(cleaned)
    ? [path.normalize(cleaned)]
    : [baseDir && path.resolve(baseDir, cleaned), rootDir && path.resolve(rootDir, cleaned)].filter(Boolean);
  for (const c of cands) {
    if (fs.existsSync(c)) return c;
  }
  return cands[0] || null;
}

function isUrlOrTime(lineText, idx, rawPath) {
  if (/^(?:https?:|mailto:|conversation:)/i.test(rawPath)) return true;
  if (/https?:\/\/\S*$/.test(lineText.slice(Math.max(0, idx - 10), idx))) return true;
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\d{1,2})$/i.test(rawPath)) return true;
  return false;
}

function extractCitations(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  const seen = new Set();
  const fileUriRe = /file:\/\/\/([^\s)#>\]]+)#L(\d+)(?:-L?(\d+))?/gi;
  const mdLinkRe = /\[[^\]]*\]\(([^)\s#]+)#L(\d+)(?:-L?(\d+))?\)/gi;
  const pathLineRe = /(?:^|[\s`("'\[\*])((?:[A-Za-z0-9_.-]+[\\/])*[A-Za-z0-9_.-]+\.(?:cjs|mjs|js|ts|tsx|jsx|json|md|py|ps1|sh|yml|yaml|txt)):(\d+)(?:-(\d+))?(?=$|[\s`)"'\].,:;])/g;

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const reportLine = i + 1;
    let m;
    for (const [re, kind, skipScheme] of [[fileUriRe, 'file-uri', false], [mdLinkRe, 'md-link-line', true]]) {
      re.lastIndex = 0;
      while ((m = re.exec(lineText)) !== null) {
        if (skipScheme && /^(?:https?:|file:|mailto:|conversation:)/i.test(m[1])) continue;
        const start = Number(m[2]);
        const end = m[3] ? Number(m[3]) : start;
        const key = `${reportLine}:${m[1]}:${start}-${end}`;
        if (!seen.has(key)) { seen.add(key); out.push({ reportLine, rawPath: m[1], start, end, kind }); }
      }
    }
    pathLineRe.lastIndex = 0;
    while ((m = pathLineRe.exec(lineText)) !== null) {
      if (isUrlOrTime(lineText, m.index, m[1])) continue;
      const start = Number(m[2]);
      const end = m[3] ? Number(m[3]) : start;
      const key = `${reportLine}:${m[1]}:${start}-${end}`;
      if (!seen.has(key)) { seen.add(key); out.push({ reportLine, rawPath: m[1], start, end, kind: 'path-line' }); }
    }
  }
  return out;
}

function extractClaims(text) {
  const lines = String(text || '').split(/\r?\n/);
  const claims = [];
  const passRe = /\b(\d+)\/(\d+)\s+PASS\b/g;
  const shaRe = /(?:sha-?256|digest)[^a-f0-9]{0,20}([a-f0-9]{64})\b/gi;
  for (let i = 0; i < lines.length; i++) {
    const reportLine = i + 1;
    let m;
    passRe.lastIndex = 0;
    while ((m = passRe.exec(lines[i])) !== null) {
      claims.push({ reportLine, kind: 'pass-ratio', passed: Number(m[1]), total: Number(m[2]), raw: m[0] });
    }
    shaRe.lastIndex = 0;
    while ((m = shaRe.exec(lines[i])) !== null) {
      claims.push({ reportLine, kind: 'sha256', digest: m[1].toLowerCase(), raw: m[0] });
    }
  }
  return claims;
}

function countFileLines(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (raw.length === 0) return 0;
  const norm = raw.replace(/\r\n/g, '\n');
  const trimmed = norm.endsWith('\n') ? norm.slice(0, -1) : norm;
  return trimmed.length === 0 ? 1 : trimmed.split('\n').length;
}

function verifyProvenance(text, opts = {}) {
  const rootDir = path.resolve(opts.root || process.cwd());
  const baseDir = opts.baseDir || rootDir;
  const receiptText = typeof opts.receiptText === 'string' ? opts.receiptText : null;
  const citations = extractCitations(text);
  const claims = extractClaims(text);
  const failures = [];
  const verifiedCitations = [];
  const cache = new Map();

  for (const c of citations) {
    const abs = resolveTarget(c.rawPath, baseDir, rootDir);
    if (!abs || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      failures.push({ reportLine: c.reportLine, kind: 'missing-file', citation: `${c.rawPath}:${c.start}` });
      continue;
    }
    let total = cache.get(abs);
    if (total === undefined) { total = countFileLines(abs); cache.set(abs, total); }
    if (c.start < 1 || c.end < c.start || c.end > total) {
      failures.push({ reportLine: c.reportLine, kind: 'line-out-of-range', citation: `${c.rawPath}:${c.start}-${c.end}`, totalLines: total });
      continue;
    }
    verifiedCitations.push({ ...c, resolved: abs, totalLines: total });
  }

  for (const cl of claims) {
    if (cl.kind === 'pass-ratio') {
      if (cl.total <= 0 || cl.passed > cl.total) failures.push({ reportLine: cl.reportLine, kind: 'impossible-ratio', citation: cl.raw });
      if (receiptText !== null && !receiptText.includes(cl.raw)) failures.push({ reportLine: cl.reportLine, kind: 'receipt-mismatch', citation: cl.raw });
    } else if (cl.kind === 'sha256' && receiptText !== null && !receiptText.toLowerCase().includes(cl.digest)) {
      failures.push({ reportLine: cl.reportLine, kind: 'digest-mismatch', citation: cl.digest });
    }
  }

  const vacuous = citations.length === 0 && claims.length === 0;
  let exitCode = 0;
  if (vacuous && !opts.allowVacuous) {
    exitCode = 2;
    failures.push({ reportLine: 1, kind: 'vacuous-report', citation: '(none)' });
  } else if (failures.length > 0) {
    exitCode = 1;
  }

  return {
    ok: exitCode === 0,
    exitCode,
    vacuous,
    counts: { citations: citations.length, verifiedCitations: verifiedCitations.length, claims: claims.length, failures: failures.length },
    failures,
  };
}

module.exports = { extractCitations, extractClaims, countFileLines, verifyProvenance };
