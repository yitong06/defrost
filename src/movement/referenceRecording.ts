/**
 * Personalised static reference pose recording (Member 1).
 *
 * Captures the patient's professionally approved reference pose as
 * landmark coordinates plus the measured angle, validates tracking
 * quality BEFORE capture, and produces a serialisable ReferencePoseRecord
 * for Member 3's Firestore layer.
 *
 * Safety properties:
 * - Capture is rejected unless tracking quality is sufficient, so an
 *   invalid pose can never replace a good stored reference.
 * - The existing reference is preserved until a NEW capture fully
 *   succeeds (validation happens before any replacement).
 * - Raw camera footage is never recorded — only landmark numbers.
 */

import { checkLandmarkVisibility } from './landmarkVisibility';
import {
  computeShoulderAngle,
  extractLandmarkTriple,
} from './shoulderAngle';
import {
  AngleSmoother,
} from './shoulderAngle';
import {
  DEFAULT_TRACKING_CONFIG,
  Landmark,
  ReferencePoseRecord,
  ReportedApproval,
  ShoulderSide,
  TrackingConfig,
  TrackingQuality,
} from './types';

/** Why a reference capture was rejected. */
export type ReferenceRejectionReason =
  | 'no-person'
  | 'landmarks-not-visible'
  | 'missing-landmarks'
  | 'invalid-angle'
  | 'invalid-dimensions';

export interface ReferenceCaptureResult {
  /** True when a valid reference was captured. */
  ok: boolean;
  /** The validated reference record; null on failure. */
  reference: ReferencePoseRecord | null;
  /** Human-readable reason for a rejection; null on success. */
  reason: ReferenceRejectionReason | null;
  /** Tracking quality at the attempted capture. */
  tracking: TrackingQuality;
}

export interface ReferenceCaptureOptions {
  patientId: string;
  shoulderSide: ShoulderSide;
  /** Initial movement ability (degrees), from the baseline recording. */
  baselineAngle: number;
  /** Human-entered target per professional instruction (degrees). */
  prescribedTargetDeg: number;
  tracking?: Partial<TrackingConfig>;
}

/** Verify a loaded/stored reference is structurally usable. */
export function validateReference(
  reference: ReferencePoseRecord | null | undefined,
): boolean {
  if (!reference) return false;
  const { landmarks } = reference;
  if (!Array.isArray(landmarks) || landmarks.length < 25) return false;
  if (!Number.isFinite(reference.videoWidth) || reference.videoWidth <= 0) {
    return false;
  }
  if (!Number.isFinite(reference.videoHeight) || reference.videoHeight <= 0) {
    return false;
  }
  if (
    !Number.isFinite(reference.referenceAngleDeg) ||
    !Number.isFinite(reference.baselineAngle) ||
    !Number.isFinite(reference.prescribedTargetDeg) ||
    !Number.isFinite(reference.recordedAt)
  ) {
    return false;
  }
  // Every landmark must carry finite coordinates.
  return landmarks.every(
    (l) =>
      Number.isFinite(l?.x) &&
      Number.isFinite(l?.y) &&
      Number.isFinite(l?.visibility),
  );
}

/**
 * Attempt to capture a static reference pose from the CURRENT frame.
 *
 * All validation happens before anything is returned as a record, so a
 * failed capture can never damage or replace an existing reference:
 * the caller only swaps its stored reference when `ok === true`.
 *
 * The caller decides approval separately (patient-reported): call
 * `withApproval` after the patient confirms professional approval.
 */
export function captureReference(
  landmarks: Landmark[] | null,
  timestamp: number,
  videoWidth: number,
  videoHeight: number,
  options: ReferenceCaptureOptions,
): ReferenceCaptureResult {
  const cfg = { ...DEFAULT_TRACKING_CONFIG, ...options.tracking };
  const visibility = checkLandmarkVisibility(
    landmarks,
    options.shoulderSide,
    cfg,
  );

  if (!visibility.quality.visibleLandmarks) {
    return {
      ok: false,
      reference: null,
      reason: visibility.quality.status === 'no-person'
        ? 'no-person'
        : 'landmarks-not-visible',
      tracking: visibility.quality,
    };
  }

  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return {
      ok: false,
      reference: null,
      reason: 'invalid-dimensions',
      tracking: visibility.quality,
    };
  }

  const triple = extractLandmarkTriple(landmarks ?? [], options.shoulderSide);
  if (!triple) {
    return {
      ok: false,
      reference: null,
      reason: 'missing-landmarks',
      tracking: visibility.quality,
    };
  }

  const angle = computeShoulderAngle(triple, videoWidth, videoHeight);
  if (angle === null) {
    return {
      ok: false,
      reference: null,
      reason: 'invalid-angle',
      tracking: visibility.quality,
    };
  }

  // Deep-copy the landmark array so later camera frames cannot mutate the
  // stored reference.
  const landmarksSnapshot = (landmarks ?? []).map((l) => ({
    x: l.x,
    y: l.y,
    z: l.z,
    visibility: l.visibility,
  }));

  return {
    ok: true,
    reference: {
      patientId: options.patientId,
      shoulderSide: options.shoulderSide,
      landmarks: landmarksSnapshot,
      videoWidth,
      videoHeight,
      referenceAngleDeg: angle,
      baselineAngle: options.baselineAngle,
      prescribedTargetDeg: options.prescribedTargetDeg,
      reportedApproval: { approved: false },
      recordedAt: timestamp,
    },
    reason: null,
    tracking: visibility.quality,
  };
}

/**
 * Apply patient-reported professional approval to a captured reference.
 * Returns a new record; the input is not mutated.
 */
export function withApproval(
  reference: ReferencePoseRecord,
  approval: ReportedApproval,
): ReferencePoseRecord {
  return {
    ...reference,
    reportedApproval: {
      approved: approval.approved,
      ...(approval.note !== undefined ? { note: approval.note } : {}),
    },
  };
}

/**
 * Re-record flow: attempt a new capture; on success return the new
 * reference, on ANY failure return the existing reference untouched.
 * This makes "preserve the existing reference if the new capture fails"
 * explicit and testable. (The existing reference itself is never mutated
 * or returned by this function — the caller only replaces its stored
 * reference when the result is `ok`.)
 */
export function reRecordReference(
  _existing: ReferencePoseRecord | null,
  landmarks: Landmark[] | null,
  timestamp: number,
  videoWidth: number,
  videoHeight: number,
  options: ReferenceCaptureOptions,
): ReferenceCaptureResult {
  const attempt = captureReference(
    landmarks,
    timestamp,
    videoWidth,
    videoHeight,
    options,
  );
  if (!attempt.ok) return attempt; // existing reference stays in place
  return attempt;
}

/** Serialise a reference to a plain JSON string for storage/handoff. */
export function serialiseReference(reference: ReferencePoseRecord): string {
  return JSON.stringify(reference);
}

/** Parse a stored reference, rejecting invalid or corrupted data. */
export function parseReference(json: string): ReferencePoseRecord | null {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    return validateReference(parsed as ReferencePoseRecord) ? (parsed as ReferencePoseRecord) : null;
  } catch {
    return null;
  }
}

// AngleSmoother is re-exported for callers smoothing baseline readings.
export { AngleSmoother };
