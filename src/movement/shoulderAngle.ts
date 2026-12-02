/**
 * Estimated shoulder angle calculation (Member 1).
 *
 * Method: angle between the shoulder→elbow vector and the shoulder→hip
 * vector, computed in 2D coordinates. This is an estimate from a single
 * camera view, not a clinical goniometer measurement.
 *
 * MediaPipe returns coordinates normalised to [0,1] independently per axis,
 * so computing angles directly on normalised values distorts geometry
 * whenever the video is not square (a true 45° pose in a 720×1280 portrait
 * frame reads as ~60°). Passing the actual video dimensions scales the
 * coordinates into a common pixel space and keeps angles correct across
 * aspect ratios and orientations.
 */

import {
  AngleMeasurement,
  Landmark,
  POSE_LANDMARKS,
  ShoulderSide,
} from './types';

export interface LandmarkTriple {
  shoulder: Landmark;
  elbow: Landmark;
  hip: Landmark;
}

/** Extract the shoulder/elbow/hip landmarks for the affected side. */
export function extractLandmarkTriple(
  landmarks: Landmark[],
  side: ShoulderSide,
): LandmarkTriple | null {
  const idx =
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

  const shoulder = landmarks[idx.shoulder];
  const elbow = landmarks[idx.elbow];
  const hip = landmarks[idx.hip];
  if (!shoulder || !elbow || !hip) return null;
  return { shoulder, elbow, hip };
}

type DimensionCheck = 'none' | 'valid' | 'invalid';

/**
 * Video dimensions may be omitted (square-normalised fallback for tests),
 * but when supplied they must be finite, positive and both present.
 */
function checkDimensions(
  videoWidth: number | undefined,
  videoHeight: number | undefined,
): DimensionCheck {
  if (videoWidth === undefined && videoHeight === undefined) return 'none';
  if (videoWidth === undefined || videoHeight === undefined) return 'invalid';
  if (!Number.isFinite(videoWidth) || !Number.isFinite(videoHeight)) {
    return 'invalid';
  }
  if (videoWidth <= 0 || videoHeight <= 0) return 'invalid';
  return 'valid';
}

/**
 * Raw (unsmoothed) estimated shoulder angle in degrees.
 *
 * @param videoWidth  Native video width in pixels; scales the x axis.
 * @param videoHeight Native video height in pixels; scales the y axis.
 *
 * Returns null when the inputs cannot produce a meaningful angle: missing
 * landmarks, degenerate (zero-length) vectors, non-finite values, or
 * supplied-but-invalid video dimensions.
 */
export function computeShoulderAngle(
  triple: LandmarkTriple,
  videoWidth?: number,
  videoHeight?: number,
): number | null {
  const { shoulder, elbow, hip } = triple;

  const coords = [shoulder, elbow, hip].map((l) => [l.x, l.y]);
  if (coords.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
    return null;
  }

  const dims = checkDimensions(videoWidth, videoHeight);
  if (dims === 'invalid') return null;
  const sx = dims === 'valid' ? videoWidth! : 1;
  const sy = dims === 'valid' ? videoHeight! : 1;

  // Shoulder→elbow and shoulder→hip vectors in scaled (pixel) space.
  // Image y grows downward, which flips the sign of the cross product but
  // leaves the unsigned angle unchanged.
  const ux = (elbow.x - shoulder.x) * sx;
  const uy = (elbow.y - shoulder.y) * sy;
  const vx = (hip.x - shoulder.x) * sx;
  const vy = (hip.y - shoulder.y) * sy;

  const uLen = Math.hypot(ux, uy);
  const vLen = Math.hypot(vx, vy);
  if (uLen < 1e-9 || vLen < 1e-9) return null; // degenerate vectors

  // Clamp before acos: floating-point drift can push the ratio outside [-1,1].
  const ratio = (ux * vx + uy * vy) / (uLen * vLen);
  const clamped = Math.min(1, Math.max(-1, ratio));
  const angleRad = Math.acos(clamped);

  return (angleRad * 180) / Math.PI;
}

/**
 * Lightweight moving-average smoother.
 * Produces stable readings from fluctuating per-frame estimates.
 */
export class AngleSmoother {
  private readonly window: number;
  private history: number[] = [];

  constructor(window = 5) {
    this.window = Math.max(1, Math.floor(window));
  }

  push(rawAngle: number): number {
    this.history.push(rawAngle);
    if (this.history.length > this.window) this.history.shift();
    return this.history.reduce((a, b) => a + b, 0) / this.history.length;
  }

  reset(): void {
    this.history = [];
  }

  get isPrimed(): boolean {
    return this.history.length > 0;
  }
}

/**
 * Full per-frame angle pipeline: extract, compute and wrap. Visibility
 * thresholds are applied by the caller in landmarkVisibility.ts so this
 * module stays purely mathematical.
 */
export function measureShoulderAngle(
  landmarks: Landmark[],
  side: ShoulderSide,
  timestamp: number,
  videoWidth?: number,
  videoHeight?: number,
): AngleMeasurement | null {
  const triple = extractLandmarkTriple(landmarks, side);
  if (!triple) return null;
  const value = computeShoulderAngle(triple, videoWidth, videoHeight);
  if (value === null) return null;
  return { valueDeg: value, isEstimate: true, timestamp };
}
