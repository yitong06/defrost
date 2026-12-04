/**
 * Experimental 3D pose analysis (Member 1, Phase 2 — ISOLATED,
 * experimental, NOT production).
 *
 * Uses MediaPipe's estimated WORLD landmarks (metre-scale, hip-centred,
 * shared for all frames) for:
 *  A. an experimental 3D shoulder vector angle (3D world-space
 *     shoulder→elbow vs shoulder→hip angle — a GEOMETRIC estimate, NOT
 *     a clinically measured anatomical shoulder angle);
 *  B. body-orientation observations from the shoulder/hip line depth
 *     (relative rotation vs the camera plane).
 *  C. 2D-vs-3D comparison support.
 *
 * CRITICAL HONESTY NOTES:
 * - World landmarks are MODEL-ESTIMATED depth from a single camera;
 *   they are NOT direct 3D measurements. This experimental estimate is
 *   not assumed to be more accurate than the production 2D method.
 * - The production angle pipeline is unchanged; nothing here feeds the
 *   patient experience.
 *
 * World-landmark contract: MediaPipe pose worldLandmarks are an array
 * of 33 {x, y, z} in metres (y down in image convention), origin at the
 * hip centre. The loop already returns result.landmarks; exposing
 * world landmarks is an OPTIONAL, backwards-compatible addition handled
 * by the diagnostics page reading them directly from the MediaPipe
 * result (no production interface change).
 */

import { ShoulderSide, POSE_LANDMARKS } from './types';

/**
 * A world landmark: metre-scale 3D coordinates.
 *
 * MediaPipe's `Landmark` type (used for worldLandmarks in the installed
 * @mediapipe/tasks-vision) DOES define `visibility` — verified against
 * the package's vision.d.ts. Coordinate presence alone is therefore NOT
 * sufficient evidence of reliability: required landmarks must also pass
 * the visibility gate.
 */
export interface WorldLandmark {
  x: number;
  y: number;
  z: number;
  /** Likelihood of the landmark being visible (0–1); required. */
  visibility: number;
}

export interface Angle3dResult {
  /** Estimated 3D vector angle (deg) or null when unavailable. */
  angleDeg: number | null;
  /** True when all three required world landmarks were usable. */
  landmarksUsable: boolean;
}

/** Default visibility gate for world landmarks. EXPERIMENTAL. */
export const DEFAULT_WORLD_VISIBILITY_THRESHOLD = 0.5;

/**
 * CONSERVATIVE ADDITIONAL GATE: corresponding IMAGE-landmark visibility.
 * If a world landmark's own visibility is missing at runtime (older
 * runtime builds), the matching image landmark's visibility is used —
 * the image-space detection that produced the world estimate is the
 * best available reliability proxy for it.
 */
export function imageVisibilityFallback(
  worldLm: WorldLandmark | undefined,
  imageLm: { visibility?: number } | undefined,
): number | undefined {
  const w = worldLm?.visibility;
  if (w !== undefined && Number.isFinite(w)) return w;
  return imageLm?.visibility;
}

/**
 * Experimental 3D shoulder angle: the angle between the 3D
 * shoulder→elbow and shoulder→hip vectors in world coordinates.
 * Mathematically identical construction to the production 2D method
 * (same vectors, one more dimension). Degenerate vectors and
 * non-finite coordinates return null — never a fabricated value.
 */
export function computeShoulderAngle3d(
  worldLandmarks: WorldLandmark[] | null,
  side: ShoulderSide,
  options: {
    /** Visibility threshold for the required landmarks. */
    visibilityThreshold?: number;
    /**
     * Corresponding IMAGE landmarks from the SAME observation, used as a
     * conservative fallback when a world landmark's own visibility is
     * missing at runtime. Must be the result's landmarks[0], not a
     * different frame.
     */
    imageLandmarks?: ReadonlyArray<{ x: number; y: number; visibility?: number }> | null;
  } = {},
): Angle3dResult {
  const threshold = options.visibilityThreshold ?? DEFAULT_WORLD_VISIBILITY_THRESHOLD;
  if (!worldLandmarks || worldLandmarks.length < 25) {
    return { angleDeg: null, landmarksUsable: false };
  }
  const indices =
    side === 'left'
      ? {
          shoulder: POSE_LANDMARKS.leftShoulder,
          elbow: POSE_LANDMARKS.leftElbow,
          hip: POSE_LANDMARKS.leftHip,
        }
      : {
          shoulder: POSE_LANDMARKS.rightShoulder,
          elbow: POSE_LANDMARKS.rightElbow,
          hip: POSE_LANDMARKS.rightHip,
        };

  const shoulder = worldLandmarks[indices.shoulder];
  const elbow = worldLandmarks[indices.elbow];
  const hip = worldLandmarks[indices.hip];
  if (!shoulder || !elbow || !hip) {
    return { angleDeg: null, landmarksUsable: false };
  }

  // Reliability gate: each required landmark needs finite coordinates
  // AND a passing visibility score — via the world landmark's own
  // visibility, falling back to the SAME-observation image landmark's
  // visibility when the world score is missing. Coordinate presence
  // alone is insufficient evidence.
  const fallback = (world: WorldLandmark, idx: number) =>
    imageVisibilityFallback(world, options.imageLandmarks?.[idx]);
  for (const [lm, idx] of [
    [shoulder, indices.shoulder],
    [elbow, indices.elbow],
    [hip, indices.hip],
  ] as Array<[WorldLandmark, number]>) {
    if (
      !Number.isFinite(lm.x) ||
      !Number.isFinite(lm.y) ||
      !Number.isFinite(lm.z)
    ) {
      return { angleDeg: null, landmarksUsable: false };
    }
    const vis = fallback(lm, idx);
    if (vis === undefined || !Number.isFinite(vis) || vis < threshold) {
      return { angleDeg: null, landmarksUsable: false };
    }
  }

  // Vectors in world space (metres).
  const ux = elbow.x - shoulder.x;
  const uy = elbow.y - shoulder.y;
  const uz = elbow.z - shoulder.z;
  const vx = hip.x - shoulder.x;
  const vy = hip.y - shoulder.y;
  const vz = hip.z - shoulder.z;

  const uLen = Math.sqrt(ux * ux + uy * uy + uz * uz);
  const vLen = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (uLen < 1e-9 || vLen < 1e-9) {
    return { angleDeg: null, landmarksUsable: false };
  }

  // Clamp before acos for numerical stability.
  const dot = (ux * vx + uy * vy + uz * vz) / (uLen * vLen);
  const clamped = Math.min(1, Math.max(-1, dot));
  const angleRad = Math.acos(clamped);
  return { angleDeg: (angleRad * 180) / Math.PI, landmarksUsable: true };
}

export interface OrientationObservation {
  /**
   * Estimated torso rotation relative to the camera plane (deg, 0 =
   * facing the camera squarely). MODEL-ESTIMATED, observable only —
   * not an anatomical rotation measurement.
   */
  rotationDeg: number | null;
  /** Observation id for neutral feedback. */
  id: 'facing-camera' | 'rotated' | 'unavailable';
}

/**
 * Body orientation from world landmarks: the shoulder line's DEPTH
 * difference (z of left vs right shoulder) relative to the shoulder
 * width estimates in-plane rotation. When one shoulder is meaningfully
 * closer to the camera than the other, the torso is rotated.
 *
 * APPROXIMATION AND AMBIGUITY (documented honestly):
 * - This is an approximate GEOMETRIC orientation observation derived
 *   from model-estimated depth (a single camera cannot directly measure
 *   3D orientation). It is NOT a precise anatomical rotation
 *   measurement.
 * - The estimate is AMBIGUOUS: shoulder-line depth difference cannot
 *   distinguish (a) torso rotation about the vertical axis from
 *   (b) lateral torso lean combined with protraction/retraction, nor
 *   from (c) genuine shoulder-depth asymmetry. Different torso
 *   orientations can produce similar shoulder-depth differences.
 * - The arcsin model assumes the shoulder line behaves as a rigid
 *   segment rotating in the horizontal plane — an idealisation.
 * Consumers must treat the output as an observable hint ("the torso
 * appears rotated"), never a rotation value to act on.
 */
export function observeBodyOrientation(
  worldLandmarks: WorldLandmark[] | null,
  options: {
    visibilityThreshold?: number;
    /** Same-observation image landmarks for the conservative fallback. */
    imageLandmarks?: ReadonlyArray<{ x: number; y: number; visibility?: number }> | null;
  } = {},
): OrientationObservation {
  const threshold = options.visibilityThreshold ?? DEFAULT_WORLD_VISIBILITY_THRESHOLD;
  if (!worldLandmarks || worldLandmarks.length < 25) {
    return { rotationDeg: null, id: 'unavailable' };
  }
  const ls = worldLandmarks[POSE_LANDMARKS.leftShoulder];
  const rs = worldLandmarks[POSE_LANDMARKS.rightShoulder];
  const lh = worldLandmarks[POSE_LANDMARKS.leftHip];
  const rh = worldLandmarks[POSE_LANDMARKS.rightHip];
  if (!ls || !rs || !lh || !rh) {
    return { rotationDeg: null, id: 'unavailable' };
  }
  // Reliability gate (same as computeShoulderAngle3d).
  const gates: Array<[WorldLandmark, number]> = [
    [ls, POSE_LANDMARKS.leftShoulder],
    [rs, POSE_LANDMARKS.rightShoulder],
    [lh, POSE_LANDMARKS.leftHip],
    [rh, POSE_LANDMARKS.rightHip],
  ];
  for (const [lm, idx] of gates) {
    if (!Number.isFinite(lm.x) || !Number.isFinite(lm.y) || !Number.isFinite(lm.z)) {
      return { rotationDeg: null, id: 'unavailable' };
    }
    const vis = imageVisibilityFallback(lm, options.imageLandmarks?.[idx]);
    if (vis === undefined || !Number.isFinite(vis) || vis < threshold) {
      return { rotationDeg: null, id: 'unavailable' };
    }
  }

  // Shoulder-line depth difference normalised by shoulder width.
  const shoulderWidth = Math.hypot(
    rs.x - ls.x,
    rs.y - ls.y,
    rs.z - ls.z,
  );
  if (shoulderWidth < 1e-9) {
    return { rotationDeg: null, id: 'unavailable' };
  }
  const depthDifference = rs.z - ls.z; // metres (z toward camera in MediaPipe world space)
  // sin(rotation) ≈ depth difference / shoulder width for small angles;
  // the full arcsin handles larger rotations.
  const ratio = Math.min(1, Math.max(-1, depthDifference / shoulderWidth));
  const rotationDeg = (Math.asin(ratio) * 180) / Math.PI;

  return {
    rotationDeg,
    id: Math.abs(rotationDeg) > 15 ? 'rotated' : 'facing-camera',
  };
}

/**
 * Experimental 2D-vs-3D comparison snapshot for diagnostics: both
 * angles, their difference, and availability. Track BOTH over a
 * stationary segment to compare stability (the diagnostics page
 * computes the σ of each and their difference series).
 */
export interface AngleComparison2d3d {
  angle2dDeg: number | null;
  angle3dDeg: number | null;
  /** 3D minus 2D (deg); null when either is unavailable. */
  differenceDeg: number | null;
  /** True when BOTH estimates are available this frame. */
  bothAvailable: boolean;
}

export function compareAngles2d3d(
  angle2dDeg: number | null,
  angle3dDeg: number | null,
): AngleComparison2d3d {
  const bothAvailable =
    angle2dDeg !== null &&
    angle3dDeg !== null &&
    Number.isFinite(angle2dDeg) &&
    Number.isFinite(angle3dDeg);
  return {
    angle2dDeg,
    angle3dDeg,
    differenceDeg: bothAvailable ? angle3dDeg! - angle2dDeg! : null,
    bothAvailable,
  };
}
