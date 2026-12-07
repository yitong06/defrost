import { useEffect, useRef, useState } from 'react';
import { PoseDetectionEngine } from '../movement/poseDetection';
import {
  extractLandmarkTriple,
  computeShoulderAngle,
} from '../movement/shoulderAngle';
import {
  captureReference,
  withApproval,
} from '../movement/referenceRecording';
import { checkLandmarkVisibility } from '../movement/landmarkVisibility';
import { withSequenceApproval } from '../movement/movementSequenceRecorder';
import { GhostSequencePlayer } from '../movement/ghostSequencePlayer';
import type { MovementReferenceSequence } from '../movement/types';
import type {
  Landmark,
  ReferencePoseRecord,
  ShoulderSide,
} from '../movement/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { drawSkeleton } from '../movement/skeletonRenderer';
import { useDataApi } from '../DataApiContext';
import { AuthError, ensureSignedIn } from '../services/auth';
import {
  readPersonalVideoMirrorPref,
  writePersonalVideoMirrorPref,
} from '../services/personalVideoMirrorPref';
import type { ActiveExercise } from '../services/standardExercises';

interface ReferenceSetupProps {
  reference: ReferencePoseRecord | null;
  /** The active animated sequence, for the saved-reference status card. */
  sequence: MovementReferenceSequence | null;
  /** The patient's current exercise source (standard pick / own video). */
  activeExercise: ActiveExercise | null;
  onBrowseExercises: () => void;
  onReferenceSaved: (
    record: ReferencePoseRecord,
    sequence: MovementReferenceSequence | null,
    videoUrl: string | null,
  ) => void;
  onReferenceDeleted: () => void;
  onStartSession: () => void;
  onBackToHome: () => void;
}

type Step = 'setup' | 'analysing' | 'review' | 'saved';

/** A frame sampled from the uploaded video with its measured angle. */
interface SampledFrame {
  landmarks: Landmark[];
  timestamp: number;
  videoWidth: number;
  videoHeight: number;
  angleDeg: number;
}

/** Upload guardrails for real-world phone recordings. */
const MAX_FILE_BYTES = 200 * 1024 * 1024; // 200 MB
const MAX_DURATION_S = 60; // one minute of movement is plenty for a reference
const PRECHECK_SECONDS = 2; // quick usability check before the full run
const SAMPLE_INTERVAL_S = 0.1; // seek-based sampling: ~10 samples/second
const MIN_SAMPLES = 10;
/** Backend sequence limits (services/movementSequence). */
const SEQUENCE_MIN_FRAMES = 20;
const SEQUENCE_MAX_FRAMES = 300;

function formatAngle(value: number): string {
  return `${Math.round(value)}°`;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m} min ${s} s` : `${s} seconds`;
}

/**
 * Wait until seeking to `time` has produced frame data, then resolve.
 * Uses the 'seeked' event so sampling is frame-accurate and works at
 * native speed regardless of video length.
 */
function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    const onSeeked = () => resolve();
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = time;
  });
}

/** Reject with `label` if the promise does not settle within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Sample one frame at the video's current position. Returns null when no
 * usable pose is found (person not visible, angle not computable).
 */
function sampleCurrentFrame(
  pose: PoseDetectionEngine,
  video: HTMLVideoElement,
  side: ShoulderSide,
): SampledFrame | null {
  const result = pose.detect(video, video.currentTime);
  if (!result?.landmarks?.length) return null;
  const landmarks = result.landmarks[0] as unknown as Landmark[];
  // Per-landmark visibility gate (the engine's own check): a frame whose
  // required shoulder/elbow/hip landmarks are unreliable is rejected, not
  // sampled — matching MovementSequenceRecorder's capture philosophy.
  if (!checkLandmarkVisibility(landmarks, side).quality.visibleLandmarks) {
    return null;
  }
  const triple = extractLandmarkTriple(landmarks, side);
  const angle = triple
    ? computeShoulderAngle(
        triple,
        video.videoWidth || undefined,
        video.videoHeight || undefined,
      )
    : null;
  if (angle === null || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  return {
    landmarks,
    timestamp: video.currentTime * 1000,
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    angleDeg: angle,
  };
}

/**
 * Pick the peak-pose frame: the highest-angle frames' median, so one
 * outlier frame cannot become the reference. The result is routed through
 * captureReference() so the stored record keeps the engine's validation
 * and snapshot semantics.
 */
function pickPeakFrame(frames: SampledFrame[]): SampledFrame {
  const sorted = [...frames].sort((a, b) => a.angleDeg - b.angleDeg);
  const topCount = Math.max(1, Math.min(5, Math.floor(sorted.length / 4) || 1));
  const top = sorted.slice(-topCount);
  const medianAngle =
    top.length % 2 === 1
      ? top[Math.floor(top.length / 2)]!.angleDeg
      : (top[top.length / 2 - 1]!.angleDeg + top[top.length / 2]!.angleDeg) / 2;
  let best = top[0]!;
  let bestDistance = Math.abs(best.angleDeg - medianAngle);
  for (const f of top) {
    const d = Math.abs(f.angleDeg - medianAngle);
    if (d < bestDistance) {
      best = f;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * Build a MovementReferenceSequence from the sampled video frames (the
 * same shape the engine's live recorder produces): elapsed timestamps
 * relative to the first frame and the measured max angle. Baseline is
 * the first sampled pose; the target is human-entered at save time.
 */
function buildSequence(
  samples: SampledFrame[],
  side: ShoulderSide,
  patientId: string,
): MovementReferenceSequence | null {
  if (samples.length === 0) return null;
  const first = samples[0]!.timestamp;
  // The player REQUIRES strictly increasing elapsedMs. Browser seeks are
  // frame-snapped: two consecutive samples can land on the same video
  // frame, producing identical timestamps after rounding. Deduplicate and
  // re-space so every frame is at least 1 ms after the previous one.
  const frames: Array<{
    elapsedMs: number;
    landmarks: Landmark[];
    angleDeg: number;
  }> = [];
  let lastElapsed = -1;
  for (const s of samples) {
    let elapsed = Math.max(1, Math.round(s.timestamp - first));
    if (elapsed <= lastElapsed) {
      // Same video frame as the previous sample (seek snapped back):
      // skip the duplicate rather than emitting a non-increasing time.
      if (elapsed < lastElapsed) continue;
      elapsed = lastElapsed + 1;
    }
    frames.push({ elapsedMs: elapsed, landmarks: s.landmarks, angleDeg: s.angleDeg });
    lastElapsed = elapsed;
  }
  if (frames.length === 0) return null;
  // Backend contract cap: a 60 s video at 10 Hz would produce 600 frames,
  // double the storable maximum. Thin UNIFORMLY (every k-th frame) so the
  // ghost keeps the movement's original pacing instead of clipping the end.
  const thinned =
    frames.length > SEQUENCE_MAX_FRAMES
      ? frames.filter(
          (_, i) =>
            i % Math.ceil(frames.length / SEQUENCE_MAX_FRAMES) === 0 ||
            i === frames.length - 1,
        )
      : frames;
  // Thinning can theoretically produce max+1 (interleaved last-frame keep):
  // drop from the middle tail if so, keeping the final frame.
  const finalFrames =
    thinned.length > SEQUENCE_MAX_FRAMES
      ? thinned.slice(0, SEQUENCE_MAX_FRAMES - 1).concat(thinned[thinned.length - 1]!)
      : thinned;
  // Re-space elapsed times if thinning changed the count: the player only
  // needs strictly increasing times; keeping the ORIGINAL elapsed values
  // preserves real pacing, so no re-spacing is needed.
  const maxAngle = Math.max(...finalFrames.map((f) => f.angleDeg));
  return {
    version: 1,
    patientId,
    exerciseId: 'shoulder-movement',
    shoulderSide: side,
    recordedAt: Date.now(),
    videoWidth: samples[0]!.videoWidth,
    videoHeight: samples[0]!.videoHeight,
    durationMs: finalFrames[finalFrames.length - 1]!.elapsedMs,
    frames: finalFrames,
    maxAngleDeg: maxAngle,
    // Baseline = the first sampled pose (setup-time ability); the target
    // is human-entered and applied at save time via withSequenceApproval.
    baselineAngle: finalFrames[0]!.angleDeg,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: false },
  };
}

export function ReferenceSetup({
  reference,
  sequence: activeSequence,
  activeExercise,
  onBrowseExercises,
  onReferenceSaved,
  onReferenceDeleted,
  onStartSession,
  onBackToHome,
}: ReferenceSetupProps) {
  const dataApi = useDataApi();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const replayVideoRef = useRef<HTMLVideoElement | null>(null);
  const poseRef = useRef<PoseDetectionEngine | null>(null);
  // Preview player for the animated ghost on the review screen (looping;
  // separate instance from any session player, per the integration doc).
  const previewPlayerRef = useRef<GhostSequencePlayer | null>(null);
  const previewRafRef = useRef<number | null>(null);

  const [step, setStep] = useState<Step>('setup');
  const [side, setSide] = useState<ShoulderSide>(reference?.shoulderSide ?? 'right');
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState(0);
  const [analysisStage, setAnalysisStage] = useState<'precheck' | 'full'>('precheck');
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [review, setReview] = useState<{
    record: ReferencePoseRecord;
    /** Null when the sampled video could not form a usable sequence. */
    sequence: MovementReferenceSequence | null;
    videoUrl: string;
    /** Video time (seconds) of the chosen peak frame, for the marker. */
    peakTimeSec: number;
    approved: boolean | null;
  } | null>(null);
  // Optional physio-advised target (degrees). Blank ⇒ 0 = not set; the
  // backend contract requires a HUMAN-ENTERED target, never derived.
  const [targetInput, setTargetInput] = useState<string>('');
  // The animated sequence failed to persist while the static record saved:
  // the saved screen must say so instead of claiming full success.
  const [sequenceSaveFailed, setSequenceSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // DISPLAY-only mirror for the uploaded personal video: some recordings
  // show the movement on the side opposite to what the patient finds
  // natural to follow. Persisted device-locally with the save; never
  // touches the video file, the landmark data or any measurement.
  const [videoMirrored, setVideoMirrored] = useState(() =>
    readPersonalVideoMirrorPref(),
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);

  function resetFlow() {
    if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    setUploadedUrl(null);
    setAnalysisProgress(0);
    setAnalysisStage('precheck');
    setFailureMessage(null);
    setSequenceSaveFailed(false);
    setReview(null);
    setStep('setup');
  }

  // Pose engine + preview player lifecycle: created on first analysis,
  // closed/reset on unmount. Reused across attempts.
  useEffect(() => {
    return () => {
      poseRef.current?.close();
      poseRef.current = null;
      if (previewRafRef.current !== null) cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
      previewPlayerRef.current = null;
      if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleUpload(file: File) {
    resetFlow();
    // Friendly guardrails before any processing: real clinic videos can be
    // huge or far too long for a single exercise reference.
    if (file.size > MAX_FILE_BYTES) {
      setFailureMessage(
        'This video file is too large (over 200 MB). Please ask your physiotherapist for a shorter recording of just the movement.',
      );
      return;
    }
    setUploadedUrl(URL.createObjectURL(file));
  }

  // Validate the uploaded video's metadata: readable, not too long.
  async function checkVideoFile(): Promise<string | null> {
    const video = videoRef.current;
    if (!video) return 'Something went wrong while reading the video. Please try uploading it again.';
    if (video.error) {
      return 'This video format could not be read on this device. Please ask your physiotherapist for a standard MP4 recording.';
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      return 'The video length could not be read. Please try uploading it again.';
    }
    if (video.duration > MAX_DURATION_S) {
      return `This video is ${formatDuration(video.duration)} long. For a movement reference please use a recording of one minute or less.`;
    }
    return null;
  }

  // Analysis: seek-based sampling through the pose engine. The video never
  // plays in real time — we jump every SAMPLE_INTERVAL_S, which is both
  // faster than playback and frame-accurate.
  async function analyseVideo() {
    if (!uploadedUrl) return;
    const video = videoRef.current;
    if (!video) return;
    setStep('analysing');
    setAnalysisProgress(0);
    setAnalysisStage('precheck');

    try {
      // The signed-in anonymous uid IS the patientId on every stored record
      // (Firestore rules reject writes whose patientId differs from it).
      const user = await ensureSignedIn();
      const patientId = user.uid;

      if (!poseRef.current) poseRef.current = new PoseDetectionEngine();
      const pose = poseRef.current;
      await pose.init();
      // Fresh analysis run (new or re-analysed video): restart the analysis
      // timeline so this video's t=0..N frames are all processed even if a
      // previous video consumed higher frame ids.
      pose.beginAnalysisSession();

      // Load and FULLY BUFFER the video before any seeking. Phone/screen-
      // recorder MP4s are often "non-faststart" (the index sits at the file
      // end); seeking a blob URL before the whole file is buffered stalls —
      // the first seek never completes and the analysis hangs. Waiting for
      // 'canplaythrough' guarantees every seek resolves with decodable data.
      if (!video.src) {
        video.src = uploadedUrl;
        video.load();
      }
      await new Promise<void>((resolve, reject) => {
        const onReady = () => resolve();
        const onError = () =>
          reject(new Error('video-decode-failed'));
        video.addEventListener('canplaythrough', onReady, { once: true });
        video.addEventListener('error', onError, { once: true });
        // Safety net: some browsers fire canplaythrough lazily for
        // fully-buffered blob URLs; a 20s timeout with a readyState check
        // keeps the flow moving either way.
        window.setTimeout(() => {
          if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) resolve();
        }, 20000);
      });

      const fileError = await checkVideoFile();
      if (fileError) {
        setFailureMessage(fileError);
        setStep('setup');
        return;
      }
      const duration = video.duration;

      // Seekability probe: if the very first seek never completes, the
      // recording's index is unusable in this browser — say so clearly
      // instead of hanging on "Analysing…" forever.
      try {
        await withTimeout(seekTo(video, 0), 10000, 'first-seek');
      } catch {
        setFailureMessage(
          'This recording could not be read on this device. Please ask your physiotherapist for a standard MP4 recording, or record again.',
        );
        setStep('setup');
        return;
      }

      // Phase 1 — quick pre-check: sample the first few seconds. If the
      // person is never visible there, fail fast with a specific message
      // instead of processing the whole video.
      let precheckSeen = 0;
      for (let t = 0; t < Math.min(PRECHECK_SECONDS, duration); t += SAMPLE_INTERVAL_S) {
        await withTimeout(seekTo(video, t), 10000, 'precheck-seek');
        if (sampleCurrentFrame(pose, video, side) !== null) precheckSeen++;
        setAnalysisProgress((t / Math.min(PRECHECK_SECONDS, duration)) * 100);
      }
      if (precheckSeen < 2) {
        setFailureMessage(
          'No clear upper-body movement was found at the start of this video. Please check the video shows the whole upper body and try again.',
        );
        setStep('setup');
        return;
      }

      // Phase 2 — full seek-based sampling pass. The pass seeks BACK to t=0
      // after the pre-check consumed t up to ~2 s: reset the pose engine's
      // frame-identity guard (source video time is not the analysis
      // timeline; the engine's inference clock stays strictly increasing).
      pose.beginAnalysisSession();
      setAnalysisStage('full');
      const samples: SampledFrame[] = [];
      for (let t = 0; t < duration; t += SAMPLE_INTERVAL_S) {
        // A single stalled seek is skipped rather than failing the whole
        // analysis; consecutive stalls are caught by the sample floor below.
        try {
          await withTimeout(seekTo(video, t), 10000, 'sample-seek');
        } catch {
          continue;
        }
        const frame = sampleCurrentFrame(pose, video, side);
        if (frame) samples.push(frame);
        setAnalysisProgress(Math.min(100, (t / duration) * 100));
      }

      // Enough usable frames? (floor mirrors the engine's capture
      // philosophy: a too-short window is not a usable reference)
      if (samples.length < MIN_SAMPLES) {
        setFailureMessage(
          'The person in the video was not clearly visible for long enough. Please upload a video where the shoulder, elbow and hip stay in view.',
        );
        setStep('setup');
        return;
      }

      const peak = pickPeakFrame(samples);
      const capture = captureReference(
        peak.landmarks,
        peak.timestamp,
        peak.videoWidth,
        peak.videoHeight,
        {
          patientId,
          shoulderSide: side,
          // Baseline = the measured angle of the reference pose itself (the
          // patient's ability at setup time). The TARGET is never derived:
          // it is human-entered from professional instruction (optional,
          // backend contract in services/records.ts) — 0 means not set.
          baselineAngle: peak.angleDeg,
          prescribedTargetDeg: 0,
        },
      );
      if (!capture.ok || !capture.reference) {
        setFailureMessage(
          'The movement could not be measured from this video. Please try another recording.',
        );
        setStep('setup');
        return;
      }
      // Too few usable frames for the backend's animated-reference floor:
      // keep the static reference flow instead of saving a sequence the
      // backend will refuse.
      const built = buildSequence(samples, side, patientId);
      const sequence =
        built && built.frames.length >= SEQUENCE_MIN_FRAMES ? built : null;
      setReview({
        record: capture.reference,
        sequence,
        videoUrl: uploadedUrl,
        peakTimeSec: peak.timestamp / 1000,
        approved: null,
      });
      setStep('review');
    } catch (err) {
      // Signed-out patients get the real reason: ensureSignedIn() never
      // auto-creates a guest after an intentional sign-out, and a generic
      // "video" message would point them at the wrong thing.
      setFailureMessage(
        err instanceof AuthError && err.code === 'signed-out'
          ? 'You are signed out. Use "Sign in" in the top-right corner, or continue as a guest, then analyse the video again.'
          : 'Something went wrong while reading the video. Please try uploading it again.',
      );
      setStep('setup');
    }
  }

  // Remove the saved reference (both the static record and the animated
  // sequence) — owner privacy: a deleted reference leaves no guide. The
  // atomic bundle API removes BOTH documents in one batch; assessments
  // survive deletion by design.
  function handleDeleteReference() {
    if (!reference) return;
    setDeleting(true);
    setDeleteFailure(null);
    void dataApi
      .deleteReferenceBundle()
      .then(() => {
        onReferenceDeleted();
      })
      .catch(() => {
        setDeleteFailure(
          'The reference could not be removed. Please check your internet connection and try again.',
        );
      })
      .finally(() => setDeleting(false));
  }

  /** Optional target entry: blank ⇒ 0 (not set); otherwise 1–360. */
  function parsedTargetDeg(): number {
    const trimmed = targetInput.trim();
    if (trimmed === '') return 0;
    if (!/^\d+$/.test(trimmed)) return 0;
    const value = Number(trimmed);
    return value >= 1 && value <= 360 ? value : 0;
  }

  function isTargetInputValid(): boolean {
    const trimmed = targetInput.trim();
    if (trimmed === '') return true;
    return /^\d+$/.test(trimmed) && Number(trimmed) >= 1 && Number(trimmed) <= 360;
  }

  function handleSave() {
    if (!review) return;
    const targetDeg = parsedTargetDeg();
    const record =
      review.approved !== null
        ? withApproval(
            { ...review.record, prescribedTargetDeg: targetDeg },
            { approved: review.approved },
          )
        : { ...review.record, prescribedTargetDeg: targetDeg };
    // Approval never carries over automatically: applied to the sequence
    // explicitly with the engine's withSequenceApproval. A null sequence
    // (video too short/unstable to animate) means a DELIBERATE static-only
    // choice — the atomic bundle API deletes any obsolete sequence in the
    // same batch. A sequence that EXISTS but fails validation makes the
    // bundle call THROW (never a silent downgrade) — that rejection is
    // surfaced below as a real failure with the previous reference intact.
    const sequence = review.sequence
      ? withSequenceApproval(
          { ...review.sequence, prescribedTargetDeg: targetDeg },
          {
            approved: review.approved ?? false,
          },
        )
      : null;
    setSaving(true);
    void dataApi
      .saveReferenceBundle({
        // Static records carry no exerciseId (legacy shape); the abduction
        // engine exercise is the only compatible identity (referenceGating).
        exerciseId: 'shoulder-movement',
        shoulderSide: record.shoulderSide,
        static: record,
        // Unapproved sequences stay local-memory-only (never persisted) —
        // null here encodes that deliberate choice to the backend, which
        // deletes the obsolete stored sequence atomically.
        sequence: sequence && review.approved ? sequence : null,
      })
      .then(() => {
        const savedSequence = sequence && review.approved ? sequence : null;
        // Persist the display-mirror preference with the save so the
        // session plays the video the same way it was previewed.
        writePersonalVideoMirrorPref(videoMirrored);
        onReferenceSaved(record, savedSequence, review.videoUrl);
        setReview({ ...review, record, sequence: savedSequence });
        setSequenceSaveFailed(false);
        setStep('saved');
      })
      .catch(() => {
        // Atomic failure: BOTH previous documents preserved server-side.
        // Surface a real failure — the patient retries without losing data.
        setFailureMessage(
          'The reference could not be saved. Please check your internet connection and try again. Your previous reference is unchanged.',
        );
        setStep('setup');
      })
      .finally(() => setSaving(false));
  }

  // Skeleton preview of the chosen peak pose, drawn over a still of the
  // video at the same moment — the patient sees exactly which part of
  // their movement became the reference.
  useEffect(() => {
    if (step !== 'review' && step !== 'saved') return;
    const canvas = previewCanvasRef.current;
    const video = replayVideoRef.current;
    if (!canvas || !review) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawAt = () => {
      if (!canvas.width || !canvas.height) {
        canvas.width = video?.videoWidth || 320;
        canvas.height = video?.videoHeight || 240;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (video && video.videoWidth > 0) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      drawSkeleton(ctx, review.record.landmarks, { mirrored: true });
    };

    if (!video) {
      drawAt();
      return;
    }
    const onSeeked = () => drawAt();
    video.addEventListener('seeked', onSeeked);
    if (video.readyState >= 2) {
      video.currentTime = review.peakTimeSec;
    } else {
      video.addEventListener(
        'loadeddata',
        () => {
          video.currentTime = review.peakTimeSec;
        },
        { once: true },
      );
    }
    return () => video.removeEventListener('seeked', onSeeked);
  }, [step, review]);

  // Seek the review video to the chosen pose when it first loads.
  useEffect(() => {
    if (step !== 'review') return;
    const video = replayVideoRef.current;
    if (!video || !review) return;
    const onLoaded = () => {
      video.currentTime = review.peakTimeSec;
    };
    video.addEventListener('loadeddata', onLoaded, { once: true });
    return () => video.removeEventListener('loadeddata', onLoaded);
  }, [step, review]);

  // Animated ghost preview: a dedicated looping GhostSequencePlayer over
  // the recorded sequence, drawn on the preview canvas (visual only).
  useEffect(() => {
    if (step !== 'review' || !review) {
      previewPlayerRef.current = null;
      return;
    }
    const canvas = previewCanvasRef.current;
    if (!canvas || !review.sequence) return;
    const player = new GhostSequencePlayer(review.sequence, { loop: true });
    previewPlayerRef.current = player;
    let rafId: number | null = null;

    const draw = () => {
      player.update(performance.now());
      const ctx = canvas.getContext('2d');
      const frame = player.state.currentFrame;
      if (ctx && frame) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        // Preview-only: draw the sequence pose itself as the outline (no
        // live patient here, so the alignment anchors are the pose's own).
        drawSkeleton(ctx, frame.landmarks, {
          mirrored: true,
          lineColor: 'rgba(52, 211, 153, 0.95)',
          jointColor: 'rgba(253, 230, 138, 1)',
          lineWidth: 5,
          jointRadius: 7,
        });
      }
      rafId = requestAnimationFrame(draw);
    };
    player.play();
    rafId = requestAnimationFrame(draw);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      previewRafRef.current = null;
      previewPlayerRef.current = null;
    };
  }, [step, review]);

  return (
    <div>
      {/* Hidden video element that drives analysis. */}
      <video ref={videoRef} src={uploadedUrl ?? undefined} playsInline muted className="hidden" />

      <h1 className="text-3xl font-bold text-slate-800 sm:text-4xl">
        Set up your reference movement
      </h1>
      <p className="mt-3 text-xl text-slate-600">
        Upload the movement your physiotherapist has approved. It becomes your guide
        during sessions.
      </p>

      {/* Active source indicator: a standard exercise may be in use. */}
      {activeExercise?.kind === 'standard' && (
        <Card className="mt-6 max-w-[640px] border-l-4 border-sky-400">
          <p className="text-lg font-medium text-slate-800">
            Current guide: {activeExercise.name} (standard exercise)
          </p>
          <p className="mt-1 text-base text-slate-500">
            Uploading your own video below replaces it with a personalised guide.
          </p>
          <Button
            onClick={onBrowseExercises}
            className="mt-3 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
          >
            Browse standard exercises
          </Button>
        </Card>
      )}

      {reference && step === 'setup' && (
        <Card className="mt-6 max-w-[640px] border-l-4 border-sky-400">
          <p className="text-lg font-medium text-slate-800">Your saved reference</p>
          <dl className="mt-3 space-y-2 text-lg text-slate-700">
            <div className="flex justify-between">
              <dt>Reference angle (estimated)</dt>
              <dd className="font-semibold">{formatAngle(reference.referenceAngleDeg)}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Shoulder</dt>
              <dd className="font-semibold capitalize">{reference.shoulderSide}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Target angle</dt>
              <dd className="font-semibold">
                {reference.prescribedTargetDeg > 0
                  ? `${Math.round(reference.prescribedTargetDeg)}° (from your physio)`
                  : 'not set'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt>Physiotherapist approval</dt>
              <dd className="font-semibold">
                {reference.reportedApproval.approved ? 'reported as approved' : 'not yet'}
              </dd>
            </div>
          </dl>
          {activeSequence ? (
            <p className="mt-3 text-base text-emerald-700">
              The moving guide is active for your sessions.
            </p>
          ) : (
            <p className="mt-3 text-base text-slate-500">
              The moving guide is not available — your outline shows a single held pose.
            </p>
          )}
          <p className="mt-1 text-base text-slate-500">
            Uploading a new video will replace it only after you save.
          </p>
          <div className="mt-4 flex gap-3">
            <Button
              onClick={handleDeleteReference}
              disabled={deleting}
              className="flex-1 bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {deleting ? 'Removing…' : 'Remove reference'}
            </Button>
          </div>
          {deleteFailure && (
            <p className="mt-3 text-base text-amber-700">{deleteFailure}</p>
          )}
        </Card>
      )}

      {failureMessage && step === 'setup' && (
        <Card className="mt-6 max-w-[640px] border-l-4 border-amber-400">
          <p className="text-lg text-amber-700">{failureMessage}</p>
        </Card>
      )}

      {step === 'setup' && (
        <div className="mt-8 max-w-[640px]">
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
          <Card className="mt-6">
            <p className="text-lg font-medium text-slate-800">Approved exercise video</p>
            <p className="mt-1 text-base text-slate-500">
              Upload the video your physiotherapist recorded of the approved movement
              (one minute or shorter). Make sure the whole upper body is visible.
            </p>
            <label htmlFor="video-upload" className="sr-only">
              Upload the approved exercise video
            </label>
            <input
              id="video-upload"
              type="file"
              accept="video/*"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleUpload(file);
              }}
              className="mt-4 w-full text-lg text-slate-700 file:mr-4 file:min-h-[48px] file:rounded-xl file:border-0 file:bg-sky-700 file:px-6 file:text-lg file:font-medium file:text-white hover:file:bg-sky-800"
            />
            <p className="mt-4 text-base text-slate-500">
              Your video stays on your device and is never uploaded. Only movement
              measurements are kept.
            </p>
          </Card>
          <Button
            onClick={() => void analyseVideo()}
            disabled={!uploadedUrl}
            className="mt-8 w-full bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Analyse movement
          </Button>
        </div>
      )}

      {step === 'analysing' && (
        <Card className="mt-8 max-w-[640px]">
          <p className="text-xl font-medium text-slate-800">
            {analysisStage === 'precheck' ? 'Checking the video…' : 'Analysing movement…'}
          </p>
          <p className="mt-2 text-lg text-slate-600">
            {analysisStage === 'precheck'
              ? 'Making sure the upper body is clearly visible.'
              : 'Reading the movement, frame by frame. The video is processed on your device.'}
          </p>
          <div className="mt-6 h-3 w-full rounded-full bg-slate-200">
            <div
              className="h-3 rounded-full bg-sky-600 transition-all"
              style={{ width: `${analysisProgress}%` }}
            />
          </div>
        </Card>
      )}

      {step === 'review' && review && (
        <div className="mt-8 flex flex-col gap-6 lg:flex-row lg:items-start">
          <div className="w-full lg:w-2/3">
            <Card>
              <p className="text-base uppercase tracking-wide text-slate-500">
                Movement video
              </p>
              <p className="mt-1 text-base text-slate-500">
                The marker shows where your reference pose was taken.
              </p>
              <video
                ref={replayVideoRef}
                src={review.videoUrl}
                controls
                playsInline
                className="mt-3 w-full rounded-xl bg-slate-900"
                style={videoMirrored ? { transform: 'scaleX(-1)' } : undefined}
              />
              {/* DISPLAY-only mirror toggle: flips the video preview (and
                  its session playback) horizontally. The saved reference
                  data — landmarks, angles, ghost — is never affected. */}
              <label className="mt-3 flex min-h-[48px] items-center gap-3 rounded-xl bg-slate-50 px-4 py-2 ring-1 ring-slate-200">
                <input
                  type="checkbox"
                  checked={videoMirrored}
                  onChange={(e) => setVideoMirrored(e.target.checked)}
                  className="h-5 w-5 rounded border-slate-400 text-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                />
                <span className="text-base font-medium text-slate-800">
                  Mirror video
                </span>
                <span className="text-base text-slate-500">
                  Show this movement flipped, if it is easier to follow.
                </span>
              </label>
              {/* Timeline marker: where in the movement the reference was picked. */}
              <div className="mt-2 h-3 w-full rounded-full bg-slate-200">
                <div
                  className="h-3 rounded-full bg-sky-600"
                  style={{
                    width: '10px',
                    marginLeft: `calc(${Math.min(100, (review.peakTimeSec / (videoRef.current?.duration || review.peakTimeSec * 2 || 1)) * 100)}% - 5px)`,
                  }}
                  title="Reference pose position"
                />
              </div>
            </Card>
          </div>
          <div className="flex w-full flex-col gap-4 lg:w-1/3">
            <Card>
              <p className="text-base uppercase tracking-wide text-slate-500">
                Reference pose (estimated)
              </p>
              <p className="mt-1 text-4xl font-semibold text-sky-700">
                {formatAngle(review.record.referenceAngleDeg)}
              </p>
              <canvas
                ref={previewCanvasRef}
                className="mt-4 w-full rounded-xl bg-slate-900"
              />
              <p className="mt-2 text-base text-slate-500">
                {review.sequence
                  ? 'This still shows the chosen pose; the outline animates through your recorded movement below it.'
                  : 'This still shows the chosen pose. The video was too short to animate — your guide will be a single held pose during sessions. A video of a few seconds or more gives the moving guide.'}
              </p>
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
              {/* Optional physio-advised target: HUMAN-ENTERED only — the
                  app never derives a target from the video (backend
                  contract). Blank keeps "no target set". */}
              <div className="mt-5 border-t border-slate-100 pt-4">
                <label className="flex flex-col gap-1">
                  <span className="text-lg font-medium text-slate-800">
                    Target angle — as advised by your physiotherapist (optional)
                  </span>
                  <span className="text-base text-slate-500">
                    Leave blank if your physiotherapist did not give you a target.
                  </span>
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={360}
                      value={targetInput}
                      onChange={(e) => setTargetInput(e.target.value)}
                      placeholder="e.g. 120"
                      className="min-h-[48px] w-32 rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                    />
                    <span className="text-lg text-slate-600">degrees</span>
                  </div>
                  {targetInput !== '' &&
                    (!/^\d+$/.test(targetInput.trim()) ||
                      Number(targetInput.trim()) < 1 ||
                      Number(targetInput.trim()) > 360) && (
                      <p className="text-base text-rose-700">
                        Please enter a whole number between 1 and 360, or leave it blank.
                      </p>
                    )}
                </label>
              </div>
            </Card>
            <Button
              onClick={handleSave}
              disabled={saving || review.approved === null || !isTargetInputValid()}
              className="w-full bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save reference
            </Button>
            <Button
              onClick={resetFlow}
              className="w-full bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
            >
              Choose another video
            </Button>
          </div>
        </div>
      )}

      {step === 'saved' && (
        <div className="mt-8 max-w-[640px]">
          <Card className="border-l-4 border-emerald-500">
            <p className="text-xl font-medium text-slate-800">Reference saved</p>
            <p className="mt-2 text-lg text-slate-600">
              Saved angle (estimated):{' '}
              {review ? formatAngle(review.record.referenceAngleDeg) : '-'}
            </p>
            <p className="mt-1 text-lg text-slate-600">
              Target angle:{' '}
              {review && review.record.prescribedTargetDeg > 0
                ? `${Math.round(review.record.prescribedTargetDeg)}° (from your physio)`
                : 'not set — your physio will advise'}
            </p>
            <p className="mt-1 text-lg text-slate-600">
              Physiotherapist approval:{' '}
              {review?.record.reportedApproval.approved ? 'reported as approved' : 'not yet'}
            </p>
            {sequenceSaveFailed && (
              <div className="mt-4 rounded-xl border-l-4 border-amber-400 bg-amber-50 p-4">
                <p className="text-lg font-medium text-slate-800">
                  The moving guide could not be saved
                </p>
                <p className="mt-1 text-base text-slate-700">
                  Your reference pose was saved, but the animated moving guide could not
                  be stored — your sessions will show a single held pose. Please check
                  your internet connection and upload the video again to retry. Your
                  previous moving guide (if any) is untouched.
                </p>
              </div>
            )}
          </Card>
          <Button onClick={onStartSession} className="mt-8 bg-sky-700 text-white hover:bg-sky-800">
            Start a session
          </Button>
          <Button
            onClick={onBackToHome}
            className="ml-4 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
          >
            Back to Home
          </Button>
        </div>
      )}
    </div>
  );
}
