/**
 * Live skeleton rendering on HTML Canvas (Member 1).
 *
 * Draws the MediaPipe pose landmarks and bones. Mirrors the front-camera
 * image correctly: when the video element is CSS-mirrored (standard for
 * selfie cameras), the skeleton must be mirrored the same way or it will
 * not line up with the patient.
 */

import { Landmark, landmarkVisibilityScore, POSE_LANDMARKS } from './types';

export interface SkeletonRenderOptions {
  /** Mirror horizontally (front/selfie camera displays). */
  mirrored: boolean;
  lineColor: string;
  jointColor: string;
  lineWidth: number;
  jointRadius: number;
}

export const DEFAULT_SKELETON_OPTIONS: SkeletonRenderOptions = {
  mirrored: true,
  lineColor: 'rgba(80, 220, 255, 0.9)',
  jointColor: 'rgba(255, 255, 255, 0.95)',
  lineWidth: 3,
  jointRadius: 5,
};

/** Bone connections between landmark indices (upper-body relevant subset). */
const BONES: Array<[number, number]> = [
  // Torso
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.rightShoulder],
  [POSE_LANDMARKS.leftHip, POSE_LANDMARKS.rightHip],
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.leftHip],
  [POSE_LANDMARKS.rightShoulder, POSE_LANDMARKS.rightHip],
  // Left arm
  [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.leftElbow],
  [POSE_LANDMARKS.leftElbow, POSE_LANDMARKS.leftWrist],
  // Right arm
  [POSE_LANDMARKS.rightShoulder, POSE_LANDMARKS.rightElbow],
  [POSE_LANDMARKS.rightElbow, POSE_LANDMARKS.rightWrist],
];

/** Map a normalised landmark coordinate to canvas pixels. */
export function toCanvasPoint(
  landmark: Landmark,
  canvasWidth: number,
  canvasHeight: number,
  mirrored: boolean,
): { x: number; y: number } {
  const xNorm = mirrored ? 1 - landmark.x : landmark.x;
  return {
    x: xNorm * canvasWidth,
    y: landmark.y * canvasHeight,
  };
}

/**
 * Layout contract for the camera screen (Member 1 → Member 2):
 *
 * The video element and the canvas overlay must show the SAME image area.
 * The two supported layouts:
 *
 * 1. ASPECT-PRESERVING (recommended, used by the sandbox): the display box
 *    takes the video's native aspect ratio, so a normalised landmark
 *    (x,y) maps to the full canvas: `(x*canvasW, y*canvasH)`.
 *
 * 2. COVER-CROPPED (optional): the video fills a fixed box via
 *    `object-fit: cover` and is cropped. In that case the canvas must NOT
 *    be the display box — the visible image area must be computed first
 *    (letterbox/crop offsets) and the canvas sized to that visible area.
 *
 * In both cases the canvas BACKING STORE should be
 * `displaySize × devicePixelRatio` for crisp lines, and the transform
 * functions in this module already handle video→canvas scaling and
 * mirroring uniformly for the live skeleton AND the ghost overlay.
 */

/**
 * Draw a full skeleton overlay. Landmarks with visibility below the
 * threshold are skipped so the skeleton does not draw hallucinated joints.
 */
export function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: Landmark[] | null | undefined,
  options: Partial<SkeletonRenderOptions> = {},
  visibilityThreshold = 0.5,
): void {
  if (!landmarks || landmarks.length === 0) return;
  const opt: SkeletonRenderOptions = {
    ...DEFAULT_SKELETON_OPTIONS,
    ...options,
  };
  const { width, height } = ctx.canvas;

  // Same normalisation as the visibility gate: missing/non-finite
  // visibility means the landmark is unreliable and is not drawn.
  const visible = (lm: Landmark | undefined) =>
    landmarkVisibilityScore(lm) >= visibilityThreshold;

  ctx.strokeStyle = opt.lineColor;
  ctx.lineWidth = opt.lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of BONES) {
    const la = landmarks[a] as Landmark | undefined;
    const lb = landmarks[b] as Landmark | undefined;
    if (!la || !lb || !visible(la) || !visible(lb)) continue;
    const pa = toCanvasPoint(la, width, height, opt.mirrored);
    const pb = toCanvasPoint(lb, width, height, opt.mirrored);
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
  }
  ctx.stroke();

  ctx.fillStyle = opt.jointColor;
  for (const lm of landmarks) {
    if (!visible(lm)) continue;
    const p = toCanvasPoint(lm, width, height, opt.mirrored);
    ctx.beginPath();
    ctx.arc(p.x, p.y, opt.jointRadius, 0, Math.PI * 2);
    ctx.fill();
  }
}
