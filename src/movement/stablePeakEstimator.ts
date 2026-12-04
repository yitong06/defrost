/**
 * Experimental stable peak angle estimation (Member 1, Phase 2 —
 * isolated, NOT production).
 *
 * Implements the proposal in docs/session-spike-analysis.md as an
 * INDEPENDENT estimator for diagnostic comparison. The production
 * SessionAggregator.maxMeasuredAngleDeg is untouched; no SessionSummary
 * fields or Firestore records change.
 *
 * Definition (time-based to reduce FPS dependency):
 *   an angle qualifies as the stable peak when observations within a
 *   time window hold it: at least `minDurationMs` of consecutive valid
 *   observations (gaps < maxObservationGapMs) whose angles stay within
 *   `consistencyDeg` of the window's maximum, with a minimum number of
 *   observations for statistical meaningfulness.
 *
 * Safety: only genuine valid observations are used; no value is
 * fabricated; unavailable when evidence is insufficient (returns null).
 * Paused/stopped observations must simply not be fed (the session
 * engine already suppresses them).
 *
 * EXPERIMENTAL ENGINEERING PARAMETERS — the defaults require
 * real-camera validation before any adoption. Known limitations
 * (documented in movement-intelligence.md): rapid genuine movements
 * may not sustain the window; systematic measurement bias passes
 * consistency checks by definition.
 */

import { AngleMeasurement } from './types';

export interface StablePeakConfig {
  /**
   * Angular consistency (deg): the observations within the qualifying
   * window must stay within this band of the window's peak.
   * EXPERIMENTAL.
   */
  consistencyDeg: number;
  /**
   * Minimum sustained duration (ms) at the peak level. Time-based so
   * the estimate is comparable across devices with different inference
   * frame rates. EXPERIMENTAL.
   */
  minDurationMs: number;
  /**
   * Minimum valid observations inside the window (guards against a
   * single-frame fluke on very high frame rates). EXPERIMENTAL.
   */
  minObservations: number;
  /**
   * Maximum gap (ms) between consecutive observations within the
   * window; a larger gap breaks the sequence (tracking interruption).
   */
  maxObservationGapMs: number;
}

export const DEFAULT_STABLE_PEAK_CONFIG: StablePeakConfig = {
  consistencyDeg: 3,
  minDurationMs: 300,
  minObservations: 3,
  maxObservationGapMs: 500,
};

export interface StablePeakState {
  /** The current stable peak estimate (deg) or null when unavailable. */
  stablePeakDeg: number | null;
  /** True while a candidate window is accumulating. */
  candidateActive: boolean;
  /** Highest angle seen inside the current candidate window (deg). */
  candidatePeakDeg: number | null;
}

/**
 * Streaming stable-peak estimator. Feed VALID observations only (angle
 * non-null, session running); invalid/stalled input resets the current
 * candidate — an interrupted sequence can never qualify.
 */
export class StablePeakEstimator {
  private readonly config: StablePeakConfig;
  private windowAngles: number[] = [];
  private windowStart: number | null = null;
  private windowPeak: number | null = null;
  private lastTimestamp: number | null = null;
  private stablePeak: number | null = null;

  constructor(config: Partial<StablePeakConfig> = {}) {
    this.config = { ...DEFAULT_STABLE_PEAK_CONFIG, ...config };
  }

  get state(): StablePeakState {
    return {
      stablePeakDeg: this.stablePeak,
      candidateActive: this.windowStart !== null,
      candidatePeakDeg: this.windowPeak,
    };
  }

  /**
   * Feed one valid observation. Invalid input (null/NaN angle) or a
   * timestamp gap beyond the tolerance resets the candidate window —
   * never combines fragments across tracking interruptions.
   */
  update(angle: AngleMeasurement | null, timestamp: number): StablePeakState {
    const value = angle?.valueDeg;
    if (value === null || value === undefined || !Number.isFinite(value)) {
      this.resetCandidate();
      return this.state;
    }

    if (this.lastTimestamp !== null) {
      const gap = timestamp - this.lastTimestamp;
      if (gap < 0) return this.state; // stale/duplicate: ignore
      if (gap > this.config.maxObservationGapMs) {
        this.resetCandidate(); // interruption breaks the sequence
      }
    }
    this.lastTimestamp = timestamp;

    // The window must stay within the consistency band of its peak: a
    // new, HIGHER angle re-anchors the window (a genuine higher peak
    // restarts qualification at the new level); a LOWER angle outside
    // the band ends the window.
    if (this.windowPeak === null) {
      this.windowStart = timestamp;
      this.windowPeak = value;
      this.windowAngles = [value];
      return this.state;
    }

    if (value > this.windowPeak) {
      // Higher angle: re-anchor at the new peak (no downgrade within a
      // window — the stable peak tracks the best sustained level).
      this.windowPeak = value;
      this.windowStart = timestamp;
      this.windowAngles = [value];
      return this.state;
    }

    if (value >= this.windowPeak - this.config.consistencyDeg) {
      this.windowAngles.push(value);
      const duration = timestamp - (this.windowStart ?? timestamp);
      const qualifies =
        duration >= this.config.minDurationMs &&
        this.windowAngles.length >= this.config.minObservations;
      if (qualifies) {
        // Promote: the sustained peak becomes the stable estimate. It
        // can only rise (a later, lower stable window does not replace
        // a genuine earlier higher one — matches max semantics).
        if (this.stablePeak === null || this.windowPeak > this.stablePeak) {
          this.stablePeak = this.windowPeak;
        }
      }
    } else {
      // Dropped out of the consistency band: window ends.
      this.resetCandidate();
      // Start a fresh candidate at the new lower level.
      this.windowStart = timestamp;
      this.windowPeak = value;
      this.windowAngles = [value];
    }

    return this.state;
  }

  private resetCandidate(): void {
    this.windowAngles = [];
    this.windowStart = null;
    this.windowPeak = null;
  }

  /** Reset for a new session. */
  reset(): void {
    this.resetCandidate();
    this.lastTimestamp = null;
    this.stablePeak = null;
  }
}
