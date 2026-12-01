/**
 * Estimated shoulder angle calculation (Member 1).
 *
 * Method: angle between the shoulder→elbow vector and the shoulder→hip
 * vector, computed in 2D normalised image coordinates. This is an estimate
 * from a single camera view, not a clinical goniometer measurement.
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

/**
 * Raw (unsmoothed) estimated shoulder angle in degrees.
 * Returns null when the inputs cannot produce a meaningful angle:
 * missing landmarks, degenerate (zero-length) vectors or non-finite values.
 */
export function computeShoulderAngle(triple: LandmarkTriple): number | null {
  const { shoulder, elbow, hip } = triple;

  const coords = [shoulder, elbow, hip].map((l) => [l.x, l.y]);
  if (coords.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
    return null;
  }

  // Shoulder→elbow and shoulder→hip vectors in image space.
  // Image y grows downward, which flips the sign of the cross product but
  // leaves the unsigned angle unchanged.
  const ux = elbow.x - shoulder.x;
  const uy = elbow.y - shoulder.y;
  const vx = hip.x - shoulder.x;
  const vy = hip.y - shoulder.y;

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
 * Lightweight exponential moving average smoother.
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
 * Full per-frame angle pipeline: extract, validate visibility implicitly via
 * the caller, compute and wrap. Angles are only produced when all three
 * landmarks exist; visibility thresholds are applied by the caller in
 * landmarkVisibility.ts so this module stays purely mathematical.
 */
export function measureShoulderAngle(
  landmarks: Landmark[],
  side: ShoulderSide,
  timestamp: number,
): AngleMeasurement | null {
  const triple = extractLandmarkTriple(landmarks, side);
  if (!triple) return null;
  const value = computeShoulderAngle(triple);
  if (value === null) return null;
  return { valueDeg: value, isEstimate: true, timestamp };
}
