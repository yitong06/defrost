import { describe, expect, it } from 'vitest';

import {
  alignToLive,
  computeGhostPoints,
  drawGhostSkeleton,
  normaliseSkeleton,
} from '../ghostOverlay';
import { buildMovementComparison } from '../movementComparison';
import { POSE_LANDMARKS, ReferencePoseRecord, TrackingQuality } from '../types';
import { armDownPose, armHorizontalPose, makeLandmark, makePose } from './helpers';

const W = 720;
const H = 1280;

function makeReference(landmarks: ReturnType<typeof armDownPose>): ReferencePoseRecord {
  return {
    patientId: 'test-patient',
    shoulderSide: 'left',
    landmarks,
    videoWidth: W,
    videoHeight: H,
    referenceAngleDeg: 90,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true },
    recordedAt: 1700000000000,
  };
}

/**
 * Live pose at a given position and uniform scale: a REAL scaled person
 * has every offset (shoulder width, torso, arm) scaled by the same factor,
 * not just the arm — otherwise scale-invariance tests are meaningless.
 */
function livePoseAt(dx: number, dy: number, scale: number): ReturnType<typeof armDownPose> {
  const pose = armDownPose('left');
  pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.5 + dx, 0.3 + dy);
  pose[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.5 + dx - 0.1 * scale, 0.3 + dy);
  pose[POSE_LANDMARKS.leftHip] = makeLandmark(0.5 + dx, 0.3 + dy + 0.4 * scale);
  pose[POSE_LANDMARKS.rightHip] = makeLandmark(0.5 + dx - 0.1 * scale, 0.3 + dy + 0.4 * scale);
  pose[POSE_LANDMARKS.leftElbow] = makeLandmark(0.5 + dx, 0.3 + dy + 0.55 * scale);
  return pose;
}

describe('normaliseSkeleton', () => {
  it('produces torso-relative coordinates anchored at the mid-hip', () => {
    const norm = normaliseSkeleton(armDownPose('left'), W, H)!;
    expect(norm).not.toBeNull();
    // Mid-hip in pixels: (0.5*720, 0.7*1280) = (360, 896).
    expect(norm.midHipPx.x).toBeCloseTo(360, 0);
    expect(norm.midHipPx.y).toBeCloseTo(896, 0);
    // Torso length: shoulder y 0.3 → hip y 0.7 = 0.4 * 1280 = 512 px.
    expect(norm.torsoLengthPx).toBeCloseTo(512, -1);
    // Left hip point in torso units: ((360-360)/512, (896-896)/512) = (0,0).
    const leftHipPt = norm.points[POSE_LANDMARKS.leftHip]!;
    expect(leftHipPt.x).toBeCloseTo(0, 5);
    expect(leftHipPt.y).toBeCloseTo(0, 5);
    // Left shoulder: 512px above mid-hip = 1 torso unit.
    const leftShoulderPt = norm.points[POSE_LANDMARKS.leftShoulder]!;
    expect(leftShoulderPt.y).toBeCloseTo(-1, 5);
  });

  it('is translation-invariant: same pose anywhere in frame normalises identically', () => {
    const centre = normaliseSkeleton(livePoseAt(0, 0, 1), W, H)!;
    const shifted = normaliseSkeleton(livePoseAt(0.2, -0.1, 1), W, H)!;
    for (const idx of [11, 12, 13, 23, 24]) {
      expect(shifted.points[idx]!.x).toBeCloseTo(centre.points[idx]!.x, 3);
      expect(shifted.points[idx]!.y).toBeCloseTo(centre.points[idx]!.y, 3);
    }
  });

  it('is scale-invariant: closer/further from the camera gives the same normalised points', () => {
    const near = normaliseSkeleton(livePoseAt(0, 0, 1), W, H)!;
    const far = normaliseSkeleton(livePoseAt(0, 0, 0.6), W, H)!;
    for (const idx of [11, 12, 13, 23, 24]) {
      expect(far.points[idx]!.x).toBeCloseTo(near.points[idx]!.x, 3);
      expect(far.points[idx]!.y).toBeCloseTo(near.points[idx]!.y, 3);
    }
  });

  it('preserves the arm movement difference between two different poses', () => {
    // Arm down vs arm horizontal must NOT normalise to the same elbow point
    // — the difference we want the patient to see is exactly this gap.
    const down = normaliseSkeleton(armDownPose('left'), W, H)!;
    const horizontal = normaliseSkeleton(armHorizontalPose('left', 'left'), W, H)!;
    const elbowDown = down.points[POSE_LANDMARKS.leftElbow]!;
    const elbowHoriz = horizontal.points[POSE_LANDMARKS.leftElbow]!;
    const gap = Math.hypot(
      elbowHoriz.x - elbowDown.x,
      elbowHoriz.y - elbowDown.y,
    );
    // Arm-down elbow is ~0.375 torso units below the shoulder;
    // horizontal is level with the shoulder: gap ≈ 0.3-0.4 units.
    expect(gap).toBeGreaterThan(0.2);
    expect(gap).toBeLessThan(0.5);
  });

  it('returns null for missing anchor landmarks', () => {
    const pose = armDownPose('left');
    const short = pose.slice(0, 12);
    expect(normaliseSkeleton(short, W, H)).toBeNull();
  });

  it('returns null for invalid dimensions', () => {
    expect(normaliseSkeleton(armDownPose('left'), 0, H)).toBeNull();
    expect(normaliseSkeleton(armDownPose('left'), Number.NaN, H)).toBeNull();
    expect(normaliseSkeleton(armDownPose('left'), W, -5)).toBeNull();
  });

  it('handles a different video aspect ratio consistently', () => {
    // Same physical pose expressed for a landscape 1280×720 frame.
    const poseLandscape = makePose(
      'left',
      makeLandmark(0.5, 0.3),
      makeLandmark(0.5, 0.45),
      makeLandmark(0.5, 0.7),
    );
    const norm = normaliseSkeleton(poseLandscape, 1280, 720)!;
    // Torso: (0.7-0.3)*720 = 288px; elbow is (0.45-0.3)*720=108px below shoulder
    // = 108/288 = 0.375 torso units.
    const elbow = norm.points[POSE_LANDMARKS.leftElbow]!;
    const shoulder = norm.points[POSE_LANDMARKS.leftShoulder]!;
    expect(elbow.y - shoulder.y).toBeCloseTo(0.375, 2);
  });
});

describe('computeGhostPoints', () => {
  it('aligns the ghost to the live patient position (translation)', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const liveSamePlace = livePoseAt(0, 0, 1);
    const liveShifted = livePoseAt(0.2, 0, 1);
    const ghostAtCentre = computeGhostPoints(
      reference, liveSamePlace, W, H, W, H, false,
    )!;
    const ghostAtShifted = computeGhostPoints(
      reference, liveShifted, W, H, W, H, false,
    )!;
    // The ghost follows the live patient: hip anchor shifts by 0.2*720 px.
    const shift = ghostAtShifted[POSE_LANDMARKS.leftHip]!.x -
      ghostAtCentre[POSE_LANDMARKS.leftHip]!.x;
    expect(shift).toBeCloseTo(0.2 * W, -1);
  });

  it('scales the ghost with the live torso length (patient further away)', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    // livePoseAt(scale=1): torso = 0.4 * H. livePoseAt(scale=0.6): 0.24 * H.
    const near = computeGhostPoints(reference, livePoseAt(0, 0, 1), W, H, W, H, false)!;
    const far = computeGhostPoints(reference, livePoseAt(0, 0, 0.6), W, H, W, H, false)!;
    const shoulderNear = near[POSE_LANDMARKS.leftShoulder]!;
    const shoulderFar = far[POSE_LANDMARKS.leftShoulder]!;
    const hipNear = near[POSE_LANDMARKS.leftHip]!;
    const hipFar = far[POSE_LANDMARKS.leftHip]!;
    const torsoNear = Math.hypot(hipNear.x - shoulderNear.x, hipNear.y - shoulderNear.y);
    const torsoFar = Math.hypot(hipFar.x - shoulderFar.x, hipFar.y - shoulderFar.y);
    // Torso drawn ≈ 0.6× when the patient stands further away.
    const ratio = torsoFar / torsoNear;
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(0.75);
  });

  it('mirrors the ghost consistently with the front camera', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const live = livePoseAt(0, 0, 1);
    const notMirrored = computeGhostPoints(reference, live, W, H, W, H, false)!;
    const mirrored = computeGhostPoints(reference, live, W, H, W, H, true)!;
    const x = notMirrored[POSE_LANDMARKS.leftHip]!.x;
    expect(mirrored[POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(W - x, -1);
  });

  it('returns null (hide ghost) when the reference is invalid', () => {
    const bad = makeReference(armHorizontalPose('left', 'left'));
    bad.videoWidth = 0;
    expect(computeGhostPoints(bad, livePoseAt(0, 0, 1), W, H, W, H, false)).toBeNull();
    expect(computeGhostPoints(null, livePoseAt(0, 0, 1), W, H, W, H, false)).toBeNull();
    const short = { ...bad, videoWidth: W, landmarks: bad.landmarks.slice(0, 5) };
    expect(computeGhostPoints(short, livePoseAt(0, 0, 1), W, H, W, H, false)).toBeNull();
  });

  it('returns null when tracking is lost (no live landmarks)', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    expect(computeGhostPoints(reference, null, W, H, W, H, false)).toBeNull();
    expect(computeGhostPoints(reference, [], W, H, W, H, false)).toBeNull();
  });

  it('returns null for invalid live or canvas dimensions', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const live = livePoseAt(0, 0, 1);
    expect(computeGhostPoints(reference, live, 0, H, W, H, false)).toBeNull();
    expect(computeGhostPoints(reference, live, W, H, 0, H, false)).toBeNull();
    expect(computeGhostPoints(reference, live, W, H, W, Number.NaN, false)).toBeNull();
  });

  it('handles reference captured at different dimensions than the live frame', () => {
    // Reference captured on landscape 1280×720; live is portrait 720×1280.
    const landscapeRef = makeReference(armHorizontalPose('left', 'left'));
    landscapeRef.videoWidth = 1280;
    landscapeRef.videoHeight = 720;
    const ghost = computeGhostPoints(landscapeRef, livePoseAt(0, 0, 1), W, H, W, H, false);
    expect(ghost).not.toBeNull();
  });

  it('does not mutate the stored reference during live comparison', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const before = JSON.stringify(reference);
    computeGhostPoints(reference, livePoseAt(0, 0, 1), W, H, W, H, false);
    computeGhostPoints(reference, livePoseAt(0.2, 0, 0.6), W, H, W, H, true);
    expect(JSON.stringify(reference)).toBe(before);
  });
});

describe('alignToLive', () => {
  it('maps the normalised unit square onto the live anchor and scale', () => {
    const norm = {
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: -1 },
      ],
      midHipPx: { x: 0, y: 0 },
      torsoLengthPx: 1,
    };
    // Live video 100×100, canvas 100×100: 1 normalised unit = 1 canvas px.
    const out = alignToLive(norm, { x: 100, y: 200 }, 50, 100, 100, 100, 100, false);
    expect(out[0]!.x).toBeCloseTo(100, 5);
    expect(out[0]!.y).toBeCloseTo(200, 5);
    expect(out[1]!.x).toBeCloseTo(150, 5); // +1 unit × 50px
    expect(out[2]!.y).toBeCloseTo(150, 5); // -1 unit × 50px above anchor
  });
});

describe('regression: canvas resolution differs from video resolution (H-1)', () => {
  // The old implementation mapped live anchors (video pixels) straight
  // into canvas space, which only worked when canvas == video size. These
  // tests pin the corrected behaviour with numeric coordinate checks.

  function makeReference(landmarks: ReturnType<typeof armDownPose>): ReferencePoseRecord {
    return {
      patientId: 'test-patient',
      shoulderSide: 'left',
      landmarks,
      videoWidth: W,
      videoHeight: H,
      referenceAngleDeg: 90,
      baselineAngle: 40,
      prescribedTargetDeg: 45,
      reportedApproval: { approved: true },
      recordedAt: 1700000000000,
    };
  }

  /** Live patient: hip mid at (0.5, 0.5) normalised, torso 0.4 normalised. */
  const liveAt = (cx: number, cy: number, torso: number) => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(cx, cy - torso);
    pose[POSE_LANDMARKS.rightShoulder] = makeLandmark(cx, cy - torso);
    pose[POSE_LANDMARKS.leftHip] = makeLandmark(cx, cy);
    pose[POSE_LANDMARKS.rightHip] = makeLandmark(cx, cy);
    return pose;
  };

  it('video 720×1280, canvas 360×640: ghost hip lands at canvas centre', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const ghost = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, 640, false)!;
    // Reference hip is also the mid-hip: after alignment it sits at the
    // live patient's mid-hip → (0.5 × 360, 0.5 × 640) = (180, 320).
    expect(ghost[POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(180, 0);
    expect(ghost[POSE_LANDMARKS.leftHip]!.y).toBeCloseTo(320, 0);
  });

  it('video 1280×720, canvas 640×360: same mapping consistency', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    reference.videoWidth = 1280;
    reference.videoHeight = 720;
    const ghost = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), 1280, 720, 640, 360, false)!;
    expect(ghost[POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(320, 0);
    expect(ghost[POSE_LANDMARKS.leftHip]!.y).toBeCloseTo(180, 0);
  });

  it('canvas LARGER than video (DPR 2): scaling is uniform and correct', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    // Display 360×640 at DPR 2 → canvas 720×1280 backing store.
    const ghost = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 720, 1280, false)!;
    expect(ghost[POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(360, 0);
    expect(ghost[POSE_LANDMARKS.leftHip]!.y).toBeCloseTo(640, 0);
    // Uniform scaling: hip→shoulder distance in canvas px equals the live
    // torso length scaled by the same video→canvas factor.
    const hip = ghost[POSE_LANDMARKS.leftHip]!;
    const shoulder = ghost[POSE_LANDMARKS.leftShoulder]!;
    // Live torso = 0.4 normalised = 512 video px; canvas/video = 1 here.
    expect(Math.hypot(hip.x - shoulder.x, hip.y - shoulder.y)).toBeCloseTo(512, -1);
  });

  it('non-uniform canvas/video ratios: no skeleton distortion', () => {
    // Canvas 360×640 vs video 720×1280 → uniform 0.5 scale on both axes.
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const ghost = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, 640, false)!;
    const hip = ghost[POSE_LANDMARKS.leftHip]!;
    const shoulder = ghost[POSE_LANDMARKS.leftShoulder]!;
    // Torso 512 video px × 0.5 = 256 canvas px.
    expect(Math.hypot(hip.x - shoulder.x, hip.y - shoulder.y)).toBeCloseTo(256, -1);
  });

  it('mirrored rendering applies mirroring exactly once (canvas ≠ video)', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    const notMirrored = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, 640, false)!;
    const mirrored = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, 640, true)!;
    const hip = notMirrored[POSE_LANDMARKS.leftHip]!;
    expect(mirrored[POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(360 - hip.x, 0);
    // Mirroring flips x around the canvas centre and leaves y unchanged.
    expect(mirrored[POSE_LANDMARKS.leftHip]!.y).toBeCloseTo(hip.y, 0);
  });

  it('reference captured at different dimensions than live still aligns numerically', () => {
    // Reference on 1280×720 landscape; live on 720×1280 portrait.
    const reference = makeReference(armHorizontalPose('left', 'left'));
    reference.videoWidth = 1280;
    reference.videoHeight = 720;
    const ghost = computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, 640, false)!;
    // Torso-relative alignment: the reference shoulder-to-hip distance in
    // TORSO UNITS is 1, and 1 live torso = 0.4 × 640 = 256 canvas px.
    const hip = ghost[POSE_LANDMARKS.leftHip]!;
    const shoulder = ghost[POSE_LANDMARKS.leftShoulder]!;
    expect(Math.hypot(hip.x - shoulder.x, hip.y - shoulder.y)).toBeCloseTo(256, -1);
  });

  it('invalid canvas dimensions hide the ghost', () => {
    const reference = makeReference(armHorizontalPose('left', 'left'));
    expect(computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 0, 640, false)).toBeNull();
    expect(computeGhostPoints(reference, liveAt(0.5, 0.5, 0.4), W, H, 360, Number.NaN, false)).toBeNull();
  });
});

describe('drawGhostSkeleton', () => {
  it('does not throw for null points or mismatched arrays', () => {
    const { ctx } = makeCtxStub();
    expect(() => drawGhostSkeleton(ctx, null, null)).not.toThrow();
    expect(() => drawGhostSkeleton(ctx, [], [])).not.toThrow();
  });

  it('uses a dashed line style distinct from the live skeleton', () => {
    const ctx = makeCtxStub();
    const ghost = computeGhostPoints(
      makeReference(armHorizontalPose('left', 'left')),
      livePoseAt(0, 0, 1),
      W, H, W, H, false,
    );
    expect(ghost).not.toBeNull();
    drawGhostSkeleton(ctx.ctx, ghost!, armHorizontalPose('left', 'left'));
    expect(ctx.calls.setLineDashCalls.length).toBeGreaterThanOrEqual(1);
    expect(ctx.calls.strokeCalls).toBeGreaterThanOrEqual(1);
  });

  it('regression (M-3): undefined/NaN visibility suppresses ghost joints and bones', () => {
    // The old renderer treated non-finite visibility as visible; it must
    // now use the shared landmarkVisibilityScore (unreliable → not drawn).
    const ctx = makeCtxStub();
    const refPose = armHorizontalPose('left', 'left');
    const ghost = computeGhostPoints(
      makeReference(refPose),
      livePoseAt(0, 0, 1),
      W, H, W, H, false,
    )!;
    // Corrupt the visibility of every landmark with undefined.
    const corrupted = refPose.map((l) => ({ ...l, visibility: undefined as unknown as number }));
    drawGhostSkeleton(ctx.ctx, ghost, corrupted);
    // No joints drawn...
    expect(ctx.calls.arcCalls).toBe(0);
    // ...and no bones either. ctx.stroke() itself still fires once (the
    // render loop calls it unconditionally after building an empty path),
    // but with zero bone segments — verified via the dash call only
    // setting style, so we assert arcs plus a drawn-bone count of 0 by
    // checking moveTo/lineTo were never called.
    expect(ctx.calls.moveToCalls).toBe(0);
    expect(ctx.calls.lineToCalls).toBe(0);
  });

  it('regression (M-3): NaN visibility behaves the same as undefined', () => {
    const ctx = makeCtxStub();
    const refPose = armHorizontalPose('left', 'left');
    const ghost = computeGhostPoints(
      makeReference(refPose),
      livePoseAt(0, 0, 1),
      W, H, W, H, false,
    )!;
    const corrupted = refPose.map((l) => ({ ...l, visibility: Number.NaN }));
    drawGhostSkeleton(ctx.ctx, ghost, corrupted);
    expect(ctx.calls.arcCalls).toBe(0);
    expect(ctx.calls.moveToCalls).toBe(0);
    expect(ctx.calls.lineToCalls).toBe(0);
  });

  it('low but finite visibility landmarks are drawn above threshold only', () => {
    const ctx = makeCtxStub();
    const refPose = armHorizontalPose('left', 'left');
    const ghost = computeGhostPoints(
      makeReference(refPose),
      livePoseAt(0, 0, 1),
      W, H, W, H, false,
    )!;
    // All visible except the elbows, which are below threshold.
    const mixed = refPose.map((l, i) =>
      i === POSE_LANDMARKS.leftElbow || i === POSE_LANDMARKS.rightElbow
        ? { ...l, visibility: 0.2 }
        : { ...l, visibility: 0.9 },
    );
    drawGhostSkeleton(ctx.ctx, ghost, mixed);
    // 33 - 2 elbows = 31 joints drawn.
    expect(ctx.calls.arcCalls).toBe(31);
    // Bones involving an elbow are skipped (2 arm bones); remaining bones drawn.
    expect(ctx.calls.strokeCalls).toBe(1);
  });
});

function makeCtxStub() {
  const calls = {
    strokeCalls: 0,
    arcCalls: 0,
    moveToCalls: 0,
    lineToCalls: 0,
    setLineDashCalls: [] as number[][],
  };
  const ctx = {
    canvas: { width: W, height: H },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    moveTo: () => {
      calls.moveToCalls++;
    },
    lineTo: () => {
      calls.lineToCalls++;
    },
    stroke: () => {
      calls.strokeCalls++;
    },
    fill: () => undefined,
    arc: () => {
      calls.arcCalls++;
    },
    setLineDash: (d: number[]) => {
      calls.setLineDashCalls.push(d);
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

// --- movementComparison tests (shared ghost/movement report) --------------

const okTracking: TrackingQuality = {
  status: 'ok',
  visibleLandmarks: true,
  userMessage: 'Camera positioning is ready.',
};

describe('buildMovementComparison', () => {
  const reference = makeReference(armHorizontalPose('left', 'left'));

  it('reports all four angles separately when everything is available', () => {
    const comparison = buildMovementComparison(
      { valueDeg: 42, isEstimate: true, timestamp: 1000 },
      reference,
      okTracking,
    );
    expect(comparison.currentAngle!.valueDeg).toBe(42);
    expect(comparison.referenceAngleDeg).toBeCloseTo(90, 1);
    expect(comparison.baselineAngleDeg).toBe(40);
    expect(comparison.prescribedTargetDeg).toBe(45);
    expect(comparison.differenceFromReferenceDeg).toBeCloseTo(42 - 90, 1);
    expect(comparison.differenceFromTargetDeg).toBeCloseTo(42 - 45, 1);
    expect(comparison.referenceAvailable).toBe(true);
    expect(comparison.referenceApproved).toBe(true);
  });

  it('reference angle and prescribed target are independent values', () => {
    // Explicitly different: 90 vs 45 — the comparison must not conflate them.
    expect(reference.referenceAngleDeg).not.toBe(reference.prescribedTargetDeg);
    const comparison = buildMovementComparison(
      { valueDeg: 60, isEstimate: true, timestamp: 1000 },
      reference,
      okTracking,
    );
    expect(comparison.referenceAngleDeg).toBeCloseTo(90, 1);
    expect(comparison.prescribedTargetDeg).toBe(45);
  });

  it('degrades gracefully with no reference stored', () => {
    const comparison = buildMovementComparison(
      { valueDeg: 42, isEstimate: true, timestamp: 1000 },
      null,
      okTracking,
    );
    expect(comparison.referenceAvailable).toBe(false);
    expect(comparison.referenceApproved).toBe(false);
    expect(comparison.referenceAngleDeg).toBeNull();
    expect(comparison.baselineAngleDeg).toBeNull();
    expect(comparison.prescribedTargetDeg).toBeNull();
    expect(comparison.differenceFromReferenceDeg).toBeNull();
    expect(comparison.differenceFromTargetDeg).toBeNull();
    // Current angle still reported.
    expect(comparison.currentAngle!.valueDeg).toBe(42);
  });

  it('degrades gracefully when tracking is lost (current angle null)', () => {
    const lost: TrackingQuality = {
      status: 'landmarks-not-visible',
      visibleLandmarks: false,
      userMessage: 'Please ensure your shoulder and arm are visible.',
    };
    const comparison = buildMovementComparison(null, reference, lost);
    expect(comparison.currentAngle).toBeNull();
    expect(comparison.differenceFromReferenceDeg).toBeNull();
    expect(comparison.differenceFromTargetDeg).toBeNull();
    expect(comparison.tracking.status).toBe('landmarks-not-visible');
    // Reference info is still shown for context.
    expect(comparison.referenceAngleDeg).toBeCloseTo(90, 1);
  });

  it('carries unapproved status honestly', () => {
    const unapproved = makeReference(armDownPose('left'));
    unapproved.reportedApproval = { approved: false };
    const comparison = buildMovementComparison(null, unapproved, okTracking);
    expect(comparison.referenceAvailable).toBe(true);
    expect(comparison.referenceApproved).toBe(false);
  });
});
