/**
 * Development-only tracking diagnostics metrics (Member 1, enhancement A).
 *
 * Pure calculation module: the diagnostics sandbox page feeds it
 * per-inference samples and renders the accumulated metrics. NOTHING in
 * here is used by the production patient website, and no camera frames,
 * images or personal identifiers are ever recorded — only numeric
 * performance metrics.
 *
 * Measurement definitions (documented, stable for benchmarking):
 * - Inference latency: wall-clock ms around ONE detectForVideo call
 *   (frames skipped as duplicates are excluded).
 * - Processed inference FPS: valid inference calls / elapsed recording
 *   time. This is deliberately DIFFERENT from the camera frame rate and
 *   the render (rAF) rate: the camera produces frames at its own rate,
 *   the render loop ticks faster, and only unique camera frames are
 *   processed.
 * - Valid tracking ratio: inference calls with an ok visibility gate
 *   result / total inference calls.
 * - Tracking loss event: a transition from valid to invalid tracking
 *   (a run of invalid frames is ONE event).
 * - Tracking recovery duration: ms from the first invalid frame of a
 *   loss event to the first valid frame after it.
 * - Stationary-pose angle variability: standard deviation of the
 *   smoothed angle over the recording (meaningful when the subject
 *   holds still — the diagnostics protocol asks for that).
 * - Camera/model init times: wall-clock ms around the respective async
 *   operations, recorded once.
 */

export interface DiagnosticsSample {
  /** performance.now() at the END of the inference call. */
  timestamp: number;
  /** Wall-clock ms of the inference call itself. */
  latencyMs: number;
  /** Visibility-gate result for this frame's landmarks. */
  trackingValid: boolean;
  /** Smoothed estimated shoulder angle (deg) or null when invalid. */
  angleDeg: number | null;
  /**
   * True when this sample falls inside an explicitly selected STATIONARY
   * measurement period (the developer pressed Start/End Stationary).
   * Only stationary samples contribute to the stationary-σ metric, so
   * intentional arm movements never contaminate it.
   */
  stationary: boolean;
  /**
   * EXPERIMENTAL measurements (Phase 2), OPTIONAL so Phase 1 callers
   * stay compatible. Unavailable values are represented EXPLICITLY as
   * null — never stale live values.
   */
  experimental?: {
    /** Experimental 3D shoulder angle (deg) or null when unavailable. */
    angle3dDeg: number | null;
    /** Repetition count at this observation (cumulative). */
    repetitionCount: number;
    /** Current repetition movement phase. */
    repetitionPhase: string;
    /** Torso inclination (deg) or null. */
    torsoInclinationDeg: number | null;
    /** Shoulder elevation fraction or null. */
    shoulderElevationFraction: number | null;
    /** Published alignment observation id. */
    alignmentObservation: string;
    /** Reference-relative inclination difference (deg) or null. */
    referenceInclinationDiffDeg: number | null;
    /** Body orientation rotation estimate (deg) or null. */
    orientationRotationDeg: number | null;
    /** Experimental stable peak (deg) or null. */
    stablePeakDeg: number | null;
    /** Production-definition max angle so far (deg) or null. */
    maxAngleDeg: number | null;
  };
}

export interface DiagnosticsContext {
  /** Selected model variant for this recording ('lite' | 'full'). */
  modelVariant: 'lite' | 'full';
  modelName: string;
  /** Delegate actually in use after init ('GPU' | 'CPU'). */
  activeDelegate: 'GPU' | 'CPU';
  /** min detection / presence / tracking confidences in force. */
  confidence: {
    minPoseDetectionConfidence: number;
    minPosePresenceConfidence: number;
    minTrackingConfidence: number;
    visibilityThreshold: number;
  };
  cameraWidth: number;
  cameraHeight: number;
  /** Wall-clock ms for getUserMedia + play. */
  cameraInitMs: number | null;
  /** Wall-clock ms for MediaPipe landmarker creation (model download included). */
  modelInitMs: number | null;
}

export interface DiagnosticsReport {
  context: DiagnosticsContext;
  /** Recording wall-clock duration (first sample → stop). */
  recordingDurationMs: number;
  /** Unique camera frames processed by inference. */
  inferenceCount: number;
  processedFps: number | null;
  avgLatencyMs: number | null;
  medianLatencyMs: number | null;
  validTrackingRatio: number | null;
  /** Completed loss events (valid→invalid runs). */
  trackingLossCount: number;
  /** Loss events per minute of recording; null when no time elapsed. */
  trackingLossPerMinute: number | null;
  avgRecoveryMs: number | null;
  maxRecoveryMs: number | null;
  /** Standard deviation of ALL valid angles (deg); null when <2 samples. */
  angleStdDevDeg: number | null;
  /**
   * Standard deviation of valid angles DURING the explicitly selected
   * stationary measurement period only (deg); null when <2 stationary
   * samples. Intentional arm movements are excluded by construction.
   */
  stationaryAngleStdDevDeg: number | null;
  /** Count of valid samples inside the stationary period. */
  stationarySampleCount: number;
  /** Min/max of valid angles for context. */
  angleMinDeg: number | null;
  angleMaxDeg: number | null;
}

/** Fixed 5th/50th/95th percentile helper is overkill; median suffices. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function stdDev(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Accumulates diagnostics samples and derives the report. Pure: the page
 * calls record() per inference and report() at stop.
 */
export class DiagnosticsRecorder {
  private readonly samples: DiagnosticsSample[] = [];
  private readonly context: DiagnosticsContext;

  constructor(context: DiagnosticsContext) {
    this.context = context;
  }

  record(sample: DiagnosticsSample): void {
    if (
      !Number.isFinite(sample.timestamp) ||
      !Number.isFinite(sample.latencyMs) ||
      sample.latencyMs < 0
    ) {
      return; // invalid sample: never counted
    }
    this.samples.push(sample);
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  /** Read-only access to the collected samples (for CSV export). */
  get collectedSamples(): readonly DiagnosticsSample[] {
    return this.samples;
  }

  /** Build the metrics report from the collected samples. */
  report(): DiagnosticsReport {
    const samples = this.samples;
    const first = samples.length > 0 ? samples[0]!.timestamp : null;
    const last = samples.length > 0 ? samples[samples.length - 1]!.timestamp : null;
    const durationMs = first !== null && last !== null ? last - first : 0;

    const latencies = samples.map((s) => s.latencyMs);
    const validSamples = samples.filter((s) => s.trackingValid);
    const angles = validSamples
      .map((s) => s.angleDeg)
      .filter((a): a is number => a !== null && Number.isFinite(a));
    const stationaryAngles = validSamples
      .filter((s) => s.stationary)
      .map((s) => s.angleDeg)
      .filter((a): a is number => a !== null && Number.isFinite(a));

    // Loss events: maximal runs of invalid samples.
    let trackingLossCount = 0;
    let inLoss = false;
    let recoveryDurations: number[] = [];
    let lossStart: number | null = null;
    for (const s of samples) {
      if (!s.trackingValid) {
        if (!inLoss) {
          inLoss = true;
          lossStart = s.timestamp;
          trackingLossCount++;
        }
      } else if (inLoss) {
        inLoss = false;
        if (lossStart !== null) recoveryDurations.push(s.timestamp - lossStart);
        lossStart = null;
      }
    }
    // An unresolved loss at stop is counted as a loss event with no
    // completed recovery (excluded from recovery durations).

    const processedFps =
      durationMs > 0 ? (samples.length / durationMs) * 1000 : null;
    const lossPerMinute =
      durationMs > 0 ? (trackingLossCount / durationMs) * 60000 : null;

    return {
      context: this.context,
      recordingDurationMs: durationMs,
      inferenceCount: samples.length,
      processedFps,
      avgLatencyMs:
        latencies.length > 0
          ? latencies.reduce((a, b) => a + b, 0) / latencies.length
          : null,
      medianLatencyMs: median(latencies),
      validTrackingRatio:
        samples.length > 0 ? validSamples.length / samples.length : null,
      trackingLossCount,
      trackingLossPerMinute: lossPerMinute,
      avgRecoveryMs:
        recoveryDurations.length > 0
          ? recoveryDurations.reduce((a, b) => a + b, 0) / recoveryDurations.length
          : null,
      maxRecoveryMs: recoveryDurations.length > 0 ? Math.max(...recoveryDurations) : null,
      angleStdDevDeg: stdDev(angles),
      stationaryAngleStdDevDeg: stdDev(stationaryAngles),
      stationarySampleCount: stationaryAngles.length,
      angleMinDeg: angles.length > 0 ? Math.min(...angles) : null,
      angleMaxDeg: angles.length > 0 ? Math.max(...angles) : null,
    };
  }
}

/** CSV export: one row per sample + a header. Dev-only, numeric data. */
const EXPERIMENTAL_CSV_COLUMNS: Array<
  [keyof NonNullable<DiagnosticsSample['experimental']>, string]
> = [
  ['angle3dDeg', 'exp_angle_3d_deg'],
  ['repetitionCount', 'exp_repetition_count'],
  ['repetitionPhase', 'exp_repetition_phase'],
  ['torsoInclinationDeg', 'exp_torso_inclination_deg'],
  ['shoulderElevationFraction', 'exp_shoulder_elevation_fraction'],
  ['alignmentObservation', 'exp_alignment_observation'],
  ['referenceInclinationDiffDeg', 'exp_reference_inclination_diff_deg'],
  ['orientationRotationDeg', 'exp_orientation_rotation_deg'],
  ['stablePeakDeg', 'exp_stable_peak_deg'],
  ['maxAngleDeg', 'exp_max_angle_deg'],
];

const fmt = (v: number | string | null | undefined) =>
  v === null || v === undefined ? '' : String(v);

export function samplesToCsv(samples: DiagnosticsSample[]): string {
  const hasExperimental = samples.some((s) => s.experimental !== undefined);
  const header = hasExperimental
    ? [
        'timestamp_ms',
        'latency_ms',
        'tracking_valid',
        'angle_deg',
        'stationary',
        ...EXPERIMENTAL_CSV_COLUMNS.map(([, name]) => name),
      ].join(',')
    : 'timestamp_ms,latency_ms,tracking_valid,angle_deg,stationary';
  const rows = samples.map((s) => {
    const base = [
      s.timestamp.toFixed(1),
      s.latencyMs.toFixed(1),
      s.trackingValid ? '1' : '0',
      s.angleDeg === null ? '' : s.angleDeg.toFixed(2),
      s.stationary ? '1' : '0',
    ];
    if (!hasExperimental) return base.join(',');
    const exp = s.experimental;
    return [
      ...base,
      ...EXPERIMENTAL_CSV_COLUMNS.map(([key]) => fmt(exp ? exp[key] : null)),
    ].join(',');
  });
  return [header, ...rows].join('\n');
}

/**
 * Measurement definitions embedded in every JSON export so the numbers
 * are self-describing for hackathon evaluation.
 */
export const METRIC_DEFINITIONS: Record<string, string> = {
  processedFps:
    'Unique camera frames processed by inference / elapsed recording time. ' +
    'Distinct from the camera frame rate and the render (rAF) rate.',
  latencyMs:
    'Wall-clock ms around ONE detectForVideo call (duplicate-frame skips excluded). ' +
    'Not the total render or camera-processing duration.',
  validTrackingRatio:
    'Inference calls whose visibility gate passed / ALL processed inference calls ' +
    '(invalid processed observations are included in the denominator).',
  trackingLossCount:
    'Transitions from valid to invalid tracking; a run of invalid frames is ONE event.',
  recoveryMs:
    'ms from the first invalid frame of a loss event to the first valid frame after it; ' +
    'a loss unresolved at stop is counted as an event but contributes no recovery duration.',
  angleStdDevDeg:
    'Standard deviation of ALL valid angle samples (includes intentional movement).',
  stationaryAngleStdDevDeg:
    'Standard deviation of valid angle samples INSIDE the explicitly selected ' +
    'stationary measurement period only.',
  cameraInitMs: 'Wall-clock ms around getUserMedia + video.play().',
  modelInitMs:
    'Wall-clock ms around MediaPipe landmarker creation. The first load in a ' +
    'page session may include a network download OR be served from the browser ' +
    'cache — actual cache/network behaviour is not measured. Record both first ' +
    'and subsequent in-page loads where practical; label them as such (not ' +
    '"cold"/"cached").',
};

/**
 * Experimental measurement definitions, embedded in JSON exports when
 * experimental data is present.
 */
export const EXPERIMENTAL_METRIC_DEFINITIONS: Record<string, string> = {
  angle3dDeg:
    'EXPERIMENTAL 3D shoulder angle from MediaPipe world landmarks (model-estimated ' +
    'depth, NOT a clinical measurement; not assumed more accurate than 2D).',
  repetitionCount:
    'EXPERIMENTAL observed movement cycles (finite state machine). Observed cycles, ' +
    'NOT prescribed-target achievement.',
  repetitionPhase: 'EXPERIMENTAL current state machine phase.',
  torsoInclinationDeg:
    'EXPERIMENTAL observable torso inclination from vertical (aspect-correct).',
  shoulderElevationFraction:
    'EXPERIMENTAL shoulder elevation difference as a fraction of shoulder width.',
  alignmentObservation:
    'EXPERIMENTAL neutral alignment observation id (never a medical assessment).',
  referenceInclinationDiffDeg:
    'EXPERIMENTAL phase-guarded reference-relative inclination difference (null when ' +
    'the movement phase is not comparable).',
  orientationRotationDeg:
    'EXPERIMENTAL approximate geometric orientation estimate — ambiguous between ' +
    'rotation and lean; not an anatomical rotation measurement.',
  stablePeakDeg:
    'EXPERIMENTAL time-qualified stable peak; the production maxMeasuredAngleDeg ' +
    'definition is unchanged.',
  maxAngleDeg:
    'Production-definition max angle observed in this diagnostic session.',
};

/**
 * JSON export of a finished report, optionally with the per-observation
 * experimental samples. No images, no identifiers.
 */
export function reportToJson(
  report: DiagnosticsReport,
  samples?: readonly DiagnosticsSample[],
): string {
  const payload: Record<string, unknown> = {
    metricDefinitions: METRIC_DEFINITIONS,
    ...report,
  };
  if (samples && samples.length > 0) {
    payload.metricDefinitions = {
      ...METRIC_DEFINITIONS,
      ...EXPERIMENTAL_METRIC_DEFINITIONS,
    };
    payload.observations = samples.map((s) => ({
      timestamp: s.timestamp,
      latencyMs: s.latencyMs,
      trackingValid: s.trackingValid,
      angleDeg: s.angleDeg,
      stationary: s.stationary,
      ...(s.experimental ? { experimental: s.experimental } : {}),
    }));
  }
  return JSON.stringify(payload, null, 2);
}
