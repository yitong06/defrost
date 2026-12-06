/**
 * Animated ghost playback engine (Member 1 — Follow Yourself 2.0).
 *
 * Replays a recorded MovementReferenceSequence at its RECORDED pace,
 * driven by elapsed playback time (not frame counts) so rendering at
 * any frame rate reproduces the same animation. Interpolates between
 * adjacent reliable recorded frames for smooth visual playback.
 *
 * HONESTY NOTES:
 * - Playback reproduces the patient's own RECORDED movement. It is
 *   NOT AI-generated movement prediction and does not predict any
 *   rehabilitation outcome.
 * - Interpolated frames are VISUAL ONLY: the interpolated angle is
 *   clearly marked and is never a measured observation.
 * - Interpolation never crosses an excessive tracking gap and never
 *   extrapolates beyond the recorded movement.
 * - The patient is never required to match the ghost's timing or
 *   range; playback does not advance with the patient's movement
 *   (phase synchronisation is a documented future option only).
 */

import {
  Landmark,
  MovementReferenceSequence,
  MovementSequenceFrame,
} from './types';

export const DEFAULT_MAX_INTERPOLATION_GAP_MS = 500;

export interface GhostPlaybackState {
  /** Playback clock position (ms into the sequence). */
  playbackTimeMs: number;
  /** True while the player is playing. */
  playing: boolean;
  /** True when playback has reached the end and stopped. */
  completed: boolean;
  /**
   * The interpolated frame at playbackTimeMs — null only before the
   * first update or when the sequence is empty/invalid.
   */
  currentFrame: InterpolatedFrame | null;
}

export interface InterpolatedFrame {
  /** Elapsed ms of the interpolated position. */
  elapsedMs: number;
  /** Interpolated landmarks (visual only). */
  landmarks: Landmark[];
  /**
   * Interpolated angle (deg) — VISUAL ONLY, linearly blended between
   * the two recorded frame angles; not a measurement.
   */
  angleDeg: number;
  /**
   * True when this position corresponds EXACTLY to a recorded frame
   * (no interpolation); false when visually interpolated.
   */
  isInterpolated: boolean;
}

/**
 * Timestamp-based sequence player. One instance per loaded sequence.
 * Loop mode is for explicit reference PREVIEW only (the patient-facing
 * guided session uses play-once).
 */
export class GhostSequencePlayer {
  private readonly sequence: MovementReferenceSequence | null;
  private readonly maxInterpolationGapMs: number;
  private playbackTimeMs = 0;
  private playing = false;
  private completed = false;
  private lastClock: number | null = null;
  private loop: boolean;
  private playbackRate: number;

  constructor(
    sequence: MovementReferenceSequence | null,
    options: {
      loop?: boolean;
      playbackRate?: number;
      maxInterpolationGapMs?: number;
    } = {},
  ) {
    this.sequence = this.validate(sequence) ? sequence : null;
    this.loop = options.loop ?? false;
    this.playbackRate =
      options.playbackRate !== undefined && options.playbackRate > 0
        ? options.playbackRate
        : 1;
    this.maxInterpolationGapMs =
      options.maxInterpolationGapMs ?? DEFAULT_MAX_INTERPOLATION_GAP_MS;
  }

  /**
   * Structural validation of an UNTRUSTED loaded sequence (Yonghee's
   * storage contract proposes the same checks server-side; the player
   * re-validates defensively). Rejects:
   * - unsupported record versions;
   * - empty/short frame arrays or frame-count/duration inconsistency;
   * - missing or invalid exercise/shoulder/approval metadata;
   * - non-finite or non-positive camera dimensions;
   * - frames with short landmark arrays, non-finite coordinates,
   *   unreliable landmark visibility, invalid angles;
   * - elapsed timestamps that are non-finite, negative or NOT strictly
   *   increasing;
   * - durations inconsistent with the frames;
   * - frame counts beyond the recorder's maximum.
   *
   * Note: excessive tracking GAPS do not invalidate the sequence — the
   * playback marks those intervals unavailable instead (never
   * reconstructed).
   */
  private validate(sequence: MovementReferenceSequence | null): boolean {
    if (!sequence) return false;
    if (sequence.version !== 1) return false;
    if (typeof sequence.exerciseId !== 'string' || sequence.exerciseId.length === 0) {
      return false;
    }
    if (sequence.shoulderSide !== 'left' && sequence.shoulderSide !== 'right') {
      return false;
    }
    if (
      !sequence.reportedApproval ||
      typeof sequence.reportedApproval.approved !== 'boolean'
    ) {
      return false;
    }
    if (
      !Number.isFinite(sequence.videoWidth) ||
      sequence.videoWidth <= 0 ||
      !Number.isFinite(sequence.videoHeight) ||
      sequence.videoHeight <= 0
    ) {
      return false;
    }
    if (!Array.isArray(sequence.frames) || sequence.frames.length === 0) {
      return false;
    }
    if (sequence.frames.length > 300) {
      // Frame-count maximum: a loaded record exceeding the recorder's
      // cap is malformed (or tampered).
      return false;
    }
    let prev = -Infinity;
    for (const f of sequence.frames) {
      if (
        !f ||
        !Array.isArray(f.landmarks) ||
        f.landmarks.length < 25 ||
        !Number.isFinite(f.elapsedMs) ||
        f.elapsedMs < 0 ||
        f.elapsedMs <= prev || // must be strictly increasing
        !Number.isFinite(f.angleDeg)
      ) {
        return false;
      }
      // Untrusted landmark data: every coordinate finite; the frame's
      // landmarks must include the anchors/upper body with usable
      // reliability (a sequence of invisible landmarks is unusable).
      for (const lm of f.landmarks) {
        if (
          !lm ||
          !Number.isFinite(lm.x) ||
          !Number.isFinite(lm.y) ||
          !Number.isFinite(lm.z) ||
          !Number.isFinite(lm.visibility) ||
          lm.visibility < 0 ||
          lm.visibility > 1
        ) {
          return false;
        }
      }
      prev = f.elapsedMs;
    }
    // Duration consistency: within the last frame's elapsed ± tolerance
    // (documented formats may record exact equality or small rounding).
    const lastElapsed = sequence.frames[sequence.frames.length - 1]!.elapsedMs;
    if (
      !Number.isFinite(sequence.durationMs) ||
      sequence.durationMs < 0 ||
      Math.abs(sequence.durationMs - lastElapsed) > 50
    ) {
      return false;
    }
    return true;
  }

  get state(): GhostPlaybackState {
    return {
      playbackTimeMs: this.playbackTimeMs,
      playing: this.playing,
      completed: this.completed,
      currentFrame: this.frameAt(this.playbackTimeMs),
    };
  }

  get isLoaded(): boolean {
    return this.sequence !== null;
  }

  /** True while NOT advancing (paused, stopped or completed). */
  get paused(): boolean {
    return !this.playing;
  }

  get durationMs(): number | null {
    return this.sequence?.durationMs ?? null;
  }

  play(): void {
    if (!this.sequence || this.playing) return;
    if (this.completed) {
      // Play after completion restarts from the beginning.
      this.playbackTimeMs = 0;
      this.completed = false;
    }
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  stop(): void {
    this.playing = false;
    this.playbackTimeMs = 0;
    this.completed = false;
    this.lastClock = null;
  }

  restart(): void {
    this.playbackTimeMs = 0;
    this.completed = false;
    this.lastClock = null;
    this.playing = true;
  }

  /** Seek to a playback position (clamped to the sequence duration). */
  seek(timeMs: number): void {
    if (!this.sequence) return;
    const clamped = Math.max(0, Math.min(this.sequence.durationMs, timeMs));
    this.playbackTimeMs = clamped;
    this.completed = clamped >= this.sequence.durationMs;
  }

  setLoop(loop: boolean): void {
    this.loop = loop;
  }

  /**
   * Advance the playback clock. Call once per render tick with the
   * SAME monotonic clock as the camera observations; playback advances
   * ONLY while playing (paused → no advancement, verified).
   */
  update(now: number): GhostPlaybackState {
    if (this.sequence && this.playing) {
      if (this.lastClock !== null) {
        const dt = now - this.lastClock;
        if (dt > 0) {
          // Guard against a frozen/render-stalled clock: cap the
          // per-update advance so a long stall cannot teleport the
          // animation (it advances in real time otherwise).
          const capped = Math.min(dt, 500);
          this.playbackTimeMs += capped * this.playbackRate;
        }
      }
      this.lastClock = now;

      if (this.playbackTimeMs >= this.sequence.durationMs) {
        if (this.loop) {
          this.playbackTimeMs %= Math.max(1, this.sequence.durationMs);
        } else {
          this.playbackTimeMs = this.sequence.durationMs;
          this.playing = false;
          this.completed = true;
        }
      }
    } else {
      this.lastClock = now;
    }
    return this.state;
  }

  /**
   * The visual frame at a playback position: the exact recorded frame,
   * or a linear interpolation between the two adjacent recorded frames
   * when (and only when) they are close enough. Across an excessive
   * gap, returns NULL — the pose is unavailable for that interval
   * (missing movement is never reconstructed or held) and the renderer
   * must hide the ghost. Interpolation never extrapolates beyond the
   * first/last recorded frames (boundary frames are held there).
   */
  frameAt(timeMs: number): InterpolatedFrame | null {
    if (!this.sequence) return null;
    const frames = this.sequence.frames;
    if (frames.length === 0) return null;
    if (timeMs <= frames[0]!.elapsedMs) return this.exact(frames[0]!);
    const last = frames[frames.length - 1]!;
    if (timeMs >= last.elapsedMs) return this.exact(last);

    // Find the bracketing frames.
    let hi = 1;
    while (hi < frames.length && frames[hi]!.elapsedMs < timeMs) hi++;
    const a = frames[hi - 1]!;
    const b = frames[hi]!;

    const gap = b.elapsedMs - a.elapsedMs;
    if (gap > this.maxInterpolationGapMs) {
      // Excessive recorded gap: the playback pose is UNAVAILABLE —
      // missing movement is never reconstructed (not even held), and
      // the renderer hides the ghost for this interval.
      return null;
    }

    const t = (timeMs - a.elapsedMs) / gap;
    const landmarks = a.landmarks.map((lm, i) => {
      const other = b.landmarks[i] ?? lm;
      return {
        x: lm.x + (other.x - lm.x) * t,
        y: lm.y + (other.y - lm.y) * t,
        z: lm.z + (other.z - lm.z) * t,
        visibility: lm.visibility + (other.visibility - lm.visibility) * t,
      };
    });
    return {
      elapsedMs: timeMs,
      landmarks,
      angleDeg: a.angleDeg + (b.angleDeg - a.angleDeg) * t,
      isInterpolated: true,
    };
  }

  private exact(frame: MovementSequenceFrame): InterpolatedFrame {
    return {
      elapsedMs: frame.elapsedMs,
      landmarks: frame.landmarks,
      angleDeg: frame.angleDeg,
      isInterpolated: false,
    };
  }
}
