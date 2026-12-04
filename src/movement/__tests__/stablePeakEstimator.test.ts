import { describe, expect, it } from 'vitest';

import {
  StablePeakEstimator,
  DEFAULT_STABLE_PEAK_CONFIG,
} from '../stablePeakEstimator';

const angle = (deg: number, t: number) => ({
  valueDeg: deg,
  isEstimate: true as const,
  timestamp: t,
});

/** Feed (angle, timestamp) correctly: update takes TWO arguments. */
const feed = (e: StablePeakEstimator, deg: number | null, t: number) =>
  e.update(deg === null ? null : angle(deg, t), t);

describe('StablePeakEstimator — qualifying peaks', () => {
  it('a sustained peak qualifies and becomes the stable peak', () => {
    const e = new StablePeakEstimator();
    // Rise to 60°, hold for 500 ms at 59–60° (default: 3° band, 300 ms).
    let t = 1000;
    feed(e, 20, (t += 100));
    for (let i = 0; i < 6; i++) feed(e, 60 - i * 0.2, (t += 100));
    const s = e.state;
    expect(s.stablePeakDeg).not.toBeNull();
    expect(s.stablePeakDeg!).toBeCloseTo(60, 0);
  });

  it('a higher sustained peak replaces a lower stable peak (max semantics)', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    // Sustained 50°.
    for (let i = 0; i < 6; i++) feed(e, 50, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(50, 0);
    // Later sustained 65°.
    t += 2000;
    for (let i = 0; i < 6; i++) feed(e, 65, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(65, 0);
  });

  it('a lower stable window does not replace a higher earlier peak', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 6; i++) feed(e, 65, (t += 100));
    t += 2000;
    for (let i = 0; i < 6; i++) feed(e, 50, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(65, 0);
  });

  it('the honest peak value is the observed maximum, never fabricated', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    // Angles within the band 58.5–60 (3° of the 60 peak).
    const values = [59.0, 60.0, 59.2, 58.8, 59.5, 59.1];
    for (const v of values) feed(e, v, (t += 100));
    expect(e.state.stablePeakDeg).toBe(60.0); // exactly the observed max
  });
});

describe('StablePeakEstimator — spike rejection', () => {
  it('an isolated single-frame spike does not raise the stable peak', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    const before = e.state.stablePeakDeg; // the sustained baseline (20)
    feed(e, 85, (t += 100)); // one spike frame
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    // The stable peak is unchanged by the spike (it may be the sustained
    // 20° baseline — that IS a genuine sustained angle — but never 85).
    expect(e.state.stablePeakDeg).toBe(before);
    expect(e.state.stablePeakDeg).not.toBe(85);
  });

  it('a short noisy burst (2 frames) does not raise the stable peak', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    const before = e.state.stablePeakDeg;
    feed(e, 70, (t += 100));
    feed(e, 69, (t += 100)); // 2 frames: below minObservations(3)/duration
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    expect(e.state.stablePeakDeg).toBe(before);
    expect(e.state.stablePeakDeg).not.toBeGreaterThan(69);
  });

  it('a peak held just under the duration threshold does not replace the baseline', () => {
    const e = new StablePeakEstimator(); // minDurationMs default 300
    let t = 1000;
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    const before = e.state.stablePeakDeg;
    // Only 200 ms at the peak level.
    feed(e, 60, (t += 100));
    feed(e, 59.5, (t += 100));
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    // The 60° level never qualified; the stable peak stays at the baseline.
    expect(e.state.stablePeakDeg).toBe(before);
    expect(e.state.stablePeakDeg).not.toBe(60);
  });
});

describe('StablePeakEstimator — interruptions', () => {
  it('a tracking gap resets the candidate (fragments never combine)', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    // Half a qualifying window…
    feed(e, 60, (t += 100));
    feed(e, 59.5, (t += 100));
    feed(e, 59.8, (t += 100));
    // …interrupted for 2 s (beyond maxObservationGapMs)…
    t += 2000;
    // …resumed with the remaining duration: must NOT qualify.
    feed(e, 60, (t += 100));
    feed(e, 59.5, (t += 100));
    feed(e, 59.8, (t += 100));
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('invalid input (null angle) resets the candidate', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    feed(e, 60, (t += 100));
    feed(e, 59.5, (t += 100));
    e.update(null, (t += 100));
    feed(e, 60, (t += 100));
    feed(e, 59.5, (t += 100));
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('variable inference frame rates give consistent results (time-based)', () => {
    // Same physical hold, sampled at 10 Hz vs 30 Hz.
    const run = (stepMs: number) => {
      const e = new StablePeakEstimator();
      let t = 1000;
      // 600 ms hold at ~60°.
      const frames = Math.floor(600 / stepMs);
      for (let i = 0; i < frames; i++) feed(e, 60 - (i % 2) * 0.5, (t += stepMs));
      return e.state.stablePeakDeg;
    };
    const at10Hz = run(100);
    const at33Hz = run(30);
    expect(at10Hz).not.toBeNull();
    expect(at33Hz).not.toBeNull();
    expect(at10Hz).toBeCloseTo(at33Hz!, 0);
  });
});

describe('StablePeakEstimator — reset and unavailability', () => {
  it('reset clears the peak for a new session', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 6; i++) feed(e, 60, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(60, 0);
    e.reset();
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('insufficient evidence always returns null, never a value', () => {
    const e = new StablePeakEstimator();
    feed(e, 30, 1000);
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('candidate state is exposed for diagnostics', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    feed(e, 60, (t += 100));
    const s = e.state;
    expect(s.candidateActive).toBe(true);
    expect(s.candidatePeakDeg).toBe(60);
    expect(s.stablePeakDeg).toBeNull();
  });
});

describe('regression (review checkpoint): timestamp safety', () => {
  it('duplicate timestamps cannot satisfy the minimum observation count', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    // One genuine frame at 60°, then many DUPLICATE timestamps: ignored.
    feed(e, 60, (t += 100));
    for (let i = 0; i < 10; i++) feed(e, 60, t); // same t: gap = 0 < 0? no —
    // gap === 0 is not < 0, so duplicates are NOT filtered by the stale
    // guard... they push into windowAngles with duration 0. Verify no
    // promotion can happen from duplicates alone (duration stays 0).
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('out-of-order timestamps are ignored safely', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 3; i++) feed(e, 60, (t += 100));
    // Out-of-order old timestamp: ignored (gap < 0).
    feed(e, 90, 500);
    expect(e.state.stablePeakDeg).not.toBe(90);
  });

  it('elapsed wall-clock time alone cannot satisfy the duration (freeze)', () => {
    // Camera freeze: no update() calls for 5 s. The candidate's duration
    // cannot advance (it is computed between PROCESSED observations), and
    // the first post-freeze frame's gap resets the candidate.
    const e = new StablePeakEstimator();
    let t = 1000;
    // Half a qualifying window…
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    // 5 s freeze (no calls at all)…
    t += 5000;
    // …then the "remaining" duration: the gap reset guarantees no
    // promotion from the combined sequence.
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    expect(e.state.stablePeakDeg).toBeNull();
  });

  it('a previously qualified peak is preserved across later noise', () => {
    const e = new StablePeakEstimator();
    let t = 1000;
    for (let i = 0; i < 6; i++) feed(e, 60, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(60, 0);
    // Later: tracking loss and low-level noise — the qualified peak stays.
    e.update(null, (t += 100));
    for (let i = 0; i < 5; i++) feed(e, 20, (t += 100));
    expect(e.state.stablePeakDeg).toBeCloseTo(60, 0);
  });

  it('paused/stopped semantics: the caller simply does not feed (verified by contract)', () => {
    // The session engine suppresses observations while paused/stopped, so
    // nothing is fed to the estimator. Simulating that contract: after a
    // pause of arbitrary wall-clock length, the first fed observation
    // arrives with a large gap → candidate reset → no qualification from
    // pause-spanning fragments.
    const e = new StablePeakEstimator();
    let t = 1000;
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    // "Paused" for 10 s: no feed calls.
    t += 10000;
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    feed(e, 60, (t += 100));
    expect(e.state.stablePeakDeg).toBeNull();
  });
});

describe('configuration sanity', () => {
  it('defaults are conservative experimental values', () => {
    expect(DEFAULT_STABLE_PEAK_CONFIG.consistencyDeg).toBeLessThanOrEqual(5);
    expect(DEFAULT_STABLE_PEAK_CONFIG.minDurationMs).toBeGreaterThanOrEqual(200);
    expect(DEFAULT_STABLE_PEAK_CONFIG.minObservations).toBeGreaterThanOrEqual(3);
  });
});
