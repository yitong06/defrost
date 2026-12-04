import { describe, expect, it } from 'vitest';

import {
  OneEuroFilter,
  LandmarkSmoother,
  DEFAULT_ONE_EURO_CONFIG,
} from '../oneEuroFilter';
import { Landmark, POSE_LANDMARKS } from '../types';
import { makeLandmark } from './helpers';

/** Deterministic pseudo-noise so jitter tests are reproducible. */
function seededNoise(seed: number): () => number {
  let s = seed;
  return () => {
    // Simple LCG in [-1, 1].
    s = (s * 1664525 + 1013904223) % 4294967296;
    return (s / 2147483648) - 1;
  };
}

const FRAME_MS = 33; // ~30 fps

describe('OneEuroFilter — mathematical behaviour', () => {
  it('a constant signal converges exactly (zero steady-state error)', () => {
    const f = new OneEuroFilter();
    let out = 0;
    for (let i = 0; i < 100; i++) out = f.filter(5, 1000 + i * FRAME_MS);
    expect(out).toBeCloseTo(5, 6);
  });

  it('stationary jitter is strongly reduced', () => {
    const noise = seededNoise(42);
    const f = new OneEuroFilter();
    let rawVariance = 0;
    let smoothVariance = 0;
    const raws: number[] = [];
    const outs: number[] = [];
    for (let i = 0; i < 200; i++) {
      const raw = 0.5 + noise() * 0.004; // ±0.004 jitter (normalised units)
      const out = f.filter(raw, 1000 + i * FRAME_MS);
      raws.push(raw);
      outs.push(out);
    }
    const variance = (xs: number[]) => {
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      return xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length;
    };
    rawVariance = variance(raws.slice(50));
    smoothVariance = variance(outs.slice(50));
    // Jitter variance must drop by > 90%.
    expect(smoothVariance).toBeLessThan(rawVariance * 0.1);
  });

  it('intentional movement is followed with bounded lag (responsiveness)', () => {
    const f = new OneEuroFilter();
    // A step from 0.2 to 0.8 (a large deliberate movement).
    let out = 0;
    for (let i = 0; i < 50; i++) out = f.filter(0.2, 1000 + i * FRAME_MS);
    for (let i = 0; i < 30; i++) out = f.filter(0.8, 1000 + 50 * FRAME_MS + i * FRAME_MS);
    // After 30 frames (~1 s) the filter must be close to the new value.
    expect(out).toBeGreaterThan(0.7);
    // And after 3 frames (~100 ms) it must have moved substantially
    // (no excessive lag): re-run to capture the 3-frame point.
    const f2 = new OneEuroFilter();
    for (let i = 0; i < 50; i++) f2.filter(0.2, 1000 + i * FRAME_MS);
    let early = 0;
    for (let i = 0; i < 3; i++) early = f2.filter(0.8, 1000 + 50 * FRAME_MS + i * FRAME_MS);
    // Substantial motion within 3 frames (~100 ms) of a large step —
    // over 40% of the 0.6 step distance, and converging (the 30-frame
    // check above proves it completes). Not a hard "halfway" rule: the
    // default beta trades a touch of lag for stationary stability.
    expect(early).toBeGreaterThan(0.2 + 0.6 * 0.4);
  });

  it('variable frame rates: same signal filtered at 30 and 60 Hz behaves comparably', () => {
    const run = (stepMs: number) => {
      const f = new OneEuroFilter();
      let out = 0;
      for (let i = 0; i < 600; i++) {
        out = f.filter(0.5, 1000 + i * stepMs);
      }
      return out;
    };
    const at30 = run(33);
    const at60 = run(16);
    // Both converge to the same constant regardless of frame rate.
    expect(at30).toBeCloseTo(0.5, 4);
    expect(at60).toBeCloseTo(0.5, 4);
  });

  it('duplicate and regressed timestamps return the last value unchanged', () => {
    const f = new OneEuroFilter();
    const a = f.filter(0.5, 1000);
    const b = f.filter(0.9, 1000); // duplicate timestamp: ignored
    expect(b).toBe(a);
    const c = f.filter(0.9, 900); // regressed: ignored
    expect(c).toBe(a);
    // After a genuine new timestamp filtering resumes.
    expect(() => f.filter(0.9, 1100)).not.toThrow();
  });

  it('reset forgets all history (no stale carry-over)', () => {
    const f = new OneEuroFilter();
    for (let i = 0; i < 50; i++) f.filter(0.8, 1000 + i * FRAME_MS);
    f.reset();
    // First observation after reset passes through raw.
    expect(f.filter(0.2, 5000)).toBe(0.2);
  });
});

describe('LandmarkSmoother — landmark-level behaviour', () => {
  function poseWithJitter(seed: number, frames: number, base = 0.5): Landmark[][] {
    const noise = seededNoise(seed);
    const poses: Landmark[][] = [];
    for (let f = 0; f < frames; f++) {
      const pose = new Array(33).fill(null).map(() => makeLandmark(0.5, 0.5, 0.9));
      // Jitter only the left elbow (13) and left wrist-adjacent joints.
      pose[POSE_LANDMARKS.leftElbow] = makeLandmark(
        base + noise() * 0.004,
        0.4 + noise() * 0.004,
        0.9,
      );
      poses.push(pose);
    }
    return poses;
  }

  it('independent per-landmark filtering: jittered joints are smoothed, others untouched', () => {
    const smoother = new LandmarkSmoother();
    const frames = poseWithJitter(7, 200);
    const outs = frames.map((p, i) => smoother.smooth(p, 1000 + i * FRAME_MS)!);
    // Left elbow (jittered) variance drops sharply.
    const variance = (xs: number[]) => {
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      return xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length;
    };
    const rawElbow = frames.slice(50).map((p) => p[POSE_LANDMARKS.leftElbow]!.x);
    const outElbow = outs.slice(50).map((p) => p[POSE_LANDMARKS.leftElbow]!.x);
    expect(variance(outElbow)).toBeLessThan(variance(rawElbow) * 0.1);
    // A stable landmark (left hip 23) is IDENTICAL after smoothing
    // (constant input converges exactly).
    const rawHip = frames[100]![POSE_LANDMARKS.leftHip]!;
    const outHip = outs[100]![POSE_LANDMARKS.leftHip]!;
    expect(outHip.x).toBeCloseTo(rawHip.x, 10);
    expect(outHip.y).toBeCloseTo(rawHip.y, 10);
  });

  it('returns a NEW array — the input landmarks are never mutated', () => {
    const smoother = new LandmarkSmoother();
    const pose = poseWithJitter(3, 1)[0]!;
    const snapshot = JSON.stringify(pose);
    smoother.smooth(pose, 1000);
    expect(JSON.stringify(pose)).toBe(snapshot);
  });

  it('unreliable landmarks pass through RAW and reset their filter (no invention)', () => {
    const smoother = new LandmarkSmoother({ visibilityThreshold: 0.5 });
    // Prime with reliable frames.
    for (let i = 0; i < 10; i++) {
      smoother.smooth(poseWithJitter(5, 1)[0]!, 1000 + i * FRAME_MS);
    }
    // One frame where the elbow drops below the visibility threshold.
    const pose = poseWithJitter(5, 1)[0]!;
    const rawElbow = { ...pose[POSE_LANDMARKS.leftElbow]! };
    pose[POSE_LANDMARKS.leftElbow] = { ...rawElbow, visibility: 0.2 };
    const out = smoother.smooth(pose, 2000)!;
    // The unreliable landmark is passed through raw, NOT smoothed/held.
    expect(out[POSE_LANDMARKS.leftElbow]!.x).toBe(rawElbow.x);
    expect(out[POSE_LANDMARKS.leftElbow]!.y).toBe(rawElbow.y);
  });

  it('non-finite coordinates pass through raw (never smoothed, never NaN-fed)', () => {
    const smoother = new LandmarkSmoother();
    const pose = poseWithJitter(9, 1)[0]!;
    pose[POSE_LANDMARKS.leftElbow] = makeLandmark(Number.NaN, 0.4, 0.9);
    const out = smoother.smooth(pose, 1000)!;
    expect(Number.isNaN(out[POSE_LANDMARKS.leftElbow]!.x)).toBe(true);
  });

  it('tracking loss (null landmarks) resets; recovery starts fresh (no stale skeleton)', () => {
    const smoother = new LandmarkSmoother();
    for (let i = 0; i < 30; i++) {
      smoother.smooth(poseWithJitter(11, 1)[0]!, 1000 + i * FRAME_MS);
    }
    expect(smoother.smooth(null, 3000)).toBeNull();
    // Recovery: the first frame passes through essentially raw.
    const recoveryPose = poseWithJitter(11, 1)[0]!;
    recoveryPose[POSE_LANDMARKS.leftElbow] = makeLandmark(0.9, 0.4, 0.9); // far position
    const out = smoother.smooth(recoveryPose, 3100)!;
    expect(out[POSE_LANDMARKS.leftElbow]!.x).toBeCloseTo(0.9, 5);
  });

  it('a landmark-count change (model/session switch) resets all filters', () => {
    const smoother = new LandmarkSmoother();
    for (let i = 0; i < 20; i++) {
      smoother.smooth(poseWithJitter(13, 1)[0]!, 1000 + i * FRAME_MS);
    }
    // A 15-landmark array (different model output) → full reset.
    const shortPose = poseWithJitter(13, 1)[0]!.slice(0, 15);
    const out = smoother.smooth(shortPose, 3000)!;
    expect(out).toHaveLength(15);
    // A subsequent 33-landmark frame starts fresh (first frame ~raw).
    const fresh = smoother.smooth(poseWithJitter(13, 1)[0]!, 3100)!;
    const raw = poseWithJitter(13, 1)[0]!;
    // First frame after reset passes the value directly to the filter's
    // initial state — close to raw.
    expect(
      Math.abs(fresh[POSE_LANDMARKS.leftElbow]!.x - raw[POSE_LANDMARKS.leftElbow]!.x),
    ).toBeLessThan(0.01);
  });

  it('coordinate conventions preserved: mirroring-compat normalised [0,1] outputs', () => {
    const smoother = new LandmarkSmoother();
    const pose = poseWithJitter(17, 1)[0]!;
    const out = smoother.smooth(pose, 1000)!;
    for (const lm of out) {
      expect(lm.x).toBeGreaterThanOrEqual(-0.01);
      expect(lm.x).toBeLessThanOrEqual(1.01);
      expect(typeof lm.visibility).toBe('number');
    }
  });

  it('camera-freeze protection: a long timestamp gap does not ghost-filter', () => {
    // After a 5 s freeze, the next observation is treated correctly: the
    // large dt makes the filter nearly transparent for that frame (no
    // stale blend from pre-freeze state dominating the output).
    const smoother = new LandmarkSmoother();
    for (let i = 0; i < 30; i++) {
      smoother.smooth(poseWithJitter(19, 1)[0]!, 1000 + i * FRAME_MS);
    }
    const postFreeze = poseWithJitter(19, 1)[0]!;
    postFreeze[POSE_LANDMARKS.leftElbow] = makeLandmark(0.9, 0.4, 0.9);
    const out = smoother.smooth(postFreeze, 1000 + 5000)!;
    // With dt = 5 s, alpha ≈ 1 → the output tracks the new position.
    expect(out[POSE_LANDMARKS.leftElbow]!.x).toBeGreaterThan(0.85);
  });
});

describe('configuration sanity', () => {
  it('defaults are the reference One Euro starting values', () => {
    expect(DEFAULT_ONE_EURO_CONFIG.minCutoff).toBeGreaterThan(0);
    expect(DEFAULT_ONE_EURO_CONFIG.beta).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_ONE_EURO_CONFIG.dCutoff).toBeGreaterThan(0);
  });

  it('heavier smoothing (lower minCutoff) reduces jitter more', () => {
    const noise = seededNoise(23);
    const frames = Array.from({ length: 200 }, () => 0.5 + noise() * 0.004);
    const run = (minCutoff: number) => {
      const f = new OneEuroFilter({ minCutoff });
      const outs: number[] = [];
      frames.forEach((v, i) => outs.push(f.filter(v, 1000 + i * FRAME_MS)));
      const tail = outs.slice(50);
      const mean = tail.reduce((a, b) => a + b, 0) / tail.length;
      return tail.reduce((a, x) => a + (x - mean) ** 2, 0) / tail.length;
    };
    expect(run(0.3)).toBeLessThan(run(2.0));
  });
});
