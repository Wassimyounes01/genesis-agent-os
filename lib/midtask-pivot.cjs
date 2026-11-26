'use strict';
/**
 * lib/midtask-pivot.cjs — Deterministic 6-Trigger Mid-Task Pivot Controller
 */
const { matchScars } = require('./scar-ledger.cjs');

const VALID_TRIGGERS = [
  'tool_failure',
  'verifier_reject',
  'context_pressure',
  'scope_expansion',
  'quota_spike',
  'dependency_discovered',
];

function decidePivot(event = {}, opts = {}) {
  const trigger = String(event.trigger || '').trim();
  if (!VALID_TRIGGERS.includes(trigger)) {
    return { ok: false, exitCode: 2, error: `Invalid trigger "${trigger}". Expected: ${VALID_TRIGGERS.join(', ')}` };
  }
  const scarHits = event.errorText ? matchScars(event.errorText, { ...opts, limit: 2 }) : [];

  if (trigger === 'verifier_reject') {
    const round = Number(event.rejectRound || 1);
    if (round >= 2) {
      return {
        ok: true,
        exitCode: 0,
        trigger,
        action: 'ESCALATE_TO_OWNER',
        reason: `Max reject round reached (${round}/2); stop retry loops and present exact unresolved diffs.`,
        steps: ['Do not spawn a 3rd retry round.', 'Attach last 20 lines of failing checks.', 'Ask owner for scope decision.'],
        scarHits,
      };
    }
    return {
      ok: true,
      exitCode: 0,
      trigger,
      action: 'TARGETED_FIX_AND_CROSS_VERIFY',
      reason: `Reject round ${round}/2; apply surgical repair and re-verify on cross-family verifier.`,
      steps: ['Fix all cited path:line findings before re-running once.', 'Submit Round 2 to independent verifier.'],
      scarHits,
    };
  }

  if (trigger === 'context_pressure') {
    const pct = Number(event.contextPct || 0);
    if (pct >= 75) {
      return {
        ok: true,
        exitCode: 0,
        trigger,
        action: 'COMPACT_FROM_CACHE_ONLY',
        reason: `Context at ${pct}% (>=75%): compact immediately from cached evidence.`,
        steps: ['Save <2KB SHA-256 checkpoint.', 'Do not block on external embeddings before compacting.'],
      };
    }
    if (pct >= 60) {
      return {
        ok: true,
        exitCode: 0,
        trigger,
        action: 'PREPARE_HANDOFF_CHECKPOINT',
        reason: `Context at ${pct}% (>=60%): save slim checkpoint while finishing current batch.`,
        steps: ['Run resume-checkpoint save with active tracked files.', 'Scope reads to targeted line ranges.'],
      };
    }
    return { ok: true, exitCode: 0, trigger, action: 'CONTINUE_NORMAL', reason: `Context ${pct}% (<60%)`, steps: ['Continue bounded progress.'] };
  }

  if (trigger === 'quota_spike') {
    const mult = Number(event.quotaMultiplier || 4);
    const warned = Boolean(event.quotaWarningIssued);
    return {
      ok: true,
      exitCode: 0,
      trigger,
      action: mult >= 4 && !warned ? 'PAUSE_AND_WARN_QUOTA' : 'PROCEED_WITH_WARNED_BUDGET',
      reason: `Estimated ${mult}x quota burn (warned=${warned}).`,
      steps: mult >= 4 && !warned ? ['Warn owner before 4-5x quota execution.'] : ['Keep Zone 0 static prefix intact for implicit cache reuse.'],
    };
  }

  if (trigger === 'tool_failure') {
    const attempt = Number(event.attempt || 1);
    return {
      ok: true,
      exitCode: 0,
      trigger,
      action: attempt >= 2 ? 'HAND_BACK_OR_ESCALATE' : 'APPLY_SCAR_GUARD_AND_RETRY_ONCE',
      reason: attempt >= 2 ? 'Second tool failure on same step; escalate cleanly.' : 'First tool failure matched against immune ledger.',
      scarHits,
      steps: scarHits.length ? [`Apply [${scarHits[0].id}]: ${scarHits[0].guard}`] : ['Inspect stderr and execute one surgical fix.'],
    };
  }

  return {
    ok: true,
    exitCode: 0,
    trigger,
    action: 'RUN_BLAST_RADAR_AND_SERIALIZE',
    reason: `${trigger}: scan static coupling and maintain disjoint Stage-2 file ownership.`,
    scarHits,
    steps: ['Run blast-radar before editing extra files.', 'Serialize dependent stages before independent verification.'],
  };
}

module.exports = { VALID_TRIGGERS, decidePivot };
