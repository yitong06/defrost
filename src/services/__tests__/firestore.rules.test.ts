// Member 3 (Yonghee) — Firestore emulator rules tests for the animated
// movement reference (Follow Yourself 2.0) plus regression of the existing
// reference/session/diary rules. Synthetic data only.
//
// Run locally (requires the Firestore emulator):
//   npx.cmd firebase emulators:start --only firestore
//   npx.cmd vitest run src/services/__tests__/firestore.rules.test.ts
//
// Uses @firebase/rules-unit-testing v3 (dev dependency — add with:
//   npm.cmd install -D @firebase/rules-unit-testing@^3
// ).
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
  type RulesTestContext,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

// OPT-IN: rules tests need the Firestore emulator. Without RULES_EMULATOR=1
// the suite is skipped (a plain `vitest run` cannot assume the emulator is
// up — an unreachable emulator must never fail the suite, and the cleanup
// hook must not crash on an uninitialised environment).
const OPT_IN = process.env.RULES_EMULATOR === '1';
const PROJECT_ID = 'defrost-rules-test';

let testEnv: RulesTestEnvironment | undefined;

function landmark() {
  return { x: 0.5, y: 0.4, z: 0, visibility: 0.95 };
}

function frame(elapsedMs: number, angleDeg = 80) {
  return {
    elapsedMs,
    landmarks: Array.from({ length: 33 }, () => landmark()),
    angleDeg,
  };
}

function validSequenceDoc(uid: string) {
  return {
    version: 1,
    patientId: uid,
    exerciseId: 'abduction-v1',
    shoulderSide: 'right',
    recordedAt: 1_000,
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 24 * 50,
    frames: Array.from({ length: 25 }, (_, i) => frame(i * 50, 70 + i)),
    maxAngleDeg: 94,
    baselineAngle: 70,
    prescribedTargetDeg: 110,
    reportedApproval: { approved: true, note: 'ok' },
    serverCreatedAt: 'SERVER_TIMESTAMP', // replaced below with the sentinel
  };
}

// serverTimestamp() sentinel is expressed in rules as request.time; the test
// SDK writes it via FieldValue.serverTimestamp().
import { serverTimestamp } from 'firebase/firestore';

function withSentinel(doc: Record<string, unknown>): Record<string, unknown> {
  return { ...doc, serverCreatedAt: serverTimestamp() };
}

function sequencePath(uid: string) {
  return `users/${uid}/movementSequence/current`;
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

describe.skipIf(!OPT_IN)('firestore rules suite (opt-in: RULES_EMULATOR=1)', () => {
beforeEach(async () => {
  if (!testEnv) return;
  await testEnv.clearFirestore();
});

afterAll(async () => {
  // Guarded: beforeAll may have failed (emulator unreachable) leaving
  // testEnv uninitialised — cleanup must not crash over the original error.
  if (!testEnv) return;
  await testEnv.cleanup();
});

/** The initialised rules test environment, or a clear failure. Used by the
 * context helpers so TypeScript sees a non-optional value; if beforeAll
 * failed (emulator unreachable) the error names the cause directly. */
function env(): RulesTestEnvironment {
  if (!testEnv) {
    throw new Error(
      'Rules test environment not initialised — did beforeAll fail ' +
        '(Firestore emulator unreachable on 127.0.0.1:8080)?',
    );
  }
  return testEnv;
}

function owner(uid: string): RulesTestContext {
  return env().authenticatedContext(uid);
}

describe('movementSequence rules — owner access', () => {
  it('owner can create a valid approved sequence', async () => {
    const db = owner('uid-a').firestore();
    await assertSucceeds(
      db.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-a'))),
    );
  });

  it('owner can read and delete their sequence', async () => {
    const setup = owner('uid-a').firestore();
    await setup.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-a')));
    const db = owner('uid-a').firestore();
    await assertSucceeds(db.doc(sequencePath('uid-a')).get());
    await assertSucceeds(db.doc(sequencePath('uid-a')).delete());
  });
});

describe('movementSequence rules — denial', () => {
  it('unauthenticated users cannot read, write or delete', async () => {
    const db = env().unauthenticatedContext().firestore();
    await assertFails(db.doc(sequencePath('uid-a')).get());
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-a'))));
    await assertFails(db.doc(sequencePath('uid-a')).delete());
  });

  it('another authenticated UID cannot read, write or delete someone else\u2019s sequence', async () => {
    const attacker = owner('uid-b').firestore();
    await assertFails(attacker.doc(sequencePath('uid-a')).get());
    await assertFails(
      attacker.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-a'))),
    );
    // Writing their OWN patientId into someone else's subtree is also denied.
    await assertFails(
      attacker.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-b'))),
    );
    await assertFails(attacker.doc(sequencePath('uid-a')).delete());
  });

  it('rejects a document ID other than current', async () => {
    const db = owner('uid-a').firestore();
    await assertFails(
      db.doc('users/uid-a/movementSequence/other').set(withSentinel(validSequenceDoc('uid-a'))),
    );
  });

  it('rejects an UNapproved sequence (approval gate)', async () => {
    const db = owner('uid-a').firestore();
    const unapproved = { ...validSequenceDoc('uid-a'), reportedApproval: { approved: false } };
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(unapproved)));
  });

  it('rejects an unsupported version', async () => {
    const db = owner('uid-a').firestore();
    const v2 = { ...validSequenceDoc('uid-a'), version: 2 };
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(v2)));
  });

  it('rejects a patientId that does not match the owner', async () => {
    const db = owner('uid-a').firestore();
    await assertFails(
      db.doc(sequencePath('uid-a')).set(withSentinel(validSequenceDoc('uid-b'))),
    );
  });

  it('rejects frame counts outside 20–300', async () => {
    const db = owner('uid-a').firestore();
    const tooFew = {
      ...validSequenceDoc('uid-a'),
      frames: validSequenceDoc('uid-a').frames.slice(0, 19),
    };
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(tooFew)));
  });

  it('rejects unknown extra fields', async () => {
    const db = owner('uid-a').firestore();
    const extra = { ...validSequenceDoc('uid-a'), injected: true };
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(extra)));
  });

  it('rejects a forged server timestamp', async () => {
    const db = owner('uid-a').firestore();
    const forged = { ...validSequenceDoc('uid-a'), serverCreatedAt: 12345 };
    await assertFails(db.doc(sequencePath('uid-a')).set(forged));
  });

  it('rejects out-of-range angles', async () => {
    const db = owner('uid-a').firestore();
    const bad = { ...validSequenceDoc('uid-a'), maxAngleDeg: 400 };
    await assertFails(db.doc(sequencePath('uid-a')).set(withSentinel(bad)));
  });
});

describe('existing rules regression (static reference, sessions, diary)', () => {
  it('owner can still write a static reference (regression)', async () => {
    const db = owner('uid-a').firestore();
    const reference = {
      patientId: 'uid-a',
      shoulderSide: 'right',
      landmarks: [landmark()],
      videoWidth: 640,
      videoHeight: 480,
      referenceAngleDeg: 90,
      baselineAngle: 70,
      prescribedTargetDeg: 110,
      reportedApproval: { approved: true },
      recordedAt: 1_000,
      serverCreatedAt: serverTimestamp(),
    };
    await assertSucceeds(db.doc('users/uid-a/reference/current').set(reference));
  });

  it('owner can still write a session summary (regression)', async () => {
    const db = owner('uid-a').firestore();
    const summary = {
      sessionId: 's1',
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 88,
      baselineAngle: 70,
      prescribedTargetDeg: 110,
      pauseCount: 0,
      wasStoppedEarly: false,
      startedAt: 1_000,
      endedAt: 61_000,
      durationSec: 60,
      validFrameRatio: 0.9,
      serverTimestamp: serverTimestamp(),
    };
    await assertSucceeds(db.doc('users/uid-a/sessions/first').set(summary));
  });

  it('owner can still write a pain diary entry (regression)', async () => {
    const db = owner('uid-a').firestore();
    const entry = {
      painBefore: 4,
      painAfter: null,
      activities: { combingHair: true },
      stopConditionReported: false,
      serverTimestamp: serverTimestamp(),
    };
    await assertSucceeds(db.doc('users/uid-a/painDiary/first').set(entry));
  });

  it('NEW diary entries with clientTimestamp validate; legacy ones still do', async () => {
    const db = owner('uid-a').firestore();
    // New-style entry carrying the event time captured at check-in.
    await assertSucceeds(
      db.doc('users/uid-a/painDiary/with-client-ts').set({
        painBefore: 4,
        painAfter: null,
        activities: {},
        stopConditionReported: false,
        clientTimestamp: Date.now(),
        serverTimestamp: serverTimestamp(),
      }),
    );
    // Legacy entry WITHOUT clientTimestamp still validates (backward compat).
    await assertSucceeds(
      db.doc('users/uid-a/painDiary/legacy-no-ts').set({
        painBefore: 3,
        painAfter: null,
        activities: {},
        stopConditionReported: false,
        serverTimestamp: serverTimestamp(),
      }),
    );
    // An INVALID clientTimestamp (non-positive) is rejected.
    await assertFails(
      db.doc('users/uid-a/painDiary/bad-ts').set({
        painBefore: 3,
        painAfter: null,
        activities: {},
        stopConditionReported: false,
        clientTimestamp: 0,
        serverTimestamp: serverTimestamp(),
      }),
    );
    // Cleanup.
    await db.doc('users/uid-a/painDiary/with-client-ts').delete();
    await db.doc('users/uid-a/painDiary/legacy-no-ts').delete();
  });

  it('diary entries remain immutable: updates are denied even with clientTimestamp', async () => {
    const db = owner('uid-a').firestore();
    await db.doc('users/uid-a/painDiary/immutable').set({
      painBefore: 3,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      clientTimestamp: Date.now(),
      serverTimestamp: serverTimestamp(),
    });
    await assertFails(
      db.doc('users/uid-a/painDiary/immutable').update({ painBefore: 5 }),
    );
    await db.doc('users/uid-a/painDiary/immutable').delete();
  });

  it('session updates remain prohibited (regression)', async () => {
    const setup = owner('uid-a').firestore();
    const summary = {
      sessionId: 's1',
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 88,
      baselineAngle: 70,
      prescribedTargetDeg: 110,
      pauseCount: 0,
      wasStoppedEarly: false,
      startedAt: 1_000,
      endedAt: 61_000,
      durationSec: 60,
      validFrameRatio: 0.9,
      serverTimestamp: serverTimestamp(),
    };
    await setup.doc('users/uid-a/sessions/first').set(summary);
    const db = owner('uid-a').firestore();
    await assertFails(db.doc('users/uid-a/sessions/first').update({ pauseCount: 5 }));
  });
});
});

describe.skipIf(OPT_IN)('firestore rules suite — NOT ENABLED', () => {
  it('is skipped: opt-in required (RULES_EMULATOR=1 + Firestore emulator running)', () => {
    // Deliberately inert.
  });
});
