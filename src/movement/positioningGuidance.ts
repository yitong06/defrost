/**
 * Patient positioning guidance (Member 1).
 *
 * Turns raw tracking quality into simple, actionable guidance for the
 * patient, designed for middle-aged and older adults:
 * - Every message is grounded in observable landmark/camera information.
 *   Nothing claims conditions we cannot measure (e.g. lighting).
 * - Guidance is stabilised with hysteresis: a message must hold for a
 *   run of consecutive frames before it replaces the current one, so a
 *   single unstable frame cannot flicker the guidance.
 *
 * This module produces STRUCTURED output (guidance id + message) that
 * Member 2 renders; it contains no UI code.
 */

import {
  Landmark,
  landmarkVisibilityScore,
  POSE_LANDMARKS,
  ShoulderSide,
  TrackingConfig,
  DEFAULT_TRACKING_CONFIG,
} from './types';
import { checkLandmarkVisibility, VisibilityResult } from './landmarkVisibility';

/** Stable guidance ids — Abigail can map these to icons/styles. */
export type PositioningGuidanceId =
  | 'ready'
  | 'no-person'
  | 'move-back'
  | 'face-camera'
  | 'shoulder-not-visible'
  | 'hips-not-visible'
  | 'too-close'
  | 'unavailable';

export interface PositioningGuidance {
  id: PositioningGuidanceId;
  /** Patient-facing message (wording agreed with Member 2). */
  message: string;
  /** True when the patient is positioned correctly for the session. */
  isReady: boolean;
}

const GUIDANCE: Record<PositioningGuidanceId, PositioningGuidance> = {
  ready: {
    id: 'ready',
    message: 'Your positioning is ready.',
    isReady: true,
  },
  'no-person': {
    id: 'no-person',
    message: 'We cannot see you. Please stand in front of the camera.',
    isReady: false,
  },
  'move-back': {
    id: 'move-back',
    message: 'Please move backwards slightly so your whole upper body is in view.',
    isReady: false,
  },
  'face-camera': {
    id: 'face-camera',
    message: 'Please face the camera.',
    isReady: false,
  },
  'shoulder-not-visible': {
    id: 'shoulder-not-visible',
    message: 'Please keep your shoulder and elbow visible.',
    isReady: false,
  },
  'hips-not-visible': {
    id: 'hips-not-visible',
    message: 'Please ensure your hips are visible.',
    isReady: false,
  },
  'too-close': {
    id: 'too-close',
    message: 'You are very close to the camera. Please move backwards.',
    isReady: false,
  },
  unavailable: {
    id: 'unavailable',
    message: 'Tracking is temporarily unavailable.',
    isReady: false,
  },
};

export function guidanceById(id: PositioningGuidanceId): PositioningGuidance {
  return GUIDANCE[id];
}

/** Landmark normalised coordinates outside this margin are "at the edge". */
export const BOUNDARY_MARGIN = 0.08; // 8% of frame width/height

function landmarkAtBoundary(lm: Landmark | undefined, axis: 'x' | 'y'): boolean {
  if (!lm) return false;
  const v = lm[axis];
  return v < BOUNDARY_MARGIN || v > 1 - BOUNDARY_MARGIN;
}

/**
 * Diagnose ONE frame: map observable landmark evidence to a guidance id.
 * Pure function — all temporal smoothing happens in the stabiliser.
 *
 * Evidence rules (each grounded in landmark data only):
 * - No landmarks → no-person.
 * - Required triple visible → ready (boundary checks still apply below).
 * - Both hips at the bottom boundary → patient too close / body cropped:
 *   move-back.
 * - Affected shoulder at a side boundary → shoulder-not-visible.
 * - BOTH shoulders at opposite side boundaries → patient too close to the
 *   camera (upper body fills the frame) → too-close.
 * - Affected shoulder/elbow invisible but torso visible → often a turn:
 *   face-camera when the torso is present but the affected side is not.
 * - Hips invisible while shoulders visible → hips-not-visible.
 * - Fallback for unreliable tracking with no specific evidence:
 *   unavailable.
 */
export function diagnoseFrame(
  landmarks: Landmark[] | null,
  side: ShoulderSide,
  config: Partial<TrackingConfig> = {},
): PositioningGuidanceId {
  const cfg: TrackingConfig = { ...DEFAULT_TRACKING_CONFIG, ...config };

  if (!landmarks || landmarks.length === 0) return 'no-person';

  const visibility: VisibilityResult = checkLandmarkVisibility(
    landmarks,
    side,
    cfg,
  );

  const ls = landmarks[POSE_LANDMARKS.leftShoulder] as Landmark | undefined;
  const rs = landmarks[POSE_LANDMARKS.rightShoulder] as Landmark | undefined;
  const lh = landmarks[POSE_LANDMARKS.leftHip] as Landmark | undefined;
  const rh = landmarks[POSE_LANDMARKS.rightHip] as Landmark | undefined;
  const affectedShoulder =
    landmarks[side === 'left' ? POSE_LANDMARKS.leftShoulder : POSE_LANDMARKS.rightShoulder] as
      | Landmark
      | undefined;
  const affectedElbow =
    landmarks[side === 'left' ? POSE_LANDMARKS.leftElbow : POSE_LANDMARKS.rightElbow] as
      | Landmark
      | undefined;

  // Whole-body framing checks FIRST: even a visible triple misleads if
  // the body is jammed against the frame edge.
  const hipsAtBottom = (lh && rh && landmarkAtBoundary(lh, 'y') && landmarkAtBoundary(rh, 'y'));
  const shouldersSpread = !!(ls && rs && ls.x < rs.x);
  const bothShouldersAtSide = !!(
    shouldersSpread &&
    landmarkAtBoundary(ls, 'x') &&
    landmarkAtBoundary(rs, 'x')
  );
  if (bothShouldersAtSide) return 'too-close';
  if (hipsAtBottom) return 'move-back';

  if (visibility.quality.visibleLandmarks) {
    // Triple visible: check the affected arm is not clipped at the edge.
    if (
      (affectedShoulder && landmarkAtBoundary(affectedShoulder, 'x')) ||
      (affectedElbow && landmarkAtBoundary(affectedElbow, 'x'))
    ) {
      return 'shoulder-not-visible';
    }
    return 'ready';
  }

  // Triple incomplete — identify WHICH part is missing, using visibility
  // scores rather than exact landmark presence.
  const shoulderVisible =
    landmarkVisibilityScore(affectedShoulder) >= cfg.visibilityThreshold;
  const elbowVisible =
    landmarkVisibilityScore(affectedElbow) >= cfg.visibilityThreshold;
  const hipVisible =
    landmarkVisibilityScore(side === 'left' ? lh : rh) >= cfg.visibilityThreshold;

  if (!shoulderVisible && !elbowVisible && hipVisible) return 'face-camera';
  if (!hipVisible && (shoulderVisible || elbowVisible)) return 'hips-not-visible';
  // Any landmark evidence at all → name the invisible part.
  if (shoulderVisible || elbowVisible || hipVisible) {
    return 'shoulder-not-visible';
  }
  // Nothing is observable: no specific claim can be made.
  return 'unavailable';
}

/**
 * Temporal stabiliser: a new guidance id must hold for `stableFrames`
 * consecutive frames before it is published. 'ready' is held briefly
 * (patient sees continuity), problem states require evidence before
 * interrupting, and recovery back to 'ready' also requires a run — so a
 * single good frame after tracking loss does not flip the message back.
 */
export class GuidanceStabiliser {
  private readonly stableFrames: number;
  private candidateId: PositioningGuidanceId | null = null;
  private candidateRun = 0;
  private publishedId: PositioningGuidanceId = 'unavailable';

  constructor(stableFrames = 3) {
    this.stableFrames = Math.max(1, Math.floor(stableFrames));
  }

  /**
   * Feed one frame's diagnosis. Returns the guidance to display.
   * The returned value only changes when a new id has held for the
   * required run.
   */
  update(diagnosis: PositioningGuidanceId): PositioningGuidance {
    if (diagnosis === this.candidateId) {
      this.candidateRun++;
    } else {
      this.candidateId = diagnosis;
      this.candidateRun = 1;
    }

    if (
      this.candidateId !== this.publishedId &&
      this.candidateRun >= this.stableFrames
    ) {
      this.publishedId = this.candidateId;
    }

    return GUIDANCE[this.publishedId];
  }

  /** Current published guidance without feeding a frame. */
  get current(): PositioningGuidance {
    return GUIDANCE[this.publishedId];
  }

  reset(): void {
    this.candidateId = null;
    this.candidateRun = 0;
    this.publishedId = 'unavailable';
  }
}

/**
 * Convenience: per-frame pipeline for the camera screen — diagnose one
 * frame and return the stabilised guidance.
 */
export class PositioningGuide {
  private readonly stabiliser: GuidanceStabiliser;
  private readonly side: ShoulderSide;
  private readonly config: Partial<TrackingConfig>;

  constructor(
    side: ShoulderSide,
    options: { stableFrames?: number; tracking?: Partial<TrackingConfig> } = {},
  ) {
    this.stabiliser = new GuidanceStabiliser(options.stableFrames ?? 3);
    this.side = side;
    this.config = options.tracking ?? {};
  }

  /** Process a frame; returns the guidance to display. */
  update(landmarks: Landmark[] | null): PositioningGuidance {
    return this.stabiliser.update(diagnoseFrame(landmarks, this.side, this.config));
  }

  get current(): PositioningGuidance {
    return this.stabiliser.current;
  }

  reset(): void {
    this.stabiliser.reset();
  }
}
