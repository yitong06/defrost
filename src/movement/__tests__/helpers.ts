/**
 * Synthetic landmark helpers for unit tests. All values are fabricated for
 * testing mathematical correctness only — never real patient observations.
 */

import { Landmark, POSE_LANDMARKS, requiredLandmarksFor, ShoulderSide } from '../types';

export function makeLandmark(x: number, y: number, visibility = 1.0): Landmark {
  return { x, y, z: 0, visibility };
}

/** Build a 33-slot landmark array with only the required triple filled in. */
export function makePose(
  side: ShoulderSide,
  shoulder: Landmark,
  elbow: Landmark,
  hip: Landmark,
): Landmark[] {
  const lm: Landmark[] = new Array(33).fill(null).map(() => makeLandmark(0.5, 0.5, 0));
  lm[POSE_LANDMARKS.leftShoulder] = side === 'left' ? shoulder : makeLandmark(0.5, 0.3);
  lm[POSE_LANDMARKS.rightShoulder] = side === 'right' ? shoulder : makeLandmark(0.5, 0.3);
  lm[POSE_LANDMARKS.leftElbow] = side === 'left' ? elbow : makeLandmark(0.5, 0.4);
  lm[POSE_LANDMARKS.rightElbow] = side === 'right' ? elbow : makeLandmark(0.5, 0.4);
  lm[POSE_LANDMARKS.leftHip] = side === 'left' ? hip : makeLandmark(0.5, 0.7);
  lm[POSE_LANDMARKS.rightHip] = side === 'right' ? hip : makeLandmark(0.5, 0.7);
  return lm;
}

/** All-landmarks-visible baseline pose with the arm straight down (0 deg). */
export function armDownPose(side: ShoulderSide): Landmark[] {
  const [s, e, h] = requiredLandmarksFor(side);
  void s; void h;
  return makePose(
    side,
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5, e === 13 ? 0.45 : 0.45),
    makeLandmark(0.5, 0.7),
  );
}

/** Arm horizontal (elbow level with shoulder): 90 degrees from torso-down. */
export function armHorizontalPose(side: ShoulderSide, direction: 'left' | 'right'): Landmark[] {
  const dx = direction === 'left' ? -0.2 : 0.2;
  return makePose(
    side,
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5 + dx, 0.3),
    makeLandmark(0.5, 0.7),
  );
}

/** Arm straight up overhead: 180 degrees from torso-down. */
export function armUpPose(side: ShoulderSide): Landmark[] {
  return makePose(
    side,
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5, 0.1),
    makeLandmark(0.5, 0.7),
  );
}

/** Landmarks at a specified visibility score. */
export function withVisibility(landmarks: Landmark[], visibility: number): Landmark[] {
  return landmarks.map((l) => ({ ...l, visibility }));
}
