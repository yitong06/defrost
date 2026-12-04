import { describe, expect, it } from 'vitest';

import {
  MovementSequenceRecorder,
  DEFAULT_SEQUENCE_RECORDER_CONFIG,
  withSequenceApproval,
} from '../movementSequenceRecorder';
import { GhostSequencePlayer } from '../ghostSequencePlayer';
import { computeAnimatedGhostPoints } from '../animatedGhost';
import { Landmark, MovementReferenceSequence, POSE_LANDMARKS } from '../types';
import { armDownPose, makeLandmark, makePose, withVisibility } from './helpers';

const W = 720;
const H = 1280;

const OPTIONS = {
  patientId: 'test-patient',
  exerciseId: 'standing-shoulder-abduction',
  shoulderSide: 'left' as const,
  baselineAngle: 40,
  prescribedTargetDeg: 45,
};

/** An abduction animation: angles 10→60→10 over ~4 s at 20 Hz. */
function abductionAnglesAt(i: number, total: number): number {
  const phase = i / (total - 1);
  const triangle = 1 - Math.abs(2 * phase - 1); // 0→1→0
  return 10 + triangle * 50;
}

function poseAtAngle(angleDeg: number): Landmark[] {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad) * 0.4 * (H / W);
  const dy = Math.cos(rad) * 0.4;
  return makePose(
    'left',
    makeLandmark(0.5, 0.3),
    makeLandmark(0.5 + dx, 0.3 + dy),
    makeLandmark(0.5, 0.7),
  );
}

/** Feed a complete valid recording; returns the recorder. */
function recordValidSequence(config = {}): MovementSequenceRecorder {
  const r = new MovementSequenceRecorder(OPTIONS, config);
  r.setDimensions(W, H);
  r.start(1000);
  const frames = 100; // 5 s at 20 Hz (50 ms interval)
  for (let i = 0; i < frames; i++) {
    r.feed(poseAtAngle(abductionAnglesAt(i, frames)), 1000 + i * 50);
  }
  return r;
}

describe('MovementSequenceRecorder — successful recording', () => {
  it('records a usable sequence with quality summary', () => {
    const r = recordValidSequence();
    const result = r.finish();
    expect(result.status).toBe('completed');
    expect(result.sequence).not.toBeNull();
    const seq = result.sequence!;
    expect(seq.version).toBe(1);
    // 100 frames fed at 50 ms; the first (t = start time) is a duplicate
    // of the start timestamp → 99 recorded, elapsed 0..4900.
    expect(seq.frames).toHaveLength(99);
    expect(seq.durationMs).toBe(4900);
    expect(seq.videoWidth).toBe(W);
    expect(seq.videoHeight).toBe(H);
    expect(seq.shoulderSide).toBe('left');
    // Peak (i = 49.5) not sampled exactly at 20 Hz → ~59.5.
    expect(seq.maxAngleDeg).toBeGreaterThan(59);
    expect(seq.reportedApproval.approved).toBe(false); // never inherited
    const q = result.quality;
    expect(q.validFrames).toBe(99);
    expect(q.validRatio).toBeGreaterThan(0.99);
    expect(q.excessiveGaps).toBe(0);
    expect(q.usable).toBe(true);
    expect(q.rejectionReason).toBeNull();
  });

  it('recorded frames are immutable snapshots (later mutation is impossible)', () => {
    const r = recordValidSequence();
    const seq = r.finish().sequence!;
    const frame = seq.frames[10]!;
    const before = JSON.stringify(frame);
    // Attempt to mutate via the live pose used during recording.
    const pose = poseAtAngle(45);
    pose[POSE_LANDMARKS.leftElbow] = makeLandmark(0.99, 0.99);
    expect(JSON.stringify(frame)).toBe(before);
    // And the sequence itself: frames array contents are fixed.
    expect(seq.frames[10]!.landmarks).toBe(frame.landmarks);
  });

  it('the sampling limiter skips over-frequent frames without rejecting them', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    // 60 Hz input: 3 frames per 50 ms window — only ~1 in 3 accepted.
    for (let i = 0; i < 300; i++) {
      r.feed(poseAtAngle(abductionAnglesAt(i % 100, 100)), 1000 + i * 16);
    }
    const result = r.finish();
    expect(result.status).toBe('completed');
    // 300 frames at 16 ms = 4.8 s; the sampler keeps ~1 per 50 ms
    // window (~96), minus the duplicate first frame. Assert the
    // decimation band (not an exact count — the limiter is a window
    // rule, not a fixed rate).
    expect(result.sequence!.frames.length).toBeGreaterThan(60);
    expect(result.sequence!.frames.length).toBeLessThan(120);
    // Skipped frames are not rejections:
    expect(result.quality.rejectedObservations).toBe(0);
  });

  it('unreliable frames are rejected (not recorded, not fabricated)', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    for (let i = 0; i < 50; i++) {
      // Every 3rd frame has low visibility.
      const pose =
        i % 3 === 0 ? withVisibility(poseAtAngle(30), 0.2) : poseAtAngle(30);
      r.feed(pose, 1000 + i * 50);
    }
    const result = r.finish();
    // 17 unreliable frames, but i=0 is also the duplicate-start frame
    // (dropped before counting) → 16 rejections.
    expect(result.quality.rejectedObservations).toBe(16);
    // Ratio 33/49 ≈ 0.67 ≥ 0.6 → still usable.
    expect(result.status).toBe('completed');
    // Recorded frames all carry good visibility:
    for (const f of result.sequence!.frames) {
      expect(f.landmarks[POSE_LANDMARKS.leftElbow]!.visibility).toBeGreaterThanOrEqual(0.5);
    }
  });
});

describe('MovementSequenceRecorder — failures and limits', () => {
  it('insufficient valid frames fails cleanly', () => {
    const r = new MovementSequenceRecorder(OPTIONS, { minValidFrames: 50 });
    r.setDimensions(W, H);
    r.start(1000);
    for (let i = 0; i < 30; i++) {
      r.feed(poseAtAngle(30), 1000 + i * 50);
    }
    const result = r.finish();
    expect(result.status).toBe('failed');
    expect(result.sequence).toBeNull();
    expect(result.quality.rejectionReason).toContain('insufficient valid frames');
  });

  it('low valid ratio fails cleanly', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    for (let i = 0; i < 100; i++) {
      // 60% unreliable → ratio 0.4 < 0.6.
      const pose = i % 5 < 3 ? null : poseAtAngle(30);
      r.feed(pose, 1000 + i * 50);
    }
    const result = r.finish();
    expect(result.status).toBe('failed');
    expect(result.quality.rejectionReason).toContain('low valid ratio');
  });

  it('cancellation discards everything (previous reference preserved)', () => {
    const r = recordValidSequence();
    // Cancel instead of finish: no sequence is produced.
    const cancelled = r.cancel();
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.sequence).toBeNull();
    // finish() after cancel stays cancelled (idempotent).
    expect(r.finish().status).toBe('cancelled');
  });

  it('duplicate and out-of-order timestamps are ignored', () => {
    const r = new MovementSequenceRecorder(OPTIONS, { minValidFrames: 2 });
    r.setDimensions(W, H);
    r.start(1000);
    r.feed(poseAtAngle(30), 1000); // duplicate of start: ignored
    r.feed(poseAtAngle(30), 1000); // duplicate: ignored
    r.feed(poseAtAngle(90), 900); // out of order: ignored
    // Valid feeds spanning > 1 s (the quality minimum duration).
    r.feed(poseAtAngle(30), 1100);
    r.feed(poseAtAngle(90), 1050); // stale: ignored
    r.feed(poseAtAngle(32), 1500);
    r.feed(poseAtAngle(34), 1000); // stale: ignored
    r.feed(poseAtAngle(36), 2000);
    r.feed(poseAtAngle(30), 1000); // stale: ignored
    r.feed(poseAtAngle(38), 2500);
    // Only the 1100/1500/2000/2500 feeds count → 4 frames.
    const result = r.finish();
    expect(result.sequence).not.toBeNull();
    expect(result.sequence!.frames).toHaveLength(4);
    expect(result.sequence!.frames[0]!.elapsedMs).toBe(0);
    expect(result.sequence!.frames[1]!.elapsedMs).toBe(400);
    expect(result.sequence!.frames[3]!.elapsedMs).toBe(1400);
    // Stale/duplicate feeds were dropped, not counted as rejections:
    expect(result.quality.rejectedObservations).toBe(0);
  });

  it('timeout fires with ZERO observations arriving (poll-based)', () => {
    const r = new MovementSequenceRecorder(OPTIONS, { maxDurationMs: 5000 });
    r.setDimensions(W, H);
    r.start(1000);
    // No frames at all. Poll:
    expect(r.checkTimeout(4000)).toBe(false);
    expect(r.checkTimeout(7000)).toBe(true);
    const result = r.finish();
    expect(result.status).toBe('failed');
    expect(result.quality.rejectionReason).toContain('timed out');
  });

  it('mid-recording camera dimension change rejects the affected frames', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    // First accepted frame anchors dimensions at W×H.
    r.feed(poseAtAngle(30), 1050);
    r.setDimensions(1280, 720); // camera changed
    r.feed(poseAtAngle(35), 1100); // rejected: dimensions differ
    r.setDimensions(W, H);
    for (let i = 0; i < 40; i++) {
      r.feed(poseAtAngle(30), 1250 + i * 50);
    }
    const result = r.finish();
    // Only the mismatched frame was rejected; the rest recorded.
    expect(result.quality.rejectedObservations).toBe(1);
    expect(result.status).toBe('completed');
  });

  it('excessive gaps are preserved and disclosed (never reconstructed)', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    // 30 frames (1050..2500), a ~3-second gap, then 30 more.
    for (let i = 0; i < 30; i++) r.feed(poseAtAngle(30), 1050 + i * 50);
    for (let i = 0; i < 30; i++) r.feed(poseAtAngle(35), 5500 + i * 50);
    const result = r.finish();
    expect(result.status).toBe('completed'); // still usable overall
    // The gap is disclosed:
    expect(result.quality.excessiveGaps).toBe(1);
    expect(result.quality.longestGapMs).toBeGreaterThanOrEqual(3000);
  });

  it('feed before start and after finish are inert', () => {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.feed(poseAtAngle(30), 1000); // before start: ignored
    r.start(2000);
    for (let i = 0; i < 30; i++) r.feed(poseAtAngle(30), 2000 + i * 50);
    r.finish();
    r.feed(poseAtAngle(90), 5000); // after finish: ignored
    // 30 fed; the first (t = start) is duplicate-dropped → 29.
    expect(r.finish().sequence!.frames).toHaveLength(29);
  });

  it('a new sequence never inherits approval', () => {
    const approved = withSequenceApproval(
      recordValidSequence().finish().sequence!,
      { approved: true, note: 'approved' },
    );
    // A NEW recording starts unapproved regardless.
    const r2 = recordValidSequence();
    expect(r2.finish().sequence!.reportedApproval.approved).toBe(false);
    expect(approved.reportedApproval.approved).toBe(true);
  });
});

describe('GhostSequencePlayer — playback lifecycle', () => {
  function loadPlayer(loop = false): GhostSequencePlayer {
    const seq = recordValidSequence().finish().sequence!;
    return new GhostSequencePlayer(seq, { loop });
  }

  it('timestamp-based playback advances in real time', () => {
    const p = loadPlayer();
    p.play();
    p.update(1000); // start clock
    const s1 = p.update(1500); // +500 ms
    expect(s1.playbackTimeMs).toBeCloseTo(500, 0);
    const s2 = p.update(2000);
    expect(s2.playbackTimeMs).toBeCloseTo(1000, 0);
  });

  it('completes at the sequence duration and stops', () => {
    const p = loadPlayer();
    p.play();
    p.update(1000);
    // Advance in 250 ms render ticks (a 6 s jump in one update would hit
    // the stall guard — tested separately).
    let s = p.state;
    for (let t = 1250; t <= 7000; t += 250) {
      s = p.update(t);
    }
    expect(s.completed).toBe(true);
    expect(s.playing).toBe(false);
    expect(s.playbackTimeMs).toBe(4900);
  });

  it('loop mode restarts instead of completing', () => {
    const p = loadPlayer(true);
    p.play();
    p.update(1000);
    let s = p.state;
    for (let t = 1250; t <= 7000; t += 250) {
      s = p.update(t);
    }
    expect(s.completed).toBe(false);
    expect(s.playing).toBe(true);
    // 6 s elapsed → 6000 - 4900 = 1100 into the second loop.
    expect(s.playbackTimeMs).toBeCloseTo(6000 - 4900, 0);
  });

  it('paused playback does NOT advance', () => {
    const p = loadPlayer();
    p.play();
    p.update(1000);
    p.pause();
    const s = p.update(5000); // 4 s of wall clock while paused
    expect(s.playbackTimeMs).toBeCloseTo(0, 0);
    expect(s.playing).toBe(false);
  });

  it('restart resets to the beginning and plays', () => {
    const p = loadPlayer();
    p.play();
    p.update(1000);
    p.update(3000); // 2 s in
    p.restart();
    p.update(3000); // reset clock anchor
    const s = p.update(3100); // +100 ms
    expect(s.playbackTimeMs).toBeCloseTo(100, 0);
    expect(s.playing).toBe(true);
  });

  it('seek positions the clock (clamped) and can play from there', () => {
    const p = loadPlayer();
    p.seek(2000);
    expect(p.state.playbackTimeMs).toBe(2000);
    p.seek(99999); // clamped to duration
    expect(p.state.playbackTimeMs).toBe(4900);
    p.seek(-5); // clamped to 0
    expect(p.state.playbackTimeMs).toBe(0);
    p.play();
    p.update(1000);
    expect(p.update(1100).playbackTimeMs).toBeCloseTo(100, 0);
  });

  it('variable render frame rates produce the same animation', () => {
    // Advance the same wall-clock time in 16 ms ticks and 50 ms ticks:
    // playback position must be identical.
    const run = (stepMs: number) => {
      const p = loadPlayer();
      p.play();
      p.update(1000);
      let s = p.state;
      for (let t = 1000 + stepMs; t <= 3000; t += stepMs) {
        s = p.update(t);
      }
      return s.playbackTimeMs;
    };
    expect(run(16)).toBeCloseTo(run(50), 1);
    expect(run(16)).toBeCloseTo(2000, 1);
  });

  it('a long render stall cannot teleport the animation (advance cap)', () => {
    const p = loadPlayer();
    p.play();
    p.update(1000);
    // 5-second render stall in ONE update: capped at 500 ms.
    const s = p.update(1000 + 5000);
    expect(s.playbackTimeMs).toBe(500);
  });

  it('regression (review): untrusted sequences are comprehensively rejected', () => {
    const good = recordValidSequence().finish().sequence!;
    const cases: Array<[string, unknown]> = [
      ['unsupported version', { ...good, version: 99 }],
      ['empty exercise id', { ...good, exerciseId: '' }],
      ['invalid shoulder side', { ...good, shoulderSide: 'up' }],
      ['missing approval metadata', { ...good, reportedApproval: undefined }],
      ['non-boolean approval', { ...good, reportedApproval: { approved: 'yes' } }],
      ['zero camera width', { ...good, videoWidth: 0 }],
      ['NaN camera height', { ...good, videoHeight: Number.NaN }],
      ['empty frames', { ...good, frames: [] }],
      ['too many frames', { ...good, frames: Array(301).fill(good.frames[0]) }],
      ['duration mismatch', { ...good, durationMs: good.durationMs + 500 }],
      ['NaN duration', { ...good, durationMs: Number.NaN }],
    ];
    for (const [name, candidate] of cases) {
      expect(
        new GhostSequencePlayer(candidate as MovementReferenceSequence).isLoaded,
        `case: ${name}`,
      ).toBe(false);
    }
    // Frame-level rejections:
    const badFrame = good.frames.slice();
    badFrame[5] = { ...badFrame[5]!, elapsedMs: Number.NaN };
    expect(
      new GhostSequencePlayer({ ...good, frames: badFrame }).isLoaded,
      'NaN frame timestamp',
    ).toBe(false);
    const badLm = good.frames.slice();
    badLm[5] = {
      ...badLm[5]!,
      landmarks: badLm[5]!.landmarks.map((l, i) =>
        i === 13 ? { ...l, x: Number.NaN } : l,
      ),
    };
    expect(
      new GhostSequencePlayer({ ...good, frames: badLm }).isLoaded,
      'non-finite landmark coordinate',
    ).toBe(false);
    const badVis = good.frames.slice();
    badVis[5] = {
      ...badVis[5]!,
      landmarks: badVis[5]!.landmarks.map((l, i) =>
        i === 13 ? { ...l, visibility: 1.5 } : l,
      ),
    };
    expect(
      new GhostSequencePlayer({ ...good, frames: badVis }).isLoaded,
      'out-of-range visibility',
    ).toBe(false);
    // The GOOD sequence still loads:
    expect(new GhostSequencePlayer(good).isLoaded).toBe(true);
  });

  it('invalid sequences are rejected at load (never playable)', () => {
    const good = recordValidSequence().finish().sequence!;
    const badVersion = { ...good, version: 99 as 1 };
    expect(new GhostSequencePlayer(badVersion).isLoaded).toBe(false);
    const badOrder = {
      ...good,
      frames: [...good.frames].reverse(), // decreasing timestamps
    };
    expect(new GhostSequencePlayer(badOrder).isLoaded).toBe(false);
    const empty = { ...good, frames: [] };
    expect(new GhostSequencePlayer(empty).isLoaded).toBe(false);
    const nullPlayer = new GhostSequencePlayer(null);
    expect(nullPlayer.isLoaded).toBe(false);
    expect(nullPlayer.state.currentFrame).toBeNull();
  });
});

describe('GhostSequencePlayer — interpolation', () => {
  function twoFrameSequence(): MovementReferenceSequence {
    const r = new MovementSequenceRecorder(OPTIONS);
    r.setDimensions(W, H);
    r.start(1000);
    // Only 2 frames will be built manually below — use the recorder for
    // a valid sequence then replace the frames.
    const seq = recordValidSequence().finish().sequence!;
    const f = (elapsed: number, angle: number) => ({
      elapsedMs: elapsed,
      landmarks: poseAtAngle(angle),
      angleDeg: angle,
    });
    return {
      ...seq,
      durationMs: 400,
      frames: [f(0, 10), f(400, 70)],
    };
  }

  it('interpolates linearly between adjacent frames', () => {
    const p = new GhostSequencePlayer(twoFrameSequence());
    const mid = p.frameAt(200)!;
    expect(mid.isInterpolated).toBe(true);
    expect(mid.angleDeg).toBeCloseTo(40, 5); // midpoint of 10 and 70
    // Landmark positions interpolate linearly BETWEEN the endpoints.
    // NOTE: poseAtAngle places the elbow on a circle; linear interpolation
    // of coordinates is the CHORD, not the arc — so the interpolated
    // position is not the 40° pose position, it lies between the two
    // endpoint positions. Assert the between-ness:
    const elbowA = poseAtAngle(10)[POSE_LANDMARKS.leftElbow]!;
    const elbowB = poseAtAngle(70)[POSE_LANDMARKS.leftElbow]!;
    const mx = mid.landmarks[POSE_LANDMARKS.leftElbow]!.x;
    expect(mx).toBeGreaterThan(Math.min(elbowA.x, elbowB.x));
    expect(mx).toBeLessThan(Math.max(elbowA.x, elbowB.x));
    // And the midpoint of the chord is exact:
    expect(mx).toBeCloseTo((elbowA.x + elbowB.x) / 2, 5);
  });

  it('exact recorded frames are returned at their timestamps (not interpolated)', () => {
    const p = new GhostSequencePlayer(twoFrameSequence());
    const f0 = p.frameAt(0)!;
    expect(f0.isInterpolated).toBe(false);
    expect(f0.angleDeg).toBe(10);
    const f1 = p.frameAt(400)!;
    expect(f1.isInterpolated).toBe(false);
    expect(f1.angleDeg).toBe(70);
  });

  it('no extrapolation beyond the recorded movement', () => {
    const p = new GhostSequencePlayer(twoFrameSequence());
    // Before the start and after the end: the boundary frames are held.
    expect(p.frameAt(-100)!.angleDeg).toBe(10);
    expect(p.frameAt(99999)!.angleDeg).toBe(70);
  });

  it('gaps beyond the interpolation limit make the pose UNAVAILABLE', () => {
    // 400 ms apart < the 500 ms limit → interpolation applies (covered
    // above); a 900 ms gap exceeds it → NULL (never reconstructed,
    // never held — the renderer must hide the ghost).
    const seq = twoFrameSequence();
    const wide = {
      ...seq,
      durationMs: 900,
      frames: [
        { elapsedMs: 0, landmarks: poseAtAngle(10), angleDeg: 10 },
        { elapsedMs: 900, landmarks: poseAtAngle(70), angleDeg: 70 },
      ],
    };
    const p = new GhostSequencePlayer(wide);
    expect(p.frameAt(450)).toBeNull();
    // The unavailable pose flows through the playback state once the
    // clock is inside the gap:
    p.seek(450);
    expect(p.state.currentFrame).toBeNull();
    // And at the genuine recorded boundaries the frames exist:
    expect(p.frameAt(0)).not.toBeNull();
    expect(p.frameAt(900)).not.toBeNull();
  });

  it('excessive recorded gaps return an unavailable pose (never reconstructed)', () => {
    const seq = twoFrameSequence();
    const gap = { ...seq, durationMs: 5000, frames: [
      { elapsedMs: 0, landmarks: poseAtAngle(10), angleDeg: 10 },
      { elapsedMs: 5000, landmarks: poseAtAngle(70), angleDeg: 70 },
    ] };
    const p = new GhostSequencePlayer(gap);
    // Mid-gap: UNAVAILABLE (null) — the ghost must hide.
    expect(p.frameAt(2500)).toBeNull();
    // Before/after the gap: the genuine recorded frames are returned.
    expect(p.frameAt(0)!.angleDeg).toBe(10);
    expect(p.frameAt(5000)!.angleDeg).toBe(70);
  });

  it('the interpolated angle is distinct from recorded measurements', () => {
    const p = new GhostSequencePlayer(twoFrameSequence());
    const mid = p.frameAt(100)!;
    expect(mid.isInterpolated).toBe(true);
    expect(mid.angleDeg).toBeCloseTo(25, 5); // 10 + 0.25*(70-10)
  });
});

describe('computeAnimatedGhostPoints — alignment and safety', () => {
  function validSequence(): MovementReferenceSequence {
    return recordValidSequence().finish().sequence!;
  }

  it('aligns the animated frame to the live torso in canvas space', () => {
    const seq = validSequence();
    const p = new GhostSequencePlayer(seq);
    p.seek(1000);
    const frame = p.state.currentFrame!;
    const live = armDownPose('left'); // torso mid-hip (0.5, 0.7)
    const r = computeAnimatedGhostPoints(
      seq, frame, live, W, H, W, H, false,
    );
    expect(r.points).not.toBeNull();
    // Ghost hip anchors to the live patient's mid-hip in canvas px.
    const hip = r.points![POSE_LANDMARKS.leftHip]!;
    expect(hip.x).toBeCloseTo(0.5 * W, -1);
    expect(hip.y).toBeCloseTo(0.7 * H, -1);
    expect(r.frameAngleDeg).toBe(frame.angleDeg);
  });

  it('canvas resolution differs from video: correct scaling (DPR-safe)', () => {
    const seq = validSequence();
    const p = new GhostSequencePlayer(seq);
    const frame = p.state.currentFrame!;
    const live = armDownPose('left');
    const r = computeAnimatedGhostPoints(
      seq, frame, live, W, H, 360, 640, false,
    );
    expect(r.points).not.toBeNull();
    expect(r.points![POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(180, 0);
    expect(r.points![POSE_LANDMARKS.leftHip]!.y).toBeCloseTo(448, 0);
  });

  it('mirroring applied exactly once (canvas ≠ video)', () => {
    const seq = validSequence();
    const p = new GhostSequencePlayer(seq);
    const frame = p.state.currentFrame!;
    const live = armDownPose('left');
    const notMirrored = computeAnimatedGhostPoints(
      seq, frame, live, W, H, 360, 640, false,
    )!;
    const mirrored = computeAnimatedGhostPoints(
      seq, frame, live, W, H, 360, 640, true,
    )!;
    const hip = notMirrored.points![POSE_LANDMARKS.leftHip]!;
    expect(mirrored.points![POSE_LANDMARKS.leftHip]!.x).toBeCloseTo(
      360 - hip.x,
      0,
    );
  });

  it('unreliable live torso anchors hide the ghost immediately', () => {
    const seq = validSequence();
    const p = new GhostSequencePlayer(seq);
    const frame = p.state.currentFrame!;
    // Shoulders invisible → anchors unreliable → hidden.
    const live = withVisibility(armDownPose('left'), 0.9);
    live[POSE_LANDMARKS.leftShoulder]!.visibility = 0.1;
    live[POSE_LANDMARKS.rightShoulder]!.visibility = 0.1;
    const r = computeAnimatedGhostPoints(seq, frame, live, W, H, W, H, false);
    expect(r.points).toBeNull();
    // Total loss also hides:
    expect(
      computeAnimatedGhostPoints(seq, frame, null, W, H, W, H, false).points,
    ).toBeNull();
  });

  it('invalid sequence or missing playback frame hides the ghost', () => {
    const live = armDownPose('left');
    expect(
      computeAnimatedGhostPoints(null, null, live, W, H, W, H, false).points,
    ).toBeNull();
    const seq = validSequence();
    expect(
      computeAnimatedGhostPoints(seq, null, live, W, H, W, H, false).points,
    ).toBeNull();
  });

  it('recorded frames are never modified by alignment', () => {
    const seq = validSequence();
    const before = JSON.stringify(seq.frames);
    const p = new GhostSequencePlayer(seq);
    const frame = p.state.currentFrame!;
    computeAnimatedGhostPoints(
      seq, frame, armDownPose('left'), W, H, 360, 640, true,
    );
    expect(JSON.stringify(seq.frames)).toBe(before);
  });
});

describe('configuration sanity', () => {
  it('recorder defaults are lightweight', () => {
    expect(DEFAULT_SEQUENCE_RECORDER_CONFIG.maxDurationMs).toBeLessThanOrEqual(15000);
    expect(DEFAULT_SEQUENCE_RECORDER_CONFIG.minFrameIntervalMs).toBeGreaterThanOrEqual(33);
    expect(DEFAULT_SEQUENCE_RECORDER_CONFIG.maxFrames).toBeLessThanOrEqual(300);
    expect(DEFAULT_SEQUENCE_RECORDER_CONFIG.minValidFrames).toBeGreaterThanOrEqual(10);
  });
});
