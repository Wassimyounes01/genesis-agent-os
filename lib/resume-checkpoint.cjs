'use strict';
/**
 * lib/resume-checkpoint.cjs — Sub-2KB Content-Hashed Window Resume Checkpoints
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_CHECKPOINT_BYTES = 2048;
const SECRET_RE = /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{20,})/;

function hashFile(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function resolveCheckpointPath(opts = {}) {
  if (opts.file) return path.resolve(opts.file);
  const root = path.resolve(opts.root || process.cwd());
  return path.join(opts.stateDir || path.join(root, '.autopilot'), 'resume-checkpoint.json');
}

function saveCheckpoint(input, opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const outFile = resolveCheckpointPath(opts);
  if (!input || !input.goal || !input.nextStep) {
    return { ok: false, exitCode: 2, error: 'Checkpoint requires goal and nextStep' };
  }
  if (SECRET_RE.test(JSON.stringify(input))) {
    return { ok: false, exitCode: 1, error: 'Checkpoint blocked: secret/token pattern detected' };
  }
  const tracked = {};
  for (const raw of Array.isArray(input.trackedFiles) ? input.trackedFiles : []) {
    const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    tracked[rel] = fs.existsSync(abs) && fs.statSync(abs).isFile()
      ? { sha256: hashFile(abs), bytes: fs.statSync(abs).size }
      : { missing: true };
  }
  const payload = {
    version: 1,
    savedAt: new Date().toISOString(),
    goal: String(input.goal).slice(0, 220),
    nextStep: String(input.nextStep).slice(0, 220),
    contextPct: Number.isFinite(Number(input.contextPct)) ? Number(input.contextPct) : null,
    verifiedCommands: (Array.isArray(input.verifiedCommands) ? input.verifiedCommands : []).slice(0, 4).map(s => String(s).slice(0, 110)),
    trackedFiles: tracked,
  };
  let json = JSON.stringify(payload, null, 2) + '\n';
  if (Buffer.byteLength(json, 'utf8') > MAX_CHECKPOINT_BYTES) json = JSON.stringify(payload) + '\n';
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_CHECKPOINT_BYTES) return { ok: false, exitCode: 1, error: `Checkpoint exceeds ${MAX_CHECKPOINT_BYTES}B cap (${bytes}B)` };
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, json, 'utf8');
  return { ok: true, exitCode: 0, file: outFile, bytes, trackedCount: Object.keys(tracked).length };
}

function resumeCheckpoint(opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const inFile = resolveCheckpointPath(opts);
  if (!fs.existsSync(inFile)) return { ok: false, exitCode: 2, error: `Checkpoint not found: ${inFile}` };
  let data;
  try { data = JSON.parse(fs.readFileSync(inFile, 'utf8')); }
  catch (e) { return { ok: false, exitCode: 2, error: `Invalid checkpoint JSON: ${e.message}` }; }
  const driftedFiles = [];
  const missingFiles = [];
  for (const [rel, meta] of Object.entries(data.trackedFiles || {})) {
    const abs = path.isAbsolute(rel) ? path.normalize(rel) : path.resolve(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) { missingFiles.push(rel); continue; }
    const cur = hashFile(abs);
    if (!meta || meta.missing || cur !== meta.sha256) driftedFiles.push({ file: rel, actualShaPrefix: cur.slice(0, 12) });
  }
  const driftDetected = driftedFiles.length > 0 || missingFiles.length > 0;
  const verificationFresh = !driftDetected && Array.isArray(data.verifiedCommands) && data.verifiedCommands.length > 0;
  return {
    ok: true,
    exitCode: driftDetected ? 3 : 0,
    driftDetected,
    verificationFresh,
    staleChecks: driftDetected ? (data.verifiedCommands || []) : [],
    goal: data.goal,
    nextStep: data.nextStep,
    driftedFiles,
    missingFiles,
  };
}

module.exports = { MAX_CHECKPOINT_BYTES, saveCheckpoint, resumeCheckpoint };
