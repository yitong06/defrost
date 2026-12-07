// Regression tests for standard exercise shoulder mirroring.
//
// The default demonstration clip records the RIGHT anatomical shoulder
// (verified from its precomputed landmark sequence: the right wrist and
// elbow carry the swing while the left arm stays still). When a patient
// practises on the opposite shoulder:
//   - the demo clip and library thumbnail are CSS-mirrored (display only),
//   - the standard ghost sequence is mirrored in memory (x → 1 - x, no
//     landmark identity swapping),
//   - personal references are never mirrored.
import { describe, expect, it, vi } from 'vitest';
import { shouldMirrorDemoVideo, DEFAULT_DEMO_VIDEO, flipPointsX } from '../CameraScreen';
import {
  mirrorLandmarks,
  mirrorStandardSequence,
} from '../../movement/shoulderMirroring';
import {
  readActiveExerciseChoice,
  writeActiveExerciseChoice,
  ACTIVE_EXERCISE_STORAGE_KEY,
} from '../../services/standardExercises';
import type { Landmark, MovementReferenceSequence } from '../../movement/types';

// Node test environment has no localStorage: minimal stub, the same way
// services/__tests__/standardExercises.test.ts does.
const localStorageStore = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => localStorageStore.get(key) ?? null,
  setItem: (key: string, value: string) => void localStorageStore.set(key, value),
  removeItem: (key: string) => void localStorageStore.delete(key),
});

function makeLandmark(x: number, y = 0.5): Landmark {
  return { x, y, z: 0, visibility: 1 };
}

function makeSequence(side: 'left' | 'right'): MovementReferenceSequence {
  const frames = [0, 1, 2].map((i) => ({
    elapsedMs: i * 100,
    landmarks: [makeLandmark(0.2), makeLandmark(0.8), makeLandmark(0.6)],
    angleDeg: 90,
  }));
  return {
    version: 1,
    patientId: 'standard',
    exerciseId: 'pendulum-swing',
    shoulderSide: side,
    recordedAt: 0,
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 200,
    frames,
    maxAngleDeg: 120,
    baselineAngle: 80,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: true },
  };
}

describe('shouldMirrorDemoVideo (standard exercise demo mirroring)', () => {
  it('keeps the original clip when the session matches the demonstrated side', () => {
    expect(shouldMirrorDemoVideo('right')).toBe(false);
  });

  it('mirrors the clip when the session works the opposite shoulder', () => {
    expect(shouldMirrorDemoVideo('left')).toBe(true);
  });

  it('mirroring is a pure display decision derived from the session side', () => {
    expect(shouldMirrorDemoVideo('left')).toBe(true);
    expect(shouldMirrorDemoVideo('left')).toBe(true);
    expect(shouldMirrorDemoVideo('right')).toBe(false);
    expect(shouldMirrorDemoVideo('right')).toBe(false);
  });

  it('the default demo clip path is unchanged (registry convention)', () => {
    expect(DEFAULT_DEMO_VIDEO).toBe('/exercises/pendulum-swing.mp4');
  });
});

describe('mirrorLandmarks / mirrorStandardSequence (ghost display flip)', () => {
  it('reflects every landmark x (x → 1 - x) without touching identity', () => {
    const flipped = mirrorLandmarks([makeLandmark(0.2), makeLandmark(0.75)]);
    // Same order/count (identity preserved), x reflected, y untouched.
    expect(flipped).toHaveLength(2);
    expect(flipped[0]!.x).toBeCloseTo(0.8);
    expect(flipped[1]!.x).toBeCloseTo(0.25);
    expect(flipped[0]!.y).toBe(0.5);
  });

  it('mirroring twice is the identity (no double-flip accumulation)', () => {
    const original = [makeLandmark(0.2), makeLandmark(0.75)];
    const twice = mirrorLandmarks(mirrorLandmarks(original));
    expect(twice[0]!.x).toBeCloseTo(original[0]!.x);
    expect(twice[1]!.x).toBeCloseTo(original[1]!.x);
  });

  it('mirrors every frame of a standard sequence and retags its side', () => {
    const seq = makeSequence('right');
    const mirrored = mirrorStandardSequence(seq, 'left');
    expect(mirrored.shoulderSide).toBe('left');
    expect(mirrored.frames).toHaveLength(seq.frames.length);
    mirrored.frames.forEach((frame, i) => {
      const src = seq.frames[i]!;
      frame.landmarks.forEach((l, j) => {
        expect(l.x).toBeCloseTo(1 - src.landmarks[j]!.x);
      });
    });
    // Non-landmark fields are untouched (angles, timing, approval).
    expect(mirrored.frames[0]!.angleDeg).toBe(seq.frames[0]!.angleDeg);
    expect(mirrored.exerciseId).toBe(seq.exerciseId);
    expect(mirrored.reportedApproval).toEqual(seq.reportedApproval);
  });

  it('does NOT modify the original sequence object (pure transformation)', () => {
    const seq = makeSequence('right');
    const snapshot = JSON.stringify(seq);
    mirrorStandardSequence(seq, 'left');
    expect(JSON.stringify(seq)).toBe(snapshot);
  });
});

describe('active exercise choice persistence (practice side)', () => {
  it('round-trips the patient-chosen practice side', () => {
    writeActiveExerciseChoice({
      kind: 'standard',
      exerciseId: 'pendulum-swing',
      name: 'Pendulum swing',
      shoulderSide: 'left',
    });
    expect(readActiveExerciseChoice()).toEqual({
      kind: 'standard',
      exerciseId: 'pendulum-swing',
      name: 'Pendulum swing',
      shoulderSide: 'left',
    });
  });

  it('accepts legacy choices without a side (clip side fallback)', () => {
    localStorage.setItem(
      ACTIVE_EXERCISE_STORAGE_KEY,
      JSON.stringify({ kind: 'standard', exerciseId: 'pendulum-swing', name: 'Pendulum swing' }),
    );
    expect(readActiveExerciseChoice()).toEqual({
      kind: 'standard',
      exerciseId: 'pendulum-swing',
      name: 'Pendulum swing',
    });
  });

  it('drops corrupted side values instead of crashing', () => {
    localStorage.setItem(
      ACTIVE_EXERCISE_STORAGE_KEY,
      JSON.stringify({
        kind: 'standard',
        exerciseId: 'pendulum-swing',
        name: 'Pendulum swing',
        shoulderSide: 'middle',
      }),
    );
    const choice = readActiveExerciseChoice();
    expect(choice?.kind).toBe('standard');
    if (choice?.kind === 'standard') {
      expect(choice.shoulderSide).toBeUndefined();
    }
  });

  it('cleans up after itself', () => {
    writeActiveExerciseChoice(null);
    expect(localStorage.getItem(ACTIVE_EXERCISE_STORAGE_KEY)).toBeNull();
  });
});

describe('flipPointsX (personal video ghost display-follow)', () => {
  // The ghost canvas points flip when the personal video is mirrored, so
  // the reference movement renders in the same orientation as the video.
  it('reflects canvas x around the canvas centre (display flip)', () => {
    const flipped = flipPointsX(
      [
        { x: 100, y: 200 },
        { x: 360, y: 210 },
      ],
      720,
    );
    expect(flipped[0]!.x).toBe(620); // 720 - 100
    expect(flipped[1]!.x).toBe(360); // 720 - 360 (centre point fixed)
    expect(flipped[0]!.y).toBe(200); // y untouched
  });

  it('flipping twice restores the input (no double mirroring)', () => {
    const points = [
      { x: 30, y: 40 },
      { x: 500, y: 60 },
    ];
    const twice = flipPointsX(flipPointsX(points, 640), 640);
    expect(twice[0]!.x).toBe(30);
    expect(twice[1]!.x).toBe(500);
  });

  it('is a pure transformation (input array not mutated)', () => {
    const points = [{ x: 10, y: 20 }];
    flipPointsX(points, 300);
    expect(points[0]!.x).toBe(10);
  });

  it('preserves extra point fields (generic points, not just x/y)', () => {
    const points: Array<{ x: number; y: number; id: string }> = [
      { x: 5, y: 6, id: 'hip' },
    ];
    const flipped = flipPointsX(points, 100);
    expect(flipped[0]!.id).toBe('hip');
    expect(flipped[0]!.x).toBe(95);
  });
});
