/**
 * Stable personalised reference capture (Member 1, enhancement B).
 *
 * Improves on the single-frame captureReference() by collecting a short
 * window of valid observations and selecting a REPRESENTATIVE frame —
 * the valid frame whose measured angle is closest to the median angle of
 * the window. The stored landmarks and recorded reference angle come
 * from the SAME observed frame, so the ghost skeleton and its angle
 * always represent one real pose (not a blended average).
 *
 * The single-frame captureReference() is preserved unchanged for
 * backwards compatibility; this controller is the recommended flow.
 *
 * Safety properties (inherited from single-frame capture):
 * - The existing reference is only replaced when the caller receives a
 *   successful result; failed attempts change nothing.
 * - A replacement reference starts UNAPPROVED — approval never carries
 *   over automatically.
 * - Baseline and prescribed target are caller-supplied inputs; this
 *   module never modifies them.
 * - Raw camera footage is never stored; only the selected frame's
 *   landmark coordinates.
 */

import {
  computeShoulderAngle,
  extractLandmarkTriple,
} from './shoulderAngle';
import { checkLandmarkVisibility } from './landmarkVisibility';
import {
  captureReference,
  ReferenceCaptureOptions,
  ReferenceCaptureResult,
  ReferenceRejectionReason,
} from './referenceRecording';
import {
  DEFAULT_TRACKING_CONFIG,
  Landmark,
  ReferencePoseRecord,
  TrackingConfig,
} from './types';

/** A single observation offered to the capture window. */
export interface CaptureWindowFrame {
  landmarks: Landmark[] | null;
  timestamp: number;
  videoWidth: number;
  videoHeight: number;
}

export interface StableCaptureConfig {
  /**
   * Minimum number of VALID, UNIQUE observations required for a capture
   * to succeed (default 10). finish() before this many valid frames is
   * rejected as 'insufficient-valid-frames' — a short-but-stable window
   * is NOT a successful capture.
   */
  windowSize: number;
  /** Minimum proportion of valid frames required (default 0.7). */
  minValidRatio: number;
  /**
   * Maximum tolerated angle spread (deg) between the LOWEST and HIGHEST
   * valid angle in the window (default 8). Wider spread = the patient
   * moved during capture → reject rather than blend.
   *
   * ENGINEERING DEFAULT — not clinically derived; requires real-world
   * validation and tuning. Documented in docs/movement-engine.md.
   */
  maxAngleSpreadDeg: number;
  /**
   * Overall timeout in ms (default 15000), measured from capture
   * initiation (start()) or the first fed frame, whichever the caller
   * uses. Enforced on each fed frame AND via the caller polling
   * checkTimeout() — so both prolonged tracking loss AND zero arriving
   * frames still fire the timeout.
   */
  timeoutMs: number;
  /**
   * Maximum tolerated gap (ms, default 1000) between CONSECUTIVE valid
   * frames (default 1000). Valid frames separated by a large gap (e.g.
   * tracking was lost between them) do not form a continuous stable
   * pose: a gap larger than this rejects the capture as
   * 'discontinuous-window'.
   *
   * ENGINEERING DEFAULT — one second ≈ 30 camera frames at 30 fps.
   */
  maxFrameGapMs: number;
  tracking?: Partial<TrackingConfig>;
}

export const DEFAULT_STABLE_CAPTURE_CONFIG: StableCaptureConfig = {
  windowSize: 10,
  minValidRatio: 0.7,
  maxAngleSpreadDeg: 8,
  timeoutMs: 15000,
  maxFrameGapMs: 1000,
};

/** Why a stable capture was rejected. */
export type StableCaptureRejection =
  | 'timeout'
  | 'insufficient-valid-frames'
  | 'discontinuous-window'
  | 'excessive-angle-variation'
  | 'invalid-dimensions'
  | 'side-changed'
  | 'camera-changed'
  | 'cancelled';

export interface StableCaptureProgress {
  /** Valid frames accepted so far. */
  validFrames: number;
  /** Total frames offered so far. */
  totalFrames: number;
  /** Elapsed ms since the first offered frame. */
  elapsedMs: number;
  /** Current valid-angle spread (deg), for live feedback. */
  angleSpreadDeg: number | null;
  /** True when the capture window is complete and being evaluated. */
  complete: boolean;
}

export interface StableCaptureResult {
  ok: boolean;
  /** The reference built from the representative frame; null on failure. */
  reference: ReferencePoseRecord | null;
  /** Rejection detail; null on success. */
  reason: StableCaptureRejection | ReferenceRejectionReason | null;
  /** Whether the timeout fired (caller may auto-cancel the flow). */
  timedOut: boolean;
  /** Frame statistics for the caller's feedback UI. */
  progress: StableCaptureProgress;
}

/**
 * Stateful controller for one stable capture attempt.
 *
 * Feed frames from the camera loop; the controller validates each frame,
 * tracks the window, and finishes by selecting the representative frame
 * (valid frame whose angle is closest to the median window angle) and
 * routing it through the EXISTING single-frame capture function — so the
 * stored record shape, validation and safety semantics stay identical.
 *
 * Cancellation: stop calling feed(); call finish() to get an explicit
 * failure (existing reference untouched). Timeout: configured against
 * the FIRST offered frame's timestamp.
 */
export class StableReferenceCapture {
  private readonly config: StableCaptureConfig;
  private readonly options: ReferenceCaptureOptions;

  private frames: Array<{
    landmarks: Landmark[];
    timestamp: number;
    videoWidth: number;
    videoHeight: number;
    angleDeg: number;
  }> = [];
  private invalidFrames = 0;
  private firstFrameTimestamp: number | null = null;
  /** Capture initiation time (caller's monotonic clock); null until start(). */
  private captureStartedAt: number | null = null;
  private finished = false;
  private timedOutFlag = false;

  constructor(
    options: ReferenceCaptureOptions,
    config: Partial<StableCaptureConfig> = {},
  ) {
    this.options = options;
    this.config = { ...DEFAULT_STABLE_CAPTURE_CONFIG, ...config };
  }

  /**
   * Explicitly begin the capture: the timeout window starts NOW on the
   * caller's monotonic clock (the same clock as frame timestamps). If
   * start() is never called, the window anchors to the first fed frame
   * instead (backwards-compatible). Either way, ZERO arriving frames
   * cannot leave the capture waiting indefinitely — callers polling
   * checkTimeout() get the timeout from the moment of initiation.
   */
  start(now: number): void {
    if (this.captureStartedAt === null) {
      this.captureStartedAt = now;
    }
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get progress(): StableCaptureProgress {
    const angles = this.frames.map((f) => f.angleDeg);
    return {
      validFrames: this.frames.length,
      totalFrames: this.frames.length + this.invalidFrames,
      elapsedMs:
        this.firstFrameTimestamp === null
          ? 0
          : Math.max(0, this.lastTimestamp - this.firstFrameTimestamp),
      angleSpreadDeg:
        angles.length > 0 ? Math.max(...angles) - Math.min(...angles) : null,
      complete: this.finished,
    };
  }

  private lastTimestamp = 0;

  /**
   * Offer one camera frame. Duplicate/stale timestamps and frames after
   * completion are ignored. Returns the current progress (the caller
   * renders it); the capture completes when the window fills.
   */
  feed(frame: CaptureWindowFrame): StableCaptureProgress {
    if (this.finished) return this.progress;
    if (!Number.isFinite(frame.timestamp)) return this.progress;
    // Duplicate or backwards frame: ignore (camera frame identity is the
    // caller's video.currentTime; stale repeats add nothing).
    if (frame.timestamp <= this.lastTimestamp) return this.progress;
    this.lastTimestamp = frame.timestamp;

    if (this.firstFrameTimestamp === null) {
      this.firstFrameTimestamp = frame.timestamp;
    }

    // Timeout check (against the caller's clock: same clock that feeds
    // the timestamps).
    if (frame.timestamp - this.firstFrameTimestamp > this.config.timeoutMs) {
      this.timedOutFlag = true;
      return this.progress;
    }

    // Dimensions must stay constant across the window: a change means
    // the camera setup moved mid-capture → the frames are not comparable.
    if (this.frames.length > 0 || this.firstDimensions) {
      const first = this.firstDimensions ?? {
        w: frame.videoWidth,
        h: frame.videoHeight,
        side: this.options.shoulderSide,
      };
      if (
        frame.videoWidth !== first.w ||
        frame.videoHeight !== first.h ||
        this.options.shoulderSide !== first.side
      ) {
        this.invalidFrames++;
        return this.progress;
      }
    }
    this.firstDimensions ??= {
      w: frame.videoWidth,
      h: frame.videoHeight,
      side: this.options.shoulderSide,
    };

    // Frame-level validation: visibility gate + computable angle.
    const visibility = checkLandmarkVisibility(
      frame.landmarks,
      this.options.shoulderSide,
      { ...DEFAULT_TRACKING_CONFIG, ...this.config.tracking },
    );
    if (!visibility.quality.visibleLandmarks) {
      this.invalidFrames++;
      return this.progress;
    }
    const triple = extractLandmarkTriple(
      frame.landmarks ?? [],
      this.options.shoulderSide,
    );
    const angle =
      triple === null
        ? null
        : computeShoulderAngle(triple, frame.videoWidth, frame.videoHeight);
    if (angle === null) {
      this.invalidFrames++;
      return this.progress;
    }

    this.frames.push({
      landmarks: frame.landmarks ?? [],
      timestamp: frame.timestamp,
      videoWidth: frame.videoWidth,
      videoHeight: frame.videoHeight,
      angleDeg: angle,
    });
    return this.progress;
  }

  private firstDimensions: { w: number; h: number; side: string } | null = null;

  get timedOut(): boolean {
    return this.timedOutFlag;
  }

  /**
   * Poll-based timeout enforcement: the caller (e.g. a timer on the
   * capture screen) checks this between frames so that PROLONGED
   * TRACKING LOSS — where no new frames arrive at all — still fires the
   * timeout instead of hanging the capture. Pass the caller's clock
   * (the same clock as frame timestamps).
   */
  checkTimeout(now: number): boolean {
    if (this.finished || this.timedOutFlag) return this.timedOutFlag;
    // Anchor: explicit capture start if given, otherwise the first frame.
    const anchor = this.captureStartedAt ?? this.firstFrameTimestamp;
    if (anchor === null) return false;
    if (now - anchor > this.config.timeoutMs) {
      this.timedOutFlag = true;
    }
    return this.timedOutFlag;
  }

  /**
   * Evaluate the window and produce the capture result. Safe to call at
   * any time (early finish, cancellation, timeout); a failed evaluation
   * returns ok:false and the caller's existing reference is untouched.
   */
  finish(): StableCaptureResult {
    if (this.finished && this.lastResult !== null) return this.lastResult;
    this.finished = true;

    const total = this.frames.length + this.invalidFrames;
    const progress = this.progress;

    const fail = (
      reason: StableCaptureRejection | ReferenceRejectionReason,
    ): StableCaptureResult => ({
      ok: false,
      reference: null,
      reason,
      timedOut: this.timedOutFlag,
      progress,
    });

    if (this.timedOutFlag) return fail('timeout');

    // MINIMUM valid-frame requirement: the configured windowSize is a
    // floor, not just a target. A short-but-stable window is NOT a
    // successful capture — premature finish() calls land here. The
    // zero-frames case is also insufficient (never confused with
    // cancellation: cancel() is a separate explicit call).
    if (this.frames.length < this.config.windowSize) {
      return fail('insufficient-valid-frames');
    }
    if (total > 0 && this.frames.length / total < this.config.minValidRatio) {
      return fail('insufficient-valid-frames');
    }

    // TEMPORAL CONTINUITY: widely separated valid frames (tracking lost
    // between them) do not represent a continuous stable pose. Reject
    // when any consecutive gap exceeds the configured maximum.
    for (let i = 1; i < this.frames.length; i++) {
      const gap = this.frames[i]!.timestamp - this.frames[i - 1]!.timestamp;
      if (gap > this.config.maxFrameGapMs) {
        return fail('discontinuous-window');
      }
    }

    const angles = this.frames.map((f) => f.angleDeg);
    const spread = Math.max(...angles) - Math.min(...angles);
    if (spread > this.config.maxAngleSpreadDeg) {
      return fail('excessive-angle-variation');
    }

    // Representative frame: valid frame whose angle is closest to the
    // median angle of the window. Median is robust to spikes; choosing a
    // REAL frame (not averaging coordinates) keeps the ghost skeleton
    // and its angle perfectly consistent.
    const sortedAngles = [...angles].sort((a, b) => a - b);
    const mid = Math.floor(sortedAngles.length / 2);
    const medianAngle =
      sortedAngles.length % 2 === 1
        ? sortedAngles[mid]!
        : (sortedAngles[mid - 1]! + sortedAngles[mid]!) / 2;

    let best = this.frames[0]!;
    let bestDistance = Math.abs(best.angleDeg - medianAngle);
    for (const f of this.frames) {
      const d = Math.abs(f.angleDeg - medianAngle);
      if (d < bestDistance) {
        best = f;
        bestDistance = d;
      }
    }

    // Route through the existing single-frame capture: identical record
    // shape, validation, snapshot semantics and approval reset.
    const capture: ReferenceCaptureResult = captureReference(
      best.landmarks,
      best.timestamp,
      best.videoWidth,
      best.videoHeight,
      this.options,
    );
    if (!capture.ok) {
      return {
        ok: false,
        reference: null,
        reason: capture.reason,
        timedOut: this.timedOutFlag,
        progress,
      };
    }
    this.lastResult = {
      ok: true,
      reference: capture.reference,
      reason: null,
      timedOut: false,
      progress,
    };
    return this.lastResult;
  }

  /**
   * Cancel the capture: no reference is produced, no evaluation runs,
   * and further feed() calls are inert. The caller's existing reference
   * is untouched. Distinct from finish(): finish EVALUATES the window
   * (a short but perfectly stable window can legitimately succeed);
   * cancel discards it.
   */
  cancel(): StableCaptureResult {
    this.finished = true;
    this.lastResult = {
      ok: false,
      reference: null,
      reason: 'cancelled',
      timedOut: this.timedOutFlag,
      progress: this.progress,
    };
    return this.lastResult;
  }

  private lastResult: StableCaptureResult | null = null;
}
