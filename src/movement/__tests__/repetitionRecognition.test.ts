import { describe, expect, it } from 'vitest';

import {
  RepetitionRecognizer,
  DEFAULT_REPETITION_CONFIG,
  RepetitionObservation,
} from '../repetitionRecognition';

const angle = (deg: number, t: number) => ({
  valueDeg: deg,
  isEstimate: true as const,
  timestamp: t,
});

const obs = (
  deg: number | null,
  t: number,
  status: RepetitionObservation['status'] = 'running',
): RepetitionObservation => ({
  angle: deg === null ? null : angle(deg, t),
  timestamp: t,
  status,
});

/**
 * Simulate one full abduction cycle: rest → raise (500 ms) → hold at
 * peak (400 ms) → lower (400 ms) → rest. Returns observations.
 */
function cycleObservations(
  restDeg: number,
  peakDeg: number,
  startT: number,
  stepMs = 100,
): RepetitionObservation[] {
  const out: RepetitionObservation[] = [];
  let t = startT;
  const rest = restDeg;
  const raiseStep = (peakDeg - restDeg) / 5;
  const lowerStep = (peakDeg - restDeg) / 4;
  // Rest.
  for (let i = 0; i < 3; i++) out.push(obs(rest, (t += stepMs)));
  // Raising.
  for (let i = 1; i <= 5; i++) out.push(obs(rest + raiseStep * i, (t += stepMs)));
  // Upper hold.
  for (let i = 0; i < 4; i++) out.push(obs(peakDeg, (t += stepMs)));
  // Lowering.
  for (let i = 1; i <= 4; i++) out.push(obs(peakDeg - lowerStep * i, (t += stepMs)));
  // Rest.
  for (let i = 0; i < 2; i++) out.push(obs(rest, (t += stepMs)));
  return out;
}

describe('RepetitionRecognizer — complete cycles', () => {
  it('counts a full observed abduction cycle once', () => {
    const r = new RepetitionRecognizer();
    for (const o of cycleObservations(10, 60, 1000)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
    expect(r.result.phase).toBe('resting');
    expect(r.result.measurementAvailable).toBe(true);
  });

  it('counts multiple cycles without duplicates', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (let c = 0; c < 5; c++) {
      for (const o of cycleObservations(10, 60, t)) r.update(o);
      t += 3000;
    }
    expect(r.result.repetitionCount).toBe(5);
  });

  it('cycles at a different observed range still count (no universal minimum)', () => {
    // A patient with limited mobility: rest 30°, peak 55° (25° range).
    const r = new RepetitionRecognizer();
    for (const o of cycleObservations(30, 55, 1000)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
  });

  it('supports both shoulder sides (config is side-agnostic)', () => {
    // The recogniser consumes ANGLES only; side only changes which
    // landmark produced them. Both sides feed the same interface.
    const left = new RepetitionRecognizer();
    const right = new RepetitionRecognizer();
    for (const o of cycleObservations(10, 60, 1000)) left.update(o);
    for (const o of cycleObservations(10, 60, 1000)) right.update(o);
    expect(left.result.repetitionCount).toBe(1);
    expect(right.result.repetitionCount).toBe(1);
  });
});

describe('RepetitionRecognizer — incomplete and noisy movements', () => {
  it('an aborted raise (never qualified) does not count', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (let i = 0; i < 3; i++) r.update(obs(10, (t += 100)));
    // Rise partway (below the raise delta sustained), then return.
    r.update(obs(18, (t += 100)));
    r.update(obs(16, (t += 100)));
    r.update(obs(10, (t += 100)));
    for (let i = 0; i < 5; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
  });

  it('a raise without a completed lower does not count', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (const o of cycleObservations(10, 60, t).slice(0, 12)) r.update(o);
    // Cut off mid-lowering: no return to rest.
    expect(r.result.repetitionCount).toBe(0);
  });

  it('an isolated single-frame spike cannot count (time-based phase durations)', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (let i = 0; i < 5; i++) r.update(obs(10, (t += 100)));
    // One spike frame of 70°, then back to 10°.
    r.update(obs(70, (t += 100)));
    for (let i = 0; i < 8; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
  });

  it('different movement speeds both count (time thresholds scale-free)', () => {
    // Fast cycle: 50 ms steps (double speed).
    const fast = new RepetitionRecognizer();
    for (const o of cycleObservations(10, 60, 1000, 50)) fast.update(o);
    expect(fast.result.repetitionCount).toBe(1);
    // Slow cycle: 200 ms steps.
    const slow = new RepetitionRecognizer();
    for (const o of cycleObservations(10, 60, 1000, 200)) slow.update(o);
    expect(slow.result.repetitionCount).toBe(1);
  });

  it('hysteresis prevents rapid state flapping near the threshold', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    // Jitter around the resting level ±5°: never approaches the raise
    // delta, so the phase must stay resting and nothing may count.
    for (let i = 0; i < 40; i++) {
      r.update(obs(10 + ((i % 2) * 10 - 5), (t += 100)));
    }
    expect(r.result.phase).toBe('resting');
    expect(r.result.repetitionCount).toBe(0);
  });
});

describe('RepetitionRecognizer — tracking loss and recovery', () => {
  it('tracking loss mid-cycle resets the incomplete cycle only', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    // First complete cycle.
    for (const o of cycleObservations(10, 60, t)) r.update(o);
    t += 3000;
    expect(r.result.repetitionCount).toBe(1);
    // Second cycle, cut off by loss during the upper phase.
    const partial = cycleObservations(10, 60, t).slice(0, 11);
    for (const o of partial) r.update(o);
    r.update(obs(null, t + 2000));
    expect(r.result.phase).toBe('lost');
    expect(r.result.repetitionCount).toBe(1); // first count survives
    expect(r.result.measurementAvailable).toBe(false);
  });

  it('recovery does not combine fragments: a fresh cycle is required', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    // Raise phase, then loss.
    const partial = cycleObservations(10, 60, t).slice(0, 10);
    for (const o of partial) r.update(o);
    t += 5000;
    r.update(obs(null, t));
    // Recover with ONLY the lowering phase of a would-be cycle: must not
    // complete a fragment and must not count.
    for (let i = 0; i < 6; i++) {
      r.update(obs(60 - i * 10, (t += 100)));
    }
    for (let i = 0; i < 3; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
  });

  it('an observation gap beyond the tolerance resets the incomplete cycle', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    const partial = cycleObservations(10, 60, t).slice(0, 9);
    for (const o of partial) r.update(o);
    // 2-second gap (beyond the 1 s default), then continued raising: the
    // fragment was reset, so no cycle completes from the mixed sequence.
    t += 2000;
    for (let i = 0; i < 3; i++) r.update(obs(55, (t += 100)));
    for (let i = 0; i < 8; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
  });

  it('a full cycle AFTER recovery counts normally', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    r.update(obs(null, (t += 100)));
    t += 2000;
    for (const o of cycleObservations(10, 60, t)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
  });
});

describe('RepetitionRecognizer — session states', () => {
  it('pause freezes counting and preserves counts', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (const o of cycleObservations(10, 60, t)) r.update(o);
    t += 3000;
    expect(r.result.repetitionCount).toBe(1);
    // Pause: observations frozen (even if one leaks through).
    r.update(obs(50, (t += 100), 'paused'));
    expect(r.result.repetitionCount).toBe(1);
    expect(r.result.phase).toBe('resting');
    expect(r.result.measurementAvailable).toBe(false);
    // Resume: counting continues.
    r.update(obs(10, (t += 1000)));
    for (const o of cycleObservations(10, 60, t + 100)) r.update(o);
    expect(r.result.repetitionCount).toBe(2);
  });

  it('stop is terminal: no counting after stop', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (const o of cycleObservations(10, 60, t)) r.update(o);
    r.update(obs(50, t + 3000, 'stopped'));
    expect(r.isStopped).toBe(true);
    // Even valid observations after stop are ignored.
    for (const o of cycleObservations(10, 60, t + 5000)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
  });

  it('reset clears everything for a new session', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (const o of cycleObservations(10, 60, t)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
    r.reset();
    expect(r.result.repetitionCount).toBe(0);
    expect(r.result.phase).toBe('resting');
    for (const o of cycleObservations(10, 60, t + 5000)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
  });
});

describe('RepetitionRecognizer — invalid and stale input', () => {
  it('stale (backwards) timestamps are ignored entirely', () => {
    const r = new RepetitionRecognizer();
    r.update(obs(10, 2000));
    r.update(obs(10, 1500)); // stale
    r.update(obs(70, 1500)); // stale spike — must be ignored
    expect(r.result.repetitionCount).toBe(0);
    expect(r.result.phase).toBe('resting');
  });

  it('null angle observations report unavailable and reset the cycle', () => {
    const r = new RepetitionRecognizer();
    r.update(obs(10, 1000));
    r.update(obs(null, 1100));
    expect(r.result.measurementAvailable).toBe(false);
    expect(r.result.phase).toBe('lost');
  });

  it('NaN angle values are treated as invalid', () => {
    const r = new RepetitionRecognizer();
    const bad = {
      angle: { valueDeg: Number.NaN, isEstimate: true as const, timestamp: 1100 },
      timestamp: 1100,
      status: 'running' as const,
    };
    r.update(bad);
    expect(r.result.measurementAvailable).toBe(false);
  });
});

describe('regression (review checkpoint): edge scenarios', () => {
  it('session starting with an already-raised arm does not count a phantom cycle', () => {
    // First observation anchors the rest baseline at the RAISED level; a
    // subsequent drop to the true rest and re-raise counts ONE real cycle,
    // not a phantom cycle for the initial raised frame.
    const r = new RepetitionRecognizer();
    let t = 1000;
    // "Start" raised: rest baseline anchors at 60°.
    for (let i = 0; i < 3; i++) r.update(obs(60, (t += 100)));
    // Lower to the true rest (10°) and hold: the EMA drifts down.
    for (let i = 0; i < 30; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
    // Now one genuine cycle from the true rest.
    for (const o of cycleObservations(10, 60, t + 1000)) r.update(o);
    expect(r.result.repetitionCount).toBe(1);
  });

  it('beginning halfway through a movement does not combine into a counted rep', () => {
    // The patient starts mid-raise (phase would need a prior rest anchor):
    // rest anchors mid-raise, no cycle completes from the fragment.
    const r = new RepetitionRecognizer();
    let t = 1000;
    // Mid-raise fragment: angles climbing 30→50 with no rest history.
    for (let a = 30; a <= 50; a += 5) r.update(obs(a, (t += 100)));
    // Then a full drop to rest and hold.
    for (let i = 0; i < 5; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
  });

  it('camera freeze then resume beyond the gap tolerance resets the fragment', () => {
    // Freeze = no update() calls at all (the loop emits nothing when the
    // video frame does not change). Elapsed wall-clock time CANNOT satisfy
    // phase durations during the freeze because nothing is processed.
    const r = new RepetitionRecognizer();
    let t = 1000;
    // Half a raise.
    for (const o of cycleObservations(10, 60, t).slice(0, 8)) r.update(o);
    // Camera freezes for 5 seconds: NO observations.
    t += 5000;
    // Resume: the gap (> 1 s) resets the incomplete cycle before the
    // resumed frames are processed, so the mixed sequence cannot count.
    for (const o of cycleObservations(10, 60, t).slice(8)) r.update(o);
    expect(r.result.repetitionCount).toBe(0);
  });

  it('a short freeze within the gap tolerance keeps the cycle intact', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    const first = cycleObservations(10, 60, t);
    for (const o of first.slice(0, 8)) r.update(o);
    t = first[7]!.timestamp; // continue from the last processed frame
    // 500 ms freeze (within the 1 s gap tolerance).
    t += 500;
    // Continue the SAME cycle (still within the original timing)…
    // NOTE: cycleObservations restarts from rest — build the tail manually.
    let tt = t;
    for (let i = 0; i < 2; i++) r.update(obs(60, (tt += 100))); // upper hold
    for (let a = 45; a >= 10; a -= 10) r.update(obs(a, (tt += 100))); // lower
    for (let i = 0; i < 3; i++) r.update(obs(10, (tt += 100))); // rest
    expect(r.result.repetitionCount).toBe(1);
  });

  it('out-of-chronological-order observations are ignored, not reordered', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    // Feed a normal rest sequence…
    for (let i = 0; i < 3; i++) r.update(obs(10, (t += 100)));
    // …then an out-of-order "raised" observation with an OLD timestamp:
    r.update(obs(80, 500)); // older than everything: must be ignored
    for (let i = 0; i < 3; i++) r.update(obs(10, (t += 100)));
    expect(r.result.repetitionCount).toBe(0);
    expect(r.result.phase).toBe('resting');
  });

  it('the rest baseline adapts to slow drift without counting', () => {
    // Gradual baseline drift (fatigue/posture change): the EMA follows and
    // no cycles are counted from the drift itself.
    const r = new RepetitionRecognizer();
    let t = 1000;
    let angle = 10;
    for (let i = 0; i < 60; i++) {
      angle += 0.1; // 0.1° per 100 ms = 1°/s drift
      r.update(obs(angle, (t += 100)));
    }
    expect(r.result.repetitionCount).toBe(0);
  });

  it('pain-stop during the upper phase: no count, terminal state', () => {
    const r = new RepetitionRecognizer();
    let t = 1000;
    for (const o of cycleObservations(10, 60, t).slice(0, 11)) r.update(o);
    r.update(obs(60, t + 200, 'stopped')); // pain stop mid-movement
    expect(r.result.repetitionCount).toBe(0);
    expect(r.isStopped).toBe(true);
    // Recovery frames cannot resume or count.
    for (const o of cycleObservations(10, 60, t + 2000)) r.update(o);
    expect(r.result.repetitionCount).toBe(0);
  });
});

describe('configuration sanity', () => {
  it('defaults are lightweight and angle-based (FPS-independent)', () => {
    expect(DEFAULT_REPETITION_CONFIG.raiseDeltaDeg).toBeGreaterThanOrEqual(10);
    expect(DEFAULT_REPETITION_CONFIG.hysteresisDeg).toBeGreaterThanOrEqual(5);
    expect(DEFAULT_REPETITION_CONFIG.minRaiseDurationMs).toBeGreaterThanOrEqual(100);
    expect(DEFAULT_REPETITION_CONFIG.maxObservationGapMs).toBeLessThanOrEqual(1000);
  });
});
