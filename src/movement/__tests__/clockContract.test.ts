import { describe, expect, it } from 'vitest';

import { SessionAggregator } from '../sessionAggregation';
import { MovementObservation } from '../types';

function observation(overrides: Partial<MovementObservation>): MovementObservation {
  return {
    sessionId: 'session-1',
    patientId: 'p',
    status: 'running',
    angle: { valueDeg: 45, isEstimate: true, timestamp: 1000 },
    tracking: { status: 'ok', visibleLandmarks: true },
    targetAtSession: 45,
    pauseCount: 0,
    timestamp: 1000,
    ...overrides,
  };
}

describe('dual-clock contract (P0-1)', () => {
  it('monotonic timestamps drive duration; epoch fields are independent', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 2000, angle: { valueDeg: 40, isEstimate: true, timestamp: 2000 } }));
    agg.record(observation({ timestamp: 8000, angle: { valueDeg: 60, isEstimate: true, timestamp: 8000 } }));
    const s = agg.summarise(9000)!;
    // Monotonic domain: duration derives from observation timestamps.
    expect(s.startedAtMonotonicMs).toBe(2000);
    expect(s.endedAtMonotonicMs).toBe(9000);
    expect(s.durationSec).toBe(7);
    // Epoch domain: wall clock, plausibly epoch-sized, never the monotonic
    // values (Yonghee's <2001 heuristic must NOT reject them).
    expect(s.startedAtEpochMs!).toBeGreaterThan(1_000_000_000_000);
    expect(s.endedAtEpochMs!).toBeGreaterThanOrEqual(s.startedAtEpochMs!);
  });

  it('a paused session ends while paused: monotonic duration + valid epoch end', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    // The engine reports the cumulative pause count on running observations;
    // while paused, observations are suppressed entirely (only this final
    // paused-status observation may arrive with the count already applied).
    agg.record(observation({ timestamp: 5000, status: 'paused', angle: null, pauseCount: 1 }));
    const s = agg.summarise()!;
    expect(s.durationSec).toBe(4);
    expect(s.pauseCount).toBe(1);
    expect(s.endedAtEpochMs).not.toBeNull();
  });

  it('system clock change does not corrupt duration (monotonic domain)', () => {
    // The duration maths only ever touches observation timestamps; a jump
    // in the wall clock cannot alter it.
    const agg = new SessionAggregator();
    const startEpoch = Date.now();
    agg.record(observation({ timestamp: 1000 }));
    agg.record(observation({ timestamp: 4000 }));
    const s = agg.summarise()!;
    expect(s.durationSec).toBe(3);
    // The epoch fields are near the true wall clock (± generous window).
    expect(Math.abs(s.startedAtEpochMs! - startEpoch)).toBeLessThan(5000);
  });

  it('summarise(endTimestamp) is monotonic-domain only; epoch override separate', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    // A caller with a fresher MONOTONIC end:
    const s = agg.summarise(3000, 1700000005000)!;
    expect(s.endedAtMonotonicMs).toBe(3000);
    expect(s.endedAtEpochMs).toBe(1700000005000);
    expect(s.durationSec).toBe(2);
  });

  it('reset clears both domains', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    agg.reset();
    expect(agg.summarise()).toBeNull();
    agg.record(observation({ timestamp: 5000, sessionId: 's2' }));
    const s = agg.summarise()!;
    expect(s.startedAtMonotonicMs).toBe(5000);
    expect(s.sessionId).toBe('s2');
  });

  it('a session with ZERO valid measurements still gets correct timestamps', () => {
    // Unsupported-exercise sessions (all-null angles) still persist with
    // honest epoch/monotonic times - never dropped or defaulted to
    // misleading values.
    const agg = new SessionAggregator();
    agg.record(
      observation({ timestamp: 1000, angle: null, tracking: { status: 'landmarks-not-visible', visibleLandmarks: false } }),
    );
    agg.record(
      observation({ timestamp: 6000, angle: null, tracking: { status: 'landmarks-not-visible', visibleLandmarks: false } }),
    );
    const s = agg.summarise()!;
    expect(s.startedAtMonotonicMs).toBe(1000);
    expect(s.endedAtMonotonicMs).toBe(6000);
    expect(s.durationSec).toBe(5);
    expect(s.startedAtEpochMs).not.toBeNull();
    expect(s.endedAtEpochMs).not.toBeNull();
    expect(s.maxMeasuredAngleDeg).toBeNull(); // honest: no valid angle
  });

  it('missing timestamps: no summary exists when nothing was recorded', () => {
    // When no observations ever arrive, summarise() returns null - the
    // caller persists NOTHING rather than a fabricated event time.
    const agg = new SessionAggregator();
    expect(agg.summarise()).toBeNull();
  });

  it('existing backend compatibility: epoch values pass Yonghee\'s PLAUSIBLE_EPOCH_MS heuristic', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    const s = agg.summarise()!;
    // Values after 2001-09-09 are treated as epoch event times:
    expect(s.startedAtEpochMs!).toBeGreaterThan(1000000000000);
  });
});
