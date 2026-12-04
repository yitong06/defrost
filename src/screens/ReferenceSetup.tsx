import { useEffect, useRef, useState } from 'react';
import { PoseDetectionEngine } from '../movement/poseDetection';
import {
  extractLandmarkTriple,
  computeShoulderAngle,
} from '../movement/shoulderAngle';
import { captureReference, withApproval } from '../movement/referenceRecording';
import type {
  Landmark,
  ReferencePoseRecord,
  ShoulderSide,
} from '../movement/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { drawSkeleton } from '../movement/skeletonRenderer';
import { useDataApi } from '../DataApiContext';

interface ReferenceSetupProps {
  reference: ReferencePoseRecord | null;
  onReferenceSaved: (record: ReferencePoseRecord, videoUrl: string | null) => void;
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

function formatAngle(value: number): string {
  return `${Math.round(value)}°`;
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

export function ReferenceSetup({
  reference,
  onReferenceSaved,
  onStartSession,
  onBackToHome,
}: ReferenceSetupProps) {
  const dataApi = useDataApi();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const replayVideoRef = useRef<HTMLVideoElement | null>(null);
  const poseRef = useRef<PoseDetectionEngine | null>(null);

  const [step, setStep] = useState<Step>('setup');
  const [side, setSide] = useState<ShoulderSide>(reference?.shoulderSide ?? 'right');
  const [baselineInput, setBaselineInput] = useState(
    reference ? String(Math.round(reference.baselineAngle)) : '',
  );
  const [targetInput, setTargetInput] = useState(
    reference ? String(Math.round(reference.prescribedTargetDeg)) : '',
  );
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState(0);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [review, setReview] = useState<{
    record: ReferencePoseRecord;
    videoUrl: string;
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

  function resetFlow() {
    if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    setUploadedUrl(null);
    setAnalysisProgress(0);
    setFailureMessage(null);
    setReview(null);
    setStep('setup');
  }

  // Pose engine lifecycle: created on first upload analysis, closed on
  // unmount. Reused across attempts.
  useEffect(() => {
    return () => {
      poseRef.current?.close();
      poseRef.current = null;
      if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleUpload(file: File) {
    resetFlow();
    setUploadedUrl(URL.createObjectURL(file));
  }

  // Analysis: play the uploaded video through the pose engine, sampling
  // per-frame landmarks and angles. The video never leaves the device.
  async function analyseVideo() {
    if (!uploadedUrl || !formValid) return;
    const video = videoRef.current;
    if (!video) return;
    setStep('analysing');
    setAnalysisProgress(0);

    try {
      if (!poseRef.current) poseRef.current = new PoseDetectionEngine();
      const pose = poseRef.current;
      await pose.init();

      await new Promise<void>((resolve) => {
        const onReady = () => resolve();
        video.addEventListener('loadeddata', onReady, { once: true });
        video.currentTime = 0;
        if (video.readyState >= 2) resolve();
      });

      const samples: SampledFrame[] = [];
      let invalidFrames = 0;
      const duration = video.duration || 0;

      await new Promise<void>((resolve) => {
        const onEnded = () => resolve();
        video.addEventListener('ended', onEnded, { once: true });

        const tick = () => {
          if (video.ended) {
            resolve();
            return;
          }
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            const result = pose.detect(video, video.currentTime);
            if (result && result.landmarks && result.landmarks.length > 0) {
              const landmarks = result.landmarks[0] as unknown as Landmark[];
              const triple = extractLandmarkTriple(landmarks, side);
              const angle = triple
                ? computeShoulderAngle(
                    triple,
                    video.videoWidth || undefined,
                    video.videoHeight || undefined,
                  )
                : null;
              if (
                angle !== null &&
                video.videoWidth > 0 &&
                video.videoHeight > 0
              ) {
                samples.push({
                  landmarks,
                  timestamp: video.currentTime * 1000,
                  videoWidth: video.videoWidth,
                  videoHeight: video.videoHeight,
                  angleDeg: angle,
                });
              } else {
                invalidFrames++;
              }
            } else {
              invalidFrames++;
            }
            if (duration > 0) {
              setAnalysisProgress(Math.min(100, (video.currentTime / duration) * 100));
            }
          }
          requestAnimationFrame(tick);
        };
        video.play();
        requestAnimationFrame(tick);
      });

      // Enough usable frames? (floor of 10, mirroring the engine's capture
      // philosophy: a too-short window is not a usable reference)
      if (samples.length < 10) {
        setFailureMessage(
          samples.length === 0 && invalidFrames === 0
            ? 'No movement was found in the video. Please check the video shows the whole upper body.'
            : 'The person in the video was not clearly visible for long enough. Please upload a video where the shoulder, elbow and hip stay in view.',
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
          patientId: 'local-patient',
          shoulderSide: side,
          baselineAngle: baselineValue,
          prescribedTargetDeg: targetValue,
        },
      );
      if (!capture.ok || !capture.reference) {
        setFailureMessage(
          'The movement could not be measured from this video. Please try another recording.',
        );
        setStep('setup');
        return;
      }
      setReview({ record: capture.reference, videoUrl: uploadedUrl, approved: null });
      setStep('review');
    } catch {
      setFailureMessage(
        'Something went wrong while reading the video. Please try uploading it again.',
      );
      setStep('setup');
    }
  }

  function handleSave() {
    if (!review) return;
    const record =
      review.approved !== null
        ? withApproval(review.record, { approved: review.approved })
        : review.record;
    setSaving(true);
    void dataApi
      .saveReferencePose(record)
      .then(() => {
        onReferenceSaved(record, review.videoUrl);
        setReview({ ...review, record });
        setStep('saved');
      })
      .finally(() => setSaving(false));
  }

  // Skeleton preview of the chosen peak pose.
  useEffect(() => {
    if (step !== 'review' && step !== 'saved') return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx || !review) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawSkeleton(ctx, review.record.landmarks, { mirrored: true });
  }, [step, review]);

  return (
    <div>
      {/* Hidden video element that drives analysis. */}
      <video ref={videoRef} src={uploadedUrl ?? undefined} playsInline muted className="hidden" />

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
            . Uploading a new video will replace it only after you save.
          </p>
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
          <Card className="mt-6">
            <p className="text-lg font-medium text-slate-800">Approved exercise video</p>
            <p className="mt-1 text-base text-slate-500">
              Upload the video your physiotherapist recorded of the approved movement.
              Make sure the whole upper body is visible.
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
            disabled={!formValid || !uploadedUrl}
            className="mt-8 w-full bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Analyse movement
          </Button>
        </div>
      )}

      {step === 'analysing' && (
        <Card className="mt-8 max-w-[640px]">
          <p className="text-xl font-medium text-slate-800">Analysing movement…</p>
          <p className="mt-2 text-lg text-slate-600">
            This takes a moment. The video is processed on your device.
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
        <div className="mt-8 flex items-start gap-6">
          <div className="w-2/3">
            <Card>
              <p className="text-base uppercase tracking-wide text-slate-500">
                Movement video
              </p>
              <video
                ref={replayVideoRef}
                src={review.videoUrl}
                controls
                playsInline
                className="mt-3 w-full rounded-xl bg-slate-900"
              />
            </Card>
          </div>
          <div className="flex w-1/3 flex-col gap-4">
            <Card>
              <p className="text-base uppercase tracking-wide text-slate-500">
                Reference angle (estimated)
              </p>
              <p className="mt-1 text-4xl font-semibold text-sky-700">
                {formatAngle(review.record.referenceAngleDeg)}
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
              Physiotherapist approval:{' '}
              {review?.record.reportedApproval.approved ? 'reported as approved' : 'not yet'}
            </p>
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
