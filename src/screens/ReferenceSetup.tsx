import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraError, openCamera, type CameraStream } from '../movement/camera';
import { PoseDetectionEngine } from '../movement/poseDetection';
import { MovementEngine } from '../movement/sessionObservation';
import { MovementLoop, teardownCameraSession } from '../movement/movementLoop';
import { drawSkeleton } from '../movement/skeletonRenderer';
import { withApproval } from '../movement/referenceRecording';
import {
  StableReferenceCapture,
} from '../movement/stableReferenceCapture';
import type { StableCaptureRejection } from '../movement/stableReferenceCapture';
import type {
  Landmark,
  MovementObservation,
  ReferencePoseRecord,
  ShoulderSide,
} from '../movement/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { useDataApi } from '../DataApiContext';

interface ReferenceSetupProps {
  reference: ReferencePoseRecord | null;
  onReferenceSaved: (record: ReferencePoseRecord) => void;
  onStartSession: () => void;
  onBackToHome: () => void;
}

type Step = 'setup' | 'countdown' | 'recording' | 'review' | 'saved';

/** Maximum recording window shown to the patient (controller timeout is 15s). */
const MAX_RECORDING_MS = 8000;

const ERROR_MESSAGES: Record<CameraError['code'], string> = {
  'permission-denied':
    'Camera access was blocked. Please allow camera access in your browser settings, then go back to Home and try again.',
  'no-camera':
    'No camera was found. Please connect a webcam, make sure no other app is using it, then go back to Home and try again.',
  'insecure-context':
    'The camera needs a secure connection. Please open DeFrost using HTTPS, then try again.',
  'not-supported':
    'This browser does not support camera access. Please try a current version of Chrome, Edge or Firefox.',
  unknown:
    'Something went wrong while starting the camera. Please go back to Home and try again.',
};

function rejectionMessage(reason: StableCaptureRejection | string): string {
  switch (reason) {
    case 'timeout':
      return 'The recording took too long. Let us try again — make sure your upper body stays in view.';
    case 'insufficient-valid-frames':
      return 'Your upper body was not visible for long enough. Please stay in view of the camera and try again.';
    case 'discontinuous-window':
      return 'Tracking was interrupted during the recording. Let us try again from a steady position.';
    case 'excessive-angle-variation':
      return 'You moved while the pose was being recorded. Hold as still as you can and try again.';
    case 'invalid-dimensions':
      return 'The camera picture was not steady. Please try again.';
    case 'side-changed':
      return 'The shoulder side changed during the recording. Please try again.';
    case 'camera-changed':
      return 'The camera changed during the recording. Please try again.';
    case 'no-person':
      return 'No person was detected. Please sit in front of the camera and try again.';
    case 'landmarks-not-visible':
    case 'missing-landmarks':
      return 'Your shoulder, elbow or hip was not clearly visible. Please face the camera and try again.';
    case 'invalid-angle':
      return 'The movement could not be measured. Please hold a steady position and try again.';
    default:
      return 'The recording could not be completed. Please try again.';
  }
}

function formatAngle(value: number): string {
  return `${Math.round(value)}°`;
}

export function ReferenceSetup({
  reference,
  onReferenceSaved,
  onStartSession,
  onBackToHome,
}: ReferenceSetupProps) {
  const dataApi = useDataApi();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loopRef = useRef<MovementLoop | null>(null);
  const poseRef = useRef<PoseDetectionEngine | null>(null);
  const cameraRef = useRef<CameraStream | null>(null);
  const movementRef = useRef<MovementEngine | null>(null);
  // Frame data lives outside React state so the loop never re-renders it.
  const landmarksRef = useRef<Landmark[] | null>(null);
  const trackingOkRef = useRef(false);
  const captureRef = useRef<StableReferenceCapture | null>(null);
  const recordingVideoRef = useRef<HTMLVideoElement | null>(null);

  const [step, setStep] = useState<Step>('setup');
  const [side, setSide] = useState<ShoulderSide>(reference?.shoulderSide ?? 'right');
  const [baselineInput, setBaselineInput] = useState(
    reference ? String(Math.round(reference.baselineAngle)) : '',
  );
  const [targetInput, setTargetInput] = useState(
    reference ? String(Math.round(reference.prescribedTargetDeg)) : '',
  );
  const [trackingMessage, setTrackingMessage] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [cameraError, setCameraError] = useState<CameraError['code'] | null>(null);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(3);
  const [recordingMs, setRecordingMs] = useState(0);
  const [validFrames, setValidFrames] = useState(0);
  const [review, setReview] = useState<{
    captured: ReferencePoseRecord;
    landmarks: Landmark[];
    approved: boolean | null;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const baselineValue = Number(baselineInput);
  const targetValue = Number(targetInput);
  const formValid =
    baselineInput !== '' &&
    targetInput !== '' &&
    Number.isFinite(baselineValue) &&
    Number.isFinite(targetValue) &&
    baselineValue >= 0 &&
    baselineValue <= 180 &&
    targetValue >= 0 &&
    targetValue <= 180;

  const handleObservation = useCallback(
    (observation: MovementObservation, landmarks: Landmark[] | null) => {
      landmarksRef.current = landmarks;
      trackingOkRef.current = observation.tracking.status === 'ok';
      if (observation.tracking.status !== 'ok') {
        setTrackingMessage(
          observation.tracking.userMessage ??
            'Please make sure your upper body is fully visible',
        );
      } else {
        setTrackingMessage(null);
      }
      // Feed the stable capture controller while a recording is active.
      const video = recordingVideoRef.current;
      if (captureRef.current && !captureRef.current.isFinished && video) {
        const progress = captureRef.current.feed({
          landmarks,
          timestamp: video.currentTime,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
        });
        setValidFrames(progress.validFrames);
        if (progress.validFrames >= 10) {
          finishCapture();
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function finishCapture() {
    const capture = captureRef.current;
    if (!capture) return;
    const result = capture.finish();
    captureRef.current = null;
    if (result.ok && result.reference) {
      setReview({
        captured: result.reference,
        landmarks: result.reference.landmarks,
        approved: null,
      });
      setStep('review');
    } else if (result.reason) {
      setFailureMessage(rejectionMessage(result.reason));
      setStep('setup');
    }
  }

  // Camera lifecycle: StrictMode-safe; teardown on unmount/deps change.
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
          shoulderSide: side,
          prescribedTargetDeg: reference?.prescribedTargetDeg ?? 0,
        });
        movementRef.current = movement;
        movement.start();
        const loop = new MovementLoop({
          video,
          pose,
          camera,
          movement,
          onObservation: handleObservation,
        });
        loopRef.current = loop;
        loop.start();
      } catch (err) {
        if (cancelled) return;
        teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
        loopRef.current = null;
        poseRef.current = null;
        cameraRef.current = null;
        movementRef.current = null;
        setCameraError(err instanceof CameraError ? err.code : 'unknown');
      }
    }

    void setup();
    return () => {
      cancelled = true;
      teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
      loopRef.current = null;
      poseRef.current = null;
      cameraRef.current = null;
      movementRef.current = null;
      landmarksRef.current = null;
      captureRef.current = null;
    };
  }, [handleObservation, side, reference]);

  // Canvas sizing from the video's native dimensions (aspect-preserving
  // layout per the engine docs).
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

  // Draw loop: live skeleton, mirrored exactly once inside the renderer.
  useEffect(() => {
    let rafId: number | null = null;
    function draw() {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        drawSkeleton(ctx, landmarksRef.current, { mirrored: true });
      }
      rafId = requestAnimationFrame(draw);
    }
    rafId = requestAnimationFrame(draw);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // Countdown: 3-2-1 then start recording.
  useEffect(() => {
    if (step !== 'countdown') return;
    if (countdown === 0) {
      beginRecording();
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, countdown]);

  // Recording timer: elapsed display + auto-stop at the max window and
  // timeout polling per the integration doc (performance.now clock).
  useEffect(() => {
    if (step !== 'recording') return;
    const startedAt = performance.now();
    const interval = window.setInterval(() => {
      const elapsed = performance.now() - startedAt;
      setRecordingMs(elapsed);
      captureRef.current?.checkTimeout(performance.now());
      if (captureRef.current?.timedOut || elapsed >= MAX_RECORDING_MS) {
        finishCapture();
      }
    }, 200);
    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  function beginRecording() {
    const video = recordingVideoRef.current ?? videoRef.current;
    if (!video) return;
    setFailureMessage(null);
    captureRef.current = new StableReferenceCapture({
      patientId: 'local-patient',
      shoulderSide: side,
      baselineAngle: baselineValue,
      prescribedTargetDeg: targetValue,
    });
    // Per the integration doc: the timeout window begins at initiation,
    // on the same monotonic clock the frame timestamps are polled with.
    captureRef.current.start(performance.now());
    recordingVideoRef.current = video;
    setRecordingMs(0);
    setValidFrames(0);
    setStep('recording');
  }

  function handleStop() {
    finishCapture();
  }

  function handleCancel() {
    captureRef.current?.cancel();
    captureRef.current = null;
    setStep('setup');
  }

  function handleSave() {
    if (!review) return;
    const withAngles: ReferencePoseRecord = review.captured;
    const record =
      review.approved !== null
        ? withApproval(withAngles, { approved: review.approved })
        : withAngles;
    setSaving(true);
    void dataApi
      .saveReferencePose(record)
      .then(() => {
        onReferenceSaved(record);
        setReview({ ...review, captured: record });
        setStep('saved');
      })
      .finally(() => setSaving(false));
  }

  // Still preview of the saved pose's skeleton on a small canvas.
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (step !== 'review' && step !== 'saved') return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx || !review) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Draw in the video's native space; the canvas mirrors the pose as it
    // appeared on screen (mirrored once, like the live view).
    const source: Landmark[] = review.landmarks;
    drawSkeleton(ctx, source, { mirrored: true });
  }, [step, review]);

  if (cameraError) {
    return (
      <div>
        <h1 className="text-4xl font-bold text-slate-800">Set up your reference movement</h1>
        <Card className="mt-8 border-l-4 border-rose-400">
          <p className="text-xl leading-relaxed text-slate-700">
            {ERROR_MESSAGES[cameraError]}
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

  const recordingSeconds = Math.floor(recordingMs / 1000);
  const maxRecordingSeconds = Math.floor(MAX_RECORDING_MS / 1000);

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Set up your reference movement</h1>
      <p className="mt-3 text-xl text-slate-600">
        Record the movement your physiotherapist has approved. This will appear as a
        faint outline on your camera during sessions.
      </p>

      {reference && step === 'setup' && (
        <Card className="mt-6 max-w-[640px] border-l-4 border-sky-400">
          <p className="text-lg text-slate-700">
            You already have a saved reference — estimated{' '}
            <span className="font-semibold">{formatAngle(reference.referenceAngleDeg)}</span>,
            physiotherapist approval:{' '}
            <span className="font-semibold">
              {reference.reportedApproval.approved ? 'reported as approved' : 'not yet'}
            </span>
            . Recording again will replace it only after you save.
          </p>
        </Card>
      )}

      {failureMessage && step === 'setup' && (
        <Card className="mt-6 max-w-[640px] border-l-4 border-amber-400">
          <p className="text-lg text-amber-700">{failureMessage}</p>
        </Card>
      )}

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
            {step === 'countdown' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/60">
                <span className="text-8xl font-bold text-white">{countdown}</span>
                <p className="mt-2 text-xl text-white">Get ready</p>
              </div>
            )}
            {step === 'recording' && (
              <div className="absolute left-4 top-4 rounded-xl bg-slate-900/80 px-4 py-2">
                <span className="text-lg font-semibold text-rose-400">
                  Recording · {recordingSeconds}s / {maxRecordingSeconds}s
                </span>
              </div>
            )}
          </div>
          <p className="mt-3 text-base text-slate-500">
            Your video stays on your device and is never uploaded. Only movement
            measurements are kept.
          </p>
        </div>

        <div className="flex w-1/3 flex-col gap-4">
          {step === 'setup' && (
            <>
              <Card>
                <p className="text-lg font-medium text-slate-800">Which shoulder?</p>
                <div className="mt-3 flex gap-3">
                  <Button
                    onClick={() => setSide('left')}
                    aria-pressed={side === 'left'}
                    className={`flex-1 ${
                      side === 'left'
                        ? 'bg-sky-700 text-white'
                        : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Left
                  </Button>
                  <Button
                    onClick={() => setSide('right')}
                    aria-pressed={side === 'right'}
                    className={`flex-1 ${
                      side === 'right'
                        ? 'bg-sky-700 text-white'
                        : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Right
                  </Button>
                </div>
              </Card>
              <Card>
                <p className="text-lg font-medium text-slate-800">Baseline and target</p>
                <p className="mt-1 text-base text-slate-500">
                  Enter the values your physiotherapist gave you.
                </p>
                <label className="mt-4 block text-lg text-slate-700" htmlFor="setup-baseline">
                  Baseline angle (degrees)
                </label>
                <input
                  id="setup-baseline"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={180}
                  value={baselineInput}
                  onChange={(e) => setBaselineInput(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-3 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                  placeholder="e.g. 45"
                />
                <label className="mt-4 block text-lg text-slate-700" htmlFor="setup-target">
                  Target angle (degrees)
                </label>
                <input
                  id="setup-target"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={180}
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-3 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                  placeholder="e.g. 90"
                />
              </Card>
              <Card className="min-h-[64px]">
                {trackingMessage ? (
                  <p className="text-lg text-amber-700">{trackingMessage}</p>
                ) : (
                  <p className="text-lg text-emerald-700">Tracking is working.</p>
                )}
              </Card>
              <Button
                onClick={() => {
                  setCountdown(3);
                  setStep('countdown');
                }}
                disabled={!formValid || !trackingOkRef.current}
                className="w-full bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Record movement
              </Button>
            </>
          )}

          {step === 'countdown' && (
            <Card>
              <p className="text-xl text-slate-700">
                Get ready… the recording starts in {countdown} seconds.
              </p>
              <Button
                onClick={() => setStep('setup')}
                className="mt-4 w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Cancel
              </Button>
            </Card>
          )}

          {step === 'recording' && (
            <>
              <Card>
                <p className="text-xl font-medium text-slate-800">Recording</p>
                <p className="mt-2 text-lg leading-relaxed text-slate-600">
                  Move slowly to your comfortable limit and hold there. Stop if you
                  feel pain.
                </p>
                <p className="mt-4 text-lg text-slate-700">
                  Holding still — {validFrames} of 10 steady readings collected.
                </p>
                <div className="mt-2 h-2 w-full rounded-full bg-slate-200">
                  <div
                    className="h-2 rounded-full bg-sky-600 transition-all"
                    style={{ width: `${Math.min(100, (validFrames / 10) * 100)}%` }}
                  />
                </div>
              </Card>
              <Button
                onClick={handleStop}
                className="w-full bg-rose-600 text-white hover:bg-rose-700"
              >
                Stop
              </Button>
              <Button
                onClick={handleCancel}
                className="w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Cancel
              </Button>
            </>
          )}

          {step === 'review' && review && (
            <>
              <Card>
                <p className="text-base uppercase tracking-wide text-slate-500">
                  Chosen reference angle (estimated)
                </p>
                <p className="mt-1 text-4xl font-semibold text-sky-700">
                  {formatAngle(review.captured.referenceAngleDeg)}
                </p>
                <canvas
                  ref={previewCanvasRef}
                  width={320}
                  height={240}
                  className="mt-4 w-full rounded-xl bg-slate-900"
                />
                <p className="mt-4 text-xl font-medium text-slate-800">
                  Did your physiotherapist approve this movement?
                </p>
                <div className="mt-3 flex gap-3">
                  <Button
                    onClick={() => setReview({ ...review, approved: true })}
                    aria-pressed={review.approved === true}
                    className={`flex-1 ${
                      review.approved === true
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Yes, approved
                  </Button>
                  <Button
                    onClick={() => setReview({ ...review, approved: false })}
                    aria-pressed={review.approved === false}
                    className={`flex-1 ${
                      review.approved === false
                        ? 'bg-rose-600 text-white'
                        : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Not yet
                  </Button>
                </div>
                {review.approved === false && (
                  <p className="mt-3 text-base text-amber-700">
                    You can re-record after your physiotherapist reviews it.
                  </p>
                )}
              </Card>
              <Button
                onClick={handleSave}
                disabled={saving || review.approved === null}
                className="w-full bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Save reference
              </Button>
              <Button
                onClick={() => {
                  setReview(null);
                  setStep('setup');
                }}
                className="w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Record again
              </Button>
            </>
          )}

          {step === 'saved' && (
            <>
              <Card className="border-l-4 border-emerald-500">
                <p className="text-xl font-medium text-slate-800">Reference saved</p>
                <p className="mt-2 text-lg text-slate-600">
                  Saved angle (estimated):{' '}
                  {review ? formatAngle(review.captured.referenceAngleDeg) : '-'}
                </p>
                <p className="mt-1 text-lg text-slate-600">
                  Physiotherapist approval:{' '}
                  {review?.captured.reportedApproval.approved ? 'reported as approved' : 'not yet'}
                </p>
              </Card>
              <Button onClick={onStartSession} className="w-full bg-sky-700 text-white hover:bg-sky-800">
                Start a session
              </Button>
              <Button
                onClick={onBackToHome}
                className="w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Back to Home
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
