/**
 * Animated ghost alignment (Member 1 — Follow Yourself 2.0).
 *
 * Reuses the EXACT coordinate pipeline of the static ghost overlay
 * (ghostOverlay.ts): torso-relative normalisation with the sequence's
 * OWN capture dimensions, re-anchored to the live patient's torso,
 * then the single shared video→canvas transform with mirroring applied
 * exactly once. The animated ghost therefore cannot drift from the
 * patient due to inconsistent coordinate spaces — it passes through
 * the same per-frame alignment as the static ghost, applied to the
 * CURRENT playback frame.
 *
 * Safety: returns null (ghost hidden) whenever the sequence is
 * invalid, the playback frame is missing, or the live torso landmarks
 * are unreliable — immediately, with no stabilisation delay.
 */

import {
  computeGhostPoints as computeStaticGhostPoints,
  normaliseSkeleton,
} from './ghostOverlay';
import {
  InterpolatedFrame,
} from './ghostSequencePlayer';
import {
  Landmark,
  landmarkVisibilityScore,
  MovementReferenceSequence,
  POSE_LANDMARKS,
} from './types';

/** Required live landmarks for ghost anchoring (hips + shoulders). */
const ANCHOR_LANDMARKS = [
  POSE_LANDMARKS.leftShoulder,
  POSE_LANDMARKS.rightShoulder,
  POSE_LANDMARKS.leftHip,
  POSE_LANDMARKS.rightHip,
];

function liveAnchorsReliable(
  landmarks: Landmark[] | null,
  threshold: number,
): boolean {
  if (!landmarks || landmarks.length === 0) return false;
  return ANCHOR_LANDMARKS.every(
    (idx) => landmarkVisibilityScore(landmarks[idx]) >= threshold,
  );
}

/**
 * Compute the animated ghost's canvas points for the current playback
 * frame, aligned to the patient's live torso. Returns null (hide the
 * ghost) whenever alignment cannot be established reliably — invalid
 * sequence/frame, unreliable live anchors, or invalid dimensions.
 *
 * The alignment transform is applied independently to the playback
 * frame's landmarks each render tick; the recorded frames themselves
 * are never modified.
 */
export function computeAnimatedGhostPoints(
  sequence: MovementReferenceSequence | null,
  playbackFrame: InterpolatedFrame | null,
  liveLandmarks: Landmark[] | null,
  liveVideoWidth: number,
  liveVideoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  mirrored: boolean,
  visibilityThreshold = 0.5,
): { points: Array<{ x: number; y: number }> | null; frameAngleDeg: number | null } {
  if (!sequence || !playbackFrame) {
    return { points: null, frameAngleDeg: null };
  }
  if (!liveAnchorsReliable(liveLandmarks, visibilityThreshold)) {
    return { points: null, frameAngleDeg: null };
  }
  if (
    !Number.isFinite(liveVideoWidth) || liveVideoWidth <= 0 ||
    !Number.isFinite(liveVideoHeight) || liveVideoHeight <= 0 ||
    !Number.isFinite(canvasWidth) || canvasWidth <= 0 ||
    !Number.isFinite(canvasHeight) || canvasHeight <= 0
  ) {
    return { points: null, frameAngleDeg: null };
  }

  // Wrap the playback frame in a ReferencePoseRecord-compatible shape
  // and route through the EXISTING static-ghost pipeline: identical
  // normalisation (sequence capture dimensions), alignment (live torso
  // anchors) and video→canvas transform (mirroring once).
  const ghostNorm = normaliseSkeleton(
    playbackFrame.landmarks,
    sequence.videoWidth,
    sequence.videoHeight,
  );
  const liveNorm = normaliseSkeleton(
    liveLandmarks!,
    liveVideoWidth,
    liveVideoHeight,
  );
  if (!ghostNorm || !liveNorm) {
    return { points: null, frameAngleDeg: null };
  }

  const points = computeStaticGhostPoints(
    {
      patientId: sequence.patientId,
      shoulderSide: sequence.shoulderSide,
      landmarks: playbackFrame.landmarks,
      videoWidth: sequence.videoWidth,
      videoHeight: sequence.videoHeight,
      referenceAngleDeg: playbackFrame.angleDeg,
      baselineAngle: sequence.baselineAngle,
      prescribedTargetDeg: sequence.prescribedTargetDeg,
      reportedApproval: sequence.reportedApproval,
      recordedAt: sequence.recordedAt,
    },
    liveLandmarks!,
    liveVideoWidth,
    liveVideoHeight,
    canvasWidth,
    canvasHeight,
    mirrored,
  );

  return {
    points,
    // The current frame's (possibly interpolated) angle — VISUAL ONLY,
    // clearly distinguishable from the patient's measured angle.
    frameAngleDeg: playbackFrame.angleDeg,
  };
}
