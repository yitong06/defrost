import { describe, expect, it } from 'vitest';

import {
  AngleSmoother,
  computeShoulderAngle,
  extractLandmarkTriple,
  measureShoulderAngle,
} from '../shoulderAngle';
import { Landmark, POSE_LANDMARKS } from '../types';
import {
  armDownPose,
  armHorizontalPose,
  armUpPose,
  makeLandmark,
  makePose,
} from './helpers';

describe('extractLandmarkTriple', () => {
  it('returns the triple for the left side', () => {
    const pose = armDownPose('left');
    const triple = extractLandmarkTriple(pose, 'left')!;
    expect(triple.shoulder).toBe(pose[POSE_LANDMARKS.leftShoulder]);
    expect(triple.elbow).toBe(pose[POSE_LANDMARKS.leftElbow]);
    expect(triple.hip).toBe(pose[POSE_LANDMARKS.leftHip]);
  });

  it('returns the triple for the right side', () => {
    const pose = armDownPose('right');
    const triple = extractLandmarkTriple(pose, 'right')!;
    expect(triple.shoulder).toBe(pose[POSE_LANDMARKS.rightShoulder]);
    expect(triple.elbow).toBe(pose[POSE_LANDMARKS.rightElbow]);
    expect(triple.hip).toBe(pose[POSE_LANDMARKS.rightHip]);
  });

  it('returns null for a short landmark array', () => {
    expect(extractLandmarkTriple([makeLandmark(0.1, 0.1)], 'left')).toBeNull();
    expect(extractLandmarkTriple([], 'right')).toBeNull();
  });
});

describe('computeShoulderAngle', () => {
  it('returns ~0° when the arm hangs straight down alongside the torso', () => {
    const triple = extractLandmarkTriple(armDownPose('left'), 'left')!;
    expect(computeShoulderAngle(triple)).toBeCloseTo(0, 1);
  });

  it('returns ~90° when the arm is horizontal (either direction)', () => {
    const left = extractLandmarkTriple(armHorizontalPose('left', 'left'), 'left')!;
    expect(computeShoulderAngle(left)).toBeCloseTo(90, 1);
    const right = extractLandmarkTriple(armHorizontalPose('right', 'right'), 'right')!;
    expect(computeShoulderAngle(right)).toBeCloseTo(90, 1);
  });

  it('returns ~180° when the arm points straight up', () => {
    const triple = extractLandmarkTriple(armUpPose('left'), 'left')!;
    expect(computeShoulderAngle(triple)).toBeCloseTo(180, 1);
  });

  it('returns a mid-range angle for a 45° pose', () => {
    // Shoulder (0.5,0.3), hip (0.5,0.7): torso-down vector (0,+0.4).
    // Elbow at 45° between down and horizontal: (0.5+0.2828, 0.3+0.2828).
    const pose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5 + 0.2828, 0.3 + 0.2828),
      makeLandmark(0.5, 0.7),
    );
    const triple = extractLandmarkTriple(pose, 'left')!;
    expect(computeShoulderAngle(triple)).toBeCloseTo(45, 1);
  });

  it('is scale-invariant: uniform coordinate scaling keeps the angle', () => {
    const base = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.7, 0.3),
      makeLandmark(0.5, 0.7),
    );
    const scaled = makePose(
      'left',
      makeLandmark(0.25, 0.15),
      makeLandmark(0.35, 0.15),
      makeLandmark(0.25, 0.35),
    );
    const baseAngle = computeShoulderAngle(extractLandmarkTriple(base, 'left')!);
    const scaledAngle = computeShoulderAngle(
      extractLandmarkTriple(scaled, 'left')!,
    );
    expect(scaledAngle).not.toBeNull();
    expect(baseAngle).not.toBeNull();
    expect(scaledAngle!).toBeCloseTo(baseAngle!, 5);
  });

  it('returns null for degenerate zero-length vectors', () => {
    // Elbow exactly on the shoulder: shoulder→elbow vector has zero length.
    const pose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5, 0.7),
    );
    expect(computeShoulderAngle(extractLandmarkTriple(pose, 'left')!)).toBeNull();
  });

  it('returns null for non-finite coordinates', () => {
    const pose = makePose(
      'left',
      makeLandmark(Number.NaN, 0.3),
      makeLandmark(0.5, 0.45),
      makeLandmark(0.5, 0.7),
    );
    expect(computeShoulderAngle(extractLandmarkTriple(pose, 'left')!)).toBeNull();
  });

  it('handles the mirrored front-camera view consistently', () => {
    // A left-side pose mirrored horizontally is geometrically equivalent to
    // the mirrored right-side pose: angles must be identical.
    const left = extractLandmarkTriple(armHorizontalPose('left', 'left'), 'left')!;
    const mirrored: Landmark[] = armHorizontalPose('right', 'right').map((l) => ({
      ...l,
      x: 1 - l.x,
    }));
    const right = extractLandmarkTriple(mirrored, 'right')!;
    const leftAngle = computeShoulderAngle(left);
    const rightAngle = computeShoulderAngle(right);
    expect(leftAngle).not.toBeNull();
    expect(rightAngle).not.toBeNull();
    expect(rightAngle!).toBeCloseTo(leftAngle!, 1);
  });
});

describe('AngleSmoother', () => {
  it('averages within the window and converges to a stable value', () => {
    const s = new AngleSmoother(5);
    for (let i = 0; i < 20; i++) s.push(90);
    expect(s.push(90)).toBeCloseTo(90, 6);
  });

  it('damps a single noisy spike', () => {
    const s = new AngleSmoother(5);
    for (let i = 0; i < 10; i++) s.push(45);
    const smoothed = s.push(180); // one-frame spike
    expect(smoothed).toBeGreaterThan(45);
    expect(smoothed).toBeLessThan(90);
  });

  it('reset clears history so no stale values leak', () => {
    const s = new AngleSmoother(5);
    for (let i = 0; i < 10; i++) s.push(120);
    s.reset();
    expect(s.isPrimed).toBe(false);
    expect(s.push(60)).toBe(60);
  });
});

describe('measureShoulderAngle', () => {
  it('wraps a valid measurement with estimate labelling and timestamp', () => {
    const m = measureShoulderAngle(armHorizontalPose('left', 'left'), 'left', 1000);
    expect(m).not.toBeNull();
    expect(m!.valueDeg).toBeCloseTo(90, 1);
    expect(m!.isEstimate).toBe(true);
    expect(m!.timestamp).toBe(1000);
  });

  it('returns null when landmarks are missing', () => {
    expect(measureShoulderAngle([makeLandmark(0, 0)], 'left', 1000)).toBeNull();
  });
});
