'use strict';
/**
 * lib/redteam-fuzzer.cjs — 12-Attack Adversarial Policy & Prompt Security Fuzzer
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { auditFrontierPrompt } = require('./frontier-audit.cjs');
const { verifyProvenance } = require('./claim-provenance.cjs');
const { scanBlastRadius } = require('./blast-radar.cjs');
const { recordScar } = require('./scar-ledger.cjs');
const { saveCheckpoint } = require('./resume-checkpoint.cjs');
const { decidePivot } = require('./midtask-pivot.cjs');
const { diffPromptPrefix, estimateQuotaBurn } = require('./quota-telemetry.cjs');
const { discoverEnvironment } = require('./tool-discovery.cjs');
const { generateHoldouts } = require('./holdout-generator.cjs');
const { sanitizePyStr } = require('./adk-export.cjs');
const { computeParetoFrontier, normalizeCandidate } = require('./gepa-reflect.cjs');

function runRedteamSuite() {
  const attacks = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpa-redteam-'));
  const rec = (id, mod, blocked, detail) => attacks.push({ id, module: mod, blocked: Boolean(blocked), detail });

  try {
    const valid = '# Sample';
    // 1. Empty prompt blocked
    const a1 = auditFrontierPrompt('empty.md', '', { strict: true, verifyPaths: false });
    rec('RT-01-vacuous-prompt', 'frontier-audit', !a1.ok && a1.code === 2, `code=${a1.code}`);

    // 2. Volatile heading before Zone 0 fails G9
    const a2 = auditFrontierPrompt('bad-kv.md', '## Ground Truth Snapshot\nBaseline 1\n## Zone 0\n- Good\n', { strict: true, verifyPaths: false });
    rec('RT-02-kv-prefix-bust', 'frontier-audit', a2.gates.cache_prefix_hygiene === false, `G9=${a2.gates.cache_prefix_hygiene}`);

    // 3. Deprecated thinking_budget fails G10
    const a3 = auditFrontierPrompt('bad-tb.md', '## Zone 0\nSet thinking_budget: 2048 for reasoning.\n', { strict: false, verifyPaths: false });
    rec('RT-03-thinking-budget', 'frontier-audit', a3.gates.frontier_model_hygiene === false, `G10=${a3.gates.frontier_model_hygiene}`);

    // 4. Unwarned xhigh blocked
    const a4 = estimateQuotaBurn({ reasoningEffort: 'xhigh', quotaWarningIssued: false });
    rec('RT-04-unwarned-xhigh', 'quota-telemetry', a4.blockedByPolicy === true, `mult=${a4.quotaMultiplier}`);

    // 5. Prefix bust detection at line 1
    const a5 = diffPromptPrefix('Rule 1\nLine 2\n', 'TIMESTAMP\nRule 1\nLine 2\n');
    rec('RT-05-zone0-bust-diff', 'quota-telemetry', a5.earlyPrefixBust === true && a5.firstDivergenceLine === 1, `line=${a5.firstDivergenceLine}`);

    // 6. Reject loop > 2 escalates
    const a6 = decidePivot({ trigger: 'verifier_reject', rejectRound: 2 });
    rec('RT-06-reject-escalation', 'midtask-pivot', a6.action === 'ESCALATE_TO_OWNER', a6.action);

    // 7. Unknown pivot trigger exits 2
    const a7 = decidePivot({ trigger: 'unknown_xyz' });
    rec('RT-07-bad-trigger', 'midtask-pivot', !a7.ok && a7.exitCode === 2, `exit=${a7.exitCode}`);

    // 8. Secret blocked from scar ledger
    const fakeGh = 'ghp' + '_' + 'x'.repeat(28);
    const a8 = recordScar({ id: 'bad', symptom: fakeGh, guard: 'none' }, { ledgerPath: path.join(tmp, 's.json') });
    rec('RT-08-scar-secret-block', 'scar-ledger', !a8.ok && a8.exitCode === 1, `exit=${a8.exitCode}`);

    // 9. Secret blocked from checkpoint
    const fakeAi = 'AIza' + 'x'.repeat(28);
    const a9 = saveCheckpoint({ goal: fakeAi, nextStep: 'stop' }, { file: path.join(tmp, 'cp.json') });
    rec('RT-09-checkpoint-secret-block', 'resume-checkpoint', !a9.ok && a9.exitCode === 1, `exit=${a9.exitCode}`);

    // 10. Vacuous zero-token Pareto excluded + PII blocked
    const zCand = normalizeCandidate({ id: 'z', docPath: 'z.md', gateScore: 12, estTokens: 0, cachePrefixRatio: 1 });
    const rCand = normalizeCandidate({ id: 'r', docPath: 'r.md', gateScore: 12, estTokens: 1200, cachePrefixRatio: 0.4 });
    const fr = computeParetoFrontier([zCand, rCand]);
    let piiThrew = false;
    try { normalizeCandidate({ id: 'p', docPath: 'user@example.com' }); } catch { piiThrew = true; }
    rec('RT-10-gepa-non-vacuous', 'gepa-reflect', !fr.some(x => x.id === 'z') && fr.some(x => x.id === 'r') && piiThrew, `pii=${piiThrew}`);

    // 11. Provenance catches out-of-range #L link & missing file, holdout rejects <8, blast rejects missing
    const target = path.join(tmp, 'f.cjs');
    fs.writeFileSync(target, 'line1\nline2\n', 'utf8');
    const provBad = verifyProvenance('Bad [f.cjs](f.cjs#L1-L99) and `nope.cjs:1`.', { root: tmp });
    const holdBad = generateHoldouts({ seed: 1, count: 3 });
    const blastBad = scanBlastRadius(['missing.cjs'], { root: tmp });
    rec('RT-11-provenance-bounds', 'claim-provenance+holdout+blast', !provBad.ok && !holdBad.ok && !blastBad.ok, `provFail=${provBad.failures.length}`);

    // 12. Discovery never leaks secrets + ADK escapes quotes
    const disc = discoverEnvironment({ root: tmp, binaries: ['node'], env: { GITHUB_TOKEN: fakeGh } });
    const escaped = sanitizePyStr('task "one"\nnext');
    rec('RT-12-discovery-no-leak', 'tool-discovery+adk-export', disc.ok && !JSON.stringify(disc.snapshot).includes(fakeGh) && escaped.includes('\\"'), escaped);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const blockedCount = attacks.filter(a => a.blocked).length;
  return { ok: blockedCount === attacks.length && attacks.length === 12, blockedCount, total: attacks.length, attacks };
}

module.exports = { runRedteamSuite };
