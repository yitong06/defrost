import { describe, expect, it } from 'vitest';

import { checkLandmarkVisibility } from '../landmarkVisibility';
import { drawSkeleton } from '../skeletonRenderer';
import {
  computeShoulderAngle,
  extractLandmarkTriple,
  measureShoulderAngle,
} from '../shoulderAngle';
import { landmarkVisibilityScore } from '../types';
import { armDownPose, makeLandmark, makePose } from './helpers';

describe('aspect ratio and coordinate scaling', () => {
  // A geometrically true 45° pose expressed in normalised coordinates:
  // shoulder (0.5,0.3), hip (0.5,0.7), elbow offset 1:1 in PIXEL space.
  // On a 720x1280 portrait frame, 1 pixel-x = 1/720, 1 pixel-y = 1/1280,
  // so equal pixel offsets need x-offset = y-offset * (1280/720) in
  // normalised units.
  const W = 720;
  const H = 1280;
  const dyNorm = 0.2; // 256px down the torso
  const dxNorm = 0.2 * (H / W); // 256px across → same pixel length

  it('computes a true 45° angle on a portrait (720×1280) frame', () => {
    const pose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5 + dxNorm, 0.3 + dyNorm),
      makeLandmark(0.5, 0.3 + 2 * dyNorm),
    );
    const triple = extractLandmarkTriple(pose, 'left')!;
    expect(computeShoulderAngle(triple, W, H)).toBeCloseTo(45, 1);
  });

  it('without dimensions the same pose is distorted (regression guard)', () => {
    const pose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5 + dxNorm, 0.3 + dyNorm),
      makeLandmark(0.5, 0.3 + 2 * dyNorm),
    );
    const triple = extractLandmarkTriple(pose, 'left')!;
    // Normalised-space math sees a different angle (~63°): proves that
    // passing dimensions actually changes the result on non-square frames.
    const unscaled = computeShoulderAngle(triple);
    expect(unscaled).not.toBeCloseTo(45, 1);
  });

  it('gives the same angle for the mirrored landscape orientation (1280×720)', () => {
    // The same physical pose, camera rotated: the pixel-space geometry is
    // identical, so the angle must match the portrait computation.
    const portraitPose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5 + dxNorm, 0.3 + dyNorm),
      makeLandmark(0.5, 0.3 + 2 * dyNorm),
    );
    // Landscape normalised coords: x-scale 1280, y-scale 720.
    const dyL = 0.2 * (720 / 1280) / (720 / 1280); // placeholder, rebuilt below
    void dyL;
    // Build the landscape pose directly in pixel terms:
    // shoulder (384,192) → elbow (640,448) → hip (384,704) on 1280×720.
    const toNorm = (px: number, w: number) => px / w;
    const landscapePose = makePose(
      'left',
      makeLandmark(toNorm(384, 1280), toNorm(192, 720)),
      makeLandmark(toNorm(640, 1280), toNorm(448, 720)),
      makeLandmark(toNorm(384, 1280), toNorm(704, 720)),
    );
    const portraitAngle = computeShoulderAngle(
      extractLandmarkTriple(portraitPose, 'left')!,
      W,
      H,
    );
    const landscapeAngle = computeShoulderAngle(
      extractLandmarkTriple(landscapePose, 'left')!,
      1280,
      720,
    );
    expect(landscapeAngle).not.toBeNull();
    expect(portraitAngle).not.toBeNull();
    expect(landscapeAngle!).toBeCloseTo(portraitAngle!, 1);
  });

  it('square frames: scaled and unscaled agree', () => {
    const pose = armDownPose('left');
    const triple = extractLandmarkTriple(pose, 'left')!;
    expect(computeShoulderAngle(triple, 1000, 1000)).toBeCloseTo(
      computeShoulderAngle(triple)!,
      6,
    );
  });

  it('a true 90° horizontal arm reads 90° on a portrait frame', () => {
    // Torso straight down; arm horizontal in pixel space (dx pixels = 256).
    const pose = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5 + 256 / W, 0.3), // 256px across
      makeLandmark(0.5, 0.3 + 256 / H * 2), // 512px down
    );
    const triple = extractLandmarkTriple(pose, 'left')!;
    expect(computeShoulderAngle(triple, W, H)).toBeCloseTo(90, 1);
  });
});

describe('invalid video dimensions', () => {
  const goodPose = makePose(
    'left',
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5, 0.45),
    makeLandmark(0.5, 0.7),
  );
  const triple = () => extractLandmarkTriple(goodPose, 'left')!;

  it('returns null for zero width', () => {
    expect(computeShoulderAngle(triple(), 0, 720)).toBeNull();
  });

  it('returns null for zero height', () => {
    expect(computeShoulderAngle(triple(), 720, 0)).toBeNull();
  });

  it('returns null for negative dimensions', () => {
    expect(computeShoulderAngle(triple(), -720, 1280)).toBeNull();
  });

  it('returns null for non-finite dimensions', () => {
    expect(computeShoulderAngle(triple(), Number.NaN, 1280)).toBeNull();
    expect(computeShoulderAngle(triple(), 720, Infinity)).toBeNull();
  });

  it('returns null when only one dimension is supplied', () => {
    expect(computeShoulderAngle(triple(), 720, undefined)).toBeNull();
    expect(computeShoulderAngle(triple(), undefined, 1280)).toBeNull();
  });

  it('measureShoulderAngle propagates null on invalid dimensions', () => {
    const m = measureShoulderAngle(goodPose, 'left', 1000, 0, 720);
    expect(m).toBeNull();
  });
});

describe('landmarkVisibilityScore consistency (gate vs renderer)', () => {
  it('treats missing landmark as score 0', () => {
    expect(landmarkVisibilityScore(undefined)).toBe(0);
  });

  it('treats undefined visibility as score 0', () => {
    const lm = makeLandmark(0.5, 0.5, 1.0);
    (lm as Partial<typeof lm>).visibility = undefined;
    expect(landmarkVisibilityScore(lm)).toBe(0);
  });

  it('treats non-finite visibility as score 0', () => {
    expect(landmarkVisibilityScore(makeLandmark(0.5, 0.5, Number.NaN))).toBe(0);
    expect(landmarkVisibilityScore(makeLandmark(0.5, 0.5, Infinity))).toBe(0);
  });

  it('passes through valid visibility scores', () => {
    expect(landmarkVisibilityScore(makeLandmark(0.5, 0.5, 0.7))).toBeCloseTo(0.7, 6);
    expect(landmarkVisibilityScore(makeLandmark(0.5, 0.5, 0))).toBe(0);
  });

  it('renderer and gate agree that undefined visibility is unreliable', () => {
    // The renderer previously defaulted visibility to 1 (visible); both
    // consumers now share landmarkVisibilityScore so this pose must be
    // gated out AND not drawn.
    const pose = armDownPose('left');
    for (const lm of pose) {
      (lm as Partial<typeof lm>).visibility = undefined;
    }
    expect(checkLandmarkVisibility(pose, 'left').quality.status).toBe(
      'landmarks-not-visible',
    );
    const stub = makeCtxStub();
    drawSkeleton(stub.ctx, pose);
    expect(stub.calls.arcCalls).toBe(0);
  });
});

/** Minimal canvas 2D context stub counting arc calls. */
function makeCtxStub() {
  const calls = { arcCalls: 0, strokeCalls: 0 };
  const ctx = {
    canvas: { width: 400, height: 300 },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    stroke: () => {
      calls.strokeCalls++;
    },
    fill: () => undefined,
    arc: () => {
      calls.arcCalls++;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}
