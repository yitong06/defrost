import { useCallback, useEffect, useRef, useState } from 'react';
import { Info, Play, X } from 'lucide-react';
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
import { SessionAggregator } from '../movement/sessionAggregation';
import { PositioningGuide } from '../movement/positioningGuidance';
import { isMeasurementFresh } from '../movement/measurementFreshness';
import { exerciseMeasurementPolicy } from '../movement/exerciseCapabilities';
import { useVoiceGuide } from '../hooks/useVoiceGuide';
import type {
  Landmark,
  MovementObservation,
  MovementReferenceSequence,
  ReferencePoseRecord,
  TrackingQuality,
} from '../movement/types';
import type { SessionSummaryEntry } from '../types/ui';
import { useDataApi } from '../DataApiContext';
import { readPersonalVideoMirrorPref } from '../services/personalVideoMirrorPref';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { DemoVideoPlayer } from '../components/DemoVideoPlayer';

/** The active session's exercise identity (D3 — per-exercise analytics). */
export interface SessionExercise {
  exerciseId: string;
  shoulderSide: 'left' | 'right';
  /** Human-readable name for the session screen. */
  name: string;
}

interface CameraScreenProps {
  /** The gate-approved active reference (already gated by the caller). */
  reference: ReferencePoseRecord | null;
  /** The gate-approved active sequence (already gated by the caller). */
  sequence: MovementReferenceSequence | null;
  referenceVideoUrl: string | null;
  /** Small standard exercise demonstration clip (optional). */
  demoVideoUrl: string | null;
  /** The exercise identity for this session (D1/D3 wiring). */
  exercise: SessionExercise;
  /** Pre-fetched assessment snapshots for this exercise+side (D3). */
  assessedBaselineDeg: number | null;
  assessedTargetDeg: number | null;
  onSessionEnd: (summary: SessionSummaryEntry | null) => void;
  /** Save outcome of the just-ended session's summary (banner states). */
  onSessionSaveOutcome: (status: 'saved' | 'pending' | 'failed') => void;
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

/**
 * Standard demonstration clip for the session page when the patient has no
 * personal reference video: the FIRST standard exercise in the registry
 * (public/exercises). Kept in sync with index.json by convention; the
 * DemoVideoPlayer self-hides if the file is ever missing.
 */
export const DEFAULT_DEMO_VIDEO = '/exercises/pendulum-swing.mp4';

/**
 * The anatomical shoulder actually demonstrated in the default clip.
 * Derived from the clip's OWN recorded metadata (the standard sequence at
 * public/exercises/pendulum-swing-landmarks.json carries
 * shoulderSide: 'right'), NOT from screen coordinates: analysis of that
 * sequence shows the RIGHT wrist/elbow carrying the swing (right-wrist
 * x-spread 0.103 vs left 0.005) while the subject faces the camera.
 * Kept in sync with the clip by convention — mirroring the demo for the
 * opposite side is display-only and never touches landmark identity.
 * The registry test asserts this constant matches the shipped asset.
 */
const DEFAULT_DEMO_SHOULDER_SIDE = 'right' as const;

/**
 * Whether the standard demonstration clip must be horizontally mirrored
 * for this session: mirrored only when the session works the shoulder
 * OPPOSITE to the one demonstrated in the recording. Exported for
 * regression tests; display-only (CSS flip), never touches landmarks.
 */
export function shouldMirrorDemoVideo(sessionSide: 'left' | 'right'): boolean {
  return sessionSide !== DEFAULT_DEMO_SHOULDER_SIDE;
}

/**
 * Flip ghost canvas points horizontally (x → width − x): the display-space
 * equivalent of CSS scaleX(-1) on a video. Used so the ghost overlay
 * follows the mirrored personal reference video — DISPLAY ONLY, the
 * computed ghost points (and everything upstream: landmarks, angles,
 * engine) are untouched. Double-safe: flipping twice restores the input.
 */
export function flipPointsX<T extends { x: number; y: number }>(
  points: T[],
  canvasWidth: number,
): T[] {
  return points.map((p) => ({ ...p, x: canvasWidth - p.x }));
}

/**
 * The demo player shows either the caller-supplied clip (standard
 * exercise asset) or the registry's default clip. Mirroring is a decision
 * about the STANDARD asset only: a caller-supplied personal reference
 * video is NEVER mirrored here (it is the patient's own recording of
 * their own shoulder — a flip would misrepresent it). The mirrored flag
 * therefore applies only when the player is showing the known standard
 * clip path.
 */
export function isStandardDemoClip(src: string): boolean {
  return src === DEFAULT_DEMO_VIDEO;
}

function formatAngle(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '-' : `${Math.round(value)}°`;
}

export function CameraScreen({
  reference,
  sequence,
  referenceVideoUrl,
  demoVideoUrl,
  exercise,
  assessedBaselineDeg,
  assessedTargetDeg,
  onSessionEnd,
  onSessionSaveOutcome,
  onBackToHome,
  onSetUpReference,
}: CameraScreenProps) {
  const dataApi = useDataApi();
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
  // Session aggregation (ONE summary document on stop — see backend contract).
  const aggregatorRef = useRef<SessionAggregator | null>(null);
  // Stabilised positioning guidance (drives the status card + voice).
  const guideRef = useRef<PositioningGuide | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CameraErrorState | null>(null);
  const [currentAngle, setCurrentAngle] = useState<number | null>(null);
  // Whether the live angle is FRESH (a stale camera must never present an
  // old value as current — measurementFreshness contract).
  const [angleFresh, setAngleFresh] = useState(true);
  // The REAL tracking quality from the latest observation — the comparison
  // must reflect actual visibility, not a hardcoded 'ok' (audit issue 3).
  const [trackingQuality, setTrackingQuality] = useState<TrackingQuality>({
    status: 'landmarks-not-visible',
    visibleLandmarks: false,
  });
  const [guidanceMessage, setGuidanceMessage] = useState<string | null>(null);
  const [guidanceReady, setGuidanceReady] = useState(false);
  // Pause state: the engine suppresses observations while paused, and the
  // pause count is recorded on the session summary.
  const [paused, setPaused] = useState(false);
  // The rAF draw loop reads the CURRENT pause state without re-subscribing.
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  // The patient's own guide play/pause choice, preserved across a session
  // pause (which always freezes the guide) and restored on resume.
  const guideWantedRef = useRef(true);
  // The exercise measurement policy mirrors the exercise prop into a ref
  // so finishSession (a plain function over refs) honours it exactly.
  const measurementPolicyRef = useRef(exerciseMeasurementPolicy(exercise.exerciseId));
  measurementPolicyRef.current = exerciseMeasurementPolicy(exercise.exerciseId);
  // Whether the animated guide is playing (pause/restart control).
  const [playbackPlaying, setPlaybackPlaying] = useState(true);
  // Mobile pop-up sheet: null = closed, 'info' = session details,
  // 'guide' = guide controls (only offered when a sequence exists).
  const [panelOpen, setPanelOpen] = useState<'info' | 'guide' | null>(null);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  // Camera-freeze hint: frames stopped arriving while the session runs.
  const [freezeWarning, setFreezeWarning] = useState(false);

  const voice = useVoiceGuide(voiceEnabled);
  // One-shot flags for per-session events: target reached.
  const targetSpokenRef = useRef(false);

  const handleObservation = useCallback(
    (observation: MovementObservation, landmarks: Landmark[] | null) => {
      observationRef.current = observation;
      setTrackingQuality(observation.tracking);
      // Measurements (observations, angles, comparison) keep RAW landmarks;
      // only the DRAWING input is smoothed, per the engine integration doc.
      landmarksRef.current = smootherRef.current
        ? smootherRef.current.smooth(landmarks, performance.now())
        : landmarks;
      aggregatorRef.current?.record(observation);
      setCurrentAngle(observation.angle?.valueDeg ?? null);
      // Freshness: the displayed angle must be within the freshness window
      // of NOW (same performance.now() clock as the loop's timestamps).
      setAngleFresh(
        isMeasurementFresh(observation.angle ?? null, performance.now()),
      );
      // Stabilised positioning guidance replaces the raw tracking status:
      // hysteresis keeps the message from flickering frame to frame.
      const guide = guideRef.current;
      if (guide) {
        const guidance = guide.update(landmarks);
        setGuidanceMessage(guidance.isReady ? null : guidance.message);
        setGuidanceReady(guidance.isReady);
        voice.speakGuidance(guidance.id);
      }
      // Target reached: spoken ONCE per session, on the first valid
      // measurement that meets the prescribed target. Guard on the target
      // being SET (patient-assessment contract): null or 0 must never
      // trigger guidance (integration doc §2).
      const angle = observation.angle?.valueDeg;
      const target = observation.targetAtSession;
      if (
        angle !== null &&
        angle !== undefined &&
        Number.isFinite(angle) &&
        target !== null &&
        target > 0 &&
        angle >= target &&
        !targetSpokenRef.current
      ) {
        targetSpokenRef.current = true;
        voice.speakEvent('angle-target');
      }
      setFreezeWarning(false);
    },
    // voice is a stable object per mount; speakGuidance closes over the
    // enabled flag at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Camera-freeze watchdog: if the loop stops delivering observations for
  // a while (camera delivery stall), tell the patient instead of letting
  // a stale angle read as current. The voice announcement fires only on
  // the TRANSITION into frozen (freezeSpokenRef), not while frozen.
  const freezeSpokenRef = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (paused || loading) {
        freezeSpokenRef.current = false;
        return;
      }
      const last = observationRef.current;
      if (!last) return;
      const age = performance.now() - last.timestamp;
      const frozen = age > 2000;
      setFreezeWarning(frozen);
      if (frozen && !freezeSpokenRef.current) {
        freezeSpokenRef.current = true;
        voice.speakEvent('camera-frozen');
      }
      if (!frozen) freezeSpokenRef.current = false;
      setAngleFresh(
        isMeasurementFresh(last.angle ?? null, performance.now()),
      );
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, loading, voice]);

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
          // The ACTUAL exercise identity (D1): the engine suppresses
          // abduction-angle measurement for unsupported exercises.
          exerciseId: exercise.exerciseId,
          shoulderSide: exercise.shoulderSide,
          prescribedTargetDeg: reference?.prescribedTargetDeg ?? 0,
        });
        movementRef.current = movement;
        movement.start();
        smootherRef.current = new LandmarkSmoother();
        aggregatorRef.current = new SessionAggregator();
        aggregatorRef.current.bindShoulderSide(exercise.shoulderSide);
        guideRef.current = new PositioningGuide(exercise.shoulderSide);

        const loop = new MovementLoop({
          video,
          pose,
          camera,
          movement,
          onObservation: handleObservation,
        });
        loopRef.current = loop;
        loop.start();
        if (!cancelled) {
          setLoading(false);
          voice.speakEvent('session-start');
        }
      } catch (err) {
        if (cancelled) return;
        teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
        loopRef.current = null;
        poseRef.current = null;
        cameraRef.current = null;
        movementRef.current = null;
        aggregatorRef.current = null;
        guideRef.current = null;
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
      aggregatorRef.current = null;
      guideRef.current = null;
      smootherRef.current?.reset();
      smootherRef.current = null;
      landmarksRef.current = null;
      observationRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleObservation, reference]);

  // Canvas backing store from the video's NATIVE dimensions. Critical: the
  // skeleton renderer draws in video-pixel coordinates — without sizing the
  // backing store, it defaults to 300×150 and the coordinate scale stretches
  // the joints/lines across the whole canvas (giant dots). CSS then scales
  // the canvas element to the frame; the backing store must match the video.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onMetadata = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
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
  // Personal video display mirror: the patient's saved viewing preference
  // from the reference review (device-local). Display-only — it drives the
  // video CSS flip below AND the ghost display-follow flip in the draw
  // loop, so the reference movement renders in the same orientation as
  // the video the patient follows. The uploaded file, its landmarks, the
  // tracking and the measurements are all untouched.
  const personalVideoMirrored = referenceVideoUrl !== null && readPersonalVideoMirrorPref();
  // Animated ghost (Follow Yourself 2.0): when a recorded sequence is
  // available it plays through the GhostSequencePlayer and aligns via the
  // SAME static-ghost transform; the static record is the fallback.
  // The guide LOOPS during a guided session: a play-once reference would
  // freeze on its final frame seconds into the session, leaving the patient
  // without a guide. The patient follows at their own pace — playback does
  // not sync to them (the engine's phase synchronisation is future work).
  // Session pause ALWAYS freezes the guide (audit issue 2), overriding the
  // patient's Pause/Play guide choice until the session resumes; the
  // resume restores the patient's prior choice (guideWantedRef).
  useEffect(() => {
    let rafId: number | null = null;
    // A fresh player per session, separate from any preview player on the
    // reference screen.
    const seqPlayer = sequence ? new GhostSequencePlayer(sequence, { loop: true }) : null;
    seqPlayerRef.current = seqPlayer;
    if (seqPlayer?.isLoaded) seqPlayer.play();
    // Ghost display-follow: when the personal video is mirrored for display,
    // the ghost must flip with it so the reference movement renders in the
    // SAME orientation as the video the patient is following. The extra flip
    // is a display-coordinate transform only (canvas x → width − x after the
    // ghost points are computed, mirroring what scaleX(-1) does to the video
    // pixel grid) — landmarks, angles and the engine are untouched, and the
    // standard-exercise in-memory sequence mirror is not applied here.
    const ghostDisplayFlip = personalVideoMirrored;

    function draw() {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        drawSkeleton(ctx, landmarksRef.current, { mirrored: true });
        const video = videoRef.current;
        if (video && video.videoWidth > 0 && video.videoHeight > 0) {
          if (seqPlayer?.isLoaded) {
            // The guide freezes with the session: a paused session must not
            // keep advancing the ghost. On resume, restore the patient's
            // pre-pause choice (they may have had the guide paused).
            if (pausedRef.current) {
              seqPlayer.pause();
            } else if (guideWantedRef.current && seqPlayer.paused) {
              seqPlayer.play();
            }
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
              drawGhostSkeleton(
                ctx,
                ghostDisplayFlip ? flipPointsX(points, canvas.width) : points,
                seqPlayer.state.currentFrame?.landmarks ?? null,
                {
                  // High-contrast ghost for older adults: amber-green, thicker,
                  // clearly visible against any background while staying visually
                  // distinct from the cyan live skeleton.
                  lineColor: 'rgba(52, 211, 153, 0.95)',
                  jointColor: 'rgba(253, 230, 138, 1)',
                  lineWidth: 5,
                  jointRadius: 7,
                },
              );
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
            drawGhostSkeleton(
              ctx,
              ghostDisplayFlip && ghostPoints
                ? flipPointsX(ghostPoints, canvas.width)
                : ghostPoints,
              reference.landmarks,
              {
                // High-contrast ghost for older adults: amber-green, thicker,
                // clearly visible against any background while staying visually
                // distinct from the cyan live skeleton.
                lineColor: 'rgba(52, 211, 153, 0.95)',
                jointColor: 'rgba(253, 230, 138, 1)',
                lineWidth: 5,
                jointRadius: 7,
              },
            );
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
    // personalVideoMirrored is read once per effect run: the preference is
    // saved with the reference (before the session starts), so a session
    // renders consistently; a mid-session change is not a supported flow.
  }, [reference, sequence, personalVideoMirrored]);

  /**
   * Terminal stop: aggregate the session, persist ONE summary (skipping
   * empty sessions per the backend contract), then hand the result to the
   * post-session flow. Pain-stop and normal stop share this path; the
   * caller decides which screen follows.
   */
  function finishSession(stoppedEarly: boolean): void {
    const movement = movementRef.current;
    const aggregator = aggregatorRef.current;
    voice.speakEvent(stoppedEarly ? 'pain-stop' : 'session-end');
    voice.stop();
    const summary = aggregator?.summarise() ?? null;
    if (movement) movement.stop();
    teardownCameraSession(loopRef.current, poseRef.current, cameraRef.current);
    loopRef.current = null;
    poseRef.current = null;
    cameraRef.current = null;
    movementRef.current = null;
    aggregatorRef.current = null;
    guideRef.current = null;
    smootherRef.current = null;
    landmarksRef.current = null;
    observationRef.current = null;
    seqPlayerRef.current?.stop();

    const entry: SessionSummaryEntry | null = summary
      ? {
          sessionId: summary.sessionId,
          timestamp: Date.now(),
          // Per-exercise identity (D3): analytics and the passport scope
          // by exercise+side; without this, pendulum sessions would mix
          // into abduction histories.
          exerciseId: exercise.exerciseId,
          shoulderSide: summary.shoulderSide,
          // Engine policy already nulls angles for unsupported exercises
          // (never 0); persistMaxAngle honours the same contract.
          maxMeasuredAngleDeg: measurementPolicyRef.current.persistMaxAngle
            ? summary.maxMeasuredAngleDeg
            : null,
          baselineAngle: reference?.baselineAngle ?? 0,
          prescribedTargetDeg: summary.prescribedTargetDeg,
          // Assessment snapshots at session time (integration doc §2):
          // null = not established for this exercise+side.
          assessedBaselineDeg,
          assessedTargetDeg,
          pauseCount: summary.pauseCount,
          wasStoppedEarly: stoppedEarly,
          // Persisted times are EPOCH wall clock (patient history,
          // ordering, passport); duration stays monotonic-domain.
          // Null epoch (legacy) falls back to the local wall clock at save.
          startedAt: summary.startedAtEpochMs ?? Date.now(),
          endedAt: summary.endedAtEpochMs ?? Date.now(),
          durationSec: summary.durationSec,
          validFrameRatio: summary.validFrameRatio,
        }
      : null;

    const land = () => onSessionEnd(entry);
    if (entry) {
      // SaveOutcome contract (backend-reliability.md): never swallow the
      // outcome — saved/pending/failed drive the post-session banner via
      // onSessionSaveOutcome; pending resolves through the subscription.
      void dataApi
        .saveSessionSummary(entry)
        .then((outcome) => onSessionSaveOutcome(outcome.status))
        .catch(() => onSessionSaveOutcome('failed'))
        .finally(land);
    } else {
      land();
    }
  }

  function handleStopSession() {
    finishSession(false);
  }

  function handlePainStop() {
    finishSession(true);
  }

  function handleTogglePause() {
    const movement = movementRef.current;
    if (!movement) return;
    if (paused) {
      movement.resume();
      setPaused(false);
      voice.speakEvent('session-resume');
    } else {
      movement.pause();
      setPaused(true);
      voice.speakEvent('session-pause');
    }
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

  // Exercise measurement policy (D1): abduction-derived display is honest
  // per exercise — pendulum/unknown sessions show tracking and duration
  // but NO angle card, target guidance or comparison (never 0°).
  const measurementPolicy = exerciseMeasurementPolicy(exercise.exerciseId);

  const comparison = measurementPolicy.abductionTargetGuidance
    ? buildMovementComparison(
        currentAngle === null
          ? null
          : { valueDeg: currentAngle, isEstimate: true, timestamp: Date.now() },
        reference,
        trackingQuality,
      )
    : null;

  const baselineLabel = !measurementPolicy.abductionTargetGuidance
    ? '—'
    : comparison?.baselineAngleDeg === null
      ? 'Not set yet'
      : formatAngle(comparison?.baselineAngleDeg ?? null);
  // Provenance: the target is HUMAN-ENTERED from professional instruction
  // — 0/null means no physio-given target and is never invented here.
  const targetLabel = !measurementPolicy.abductionTargetGuidance
    ? '—'
    : comparison?.prescribedTargetDeg === null || (comparison?.prescribedTargetDeg ?? 0) <= 0
      ? 'Not set'
      : formatAngle(comparison!.prescribedTargetDeg);
  const targetSubLabel = !measurementPolicy.abductionTargetGuidance
    ? 'not measured for this exercise'
    : comparison?.prescribedTargetDeg === null || (comparison?.prescribedTargetDeg ?? 0) <= 0
      ? 'your physio will advise'
      : 'from your physio';
  const baselineSubLabel = !measurementPolicy.abductionTargetGuidance
    ? 'not measured for this exercise'
    : reference
    ? reference.baselineAngle > 0
      ? 'at your setup'
      : 'measured at your first session'
    : 'not available';

  const demoSrc = demoVideoUrl ?? DEFAULT_DEMO_VIDEO;
  // Mirror the standard demo clip when the session works the shoulder
  // OPPOSITE to the one demonstrated in the recording, so the moving arm
  // appears on the patient's working side. Display-only CSS flip, applied
  // ONLY to the known standard clip: the ghost overlay anchors to the
  // patient's live torso and is unaffected, and personal reference videos
  // are never mirrored (they are shown via referenceVideoUrl, outside
  // DemoVideoPlayer; a caller-supplied non-standard demoVideoUrl is also
  // left unmirrored — the flip decision is tied to the standard asset's
  // recorded shoulderSide, which a personal clip does not share).
  const demoMirrored = isStandardDemoClip(demoSrc) && shouldMirrorDemoVideo(exercise.shoulderSide);

  // Status line shown on the camera overlay + desktop status card.
  const statusText = freezeWarning
    ? 'Your camera seems to have stalled. Please check it is not covered and try pausing, then resuming.'
    : guidanceMessage
      ? guidanceMessage
      : paused
        ? 'Paused'
        : guidanceReady
          ? 'Tracking'
          : 'Getting ready…';
  const statusTone = freezeWarning
    ? 'text-amber-300'
    : guidanceMessage
      ? 'text-amber-300'
      : paused
        ? 'text-amber-300'
        : guidanceReady
          ? 'text-emerald-300'
          : 'text-slate-300';

  return (
    <div>
      {/* ONE shared camera tree: duplicating the media elements would give
          both mounts the same refs — the later one wins and the camera
          feeds whichever mounts last. All mobile/desktop differences are
          CSS + control chrome, never duplicated media elements. */}
      <h1 className="text-3xl font-bold text-slate-800 sm:text-4xl">Your session</h1>

      <div className="mt-4 flex flex-col gap-6 sm:mt-8 lg:flex-row lg:items-start">
        <div className="w-full lg:w-2/3">
          <div className="flex flex-col items-start gap-4 sm:flex-row">
            {/* The demonstration video lives ONLY in the side panel /
                below-camera card — never squeezed beside the live camera
                (it shrank the camera feed; the camera is the session). */}
            <div
              className="relative w-full flex-1 sm:h-[clamp(360px,calc(100dvh-13rem),760px)] sm:w-auto sm:flex-none sm:mx-auto overflow-hidden rounded-2xl bg-slate-900 shadow-sm ring-1 ring-slate-200"
              style={{ aspectRatio: '3 / 4' }}
            >
              <video
                ref={videoRef}
                playsInline
                muted
                className="absolute inset-0 h-full w-full object-cover"
                style={{ transform: 'scaleX(-1)' }}
              />
              <canvas
                ref={canvasRef}
                className="absolute inset-0 h-full w-full object-cover"
              />
              {loading && (
                <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80">
                  <p className="text-xl text-white">Getting your camera ready…</p>
                </div>
              )}
              {paused && (
                <div className="absolute inset-x-0 top-3 flex justify-center">
                  <span className="rounded-full bg-amber-600/90 px-4 py-1 text-base font-medium text-white">
                    Paused
                  </span>
                </div>
              )}
              {/* MOBILE overlays (lg:hidden): status pill + compact controls
                  anchored to the video — always reachable, no scrolling. */}
              {!loading && (
                <>
                  <div className="absolute inset-x-3 top-3 flex justify-center lg:hidden">
                    <span
                      className={`max-w-full truncate rounded-full bg-slate-900/70 px-4 py-1.5 text-base font-medium ${statusTone}`}
                      role="status"
                    >
                      {statusText}
                    </span>
                  </div>
                  <div className="absolute inset-x-3 bottom-3 flex gap-2 lg:hidden">
                    <button
                      type="button"
                      onClick={handleTogglePause}
                      className="min-h-[48px] flex-1 rounded-xl bg-white/90 px-3 text-sm font-semibold text-slate-900 backdrop-blur transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:text-base"
                    >
                      {paused ? 'Resume session' : 'Pause session'}
                    </button>
                    <button
                      type="button"
                      onClick={handleStopSession}
                      className="min-h-[48px] flex-1 rounded-xl bg-rose-600/90 px-3 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-rose-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 sm:text-base"
                    >
                      Stop session
                    </button>
                    <button
                      type="button"
                      onClick={handlePainStop}
                      className="min-h-[48px] flex-1 rounded-xl bg-amber-600/95 px-3 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 sm:text-base"
                    >
                      Pain — stop now
                    </button>
                  </div>
                </>
              )}
            </div>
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

          {/* MOBILE stats + pop-up triggers (desktop uses the cards).
              The SAME data as the desktop cards, compact: angle exercises
              show Baseline/Target/Current; policy-suppressed exercises
              (pendulum) show the honest no-angle card. */}
          <div className="mt-3 flex items-center gap-2 lg:hidden">
            {measurementPolicy.displayAngle ? (
              <div className="flex min-h-[56px] flex-1 items-center justify-between rounded-xl bg-white px-4 py-2 shadow-sm ring-1 ring-slate-200">
                <div>
                  <p className="text-sm uppercase tracking-wide text-slate-500">Current</p>
                  <p className="text-2xl font-semibold text-sky-700">
                    {formatAngle(angleFresh ? currentAngle : null)}
                  </p>
                </div>
                <div className="text-center">
                  <p className="text-sm uppercase tracking-wide text-slate-500">Target</p>
                  <p className="text-2xl font-semibold text-slate-800">{targetLabel}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm uppercase tracking-wide text-slate-500">Baseline</p>
                  <p className="text-2xl font-semibold text-slate-800">{baselineLabel}</p>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[56px] flex-1 items-center rounded-xl bg-white px-4 py-2 shadow-sm ring-1 ring-slate-200">
                <p className="text-base text-slate-700">
                  {exercise.name} — live tracking (no angle for this exercise)
                </p>
              </div>
            )}
            <button
              type="button"
              onClick={() => setPanelOpen('info')}
              aria-label="Open session details"
              className="flex h-[56px] w-[56px] shrink-0 items-center justify-center rounded-xl bg-sky-700 text-white shadow-sm transition-colors hover:bg-sky-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            >
              <Info className="h-6 w-6" aria-hidden />
            </button>
            {sequence && (
              <button
                type="button"
                onClick={() => setPanelOpen('guide')}
                aria-label="Open guide controls"
                className="flex h-[56px] w-[56px] shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm transition-colors hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <Play className="h-6 w-6" aria-hidden />
              </button>
            )}
          </div>

          {/* MOBILE: reference/demo video on the session page, mirroring
              the desktop side panel. The patient's uploaded physio video
              when present; otherwise the standard demonstration clip. */}
          <div className="mt-4 lg:hidden">
            {referenceVideoUrl ? (
              <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
                <p className="text-lg font-medium text-slate-800">Watch your movement</p>
                <video
                  src={referenceVideoUrl}
                  controls
                  playsInline
                  muted
                  className="mt-2 w-full rounded-xl bg-slate-900"
                  style={personalVideoMirrored ? { transform: 'scaleX(-1)' } : undefined}
                />
              </div>
            ) : (
              <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
                <p className="text-lg font-medium text-slate-800">How to do it</p>
                <DemoVideoPlayer src={demoSrc} mirrored={demoMirrored} />
              </div>
            )}
          </div>
        </div>

        {/* DESKTOP side panel (mobile equivalents live in the sheet). */}
        <div className="hidden w-1/3 flex-col gap-4 lg:flex">
          {/* Session controls card: desktop mirror of the mobile camera
              overlay (same condition, handlers and labels). Sticky so it
              stays reachable on shorter laptop screens. */}
          {!loading && (
            <div className="sticky top-4 flex flex-col gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
              <p className="text-base uppercase tracking-wide text-slate-500">
                Session controls
              </p>
              <button
                type="button"
                onClick={handleTogglePause}
                className="min-h-[48px] w-full rounded-xl bg-white px-3 text-base font-semibold text-slate-900 ring-1 ring-slate-300 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                {paused ? 'Resume session' : 'Pause session'}
              </button>
              <button
                type="button"
                onClick={handleStopSession}
                className="min-h-[48px] w-full rounded-xl bg-rose-600/90 px-3 text-base font-semibold text-white transition-colors hover:bg-rose-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
              >
                Stop session
              </button>
              <button
                type="button"
                onClick={handlePainStop}
                className="min-h-[48px] w-full rounded-xl bg-amber-600/95 px-3 text-base font-semibold text-white transition-colors hover:bg-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                Pain — stop now
              </button>
            </div>
          )}
          {measurementPolicy.displayAngle ? (
            <>
              <Card>
                <p className="text-base uppercase tracking-wide text-slate-500">Baseline</p>
                <p className="mt-1 text-3xl font-semibold text-slate-800">{baselineLabel}</p>
                <p className="text-base text-slate-500">{baselineSubLabel}</p>
              </Card>
              <Card>
                <p className="text-base uppercase tracking-wide text-slate-500">Target</p>
                <p className="mt-1 text-3xl font-semibold text-slate-800">{targetLabel}</p>
                <p className="text-base text-slate-500">{targetSubLabel}</p>
              </Card>
            </>
          ) : (
            <Card>
              <p className="text-base uppercase tracking-wide text-slate-500">
                {exercise.name}
              </p>
              <p className="mt-1 text-lg text-slate-600">
                Live tracking, session duration and pain monitoring are active. Angle
                measurement is not part of this exercise.
              </p>
            </Card>
          )}
          <Card>
            <p className="text-base uppercase tracking-wide text-slate-500">Current</p>
            <p className="mt-1 text-3xl font-semibold text-sky-700">
              {formatAngle(angleFresh ? currentAngle : null)}
            </p>
            <p className="text-base text-slate-500">
              {angleFresh ? 'estimated' : 'updating…'}
            </p>
          </Card>
          <Card className="min-h-[72px]">
            <p className={`text-lg ${statusTone.replace('300', '700')}`}>{statusText}</p>
          </Card>
          <Card>
            <label className="flex min-h-[44px] items-center gap-3 text-lg text-slate-700">
              <input
                type="checkbox"
                checked={voiceEnabled}
                onChange={(e) => {
                  setVoiceEnabled(e.target.checked);
                  if (!e.target.checked) voice.stop();
                }}
                className="h-5 w-5 accent-sky-700"
              />
              Voice guidance
            </label>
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
                      guideWantedRef.current = false;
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
                      guideWantedRef.current = true;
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
                    guideWantedRef.current = true;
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
                style={personalVideoMirrored ? { transform: 'scaleX(-1)' } : undefined}
              />
            </Card>
          ) : (
            <Card>
              {/* Same fallback as the mobile session page: the standard
                  demonstration clip whenever no personal video is present
                  (the blob URL never survives a page refresh). */}
              <p className="text-lg font-medium text-slate-800">How to do it</p>
              <DemoVideoPlayer src={demoSrc} mirrored={demoMirrored} />
              {reference && (
                <p className="mt-2 text-base text-slate-500">
                  Your saved reference is still shown as an outline. To also see your
                  own movement video during sessions, upload it again from “My
                  reference”.
                </p>
              )}
            </Card>
          )}
        </div>
      </div>

      {/* MOBILE pop-up sheet (bottom-sheet dialog; only reachable from the
          mobile bar buttons, which are lg:hidden). */}
      {panelOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-slate-900/50 p-3 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Session details"
          onClick={() => setPanelOpen(null)}
        >
          <div
            className="max-h-[75vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xl font-semibold text-slate-800">
                {panelOpen === 'info' ? 'Session details' : 'Your guide'}
              </h2>
              <button
                type="button"
                onClick={() => setPanelOpen(null)}
                aria-label="Close"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            {panelOpen === 'info' ? (
              <SessionInfoContent
                measurementPolicy={measurementPolicy}
                exerciseName={exercise.name}
                baselineLabel={baselineLabel}
                baselineSubLabel={baselineSubLabel}
                targetLabel={targetLabel}
                targetSubLabel={targetSubLabel}
                currentLabel={formatAngle(angleFresh ? currentAngle : null)}
                angleFresh={angleFresh}
                voiceEnabled={voiceEnabled}
                setVoiceEnabled={(v) => {
                  setVoiceEnabled(v);
                  if (!v) voice.stop();
                }}
              />
            ) : (
              <GuideControlsContent
                playbackPlaying={playbackPlaying}
                onToggle={() => {
                  guideWantedRef.current = !guideWantedRef.current;
                  if (guideWantedRef.current) seqPlayerRef.current?.play();
                  else seqPlayerRef.current?.pause();
                  setPlaybackPlaying(guideWantedRef.current);
                }}
                onRestart={() => {
                  guideWantedRef.current = true;
                  seqPlayerRef.current?.restart();
                  setPlaybackPlaying(true);
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Shared content for the mobile info sheet. */
function SessionInfoContent({
  measurementPolicy,
  exerciseName,
  baselineLabel,
  baselineSubLabel,
  targetLabel,
  targetSubLabel,
  currentLabel,
  angleFresh,
  voiceEnabled,
  setVoiceEnabled,
}: {
  measurementPolicy: { displayAngle: boolean };
  exerciseName: string;
  baselineLabel: string;
  baselineSubLabel: string;
  targetLabel: string;
  targetSubLabel: string;
  currentLabel: string;
  angleFresh: boolean;
  voiceEnabled: boolean;
  setVoiceEnabled: (v: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {measurementPolicy.displayAngle ? (
        <>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="text-base uppercase tracking-wide text-slate-500">Current</p>
            <p className="mt-1 text-3xl font-semibold text-sky-700">{currentLabel}</p>
            <p className="text-base text-slate-500">{angleFresh ? 'estimated' : 'updating…'}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="text-base uppercase tracking-wide text-slate-500">Baseline</p>
            <p className="mt-1 text-2xl font-semibold text-slate-800">{baselineLabel}</p>
            <p className="text-base text-slate-500">{baselineSubLabel}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="text-base uppercase tracking-wide text-slate-500">Target</p>
            <p className="mt-1 text-2xl font-semibold text-slate-800">{targetLabel}</p>
            <p className="text-base text-slate-500">{targetSubLabel}</p>
          </div>
        </>
      ) : (
        <div className="rounded-xl bg-slate-50 p-4">
          <p className="text-lg font-medium text-slate-800">{exerciseName}</p>
          <p className="mt-1 text-base text-slate-600">
            Live tracking, session duration and pain monitoring are active. Angle
            measurement is not part of this exercise.
          </p>
        </div>
      )}
      <label className="flex min-h-[44px] items-center gap-3 text-lg text-slate-700">
        <input
          type="checkbox"
          checked={voiceEnabled}
          onChange={(e) => setVoiceEnabled(e.target.checked)}
          className="h-5 w-5 accent-sky-700"
        />
        Voice guidance
      </label>
      <p className="text-base text-slate-500">
        Your video stays on your device and is never uploaded.
      </p>
    </div>
  );
}

/** Shared content for the mobile guide sheet. */
function GuideControlsContent({
  playbackPlaying,
  onToggle,
  onRestart,
}: {
  playbackPlaying: boolean;
  onToggle: () => void;
  onRestart: () => void;
}) {
  return (
    <div>
      <p className="text-base text-slate-600">
        The green outline on your camera follows your recorded movement. Follow along at
        your own comfortable pace.
      </p>
      <div className="mt-4 flex gap-3">
        <Button
          onClick={onToggle}
          className={`flex-1 ${
            playbackPlaying
              ? 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
              : 'bg-sky-700 text-white hover:bg-sky-800'
          }`}
        >
          {playbackPlaying ? 'Pause guide' : 'Play guide'}
        </Button>
        <Button
          onClick={onRestart}
          className="flex-1 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Restart
        </Button>
      </div>
    </div>
  );
}
