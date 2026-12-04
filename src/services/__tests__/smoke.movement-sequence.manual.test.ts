// Member 3 (Yonghee) — DEVELOPMENT-ONLY Firestore storage smoke test.
//
// Runs the REAL movementSequence service against the developer's real
// Firebase project, inside the Vitest environment (so Vite supplies
// import.meta.env exactly as in the app build).
//
// Opt-in behaviour (ACCURATE): the ONLY gate is the environment flag
// SMOKE_FIREBASE=1. When it is unset, `vitest run` (any invocation) skips
// this suite via describe.skipIf and touches nothing. When it IS set, ANY
// vitest invocation that includes this file (full runs included) will
// execute it — so set the flag only for a deliberate manual run and clear
// it afterwards. File-path invocation alone does NOT gate anything.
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
import { doc, getDocFromServer } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { signInAnonymously, signOut, deleteUser } from 'firebase/auth';
import type { User } from 'firebase/auth';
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
  expect(actual.reportedApproval.note).toBe(original.reportedApproval.note);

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

// Shared test state, set in beforeAll.
let testUser: User | null = null;
let uid = '';

/** Server-confirmed document existence on the EXACT test UID's path —
 * unlike getActiveMovementSequence(), this distinguishes a deleted document
 * from an invalid/corrupt stored one (both load as null). */
async function docExistsOnServer(): Promise<boolean> {
  const snapshot = await getDocFromServer(
    doc(db, 'users', uid, 'movementSequence', 'current'),
  );
  return snapshot.exists();
}

describe.skipIf(!OPT_IN)('movementSequence cloud smoke (manual, opt-in)', () => {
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
    // create a fresh anonymous identity.
    await signOut(auth);
    const cred = await signInAnonymously(auth);
    testUser = cred.user;
    uid = cred.user.uid;
  }, 60_000);

  afterAll(async () => {
    if (!testUser || uid === '') return;
    // Cleanup ALWAYS attempts document deletion, even if tests above failed.
    const user = testUser;
    const docPath = `users/${uid}/movementSequence/current`;
    const manualInstructions =
      `Delete the document at ${docPath} in the Firebase console ` +
      `(Firestore), then delete the anonymous identity under ` +
      `Authentication → Users.`;
    try {
      await deleteMovementSequence();
      // Server-confirmed absence (NOT the service's null return, which also
      // covers corrupt documents).
      if (await docExistsOnServer()) {
        throw new Error(
          `Cleanup FAILED: document still exists on the server at ` +
          `${docPath}. Test UID: ${uid}. Manual cleanup: ${manualInstructions}`,
        );
      }
      // Identity deletion only after server-confirmed document absence.
      await deleteUser(user);
    } catch (err) {
      // Re-throw as an afterAll failure (Vitest reports it and fails the
      // suite) with the UID, path and manual instructions embedded.
      throw new Error(
        `Cleanup FAILED for test UID ${uid}: ` +
        `${err instanceof Error ? err.message : String(err)}. ` +
        `Manual cleanup: ${manualInstructions}`,
      );
    }
  }, 120_000);

  it('has the fresh anonymous identity active for every storage operation', () => {
    // The service's ensureSignedIn reuses auth.currentUser — assert the
    // session identity IS the fresh test identity before anything persists.
    expect(auth.currentUser?.uid).toBe(uid);
    expect(uid).not.toBe('');
  });

  it('reports the estimated document size for the worst-case sequence', () => {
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
    const second = makeSequence(uid, 501);
    // The replacement must be genuinely different, not a duplicate fixture.
    // Verified math: exerciseId differs ('-0' vs '-501'); angleDeg shifts by
    // 501 % 25 = 1 at every frame; frame-299 landmark x differs
    // ((299*7)%80 = 13 vs (800*7)%80 = 0).
    expect(second.exerciseId).not.toBe(first.exerciseId);
    expect(second.frames[0]?.angleDeg).not.toBe(first.frames[0]?.angleDeg);
    expect(second.frames[299]?.landmarks[0]?.x).not.toBe(first.frames[299]?.landmarks[0]?.x);

    await saveMovementSequence(second);
    const loaded = await getActiveMovementSequence();
    expect(loaded).not.toBeNull();
    if (loaded !== null) {
      expectIdenticalSequences(loaded, second);
    }
  }, 120_000);

  it('rejects an unapproved replacement and leaves the previous reference unchanged', async () => {
    const second = makeSequence(uid, 501);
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
    // Server-confirmed absence, not just the service's null return.
    expect(await docExistsOnServer()).toBe(false);
  }, 120_000);
});

describe.skipIf(OPT_IN)('movementSequence cloud smoke — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (SMOKE_FIREBASE=1)', () => {
    // Deliberately inert: documents how to enable the real cloud run.
  });
});
