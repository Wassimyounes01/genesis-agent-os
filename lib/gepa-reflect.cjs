'use strict';
/**
 * lib/gepa-reflect.cjs — Trace Diagnosis & Non-Vacuous GEPA Pareto Frontier
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { auditFrontierPrompt } = require('./frontier-audit.cjs');

const SECRET_RE = /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;

function diagnosePromptTrace(docPath, text, opts = {}) {
  const audit = auditFrontierPrompt(docPath, text, { ...opts, strict: true, verifyPaths: opts.verifyPaths !== false });
  const estTokens = Math.max(1, Math.ceil(String(text || '').length / 4));
  const proposals = audit.findings.map(f => ({ finding: f, mutation: `Fix ${f.split(':')[0]}` }));
  return {
    docPath: docPath || 'prompt.md',
    gateScore: audit.passedGates || 0,
    totalGates: audit.totalGates || 12,
    cachePrefixRatio: audit.cachePrefixRatio || 0,
    estTokens,
    contentSha256: crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex'),
    proposals,
    audit,
  };
}

function dominates(a, b) {
  const ge = a.gateScore >= b.gateScore && a.cachePrefixRatio >= b.cachePrefixRatio && a.evalPassRate >= b.evalPassRate && a.estTokens <= b.estTokens;
  if (!ge) return false;
  return a.gateScore > b.gateScore || a.cachePrefixRatio > b.cachePrefixRatio || a.evalPassRate > b.evalPassRate || a.estTokens < b.estTokens;
}

function computeParetoFrontier(candidates) {
  const clean = (candidates || []).filter(c =>
    c && Number.isFinite(c.gateScore) && c.gateScore > 0 && Number.isFinite(c.estTokens) && c.estTokens > 0
  );
  return clean.filter((c, i) => !clean.some((o, j) => j !== i && dominates(o, c)));
}

function normalizeCandidate(entry) {
  if (!entry || !entry.id || !entry.docPath) throw new Error('Candidate requires id and docPath');
  if (SECRET_RE.test(JSON.stringify(entry))) throw new Error('Rejected candidate: potential secret or PII detected');
  const independentHoldout = Boolean(
    entry.holdoutUnseenVerified === true &&
    entry.author &&
    entry.reviewer &&
    entry.author !== entry.reviewer &&
    /^[a-f0-9]{64}$/i.test(String(entry.holdoutReceiptHash || ''))
  );
  return {
    id: String(entry.id),
    docPath: String(entry.docPath),
    gateScore: Number(entry.gateScore || 0),
    totalGates: Number(entry.totalGates || 12),
    cachePrefixRatio: Number(entry.cachePrefixRatio || 0),
    evalPassRate: Number.isFinite(entry.evalPassRate) ? Number(entry.evalPassRate) : 1,
    estTokens: Number(entry.estTokens || 0),
    holdoutUnseenVerified: independentHoldout,
  };
}

function recordCandidate(storePath, entry) {
  const fp = path.resolve(storePath);
  let store = { version: 1, candidates: [], frontierIds: [] };
  if (fs.existsSync(fp)) {
    try { store = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { /* reset corrupt */ }
  }
  const norm = normalizeCandidate(entry);
  const idx = (store.candidates || []).findIndex(c => c.id === norm.id);
  if (idx >= 0) store.candidates[idx] = norm;
  else store.candidates.push(norm);
  const frontier = computeParetoFrontier(store.candidates);
  store.frontierIds = frontier.map(f => f.id);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  return { store, frontier, candidate: norm };
}

module.exports = { diagnosePromptTrace, dominates, computeParetoFrontier, normalizeCandidate, recordCandidate };
