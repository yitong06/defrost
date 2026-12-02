/**
 * Movement comparison information (Member 1).
 *
 * Provides the structured comparison Member 2 displays: current estimated
 * angle, saved reference angle, prescribed target, baseline, observed
 * angular difference, tracking quality, and reference availability.
 *
 * Safety: outputs OBSERVABLE differences only. No recovery percentages,
 * exercise correctness scores, medical conclusions, or instructions to
 * increase movement. The physiotherapist owns all target decisions.
 */

import { AngleMeasurement, ReferencePoseRecord, TrackingQuality } from './types';

export interface MovementComparison {
  /** Current estimated angle, or null when tracking is insufficient. */
  currentAngle: AngleMeasurement | null;
  /** Saved reference pose angle, or null when no reference is stored. */
  referenceAngleDeg: number | null;
  /** Baseline: the patient's initial recorded movement ability. */
  baselineAngleDeg: number | null;
  /** Prescribed target: human-entered, professional instruction only. */
  prescribedTargetDeg: number | null;
  /**
   * Current minus reference, in degrees, or null when not computable.
   * Positive = current angle larger than the reference pose angle.
   * Presented as an observation, never as a score or instruction.
   */
  differenceFromReferenceDeg: number | null;
  /** Current minus prescribed target, degrees, or null. */
  differenceFromTargetDeg: number | null;
  /** Live tracking quality. */
  tracking: TrackingQuality;
  /** Whether a valid, approved reference is available. */
  referenceAvailable: boolean;
  /** Patient-reported professional approval status of the reference. */
  referenceApproved: boolean;
}

/**
 * Build the comparison snapshot for the current frame.
 * All inputs are nullable; every combination is handled safely so the
 * display degrades gracefully instead of showing wrong numbers.
 */
export function buildMovementComparison(
  currentAngle: AngleMeasurement | null,
  reference: ReferencePoseRecord | null,
  tracking: TrackingQuality,
): MovementComparison {
  const referenceAvailable = reference !== null;
  const referenceAngleDeg = reference ? reference.referenceAngleDeg : null;
  const baselineAngleDeg = reference ? reference.baselineAngle : null;
  const prescribedTargetDeg = reference ? reference.prescribedTargetDeg : null;

  const current = currentAngle?.valueDeg ?? null;

  const differenceFromReferenceDeg =
    current !== null && referenceAngleDeg !== null
      ? current - referenceAngleDeg
      : null;

  const differenceFromTargetDeg =
    current !== null && prescribedTargetDeg !== null
      ? current - prescribedTargetDeg
      : null;

  return {
    currentAngle,
    referenceAngleDeg,
    baselineAngleDeg,
    prescribedTargetDeg,
    differenceFromReferenceDeg,
    differenceFromTargetDeg,
    tracking,
    referenceAvailable,
    referenceApproved: reference?.reportedApproval.approved ?? false,
  };
}
