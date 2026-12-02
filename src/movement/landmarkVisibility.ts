/**
 * Landmark visibility and camera setup validation (Member 1).
 *
 * A gate in front of the angle calculation: when the required landmarks
 * are not sufficiently visible, monitoring must pause and invalid
 * measurements must not be recorded.
 */

import {
  DEFAULT_TRACKING_CONFIG,
  Landmark,
  landmarkVisibilityScore,
  requiredLandmarksFor,
  TrackingConfig,
  TrackingQuality,
  TrackingStatus,
} from './types';

/** Reason tracking is unusable, used for status mapping. */
export type VisibilityFailureReason = 'no-landmarks' | 'low-visibility';

/**
 * Check one landmark's visibility against the configured threshold.
 * Uses the shared normalisation: missing/undefined/non-finite → unreliable.
 */
function isVisible(landmark: Landmark | undefined, threshold: number): boolean {
  return landmarkVisibilityScore(landmark) >= threshold;
}

export interface VisibilityResult {
  quality: TrackingQuality;
  /** Indices of required landmarks that failed the threshold. */
  missing: number[];
}

/**
 * Evaluate whether the required shoulder/elbow/hip landmarks are visible
 * for the given side. Empty or missing landmark arrays are treated as
 * "no person detected".
 */
export function checkLandmarkVisibility(
  landmarks: Landmark[] | null | undefined,
  side: 'left' | 'right',
  config: Partial<TrackingConfig> = {},
): VisibilityResult {
  const cfg: TrackingConfig = { ...DEFAULT_TRACKING_CONFIG, ...config };
  const required = requiredLandmarksFor(side);

  if (!landmarks || landmarks.length === 0) {
    return {
      quality: {
        status: 'no-person',
        visibleLandmarks: false,
        userMessage: 'No person detected. Please stand in view of the camera.',
      },
      missing: [...required],
    };
  }

  const missing = required.filter((idx) => {
    const lm = landmarks[idx];
    return !lm || !isVisible(lm, cfg.visibilityThreshold);
  });

  if (missing.length === 0) {
    return {
      quality: {
        status: 'ok',
        visibleLandmarks: true,
        userMessage: 'Camera positioning is ready.',
      },
      missing: [],
    };
  }

  return {
    quality: {
      status: 'landmarks-not-visible',
      visibleLandmarks: false,
      userMessage:
        'Please ensure your shoulder and arm are visible.',
    },
    missing,
  };
}

/**
 * Map a tracking status to the coarse session-friendly status used by the
 * frontend: usable or not-usable, with the specific reason preserved.
 */
export function isTrackingUsable(status: TrackingStatus): boolean {
  return status === 'ok';
}
