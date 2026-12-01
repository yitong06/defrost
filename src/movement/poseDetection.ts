/**
 * MediaPipe Pose Landmarker wrapper (Member 1).
 *
 * Uses the pretrained `pose_landmarker_lite` model running fully on-device
 * in VIDEO mode via `detectForVideo`. Kept as a thin wrapper so the rest of
 * the engine never imports MediaPipe directly.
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
  /** Delegate: 'GPU' on capable devices, 'CPU' as safe fallback. */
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
 * Construction is async because the wasm/model files must be fetched.
 */
export class PoseDetectionEngine {
  private landmarker: PoseLandmarker | null = null;
  private lastVideoTime = -1;
  private config: PoseDetectionConfig;

  constructor(config: Partial<PoseDetectionConfig> = {}) {
    this.config = { ...DEFAULT_POSE_CONFIG, ...config };
  }

  /** Download wasm runtime + model and create the landmarker. */
  async init(): Promise<void> {
    if (this.landmarker) return;
    const fileset = await FilesetResolver.forVisionTasks(
      this.config.wasmBasePath!,
    );
    this.landmarker = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: this.config.modelAssetPath,
        delegate: this.config.delegate,
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: DEFAULT_TRACKING_CONFIG.visibilityThreshold,
    });
  }

  /**
   * Run pose detection on one video frame. Returns null when the frame
   * timestamp is not newer than the last processed frame — MediaPipe
   * requires strictly increasing timestamps, so duplicate frames are
   * skipped rather than re-processed.
   */
  detect(
    video: HTMLVideoElement,
    timestampMs: number,
  ): PoseLandmarkerResult | null {
    if (!this.landmarker) throw new Error('PoseDetectionEngine not initialised');
    if (timestampMs <= this.lastVideoTime) return null;
    this.lastVideoTime = timestampMs;
    return this.landmarker.detectForVideo(video, timestampMs);
  }

  /** Release MediaPipe resources. Safe to call more than once. */
  close(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.lastVideoTime = -1;
  }

  get isInitialised(): boolean {
    return this.landmarker !== null;
  }
}
