/**
 * One Euro Filter for landmark-level visual smoothing (Member 1).
 *
 * Reference implementation: https://github.com/casiez/OneEuroFilter
 * (Casiez, Roussel, Vogel — CHI 2012: "1€ filter: a simple speed-based
 * low-pass filter for noisy input in interactive systems").
 *
 * Purpose: reduce visible landmark jitter while the patient is
 * STATIONARY, while remaining responsive during intentional movement —
 * the classic adaptive trade-off the One Euro Filter is designed for.
 * The filter's cutoff adapts to speed: low speed → heavy smoothing
 * (jitter vanishes); high speed → light smoothing (no lag).
 *
 * IMPORTANT SCOPE (visual only): this module smooths the SKELETON
 * RENDERING. It is NOT applied to shoulder-angle measurements,
 * reference capture, repetition recognition or session summaries —
 * those consume raw observations (docs/movement-intelligence.md).
 *
 * Safety properties:
 * - Unreliable landmarks (below the visibility threshold) are NOT
 *   smoothed, interpolated or held — the caller hides them (existing
 *   renderer behaviour).
 * - The filter resets immediately on tracking loss / session change,
 *   so no stale positions are ever emitted as current.
 * - No interpolation of MISSING frames: only genuine observed frames
 *   are filtered.
 */

import { Landmark, landmarkVisibilityScore } from './types';

/** One Euro Filter parameters (per-axis, applied to x/y/z). */
export interface OneEuroFilterConfig {
  /**
   * Minimum cutoff frequency (Hz). LOWER = more smoothing at low speeds
   * (stationary). The jitter-reduction knob. Default 1.0.
   *
   * ENGINEERING DEFAULT — tune with the diagnostics comparison page.
   */
  minCutoff: number;
  /**
   * Cutoff slope: how quickly the cutoff rises with speed. HIGHER =
   * more responsiveness during movement. Default 0.007.
   *
   * ENGINEERING DEFAULT.
   */
  beta: number;
  /**
   * Derivative cutoff frequency (Hz), filters the speed estimate.
   * Default 1.0. ENGINEERING DEFAULT.
   */
  dCutoff: number;
}

export const DEFAULT_ONE_EURO_CONFIG: OneEuroFilterConfig = {
  minCutoff: 1.0,
  beta: 0.007,
  dCutoff: 1.0,
};

/** Single-axis exponential filter with speed-adaptive cutoff. */
class LowPassFilter {
  private hatX: number | null = null;

  filter(x: number, alpha: number): number {
    this.hatX = this.hatX === null ? x : alpha * x + (1 - alpha) * this.hatX;
    return this.hatX;
  }

  get last(): number | null {
    return this.hatX;
  }

  reset(): void {
    this.hatX = null;
  }
}

/** Alpha for a given cutoff frequency and time interval (Euler step). */
function alphaFor(cutoffHz: number, dtSeconds: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSeconds);
}

/**
 * One-dimensional One Euro Filter. Timestamps must be strictly
 * increasing; duplicate/regressed timestamps are ignored (the last
 * filtered value is returned unchanged).
 */
export class OneEuroFilter {
  private readonly config: OneEuroFilterConfig;
  private x = new LowPassFilter();
  private dx = new LowPassFilter();
  private lastTime: number | null = null;

  constructor(config: Partial<OneEuroFilterConfig> = {}) {
    this.config = { ...DEFAULT_ONE_EURO_CONFIG, ...config };
  }

  /**
   * Filter one value at the given timestamp (ms, any monotonic clock).
   * Returns the filtered value; returns the raw value when it is the
   * first observation after a reset.
   */
  filter(value: number, timestampMs: number): number {
    if (this.lastTime !== null) {
      const dt = (timestampMs - this.lastTime) / 1000;
      if (dt <= 0) {
        // Duplicate or regressed timestamp: no new information.
        const last = this.x.last;
        return last ?? value;
      }
      const dValue = this.x.last === null ? 0 : (value - this.x.last) / dt;
      const edValue = this.dx.filter(dValue, alphaFor(this.config.dCutoff, dt));
      const cutoff =
        this.config.minCutoff + this.config.beta * Math.abs(edValue);
      this.lastTime = timestampMs;
      return this.x.filter(value, alphaFor(cutoff, dt));
    }
    this.lastTime = timestampMs;
    return this.x.filter(value, 1);
  }

  reset(): void {
    this.x.reset();
    this.dx.reset();
    this.lastTime = null;
  }
}

/**
 * Landmark-array-level wrapper: ONE independent One Euro Filter per
 * axis per landmark (33 landmarks × 3 axes). Visibility is passed
 * through UNsmoothed (reliability gating must use the real score).
 *
 * Safety: an unreliable landmark (visibility below threshold) resets
 * that landmark's filters and returns the RAW landmark so the caller's
 * existing hide-if-unreliable logic applies — smoothing never invents
 * or interpolates a position for a landmark the camera cannot see.
 */
export class LandmarkSmoother {
  private readonly config: OneEuroFilterConfig;
  private readonly visibilityThreshold: number;
  private filters: Array<[OneEuroFilter, OneEuroFilter, OneEuroFilter]> = [];

  constructor(options: {
    minCutoff?: number;
    beta?: number;
    dCutoff?: number;
    visibilityThreshold?: number;
  } = {}) {
    this.config = {
      minCutoff: options.minCutoff ?? DEFAULT_ONE_EURO_CONFIG.minCutoff,
      beta: options.beta ?? DEFAULT_ONE_EURO_CONFIG.beta,
      dCutoff: options.dCutoff ?? DEFAULT_ONE_EURO_CONFIG.dCutoff,
    };
    this.visibilityThreshold = options.visibilityThreshold ?? 0.5;
  }

  /**
   * Smooth one frame of landmarks. Returns a NEW array (the input is
   * never mutated). Landmark count is fixed at first use (33); a
   * different count resets all filters (model/session change).
   */
  smooth(landmarks: Landmark[] | null, timestampMs: number): Landmark[] | null {
    if (!landmarks || landmarks.length === 0) {
      // Tracking lost entirely: reset so stale positions never survive.
      this.reset();
      return null;
    }
    if (this.filters.length !== landmarks.length) {
      this.reset();
      this.filters = landmarks.map(
        () =>
          [
            new OneEuroFilter(this.config),
            new OneEuroFilter(this.config),
            new OneEuroFilter(this.config),
          ] as [OneEuroFilter, OneEuroFilter, OneEuroFilter],
      );
    }

    return landmarks.map((lm, i) => {
      // Coordinate validity: non-finite positions are never smoothed.
      if (
        !Number.isFinite(lm.x) ||
        !Number.isFinite(lm.y) ||
        !Number.isFinite(lm.z)
      ) {
        this.resetLandmark(i);
        return lm;
      }
      // Reliability gate: unreliable landmarks are NOT smoothed —
      // pass through raw so the renderer hides them (existing logic).
      if (landmarkVisibilityScore(lm) < this.visibilityThreshold) {
        this.resetLandmark(i);
        return lm;
      }
      const [fx, fy, fz] = this.filters[i]!;
      return {
        x: fx.filter(lm.x, timestampMs),
        y: fy.filter(lm.y, timestampMs),
        z: fz.filter(lm.z, timestampMs),
        visibility: lm.visibility,
      };
    });
  }

  /** Reset all filters (tracking loss, camera/model/session change). */
  reset(): void {
    this.filters = [];
  }

  private resetLandmark(i: number): void {
    const f = this.filters[i];
    if (f) {
      f[0].reset();
      f[1].reset();
      f[2].reset();
    }
  }
}
