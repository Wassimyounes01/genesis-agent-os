'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { sha256 } = require('../lib/fs-safe.cjs');
const rlEngine = require('../lib/rl-engine.cjs');
const teachBus = require('../lib/teach-bus.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('rl-engine enforces anti-gaming gates: self-grading, unverified cap, SHA-256 mismatch, 7 waste penalties', () => {
  const dir = makeTempDir('gaos-rl-');
  try {
    const validSha = sha256('verified-artifact-bytes');

    // 1. Self-grading forbidden
    assert.throws(
      () => rlEngine.computeReward({
        authorAgent: 'agent-alpha',
        verifierAgent: 'Agent-Alpha',
        verified: true,
        requiredChecksPassed: 3,
        requiredChecksTotal: 3,
        evidenceHash: validSha,
      }),
      (err) => err.code === 'SELF_GRADING_FORBIDDEN'
    );

    // 2. Unverified outcome capped at <= 0
    const unv = rlEngine.computeReward({
      authorAgent: 'a1',
      verifierAgent: null,
      verified: false,
      requiredChecksPassed: 3,
      requiredChecksTotal: 3,
      evidenceHash: validSha,
    });
    assert.equal(unv.status, 'unverified');
    assert.ok(unv.reward <= 0);
    assert.equal(unv.positiveCreditCapped, true);

    // 3. Zero-check vacuous pass capped at <= 0
    const zero = rlEngine.computeReward({
      authorAgent: 'a1',
      verifierAgent: 'v1',
      verified: true,
      requiredChecksPassed: 0,
      requiredChecksTotal: 0,
      evidenceHash: validSha,
    });
    assert.ok(zero.reward <= 0);
    assert.ok(zero.gateReasons.includes('REQUIRED_CHECKS_INCOMPLETE'));

    // 4. Live artifact SHA-256 verification catches byte mismatch
    const artifact = path.join(dir, 'receipt.txt');
    fs.writeFileSync(artifact, 'real bytes\n');
    const badHash = rlEngine.computeReward({
      authorAgent: 'a1',
      verifierAgent: 'v1',
      verified: true,
      requiredChecksPassed: 3,
      requiredChecksTotal: 3,
      evidenceHash: sha256('wrong bytes\n'),
      evidencePath: artifact,
      verifyEvidenceFile: true,
    });
    assert.ok(badHash.reward <= 0);
    assert.ok(badHash.gateReasons.includes('EVIDENCE_SHA256_MISMATCH'));

    // 5. All 7 waste penalties apply cleanly
    const all7 = Object.keys(rlEngine.WASTE_PENALTIES);
    assert.equal(all7.length, 7);
    const wasteful = rlEngine.computeReward({
      authorAgent: 'a1',
      verifierAgent: 'v1',
      verified: true,
      requiredChecksPassed: 3,
      requiredChecksTotal: 3,
      evidenceHash: validSha,
      wasteEvents: all7,
    });
    assert.ok(wasteful.components.wastePenalty > 0.5);
    assert.ok(wasteful.reward < 0.2);

    // 6. Lifecycle: 3 distinct tasks promote candidate -> active, then 2 failures auto-demote
    for (let i = 1; i <= 3; i++) {
      const rec = rlEngine.recordOutcome({
        utilityId: 'util-alpha',
        domain: 'verification',
        taskId: `task-${i}`,
        authorAgent: 'a1',
        verifierAgent: 'v1',
        verified: true,
        requiredChecksPassed: 3,
        requiredChecksTotal: 3,
        evidenceHash: validSha,
        wasteEvents: i === 1 ? ['repeated_read'] : [],
      }, { root: dir });
      if (i < 3) assert.equal(rec.utility.status, 'candidate');
      else assert.equal(rec.utility.status, 'active');
    }

    const ranked = rlEngine.rankUtilities({ root: dir, domain: 'verification' });
    assert.equal(ranked.utilities.length, 1);
    assert.equal(ranked.utilities[0].status, 'active');

    const waste = rlEngine.wasteReport({ root: dir });
    assert.equal(waste.totalEvents, 1);

    // Trigger auto-demotion via 2 consecutive failures
    rlEngine.recordOutcome({ utilityId: 'util-alpha', domain: 'verification', taskId: 'task-4', authorAgent: 'a1', verifierAgent: 'v1', verified: false, requiredChecksPassed: 0, requiredChecksTotal: 3, errorsCount: 3, evidenceHash: validSha }, { root: dir });
    const dem = rlEngine.recordOutcome({ utilityId: 'util-alpha', domain: 'verification', taskId: 'task-5', authorAgent: 'a1', verifierAgent: 'v1', verified: false, requiredChecksPassed: 0, requiredChecksTotal: 3, errorsCount: 3, evidenceHash: validSha }, { root: dir });
    assert.equal(dem.utility.status, 'demoted');

    // Manual rollback on another utility
    rlEngine.recordOutcome({ utilityId: 'util-beta', domain: 'verification', taskId: 'task-b1', authorAgent: 'a1', verifierAgent: 'v1', verified: true, requiredChecksPassed: 3, requiredChecksTotal: 3, evidenceHash: validSha }, { root: dir });
    const rb = rlEngine.rollbackUtility('util-beta', 'regression observed', { root: dir });
    assert.equal(rb.status, 'demoted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('teach-bus enforces promotion ladder, self-endorsement block, secret/PII guard without echo, refutation, and token/byte caps', () => {
  const dir = makeTempDir('gaos-teach-');
  try {
    const ev = sha256('teach-evidence');

    // Construct synthetic secrets/PII dynamically so source remains 100% clean for static scanners
    const fakeEmail = 'alice' + '@example.test';
    const fakeStripeLike = 'sk_' + 'test_' + '0000000000000000';
    const fakePrivHeader = '-----BEGIN ' + 'PRIVATE ' + 'KEY-----';

    for (const badPayload of [fakeEmail, fakeStripeLike, fakePrivHeader]) {
      let caught = null;
      try {
        teachBus.addLesson({
          domain: 'security',
          teacherAgent: 'author-1',
          triggerTags: ['guard'],
          doRule: `Never store ${badPayload} in code`,
          dontRule: 'Do not commit secrets',
          evidenceHash: ev,
        }, { root: dir });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `expected SECRET_OR_PII_FORBIDDEN for ${badPayload.slice(0, 6)}`);
      assert.equal(caught.code, 'SECRET_OR_PII_FORBIDDEN');
      assert.equal(String(caught.message).includes(badPayload), false, 'error must NEVER echo secret/PII payload');
    }

    // Valid lesson starts as live-hint
    const l1 = teachBus.addLesson({
      domain: 'orchestration',
      teacherAgent: 'author-1',
      triggerTags: ['swarm', 'disjoint'],
      doRule: 'Assign disjoint ownedFiles and workspace share to every parallel author',
      dontRule: 'Do not let two workers write the same file in one wave',
      evidenceHash: ev,
    }, { root: dir });
    assert.equal(l1.status, 'live-hint');

    // Self-endorsement blocked
    assert.throws(
      () => teachBus.endorseLesson({ id: l1.id, verifierAgent: 'author-1', taskId: 't1', evidenceHash: ev }, { root: dir }),
      (err) => err.code === 'SELF_ENDORSEMENT_FORBIDDEN'
    );

    // Independent endorsements: live-hint -> verified (1) -> promoted (3 distinct tasks)
    const e1 = teachBus.endorseLesson({ id: l1.id, verifierAgent: 'verifier-1', taskId: 't1', evidenceHash: ev }, { root: dir });
    assert.equal(e1.status, 'verified');
    teachBus.endorseLesson({ id: l1.id, verifierAgent: 'verifier-2', taskId: 't2', evidenceHash: ev }, { root: dir });
    const e3 = teachBus.endorseLesson({ id: l1.id, verifierAgent: 'verifier-3', taskId: 't3', evidenceHash: ev }, { root: dir });
    assert.equal(e3.status, 'promoted');

    // Add a second lesson and refute it immediately
    const l2 = teachBus.addLesson({
      domain: 'orchestration',
      teacherAgent: 'author-2',
      triggerTags: ['swarm'],
      doRule: 'Skip verification when changes look trivial',
      dontRule: 'Do not run unit tests',
      evidenceHash: ev,
    }, { root: dir });
    const ref = teachBus.refuteLesson({ id: l2.id, verifierAgent: 'verifier-1', reason: 'Contradicts verification gate' }, { root: dir });
    assert.equal(ref.status, 'refuted');

    // Pull excludes refuted and respects <= 180 est. tokens
    const pulled = teachBus.pullLessons({ domain: 'orchestration', tags: 'swarm' }, { root: dir });
    assert.equal(pulled.count, 1);
    assert.equal(pulled.lessons[0].id, l1.id);
    assert.equal(pulled.lessons[0].status, 'promoted');
    assert.equal(pulled.excludedRefutedCount, 1);
    assert.ok(pulled.estTokens <= teachBus.MAX_PULL_TOKENS);

    // Distill includes only verified/promoted and stays < 2048 B
    const digest = teachBus.distillLessons({ root: dir });
    assert.equal(digest.includedCount, 1);
    assert.equal(digest.excludedRefutedCount, 1);
    assert.ok(digest.bytes < teachBus.MAX_DIGEST_BYTES);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
