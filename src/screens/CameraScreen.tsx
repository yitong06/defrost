import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraError, openCamera, type CameraStream } from '../movement/camera';
import { PoseDetectionEngine } from '../movement/poseDetection';
import { MovementEngine } from '../movement/sessionObservation';
import { MovementLoop, teardownCameraSession } from '../movement/movementLoop';
import { drawSkeleton } from '../movement/skeletonRenderer';
import { computeGhostPoints, drawGhostSkeleton } from '../movement/ghostOverlay';
import { GhostSequencePlayer } from '../movement/ghostSequencePlayer';
import { computeAnimatedGhostPoints } from '../movement/animatedGhost';
import { buildMovementComparison } from '../movement/movementComparison';
import { LandmarkSmoother } from '../movement/oneEuroFilter';
import type {
  Landmark,
  MovementObservation,
  MovementReferenceSequence,
  ReferencePoseRecord,
} from '../movement/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';

interface CameraScreenProps {
  reference: ReferencePoseRecord | null;
  sequence: MovementReferenceSequence | null;
  referenceVideoUrl: string | null;
  onBackToHome: () => void;
  onSetUpReference: () => void;
}

interface CameraErrorState {
  code: CameraError['code'];
}

const ERROR_MESSAGES: Record<CameraError['code'], string> = {
  'permission-denied':
    'Camera access was blocked. Please allow camera access in your browser settings, then try again.',
  'no-camera':
    'No camera was found. Please connect a webcam and make sure no other app is using it, then try again.',
  'insecure-context':
    'The camera needs a secure connection. Please open DeFrost using HTTPS and try again.',
  'not-supported':
    'This browser does not support camera access. Please try a current version of Chrome, Edge or Firefox.',
  unknown:
    'Something went wrong while starting the camera. Please go back to Home and try again.',
};

function formatAngle(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '-' : `${Math.round(value)}°`;
}

export function CameraScreen({
  reference,
  sequence,
  referenceVideoUrl,
  onBackToHome,
  onSetUpReference,
}: CameraScreenProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const replayVideoRef = useRef<HTMLVideoElement | null>(null);
  // Engine objects live in refs so cleanup never depends on React state.
  const loopRef = useRef<MovementLoop | null>(null);
  const poseRef = useRef<PoseDetectionEngine | null>(null);
  const cameraRef = useRef<CameraStream | null>(null);
  const movementRef = useRef<MovementEngine | null>(null);
  // Visual-only landmark smoothing (One Euro Filter); measurements stay raw.
  const smootherRef = useRef<LandmarkSmoother | null>(null);
  // Frame data kept out of React state: the draw loop reads it every frame.
  const landmarksRef = useRef<Landmark[] | null>(null);
  const observationRef = useRef<MovementObservation | null>(null);
  // Session guide player, held in a ref so control buttons can reach it.
  const seqPlayerRef = useRef<GhostSequencePlayer | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CameraErrorState | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [currentAngle, setCurrentAngle] = useState<number | null>(null);
  // Whether the animated guide is playing (pause/restart control).
  const [playbackPlaying, setPlaybackPlaying] = useState(true);

  const handleObservation = useCallback(
    (observation: MovementObservation, landmarks: Landmark[] | null) => {
      observationRef.current = observation;
      // Measurements (observations, angles, comparison) keep RAW landmarks;
      // only the DRAWING input is smoothed, per the engine integration doc.
      landmarksRef.current = smootherRef.current
        ? smootherRef.current.smooth(landmarks, performance.now())
        : landmarks;
      setCurrentAngle(observation.angle?.valueDeg ?? null);
      if (observation.tracking.status !== 'ok') {
        setStatusMessage(
          observation.tracking.userMessage ??
            'Please make sure your upper body is fully visible',
        );
      } else {
        setStatusMessage(null);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    async function setup() {
      const video = videoRef.current;
      if (!video) return;

      try {
        const camera = await openCamera(video);
        if (cancelled) {
          camera.stop();
          return;
        }
        cameraRef.current = camera;

        const pose = new PoseDetectionEngine();
        poseRef.current = pose;
        await pose.init();
        if (cancelled) return;

        const movement = new MovementEngine({
          patientId: 'local-patient',
          shoulderSide: reference?.shoulderSide ?? 'right',
          prescribedTargetDeg: reference?.prescribedTargetDeg ?? 0,
        });
        movementRef.current = movement;
        movement.start();
        smootherRef.current = new LandmarkSmoother();

        const loop = new MovementLoop({
          video,
          pose,
          camera,
          movement,
          onObservation: handleObservation,
        });
        loopRef.current = loop;
        loop.start();
        if (!cancelled) setLoading(false);
      } catch (err) {
        if (cancelled) return;
        teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
        loopRef.current = null;
        poseRef.current = null;
        cameraRef.current = null;
        movementRef.current = null;
        smootherRef.current?.reset();
        smootherRef.current = null;
        setError({ code: err instanceof CameraError ? err.code : 'unknown' });
      }
    }

    void setup();

    return () => {
      cancelled = true;
      // StrictMode double-mount: the first mount's cleanup runs before the
      // second mount's setup, so at most one camera/loop is ever alive.
      teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
      loopRef.current = null;
      poseRef.current = null;
      cameraRef.current = null;
      movementRef.current = null;
      smootherRef.current?.reset();
      smootherRef.current = null;
      landmarksRef.current = null;
      observationRef.current = null;
    };
  }, [handleObservation, reference]);

  // Aspect ratio + canvas backing store from the video's native dimensions
  // (engine docs: aspect-preserving layout; canvas matches videoWidth/Height).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onMetadata = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setAspectRatio(video.videoWidth / video.videoHeight);
        const canvas = canvasRef.current;
        if (canvas) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
      }
    };
    video.addEventListener('loadedmetadata', onMetadata);
    return () => video.removeEventListener('loadedmetadata', onMetadata);
  }, []);

  // Draw loop: clear, draw live skeleton, draw ghost when a reference is
  // provided. Mirroring is applied exactly ONCE inside the renderers via
  // mirrored: true; the video element is CSS-mirrored to match.
  // Animated ghost (Follow Yourself 2.0): when a recorded sequence is
  // available it plays through the GhostSequencePlayer and aligns via the
  // SAME static-ghost transform; the static record is the fallback.
  // The guide LOOPS during a guided session: a play-once reference would
  // freeze on its final frame seconds into the session, leaving the patient
  // without a guide. The patient follows at their own pace — playback does
  // not sync to them (the engine's phase synchronisation is future work).
  useEffect(() => {
    let rafId: number | null = null;
    // A fresh player per session, separate from any preview player on the
    // reference screen.
    const seqPlayer = sequence ? new GhostSequencePlayer(sequence, { loop: true }) : null;
    seqPlayerRef.current = seqPlayer;
    if (seqPlayer?.isLoaded) seqPlayer.play();

    function draw() {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        drawSkeleton(ctx, landmarksRef.current, { mirrored: true });
        const video = videoRef.current;
        if (video && video.videoWidth > 0 && video.videoHeight > 0) {
          if (seqPlayer?.isLoaded) {
            seqPlayer.update(performance.now());
            const { points, frameAngleDeg } = computeAnimatedGhostPoints(
              sequence,
              seqPlayer.state.currentFrame,
              // Per the integration doc: the animated ghost aligns against
              // the SMOOTHED live landmarks (same output as the skeleton);
              // measurements stay raw.
              landmarksRef.current,
              video.videoWidth,
              video.videoHeight,
              canvas.width,
              canvas.height,
              true,
            );
            // Null result (tracking loss / unreliable anchors) hides the
            // ghost — never draw a stale frame.
            if (points) {
              void frameAngleDeg;
              drawGhostSkeleton(ctx, points, seqPlayer.state.currentFrame?.landmarks ?? null, {
                // High-contrast ghost for older adults: amber-green, thicker,
                // clearly visible against any background while staying visually
                // distinct from the cyan live skeleton.
                lineColor: 'rgba(52, 211, 153, 0.95)',
                jointColor: 'rgba(253, 230, 138, 1)',
                lineWidth: 5,
                jointRadius: 7,
              });
            }
          } else if (reference) {
            const ghostPoints = computeGhostPoints(
              reference,
              landmarksRef.current,
              video.videoWidth,
              video.videoHeight,
              canvas.width,
              canvas.height,
              true,
            );
            drawGhostSkeleton(ctx, ghostPoints, reference.landmarks, {
              // High-contrast ghost for older adults: amber-green, thicker,
              // clearly visible against any background while staying visually
              // distinct from the cyan live skeleton.
              lineColor: 'rgba(52, 211, 153, 0.95)',
              jointColor: 'rgba(253, 230, 138, 1)',
              lineWidth: 5,
              jointRadius: 7,
            });
          }
        }
      }
      rafId = requestAnimationFrame(draw);
    }

    rafId = requestAnimationFrame(draw);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      seqPlayer?.stop();
    };
  }, [reference, sequence]);

  function handleStopSession() {
    movementRef.current?.stop();
    teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
    loopRef.current = null;
    poseRef.current = null;
    cameraRef.current = null;
    movementRef.current = null;
    smootherRef.current?.reset();
    smootherRef.current = null;
    onBackToHome();
  }

  if (error) {
    return (
      <div>
        <h1 className="text-4xl font-bold text-slate-800">Your session</h1>
        <Card className="mt-8 border-l-4 border-rose-400">
          <p className="text-xl leading-relaxed text-slate-700">
            {ERROR_MESSAGES[error.code]}
          </p>
        </Card>
        <Button
          onClick={onBackToHome}
          className="mt-8 bg-sky-700 text-white hover:bg-sky-800"
        >
          Back to Home
        </Button>
      </div>
    );
  }

  const comparison = buildMovementComparison(
    currentAngle === null
      ? null
      : { valueDeg: currentAngle, isEstimate: true, timestamp: Date.now() },
    reference,
    { status: 'ok', visibleLandmarks: true },
  );

  const baselineLabel =
    comparison.baselineAngleDeg === null
      ? 'Not set yet'
      : formatAngle(comparison.baselineAngleDeg);
  const targetLabel =
    comparison.prescribedTargetDeg === null
      ? 'Not set yet'
      : formatAngle(comparison.prescribedTargetDeg);

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Your session</h1>
      <div className="mt-8 flex items-start gap-6">
        <div className="w-2/3">
          <div
            className="relative w-full overflow-hidden rounded-2xl bg-slate-900 shadow-sm ring-1 ring-slate-200"
            style={aspectRatio ? { aspectRatio: String(aspectRatio) } : undefined}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className="absolute inset-0 h-full w-full object-contain"
              style={{ transform: 'scaleX(-1)' }}
            />
            <canvas
              ref={canvasRef}
              className="absolute inset-0 h-full w-full object-contain"
            />
            {loading && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80">
                <p className="text-xl text-white">Getting your camera ready…</p>
              </div>
            )}
          </div>
          <p className="mt-3 text-base text-slate-500">
            Your video stays on your device and is never uploaded.
          </p>
          {!reference && (
            <Card className="mt-4 border-l-4 border-amber-400">
              <p className="text-lg text-slate-700">
                No reference yet — your ghost guide and Baseline/Target appear after
                you record one.
              </p>
              <Button
                onClick={onSetUpReference}
                className="mt-3 bg-sky-700 text-white hover:bg-sky-800"
              >
                Set up reference
              </Button>
            </Card>
          )}
        </div>
        <div className="flex w-1/3 flex-col gap-4">
          <Card>
            <p className="text-base uppercase tracking-wide text-slate-500">Baseline</p>
            <p className="mt-1 text-3xl font-semibold text-slate-800">{baselineLabel}</p>
            <p className="text-base text-slate-500">estimated</p>
          </Card>
          <Card>
            <p className="text-base uppercase tracking-wide text-slate-500">Target</p>
            <p className="mt-1 text-3xl font-semibold text-slate-800">{targetLabel}</p>
            <p className="text-base text-slate-500">estimated</p>
          </Card>
          <Card>
            <p className="text-base uppercase tracking-wide text-slate-500">Current</p>
            <p className="mt-1 text-3xl font-semibold text-sky-700">
              {formatAngle(currentAngle)}
            </p>
            <p className="text-base text-slate-500">estimated</p>
          </Card>
          <Card className="min-h-[72px]">
            {statusMessage ? (
              <p className="text-lg text-amber-700">{statusMessage}</p>
            ) : (
              <p className="text-lg text-emerald-700">Tracking</p>
            )}
          </Card>
          {sequence && (
            <Card>
              <p className="text-lg font-medium text-slate-800">Your guide</p>
              <p className="mt-1 text-base text-slate-500">
                The green outline on your camera follows your recorded movement. Follow
                along at your own comfortable pace.
              </p>
              <div className="mt-3 flex gap-3">
                {playbackPlaying ? (
                  <Button
                    onClick={() => {
                      seqPlayerRef.current?.pause();
                      setPlaybackPlaying(false);
                    }}
                    className="flex-1 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
                  >
                    Pause guide
                  </Button>
                ) : (
                  <Button
                    onClick={() => {
                      seqPlayerRef.current?.play();
                      setPlaybackPlaying(true);
                    }}
                    className="flex-1 bg-sky-700 text-white hover:bg-sky-800"
                  >
                    Play guide
                  </Button>
                )}
                <Button
                  onClick={() => {
                    seqPlayerRef.current?.restart();
                    setPlaybackPlaying(true);
                  }}
                  className="flex-1 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
                >
                  Restart
                </Button>
              </div>
            </Card>
          )}
          {referenceVideoUrl ? (
            <Card>
              <p className="text-lg font-medium text-slate-800">
                Watch your movement
              </p>
              <p className="mt-1 text-base text-slate-500">
                The movement your physiotherapist approved. Follow along at your own
                comfortable pace.
              </p>
              <video
                ref={replayVideoRef}
                src={referenceVideoUrl}
                controls
                playsInline
                muted
                className="mt-3 w-full rounded-xl bg-slate-900"
              />
            </Card>
          ) : reference ? (
            <Card>
              <p className="text-base text-slate-500">
                Your saved reference is still shown as an outline. To also see the
                movement video during sessions, upload it again from “My reference”.
              </p>
            </Card>
          ) : null}
          <Button
            onClick={handleStopSession}
            className="w-full bg-rose-600 text-white hover:bg-rose-700"
          >
            Stop session
          </Button>
        </div>
      </div>
    </div>
  );
}
