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
 * Manages one PoseLandmarker lifecycle: create, use, close.
 * Construction of the landmarker is async (wasm + model download).
 */
export class PoseDetectionEngine {
  private landmarker: PoseLandmarker | null = null;
  private lastVideoTime = -1;
  private config: PoseDetectionConfig;

  constructor(config: Partial<PoseDetectionConfig> = {}) {
    this.config = { ...DEFAULT_POSE_CONFIG, ...config };
  }

  /**
   * Download wasm runtime + model and create the landmarker.
   * Falls back to the CPU delegate once if the GPU delegate fails;
   * any failure closes the engine so no resources leak.
   */
  async init(): Promise<void> {
    if (this.landmarker) return;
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
        minPoseDetectionConfidence: DEFAULT_TRACKING_CONFIG.visibilityThreshold,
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
  }

  /**
   * Run pose detection on one video frame. Returns null when:
   * - the engine is not initialised,
   * - the frame timestamp is not newer than the last processed frame
   *   (MediaPipe requires strictly increasing timestamps), or
   * - MediaPipe raises an internal error (transient failures are skipped
   *   so the render loop keeps running).
   */
  detect(
    video: HTMLVideoElement,
    timestampMs: number,
  ): PoseLandmarkerResult | null {
    if (!this.landmarker) return null;
    if (timestampMs <= this.lastVideoTime) return null;
    this.lastVideoTime = timestampMs;
    try {
      return this.landmarker.detectForVideo(video, timestampMs);
    } catch {
      // Transient inference error: skip the frame, keep the loop alive.
      return null;
    }
  }

  /** Release MediaPipe resources. Safe to call more than once. */
  close(): void {
    try {
      this.landmarker?.close();
    } catch {
      // Closing an already-failed landmarker can throw; ignore.
    }
    this.landmarker = null;
    this.lastVideoTime = -1;
  }

  get isInitialised(): boolean {
    return this.landmarker !== null;
  }

  /** Delegate actually in use after init (GPU fallback diagnostics). */
  get activeDelegate(): 'GPU' | 'CPU' | null {
    if (!this.landmarker) return null;
    // No public accessor: inferred from config unless init fell back.
    return this.fallbackUsed ? 'CPU' : (this.config.delegate ?? 'GPU');
  }

  private fallbackUsed = false;
}
