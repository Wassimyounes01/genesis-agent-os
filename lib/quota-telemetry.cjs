'use strict';
/**
 * lib/quota-telemetry.cjs — KV-Cache Prefix Divergence & Quota Burn Telemetry
 */
const DEFAULT_MIN_CACHE_TOKENS = 4096;

function indexToLineCol(text, charIdx) {
  const lines = text.slice(0, charIdx).split('\n');
  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

function diffPromptPrefix(prevText, currText, opts = {}) {
  const prev = String(prevText || '');
  const curr = String(currText || '');
  if (!prev.length || !curr.length) {
    return { ok: false, exitCode: 2, error: 'Both prevText and currText must be non-empty' };
  }
  const minCacheTokens = Number(opts.minCacheTokens || DEFAULT_MIN_CACHE_TOKENS);
  const zone0MinLine = Number(opts.zone0MinLine || 12);
  const maxLen = Math.min(prev.length, curr.length);
  let i = 0;
  while (i < maxLen && prev.charCodeAt(i) === curr.charCodeAt(i)) i++;
  const identical = prev.length === curr.length && i === prev.length;
  const div = identical ? { line: prev.split('\n').length + 1, col: 1 } : indexToLineCol(curr, i);
  const commonPrefixTokens = Math.floor(i / 4);
  const earlyPrefixBust = !identical && div.line <= zone0MinLine;
  const cacheReady = commonPrefixTokens >= minCacheTokens && !earlyPrefixBust;

  return {
    ok: true,
    exitCode: earlyPrefixBust ? 1 : 0,
    identical,
    commonPrefixChars: i,
    commonPrefixTokens,
    cacheSavingsRatio: curr.length > 0 ? Number((i / curr.length).toFixed(4)) : 0,
    firstDivergenceLine: div.line,
    firstDivergenceCol: div.col,
    earlyPrefixBust,
    cacheReady,
    status: identical ? 'EXACT_CACHE_HIT' : earlyPrefixBust ? 'EARLY_ZONE0_CACHE_BUST' : cacheReady ? 'WARM_SUFFIX_CACHE_HIT' : 'BELOW_4096_PREFIX_THRESHOLD',
  };
}

function estimateQuotaBurn(plan = {}) {
  const effort = String(plan.reasoningEffort || 'high').toLowerCase();
  const base = { low: 1.0, medium: 1.5, high: 2.2, xhigh: 4.5 };
  if (!Object.prototype.hasOwnProperty.call(base, effort)) {
    return { ok: false, exitCode: 2, error: `Invalid reasoningEffort "${effort}"` };
  }
  const workers = Math.max(1, Number(plan.workerCount || 1));
  const rounds = Math.max(1, Number(plan.rejectRounds || 1));
  const cross = plan.crossModelVerifier === false ? 0 : 0.4;
  const mult = Number((base[effort] + (workers - 1) * 0.45 + (rounds - 1) * 0.65 + cross).toFixed(2));
  const warnRequired = mult >= 4.0 || effort === 'xhigh';
  const warned = Boolean(plan.quotaWarningIssued);
  const blockedByPolicy = warnRequired && !warned;
  return {
    ok: !blockedByPolicy,
    exitCode: blockedByPolicy ? 1 : 0,
    reasoningEffort: effort,
    quotaMultiplier: mult,
    warnRequired,
    quotaWarningIssued: warned,
    blockedByPolicy,
  };
}

module.exports = { DEFAULT_MIN_CACHE_TOKENS, diffPromptPrefix, estimateQuotaBurn };
