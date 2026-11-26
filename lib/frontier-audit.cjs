'use strict';
/**
 * lib/frontier-audit.cjs — Portable 12-Gate Frontier Prompt & Agent Roster Auditor
 * Zero dependencies. Enforces G1-G8 core structure/links/freshness plus G9 KV-cache
 * static-prefix ordering, G10 frontier reasoning hygiene, G11 cross-family verifier
 * discipline, and G12 BUILD/CHAT mode + 4-5x quota warning hygiene.
 */
const fs = require('node:fs');
const path = require('node:path');

const VOLATILE_HEADING_RE = /(?:ground\s+truth|baseline|measured|dynamic|packet|unasked|current\s+task|live\s+input)/i;
const NEGATIVE_EXEMPT_RE = /\b(?:never|forbidden|ban|banned|deprecated|avoid|do\s+not|don't|counterexample|legacy|stale|prohibit(?:ed)?)\b/i;

const FRONTIER_ANTI_PATTERNS = [
  { id: 'deprecated-thinking-budget', re: /\bthinking_budget\b/i, message: 'Deprecated thinking_budget parameter unsupported on modern reasoning hosts (use thinking_level)' },
  { id: 'deprecated-minimal-effort', re: /\b(?:thinking_level|reasoning_effort)\s*[:=]\s*["']?minimal["']?/i, message: 'Deprecated "minimal" reasoning tier (use low|medium|high|xhigh)' },
  { id: 'fixed-temp-zero', re: /\btemperature\s*=\s*0(?:\.0+)?\b/i, message: 'Hardcoding temperature=0 degrades frontier adaptive reasoning loops' },
  { id: 'cot-crutch', re: /\bthink\s+step[- ]by[- ]step\b/i, message: 'Verbose "think step-by-step" CoT crutch wastes tokens on internal-reasoning models' },
];

const MODEL_DOWNGRADE_RE = /\bmodel\s*:\s*["']?(?:flash|flash_lite|haiku|sonnet|gpt-3\.5)["']?\b/i;

function splitSections(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const sections = [];
  let cur = { heading: '', level: 0, lines: [] };
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s+(.+)$/.exec(line);
    if (m) {
      sections.push({ heading: cur.heading, level: cur.level, body: cur.lines.join('\n') });
      cur = { heading: m[2].trim(), level: m[1].length, lines: [] };
    } else {
      cur.lines.push(line);
    }
  }
  sections.push({ heading: cur.heading, level: cur.level, body: cur.lines.join('\n') });
  return sections;
}

function parseTableRows(body) {
  const rows = [];
  let inTable = false;
  let sawDiv = false;
  for (const raw of String(body || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|') || !line.endsWith('|')) {
      inTable = false;
      sawDiv = false;
      continue;
    }
    const cols = line.slice(1, -1).split('|').map(c => c.trim());
    if (!inTable) { inTable = true; sawDiv = false; continue; }
    if (!sawDiv && cols.every(c => /^:?-{2,}:?$/.test(c))) { sawDiv = true; continue; }
    if (sawDiv) rows.push(cols);
  }
  return rows;
}

function extractBacktickPaths(text) {
  const stripped = String(text || '').replace(/^```[^\n]*\r?\n[\s\S]*?^```\s*$/gm, '');
  const re = /`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:cjs|mjs|js|ts|json|md|py|sh|yml|yaml))(?::\d+(?:-\d+)?)?`/g;
  const out = [];
  let m;
  while ((m = re.exec(stripped)) !== null) out.push(m[1]);
  return Array.from(new Set(out));
}

function auditFrontierPrompt(docPath, text, opts = {}) {
  const s = String(text || '');
  const root = path.resolve(opts.root || process.cwd());
  const strict = opts.strict !== false;
  const minUnasked = Number.isFinite(Number(opts.minUnasked)) ? Number(opts.minUnasked) : 5;

  if (!s.trim()) {
    return {
      ok: false,
      code: 2,
      passedGates: 0,
      totalGates: 12,
      gates: {},
      findings: ['Empty prompt document (vacuous gate check refused)'],
      cachePrefixRatio: 0,
    };
  }

  const sections = splitSections(s);
  const findings = [];
  const docDir = docPath ? path.dirname(path.resolve(docPath)) : root;

  // G1-G6 structural checks
  const secMatch = re => sections.find(sec => re.test(sec.heading));
  const g1Sec = secMatch(/ground\s*truth|baseline/i);
  const g1 = Boolean(g1Sec && /\d+\/\d+|\d+/.test(g1Sec.body));
  if (!g1) findings.push('G1 (ground_truth): missing Measured Baseline section with numeric metrics');

  const g2Sec = secMatch(/reuse\s*receipt/i);
  const g2 = Boolean(g2Sec && g2Sec.body.trim().length > 20);
  if (!g2) findings.push('G2 (reuse_receipt): missing Reuse Receipt section');

  const g3 = /\*\*Good\s*\(Invariant\):\*\*/i.test(s) && /\*\*Bad\s*\(Counterexample/i.test(s);
  if (!g3) findings.push('G3 (boundaries_and_invariants): missing paired Good (Invariant) and Bad (Counterexample)');

  const g4Sec = secMatch(/unasked/i);
  const g4Rows = g4Sec ? parseTableRows(g4Sec.body) : [];
  const g4 = g4Rows.length >= minUnasked;
  if (!g4) findings.push(`G4 (unasked_tasks): found ${g4Rows.length} rows, require >= ${minUnasked}`);

  const g5Sec = secMatch(/packet|orchestration/i);
  const g5Rows = g5Sec ? parseTableRows(g5Sec.body).filter(cols => /PKT-/i.test(cols[0] || '')) : [];
  const hasIndependent = /independent\s+review|@verifier/i.test(s);
  const hasReplan = /re-?plan\s+if:/i.test(s);
  const g5 = g5Rows.length >= 2 && hasIndependent && hasReplan;
  if (!g5) findings.push('G5 (orchestration_packets): requires >= 2 PKT-* rows, independent review/verifier, and Re-plan if');

  const g6Sec = secMatch(/acceptance|rollback|verification/i);
  const g6 = Boolean(g6Sec && /rollback/i.test(g6Sec.body) && /node\s+/i.test(g6Sec.body));
  if (!g6) findings.push('G6 (acceptance_and_rollback): missing executable verification commands or rollback contract');

  // G7: backtick path check (when verifyPaths !== false) + no unresolved TODO/TBD
  const paths = extractBacktickPaths(s);
  const deadPaths = [];
  if (opts.verifyPaths !== false) {
    for (const rel of paths) {
      const candidates = [path.resolve(root, rel), path.resolve(docDir, rel)];
      if (!candidates.some(c => fs.existsSync(c))) deadPaths.push(rel);
    }
  }
  const hasTodo = /\b(?:TODO|TBD|FIXME)\b/.test(s);
  const g7 = deadPaths.length === 0 && !hasTodo && Buffer.byteLength(s, 'utf8') <= 42000;
  if (!g7) findings.push(`G7 (density_and_links): deadPaths=${deadPaths.join(',') || 'none'}, todo=${hasTodo}`);

  // G8: policy freshness (no unannotated downgrade directives)
  const lines = s.split(/\r?\n/);
  let driftHits = 0;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence || NEGATIVE_EXEMPT_RE.test(line)) continue;
    if (MODEL_DOWNGRADE_RE.test(line)) driftHits++;
  }
  const g8 = driftHits === 0;
  if (!g8) findings.push(`G8 (policy_freshness): ${driftHits} model-floor downgrade directive(s)`);

  // G9: KV-cache static prefix before volatile suffix
  const headingMatches = [];
  const headingRe = /^(#{1,6})\s+(.+)$/gm;
  let hm;
  while ((hm = headingRe.exec(s)) !== null) {
    headingMatches.push({ title: hm[2].trim(), offset: hm.index });
  }
  const firstStatic = headingMatches.find(h => /(static\s+prefix|zone\s*0|boundar|safety|invariant)/i.test(h.title));
  const firstVolatile = headingMatches.find(h => VOLATILE_HEADING_RE.test(h.title));
  const staticBeforeVolatile = Boolean(firstStatic) && (!firstVolatile || firstStatic.offset < firstVolatile.offset);
  const volatileOffset = firstVolatile ? firstVolatile.offset : s.length;
  const rawRatio = s.length > 0 ? Number((volatileOffset / s.length).toFixed(3)) : 0;
  const g9 = staticBeforeVolatile && (firstVolatile ? rawRatio >= 0.08 : true);
  const cachePrefixRatio = g9 ? rawRatio : 0;
  if (!g9) findings.push(`G9 (cache_prefix_hygiene): Zone 0 Static Prefix must precede volatile sections (ratio=${rawRatio})`);

  // G10: Frontier model reasoning hygiene
  const antiHits = [];
  inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inFence = !inFence; continue; }
    if (inFence || NEGATIVE_EXEMPT_RE.test(lines[i])) continue;
    for (const pat of FRONTIER_ANTI_PATTERNS) {
      if (pat.re.test(lines[i])) antiHits.push(`L${i + 1}:${pat.id}`);
    }
  }
  const hasSignals = /\b(?:thinking_level|reasoning_effort)\b/i.test(s) && /\b(?:because|rationale)\b/i.test(s);
  const g10 = antiHits.length === 0 && (!strict || hasSignals);
  if (!g10) findings.push(`G10 (frontier_model_hygiene): antiHits=${antiHits.join(',') || 'none'}, positiveSignals=${hasSignals}`);

  // G11: Cross-model verifier & 2-stage swarm
  const g11 = /defaultVerdict\s*=\s*["']refuted["']/i.test(s) &&
    /maxRejectRounds\s*(?:<=|=)\s*2\b/i.test(s) &&
    /last\s+20/i.test(s) &&
    /stage[- ]?1/i.test(s);
  if (!g11) findings.push('G11 (cross_model_verifier_discipline): requires defaultVerdict="refuted", maxRejectRounds <= 2, last 20 lines, and Stage-1/Stage-2');

  // G12: BUILD/CHAT mode check + quota warning
  const g12 = /BUILD\s+MODE/i.test(s) && /CHAT\s+MODE/i.test(s) && /4[- ]?5x\s+quota/i.test(s);
  if (!g12) findings.push('G12 (mode_intake_cost_hygiene): requires BUILD/CHAT MODE check and 4-5x quota warning');

  const gates = {
    ground_truth: g1,
    reuse_receipt: g2,
    boundaries_and_invariants: g3,
    unasked_tasks: g4,
    orchestration_packets: g5,
    acceptance_and_rollback: g6,
    density_and_links: g7,
    policy_freshness: g8,
    cache_prefix_hygiene: g9,
    frontier_model_hygiene: g10,
    cross_model_verifier_discipline: g11,
    mode_intake_cost_hygiene: g12,
  };
  const passedGates = Object.values(gates).filter(Boolean).length;
  const code = findings.length === 0 ? 0 : 1;

  return {
    ok: code === 0,
    code,
    passedGates,
    totalGates: 12,
    gates,
    findings,
    cachePrefixRatio,
    pathsChecked: paths.length,
    deadPaths,
  };
}

function auditAgentsRoster(agentsDir) {
  const dir = path.resolve(agentsDir || path.join(process.cwd(), '.agents', 'agents'));
  if (!fs.existsSync(dir)) {
    return { ok: false, code: 2, agentsChecked: 0, findings: [`Missing agents directory: ${dir}`] };
  }
  const files = fs.readdirSync(dir).filter(f => /\.md$/i.test(f)).sort();
  if (files.length === 0) {
    return { ok: false, code: 2, agentsChecked: 0, findings: [`0 agent files in ${dir}`] };
  }
  const findings = [];
  const agents = [];
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const nameMatch = raw.match(/^name:\s*(.+)$/m);
    const modelMatch = raw.match(/^model:\s*(.+)$/m);
    const policyMatch = raw.match(/^commandExecutionPolicy:\s*(.+)$/m);
    const name = nameMatch ? nameMatch[1].trim() : '';
    const model = modelMatch ? modelMatch[1].trim().toLowerCase() : '';
    const policy = policyMatch ? policyMatch[1].trim().toLowerCase() : '';
    if (!name) findings.push(`${f}: missing frontmatter name`);
    if (['flash', 'flash_lite', 'haiku', 'sonnet'].includes(model)) findings.push(`${f}: model=${model} violates High/Pro floor`);
    if (!['inherit', 'pro', 'high', 'opus-5.5-max'].includes(model)) findings.push(`${f}: explicit model="${model}" should be inherit or high/pro`);
    if (policy !== 'sandbox') findings.push(`${f}: commandExecutionPolicy="${policy}" must be sandbox`);
    if (f === 'verifier.md' && /\bEdit\b|\bWrite\b/i.test((raw.match(/^tools:\s*(.+)$/m) || [])[1] || '')) {
      findings.push('verifier.md: read-only verifier must not enable Edit or Write tools');
    }
    agents.push({ file: f, name, model, policy });
  }
  return { ok: findings.length === 0, code: findings.length === 0 ? 0 : 1, agentsChecked: agents.length, agents, findings };
}

function buildValidFrontierFixture() {
  return [
    '# Portable Frontier Prompting Fixture',
    '',
    '## 1. Zone 0 Static Prefix — Safety, Boundaries & Paired Invariants',
    '',
    '- **Mode Check:** Announce `BUILD MODE` when edits and commands are allowed, otherwise `CHAT MODE`.',
    '- **Reasoning Hygiene:** Use `thinking_level` (`low`|`medium`|`high`|`xhigh`). Never send deprecated `thinking_budget`, `minimal`, or `temperature=0` because modern models internalize reasoning cleanly.',
    '- **Swarm & Quota Policy:** Stage-1 recon stays read-only before Stage-2 writers launch; warn owner before `4-5x quota` operations; keep `defaultVerdict="refuted"`, paste last 20 lines, and enforce `maxRejectRounds <= 2` via `independent review`.',
    '- **Good (Invariant):** Static Zone 0 prefix precedes dynamic inputs and every line citation resolves on disk.',
    '- **Bad (Counterexample):** Placing timestamps above Zone 0 or asserting passing tests without command receipts.',
    '',
    '## 2. Measured Ground-Truth Baseline',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    '| Checks | 12/12 PASS |',
    '',
    '## 3. Reuse Receipt',
    '',
    '- Checked workspace templates and local capability indexes prior to edits.',
    '',
    '## 4. Five Preregistered Unasked Tasks',
    '',
    '| ID | Task | Owned | Verify |',
    '| --- | --- | --- | --- |',
    '| #1 | Provenance check | `lib/claim-provenance.cjs` | `node bin/frontier-autopilot.cjs verify` |',
    '| #2 | Blast radar | `lib/blast-radar.cjs` | `node bin/frontier-autopilot.cjs verify` |',
    '| #3 | Scar ledger | `lib/scar-ledger.cjs` | `node bin/frontier-autopilot.cjs verify` |',
    '| #4 | Checkpoint guard | `lib/resume-checkpoint.cjs` | `node bin/frontier-autopilot.cjs verify` |',
    '| #5 | Redteam fuzzing | `lib/redteam-fuzzer.cjs` | `node bin/frontier-autopilot.cjs verify` |',
    '',
    '## 5. Orchestration Packets',
    '',
    '| Packet | Role | Owned | Done |',
    '| --- | --- | --- | --- |',
    '| PKT-A | Writer track | `lib/` | Tests exit 0 |',
    '| PKT-B | `independent review` `@verifier` | Read-only | Paste last 20 lines |',
    '',
    '- **Re-plan if:** Any gate fails twice or protected files drift.',
    '',
    '## 6. Acceptance Commands & Rollback',
    '',
    '- Verify: `node bin/frontier-autopilot.cjs verify`',
    '- **Rollback:** Revert only modified packet files if verification fails.',
  ].join('\n');
}

module.exports = {
  auditFrontierPrompt,
  auditAgentsRoster,
  buildValidFrontierFixture,
};
