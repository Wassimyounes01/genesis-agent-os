'use strict';
/**
 * lib/instant-router.cjs — Sub-50ms Inverted-Index + Synonym + RL-Weighted Capability Router.
 *
 * Queries the workspace metadata index (<root>/.agent-os/capability-index.json, or auto-built
 * in-memory if absent), applies RL utility adjustments from <root>/.agent-os/rl-policy-store.json,
 * pulls up to 3 relevant peer lessons from <root>/.agent-os/peer-lessons-bus.json, and emits:
 *   - Top-3 skills, top-3 agents, top-3 docs, top-3 scripts
 *   - Minimal progressive-disclosure read shortlist (<= 6 files)
 *   - Conservative token savings estimate vs full-corpus loading
 *   - Compact string output guaranteed < 350 est. tokens
 */
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const {
  resolveRoot,
  statePaths,
  safeReadJson,
  estimateTokens,
} = require('./fs-safe.cjs');
const { loadOrBuildIndex } = require('./capability-index.cjs');

const COMPACT_TOKEN_BUDGET = 350;
const MAX_QUERY_LEN = 2000;

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'for', 'of', 'in', 'on', 'with', 'my', 'our',
  'please', 'can', 'you', 'me', 'i', 'this', 'that', 'it', 'is', 'be', 'do', 'make',
  'get', 'add', 'run', 'use', 'from', 'into', 'about', 'next', 'new', 'how', 'what',
  'when', 'where', 'why', 'best', 'help', 'want', 'need', 'just', 'some', 'all', 'any',
  'are', 'was', 'were', 'we', 'they', 'them', 'their', 'there', 'here', 'your', 'its',
]);

const _indexCache = new Map();

function normalize(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9-]+/g, ' ').trim();
}

function stemToken(token) {
  if (token.length < 4) return null;
  if (token.endsWith('ies') && token.length > 5) return token.slice(0, -3) + 'y';
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('es') && token.length > 4 && /(sh|ch|x|z|s)es$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) return token.slice(0, -1);
  return null;
}

function extractQueryTokens(query) {
  const norm = normalize(query);
  if (!norm) return [];
  const out = [];
  for (const part of norm.split(/\s+/)) {
    const cleaned = part.replace(/^-+|-+$/g, '');
    if (!cleaned || cleaned.length < 2) continue;
    if (!STOP_WORDS.has(cleaned)) out.push(cleaned);
    if (cleaned.includes('-')) {
      for (const sub of cleaned.split('-')) {
        if (sub.length >= 2 && !STOP_WORDS.has(sub)) out.push(sub);
      }
    }
  }
  return [...new Set(out)];
}

function expandTokens(directTokens, synonymMap) {
  const weights = new Map();
  const add = (tok, w) => {
    const prev = weights.get(tok) || 0;
    if (w > prev) weights.set(tok, w);
  };
  for (const tok of directTokens) {
    add(tok, 1.0);
    const stem = stemToken(tok);
    if (stem && !STOP_WORDS.has(stem)) add(stem, 0.8);
    const syns = (synonymMap && synonymMap[tok]) || (stem && synonymMap && synonymMap[stem]) || null;
    if (Array.isArray(syns)) {
      for (const syn of syns) {
        add(syn, 0.58);
        if (syn.includes('-')) {
          for (const sub of syn.split('-')) {
            if (sub.length >= 2 && !STOP_WORDS.has(sub)) add(sub, 0.35);
          }
        }
      }
    }
  }
  return weights;
}

function getCachedIndex(wsRoot, opts = {}) {
  if (opts.index && typeof opts.index === 'object') return opts.index;
  const paths = statePaths(wsRoot);
  if (!opts.noCache && fs.existsSync(paths.indexPath)) {
    const st = fs.statSync(paths.indexPath);
    const hit = _indexCache.get(paths.indexPath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.index;
    }
    const loaded = loadOrBuildIndex({ root: wsRoot });
    if (loaded.fromDisk) {
      _indexCache.set(paths.indexPath, { mtimeMs: st.mtimeMs, size: st.size, index: loaded.index });
    }
    return loaded.index;
  }
  return loadOrBuildIndex({ root: wsRoot }).index;
}

function extractRlUtilities(rlStore) {
  if (!rlStore || typeof rlStore !== 'object') return [];
  const raw = rlStore.utilities;
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([id, val]) => ({ id, ...(val && typeof val === 'object' ? val : {}) }));
  }
  return [];
}

function computeRlAdjustment(utilities, kind, entityId) {
  if (!utilities.length) return 0;
  let delta = 0;
  const keys = new Set([
    String(entityId || '').toLowerCase(),
    `${kind}:${String(entityId || '').toLowerCase()}`,
  ]);
  for (const u of utilities) {
    if (!u || typeof u !== 'object') continue;
    const uid = String(u.id || u.utilityId || '').toLowerCase();
    if (!keys.has(uid)) continue;
    const status = String(u.status || '').toLowerCase();
    const reward = Number(u.avgReward ?? u.emaReward ?? 0);
    if (!Number.isFinite(reward)) continue;
    if ((status === 'active' || status === 'promoted') && reward > 0) {
      delta += Math.min(3.5, Math.max(0.25, reward * 3.0));
    } else if (status === 'demoted') {
      delta -= 2.5;
    }
  }
  return Number(delta.toFixed(3));
}

function selectPeerLessons(bus, expandedTokens, domainHint, limit = 3) {
  if (!bus || !Array.isArray(bus.lessons) || bus.lessons.length === 0) return [];
  const rankBase = { promoted: 30, verified: 20, 'live-hint': 10 };
  const scored = [];

  for (const lesson of bus.lessons) {
    if (!lesson || typeof lesson !== 'object') continue;
    const status = String(lesson.status || '').toLowerCase();
    if (status === 'refuted' || (Array.isArray(lesson.refutations) && lesson.refutations.length > 0)) continue;
    if (!rankBase[status]) continue;

    let rel = 0;
    const lDomain = String(lesson.domain || '').toLowerCase();
    if (domainHint && lDomain === domainHint) rel += 12;
    else if (lDomain === '*' || lDomain === 'general' || lDomain === 'all') rel += 4;

    for (const tag of (lesson.triggerTags || [])) {
      const nt = normalize(tag);
      if (!nt) continue;
      if (expandedTokens.has(nt)) rel += 8 * expandedTokens.get(nt);
      else {
        for (const sub of nt.split(/[\s-]+/)) {
          if (expandedTokens.has(sub)) rel += 4 * expandedTokens.get(sub);
        }
      }
    }
    for (const tok of extractQueryTokens(`${lesson.doRule || ''} ${lesson.dontRule || ''}`)) {
      if (expandedTokens.has(tok)) rel += 1.5 * expandedTokens.get(tok);
    }

    if (rel > 0 || expandedTokens.size === 0) {
      scored.push({
        id: lesson.id,
        domain: lesson.domain,
        status,
        label: `[${status}]`,
        doRule: lesson.doRule,
        dontRule: lesson.dontRule,
        score: Number((rankBase[status] + rel).toFixed(2)),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

function inferDomain(tokens, topSkills, topDocs, topScripts) {
  const joined = [
    ...tokens,
    ...topSkills.map(s => s.id),
    ...topDocs.map(d => d.path),
    ...topScripts.map(s => s.path),
  ].join(' ').toLowerCase();
  if (/\b(swarm|multi-agent|orchestr|layer|blueprint|worker)\b/.test(joined)) return 'orchestration';
  if (/\b(lint|eval|verify|audit|test|rubric)\b/.test(joined)) return 'verification';
  if (/\b(rl|reward|teach|lesson|peer|policy)\b/.test(joined)) return 'learning';
  if (/\b(clean|organize|clutter|archive)\b/.test(joined)) return 'hygiene';
  if (/\b(prompt|skill|rule|claude|agents)\b/.test(joined)) return 'prompting';
  if (/\b(email|outreach|inbound|secret|pii|security)\b/.test(joined)) return 'security';
  if (/\b(publish|deploy|release|github|package)\b/.test(joined)) return 'release';
  return 'general';
}

function formatCompactRoute(result) {
  const lines = [
    `ROUTE domain=${result.domain} latency=${result.latencyMs}ms`,
    `Skills: ${result.topSkills.map(s => s.id).join(', ') || 'none'}`,
    `Agents: ${result.topAgents.map(a => a.id).join(', ') || 'none'}`,
    `Docs: ${result.topDocs.map(d => d.path).join(', ') || 'none'}`,
    `Read(${result.readShortlist.length}): ${result.readShortlist.join(', ') || 'none'}`,
    `Savings: ~${result.tokenSavings.savedTokens} tok (${result.tokenSavings.savingsPct}%)`,
  ];
  if (result.peerLessons.length) {
    const lessonSummary = result.peerLessons
      .map(l => `${l.label} ${String(l.doRule).slice(0, 72)}`)
      .join(' ; ');
    lines.push(`Lessons: ${lessonSummary}`);
  }
  let text = lines.join('\n');
  while (estimateTokens(text) >= COMPACT_TOKEN_BUDGET && text.length > 80) {
    text = `${text.slice(0, text.length - 16).trimEnd()}...`;
  }
  return text;
}

/**
 * Route a natural-language query against the workspace capability index in < 50 ms.
 * @param {string} query
 * @param {{ root?: string, index?: object, compact?: boolean, noCache?: boolean }} [opts]
 */
function routeQuery(query, opts = {}) {
  const t0 = performance.now();
  const wsRoot = resolveRoot(opts.root);
  const paths = statePaths(wsRoot);
  const safeQuery = String(query || '').slice(0, MAX_QUERY_LEN).trim();
  const index = getCachedIndex(wsRoot, opts);

  const directTokens = extractQueryTokens(safeQuery);
  const expanded = expandTokens(directTokens, index.synonyms || {});
  const inverted = index.inverted || {};

  const rlStore = safeReadJson(paths.rlStorePath);
  const rlUtilities = extractRlUtilities(rlStore);
  const teachBus = safeReadJson(paths.teachBusPath);

  // Score postings using IDF-like weighting
  const totalDocs = Math.max(
    1,
    (index.skills?.length || 0) +
      (index.agents?.length || 0) +
      (index.rules?.length || 0) +
      (index.docs?.length || 0) +
      (index.packages?.length || 0) +
      (index.scripts?.length || 0)
  );
  const rawScores = new Map();
  for (const [term, weight] of expanded.entries()) {
    const refs = inverted[term];
    if (!Array.isArray(refs) || refs.length === 0) continue;
    const idf = Math.log(1 + totalDocs / (1 + refs.length)) + 0.5;
    for (const ref of refs) {
      rawScores.set(ref, (rawScores.get(ref) || 0) + weight * idf);
    }
  }

  function rankList(items, prefix, extraBonusFn) {
    const scored = items.map((item) => {
      const ref = `${prefix}:${item.id}`;
      let score = rawScores.get(ref) || 0;
      if (extraBonusFn) score += extraBonusFn(item, safeQuery.toLowerCase());
      const rlDelta = computeRlAdjustment(rlUtilities, prefix, item.id);
      score += rlDelta;
      return {
        ...item,
        score: Number(score.toFixed(3)),
        rlAdjustment: rlDelta,
      };
    });
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.id).localeCompare(String(b.id));
    });
    return scored.filter(x => x.score > 0).slice(0, 3);
  }

  const topSkills = rankList(index.skills || [], 'skill', (s, q) => (q.includes(s.id) ? 4.0 : 0) + (s.priority || 0) * 0.05);
  const topAgents = rankList(index.agents || [], 'agent', (a, q) => (q.includes(a.id) ? 4.0 : 0));
  const topDocs = rankList(index.docs || [], 'doc', (d, q) => (q.includes(d.title.toLowerCase()) ? 2.5 : 0));
  const topScripts = rankList(index.scripts || [], 'script', (sc, q) => (q.includes(sc.name.toLowerCase()) ? 3.5 : 0));

  const domain = inferDomain(directTokens, topSkills, topDocs, topScripts);
  const peerLessons = selectPeerLessons(teachBus, expanded, domain, 3);

  // Build progressive-disclosure read shortlist (<= 6 unique existing paths)
  const shortlist = [];
  const pushShort = (p) => {
    if (!p || shortlist.length >= 6 || shortlist.includes(p)) return;
    shortlist.push(p);
  };
  for (const r of (index.rules || []).slice(0, 2)) pushShort(r.path);
  for (const s of topSkills.slice(0, 2)) pushShort(s.path);
  for (const d of topDocs.slice(0, 2)) pushShort(d.path);
  for (const sc of topScripts.slice(0, 2)) pushShort(sc.path);
  for (const a of topAgents.slice(0, 1)) pushShort(a.path);

  // Conservative token savings estimate: full metadata corpus vs routed shortlist
  const allBytes = [
    ...(index.skills || []),
    ...(index.agents || []),
    ...(index.rules || []),
    ...(index.docs || []),
    ...(index.scripts || []),
  ].reduce((acc, item) => acc + (Number(item.bytes) || 0), 0);
  const shortlistSet = new Set(shortlist);
  const shortlistBytes = [
    ...(index.skills || []),
    ...(index.agents || []),
    ...(index.rules || []),
    ...(index.docs || []),
    ...(index.scripts || []),
  ]
    .filter(item => shortlistSet.has(item.path))
    .reduce((acc, item) => acc + (Number(item.bytes) || 0), 0);

  const fullCorpusTokens = Math.ceil(allBytes / 4);
  const routedTokens = Math.ceil(shortlistBytes / 4);
  const savedTokens = Math.max(0, fullCorpusTokens - routedTokens);
  const savingsPct = fullCorpusTokens > 0 ? Number(((savedTokens / fullCorpusTokens) * 100).toFixed(1)) : 0;

  const latencyMs = Number((performance.now() - t0).toFixed(2));
  const result = {
    schema: 'genesis-agent-os-route-v1',
    query: safeQuery,
    domain,
    latencyMs,
    tokensExtracted: directTokens,
    topSkills,
    topAgents,
    topDocs,
    topScripts,
    readShortlist: shortlist,
    peerLessons,
    tokenSavings: {
      fullCorpusTokens,
      routedTokens,
      savedTokens,
      savingsPct,
    },
  };

  result.compact = formatCompactRoute(result);
  result.compactEstTokens = estimateTokens(result.compact);
  return result;
}

module.exports = {
  COMPACT_TOKEN_BUDGET,
  routeQuery,
  extractQueryTokens,
  expandTokens,
  formatCompactRoute,
};
