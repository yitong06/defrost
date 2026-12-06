// Member 3 (Yonghee) — independent patient assessment persistence.
// One document per (exerciseId, shoulderSide) at
// users/{uid}/assessments/{exerciseId}:{shoulderSide}.
//
// Semantics:
// - baselineAngleDeg is the patient's FIRST confirmed, valid measurement for
//   this exercise+side — established explicitly ONCE via a Firestore
//   transaction (concurrent initialisation is idempotent). After
//   establishment it is immutable; reference replacement never touches it.
// - prescribedTargetDeg is HUMAN-ENTERED (professional instruction) and may
//   be updated or cleared independently. It is NEVER derived from measured
//   performance. null means "no target advised" — never a 0-degree target.
// - Only exercises with a meaningful, supported ANGLE measurement may carry
//   angle assessments (SUPPORTED_ANGLE_EXERCISES). Unsupported exercises
//   (e.g. pendulum swing) still record sessions and pain — just no angles.
// - No migration: historical reference angles are never copied into
//   assessments; existing records stay readable unchanged.
// - Client epoch timestamps (establishedAt/updatedAt) are the patient's
//   local record; each write also carries the authoritative server
//   timestamp sentinel (validated by the security rules).
import {
  doc,
  getDoc,
  getDocs,
  collection,
  setDoc,
  deleteDoc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { ensureSignedIn } from './auth';
import type { ShoulderSide } from '../movement/types';
import type { SessionSummaryRecord } from './records';

/** Exercises whose angle measurement is a supported, meaningful shoulder
 * abduction angle (movement engine: shoulder→elbow vs shoulder→hip).
 * 'shoulder-movement' is the personal-reference exercise. Pendulum swing
 * measures swing amplitude, NOT abduction — deliberately absent. */
export const SUPPORTED_ANGLE_EXERCISES: ReadonlySet<string> = new Set([
  'shoulder-movement',
]);

/** Trust threshold for establishing a baseline from a session measurement:
 * the session must have produced a valid angle and reasonably reliable
 * tracking, and must not have been stopped early. ENGINEERING PARAMETER. */
export const BASELINE_MIN_VALID_FRAME_RATIO = 0.6;

export interface PatientAssessment {
  exerciseId: string;
  shoulderSide: ShoulderSide;
  /** Initial confirmed ability (deg); null until explicitly established. */
  baselineAngleDeg: number | null;
  /** Epoch ms when the baseline was established; null alongside baseline. */
  establishedAt: number | null;
  /** Human-entered target (deg, 1–360); null = no target advised. */
  prescribedTargetDeg: number | null;
  /** Epoch ms of the last update (client clock; server timestamp also set). */
  updatedAt: number;
}

/** Fields as stored (server timestamp sentinel included). */
interface AssessmentDoc extends PatientAssessment {
  serverTimestamp: unknown;
}

export class AssessmentError extends Error {
  readonly code:
    | 'unsupported-angle-exercise'
    | 'invalid-angle'
    | 'invalid-target'
    | 'invalid-identifier'
    | 'identity-changed';

  constructor(code: AssessmentError['code'], message: string) {
    super(message);
    this.name = 'AssessmentError';
    this.code = code;
  }
}

function isAngleDeg(v: number): boolean {
  return Number.isFinite(v) && v >= 0 && v <= 360;
}

function assertSupportedAngleExercise(exerciseId: string): void {
  if (!SUPPORTED_ANGLE_EXERCISES.has(exerciseId)) {
    throw new AssessmentError(
      'unsupported-angle-exercise',
      'This exercise does not use angle-based assessment, so a baseline or ' +
        'target angle cannot be recorded for it.',
    );
  }
}

function assertIdentifier(exerciseId: string, side: ShoulderSide): void {
  if (!/^[a-z0-9-]+$/.test(exerciseId)) {
    throw new AssessmentError(
      'invalid-identifier',
      'The exercise identifier is not in the supported format.',
    );
  }
  if (side !== 'left' && side !== 'right') {
    throw new AssessmentError(
      'invalid-identifier',
      'The shoulder side must be left or right.',
    );
  }
}

/** Deterministic document ID for an exercise+side assessment. */
export function assessmentDocId(exerciseId: string, side: ShoulderSide): string {
  return `${exerciseId}:${side}`;
}

function assessmentDoc(uid: string, exerciseId: string, side: ShoulderSide) {
  return doc(db, 'users', uid, 'assessments', assessmentDocId(exerciseId, side));
}

/** Synchronous current uid for post-await identity binding. */
function currentUidSync(): string | null {
  return auth.currentUser?.uid ?? null;
}

/** Re-verify the operation still belongs to the identity that started it:
 * called after EVERY await so an authentication change mid-flight (including
 * a transaction retry) can never silently continue under a different uid. */
function assertSameUid(uid: string): void {
  if (currentUidSync() !== uid) {
    throw new AssessmentError(
      'identity-changed',
      'Your sign-in changed while saving. Nothing was saved — please retry.',
    );
  }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function fromDocData(data: Record<string, unknown>): PatientAssessment {
  return {
    exerciseId: data.exerciseId as string,
    shoulderSide: data.shoulderSide as ShoulderSide,
    baselineAngleDeg: (data.baselineAngleDeg as number | null) ?? null,
    establishedAt: (data.establishedAt as number | null) ?? null,
    prescribedTargetDeg: (data.prescribedTargetDeg as number | null) ?? null,
    updatedAt: data.updatedAt as number,
  };
}

/** Load one assessment; null when none exists for this exercise+side. */
export async function getAssessment(
  exerciseId: string,
  shoulderSide: ShoulderSide,
): Promise<PatientAssessment | null> {
  assertIdentifier(exerciseId, shoulderSide);
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);
  const snap = await getDoc(assessmentDoc(uid, exerciseId, shoulderSide));
  assertSameUid(uid);
  if (!snap.exists()) return null;
  return fromDocData(snap.data() as Record<string, unknown>);
}

/** All assessments for the signed-in patient. */
export async function listAssessments(): Promise<PatientAssessment[]> {
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);
  const snap = await getDocs(collection(db, 'users', uid, 'assessments'));
  assertSameUid(uid);
  return snap.docs.map((d) => fromDocData(d.data() as Record<string, unknown>));
}

/**
 * Establish the baseline ONCE from a confirmed, valid measurement. Uses a
 * Firestore transaction: concurrent initialisation is idempotent — the
 * second writer sees the first's baseline and does NOT overwrite it.
 * If a baseline already exists, returns the existing assessment unchanged.
 */
export async function establishBaseline(
  exerciseId: string,
  shoulderSide: ShoulderSide,
  measuredAngleDeg: number,
): Promise<PatientAssessment> {
  assertIdentifier(exerciseId, shoulderSide);
  assertSupportedAngleExercise(exerciseId);
  if (!isAngleDeg(measuredAngleDeg)) {
    throw new AssessmentError(
      'invalid-angle',
      'The measured angle is not a valid value (0–360 degrees).',
    );
  }
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);
  const now = Date.now();
  const ref = assessmentDoc(uid, exerciseId, shoulderSide);

  return runTransaction(db, async (tx) => {
    // Bind to the ORIGINAL identity across transaction retries: the closure
    // captures uid; the writes target its subtree only.
    const snap = await tx.get(ref);
    const existing = snap.exists()
      ? fromDocData(snap.data() as Record<string, unknown>)
      : null;

    if (existing === null) {
      const created: PatientAssessment = {
        exerciseId,
        shoulderSide,
        baselineAngleDeg: measuredAngleDeg,
        establishedAt: now,
        prescribedTargetDeg: null,
        updatedAt: now,
      };
      tx.set(ref, { ...created, serverTimestamp: serverTimestamp() });
      return created;
    }

    if (existing.baselineAngleDeg === null) {
      // Target-first document: establish the baseline now (null→value is
      // the ONE allowed transition), leaving the target untouched.
      const updated: PatientAssessment = {
        ...existing,
        baselineAngleDeg: measuredAngleDeg,
        establishedAt: now,
        updatedAt: now,
      };
      tx.set(ref, { ...updated, serverTimestamp: serverTimestamp() });
      return updated;
    }

    // Baseline already established: NEVER overwritten (idempotent).
    return existing;
  });
}

/**
 * Set, update or CLEAR the human-entered prescribed target independently of
 * the baseline. `targetDeg` is null to clear. Never derived from
 * performance; only meaningful for supported angle exercises.
 */
export async function setPrescribedTarget(
  exerciseId: string,
  shoulderSide: ShoulderSide,
  targetDeg: number | null,
): Promise<PatientAssessment> {
  assertIdentifier(exerciseId, shoulderSide);
  assertSupportedAngleExercise(exerciseId);
  if (targetDeg !== null && (!Number.isFinite(targetDeg) || targetDeg < 1 || targetDeg > 360)) {
    throw new AssessmentError(
      'invalid-target',
      'The target angle must be between 1 and 360 degrees, or empty to clear.',
    );
  }
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);
  const now = Date.now();
  const ref = assessmentDoc(uid, exerciseId, shoulderSide);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists()
      ? fromDocData(snap.data() as Record<string, unknown>)
      : null;

    if (existing === null) {
      // Target-first: create the document with a null baseline (established
      // later, exactly once).
      const created: PatientAssessment = {
        exerciseId,
        shoulderSide,
        baselineAngleDeg: null,
        establishedAt: null,
        prescribedTargetDeg: targetDeg,
        updatedAt: now,
      };
      tx.set(ref, { ...created, serverTimestamp: serverTimestamp() });
      return created;
    }

    const updated: PatientAssessment = {
      ...existing,
      prescribedTargetDeg: targetDeg,
      updatedAt: now,
    };
    tx.set(ref, { ...updated, serverTimestamp: serverTimestamp() });
    return updated;
  });
}

/** Delete one assessment (owner privacy). */
export async function deleteAssessment(
  exerciseId: string,
  shoulderSide: ShoulderSide,
): Promise<void> {
  assertIdentifier(exerciseId, shoulderSide);
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);
  await deleteDoc(assessmentDoc(uid, exerciseId, shoulderSide));
  assertSameUid(uid);
}

// ---------------------------------------------------------------------------
// Session gating helper (pure — called by the frontend before establishing)
// ---------------------------------------------------------------------------

/**
 * Whether a completed session's measurement qualifies to establish a
 * baseline: a valid (non-null) angle, reasonably reliable tracking, and NOT
 * stopped early. Never true for empty/failed sessions. The frontend calls
 * this BEFORE establishBaseline; the backend never reads references or
 * video frames, so no automatic establishment path exists.
 */
export function canEstablishBaseline(
  session: Pick<
    SessionSummaryRecord,
    'maxMeasuredAngleDeg' | 'validFrameRatio' | 'wasStoppedEarly'
  >,
): boolean {
  if (session.wasStoppedEarly) return false;
  if (session.maxMeasuredAngleDeg === null) return false;
  if (!isAngleDeg(session.maxMeasuredAngleDeg)) return false;
  const ratio = session.validFrameRatio;
  if (ratio === null || ratio < BASELINE_MIN_VALID_FRAME_RATIO) return false;
  return true;
}
