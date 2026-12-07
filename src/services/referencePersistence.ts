// Member 3 (Yonghee) — atomic reference persistence.
// Saves the static reference and (optionally) the animated movement sequence
// TOGETHER in one Firestore writeBatch: either both documents commit or
// neither does. A failed validation or a rejected batch preserves BOTH
// previous documents. A deliberate static-only replacement (sequence: null)
// removes any obsolete animated sequence in the same batch.
//
// The bundle carries an explicit exercise identity for the static reference
// (ReferencePoseRecord has no exerciseId field): validated for consistency
// with the animated sequence's exerciseId and shoulderSide.
//
// The patient's independent assessment documents are NEVER touched by
// reference operations (separate subtree, no code path).
import { writeBatch, doc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from './firebase';
import { logSaveFailure, logSaveAttempt } from './saveDiagnostics';
import { ensureSignedIn } from './auth';
import type { ReferencePoseRecord, MovementReferenceSequence, ShoulderSide } from '../movement/types';
import {
  isValidMovementSequence,
  isApprovedSequence,
  estimateSequenceDocBytes,
  MAX_SEQUENCE_DOC_BYTES,
} from './movementSequence';

export class ReferenceBundleError extends Error {
  readonly code:
    | 'identity-mismatch'
    | 'identity-changed'
    | 'invalid-sequence'
    | 'unapproved-sequence'
    | 'sequence-oversize'
    | 'side-mismatch'
    | 'exercise-mismatch'
    | 'invalid-static-record';

  constructor(code: ReferenceBundleError['code'], message: string) {
    super(message);
    this.name = 'ReferenceBundleError';
    this.code = code;
  }
}

export interface ReferenceBundle {
  /** Explicit exercise identity for the reference pair. */
  exerciseId: string;
  shoulderSide: ShoulderSide;
  /** The static reference record (must match the bundle identity). */
  static: ReferencePoseRecord;
  /**
   * The approved animated sequence, or null for a DELIBERATE static-only
   * replacement (any obsolete sequence is deleted in the same batch).
   * A sequence that fails validation rejects the WHOLE operation — never a
   * silent downgrade to static-only success.
   */
  sequence: MovementReferenceSequence | null;
}

function assertSameUid(uid: string): void {
  if (auth.currentUser?.uid !== uid) {
    throw new ReferenceBundleError(
      'identity-changed',
      'Your sign-in changed while saving. Nothing was saved — please retry.',
    );
  }
}

function validateStaticRecord(bundle: ReferenceBundle, uid: string): void {
  const record = bundle.static;
  if (record.patientId !== uid) {
    throw new ReferenceBundleError(
      'identity-mismatch',
      'The reference record does not belong to the signed-in patient.',
    );
  }
  if (record.shoulderSide !== bundle.shoulderSide) {
    throw new ReferenceBundleError(
      'side-mismatch',
      'The reference shoulder side does not match the selected side.',
    );
  }
  const baseline = record.baselineAngle;
  if (typeof baseline !== 'number' || !Number.isFinite(baseline) || baseline < 0 || baseline > 360) {
    throw new ReferenceBundleError(
      'invalid-static-record',
      'The reference baseline angle is not valid (0–360 degrees).',
    );
  }
  const target = record.prescribedTargetDeg;
  if (typeof target !== 'number' || !Number.isFinite(target) || target < 0 || target > 360) {
    throw new ReferenceBundleError(
      'invalid-static-record',
      'The reference target angle is not valid (0–360 degrees).',
    );
  }
}

/**
 * Save the reference bundle atomically. All validation runs BEFORE any
 * write; the batch then commits static + sequence (or static + sequence
 * deletion for static-only) together. On any failure both previous
 * documents are preserved.
 */
export async function saveReferenceBundle(bundle: ReferenceBundle): Promise<void> {
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);

  validateStaticRecord(bundle, uid);

  if (bundle.sequence !== null) {
    const seq = bundle.sequence;
    if (seq.patientId !== uid) {
      throw new ReferenceBundleError(
        'identity-mismatch',
        'The animated sequence does not belong to the signed-in patient.',
      );
    }
    if (seq.shoulderSide !== bundle.shoulderSide) {
      throw new ReferenceBundleError(
        'side-mismatch',
        'The animated sequence shoulder side does not match the reference.',
      );
    }
    if (seq.exerciseId !== bundle.exerciseId) {
      throw new ReferenceBundleError(
        'exercise-mismatch',
        'The animated sequence was recorded for a different exercise.',
      );
    }
    if (!isValidMovementSequence(seq)) {
      throw new ReferenceBundleError(
        'invalid-sequence',
        'The animated sequence failed validation; nothing was saved.',
      );
    }
    if (!isApprovedSequence(seq)) {
      throw new ReferenceBundleError(
        'unapproved-sequence',
        'The animated sequence is not approved; nothing was saved.',
      );
    }
    if (estimateSequenceDocBytes(seq) > MAX_SEQUENCE_DOC_BYTES) {
      throw new ReferenceBundleError(
        'sequence-oversize',
        'The animated sequence exceeds the document size guard; nothing was saved.',
      );
    }
  }
  assertSameUid(uid);

  // Dev-only: the batch's staged operations and payload shapes (counts).
  logSaveAttempt('batch staged', {
    mode: bundle.sequence !== null ? 'static+sequence' : 'static+delete-sequence',
    staticFieldCount: Object.keys(bundle.static).length,
    staticLandmarkCount: bundle.static.landmarks.length,
    sequenceFrameCount: bundle.sequence?.frames.length ?? 0,
    sequenceBytesEstimate: bundle.sequence !== null ? estimateSequenceDocBytes(bundle.sequence) : 0,
  });

  const batch = writeBatch(db);
  batch.set(doc(db, 'users', uid, 'reference', 'current'), {
    ...bundle.static,
    serverCreatedAt: serverTimestamp(),
  });
  if (bundle.sequence !== null) {
    batch.set(doc(db, 'users', uid, 'movementSequence', 'current'), {
      ...bundle.sequence,
      serverCreatedAt: serverTimestamp(),
    });
  } else {
    // Deliberate static-only replacement: remove the obsolete sequence in
    // the SAME batch so no stale animated ghost outlives the reference.
    batch.delete(doc(db, 'users', uid, 'movementSequence', 'current'));
  }
  try {
    await batch.commit();
  } catch (err) {
    // Dev-only: the batch rejection with code + sanitised message — a rules
    // denial surfaces HERE (Firestore returns HTTP 200 then rejects inside
    // the WebChannel response, so the Network tab shows no error status).
    logSaveFailure('batch.commit (reference bundle)', err, {
      mode: bundle.sequence !== null ? 'static+sequence' : 'static+delete-sequence',
    });
    throw err;
  }
  assertSameUid(uid);
}

/**
 * Atomically delete BOTH reference documents (static + animated sequence).
 * The patient's assessments are never touched.
 */
export async function deleteReferenceBundle(): Promise<void> {
  const uid = (await ensureSignedIn()).uid;
  assertSameUid(uid);

  const batch = writeBatch(db);
  batch.delete(doc(db, 'users', uid, 'reference', 'current'));
  batch.delete(doc(db, 'users', uid, 'movementSequence', 'current'));
  await batch.commit();
  assertSameUid(uid);
}
