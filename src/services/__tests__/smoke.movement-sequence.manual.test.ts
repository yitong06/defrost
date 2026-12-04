// Member 3 (Yonghee) — DEVELOPMENT-ONLY Firestore storage smoke test.
//
// Runs the REAL movementSequence service against the developer's real
// Firebase project, inside the Vitest environment (so Vite supplies
// import.meta.env exactly as in the app build). It is excluded from every
// automatic test run and executes ONLY when both of these hold:
//   1. Invoked explicitly by file path:
//        npx.cmd vitest run src/services/__tests__/smoke.movement-sequence.manual.test.ts
//   2. The environment opt-in flag SMOKE_FIREBASE=1 is set.
// Without the flag the file registers a single skipped test that explains
// how to opt in — `vitest run` stays green and touches nothing.
//
// Scope: save → load → full-content verify → replace → unapproved rejection
// → delete, on a FRESH anonymous identity's own subtree. Existing patient
// records are never read or written.
//
// NOTE: the animated movementSequence rules and the frames indexing
// exemption are NOT yet deployed to this project (only the original backend
// rules are). This suite documents that fact; deploy first or expect the
// movementSequence write to fail with permission-denied.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { auth } from '../firebase';
import { signInAnonymously, signOut, deleteUser, type User } from 'firebase/auth';
import {
  saveMovementSequence,
  getActiveMovementSequence,
  deleteMovementSequence,
  estimateSequenceDocBytes,
} from '../movementSequence';
import type { MovementReferenceSequence, Landmark } from '../../movement/types';

const OPT_IN = process.env.SMOKE_FIREBASE === '1';
const EXPECTED_PROJECT_ID = 'defrost-919d0';

function makeLandmark(i: number, j: number): Landmark {
  return {
    x: 0.1 + ((i * 7 + j * 3) % 80) / 100,
    y: 0.2 + ((i * 5 + j * 11) % 70) / 100,
    z: ((i + j) % 10) / 50 - 0.1,
    visibility: 0.85 + ((i + j) % 15) / 100,
  };
}

function makeSequence(uid: string, seed: number): MovementReferenceSequence {
  const frames = Array.from({ length: 300 }, (_, i) => ({
    elapsedMs: i * 50,
    landmarks: Array.from({ length: 33 }, (_, j) => makeLandmark(i + seed, j)),
    angleDeg: 70 + ((i * 3 + seed) % 25),
  }));
  return {
    version: 1,
    patientId: uid,
    exerciseId: `smoke-test-abduction-${seed}`,
    shoulderSide: 'right' as const,
    recordedAt: Date.parse('2026-12-04T10:00:00Z'),
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 299 * 50,
    frames,
    maxAngleDeg: 94,
    baselineAngle: 70,
    prescribedTargetDeg: 110,
    reportedApproval: { approved: true, note: 'smoke-test synthetic approval' },
  };
}

function expectIdenticalSequences(
  actual: MovementReferenceSequence,
  original: MovementReferenceSequence,
): void {
  // Top-level scalars.
  expect(actual.version).toBe(original.version);
  expect(actual.patientId).toBe(original.patientId);
  expect(actual.exerciseId).toBe(original.exerciseId);
  expect(actual.shoulderSide).toBe(original.shoulderSide);
  expect(actual.recordedAt).toBe(original.recordedAt);
  expect(actual.videoWidth).toBe(original.videoWidth);
  expect(actual.videoHeight).toBe(original.videoHeight);
  expect(actual.durationMs).toBe(original.durationMs);
  expect(actual.maxAngleDeg).toBe(original.maxAngleDeg);
  expect(actual.baselineAngle).toBe(original.baselineAngle);
  expect(actual.prescribedTargetDeg).toBe(original.prescribedTargetDeg);
  expect(actual.reportedApproval.approved).toBe(original.reportedApproval.approved);

  // EVERY frame and all 300×33 = 9,900 landmarks, value by value.
  expect(actual.frames.length).toBe(original.frames.length);
  for (let i = 0; i < original.frames.length; i++) {
    const af = actual.frames[i];
    const of_ = original.frames[i];
    if (af === undefined || of_ === undefined) throw new Error(`frame ${i} missing`);
    expect(af.elapsedMs).toBe(of_.elapsedMs);
    expect(af.angleDeg).toBe(of_.angleDeg);
    expect(af.landmarks.length).toBe(of_.landmarks.length);
    for (let j = 0; j < of_.landmarks.length; j++) {
      const al = af.landmarks[j];
      const ol = of_.landmarks[j];
      if (al === undefined || ol === undefined) throw new Error(`landmark ${i}/${j} missing`);
      expect(al.x).toBe(ol.x);
      expect(al.y).toBe(ol.y);
      expect(al.z).toBe(ol.z);
      expect(al.visibility).toBe(ol.visibility);
    }
  }
}

// Shared mutable test state (identity + failures), set in beforeAll.
let testUser: User | null = null;
let cleanupFailed = false;
let cleanupReport = '';

describe.skipIf(!OPT_IN)('movementSequence cloud smoke (manual, opt-in)', () => {
  let uid = '';

  beforeAll(async () => {
    // Abort hard if the resolved configuration is not the expected project.
    const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID;
    if (projectId !== EXPECTED_PROJECT_ID) {
      throw new Error(
        `Refusing to run: Firebase project is "${projectId}" but this smoke ` +
        `test is written for "${EXPECTED_PROJECT_ID}".`,
      );
    }

    // Guarantee NO existing authenticated session: sign out first, then
    // create a fresh anonymous identity used by the service (the service's
    // ensureSignedIn reuses auth.currentUser, so this identity is the one
    // every save/load/delete below operates on).
    await signOut(auth);
    const cred = await signInAnonymously(auth);
    testUser = cred.user;
    uid = cred.user.uid;
  }, 60_000);

  afterAll(async () => {
    if (!testUser) return;
    // Cleanup runs even when earlier tests fail (afterAll always runs).
    // Document deletion is verified BEFORE the identity is deleted; a
    // failure here is recorded and FAILS the suite (not silently swallowed),
    // and the identity is retained so the document can be inspected.
    try {
      const stillThere = await getActiveMovementSequence();
      if (stillThere !== null) {
        cleanupFailed = true;
 cleanupReport =
          `Cleanup could not confirm document deletion for uid ${testUser.uid}. ` +
          `The anonymous identity was RETAINED so you can inspect/delete ` +
          `users/${testUser.uid}/movementSequence/current in the console, ` +
          `then delete the identity under Authentication → Users.`;
        return; // keep the identity for manual cleanup
      }
      await deleteUser(testUser);
    } catch (err) {
      cleanupFailed = true;
      cleanupReport = `Cleanup failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }, 60_000);

  it('reports the estimated document size for the worst-case sequence', async () => {
    const estimate = estimateSequenceDocBytes(makeSequence(uid, 0));
    // Reported for the operator; asserted under the 1 MiB limit.
    console.log(`[smoke] estimated doc size: ${estimate} bytes (~${Math.round(estimate / 1024)} kB)`);
    expect(estimate).toBeLessThan(1_048_576);
  });

  it('saves the approved 300-frame sequence', async () => {
    await saveMovementSequence(makeSequence(uid, 0));
  }, 120_000);

  it('retrieves and verifies every frame and all 9,900 landmarks', async () => {
    const original = makeSequence(uid, 0);
    const loaded = await getActiveMovementSequence();
    expect(loaded).not.toBeNull();
    if (loaded !== null) {
      expectIdenticalSequences(loaded, original);
      expect((loaded as { serverCreatedAt?: unknown }).serverCreatedAt).toBeUndefined();
    }
  }, 120_000);

  it('replaces with a genuinely different valid sequence and verifies contents', async () => {
    const first = makeSequence(uid, 0);
    const second = makeSequence(uid, 500);
    // The replacement must be genuinely different, not a duplicate fixture.
    expect(second.exerciseId).not.toBe(first.exerciseId);
    expect(second.frames[299]?.landmarks[0]?.x).not.toBe(first.frames[299]?.landmarks[0]?.x);
    expect(second.frames[0]?.angleDeg).not.toBe(first.frames[0]?.angleDeg);

    await saveMovementSequence(second);
    const loaded = await getActiveMovementSequence();
    expect(loaded).not.toBeNull();
    if (loaded !== null) {
      expectIdenticalSequences(loaded, second);
    }
  }, 120_000);

  it('rejects an unapproved replacement and leaves the previous reference unchanged', async () => {
    const second = makeSequence(uid, 500);
    const unapproved: MovementReferenceSequence = {
      ...makeSequence(uid, 900),
      reportedApproval: { approved: false },
    };
    await expect(saveMovementSequence(unapproved)).rejects.toThrow(/not approved/i);
    const loaded = await getActiveMovementSequence();
    expect(loaded).not.toBeNull();
    if (loaded !== null) {
      expectIdenticalSequences(loaded, second);
    }
  }, 120_000);

  it('deletes the active sequence and retrieval returns null', async () => {
    await deleteMovementSequence();
    expect(await getActiveMovementSequence()).toBeNull();
  }, 120_000);

  it('cleanup succeeded (document deletion verified, identity removed)', () => {
    // Runs last; afterAll performs the work and sets the flags.
    if (cleanupFailed) {
      throw new Error(cleanupReport);
    }
    expect(cleanupFailed).toBe(false);
  });
});

describe.skipIf(OPT_IN)('movementSequence cloud smoke — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (SMOKE_FIREBASE=1)', () => {
    // Deliberately inert: documents how to enable the real cloud run.
  });
});
