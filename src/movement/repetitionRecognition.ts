/**
 * Automatic repetition recognition for standing shoulder abduction
 * (Member 1, Phase 2 — experimental, isolated from production).
 *
 * A configurable finite state machine over temporal shoulder-angle
 * observations:
 *
 *   resting ⇄ raising → upper-phase → lowering → (cycle complete) → resting
 *
 * Design principles:
 * - OBSERVED movement cycles only: a cycle completes when the angle
 *   rises past the upper threshold (relative to the observed resting
 *   range) and returns below the lower threshold. Completely separate
 *   from any professionally prescribed target — reaching a prescribed
 *   angle is NOT required to count an observed cycle.
 * - HYSTERESIS on both thresholds prevents rapid state switching from
 *   jitter. Thresholds are ANGLE-based (deg) so they are independent of
 *   inference frame rate.
 * - TIME-based minimum phase durations (ms) reduce FPS dependency and
 *   reject isolated spikes (a spike cannot sustain a phase).
 * - Tracking loss resets any INCOMPLETE cycle; completed counts are
 *   preserved. Fragments are never combined across interruptions.
 * - Pause: counting freezes (observations suppressed); counts survive.
 *   Stop is terminal; a new session resets everything.
 *
 * Independent of React and Firebase. No medical interpretation: the
 * output is an observation count, not an assessment of exercise
 * correctness.
 */

import { AngleMeasurement, SessionStatus } from './types';

export type RepetitionPhase =
  | 'resting'
  | 'raising'
  | 'upper'
  | 'lowering'
  | 'lost';

export interface RepetitionConfig {
  /**
   * Angle (deg) the arm must exceed above the observed resting level for
   * the RAISING phase to be recognised. Relative to the session's
   * observed rest angle, so patients with different mobility count
   * their own observed cycles.
   *
   * EXPERIMENTAL ENGINEERING PARAMETER — requires real-world validation.
   */
  raiseDeltaDeg: number;
  /**
   * Hysteresis (deg): after exceeding raiseDelta, the angle must fall
   * this much below the peak before LOWERING is recognised, and must
   * return near the resting level to complete the cycle.
   *
   * EXPERIMENTAL ENGINEERING PARAMETER.
   */
  hysteresisDeg: number;
  /**
   * Minimum duration (ms) the angle must stay in the upper region for
   * the movement to count as a genuine raise (spike rejection,
   * FPS-independent because it is time-based).
   *
   * EXPERIMENTAL ENGINEERING PARAMETER.
   */
  minRaiseDurationMs: number;
  /**
   * Minimum duration (ms) in the lowering phase before a cycle may
   * complete (prevents single-frame dips from completing cycles).
   *
   * EXPERIMENTAL ENGINEERING PARAMETER.
   */
  minLowerDurationMs: number;
  /**
   * Maximum gap (ms) between consecutive valid observations before the
   * current (incomplete) movement resets. Completed counts survive.
   */
  maxObservationGapMs: number;
}

export const DEFAULT_REPETITION_CONFIG: RepetitionConfig = {
  raiseDeltaDeg: 15,
  hysteresisDeg: 10,
  minRaiseDurationMs: 250,
  minLowerDurationMs: 200,
  maxObservationGapMs: 1000,
};

export interface RepetitionResult {
  /** Current movement phase. */
  phase: RepetitionPhase;
  /** Completed observed movement cycles this session. */
  repetitionCount: number;
  /** True when the last observation was valid and fresh. */
  measurementAvailable: boolean;
}

/** One observation offered to the recogniser. */
export interface RepetitionObservation {
  angle: AngleMeasurement | null;
  /** performance.now() timestamp of the observation. */
  timestamp: number;
  /** Session status at the observation (from MovementObservation). */
  status: SessionStatus;
}

/**
 * The repetition recogniser. Feed observations from the session loop;
 * query `result` each frame. One instance per session.
 */
export class RepetitionRecognizer {
  private readonly config: RepetitionConfig;
  private phase: RepetitionPhase = 'resting';
  private count = 0;
  private restAngle: number | null = null;
  private peakAngle: number | null = null;
  private raiseStart: number | null = null;
  private lowerStart: number | null = null;
  private lastValidTimestamp: number | null = null;
  private measurementAvailable = false;
  private stopped = false;

  constructor(config: Partial<RepetitionConfig> = {}) {
    this.config = { ...DEFAULT_REPETITION_CONFIG, ...config };
  }

  get result(): RepetitionResult {
    return {
      phase: this.phase,
      repetitionCount: this.count,
      measurementAvailable: this.measurementAvailable,
    };
  }

  /**
   * Process one observation. Returns the current result (same object
   * semantics as the `result` getter).
   */
  update(observation: RepetitionObservation): RepetitionResult {
    if (this.stopped) return this.result;

    // Pause: counting freezes — no state changes, no count changes.
    // (Observations are normally suppressed while paused; this guard
    // makes the freeze explicit even if a paused observation arrives.)
    if (observation.status === 'paused') {
      this.measurementAvailable = false;
      return this.result;
    }
    if (observation.status === 'stopped') {
      this.stop();
      return this.result;
    }

    // Invalid measurement: tracking lost → reset any incomplete cycle.
    if (
      observation.angle === null ||
      observation.angle.valueDeg === null ||
      !Number.isFinite(observation.angle.valueDeg)
    ) {
      this.onTrackingLost();
      return this.result;
    }

    const angle = observation.angle.valueDeg;
    const t = observation.timestamp;

    // Stale or duplicate timestamps cannot drive phase timing: treat as
    // an observation gap (reset if beyond tolerance).
    if (this.lastValidTimestamp !== null) {
      const gap = t - this.lastValidTimestamp;
      if (gap < 0) return this.result; // stale/duplicate: ignore entirely
      if (gap > this.config.maxObservationGapMs) {
        this.onTrackingLost();
      }
    }
    this.lastValidTimestamp = t;
    this.measurementAvailable = true;

    // Rest baseline: the resting angle anchors the relative thresholds.
    if (this.restAngle === null) {
      this.restAngle = angle;
    }

    switch (this.phase) {
      case 'resting': {
        // Adopt a slowly-updated rest level (only while clearly at rest).
        this.restAngle = this.restAngle * 0.9 + angle * 0.1;
        if (angle > this.restAngle + this.config.raiseDeltaDeg) {
          this.phase = 'raising';
          this.raiseStart = t;
          this.peakAngle = angle;
        }
        break;
      }
      case 'raising': {
        this.peakAngle = Math.max(this.peakAngle ?? angle, angle);
        const raisedLongEnough =
          this.raiseStart !== null &&
          t - this.raiseStart >= this.config.minRaiseDurationMs;
        // Upper phase: angle has held above the threshold for long enough.
        if (raisedLongEnough && angle > this.upperThreshold()) {
          this.phase = 'upper';
        } else if (angle <= this.restAngle + this.config.hysteresisDeg) {
          // Fell back to rest before qualifying → incomplete movement.
          this.resetCycle();
        }
        break;
      }
      case 'upper': {
        this.peakAngle = Math.max(this.peakAngle ?? angle, angle);
        // Lowering recognised once the angle drops by the hysteresis
        // amount below the observed peak (angle-based, not absolute).
        if (angle < (this.peakAngle ?? angle) - this.config.hysteresisDeg) {
          this.phase = 'lowering';
          this.lowerStart = t;
        }
        break;
      }
      case 'lowering': {
        const loweredLongEnough =
          this.lowerStart !== null &&
          t - this.lowerStart >= this.config.minLowerDurationMs;
        if (
          loweredLongEnough &&
          angle <= this.restAngle + this.config.hysteresisDeg
        ) {
          // Complete observed cycle: back near rest after a sustained
          // upper phase. COUNT, then return to resting.
          this.count++;
          this.resetCycle();
        } else if (angle > (this.peakAngle ?? angle) - this.config.hysteresisDeg) {
          // Rose again before completing: still the same upper movement.
          this.phase = 'upper';
        }
        break;
      }
      case 'lost': {
        // Recovery from loss restarts from rest with the cycle reset
        // (onTrackingLost already reset it).
        this.phase = 'resting';
        this.restAngle = angle;
        break;
      }
    }

    return this.result;
  }

  private upperThreshold(): number {
    // The qualifying upper level for a genuine raise: the resting level
    // plus the raise delta — NOT a universal or prescribed angle.
    return (this.restAngle ?? 0) + this.config.raiseDeltaDeg;
  }

  private resetCycle(): void {
    this.phase = 'resting';
    this.peakAngle = null;
    this.raiseStart = null;
    this.lowerStart = null;
  }

  private onTrackingLost(): void {
    this.measurementAvailable = false;
    // Preserve completed counts; discard the incomplete cycle ONLY.
    this.resetCycle();
    this.phase = 'lost';
    this.restAngle = null; // re-anchor at recovery (lighting/distance may vary)
  }

  /** Terminal stop: no further counting in this session. */
  stop(): void {
    this.stopped = true;
    this.measurementAvailable = false;
    this.resetCycle();
    this.phase = 'resting';
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /** Reset for a NEW session: counts and state cleared. */
  reset(): void {
    this.phase = 'resting';
    this.count = 0;
    this.restAngle = null;
    this.peakAngle = null;
    this.raiseStart = null;
    this.lowerStart = null;
    this.lastValidTimestamp = null;
    this.measurementAvailable = false;
    this.stopped = false;
  }
}
