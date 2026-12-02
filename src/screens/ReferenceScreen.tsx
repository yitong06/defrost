import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraError, openCamera, type CameraStream } from '../movement/camera';
import { PoseDetectionEngine } from '../movement/poseDetection';
import { MovementEngine } from '../movement/sessionObservation';
import { MovementLoop, teardownCameraSession } from '../movement/movementLoop';
import { drawSkeleton } from '../movement/skeletonRenderer';
import {
  captureReference,
  withApproval,
} from '../movement/referenceRecording';
import type { ReferenceRejectionReason } from '../movement/referenceRecording';
import type {
  Landmark,
  MovementObservation,
  ReferencePoseRecord,
  ShoulderSide,
} from '../movement/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { useReferenceApi } from '../ReferenceApiContext';

interface ReferenceScreenProps {
  reference: ReferencePoseRecord | null;
  onReferenceSaved: (record: ReferencePoseRecord) => void;
}

type Phase = 'live' | 'captured' | 'saved';
type CaptureStep = 'idle' | 'countdown';

const REJECTION_MESSAGES: Record<ReferenceRejectionReason, string> = {
  'no-person': 'No person was detected. Please sit in front of the camera and try again.',
  'landmarks-not-visible':
    'Your upper body was not fully visible. Please make sure your shoulder, elbow and hip can be seen, then try again.',
  'missing-landmarks': 'Some body points were missing. Please face the camera and try again.',
  'invalid-angle': 'The movement could not be measured. Please hold a steady pose and try again.',
  'invalid-dimensions': 'The camera picture was not ready. Please try again.',
};

const ERROR_MESSAGES: Record<CameraError['code'], string> = {
  'permission-denied':
    'Camera access was blocked. Please allow camera access in your browser settings, then try again.',
  'no-camera':
    'No camera was found. Please connect a webcam and make sure no other app is using it, then try again.',
  'insecure-context':
    'The camera needs a secure connection. Please open DeFrost using HTTPS and try again.',
  'not-supported':
    'This browser does not support camera access. Please try a current version of Chrome, Edge or Firefox.',
  unknown: 'Something went wrong while starting the camera. Please go back and try again.',
};

function formatAngle(value: number): string {
  return `${Math.round(value)}°`;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ReferenceScreen({ reference, onReferenceSaved }: ReferenceScreenProps) {
  const referenceApi = useReferenceApi();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loopRef = useRef<MovementLoop | null>(null);
  const poseRef = useRef<PoseDetectionEngine | null>(null);
  const cameraRef = useRef<CameraStream | null>(null);
  const movementRef = useRef<MovementEngine | null>(null);
  const landmarksRef = useRef<Landmark[] | null>(null);
  // Tracking gate for capture: only start a countdown when the engine is
  // reporting 'ok', so a capture never fires on a bad frame.
  const trackingOkRef = useRef(false);

  const [side, setSide] = useState<ShoulderSide>(reference?.shoulderSide ?? 'right');
  const [phase, setPhase] = useState<Phase>('live');
  const [captureStep, setCaptureStep] = useState<CaptureStep>('idle');
  const [countdown, setCountdown] = useState(3);
  const [captured, setCaptured] = useState<ReferencePoseRecord | null>(null);
  const [rejectReason, setRejectReason] = useState<ReferenceRejectionReason | null>(null);
  const [baselineInput, setBaselineInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [approvalYes, setApprovalYes] = useState<boolean | null>(null);
  const [approvalNote, setApprovalNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [cameraError, setCameraError] = useState<CameraError['code'] | null>(null);
  const [trackingMessage, setTrackingMessage] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);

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
          shoulderSide: side,
          prescribedTargetDeg: 0,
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
    };
  }, [handleObservation, side]);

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

  // Draw loop: live skeleton only (no ghost here). Mirroring applied once.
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

  function doCapture() {
    const video = videoRef.current;
    if (!video) return;
    const result = captureReference(
      landmarksRef.current,
      Date.now(),
      video.videoWidth,
      video.videoHeight,
      { patientId: 'local-patient', shoulderSide: side, baselineAngle: 0, prescribedTargetDeg: 0 },
    );
    if (result.ok && result.reference) {
      setCaptured(result.reference);
      setPhase('captured');
      setRejectReason(null);
    } else if (result.reason) {
      setRejectReason(result.reason);
    }
    setCaptureStep('idle');
  }

  // Countdown capture: the patient starts it, then just holds the pose —
  // no posing and clicking at the same time. The countdown only starts
  // when tracking is currently 'ok'.
  function startCountdown() {
    if (!trackingOkRef.current) {
      setRejectReason('landmarks-not-visible');
      return;
    }
    setRejectReason(null);
    setCaptureStep('countdown');
    setCountdown(3);
  }

  useEffect(() => {
    if (captureStep !== 'countdown') return;
    if (countdown === 0) {
      doCapture();
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureStep, countdown]);


  // Re-record goes through the same live capture: the camera only runs in
  // the 'live' phase, and captureReference returns a fresh record that
  // replaces the saved one only after the patient confirms and saves.

  function handleSave() {
    if (!captured) return;
    const baseline = Number(baselineInput);
    const target = Number(targetInput);
    if (!Number.isFinite(baseline) || !Number.isFinite(target)) return;

    const withAngles: ReferencePoseRecord = {
      ...captured,
      baselineAngle: baseline,
      prescribedTargetDeg: target,
    };
    const approved =
      approvalYes !== null ? withApproval(withAngles, {
        approved: approvalYes,
        ...(approvalNote.trim() ? { note: approvalNote.trim() } : {}),
      }) : withAngles;

    setSaving(true);
    void referenceApi
      .saveReference(approved)
      .then(() => {
        onReferenceSaved(approved);
        setCaptured(approved);
        setPhase('saved');
      })
      .finally(() => setSaving(false));
  }

  if (cameraError) {
    return (
      <div>
        <h1 className="text-4xl font-bold text-slate-800">My reference</h1>
        <Card className="mt-8 border-l-4 border-rose-400">
          <p className="text-xl leading-relaxed text-slate-700">
            {ERROR_MESSAGES[cameraError]}
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">My reference</h1>
      <p className="mt-3 text-xl text-slate-600">
        Record the movement pose your physiotherapist showed you. DeFrost uses it as
        your personal "Follow Yourself" guide.
      </p>

      {phase === 'live' && (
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
              {captureStep === 'countdown' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/50">
                  <span className="text-8xl font-bold text-white">{countdown}</span>
                  <p className="mt-2 text-xl text-white">Hold your position…</p>
                </div>
              )}
            </div>
            <p className="mt-3 text-base text-slate-500">
              Your video stays on your device and is never uploaded.
            </p>
          </div>
          <div className="flex w-1/3 flex-col gap-4">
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
              <p className="text-lg font-medium text-slate-800">Camera position</p>
              <p className="mt-2 text-base leading-relaxed text-slate-600">
                Stand or sit so your whole upper body faces the camera. For this
                exercise, position the camera {side === 'left' ? 'on your left side' : 'on your right side'} so the
                exercising arm is clearly visible. Your physiotherapist may also
                prescribe a front-facing view — either works, as long as your
                shoulder, elbow and hip can be seen.
              </p>
            </Card>
            <Card className="min-h-[64px]">
              {trackingMessage ? (
                <p className="text-lg text-amber-700">{trackingMessage}</p>
              ) : (
                <p className="text-lg text-emerald-700">
                  Tracking is good — you can start the capture.
                </p>
              )}
            </Card>
            {rejectReason && (
              <Card className="border-l-4 border-amber-400">
                <p className="text-lg text-amber-700">{REJECTION_MESSAGES[rejectReason]}</p>
              </Card>
            )}
            {captureStep === 'countdown' ? (
              <Button
                onClick={() => setCaptureStep('idle')}
                className="w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Cancel capture
              </Button>
            ) : (
              <Button
                onClick={startCountdown}
                className="w-full bg-sky-700 text-white hover:bg-sky-800"
              >
                Start capture
              </Button>
            )}
          </div>
        </div>
      )}

      {phase === 'captured' && captured && (
        <div className="mt-8 max-w-[640px]">
          <Card>
            <p className="text-base uppercase tracking-wide text-slate-500">
              Captured pose (estimated)
            </p>
            <p className="mt-1 text-4xl font-semibold text-sky-700">
              {formatAngle(captured.referenceAngleDeg)}
            </p>
            <p className="mt-1 text-base text-slate-500">
              This is an estimate, not a clinical measurement.
            </p>
          </Card>
          <Card className="mt-6">
            <p className="text-xl font-medium text-slate-800">Baseline and target</p>
            <p className="mt-1 text-base text-slate-500">
              Enter these exactly as instructed by your physiotherapist. Only change
              them on professional instruction.
            </p>
            <label className="mt-4 block text-lg text-slate-700" htmlFor="baseline-input">
              Baseline angle (degrees)
            </label>
            <input
              id="baseline-input"
              type="number"
              inputMode="numeric"
              value={baselineInput}
              onChange={(e) => setBaselineInput(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-3 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              placeholder="e.g. 45"
            />
            <label className="mt-4 block text-lg text-slate-700" htmlFor="target-input">
              Prescribed target (degrees)
            </label>
            <input
              id="target-input"
              type="number"
              inputMode="numeric"
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-3 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              placeholder="e.g. 90"
            />
          </Card>
          <Card className="mt-6">
            <p className="text-xl font-medium text-slate-800">
              Has your physiotherapist approved this reference?
            </p>
            <div className="mt-4 flex gap-4">
              <Button
                onClick={() => setApprovalYes(true)}
                aria-pressed={approvalYes === true}
                className={`flex-1 ${
                  approvalYes === true
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                }`}
              >
                Yes
              </Button>
              <Button
                onClick={() => setApprovalYes(false)}
                aria-pressed={approvalYes === false}
                className={`flex-1 ${
                  approvalYes === false
                    ? 'bg-rose-600 text-white'
                    : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
                }`}
              >
                Not yet
              </Button>
            </div>
            <label className="mt-4 block text-lg text-slate-700" htmlFor="approval-note">
              Note (optional)
            </label>
            <input
              id="approval-note"
              type="text"
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-4 py-3 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              placeholder="e.g. Approved at Tuesday's visit"
            />
          </Card>
          <div className="mt-8 flex gap-4">
            <Button
              onClick={() => {
                setPhase('live');
                setCaptured(null);
              }}
              className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
            >
              Back
            </Button>
            <Button
              onClick={handleSave}
              disabled={
                saving ||
                baselineInput === '' ||
                targetInput === '' ||
                !Number.isFinite(Number(baselineInput)) ||
                !Number.isFinite(Number(targetInput))
              }
              className="flex-1 bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save reference
            </Button>
          </div>
        </div>
      )}

      {phase === 'saved' && (
        <div className="mt-8 max-w-[640px]">
          <Card className="border-l-4 border-emerald-500">
            <p className="text-xl text-slate-700">
              Your reference is saved on this device. It will now appear as your ghost
              guide during sessions.
            </p>
          </Card>
          {(() => {
            const saved: ReferencePoseRecord | null = captured ?? reference;
            if (!saved) return null;
            return (
              <Card className="mt-6">
                <p className="text-base uppercase tracking-wide text-slate-500">
                  Saved reference
                </p>
                <dl className="mt-3 space-y-2 text-lg text-slate-700">
                  <div className="flex justify-between">
                    <dt>Recorded</dt>
                    <dd>{formatDate(saved.recordedAt)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Shoulder</dt>
                    <dd className="capitalize">{saved.shoulderSide}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Reference angle (estimated)</dt>
                    <dd>{formatAngle(saved.referenceAngleDeg)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Baseline</dt>
                    <dd>{formatAngle(saved.baselineAngle)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Prescribed target</dt>
                    <dd>{formatAngle(saved.prescribedTargetDeg)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Physio approval (self-reported)</dt>
                    <dd>{saved.reportedApproval.approved ? 'Yes' : 'Not yet'}</dd>
                  </div>
                </dl>
              </Card>
            );
          })()}
          <Button
            onClick={() => {
              setPhase('live');
              setCaptured(null);
              setApprovalYes(null);
              setApprovalNote('');
            }}
            className="mt-8 bg-sky-700 text-white hover:bg-sky-800"
          >
            Re-record reference
          </Button>
        </div>
      )}
    </div>
  );
}
