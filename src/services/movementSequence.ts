// Member 3 (Yonghee) — animated movement reference persistence (Follow
// Yourself 2.0). Stores ONE active MovementReferenceSequence (v1) per patient
// at users/{uid}/movementSequence/current, mirroring the static reference
// semantics: replace-on-confirm, owner-only, no archive, static fallback.
//
// Approval policy (Option A — team decision):
// - Unapproved recordings stay in LOCAL MEMORY for preview; they are never
//   saved to Firestore.
// - Only an explicitly approved sequence (patient-reported, via
//   withSequenceApproval) may be saved, and the security rules enforce
//   approved == true on write. Approval is never inherited.
// - A failed, cancelled or unapproved replacement leaves the previous active
//   reference untouched (the engine produces no sequence on failure; this
//   module refuses to overwrite with anything invalid or unapproved).
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { ensureSignedIn, currentPatientId } from './auth';
import { GhostSequencePlayer } from '../movement/ghostSequencePlayer';
import type { MovementReferenceSequence } from '../movement/types';

export interface MovementSequenceDoc extends MovementReferenceSequence {
  /** Firestore server time — written via the serverTimestamp() sentinel. */
  serverCreatedAt: unknown;
}

// Recorder/engine contract limits (docs/animated-ghost.md, PR #10).
export const SEQUENCE_MIN_FRAMES = 20;
export const SEQUENCE_MAX_FRAMES = 300;
export const LANDMARKS_PER_FRAME = 33;

// Conservative Firestore document-size guard (bytes). Worst-case payload for
// 300 frames × 33 landmarks is ≈445 kB under Firestore storage-size
// accounting (see docs/movement-sequence-backend.md); the guard leaves a
// wide margin against the 1 MiB document limit.
export const MAX_SEQUENCE_DOC_BYTES = 900_000;

// ---------------------------------------------------------------------------
// Validation — full-field, independent of the render player.
//
// GhostSequencePlayer.validate() (reused below) already covers: version,
// exerciseId, shoulderSide, approval shape, positive dimensions, frame
// array non-empty/≤300, per-frame elapsed strictly increasing, per-frame
// finite coordinates + visibility in [0,1], angleDeg finite, durationMs
// consistency (±50 ms). Its GAPS (covered here): patientId, the angle-range
// fields (maxAngleDeg/baselineAngle/prescribedTargetDeg), exact landmark
// count (player allows ≥25), and the min frame count.
// ---------------------------------------------------------------------------

function isAngleDeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 360;
}

export function isValidMovementSequence(
  seq: MovementReferenceSequence | null | undefined,
): boolean {
  if (!seq) return false;

  // Player covers: version, metadata, dimensions, per-frame landmark math,
  // ordering, duration consistency, frame cap. Cheap reuse, no duplication.
  if (!new GhostSequencePlayer(seq, { loop: false }).isLoaded) return false;

  // Storage-time checks the player deliberately does not make.
  if (typeof seq.patientId !== 'string' || seq.patientId.length === 0) return false;
  if (seq.frames.length < SEQUENCE_MIN_FRAMES) return false;
  for (const frame of seq.frames) {
    if (frame.landmarks.length !== LANDMARKS_PER_FRAME) return false;
  }
  if (!isAngleDeg(seq.maxAngleDeg)) return false;
  if (!isAngleDeg(seq.baselineAngle)) return false;
  if (!isAngleDeg(seq.prescribedTargetDeg)) return false;

  return true;
}

/** True only when the sequence is patient-reported-approved for storage. */
export function isApprovedSequence(seq: MovementReferenceSequence): boolean {
  return seq.reportedApproval?.approved === true;
}

/**
 * Conservative pre-save size guard. Estimates the Firestore storage size of
 * the document payload using the public storage-size accounting rules
 * (numbers = 8 B; each map entry = field-name bytes + value; arrays = sum of
 * element sizes; + document name + server timestamp), deliberately
 * over-estimating bounded strings.
 *
 * Browser-compatible: UTF-8 name lengths come from TextEncoder (the WHATWG
 * standard, available in every browser) — NOT Node's Buffer, whose absence
 * in the browser previously crashed the whole save flow with the opaque
 * "Buffer is not defined" before any Firestore call.
 */
export function estimateSequenceDocBytes(seq: MovementReferenceSequence): number {
  // All field names are ASCII (same UTF-8 length via either API); the
  // encoder is created once per call and is cheap.
  const encoder = new TextEncoder();
  const nameBytes = (s: string) => encoder.encode(s).byteLength;

  // Landmark map: 4 field names + 4 numbers. ≈45 B.
  const landmarkBytes =
    nameBytes('x') + nameBytes('y') + nameBytes('z') + nameBytes('visibility') +
    4 * 8;

  // Frames array: sum of per-frame maps (elapsedMs + angleDeg + landmarks).
  const frameBytes = seq.frames.reduce(
    (sum, f) =>
      sum + nameBytes('elapsedMs') + 8 + nameBytes('angleDeg') + 8 +
      f.landmarks.length * landmarkBytes,
    0,
  );

  const topFieldNames = [
    'version', 'patientId', 'exerciseId', 'shoulderSide', 'recordedAt',
    'videoWidth', 'videoHeight', 'durationMs', 'frames', 'maxAngleDeg',
    'baselineAngle', 'prescribedTargetDeg', 'reportedApproval', 'serverCreatedAt',
  ].reduce((sum, n) => sum + nameBytes(n), 0);
  const topNumbers = 9 * 8; // incl. serverCreatedAt (server writes 8 B)
  const boundedStrings = 100 + 128 + 10; // patientId, exerciseId, shoulderSide
  const approvalBytes = nameBytes('approved') + 1 + nameBytes('note') + 200;
  // Document name: projects/{p}/databases/{db}/documents/users/{uid}/movementSequence/current
  const documentNameBytes = 200;

  return (
    topFieldNames + topNumbers + boundedStrings + approvalBytes +
    frameBytes + documentNameBytes
  );
}

// ---------------------------------------------------------------------------
// Firestore access — every function awaits authentication first and the
// document path is always the caller's own users/{uid}/... subtree.
// ---------------------------------------------------------------------------

function sequenceDoc(uid: string) {
  return doc(db, 'users', uid, 'movementSequence', 'current');
}

/**
 * Saves (creates or replaces) the ACTIVE movement sequence. Refuses:
 * - unapproved sequences (preview-only stays in local memory);
 * - invalid sequences (full validation above);
 * - sequences whose patientId does not match the signed-in uid;
 * - payloads over the conservative size guard.
 * The previous active reference is untouched unless this write succeeds.
 */
export async function saveMovementSequence(
  seq: MovementReferenceSequence,
): Promise<void> {
  const uid = (await ensureSignedIn()).uid;

  if (!isValidMovementSequence(seq)) {
    throw new Error('Movement sequence failed validation; nothing was saved.');
  }
  if (!isApprovedSequence(seq)) {
    throw new Error(
      'Movement sequence is not approved by the patient; nothing was saved. ' +
      'Preview-only recordings stay in local memory.',
    );
  }
  if (seq.patientId !== uid) {
    throw new Error('Sequence patientId does not match the signed-in user.');
  }
  if (estimateSequenceDocBytes(seq) > MAX_SEQUENCE_DOC_BYTES) {
    throw new Error('Movement sequence exceeds the document size guard.');
  }

  await setDoc(sequenceDoc(uid), {
    ...seq,
    serverCreatedAt: serverTimestamp(),
  });
}

/**
 * Loads the active movement sequence. Returns null when:
 * - no document exists (first use / deleted) — the frontend falls back to
 *   the static ghost;
 * - the stored document fails validation (corrupt/tampered) — same fallback.
 * THROWS on genuine Firebase failures (permission-denied, network) so the
 * caller can distinguish missing data from an access problem.
 */
export async function getActiveMovementSequence(): Promise<MovementReferenceSequence | null> {
  const uid = (await ensureSignedIn()).uid;
  const snapshot = await getDoc(sequenceDoc(uid));
  if (!snapshot.exists()) return null;

  const data = { ...(snapshot.data() as Record<string, unknown>) };
  delete data.serverCreatedAt; // sentinel field is not part of the record
  const seq = data as unknown as MovementReferenceSequence;

  if (!isValidMovementSequence(seq)) return null;
  return seq;
}

/** Deletes the active movement sequence (owner privacy). */
export async function deleteMovementSequence(): Promise<void> {
  const uid = (await ensureSignedIn()).uid;
  await deleteDoc(sequenceDoc(uid));
}

/** Current patient uid, or null if not yet signed in. */
export function currentPatientUid(): string | null {
  return currentPatientId();
}
