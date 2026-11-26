'use strict';
/**
 * lib/scar-ledger.cjs — Portable Persistent Scar & Regression Immune Ledger
 */
const fs = require('node:fs');
const path = require('node:path');

const SECRET_RE = /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{20,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;

const SEED_SCARS = [
  {
    id: 'scar-win-ps51-and-operator',
    tags: ['powershell', 'windows', 'shell', 'chaining', 'quoting'],
    symptom: 'Windows PowerShell 5.1 rejects bare `&&` chaining and breaks nested quoted paths.',
    guard: 'Wrap dependent shell chains cleanly or use explicit `$LASTEXITCODE` checks.',
  },
  {
    id: 'scar-node-readlink-eisdir',
    tags: ['node', 'windows', 'readlink', 'eisdir', 'symlink'],
    symptom: 'Calling `fs.readlinkSync` on plain directories throws `EISDIR` on recent Windows Node builds.',
    guard: 'Check `fs.lstatSync(p).isSymbolicLink()` before invoking `fs.readlinkSync(p)`.',
  },
  {
    id: 'scar-archive-large-zip',
    tags: ['zip', 'archive', 'expand-archive', '400mb', 'package'],
    symptom: 'Shell Expand-Archive stalls or injects backslash separators on large cross-platform ZIP archives.',
    guard: 'Write forward-slash central entries cleanly and verify large archives with streaming readers or `tar`.',
  },
  {
    id: 'scar-vacuous-zero-tokens-pareto',
    tags: ['gepa', 'pareto', 'vacuous', 'esttokens', 'eval'],
    symptom: 'Empty `0`-token or `0`-gate candidates falsely dominate Pareto frontiers if unfiltered.',
    guard: 'Require `gateScore > 0` and `estTokens > 0` inside Pareto non-domination filtering.',
  },
  {
    id: 'scar-adk-unescaped-quotes',
    tags: ['adk', 'python', 'export', 'workflow', 'quotes'],
    symptom: 'Raw unescaped quotes in agent prompts corrupt generated Python ADK workflow modules.',
    guard: 'Escape every interpolated string via `sanitizePyStr` before writing ADK `.py` artifacts.',
  },
  {
    id: 'scar-deprecated-thinking-budget',
    tags: ['thinking_budget', 'minimal', 'prompt', 'lint', 'g10'],
    symptom: 'Positive directives setting `thinking_budget`, `minimal`, or `temperature=0` break frontier reasoning.',
    guard: 'Use `thinking_level` (`low`|`medium`|`high`|`xhigh`) and forbid deprecated parameters.',
  },
  {
    id: 'scar-unwarned-xhigh-collusion',
    tags: ['xhigh', 'quota', 'verifier', 'swarm', 'reject', 'collusion'],
    symptom: 'Using `xhigh` without owner quota warnings, >2 reject loops, or same-family verifiers degrades swarm reliability.',
    guard: 'Cap retries at `<= 2`, verify cross-family, and warn owners before `4-5x` quota spikes.',
  },
  {
    id: 'scar-fabricated-line-citation',
    tags: ['provenance', 'citation', 'line', 'verification', 'off-by-one'],
    symptom: 'Uncited numbers, out-of-range `#L` links, or trailing-newline off-by-one errors let broken reports slip through.',
    guard: 'Validate every citation against exact trimmed disk line counts and command receipts.',
  },
];

function defaultLedgerPath(opts = {}) {
  if (opts.ledgerPath) return path.resolve(opts.ledgerPath);
  const root = path.resolve(opts.root || process.cwd());
  return path.join(opts.stateDir || path.join(root, '.autopilot'), 'scar-ledger.json');
}

function loadLedger(opts = {}) {
  const fp = defaultLedgerPath(opts);
  if (!fs.existsSync(fp)) {
    return { version: 1, updatedAt: new Date().toISOString(), scars: SEED_SCARS.map(s => ({ ...s, preventedCount: 0, seeded: true })) };
  }
  const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return { version: 1, updatedAt: parsed.updatedAt || new Date().toISOString(), scars: Array.isArray(parsed.scars) ? parsed.scars : [] };
}

function saveLedger(data, opts = {}) {
  const fp = defaultLedgerPath(opts);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  data.updatedAt = new Date().toISOString();
  fs.writeFileSync(fp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return fp;
}

function initLedger(opts = {}) {
  const fp = defaultLedgerPath(opts);
  const cur = fs.existsSync(fp) ? loadLedger(opts) : { version: 1, scars: [] };
  const byId = new Map(cur.scars.map(s => [s.id, s]));
  let added = 0;
  for (const s of SEED_SCARS) {
    if (!byId.has(s.id)) { byId.set(s.id, { ...s, preventedCount: 0, seeded: true }); added++; }
  }
  const merged = { version: 1, scars: Array.from(byId.values()) };
  saveLedger(merged, opts);
  return { ok: true, total: merged.scars.length, added, ledgerPath: fp };
}

function matchScars(queryText, opts = {}) {
  const limit = Number.isInteger(opts.limit) ? opts.limit : 3;
  const ledger = loadLedger(opts);
  const lower = String(queryText || '').toLowerCase();
  const qToks = new Set(lower.split(/[^a-z0-9_.-]+/).filter(w => w.length >= 2));
  const scored = [];
  for (const s of ledger.scars) {
    let score = 0;
    for (const tag of s.tags || []) {
      const t = String(tag).toLowerCase();
      if (lower.includes(t)) score += 4;
      else if (qToks.has(t)) score += 3;
    }
    if (score >= 3) scored.push({ id: s.id, score, symptom: s.symptom, guard: s.guard, preventedCount: s.preventedCount || 0 });
  }
  scored.sort((a, b) => b.score - a.score || b.preventedCount - a.preventedCount || a.id.localeCompare(b.id));
  return scored.slice(0, Math.max(0, limit));
}

function recordScar(input, opts = {}) {
  if (!input || !input.id || !input.symptom || !input.guard) {
    return { ok: false, exitCode: 2, error: 'recordScar requires id, symptom, and guard' };
  }
  const combined = `${input.id} ${input.symptom} ${input.guard} ${(input.tags || []).join(' ')}`;
  if (SECRET_RE.test(combined)) {
    return { ok: false, exitCode: 1, error: 'Refused to persist scar containing potential secret or PII' };
  }
  const ledger = loadLedger(opts);
  const entry = {
    id: String(input.id),
    tags: Array.isArray(input.tags) ? input.tags : String(input.tags || '').split(',').map(s => s.trim()).filter(Boolean),
    symptom: String(input.symptom),
    guard: String(input.guard),
    preventedCount: 0,
    seeded: false,
  };
  const idx = ledger.scars.findIndex(s => s.id === entry.id);
  if (idx >= 0) { entry.preventedCount = ledger.scars[idx].preventedCount || 0; ledger.scars[idx] = entry; }
  else ledger.scars.push(entry);
  saveLedger(ledger, opts);
  return { ok: true, exitCode: 0, entry, total: ledger.scars.length };
}

function recordPrevention(scarId, opts = {}) {
  const ledger = loadLedger(opts);
  const s = ledger.scars.find(x => x.id === scarId);
  if (!s) return { ok: false, exitCode: 1, error: `Unknown scar id: ${scarId}` };
  s.preventedCount = (s.preventedCount || 0) + 1;
  saveLedger(ledger, opts);
  return { ok: true, exitCode: 0, id: s.id, preventedCount: s.preventedCount };
}

module.exports = { SEED_SCARS, initLedger, loadLedger, matchScars, recordScar, recordPrevention };
