'use strict';
/**
 * lib/capability-index.cjs — Metadata-only capability discovery & inverted-index builder.
 *
 * Scans any user workspace (--root <dir> or process.cwd()) in < 150 ms without loading
 * full document bodies into memory, discovering:
 *   - Skills:  .agents/skills/<name>/SKILL.md, .claude/skills/<name>/SKILL.md, skills/<name>/SKILL.md
 *   - Agents:  .claude/agents/*.md, agents/*.md
 *   - Rules:   AGENTS.md, CLAUDE.md, GEMINI.md, .cursor/rules/*.md|*.mdc
 *   - Docs:    root *.md, docs/**\/*.md
 *   - Packages: package.json (root & depth <= 2)
 *   - Scripts: scripts/**\/*.{cjs,mjs,js,py,sh,ps1}, bin/*, src/* (bounded)
 *
 * Outputs:
 *   - <root>/.agent-os/capability-index.json
 *   - <root>/CAPABILITY-INDEX.md
 */
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const {
  DEFAULT_SKIP_DIRS,
  resolveRoot,
  statePaths,
  relPosix,
  safeReadText,
  safeReadJson,
  atomicWriteJson,
  atomicWriteText,
  walkBounded,
  parseFrontmatter,
  tokenize,
} = require('./fs-safe.cjs');

const INDEX_SCHEMA = 'genesis-agent-os-capability-index-v1';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'your', 'when',
  'what', 'where', 'have', 'will', 'uses', 'used', 'using', 'only', 'must', 'also',
  'file', 'files', 'md', 'json', 'cjs', 'js', 'ts',
]);

const DEFAULT_SYNONYMS = Object.freeze({
  test: ['tests', 'verify', 'verification', 'eval', 'lint', 'audit'],
  tests: ['test', 'verify', 'verification', 'eval'],
  verify: ['test', 'audit', 'lint', 'check', 'swarm-check'],
  lint: ['prompt', 'audit', 'verify', 'gates'],
  prompt: ['prompts', 'lint', 'compile', 'mega-prompt', 'template'],
  swarm: ['multi-agent', 'orchestration', 'parallel', 'contract', 'worker'],
  agent: ['agents', 'swarm', 'orchestration', 'worker'],
  skill: ['skills', 'workflow', 'playbook'],
  rule: ['rules', 'constitution', 'policy', 'agents', 'claude'],
  rules: ['rule', 'constitution', 'policy', 'audit'],
  audit: ['drift', 'clutter', 'organize', 'hygiene', 'lint'],
  clean: ['organize', 'clutter', 'audit', 'archive'],
  organize: ['clean', 'clutter', 'audit', 'archive'],
  reward: ['rl', 'policy', 'score', 'waste', 'anti-gaming'],
  rl: ['reward', 'policy', 'ucb1', 'ema', 'waste'],
  lesson: ['teach', 'peer', 'lessons', 'bus', 'memory'],
  teach: ['lesson', 'lessons', 'peer', 'bus'],
  route: ['router', 'index', 'capability', 'discover'],
  docs: ['documentation', 'readme', 'quickstart', 'guide', 'md'],
  api: ['http', 'https', 'rest', 'endpoint', 'server', 'github'],
  build: ['compile', 'package', 'bundle', 'script', 'scripts'],
  refactor: ['code', 'module', 'clean', 'migrate'],
  migrate: ['migration', 'schema', 'storage', 'rollback'],
  security: ['secret', 'pii', 'sanitize', 'guard', 'boundary'],
  publish: ['github', 'release', 'deploy', 'package'],
});

const SCRIPT_EXT_RE = /\.(?:cjs|mjs|js|ts|tsx|py|sh|ps1)$/i;

/**
 * Read only the leading metadata snippet of a file (up to 1600 bytes) to prevent body bloat.
 * @param {string} absPath
 * @returns {string}
 */
function readHeadSnippet(absPath, maxBytes = 1600) {
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Extract first heading and a short one-line summary from a markdown head snippet.
 * @param {string} head
 * @returns {{ title: string, summary: string, frontmatter: Record<string, string> }}
 */
function extractMarkdownMeta(head) {
  const fm = parseFrontmatter(head);
  const body = fm.body || '';
  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const title = (fm.data.name || fm.data.title || (headingMatch ? headingMatch[1].trim() : '')).slice(0, 120);
  let summary = fm.data.description || '';
  if (!summary) {
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('---') || t.startsWith('```') || t.startsWith('|')) continue;
      summary = t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]/g, '');
      break;
    }
  }
  return {
    title,
    summary: summary.replace(/\s+/g, ' ').trim().slice(0, 220),
    frontmatter: fm.data,
  };
}

function addPosting(inverted, term, ref) {
  if (!term || term.length < 2 || STOP_WORDS.has(term)) return;
  if (!inverted[term]) inverted[term] = [];
  if (!inverted[term].includes(ref)) inverted[term].push(ref);
}

function indexEntityTerms(inverted, ref, parts) {
  const combined = parts.filter(Boolean).join(' ');
  for (const tok of tokenize(combined)) {
    addPosting(inverted, tok, ref);
    if (tok.includes('-') || tok.includes('_') || tok.includes('.')) {
      for (const sub of tok.split(/[-_.]+/)) {
        addPosting(inverted, sub, ref);
      }
    }
  }
}

function discoverSkills(wsRoot) {
  const skillRoots = [
    { dir: '.agents/skills', priority: 3 },
    { dir: '.claude/skills', priority: 2 },
    { dir: 'skills', priority: 1 },
  ];
  const skills = [];
  const seen = new Set();

  for (const r of skillRoots) {
    const absRoot = path.join(wsRoot, r.dir);
    if (!fs.existsSync(absRoot)) continue;
    let ents;
    try { ents = fs.readdirSync(absRoot, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const skillMd = path.join(absRoot, ent.name, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      const st = fs.statSync(skillMd);
      const head = readHeadSnippet(skillMd);
      const meta = extractMarkdownMeta(head);
      const id = (meta.frontmatter.name || ent.name).toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      const hasRefs = fs.existsSync(path.join(absRoot, ent.name, 'references'));
      skills.push({
        id,
        name: meta.frontmatter.name || ent.name,
        description: meta.summary,
        path: relPosix(wsRoot, skillMd),
        sourceRoot: r.dir,
        priority: r.priority,
        bytes: st.size,
        hasReferences: hasRefs,
      });
    }
  }
  return skills;
}

function discoverAgents(wsRoot) {
  const agentRoots = [
    { dir: '.claude/agents', priority: 2 },
    { dir: 'agents', priority: 1 },
  ];
  const agents = [];
  const seen = new Set();

  for (const r of agentRoots) {
    const absRoot = path.join(wsRoot, r.dir);
    if (!fs.existsSync(absRoot)) continue;
    let ents;
    try { ents = fs.readdirSync(absRoot, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const abs = path.join(absRoot, ent.name);
      const st = fs.statSync(abs);
      const head = readHeadSnippet(abs);
      const meta = extractMarkdownMeta(head);
      const id = (meta.frontmatter.name || ent.name.replace(/\.md$/i, '')).toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      agents.push({
        id,
        name: meta.frontmatter.name || ent.name.replace(/\.md$/i, ''),
        model: meta.frontmatter.model || 'inherit',
        description: meta.summary,
        path: relPosix(wsRoot, abs),
        bytes: st.size,
      });
    }
  }
  return agents;
}

function discoverRules(wsRoot) {
  const rules = [];
  const candidates = [
    path.join(wsRoot, 'AGENTS.md'),
    path.join(wsRoot, 'CLAUDE.md'),
    path.join(wsRoot, 'GEMINI.md'),
  ];
  const cursorRulesDir = path.join(wsRoot, '.cursor/rules');
  if (fs.existsSync(cursorRulesDir)) {
    try {
      const ents = fs.readdirSync(cursorRulesDir, { withFileTypes: true })
        .filter(e => e.isFile() && /\.(?:md|mdc)$/i.test(e.name))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const ent of ents) candidates.push(path.join(cursorRulesDir, ent.name));
    } catch { /* ignore */ }
  }
  for (const abs of candidates) {
    if (!fs.existsSync(abs)) continue;
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile()) continue;
    const head = readHeadSnippet(abs);
    const meta = extractMarkdownMeta(head);
    const rel = relPosix(wsRoot, abs);
    rules.push({
      id: rel.toLowerCase(),
      name: path.basename(abs),
      path: rel,
      bytes: st.size,
      estTokens: Math.ceil(st.size / 4),
      summary: meta.summary,
    });
  }
  return rules;
}

function discoverDocsPackagesScripts(wsRoot, rulePathSet) {
  const docs = [];
  const packages = [];
  const scripts = [];
  const seenDocs = new Set();

  walkBounded(wsRoot, { maxDepth: 3, maxEntries: 2500, skipDirs: DEFAULT_SKIP_DIRS }, (ent) => {
    if (ent.isDir) return;
    const rel = ent.rel;
    const lower = rel.toLowerCase();

    if (ent.name === 'package.json' && ent.depth <= 2) {
      const pkg = safeReadJson(ent.abs);
      if (pkg && typeof pkg === 'object') {
        packages.push({
          id: (pkg.name || path.dirname(rel) || 'root').toLowerCase(),
          name: pkg.name || path.basename(wsRoot),
          version: pkg.version || '0.0.0',
          description: String(pkg.description || '').slice(0, 200),
          path: rel,
          scripts: pkg.scripts ? Object.keys(pkg.scripts).slice(0, 12) : [],
        });
      }
      return;
    }

    // Markdown docs/prompts (excluding skill/agent definitions already indexed)
    if (lower.endsWith('.md') && !lower.endsWith('/skill.md') && !lower.startsWith('.claude/agents/') && !lower.startsWith('agents/')) {
      const isRootDoc = ent.depth === 0;
      const isDocsDir = lower.startsWith('docs/') || lower.startsWith('prompts/');
      if ((isRootDoc || isDocsDir) && !rulePathSet.has(lower) && !seenDocs.has(lower) && lower !== 'capability-index.md') {
        seenDocs.add(lower);
        let st;
        try { st = fs.statSync(ent.abs); } catch { return; }
        const head = readHeadSnippet(ent.abs);
        const meta = extractMarkdownMeta(head);
        docs.push({
          id: lower,
          title: meta.title || ent.name.replace(/\.md$/i, ''),
          summary: meta.summary,
          path: rel,
          bytes: st.size,
          isPrompt: /genesis|prompt|contract|plan/i.test(ent.name),
        });
      }
      return;
    }

    // Runnable scripts / source modules (bounded to top 80 most relevant files)
    if (SCRIPT_EXT_RE.test(ent.name) && scripts.length < 80) {
      const inCodeDir = ent.depth === 0 || /^(?:scripts|bin|lib|src|tests?)\//i.test(rel);
      if (inCodeDir) {
        let st;
        try { st = fs.statSync(ent.abs); } catch { return; }
        scripts.push({
          id: lower,
          name: ent.name,
          path: rel,
          bytes: st.size,
          isTest: /\.test\.|\btests?\//i.test(rel),
        });
      }
    }
  });

  return { docs, packages, scripts };
}

/**
 * Render a compact, human-readable CAPABILITY-INDEX.md file for the user's workspace.
 * @param {object} index
 * @returns {string}
 */
function renderCapabilityIndexMarkdown(index) {
  const c = index.counts;
  const lines = [
    '# Capability Index',
    '',
    `Generated by Genesis Agent OS in ${index.buildDurationMs} ms · Root: \`.\` · Metadata-only (zero full-body bloat).`,
    '',
    '## Summary',
    '',
    '| Surface | Count |',
    '| --- | --- |',
    `| Rules | ${c.rules} |`,
    `| Skills | ${c.skills} |`,
    `| Agents | ${c.agents} |`,
    `| Docs & Prompts | ${c.docs} |`,
    `| Packages | ${c.packages} |`,
    `| Code & Scripts | ${c.scripts} |`,
    `| Inverted Index Terms | ${c.invertedTerms} |`,
    '',
  ];

  if (index.rules.length) {
    lines.push('## Rules', '');
    for (const r of index.rules) {
      lines.push(`- \`${r.path}\` (${r.bytes} B, ~${r.estTokens} tok)${r.summary ? ` — ${r.summary}` : ''}`);
    }
    lines.push('');
  }

  if (index.skills.length) {
    lines.push('## Skills', '');
    for (const s of index.skills.slice(0, 40)) {
      lines.push(`- **${s.name}** (\`${s.path}\`)${s.description ? ` — ${s.description}` : ''}`);
    }
    lines.push('');
  }

  if (index.agents.length) {
    lines.push('## Agents', '');
    for (const a of index.agents.slice(0, 30)) {
      lines.push(`- **${a.name}** (\`${a.path}\`, model: \`${a.model}\`)${a.description ? ` — ${a.description}` : ''}`);
    }
    lines.push('');
  }

  if (index.docs.length) {
    lines.push('## Docs & Prompts', '');
    for (const d of index.docs.slice(0, 30)) {
      lines.push(`- \`${d.path}\` — ${d.summary || d.title}`);
    }
    lines.push('');
  }

  if (index.packages.length) {
    lines.push('## Packages', '');
    for (const p of index.packages.slice(0, 20)) {
      lines.push(`- **${p.name}** \`${p.version}\` (\`${p.path}\`)${p.scripts.length ? ` · scripts: ${p.scripts.join(', ')}` : ''}`);
    }
    lines.push('');
  }

  lines.push('## Quick Commands', '');
  lines.push('- Route a task: `genesis-agent-os route "<objective>" --compact`');
  lines.push('- Compile 6-layer plan: `genesis-agent-os compile "<objective>" --compact`');
  lines.push('- Refresh index: `genesis-agent-os index --write`');
  lines.push('');
  return lines.join('\n');
}

/**
 * Build the capability index for a workspace root.
 * @param {{ root?: string, write?: boolean }} [opts]
 */
function buildCapabilityIndex(opts = {}) {
  const t0 = performance.now();
  const wsRoot = resolveRoot(opts.root);
  const paths = statePaths(wsRoot);

  const rules = discoverRules(wsRoot);
  const rulePathSet = new Set(rules.map(r => r.path.toLowerCase()));
  const skills = discoverSkills(wsRoot);
  const agents = discoverAgents(wsRoot);
  const { docs, packages, scripts } = discoverDocsPackagesScripts(wsRoot, rulePathSet);

  const inverted = Object.create(null);
  for (const s of skills) indexEntityTerms(inverted, `skill:${s.id}`, [s.id, s.name, s.description, s.path]);
  for (const a of agents) indexEntityTerms(inverted, `agent:${a.id}`, [a.id, a.name, a.description, a.path]);
  for (const r of rules) indexEntityTerms(inverted, `rule:${r.id}`, [r.name, r.summary, r.path, 'rule', 'rules']);
  for (const d of docs) indexEntityTerms(inverted, `doc:${d.id}`, [d.title, d.summary, d.path, d.isPrompt ? 'prompt' : 'doc']);
  for (const p of packages) indexEntityTerms(inverted, `pkg:${p.id}`, [p.name, p.description, ...p.scripts, p.path]);
  for (const sc of scripts) indexEntityTerms(inverted, `script:${sc.id}`, [sc.name, sc.path, sc.isTest ? 'test' : 'code']);

  const buildDurationMs = Number((performance.now() - t0).toFixed(2));
  const index = {
    schema: INDEX_SCHEMA,
    version: 1,
    generatedAt: new Date().toISOString(),
    buildDurationMs,
    counts: {
      skills: skills.length,
      agents: agents.length,
      rules: rules.length,
      docs: docs.length,
      packages: packages.length,
      scripts: scripts.length,
      invertedTerms: Object.keys(inverted).length,
    },
    synonyms: DEFAULT_SYNONYMS,
    rules,
    skills,
    agents,
    docs,
    packages,
    scripts,
    inverted,
  };

  let written = null;
  if (opts.write === true) {
    const md = renderCapabilityIndexMarkdown(index);
    atomicWriteJson(paths.indexPath, index);
    atomicWriteText(paths.indexMarkdownPath, md);
    written = {
      indexPath: relPosix(wsRoot, paths.indexPath),
      markdownPath: relPosix(wsRoot, paths.indexMarkdownPath),
      indexBytes: Buffer.byteLength(JSON.stringify(index, null, 2) + '\n', 'utf8'),
      markdownBytes: Buffer.byteLength(md, 'utf8'),
    };
  }

  return { index, written };
}

/**
 * Load an existing capability index from <root>/.agent-os/capability-index.json,
 * or build one in-memory on the fly when none is persisted yet.
 * @param {{ root?: string, rebuild?: boolean }} [opts]
 */
function loadOrBuildIndex(opts = {}) {
  const wsRoot = resolveRoot(opts.root);
  const paths = statePaths(wsRoot);
  if (!opts.rebuild) {
    const existing = safeReadJson(paths.indexPath);
    if (existing && existing.schema === INDEX_SCHEMA) {
      return { index: existing, fromDisk: true, indexPath: paths.indexPath };
    }
  }
  const { index } = buildCapabilityIndex({ root: wsRoot, write: false });
  return { index, fromDisk: false, indexPath: paths.indexPath };
}

module.exports = {
  INDEX_SCHEMA,
  DEFAULT_SYNONYMS,
  buildCapabilityIndex,
  loadOrBuildIndex,
  renderCapabilityIndexMarkdown,
};
