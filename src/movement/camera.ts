/**
 * Browser camera access (Member 1).
 *
 * Thin wrapper around getUserMedia for the patient's front-facing camera,
 * with error mapping and guaranteed track cleanup.
 */

export interface CameraConfig {
  width: number;
  height: number;
  facingMode: 'user' | 'environment';
}

export const DEFAULT_CAMERA_CONFIG: CameraConfig = {
  width: 960,
  height: 720,
  facingMode: 'user',
};

/** User-readable error causes for the frontend (wording agreed with Member 2). */
export type CameraErrorCode =
  | 'permission-denied'
  | 'no-camera'
  | 'insecure-context'
  | 'not-supported'
  | 'unknown';

export class CameraError extends Error {
  readonly code: CameraErrorCode;

  constructor(code: CameraErrorCode, message: string) {
    super(message);
    this.name = 'CameraError';
    this.code = code;
  }
}

/** The running camera: holds the stream and its tracks for cleanup. */
export class CameraStream {
  constructor(readonly stream: MediaStream) {}

  stop(): void {
    for (const track of this.stream.getTracks()) track.stop();
  }
}

/** Open the camera. Throws CameraError with a specific code on failure. */
export async function openCamera(
  video: HTMLVideoElement,
  config: Partial<CameraConfig> = {},
): Promise<CameraStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    if (window.isSecureContext === false) {
      throw new CameraError(
        'insecure-context',
        'Camera access requires HTTPS.',
      );
    }
    throw new CameraError(
      'not-supported',
      'This browser does not support camera access.',
    );
  }

  const cfg: CameraConfig = { ...DEFAULT_CAMERA_CONFIG, ...config };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: cfg.facingMode,
        width: { ideal: cfg.width },
        height: { ideal: cfg.height },
      },
      audio: false,
    });
  } catch (err) {
    const name = (err as DOMException)?.name ?? '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new CameraError('permission-denied', 'Camera permission denied.');
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      throw new CameraError('no-camera', 'No usable camera found.');
    }
    throw new CameraError('unknown', 'Camera access failed.');
  }

  video.srcObject = stream;
  try {
    await video.play();
  } catch (playError) {
    const name = (playError as DOMException)?.name;
    if (name === 'AbortError') {
      // The load was interrupted — typically teardown() stopping the
      // tracks while play() was still pending. Cleanup already ran; not
      // an error worth surfacing.
      return new CameraStream(stream);
    }
    // The stream exists but cannot be played (e.g. NotAllowedError):
    // stop the tracks immediately so no camera stays active without a
    // usable stream handle.
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
    throw new CameraError(
      'unknown',
      `Camera stream could not be started: ${(playError as Error)?.message ?? playError}`,
    );
  }
  return new CameraStream(stream);
}
