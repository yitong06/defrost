/**
 * MediaPipe Pose Landmarker wrapper (Member 1).
 *
 * Uses the pretrained `pose_landmarker_lite` model running fully on-device
 * in VIDEO mode via `detectForVideo`. Kept as a thin wrapper so the rest of
 * the engine never imports MediaPipe directly.
 *
 * Reliability behaviour:
 * - init() retries once with the CPU delegate if GPU creation fails (some
 *   mobile browsers, notably iOS Safari, reject the GPU delegate).
 * - init() failure always leaves the engine closed: no half-created
 *   landmarker leaks.
 * - detect() returns null instead of throwing on internal errors so a
 *   transient MediaPipe failure cannot kill the render loop.
 */

import {
  FilesetResolver,
  PoseLandmarker,
  PoseLandmarkerResult,
} from '@mediapipe/tasks-vision';

import { DEFAULT_TRACKING_CONFIG } from './types';

export interface PoseDetectionConfig {
  /** Path or URL to the .task model file. */
  modelAssetPath: string;
  /** Wasm files base URL; default CDN path works for development. */
  wasmBasePath?: string;
  /** Preferred delegate: 'GPU' when supported, 'CPU' as fallback. */
  delegate?: 'GPU' | 'CPU';
}

export const DEFAULT_POSE_CONFIG: PoseDetectionConfig = {
  modelAssetPath:
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  wasmBasePath:
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
  delegate: 'GPU',
};

/**
 * Named BlazePose GHUM model variants for development benchmarking (H).
 * The PRODUCTION default remains Lite; Full exists only for the
 * diagnostics page to compare under identical measurement definitions.
 * URLs verified against the MediaPipe Pose Landmarker docs; both the
 * legacy GCS pattern and the litert-community Hugging Face mirrors
 * resolve (the docs now list Hugging Face as canonical).
 */
export type PoseModelVariant = 'lite' | 'full';

export interface PoseModelDescriptor {
  variant: PoseModelVariant;
  /** Official model name for reports. */
  modelName: string;
  modelAssetPath: string;
}

export const POSE_MODEL_VARIANTS: Record<PoseModelVariant, PoseModelDescriptor> = {
  lite: {
    variant: 'lite',
    modelName: 'BlazePose GHUM Lite (pose_landmarker_lite, float16/1)',
    modelAssetPath: DEFAULT_POSE_CONFIG.modelAssetPath,
  },
  full: {
    variant: 'full',
    modelName: 'BlazePose GHUM Full (pose_landmarker_full, float16/1)',
    modelAssetPath:
      'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  },
};

/** Config for a named model variant; Lite when unrecognised. */
export function poseConfigForVariant(variant: PoseModelVariant): PoseDetectionConfig {
  const descriptor = POSE_MODEL_VARIANTS[variant] ?? POSE_MODEL_VARIANTS.lite;
  return { ...DEFAULT_POSE_CONFIG, modelAssetPath: descriptor.modelAssetPath };
}

/**
 * Manages one PoseLandmarker lifecycle: create, use, close.
 * Construction of the landmarker is async (wasm + model download).
 */
export class PoseDetectionEngine {
  private landmarker: PoseLandmarker | null = null;
  private config: PoseDetectionConfig;
  private initPromise: Promise<void> | null = null;
  private generation = 0;

  constructor(config: Partial<PoseDetectionConfig> = {}) {
    this.config = { ...DEFAULT_POSE_CONFIG, ...config };
  }

  /**
   * Download wasm runtime + model and create the landmarker.
   *
   * Concurrency-safe: overlapping calls share ONE in-flight promise, so
   * duplicate landmarker creation (and its GPU/wasm resources) cannot
   * happen. Falls back to the CPU delegate once if the GPU delegate
   * fails. A failed init clears the promise so the caller can retry.
   */
  async init(): Promise<void> {
    if (this.landmarker) return;
    if (this.initPromise) return this.initPromise;

    const myGeneration = this.generation;
    this.initPromise = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(
        this.config.wasmBasePath!,
      );

      const build = (delegate: 'GPU' | 'CPU') =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: this.config.modelAssetPath,
            delegate,
          },
          runningMode: 'VIDEO',
          numPoses: 1,
          // All three confidence values are set from their own named
          // TrackingConfig fields, NOT from the landmark visibility
          // threshold (different quantities). The values equal the
          // MediaPipe defaults: this is explicit, independently tunable
          // configuration, not a claimed fix for tracking reliability —
          // the reported detection problem stays unconfirmed until
          // real-camera testing.
          minPoseDetectionConfidence:
            DEFAULT_TRACKING_CONFIG.minPosePresenceConfidence,
          minPosePresenceConfidence:
            DEFAULT_TRACKING_CONFIG.minPosePresenceConfidence,
          minTrackingConfidence:
            DEFAULT_TRACKING_CONFIG.minTrackingConfidence,
        });

      try {
        this.landmarker = await build(this.config.delegate ?? 'GPU');
      } catch (gpuError) {
        if (this.config.delegate === 'GPU') {
          try {
            this.landmarker = await build('CPU');
            this.fallbackUsed = true;
          } catch (cpuError) {
            this.close();
            throw new Error(
              `MediaPipe initialisation failed on both GPU and CPU delegates: ${
                (cpuError as Error)?.message ?? String(cpuError)
              } (GPU attempt: ${(gpuError as Error)?.message ?? String(gpuError)})`,
            );
          }
        } else {
          this.close();
          throw gpuError;
        }
      }

      // close() was called WHILE init was in flight: release everything
      // this init created so a stopped session never keeps live resources.
      if (myGeneration !== this.generation) {
        this.close();
        throw new Error('Pose detection was closed during initialisation.');
      }
    })();

    try {
      await this.initPromise;
    } finally {
      // Clear on success AND failure: retrying after a failed init is
      // allowed; a successful init short-circuits on the landmarker check.
      this.initPromise = null;
    }
  }

  /**
   * Run pose detection on one video frame. Returns null when:
   * - the engine is not initialised,
   * - the frame identity (video frameId) is not newer than the last
   *   processed frame — the caller (MovementLoop) tracks which camera
   *   frame is new and passes its identity here; duplicate frames are
   *   skipped rather than re-processed,
   * - the internal timestamp clock would not strictly increase (MediaPipe
   *   requires monotonically increasing timestamps), or
   * - MediaPipe raises an internal error (transient failures are skipped
   *   so the render loop keeps running).
   *
   * frameId: a caller-supplied video-frame identity, typically
   * `video.currentTime`. Timestamp generation (performance.now-based) is
   * kept separate from frame identity, so both constraints hold at once.
   *
   * ANALYSIS LIFECYCLE (uploaded-video pipelines): a source video may be
   * seeked BACKWARDS (pre-check, then a full pass restarting at t=0), and
   * a new video starts again at t=0. Source-elapsed time is NOT the
   * analysis timeline: call `beginAnalysisSession()` before each
   * independent analysis run (and `endAnalysisSession()` after) to reset
   * the frame-identity guard while preserving the landmarker. Live-camera
   * callers never need this (camera time only moves forward).
   */
  detect(video: HTMLVideoElement, frameId: number): PoseLandmarkerResult | null {
    if (!this.landmarker) return null;
    if (frameId <= this.lastFrameId) return null;

    // Strictly increasing MediaPipe clock: performance.now() always
    // advances between calls; bump past the last timestamp if the clock
    // regressed (e.g. long suspension).
    const now = performance.now();
    const timestamp = now > this.lastTimestamp ? now : this.lastTimestamp + 1;

    this.lastFrameId = frameId;
    this.lastTimestamp = timestamp;
    try {
      return this.landmarker.detectForVideo(video, timestamp);
    } catch {
      // Transient inference error: skip the frame, keep the loop alive.
      return null;
    }
  }

  /**
   * Begin a new ANALYSIS session (uploaded-video pipelines): resets the
   * frame-identity guard so a fresh video (or a full pass restarting at
   * t=0 after a pre-check) is processed from its first frame. The
   * landmarker itself is preserved — no re-initialisation, no model
   * re-download. The MediaPipe inference clock stays strictly increasing
   * across sessions (it is performance.now-derived and independent of
   * source-video time).
   *
   * Live-camera callers should NOT call this: camera currentTime only
   * moves forward and the guard is their duplicate-frame protection.
   */
  beginAnalysisSession(): void {
    this.lastFrameId = -1;
  }

  /** End an analysis session (symmetry/legibility; a no-op today). */
  endAnalysisSession(): void {
    // Frame-identity state intentionally persists: a subsequent live
    // camera stream starts at currentTime 0 and beginAnalysisSession()
    // should be used before the next uploaded-video analysis instead.
  }

  /** Release MediaPipe resources. Safe to call more than once. */
  close(): void {
    // Mark a generation bump so an in-flight init() (see init guard)
    // closes anything it creates after this point.
    this.generation++;
    try {
      this.landmarker?.close();
    } catch {
      // Closing an already-failed landmarker can throw; ignore.
    }
    this.landmarker = null;
    this.lastFrameId = -1;
    this.lastTimestamp = -1;
  }

  get isInitialised(): boolean {
    return this.landmarker !== null;
  }

  /**
   * Delegate actually in use after init. Inferred from the fallback flag
   * (MediaPipe exposes no public accessor): 'GPU' when the configured
   * delegate was created, 'CPU' after fallback. Diagnostics only.
   */
  get activeDelegate(): 'GPU' | 'CPU' | null {
    if (!this.landmarker) return null;
    return this.fallbackUsed ? 'CPU' : (this.config.delegate ?? 'GPU');
  }

  private fallbackUsed = false;
  private lastFrameId = -1;
  private lastTimestamp = -1;
}
