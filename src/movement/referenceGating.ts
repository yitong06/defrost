/**
 * Reference activation gating (Member 1, P0-3).
 *
 * A reference (static or animated) may become ACTIVE exercise guidance
 * only when it is ALL of:
 * 1. patient-reported APPROVED (we never claim independent verification
 *    of physiotherapist approval);
 * 2. matching the active exercise;
 * 3. matching the affected shoulder;
 * 4. structurally valid (runtime validation).
 *
 * Unapproved references remain PREVIEWABLE during setup (the preview path
 * bypasses this gate deliberately) but never become active guidance.
 * Engine-level guard: cheap, central, testable — the frontend renders
 * whatever this returns.
 */

import { validateReference } from './referenceRecording';
import { GhostSequencePlayer } from './ghostSequencePlayer';
import type {
  MovementReferenceSequence,
  ReferencePoseRecord,
  ShoulderSide,
} from './types';

export type ReferenceGateResult =
  | { active: true; kind: 'static' }
  | { active: true; kind: 'animated' }
  | {
      active: false;
      kind: 'static' | 'animated';
      /** Machine-readable rejection reason (frontend routing). */
      reason:
        | 'unapproved'
        | 'exercise-mismatch'
        | 'shoulder-mismatch'
        | 'invalid-record'
        | 'missing';
    };

function approvalOk(record: { reportedApproval: { approved: boolean } }): boolean {
  return record.reportedApproval?.approved === true;
}

/**
 * Gate a STATIC reference for activation against the active session's
 * exercise and shoulder.
 */
export function gateStaticReference(
  reference: ReferencePoseRecord | null | undefined,
  session: { exerciseId?: string | null; shoulderSide: ShoulderSide },
): ReferenceGateResult {
  if (!reference) return { active: false, kind: 'static', reason: 'missing' };
  if (!approvalOk(reference)) {
    return { active: false, kind: 'static', reason: 'unapproved' };
  }
  // Exercise match: a static record carries no exerciseId (legacy shape);
  // when the session has one, only 'shoulder-movement' (the engine's
  // abduction reference) is compatible with abduction measurement — other
  // exercises must not use an abduction reference as guidance.
  if (
    session.exerciseId &&
    session.exerciseId !== 'shoulder-movement' &&
    session.exerciseId.length > 0
  ) {
    return { active: false, kind: 'static', reason: 'exercise-mismatch' };
  }
  if (reference.shoulderSide !== session.shoulderSide) {
    return { active: false, kind: 'static', reason: 'shoulder-mismatch' };
  }
  if (!validateReference(reference)) {
    return { active: false, kind: 'static', reason: 'invalid-record' };
  }
  return { active: true, kind: 'static' };
}

/**
 * Gate an ANIMATED sequence for activation. Uses the player's runtime
 * validation (version, frames, timestamps, dimensions…) plus the same
 * approval/exercise/shoulder checks.
 */
export function gateAnimatedReference(
  sequence: MovementReferenceSequence | null | undefined,
  session: { exerciseId?: string | null; shoulderSide: ShoulderSide },
): ReferenceGateResult {
  if (!sequence) return { active: false, kind: 'animated', reason: 'missing' };
  if (!approvalOk(sequence)) {
    return { active: false, kind: 'animated', reason: 'unapproved' };
  }
  // Exercise match: the sequence carries exerciseId explicitly. The
  // abduction-capable engine exercises are 'shoulder-movement' (and
  // sequences built by the standard-exercise library for that id).
  if (
    session.exerciseId &&
    sequence.exerciseId !== session.exerciseId &&
    sequence.exerciseId.length > 0
  ) {
    return { active: false, kind: 'animated', reason: 'exercise-mismatch' };
  }
  if (sequence.shoulderSide !== session.shoulderSide) {
    return { active: false, kind: 'animated', reason: 'shoulder-mismatch' };
  }
  if (!new GhostSequencePlayer(sequence).isLoaded) {
    return { active: false, kind: 'animated', reason: 'invalid-record' };
  }
  return { active: true, kind: 'animated' };
}
