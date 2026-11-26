'use strict';
/**
 * lib/fs-safe.cjs — Portable, zero-dependency filesystem, path safety, hashing,
 * frontmatter, and density utilities for Genesis Agent OS.
 *
 * Works identically on Windows, macOS, and Linux against any target root directory.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SKIP_DIRS = Object.freeze(new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'vendor',
  '.agent-os',
  '__pycache__',
  '.venv',
  'venv',
  'out',
  '.turbo',
  '.cache',
]));

const SHA256_RE = /^[a-f0-9]{64}$/i;
const ALL_ZERO_SHA256_RE = /^0{64}$/;

/**
 * Resolve the target workspace root directory (defaults to process.cwd()).
 * @param {string} [root]
 * @returns {string}
 */
function resolveRoot(root) {
  return path.resolve(root || process.cwd());
}

/**
 * Resolve runtime state paths under <root>/.agent-os/.
 * @param {string} [root]
 */
function statePaths(root) {
  const wsRoot = resolveRoot(root);
  const stateDir = path.join(wsRoot, '.agent-os');
  return {
    root: wsRoot,
    stateDir,
    configPath: path.join(stateDir, 'config.json'),
    indexPath: path.join(stateDir, 'capability-index.json'),
    indexMarkdownPath: path.join(wsRoot, 'CAPABILITY-INDEX.md'),
    rlStorePath: path.join(stateDir, 'rl-policy-store.json'),
    teachBusPath: path.join(stateDir, 'peer-lessons-bus.json'),
    organizePlanPath: path.join(stateDir, 'folder-organization-plan.json'),
    evalLatestPath: path.join(stateDir, 'prompt-eval-latest.json'),
  };
}

/**
 * Convert backslashes to forward slashes.
 * @param {string} p
 * @returns {string}
 */
function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

/**
 * Return a forward-slash path relative to root (or POSIX absolute if outside).
 * @param {string} root
 * @param {string} absPath
 * @returns {string}
 */
function relPosix(root, absPath) {
  const rel = toPosix(path.relative(resolveRoot(root), absPath));
  return rel || '.';
}

/**
 * Inspect a raw relative path for traversal, redundant separators, dot segments,
 * absolute prefixes, drive letters, or NUL bytes BEFORE normalization collapses them.
 *
 * Enforces the Wave 4B path safety invariant:
 *   - Rejects leading or mid-path `..`
 *   - Rejects redundant `//` or `\\`
 *   - Rejects `/./`, trailing `/.`, or leading `./` in strict mode
 *   - Uses `path.posix.normalize` to produce a canonical lowercase comparison form
 *
 * @param {string} rawPath
 * @param {{ allowLeadingDotSlash?: boolean }} [opts]
 * @returns {{ ok: boolean, reason: string|null, posix: string, normalized: string }}
 */
function inspectSafeRelPath(rawPath, opts = {}) {
  const raw = String(rawPath ?? '');
  if (!raw.trim()) {
    return { ok: false, reason: 'Path is empty', posix: '', normalized: '' };
  }
  if (raw.includes('\u0000')) {
    return { ok: false, reason: 'Path contains NUL byte', posix: '', normalized: '' };
  }
  const trimmed = raw.trim();
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || /^[\\/]/.test(trimmed)) {
    return { ok: false, reason: 'Absolute or root-anchored path is forbidden', posix: toPosix(trimmed), normalized: '' };
  }
  if (/\/\/|\\\\/.test(trimmed)) {
    return { ok: false, reason: 'Path contains redundant separator (// or \\\\)', posix: toPosix(trimmed), normalized: '' };
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    return { ok: false, reason: 'Path contains traversal segment (..)', posix: toPosix(trimmed), normalized: '' };
  }
  const posixRaw = toPosix(trimmed);
  if (opts.allowLeadingDotSlash) {
    const stripped = posixRaw.replace(/^\.\//, '');
    if (/(?:^|\/)\.(?:\/|$)/.test(stripped)) {
      return { ok: false, reason: 'Path contains dot segment (/./ or /.)', posix: posixRaw, normalized: '' };
    }
  } else if (/(?:^|\/)\.(?:\/|$)/.test(posixRaw)) {
    return { ok: false, reason: 'Path contains dot segment (., ./, /./, or /.)', posix: posixRaw, normalized: '' };
  }

  const normalized = path.posix.normalize(posixRaw).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return { ok: false, reason: 'Normalized path escapes workspace root or targets root itself', posix: posixRaw, normalized };
  }
  return { ok: true, reason: null, posix: posixRaw, normalized };
}

/**
 * Normalize a relative path to canonical lowercase POSIX form for overlap checks.
 * @param {string} p
 * @returns {string}
 */
function normComparePath(p) {
  const raw = toPosix(String(p || '').trim());
  if (!raw) return '';
  return path.posix
    .normalize(raw)
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Determine whether two relative paths are identical or one contains the other.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function pathsOverlap(a, b) {
  const na = normComparePath(a);
  const nb = normComparePath(b);
  if (!na || !nb) return false;
  return na === nb || na.startsWith(nb + '/') || nb.startsWith(na + '/');
}

/**
 * Resolve a relative path strictly inside root, throwing on escape or unsafe segments.
 * @param {string} root
 * @param {string} relPath
 * @returns {string}
 */
function resolveInsideRoot(root, relPath) {
  const check = inspectSafeRelPath(relPath, { allowLeadingDotSlash: true });
  if (!check.ok) {
    const err = new Error(`UNSAFE_PATH: ${check.reason} (${relPath})`);
    err.code = 'UNSAFE_PATH';
    throw err;
  }
  const base = resolveRoot(root);
  const abs = path.resolve(base, check.normalized);
  const rel = path.relative(base, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error(`UNSAFE_PATH: resolved path escapes root (${relPath})`);
    err.code = 'UNSAFE_PATH';
    throw err;
  }
  return abs;
}

/**
 * Compute SHA-256 hex digest of a string or Buffer.
 * @param {string|Buffer} data
 * @returns {string}
 */
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Compute SHA-256 hex digest of a file on disk.
 * @param {string} absPath
 * @returns {string}
 */
function sha256File(absPath) {
  return sha256(fs.readFileSync(absPath));
}

/**
 * Compute deterministic multi-file SHA-256 digest with an explicit, reproducible recipe:
 * sort relative POSIX paths lexicographically (UTF-16 code-unit order), format each line as
 * `<relPosix>\t<fileSha256>\n`, and hash the joined manifest with SHA-256.
 *
 * @param {string} root
 * @param {string[]} relFiles
 * @returns {{ digest: string, recipe: string, files: Array<{ path: string, sha256: string, bytes: number }> }}
 */
function multiFileDigest(root, relFiles) {
  const base = resolveRoot(root);
  const sorted = [...new Set(relFiles.map(f => normComparePath(f) ? toPosix(f).replace(/^\.\//, '') : '').filter(Boolean))]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files = [];
  const lines = [];
  for (const rel of sorted) {
    const abs = path.resolve(base, rel);
    const buf = fs.readFileSync(abs);
    const h = sha256(buf);
    files.push({ path: rel, sha256: h, bytes: buf.length });
    lines.push(`${rel}\t${h}\n`);
  }
  return {
    digest: sha256(lines.join('')),
    recipe: 'sorted-posix-relpath + TAB + sha256-hex + LF, hashed with sha256',
    files,
  };
}

/**
 * Validate a non-zero 64-character hex SHA-256 string.
 * @param {string} hash
 * @returns {boolean}
 */
function isValidSha256(hash) {
  if (typeof hash !== 'string') return false;
  const t = hash.trim();
  return SHA256_RE.test(t) && !ALL_ZERO_SHA256_RE.test(t);
}

/**
 * Safe text read returning null on failure.
 * @param {string} absPath
 * @param {number} [maxBytes]
 * @returns {string|null}
 */
function safeReadText(absPath, maxBytes = 2 * 1024 * 1024) {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

/**
 * Safe JSON read returning null on failure.
 * @param {string} absPath
 * @returns {any|null}
 */
function safeReadJson(absPath) {
  const txt = safeReadText(absPath, 16 * 1024 * 1024);
  if (txt === null) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

/**
 * Atomic file write via temp file in the same directory + rename.
 * @param {string} absPath
 * @param {string} content
 */
function atomicWriteText(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, absPath);
}

/**
 * Atomic pretty JSON write.
 * @param {string} absPath
 * @param {any} value
 */
function atomicWriteJson(absPath, value) {
  atomicWriteText(absPath, JSON.stringify(value, null, 2) + '\n');
}

/**
 * Bounded recursive directory walker skipping build/vendor/VCS/state folders and symlinks.
 * @param {string} rootDir
 * @param {{ maxDepth?: number, maxEntries?: number, skipDirs?: Set<string> }} [opts]
 * @param {(entry: { abs: string, rel: string, name: string, depth: number, isDir: boolean }) => void} onEntry
 */
function walkBounded(rootDir, opts, onEntry) {
  const base = resolveRoot(rootDir);
  const maxDepth = Number.isFinite(opts?.maxDepth) ? opts.maxDepth : 6;
  const maxEntries = Number.isFinite(opts?.maxEntries) ? opts.maxEntries : 5000;
  const skipDirs = opts?.skipDirs || DEFAULT_SKIP_DIRS;
  let visited = 0;
  let truncated = false;

  function rec(dir, depth) {
    if (depth > maxDepth || visited >= maxEntries) {
      if (visited >= maxEntries) truncated = true;
      return;
    }
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      if (visited >= maxEntries) {
        truncated = true;
        return;
      }
      if (ent.isSymbolicLink()) continue;
      const abs = path.join(dir, ent.name);
      const rel = relPosix(base, abs);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        visited++;
        onEntry({ abs, rel, name: ent.name, depth, isDir: true });
        rec(abs, depth + 1);
      } else if (ent.isFile()) {
        visited++;
        onEntry({ abs, rel, name: ent.name, depth, isDir: false });
      }
    }
  }

  if (fs.existsSync(base)) rec(base, 0);
  return { visited, truncated };
}

/**
 * Parse YAML frontmatter block (`--- ... ---`) at the top of a markdown file.
 * @param {string} text
 */
function parseFrontmatter(text) {
  const s = String(text || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(s);
  if (!m) return { hasFrontmatter: false, raw: '', data: {}, body: s, endLine: 0 };
  const raw = m[1];
  const data = {};
  let currentKey = null;
  for (const line of raw.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      currentKey = kv[1].trim();
      data[currentKey] = kv[2].trim().replace(/^["']|["']$/g, '');
    } else if (currentKey && /^\s+/.test(line)) {
      data[currentKey] = `${data[currentKey]} ${line.trim()}`.trim();
    }
  }
  const endLine = m[0].split(/\r?\n/).length;
  return { hasFrontmatter: true, raw, data, body: s.slice(m[0].length), endLine };
}

/**
 * Estimate token count conservatively using max(chars / 4, words * 1.33).
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const byChars = Math.ceil(s.length / 4);
  const words = s.trim().split(/\s+/).filter(Boolean).length;
  const byWords = Math.ceil(words * 1.33);
  return Math.max(byChars, byWords);
}

/**
 * Measure exact line, normalized-100-col, byte, char, word, token, and density metrics.
 * @param {string} text
 */
function measureDensity(text) {
  const s = String(text || '');
  const trimmedEnd = s.replace(/\r?\n$/, '');
  const lines = trimmedEnd.length === 0 ? [] : trimmedEnd.split(/\r?\n/);
  let normalizedLines = 0;
  for (const line of lines) {
    normalizedLines += Math.max(1, Math.ceil(line.length / 100));
  }
  const rawLines = lines.length;
  const bytes = Buffer.byteLength(s, 'utf8');
  const chars = s.length;
  const words = s.trim() ? s.trim().split(/\s+/).length : 0;
  const estTokens = Math.ceil(chars / 4);
  const densityRatio = rawLines > 0 ? Number((normalizedLines / rawLines).toFixed(2)) : 0;
  return { rawLines, normalizedLines, bytes, chars, words, estTokens, densityRatio };
}

/**
 * Tokenize natural-language text into lowercase deduplicated terms.
 * @param {string} text
 * @returns {string[]}
 */
function tokenize(text) {
  return [...new Set(String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9._-]{1,35}/g) || [])];
}

/**
 * Create a structured Error with a machine-readable `code`.
 * @param {string} code
 * @param {string} message
 */
function makeError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

module.exports = {
  DEFAULT_SKIP_DIRS,
  resolveRoot,
  statePaths,
  toPosix,
  relPosix,
  inspectSafeRelPath,
  normComparePath,
  pathsOverlap,
  resolveInsideRoot,
  sha256,
  sha256File,
  multiFileDigest,
  isValidSha256,
  safeReadText,
  safeReadJson,
  atomicWriteText,
  atomicWriteJson,
  walkBounded,
  parseFrontmatter,
  estimateTokens,
  measureDensity,
  tokenize,
  makeError,
};
