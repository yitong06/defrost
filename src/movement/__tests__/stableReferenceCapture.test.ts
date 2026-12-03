import { describe, expect, it } from 'vitest';

import {
  StableReferenceCapture,
  CaptureWindowFrame,
  DEFAULT_STABLE_CAPTURE_CONFIG,
} from '../stableReferenceCapture';
import { validateReference } from '../referenceRecording';
import { armDownPose, withVisibility, makePose, makeLandmark } from './helpers';
import { POSE_LANDMARKS } from '../types';
import {
  computeShoulderAngle,
  extractLandmarkTriple,
} from '../shoulderAngle';

const W = 720;
const H = 1280;

const OPTIONS = {
  patientId: 'test-patient',
  shoulderSide: 'left' as const,
  baselineAngle: 40,
  prescribedTargetDeg: 45,
};

/** A valid frame holding the given pose at time t. */
function frameAt(t: number, pose = armDownPose('left')): CaptureWindowFrame {
  return { landmarks: pose, timestamp: t, videoWidth: W, videoHeight: H };
}

/** A pose at a specific abduction angle (pixel-space correct on W×H). */
function poseAtAngle(angleDeg: number): ReturnType<typeof armDownPose> {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad) * 0.4 * (H / W); // 0.4 torso-length arm
  const dy = Math.cos(rad) * 0.4;
  const pose = makePose(
    'left',
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5 + dx, 0.3 + dy),
    makeLandmark(0.5, 0.7),
  );
  return pose;
}

describe('StableReferenceCapture — successful capture', () => {
  it('collects a window and produces a valid reference from a representative frame', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    // Ten valid frames of the same ~0° pose at 100 ms intervals.
    for (let i = 0; i < 10; i++) {
      capture.feed(frameAt(1000 + i * 100));
    }
    const result = capture.finish();
    expect(result.ok).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.reference).not.toBeNull();
    expect(validateReference(result.reference!)).toBe(true);
    expect(result.progress.validFrames).toBe(10);
    expect(result.progress.totalFrames).toBe(10);
    expect(result.progress.angleSpreadDeg).toBeCloseTo(0, 5);
  });

  it('the representative frame selection keeps landmarks and angle consistent', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    // Frames at slightly different angles; median ≈ 45°.
    const angles = [43, 44, 45, 46, 47, 44.5, 45.5, 45, 44, 46];
    angles.forEach((a, i) => {
      capture.feed({ landmarks: poseAtAngle(a), timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    });
    const result = capture.finish();
    expect(result.ok).toBe(true);
    const ref = result.reference!;
    // The recorded angle MUST be one of the observed frame angles
    // (the representative frame's own angle), not a median/average.
    const observed = angles.map((a) => Math.round(a));
    expect(observed).toContain(Math.round(ref.referenceAngleDeg));
    // ...and it is close to the median (the selection criterion).
    expect(ref.referenceAngleDeg).toBeGreaterThanOrEqual(44);
    expect(ref.referenceAngleDeg).toBeLessThanOrEqual(46);
    // Landmarks are the representative frame's actual pose: the elbow
    // position must correspond to the recorded angle, i.e. the elbow
    // of the frame whose angle equals referenceAngleDeg.
    const matching = angles.findIndex((a) => Math.abs(a - ref.referenceAngleDeg) < 0.01);
    if (matching >= 0) {
      const expectedPose = poseAtAngle(angles[matching]!);
      expect(ref.landmarks[POSE_LANDMARKS.leftElbow]!.x).toBeCloseTo(
        expectedPose[POSE_LANDMARKS.leftElbow]!.x,
        5,
      );
    }
  });

  it('approval starts false and baseline/target are preserved inputs', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 10; i++) capture.feed(frameAt(1000 + i * 100));
    const ref = capture.finish().reference!;
    expect(ref.reportedApproval.approved).toBe(false);
    expect(ref.baselineAngle).toBe(40);
    expect(ref.prescribedTargetDeg).toBe(45);
    expect(ref.videoWidth).toBe(W);
    expect(ref.videoHeight).toBe(H);
    expect(ref.shoulderSide).toBe('left');
  });

  it('invalid frames within the valid-ratio tolerance are tolerated', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    // 12 frames, 2 invalid: 10 valid (meets the windowSize floor) with
    // ratio 10/12 ≈ 0.83 ≥ 0.7 default.
    for (let i = 0; i < 12; i++) {
      const pose = i === 3 || i === 7 ? null : armDownPose('left');
      capture.feed({
        landmarks: pose,
        timestamp: 1000 + i * 100,
        videoWidth: W,
        videoHeight: H,
      });
    }
    const result = capture.finish();
    expect(result.ok).toBe(true);
    expect(result.progress.validFrames).toBe(10);
    expect(result.progress.totalFrames).toBe(12);
  });
});

describe('StableReferenceCapture — rejections', () => {
  it('rejects when the valid ratio is below the threshold', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 10; i++) {
      const pose = i < 5 ? armDownPose('left') : null; // 50% valid < 70%
      capture.feed({ landmarks: pose, timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    }
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insufficient-valid-frames');
    expect(result.reference).toBeNull();
  });

  it('rejects when low-visibility frames dominate', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    const lowVisibility = withVisibility(armDownPose('left'), 0.2);
    for (let i = 0; i < 10; i++) {
      capture.feed({ landmarks: lowVisibility, timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    }
    expect(capture.finish().reason).toBe('insufficient-valid-frames');
  });

  it('rejects excessive angle variation (patient moved during capture)', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    // Angles spanning 30..60 degrees → spread 30 > 8.
    for (let i = 0; i < 10; i++) {
      const angle = 30 + i * (30 / 9);
      capture.feed({
        landmarks: poseAtAngle(angle),
        timestamp: 1000 + i * 100,
        videoWidth: W,
        videoHeight: H,
      });
    }
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('excessive-angle-variation');
  });

  it('timeout fires when frames trickle past the configured window', () => {
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 1000 });
    // First frame at t=1000, second at t=2500 → elapsed > timeout.
    capture.feed(frameAt(1000));
    capture.feed(frameAt(2500));
    expect(capture.timedOut).toBe(true);
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('timeout');
    expect(result.timedOut).toBe(true);
  });

  it('duplicate and stale frames are ignored (not counted, not blocking)', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    capture.feed(frameAt(1000));
    capture.feed(frameAt(1000)); // duplicate timestamp
    capture.feed(frameAt(900)); // stale (backwards)
    capture.feed(frameAt(1100));
    expect(capture.progress.totalFrames).toBe(2);
    expect(capture.progress.validFrames).toBe(2);
  });

  it('camera dimension change mid-capture invalidates the affected frame', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    capture.feed(frameAt(1000));
    capture.feed({
      landmarks: armDownPose('left'),
      timestamp: 1100,
      videoWidth: 1280, // changed!
      videoHeight: 720,
    });
    // The mismatched frame is not accepted.
    expect(capture.progress.validFrames).toBe(1);
    expect(capture.progress.totalFrames).toBe(2);
  });

  it('a failed capture leaves the caller existing reference untouched', () => {
    // The module never receives or mutates the existing reference; the
    // structural guarantee is that no reference object is returned on
    // failure. Simulate the caller's flow:
    const existing = { kept: true };
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 10; i++) {
      capture.feed({ landmarks: null, timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    }
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reference).toBeNull();
    // Caller keeps its existing reference:
    expect(existing.kept).toBe(true);
  });

  it('cancellation: cancel() discards the window cleanly at any time', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    capture.feed(frameAt(1000));
    capture.feed(frameAt(1100));
    // User cancels after 2 frames: no evaluation, no reference.
    const result = capture.cancel();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('cancelled');
    expect(result.reference).toBeNull();
    // And further feed() calls are inert.
    capture.feed(frameAt(1200));
    expect(capture.progress.validFrames).toBe(2);
    // finish() after cancel returns the cancelled result unchanged.
    expect(capture.finish().reason).toBe('cancelled');
  });

  it('feed after finish is inert and finish is idempotent', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 10; i++) capture.feed(frameAt(1000 + i * 100));
    const first = capture.finish();
    capture.feed(frameAt(5000));
    const second = capture.finish();
    expect(second).toEqual(first);
  });

  it('all-invalid capture with valid dimensions names the frame problem', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 5; i++) {
      capture.feed({ landmarks: null, timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    }
    expect(capture.finish().reason).toBe('insufficient-valid-frames');
  });

  it('spike-rejection: a single outlier angle does not become the reference', () => {
    const capture = new StableReferenceCapture(OPTIONS, { maxAngleSpreadDeg: 90 });
    // Nine frames at ~45°, one spike at 85°.
    for (let i = 0; i < 10; i++) {
      const angle = i === 5 ? 85 : 45 + (i % 3) * 0.5;
      capture.feed({
        landmarks: poseAtAngle(angle),
        timestamp: 1000 + i * 100,
        videoWidth: W,
        videoHeight: H,
      });
    }
    const ref = capture.finish().reference!;
    // The representative frame is near the median (~45°), NOT the 85° spike.
    expect(ref.referenceAngleDeg).toBeLessThan(50);
  });
});

describe('default configuration sanity', () => {
  it('defaults are lightweight for a browser capture flow', () => {
    expect(DEFAULT_STABLE_CAPTURE_CONFIG.windowSize).toBe(10);
    expect(DEFAULT_STABLE_CAPTURE_CONFIG.minValidRatio).toBeGreaterThanOrEqual(0.7);
    expect(DEFAULT_STABLE_CAPTURE_CONFIG.maxAngleSpreadDeg).toBeLessThanOrEqual(10);
    expect(DEFAULT_STABLE_CAPTURE_CONFIG.timeoutMs).toBeLessThanOrEqual(15000);
    expect(DEFAULT_STABLE_CAPTURE_CONFIG.maxFrameGapMs).toBeLessThanOrEqual(1000);
  });
});

describe('regression: minimum valid-frame requirement (review checkpoint)', () => {
  it('a short-but-stable window CANNOT succeed: premature finish is rejected', () => {
    // The reported gap: finish() previously succeeded on 2 perfectly
    // stable frames because the ratio was 1.0. windowSize is a FLOOR.
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 4; i++) capture.feed(frameAt(1000 + i * 100));
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insufficient-valid-frames');
    expect(result.reference).toBeNull();
  });

  it('exactly windowSize valid frames succeeds (the floor is inclusive)', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 10; i++) capture.feed(frameAt(1000 + i * 100));
    expect(capture.finish().ok).toBe(true);
  });

  it('insufficient frames is never reported as cancellation', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    capture.feed(frameAt(1000));
    const insufficient = capture.finish();
    expect(insufficient.reason).toBe('insufficient-valid-frames');
    const capture2 = new StableReferenceCapture(OPTIONS);
    capture2.feed(frameAt(1000));
    expect(capture2.cancel().reason).toBe('cancelled');
  });
});

describe('regression: temporal continuity (review checkpoint)', () => {
  it('widely separated valid frames are NOT a continuous stable pose', () => {
    // The reported gap: 10 valid frames spread over 12+ s (tracking lost
    // between clusters) previously passed. A gap > maxFrameGapMs must
    // reject with 'discontinuous-window'.
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 5; i++) capture.feed(frameAt(1000 + i * 100));
    for (let i = 0; i < 5; i++) capture.feed(frameAt(13000 + i * 100));
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('discontinuous-window');
  });

  it('a brief tracking loss within the gap tolerance is acceptable', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    for (let i = 0; i < 5; i++) capture.feed(frameAt(1000 + i * 100));
    // 600 ms gap (within the 1000 ms default): frames stay continuous.
    for (let i = 0; i < 5; i++) capture.feed(frameAt(1600 + i * 100));
    const result = capture.finish();
    expect(result.ok).toBe(true);
  });

  it('the continuity threshold is configurable', () => {
    const capture = new StableReferenceCapture(OPTIONS, { maxFrameGapMs: 200 });
    for (let i = 0; i < 5; i++) capture.feed(frameAt(1000 + i * 100));
    // Last frame of the cluster is at 1400; resume at 2000 (600 ms gap).
    for (let i = 0; i < 5; i++) capture.feed(frameAt(2000 + i * 100));
    expect(capture.finish().reason).toBe('discontinuous-window');
  });
});

describe('regression: timeout during prolonged tracking loss (review checkpoint)', () => {
  it('checkTimeout fires without any new frames arriving', () => {
    // The reported gap: the timeout previously only triggered on feed(),
    // so a total tracking loss after the last valid frame hung forever.
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 2000 });
    for (let i = 0; i < 3; i++) capture.feed(frameAt(1000 + i * 100));
    // Tracking is now lost: NO further feed() calls. The caller polls:
    expect(capture.checkTimeout(2500)).toBe(false); // 1.5 s in: not yet
    expect(capture.checkTimeout(3500)).toBe(true); // 2.5 s in: fired
    expect(capture.timedOut).toBe(true);
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('timeout');
    expect(result.timedOut).toBe(true);
  });

  it('checkTimeout is inert before the first frame and after finish', () => {
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 1000 });
    expect(capture.checkTimeout(999999)).toBe(false); // no first frame yet
    for (let i = 0; i < 10; i++) capture.feed(frameAt(1000 + i * 100));
    capture.finish();
    expect(capture.checkTimeout(999999)).toBe(false); // finished, settled
  });

  it('regression (PR checkpoint): zero arriving frames cannot wait forever', () => {
    // The reported gap: checkTimeout was inert before the first frame, so
    // a capture initiated with NO camera observations ever arriving would
    // hang indefinitely. start() anchors the timeout to initiation.
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 5000 });
    capture.start(1000); // patient presses Capture at t=1000
    // No frames arrive at all. The caller polls:
    expect(capture.checkTimeout(4000)).toBe(false); // 3 s in: not yet
    expect(capture.checkTimeout(7000)).toBe(true); // 6 s in: fired
    const result = capture.finish();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('timeout');
    expect(result.timedOut).toBe(true);
  });

  it('start() anchors at most once; later start() calls do not reset it', () => {
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 5000 });
    capture.start(1000);
    capture.start(3000); // no-op: initiation is fixed
    expect(capture.checkTimeout(6100)).toBe(true); // anchored at 1000
  });

  it('without start(), the first fed frame remains the anchor (compatibility)', () => {
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 5000 });
    // No start() call — legacy behaviour: timeout from first frame.
    expect(capture.checkTimeout(100000)).toBe(false); // nothing fed yet
    capture.feed(frameAt(5000));
    expect(capture.checkTimeout(9000)).toBe(false); // 4 s after first frame
    expect(capture.checkTimeout(11000)).toBe(true); // 6 s after first frame
  });

  it('cancellation remains available throughout, including after timeout', () => {
    const capture = new StableReferenceCapture(OPTIONS, { timeoutMs: 1000 });
    for (let i = 0; i < 5; i++) capture.feed(frameAt(1000 + i * 100));
    expect(capture.checkTimeout(3000)).toBe(true);
    // The caller can still choose to cancel instead of finishing:
    const cancelled = capture.cancel();
    expect(cancelled.ok).toBe(false);
    expect(cancelled.reason).toBe('cancelled');
    expect(cancelled.timedOut).toBe(true); // the timeout flag is disclosed
  });
});

describe('regression: landmark snapshot safety (review checkpoint)', () => {
  it('stored landmarks are copies: later mutation of the live pose cannot alter the reference', () => {
    const capture = new StableReferenceCapture(OPTIONS);
    const pose = armDownPose('left');
    for (let i = 0; i < 10; i++) {
      capture.feed({ landmarks: pose, timestamp: 1000 + i * 100, videoWidth: W, videoHeight: H });
    }
    const ref = capture.finish().reference!;
    pose[POSE_LANDMARKS.leftElbow] = makeLandmark(0.99, 0.99);
    expect(ref.landmarks[POSE_LANDMARKS.leftElbow]!.x).not.toBe(0.99);
  });

  it('the stored reference angle equals the raw angle recomputed from the stored landmarks', () => {
    // Representative selection uses RAW per-frame angles and the record
    // is built by captureReference from the SAME landmarks — no
    // smoothed-selection / unsmoothed-storage mismatch.
    const capture = new StableReferenceCapture(OPTIONS);
    const angles = [44, 45, 46, 45, 44.5, 45.5, 45, 44, 46, 45];
    angles.forEach((a, i) => {
      capture.feed({
        landmarks: poseAtAngle(a),
        timestamp: 1000 + i * 100,
        videoWidth: W,
        videoHeight: H,
      });
    });
    const ref = capture.finish().reference!;
    const triple = extractLandmarkTriple(ref.landmarks, 'left');
    const recomputed = computeShoulderAngle(triple!, W, H);
    expect(recomputed).not.toBeNull();
    expect(recomputed!).toBeCloseTo(ref.referenceAngleDeg, 6);
  });
});
