// Member 1 (Yi Tong) — batch-level Firestore rules regression for the atomic
// reference bundle (P0 investigation, 7 Dec 2026). The existing rules tests
// validate single documents; the production failure mode under investigation
// is the ATOMIC writeBatch: if ANY staged operation is denied, the whole
// bundle fails — including the static reference write that historically
// succeeded alone. These tests exercise the EXACT batch shapes
// saveReferenceBundle() stages (src/services/referencePersistence.ts:150-165)
// against the real rules, with payloads built through the same approval
// helpers the frontend uses (withApproval / withSequenceApproval), so a
// ruleset missing any required match block fails here deterministically.
//
// Run locally (requires the Firestore emulator):
//   npx.cmd firebase emulators:start --only firestore --project demo-defrost
//   npx.cmd vitest run src/services/__tests__/referenceBundle.rules.test.ts
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
  type RulesTestContext,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { serverTimestamp, getDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { withApproval } from '../../movement/referenceRecording';
import { withSequenceApproval } from '../../movement/movementSequenceRecorder';
import type {
  ReferencePoseRecord,
  MovementReferenceSequence,
  Landmark,
} from '../../movement/types';

// OPT-IN: rules tests need the Firestore emulator. Without RULES_EMULATOR=1
// the suite is skipped (a plain `vitest run` cannot assume the emulator is
// up — an unreachable emulator must never fail the suite, and the cleanup
// hook must not crash on an uninitialised environment).
const OPT_IN = process.env.RULES_EMULATOR === '1';
const PROJECT_ID = 'defrost-bundle-rules-test';

let testEnv: RulesTestEnvironment | undefined;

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

function landmark(i: number): Landmark {
  return { x: 0.3 + 0.001 * i, y: 0.4 + 0.001 * i, z: -0.01, visibility: 0.9 };
}

// Frontend static payload: captureReference-shaped record passed through
// withApproval exactly as ReferenceSetup.tsx handleSave does.
function frontendStatic(uid: string, seed = 0): ReferencePoseRecord {
  const unapproved: ReferencePoseRecord = {
    patientId: uid,
    shoulderSide: 'right',
    landmarks: Array.from({ length: 33 }, (_, j) => landmark(seed + j)),
    videoWidth: 640,
    videoHeight: 480,
    referenceAngleDeg: 88,
    baselineAngle: 40,
    prescribedTargetDeg: 110,
    recordedAt: Date.now(),
    reportedApproval: { approved: false },
  };
  return withApproval(unapproved, { approved: true });
}

// Frontend sequence payload: buildSequence-shaped record passed through
// withSequenceApproval exactly as ReferenceSetup.tsx handleSave does
// (deduped/respaced elapsed times, 25 frames at 10 Hz pacing).
function frontendSequence(uid: string, seed = 0): MovementReferenceSequence {
  const unapproved: MovementReferenceSequence = {
    version: 1,
    patientId: uid,
    exerciseId: 'shoulder-movement',
    shoulderSide: 'right',
    recordedAt: Date.now(),
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 2400,
    frames: Array.from({ length: 25 }, (_, i) => ({
      elapsedMs: Math.max(1, i * 100),
      landmarks: Array.from({ length: 33 }, (_, j) => landmark(seed + i * 33 + j)),
      angleDeg: 40 + ((seed + i * 2) % 49),
    })),
    maxAngleDeg: 88,
    baselineAngle: 40,
    prescribedTargetDeg: 110,
    reportedApproval: { approved: false },
  };
  return withSequenceApproval(unapproved, { approved: true });
}

const staticPath = (uid: string) => `users/${uid}/reference/current`;
const seqPath = (uid: string) => `users/${uid}/movementSequence/current`;

describe.skipIf(!OPT_IN)('reference bundle rules suite (opt-in: RULES_EMULATOR=1)', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: readFileSync('firestore.rules', 'utf8'),
        host: '127.0.0.1',
        port: 8080,
      },
    });
  }, 120_000);

  beforeEach(async () => {
    if (!testEnv) return;
    await testEnv.clearFirestore();
  });

  afterAll(async () => {
    // Guarded: beforeAll may have failed (emulator unreachable) leaving
    // testEnv uninitialised — cleanup must not crash over the original error.
    if (!testEnv) return;
    await testEnv.cleanup();
  }, 60_000);

describe('atomic reference bundle batch — rules regression', () => {
  it('full bundle batch (static set + sequence set) commits for a fresh owner', async () => {
    const db = owner('uid-fresh').firestore();
    const batch = db.batch();
    batch.set(db.doc(staticPath('uid-fresh')), {
      ...frontendStatic('uid-fresh'),
      serverCreatedAt: serverTimestamp(),
    });
    batch.set(db.doc(seqPath('uid-fresh')), {
      ...frontendSequence('uid-fresh'),
      serverCreatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
  });

  it('static-only bundle batch (static set + sequence DELETE) commits for a fresh owner', async () => {
    // First-time static-only save: the delete stages on a nonexistent
    // sequence document. The batch must still be authorised — a delete of
    // a missing doc evaluates against the same movementSequence rule.
    const db = owner('uid-static-only').firestore();
    const batch = db.batch();
    batch.set(db.doc(staticPath('uid-static-only')), {
      ...frontendStatic('uid-static-only'),
      serverCreatedAt: serverTimestamp(),
    });
    batch.delete(db.doc(seqPath('uid-static-only')));
    await assertSucceeds(batch.commit());
  });

  it('full bundle REPLACEMENT batch (both sets on existing docs) commits', async () => {
    const setup = owner('uid-replace').firestore();
    await setup.doc(staticPath('uid-replace')).set({
      ...frontendStatic('uid-replace'),
      serverCreatedAt: serverTimestamp(),
    });
    await setup.doc(seqPath('uid-replace')).set({
      ...frontendSequence('uid-replace'),
      serverCreatedAt: serverTimestamp(),
    });
    const db = owner('uid-replace').firestore();
    const batch = db.batch();
    batch.set(db.doc(staticPath('uid-replace')), {
      ...frontendStatic('uid-replace', 1),
      serverCreatedAt: serverTimestamp(),
    });
    batch.set(db.doc(seqPath('uid-replace')), {
      ...frontendSequence('uid-replace', 1),
      serverCreatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
  });

  it('static-only REPLACEMENT batch deletes the obsolete sequence in the same commit', async () => {
    const setup = owner('uid-downgrade').firestore();
    await setup.doc(staticPath('uid-downgrade')).set({
      ...frontendStatic('uid-downgrade'),
      serverCreatedAt: serverTimestamp(),
    });
    await setup.doc(seqPath('uid-downgrade')).set({
      ...frontendSequence('uid-downgrade'),
      serverCreatedAt: serverTimestamp(),
    });
    const db = owner('uid-downgrade').firestore();
    const batch = db.batch();
    batch.set(db.doc(staticPath('uid-downgrade')), {
      ...frontendStatic('uid-downgrade', 2),
      serverCreatedAt: serverTimestamp(),
    });
    batch.delete(db.doc(seqPath('uid-downgrade')));
    await assertSucceeds(batch.commit());
    const seqSnap = await getDoc(db.doc(seqPath('uid-downgrade')));
    if (seqSnap.exists()) {
      throw new Error('obsolete sequence survived a static-only replacement');
    }
  });

  it('deleteReferenceBundle batch (two deletes on existing docs) commits', async () => {
    const setup = owner('uid-del').firestore();
    await setup.doc(staticPath('uid-del')).set({
      ...frontendStatic('uid-del'),
      serverCreatedAt: serverTimestamp(),
    });
    await setup.doc(seqPath('uid-del')).set({
      ...frontendSequence('uid-del'),
      serverCreatedAt: serverTimestamp(),
    });
    const db = owner('uid-del').firestore();
    const batch = db.batch();
    batch.delete(db.doc(staticPath('uid-del')));
    batch.delete(db.doc(seqPath('uid-del')));
    await assertSucceeds(batch.commit());
  });

  it('batch atomicity: one denied operation rejects the WHOLE bundle (both docs preserved)', async () => {
    // Stage one unauthorised operation (an unapproved sequence is denied
    // by the movementSequence rules) alongside a valid static write. The
    // commit must fail AND the static document must NOT land — the batch
    // is genuinely all-or-nothing under the real rules, so a denied
    // sequence can never leave a half-saved reference pair.
    const db = owner('uid-atomic').firestore();
    const batch = db.batch();
    batch.set(db.doc(staticPath('uid-atomic')), {
      ...frontendStatic('uid-atomic'),
      serverCreatedAt: serverTimestamp(),
    });
    batch.set(db.doc(seqPath('uid-atomic')), {
      // Deliberately NOT routed through withSequenceApproval: the
      // unapproved shape is the denied operation.
      ...frontendSequence('uid-atomic'),
      reportedApproval: { approved: false },
      serverCreatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
    const staticSnap = await getDoc(db.doc(staticPath('uid-atomic')));
    if (staticSnap.exists()) {
      throw new Error('static document landed despite a denied batch — atomicity broken');
    }
  });

  it('cross-account bundle writes are denied (ownership preserved at batch level)', async () => {
    const attacker = owner('uid-attacker').firestore();
    const batch = attacker.batch();
    batch.set(attacker.doc(staticPath('uid-victim')), {
      ...frontendStatic('uid-victim'),
      serverCreatedAt: serverTimestamp(),
    });
    batch.set(attacker.doc(seqPath('uid-victim')), {
      ...frontendSequence('uid-victim'),
      serverCreatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  });
});
});

describe.skipIf(OPT_IN)('reference bundle rules suite — NOT ENABLED', () => {
  it('is skipped: opt-in required (RULES_EMULATOR=1 + Firestore emulator running)', () => {
    // Deliberately inert.
  });
});
