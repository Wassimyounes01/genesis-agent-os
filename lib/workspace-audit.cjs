'use strict';
/**
 * lib/workspace-audit.cjs — Workspace Hygiene Auditor & Reversible Safe Folder Organizer.
 *
 * Part 1 (`auditWorkspace`):
 *   - Always-loaded rule caps: 24,000 B per file, 20,000 est. tokens aggregate
 *   - Broken relative markdown links in rules & skills
 *   - Empty 0-file skill stub directories
 *   - Agent High/Pro model floor drift (`model: sonnet|haiku|flash|flash_lite`)
 *   - `.bak` / `.bak-*` / `*.proposed` clutter
 *   - Nested `> 24 KB` CLAUDE.md / AGENTS.md rule files (bounded depth <= 3)
 *
 * Part 2 (`auditOrganization` + `verifyPlanSafe`):
 *   - Reversible dry-run clutter planner (0 files mutated on disk)
 *   - Strict Wave 4B path safety invariant: rejects leading & mid-path `..`, `//`, `/./`,
 *     leading `./`, absolute paths, NUL bytes, and overlaps with protected core/indexed paths.
 */
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const {
  DEFAULT_SKIP_DIRS,
  resolveRoot,
  statePaths,
  relPosix,
  inspectSafeRelPath,
  normComparePath,
  pathsOverlap,
  safeReadText,
  atomicWriteJson,
  walkBounded,
  parseFrontmatter,
  measureDensity,
} = require('./fs-safe.cjs');
const { extractMarkdownLinks, checkPolicyFreshness } = require('./prompt-lint.cjs');

const RULE_FILE_BYTE_CAP = 24000;
const RULES_AGGREGATE_TOKEN_CAP = 20000;
const SEVERITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });

const MUTATING_ACTIONS = Object.freeze(new Set([
  'safe_archive',
  'safe_delete_empty_stub',
  'quarantine_hazard',
  'delete',
  'move',
  'remove',
  'archive',
]));

const PROTECTED_CORE_FILES = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'CAPABILITY-INDEX.md',
  'README.md',
  'LICENSE',
  'package.json',
]);

function listMatchingFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile() && (!predicate || predicate(e.name)))
      .map(e => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Audit a workspace for rule caps, broken links, empty stubs, model floor drift, and .bak clutter.
 * @param {{ root?: string, failOn?: string }} [opts]
 */
function auditWorkspace(opts = {}) {
  const t0 = performance.now();
  const wsRoot = resolveRoot(opts.root);
  const findings = [];
  const add = (severity, code, file, detail) => findings.push({ severity, code, file, detail });
  let filesScanned = 0;

  // 1. Always-loaded rule files & 24 KB / 20k-token caps
  const cursorRulesDir = path.join(wsRoot, '.cursor/rules');
  const corePaths = [
    path.join(wsRoot, 'AGENTS.md'),
    path.join(wsRoot, 'CLAUDE.md'),
    path.join(wsRoot, 'GEMINI.md'),
    ...listMatchingFiles(cursorRulesDir, n => /\.(?:md|mdc)$/i.test(n)),
  ];

  const alwaysLoaded = [];
  let totalCoreBytes = 0;
  let totalCoreTokens = 0;

  for (const abs of corePaths) {
    const text = safeReadText(abs);
    if (text === null) continue;
    filesScanned++;
    const m = measureDensity(text);
    const rel = relPosix(wsRoot, abs);
    alwaysLoaded.push({ file: rel, bytes: m.bytes, estTokens: m.estTokens, rawLines: m.rawLines });
    totalCoreBytes += m.bytes;
    totalCoreTokens += m.estTokens;

    if (m.bytes > RULE_FILE_BYTE_CAP) {
      add('P0', 'rule-over-24kb', rel, `${m.bytes}B exceeds 24,000B per-file rule cap`);
    }
    const lnks = extractMarkdownLinks(text);
    for (const lnk of lnks.relative) {
      if (!fs.existsSync(path.resolve(path.dirname(abs), lnk.target))) {
        add('P1', 'broken-rule-link', rel, `L${lnk.line}: broken relative link ${lnk.href}`);
      }
    }
    const drift = checkPolicyFreshness(text);
    if (drift.hits.length > 0) {
      add('P1', 'rule-model-floor-drift', rel, `${drift.hits.length} model-floor drift hit(s), first L${drift.hits[0].line}`);
    }
  }

  if (totalCoreTokens > RULES_AGGREGATE_TOKEN_CAP) {
    add('P0', 'rules-over-20k-tokens', 'core-rules', `${totalCoreTokens} est. tokens exceeds 20,000-token aggregate cap`);
  }

  // 2. Skills audit (.agents/skills, .claude/skills, skills)
  const skillStats = { active: 0, emptyStubs: 0, brokenLinks: 0 };
  for (const relRoot of ['.agents/skills', '.claude/skills', 'skills']) {
    const absRoot = path.join(wsRoot, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    let ents;
    try { ents = fs.readdirSync(absRoot, { withFileTypes: true }); } catch { continue; }
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const dirAbs = path.join(absRoot, ent.name);
      const skillMd = path.join(dirAbs, 'SKILL.md');
      if (!fs.existsSync(skillMd)) {
        const inner = fs.readdirSync(dirAbs);
        if (inner.length === 0) {
          skillStats.emptyStubs++;
          add('P1', 'empty-skill-stub', relPosix(wsRoot, dirAbs), 'Empty 0-file skill stub directory');
        }
        continue;
      }
      filesScanned++;
      skillStats.active++;
      const text = safeReadText(skillMd) || '';
      const rel = relPosix(wsRoot, skillMd);
      const fm = parseFrontmatter(text);
      const m = measureDensity(text);

      if (!fm.hasFrontmatter || !fm.data.name || !fm.data.description) {
        add('P2', 'skill-frontmatter-incomplete', rel, 'Missing YAML frontmatter name or description');
      }
      if (m.bytes > RULE_FILE_BYTE_CAP) {
        add('P1', 'skill-over-24kb', rel, `${m.bytes}B exceeds 24,000B cap`);
      }
      const lnks = extractMarkdownLinks(text);
      for (const lnk of lnks.relative) {
        if (!fs.existsSync(path.resolve(dirAbs, lnk.target))) {
          skillStats.brokenLinks++;
          add('P1', 'broken-skill-link', rel, `L${lnk.line}: broken relative link ${lnk.href}`);
        }
      }
      const drift = checkPolicyFreshness(text);
      if (drift.hits.length > 0) {
        add('P1', 'skill-policy-drift', rel, `${drift.hits.length} model-floor drift hit(s)`);
      }
    }
  }

  // 3. Agents audit (.claude/agents, agents) — High/Pro model floor
  const agentStats = { checked: 0, modelViolations: 0 };
  for (const relDir of ['.claude/agents', 'agents']) {
    const absDir = path.join(wsRoot, relDir);
    for (const abs of listMatchingFiles(absDir, n => n.endsWith('.md'))) {
      const text = safeReadText(abs);
      if (text === null) continue;
      filesScanned++;
      agentStats.checked++;
      const fm = parseFrontmatter(text);
      const model = String(fm.data.model || '').trim().toLowerCase();
      if (/^(?:sonnet|haiku|flash|flash_lite|gpt-3\.5)$/.test(model)) {
        agentStats.modelViolations++;
        add('P1', 'agent-model-floor-violation', relPosix(wsRoot, abs), `Pins model: ${model} (violates High/Pro model floor)`);
      }
    }
  }

  // 4. Bounded walk (depth <= 3) for .bak clutter, .proposed clutter, and nested >24KB rules
  let bakClutterCount = 0;
  let nestedOver24KBCount = 0;
  walkBounded(wsRoot, { maxDepth: 3, maxEntries: 3000, skipDirs: DEFAULT_SKIP_DIRS }, (ent) => {
    if (ent.isDir) return;
    if (/\.bak(?:[-._].*)?$/i.test(ent.name) || /\.proposed$/i.test(ent.name)) {
      bakClutterCount++;
      filesScanned++;
      add('P2', 'bak-or-proposed-clutter', ent.rel, `Stale backup/proposed clutter file (${ent.name})`);
      return;
    }
    if (ent.depth > 0 && /^(?:CLAUDE|AGENTS|GEMINI)\.md$/i.test(ent.name)) {
      let st;
      try { st = fs.statSync(ent.abs); } catch { return; }
      filesScanned++;
      if (st.size > RULE_FILE_BYTE_CAP) {
        nestedOver24KBCount++;
        add('P1', 'nested-rule-over-24kb', ent.rel, `Nested rule file ${st.size}B exceeds 24,000B cap`);
      }
    }
  });

  const bySeverity = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of findings) bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;

  const failOn = opts.failOn ? String(opts.failOn).toUpperCase() : null;
  let exitCode = 0;
  if (failOn === 'ANY') {
    exitCode = findings.length > 0 ? 1 : 0;
  } else if (failOn && Object.prototype.hasOwnProperty.call(SEVERITY_RANK, failOn)) {
    const maxRank = SEVERITY_RANK[failOn];
    exitCode = findings.some(f => (SEVERITY_RANK[f.severity] ?? 9) <= maxRank) ? 1 : 0;
  }

  return {
    schema: 'genesis-agent-os-audit-v1',
    root: wsRoot,
    durationMs: Number((performance.now() - t0).toFixed(2)),
    filesScanned,
    ok: findings.length === 0,
    exitCode,
    summary: {
      totalFindings: findings.length,
      bySeverity,
      alwaysLoadedFiles: alwaysLoaded.length,
      totalCoreBytes,
      totalCoreTokens,
      skillsActive: skillStats.active,
      emptySkillStubs: skillStats.emptyStubs,
      agentsChecked: agentStats.checked,
      agentModelViolations: agentStats.modelViolations,
      bakClutterCount,
      nestedOver24KBCount,
    },
    alwaysLoaded,
    findings,
  };
}

/**
 * Collect protected paths for a target workspace root so organize never proposes mutating them.
 */
function collectProtectedPaths(wsRoot) {
  const entries = [];
  const seen = new Set();
  const add = (rel, source) => {
    const n = normComparePath(rel);
    if (!n || seen.has(`${n}|${source}`)) return;
    seen.add(`${n}|${source}`);
    entries.push({ path: rel, norm: n, source });
  };

  for (const core of PROTECTED_CORE_FILES) add(core, 'core-protected');

  // Protect live package.json bin / main entrypoints if declared
  const pkgPath = path.join(wsRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.main === 'string') add(pkg.main.replace(/^\.\//, ''), 'package-main');
      if (typeof pkg.bin === 'string') add(pkg.bin.replace(/^\.\//, ''), 'package-bin');
      else if (pkg.bin && typeof pkg.bin === 'object') {
        for (const v of Object.values(pkg.bin)) {
          if (typeof v === 'string') add(v.replace(/^\.\//, ''), 'package-bin');
        }
      }
    } catch { /* ignore */ }
  }

  // Protect active skills that actually contain SKILL.md
  for (const relRoot of ['.agents/skills', '.claude/skills', 'skills']) {
    const absRoot = path.join(wsRoot, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    try {
      for (const ent of fs.readdirSync(absRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const skillMd = path.join(absRoot, ent.name, 'SKILL.md');
        if (fs.existsSync(skillMd)) add(relPosix(wsRoot, skillMd), 'active-skill');
      }
    } catch { /* ignore */ }
  }

  // Protect root historical GENESIS*.md files
  try {
    for (const ent of fs.readdirSync(wsRoot, { withFileTypes: true })) {
      if (ent.isFile() && /^genesis.*\.md$/i.test(ent.name)) {
        add(ent.name, 'historical-genesis-prompt');
      }
    }
  } catch { /* ignore */ }

  return entries;
}

/**
 * Verify a folder organization plan is safe and free of path traversal or protected-file collisions.
 * Enforces `path.posix.normalize` + raw rejection of mid-path `..`, `//`, `/./`, absolute paths.
 *
 * @param {object} plan
 * @param {{ root?: string, allowEmpty?: boolean }} [opts]
 */
function verifyPlanSafe(plan, opts = {}) {
  const wsRoot = resolveRoot(opts.root);
  if (!plan || typeof plan !== 'object') {
    return {
      safe: false,
      code: 2,
      checkedActionCount: 0,
      violations: [{ path: null, action: null, reason: 'Plan object is null or malformed (vacuous refusal).' }],
    };
  }

  const actions = Array.isArray(plan.actions) ? plan.actions : [];
  if (actions.length === 0) {
    if (opts.allowEmpty === true) {
      return { safe: true, code: 0, checkedActionCount: 0, protectedCount: collectProtectedPaths(wsRoot).length, violations: [] };
    }
    return {
      safe: false,
      code: 2,
      checkedActionCount: 0,
      violations: [{ path: null, action: null, reason: 'Plan contains 0 actions (vacuous plan refused).' }],
    };
  }

  const protectedEntries = collectProtectedPaths(wsRoot);
  const violations = [];
  let checkedActionCount = 0;

  for (const item of actions) {
    if (!item || typeof item !== 'object') {
      violations.push({ path: null, action: null, reason: 'Malformed action entry in plan.' });
      continue;
    }
    const action = String(item.action || '').toLowerCase();
    if (!MUTATING_ACTIONS.has(action)) continue;
    checkedActionCount++;

    const rawPath = String(item.path ?? '');
    const check = inspectSafeRelPath(rawPath, { allowLeadingDotSlash: false });
    if (!check.ok) {
      violations.push({
        path: rawPath,
        action,
        reason: `Unsafe path rejected (${check.reason}): "${rawPath}"`,
      });
      continue;
    }

    const nPath = normComparePath(check.normalized);
    if (!nPath.includes('/') && /^genesis.*\.md$/i.test(nPath)) {
      violations.push({
        path: rawPath,
        action,
        source: 'historical-genesis-prompt',
        reason: 'Historical root GENESIS*.md files must remain intact in place.',
      });
      continue;
    }

    for (const prot of protectedEntries) {
      if (pathsOverlap(nPath, prot.norm)) {
        violations.push({
          path: rawPath,
          action,
          matchedProtected: prot.path,
          source: prot.source,
          reason: `Protected path collision: "${rawPath}" (${action}) overlaps protected "${prot.path}" [${prot.source}]`,
        });
        break;
      }
    }
  }

  return {
    safe: violations.length === 0,
    code: violations.length === 0 ? 0 : 1,
    checkedActionCount,
    protectedCount: protectedEntries.length,
    violations,
  };
}

/**
 * Generate a reversible dry-run folder organization plan (mutates 0 files on disk).
 * @param {{ root?: string, write?: boolean }} [opts]
 */
function auditOrganization(opts = {}) {
  const t0 = performance.now();
  const wsRoot = resolveRoot(opts.root);
  const paths = statePaths(wsRoot);
  const protectedEntries = collectProtectedPaths(wsRoot);
  const isProtected = (rel) => protectedEntries.some(e => pathsOverlap(rel, e.norm));

  const actions = [];
  const buckets = {
    emptySkillStubs: [],
    bakAndProposedFiles: [],
    nestedOver24KBRules: [],
  };

  // 1. Empty skill stub directories
  for (const relRoot of ['.agents/skills', '.claude/skills', 'skills']) {
    const absRoot = path.join(wsRoot, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    let ents;
    try { ents = fs.readdirSync(absRoot, { withFileTypes: true }); } catch { continue; }
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const dirAbs = path.join(absRoot, ent.name);
      const inner = fs.readdirSync(dirAbs);
      if (inner.length === 0) {
        const rel = relPosix(wsRoot, dirAbs);
        if (!isProtected(rel)) {
          const item = { path: rel, action: 'safe_delete_empty_stub', bytes: 0, reversible: true, reason: 'Empty 0-file skill stub directory' };
          buckets.emptySkillStubs.push(item);
          actions.push(item);
        }
      }
    }
  }

  // 2. .bak / .proposed files & >24KB nested rules (bounded depth <= 3)
  walkBounded(wsRoot, { maxDepth: 3, maxEntries: 3000, skipDirs: DEFAULT_SKIP_DIRS }, (ent) => {
    if (ent.isDir) return;
    if (isProtected(ent.rel)) return;
    if (/\.bak(?:[-._].*)?$/i.test(ent.name) || /\.proposed$/i.test(ent.name)) {
      let bytes = 0;
      try { bytes = fs.statSync(ent.abs).size; } catch { /* ignore */ }
      const item = {
        path: ent.rel,
        action: 'safe_archive',
        archiveTarget: `.agent-os/archive/${ent.rel}`,
        bytes,
        reversible: true,
        reason: 'Backup or orphaned proposed file clutter',
      };
      buckets.bakAndProposedFiles.push(item);
      actions.push(item);
      return;
    }
    if (ent.depth > 0 && /^(?:CLAUDE|AGENTS|GEMINI)\.md$/i.test(ent.name)) {
      let bytes = 0;
      try { bytes = fs.statSync(ent.abs).size; } catch { /* ignore */ }
      if (bytes > RULE_FILE_BYTE_CAP) {
        const item = {
          path: ent.rel,
          action: 'quarantine_hazard',
          archiveTarget: `.agent-os/archive/${ent.rel}`,
          bytes,
          reversible: true,
          reason: `Nested rule file exceeds 24,000B cap (${bytes}B)`,
        };
        buckets.nestedOver24KBRules.push(item);
        actions.push(item);
      }
    }
  });

  const reclaimableBytes = actions.reduce((acc, a) => acc + (a.bytes || 0), 0);
  const plan = {
    schema: 'genesis-agent-os-organize-plan-v1',
    generatedAt: new Date().toISOString(),
    dryRunOnly: true,
    reversible: true,
    filesMutatedOnDisk: 0,
    durationMs: Number((performance.now() - t0).toFixed(2)),
    summary: {
      totalProposedActions: actions.length,
      reclaimableBytes,
      reclaimableEstTokens: Math.ceil(reclaimableBytes / 4),
      emptySkillStubsCount: buckets.emptySkillStubs.length,
      bakAndProposedCount: buckets.bakAndProposedFiles.length,
      nestedOver24KBCount: buckets.nestedOver24KBRules.length,
      protectedPathsCount: protectedEntries.length,
    },
    buckets,
    actions,
  };

  plan.safetyVerification = verifyPlanSafe(plan, { root: wsRoot, allowEmpty: true });

  let writtenPath = null;
  if (opts.write === true) {
    atomicWriteJson(paths.organizePlanPath, plan);
    writtenPath = relPosix(wsRoot, paths.organizePlanPath);
  }
  return { plan, writtenPath };
}

module.exports = {
  RULE_FILE_BYTE_CAP,
  RULES_AGGREGATE_TOKEN_CAP,
  MUTATING_ACTIONS,
  auditWorkspace,
  auditOrganization,
  verifyPlanSafe,
  collectProtectedPaths,
};
