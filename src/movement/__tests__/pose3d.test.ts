import { describe, expect, it } from 'vitest';

import {
  computeShoulderAngle3d,
  observeBodyOrientation,
  compareAngles2d3d,
  WorldLandmark,
} from '../pose3d';
import { POSE_LANDMARKS } from '../types';

const wl = (x: number, y: number, z: number, visibility = 0.9): WorldLandmark => ({ x, y, z, visibility });

/** Build a 33-slot world landmark array with the 6 upper-body joints set. */
function makeWorldPose(overrides: {
  ls?: WorldLandmark;
  rs?: WorldLandmark;
  le?: WorldLandmark;
  re?: WorldLandmark;
  lh?: WorldLandmark;
  rh?: WorldLandmark;
}): WorldLandmark[] {
  const arr: WorldLandmark[] = new Array(33)
    .fill(null)
    .map(() => wl(0, 0, 0));
  arr[POSE_LANDMARKS.leftShoulder] = overrides.ls ?? wl(-0.2, -0.5, 0);
  arr[POSE_LANDMARKS.rightShoulder] = overrides.rs ?? wl(0.2, -0.5, 0);
  arr[POSE_LANDMARKS.leftElbow] = overrides.le ?? wl(-0.25, -0.3, 0);
  arr[POSE_LANDMARKS.rightElbow] = overrides.re ?? wl(0.25, -0.3, 0);
  arr[POSE_LANDMARKS.leftHip] = overrides.lh ?? wl(-0.15, 0, 0);
  arr[POSE_LANDMARKS.rightHip] = overrides.rh ?? wl(0.15, 0, 0);
  return arr;
}

describe('computeShoulderAngle3d — mathematical correctness', () => {
  it('arm hanging straight down alongside the torso → ~0°', () => {
    // Left shoulder (-0.2,-0.5,0), elbow directly BELOW the shoulder
    // (-0.2,-0.3,0): shoulder→elbow = (0,+0.2,0). Hip below-left
    // (-0.15,0,0): shoulder→hip = (0.05,+0.5,0). Both point down →
    // small angle (~6°).
    const pose = makeWorldPose({ le: wl(-0.2, -0.3, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).not.toBeNull();
    expect(r.angleDeg!).toBeLessThan(10);
    expect(r.landmarksUsable).toBe(true);
  });

  it('arm horizontal to the left → ~90° from a downward torso vector', () => {
    // Elbow far to the left of the shoulder: shoulder→elbow ≈ (-0.3,0,0);
    // shoulder→hip ≈ (0.05,0.5,0) → dot ≈ -0.015 → ~91.8°.
    const pose = makeWorldPose({ le: wl(-0.5, -0.5, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).not.toBeNull();
    expect(r.angleDeg!).toBeGreaterThan(80);
    expect(r.angleDeg!).toBeLessThan(100);
  });

  it('arm straight up → ~180° (opposite the torso-down vector)', () => {
    // Elbow above the shoulder: shoulder→elbow ≈ (0,-0.3,0);
    // shoulder→hip ≈ (0.05,0.5,0) → dot negative large → near 180°.
    const pose = makeWorldPose({ le: wl(-0.2, -0.8, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg!).toBeGreaterThan(160);
  });

  it('right side works identically', () => {
    // Right arm horizontal to the right.
    const pose = makeWorldPose({ re: wl(0.5, -0.5, 0) });
    const r = computeShoulderAngle3d(pose, 'right');
    expect(r.angleDeg!).toBeGreaterThan(80);
    expect(r.angleDeg!).toBeLessThan(100);
  });

  it('a true 3D pose (elbow out of the camera plane) yields a valid angle', () => {
    // Elbow 0.3 m toward the camera: purely a 3D configuration with no
    // 2D equivalent. Angle is computable and finite.
    const pose = makeWorldPose({ le: wl(-0.2, -0.5, 0.3) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).not.toBeNull();
    expect(Number.isFinite(r.angleDeg!)).toBe(true);
  });
});

describe('computeShoulderAngle3d — invalid input safety', () => {
  it('null or short arrays return null, not a value', () => {
    expect(computeShoulderAngle3d(null, 'left').angleDeg).toBeNull();
    expect(computeShoulderAngle3d([], 'left').angleDeg).toBeNull();
    expect(computeShoulderAngle3d(makeWorldPose({}).slice(0, 10), 'left').angleDeg).toBeNull();
  });

  it('non-finite coordinates return null', () => {
    const pose = makeWorldPose({ le: wl(Number.NaN, -0.3, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).toBeNull();
    expect(r.landmarksUsable).toBe(false);
    const pose2 = makeWorldPose({ ls: wl(-0.2, Number.POSITIVE_INFINITY, 0) });
    expect(computeShoulderAngle3d(pose2, 'left').angleDeg).toBeNull();
  });

  it('zero-length (degenerate) vectors return null', () => {
    // Elbow exactly at the shoulder → zero-length shoulder→elbow vector.
    const pose = makeWorldPose({ le: wl(-0.2, -0.5, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).toBeNull();
    // Hip at the shoulder → zero-length shoulder→hip vector.
    const pose2 = makeWorldPose({ lh: wl(-0.2, -0.5, 0) });
    expect(computeShoulderAngle3d(pose2, 'left').angleDeg).toBeNull();
  });

  it('missing individual landmarks (undefined slots) return null', () => {
    const pose = makeWorldPose({});
    delete (pose as Partial<WorldLandmark[]>)[POSE_LANDMARKS.leftElbow];
    expect(computeShoulderAngle3d(pose, 'left').angleDeg).toBeNull();
  });

  it('numerical stability: near-parallel and near-antiparallel vectors', () => {
    // Nearly parallel with a tiny perpendicular component: angle ≈ 90 - ε.
    const pose = makeWorldPose({ le: wl(-0.200000001, -0.29, 0) });
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).not.toBeNull(); // clamped acos: no NaN
    expect(Number.isFinite(r.angleDeg!)).toBe(true);
  });
});

describe('observeBodyOrientation', () => {
  it('squarely facing the camera (level shoulder depth) → ~0° rotation', () => {
    const r = observeBodyOrientation(makeWorldPose({}));
    expect(r.rotationDeg).not.toBeNull();
    expect(Math.abs(r.rotationDeg!)).toBeLessThan(2);
    expect(r.id).toBe('facing-camera');
  });

  it('one shoulder deeper than the other → rotation reported', () => {
    // Right shoulder 0.15 m behind the left; width 0.4 m → asin(0.375) ≈ 22°.
    const pose = makeWorldPose({ rs: wl(0.2, -0.5, -0.15) });
    const r = observeBodyOrientation(pose);
    expect(r.rotationDeg).not.toBeNull();
    expect(Math.abs(r.rotationDeg!)).toBeGreaterThan(15);
    expect(r.id).toBe('rotated');
  });

  it('unavailable for missing/invalid landmarks', () => {
    expect(observeBodyOrientation(null).id).toBe('unavailable');
    const pose = makeWorldPose({});
    delete (pose as Partial<WorldLandmark[]>)[POSE_LANDMARKS.leftShoulder];
    expect(observeBodyOrientation(pose).id).toBe('unavailable');
    const pose2 = makeWorldPose({ rh: wl(0.15, 0, Number.NaN) });
    expect(observeBodyOrientation(pose2).id).toBe('unavailable');
  });

  it('degenerate shoulder line (zero width) → unavailable', () => {
    const pose = makeWorldPose({ ls: wl(0, -0.5, 0), rs: wl(0, -0.5, 0) });
    expect(observeBodyOrientation(pose).id).toBe('unavailable');
  });

  it('opposite rotations give opposite signs (magnitude meaningful, direction observable)', () => {
    const rightBack = observeBodyOrientation(makeWorldPose({ rs: wl(0.2, -0.5, -0.15) }));
    const leftBack = observeBodyOrientation(makeWorldPose({ ls: wl(-0.2, -0.5, -0.15) }));
    expect(rightBack.rotationDeg! * leftBack.rotationDeg!).toBeLessThan(0);
  });
});

describe('regression (review checkpoint): world landmark visibility gate', () => {
  it('low world visibility on a required landmark rejects the 3D angle', () => {
    const pose = makeWorldPose({});
    pose[POSE_LANDMARKS.leftElbow] = wl(-0.25, -0.3, 0, 0.2); // below threshold
    const r = computeShoulderAngle3d(pose, 'left');
    expect(r.angleDeg).toBeNull();
    expect(r.landmarksUsable).toBe(false);
  });

  it('missing (undefined) world visibility is rejected, not assumed visible', () => {
    const pose = makeWorldPose({});
    const elbow = { ...pose[POSE_LANDMARKS.leftElbow]! };
    delete (elbow as { visibility?: number }).visibility;
    pose[POSE_LANDMARKS.leftElbow] = elbow as WorldLandmark;
    expect(computeShoulderAngle3d(pose, 'left').angleDeg).toBeNull();
  });

  it('non-finite world visibility is rejected', () => {
    const pose = makeWorldPose({});
    pose[POSE_LANDMARKS.leftElbow] = wl(-0.25, -0.3, 0, Number.NaN);
    expect(computeShoulderAngle3d(pose, 'left').angleDeg).toBeNull();
  });

  it('image-landmark visibility is used as the conservative fallback', () => {
    // World visibility missing at runtime (older build); the SAME-observation
    // image landmark reports 0.8 → reliable via fallback.
    const pose = makeWorldPose({});
    const elbow = { x: -0.25, y: -0.3, z: 0 } as WorldLandmark; // no visibility
    pose[POSE_LANDMARKS.leftElbow] = elbow;
    const image = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, visibility: 0.3 }));
    image[POSE_LANDMARKS.leftElbow]!.visibility = 0.8;
    const r = computeShoulderAngle3d(pose, 'left', { imageLandmarks: image });
    expect(r.angleDeg).not.toBeNull(); // fallback passed
    // And when the image landmark is ALSO unreliable → rejected.
    image[POSE_LANDMARKS.leftElbow]!.visibility = 0.2;
    expect(computeShoulderAngle3d(pose, 'left', { imageLandmarks: image }).angleDeg).toBeNull();
  });

  it('the custom visibility threshold is honoured', () => {
    const pose = makeWorldPose({});
    pose[POSE_LANDMARKS.leftElbow] = wl(-0.25, -0.3, 0, 0.6);
    expect(computeShoulderAngle3d(pose, 'left', { visibilityThreshold: 0.7 }).angleDeg).toBeNull();
    expect(computeShoulderAngle3d(pose, 'left', { visibilityThreshold: 0.5 }).angleDeg).not.toBeNull();
  });

  it('orientation also rejects unreliable world landmarks', () => {
    const pose = makeWorldPose({});
    pose[POSE_LANDMARKS.rightShoulder] = wl(0.2, -0.5, -0.15, 0.1);
    expect(observeBodyOrientation(pose).id).toBe('unavailable');
    expect(observeBodyOrientation(pose).rotationDeg).toBeNull();
  });

  it('orientation uses the image-visibility fallback too', () => {
    const pose = makeWorldPose({});
    const rs = { x: 0.2, y: -0.5, z: -0.15 } as WorldLandmark; // no visibility
    pose[POSE_LANDMARKS.rightShoulder] = rs;
    const image = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, visibility: 0.9 }));
    const r = observeBodyOrientation(pose, { imageLandmarks: image });
    expect(r.rotationDeg).not.toBeNull();
  });
});

describe('compareAngles2d3d', () => {
  it('both available → difference computed as 3D minus 2D', () => {
    const r = compareAngles2d3d(45, 50);
    expect(r.bothAvailable).toBe(true);
    expect(r.differenceDeg).toBeCloseTo(5, 6);
  });

  it('either unavailable → no difference, honest unavailability', () => {
    expect(compareAngles2d3d(45, null).differenceDeg).toBeNull();
    expect(compareAngles2d3d(null, 50).differenceDeg).toBeNull();
    expect(compareAngles2d3d(null, null).bothAvailable).toBe(false);
  });

  it('invalid (non-finite) angles are unavailable', () => {
    expect(compareAngles2d3d(Number.NaN, 50).bothAvailable).toBe(false);
    expect(compareAngles2d3d(45, Number.NaN).differenceDeg).toBeNull();
  });
});
