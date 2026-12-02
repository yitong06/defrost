/**
 * Personalised ghost skeleton overlay — "Follow Yourself" (Member 1).
 *
 * Renders the patient's saved reference skeleton alongside the live
 * skeleton. The ghost is a visual comparison reference ONLY: nothing here
 * instructs or encourages the patient to increase movement to match it.
 *
 * Alignment method (simple, MVP-appropriate):
 * 1. Convert both skeletons to pixel space using their OWN capture
 *    dimensions, so each keeps correct proportions.
 * 2. Normalise each to torso-relative coordinates: subtract the mid-hip
 *    position and divide by the patient's own shoulder-to-hip length.
 *    This is translation-invariant (patient can stand anywhere in frame)
 *    and scale-invariant (can stand closer or further), while PRESERVING
 *    the arm movement differences we want to observe.
 * 3. Re-anchor the normalised ghost to the live skeleton's mid-hip and
 *    torso length, so both skeletons are drawn on the same footing.
 *
 * No Dynamic Time Warping, similarity scoring or motion synchronisation.
 */

import {
  Landmark,
  landmarkVisibilityScore,
  POSE_LANDMARKS,
  ReferencePoseRecord,
} from './types';

/** A landmark converted to pixel space. */
interface Point {
  x: number;
  y: number;
}

/** Torso-relative normalised skeleton (unit: torso lengths). */
export interface NormalisedSkeleton {
  /** Pixel offsets from the mid-hip, in torso-length units. */
  points: Point[];
  /** Mid-hip position in pixels (the anchor). */
  midHipPx: Point;
  /** Torso length in pixels (shoulder-midpoint to mid-hip). */
  torsoLengthPx: number;
}

/** Convert normalised MediaPipe coordinates to pixel space. */
function toPixels(landmarks: Landmark[], w: number, h: number): Point[] {
  return landmarks.map((l) => ({ x: l.x * w, y: l.y * h }));
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Normalise a skeleton to torso-relative coordinates.
 * Returns null when the required anchor landmarks (hips/shoulders) are
 * missing or the torso length degenerates — callers must treat that as
 * "cannot align", not as an empty skeleton.
 */
export function normaliseSkeleton(
  landmarks: Landmark[],
  videoWidth: number,
  videoHeight: number,
): NormalisedSkeleton | null {
  if (
    !Number.isFinite(videoWidth) || videoWidth <= 0 ||
    !Number.isFinite(videoHeight) || videoHeight <= 0
  ) {
    return null;
  }
  const ls = landmarks[POSE_LANDMARKS.leftShoulder];
  const rs = landmarks[POSE_LANDMARKS.rightShoulder];
  const lh = landmarks[POSE_LANDMARKS.leftHip];
  const rh = landmarks[POSE_LANDMARKS.rightHip];
  if (!ls || !rs || !lh || !rh) return null;

  const px = toPixels(landmarks, videoWidth, videoHeight);
  const lHip = px[POSE_LANDMARKS.leftHip] as Point | undefined;
  const rHip = px[POSE_LANDMARKS.rightHip] as Point | undefined;
  const lShoulder = px[POSE_LANDMARKS.leftShoulder] as Point | undefined;
  const rShoulder = px[POSE_LANDMARKS.rightShoulder] as Point | undefined;
  if (!lHip || !rHip || !lShoulder || !rShoulder) return null;

  const midHip = midpoint(lHip, rHip);
  const midShoulder = midpoint(lShoulder, rShoulder);
  const torsoLength = Math.hypot(
    midShoulder.x - midHip.x,
    midShoulder.y - midHip.y,
  );
  if (!Number.isFinite(torsoLength) || torsoLength < 1e-6) return null;

  const points = px.map((p) => ({
    x: (p.x - midHip.x) / torsoLength,
    y: (p.y - midHip.y) / torsoLength,
  }));

  return {
    points,
    midHipPx: midHip,
    torsoLengthPx: torsoLength,
  };
}

/**
 * Map a normalised skeleton onto the CURRENT live frame and transform the
 * result into CANVAS coordinates.
 *
 * Both the ghost and the live skeleton are normalised in their OWN video
 * pixel spaces (torso-relative), so alignment is resolution-independent.
 * The result is then mapped through the shared video→canvas transform:
 * normalise-by-video-dimensions → scale-by-canvas → mirror once. This is
 * the exact same mapping the live skeleton uses (see
 * normalisedToCanvasPoint in skeletonRenderer.ts), so both skeletons land
 * in the same coordinate space even when the canvas resolution differs
 * from the video resolution (devicePixelRatio, different display size).
 */
export function alignToLive(
  normalised: NormalisedSkeleton,
  liveMidHipNorm: Point,
  liveTorsoLengthNorm: number,
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  mirrored: boolean,
): Point[] {
  return normalised.points.map((p) => {
    // Ghost point in live-video normalised coordinates.
    const xNorm = (liveMidHipNorm.x + p.x * liveTorsoLengthNorm) / videoWidth;
    const yNorm = (liveMidHipNorm.y + p.y * liveTorsoLengthNorm) / videoHeight;
    // Shared transform into canvas space (mirroring applied exactly once).
    const x = (mirrored ? 1 - xNorm : xNorm) * canvasWidth;
    return { x, y: yNorm * canvasHeight };
  });
}

/**
 * Ghost overlay render options — visually distinct from the live skeleton.
 */
export interface GhostRenderOptions {
  lineColor: string;
  jointColor: string;
  lineWidth: number;
  jointRadius: number;
}

export const DEFAULT_GHOST_OPTIONS: GhostRenderOptions = {
  lineColor: 'rgba(255, 255, 255, 0.35)',
  jointColor: 'rgba(255, 255, 255, 0.30)',
  lineWidth: 2,
  jointRadius: 4,
};

/** Bone connections shared with the live skeleton renderer. */
export const GHOST_BONES: Array<[number, number]> = [
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.rightShoulder],
  [POSE_LANDMARKS.leftHip, POSE_LANDMARKS.rightHip],
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.leftHip],
  [POSE_LANDMARKS.rightShoulder, POSE_LANDMARKS.rightHip],
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.leftElbow],
  [POSE_LANDMARKS.leftElbow, POSE_LANDMARKS.leftWrist],
  [POSE_LANDMARKS.rightShoulder, POSE_LANDMARKS.rightElbow],
  [POSE_LANDMARKS.rightElbow, POSE_LANDMARKS.rightWrist],
];

/**
 * Compute the ghost skeleton's canvas points for the current frame.
 * Returns null whenever the overlay cannot be drawn safely: invalid or
 * missing reference data, unusable live anchors, or invalid dimensions.
 * Returning null is the "hide the ghost" path — it is never drawn wrong.
 */
export function computeGhostPoints(
  reference: ReferencePoseRecord | null | undefined,
  liveLandmarks: Landmark[] | null,
  liveVideoWidth: number,
  liveVideoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  mirrored: boolean,
): Point[] | null {
  if (!reference || !validateReferenceLight(reference)) return null;
  if (!liveLandmarks || liveLandmarks.length === 0) return null;
  if (
    !Number.isFinite(liveVideoWidth) || liveVideoWidth <= 0 ||
    !Number.isFinite(liveVideoHeight) || liveVideoHeight <= 0 ||
    !Number.isFinite(canvasWidth) || canvasWidth <= 0 ||
    !Number.isFinite(canvasHeight) || canvasHeight <= 0
  ) {
    return null;
  }

  // Ghost: normalise with ITS OWN capture dimensions (correct proportions).
  const ghostNorm = normaliseSkeleton(
    reference.landmarks,
    reference.videoWidth,
    reference.videoHeight,
  );
  // Live: normalise with the CURRENT frame dimensions to get anchors.
  const liveNorm = normaliseSkeleton(
    liveLandmarks,
    liveVideoWidth,
    liveVideoHeight,
  );
  if (!ghostNorm || !liveNorm) return null;

  // Re-anchor the ghost onto the live patient's position and scale. The
  // anchors stay in live-video PIXEL space; alignToLive converts to canvas
  // space using the live video dimensions, so the mapping is correct even
  // when the canvas backing store differs from the video resolution.
  return alignToLive(
    ghostNorm,
    liveNorm.midHipPx,
    liveNorm.torsoLengthPx,
    liveVideoWidth,
    liveVideoHeight,
    canvasWidth,
    canvasHeight,
    mirrored,
  );
}

function validateReferenceLight(reference: ReferencePoseRecord): boolean {
  return (
    Array.isArray(reference.landmarks) &&
    reference.landmarks.length >= 25 &&
    Number.isFinite(reference.videoWidth) &&
    reference.videoWidth > 0 &&
    Number.isFinite(reference.videoHeight) &&
    reference.videoHeight > 0
  );
}

/**
 * Draw the ghost skeleton on a canvas context. Points are canvas-space
 * (from computeGhostPoints). Bones only connect landmark pairs that both
 * exist; joints below the visibility recorded at capture time are skipped
 * so the ghost matches what was actually seen when it was recorded.
 */
export function drawGhostSkeleton(
  ctx: CanvasRenderingContext2D,
  ghostPoints: Point[] | null,
  referenceLandmarks: Landmark[] | null,
  options: Partial<GhostRenderOptions> = {},
  visibilityThreshold = 0.5,
): void {
  if (!ghostPoints || ghostPoints.length === 0) return;
  const opt: GhostRenderOptions = { ...DEFAULT_GHOST_OPTIONS, ...options };

  ctx.save();
  ctx.strokeStyle = opt.lineColor;
  ctx.fillStyle = opt.jointColor;
  ctx.lineWidth = opt.lineWidth;
  ctx.lineCap = 'round';
  ctx.setLineDash([6, 4]); // dashed: visually distinct from live skeleton

  ctx.beginPath();
  for (const [a, b] of GHOST_BONES) {
    const la = referenceLandmarks?.[a] as Landmark | undefined;
    const lb = referenceLandmarks?.[b] as Landmark | undefined;
    const pa = ghostPoints[a];
    const pb = ghostPoints[b];
    if (!pa || !pb) continue;
    // Shared normalisation: missing/undefined/NaN visibility is unreliable
    // (consistent with the live renderer and the visibility gate).
    if (
      landmarkVisibilityScore(la) < visibilityThreshold ||
      landmarkVisibilityScore(lb) < visibilityThreshold
    ) {
      continue;
    }
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  for (let i = 0; i < ghostPoints.length; i++) {
    const lm = referenceLandmarks?.[i] as Landmark | undefined;
    if (landmarkVisibilityScore(lm) < visibilityThreshold) continue;
    const p = ghostPoints[i];
    if (!p) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, opt.jointRadius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
