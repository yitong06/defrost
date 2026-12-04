import { describe, expect, it } from 'vitest';

import {
  DiagnosticsRecorder,
  samplesToCsv,
  reportToJson,
  DiagnosticsSample,
  DiagnosticsContext,
} from '../diagnosticsMetrics';

const CONTEXT: DiagnosticsContext = {
  modelVariant: 'lite',
  modelName: 'BlazePose GHUM Lite (pose_landmarker_lite, float16/1)',
  activeDelegate: 'GPU',
  confidence: {
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    visibilityThreshold: 0.5,
  },
  cameraWidth: 720,
  cameraHeight: 1280,
  cameraInitMs: 320,
  modelInitMs: 2100,
};

function sample(
  timestamp: number,
  latencyMs: number,
  trackingValid: boolean,
  angleDeg: number | null,
  stationary = false,
): DiagnosticsSample {
  return { timestamp, latencyMs, trackingValid, angleDeg, stationary };
}

describe('DiagnosticsRecorder — latency and FPS', () => {
  it('computes average and median latency, processed FPS over the elapsed window', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    // 6 inferences over 2 seconds → 3 FPS processed.
    for (let i = 0; i < 6; i++) {
      r.record(sample(1000 + i * 400, 30 + i * 5, true, 45));
    }
    const report = r.report();
    expect(report.inferenceCount).toBe(6);
    expect(report.processedFps).toBeCloseTo(3, 5);
    // Mean of latencies 30, 35, ..., 55 = 42.5.
    expect(report.avgLatencyMs).toBeCloseTo(42.5, 5);
    expect(report.medianLatencyMs).toBeCloseTo(42.5, 5);
  });

  it('median latency is exact for even and odd counts', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    for (const l of [10, 30, 20]) r.record(sample(1000, l, true, 45));
    expect(r.report().medianLatencyMs).toBe(20);
    const r2 = new DiagnosticsRecorder(CONTEXT);
    for (const l of [10, 30, 20, 40]) r2.record(sample(1000, l, true, 45));
    expect(r2.report().medianLatencyMs).toBe(25);
  });

  it('empty recording reports nulls, never zeros or NaN', () => {
    const report = new DiagnosticsRecorder(CONTEXT).report();
    expect(report.inferenceCount).toBe(0);
    expect(report.processedFps).toBeNull();
    expect(report.avgLatencyMs).toBeNull();
    expect(report.medianLatencyMs).toBeNull();
    expect(report.validTrackingRatio).toBeNull();
    expect(report.angleStdDevDeg).toBeNull();
    expect(report.trackingLossPerMinute).toBeNull();
  });

  it('invalid samples are never counted', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(Number.NaN, 30, true, 45));
    r.record(sample(1000, Number.NaN, true, 45));
    r.record(sample(1000, -5, true, 45));
    expect(r.sampleCount).toBe(0);
  });

  it('processed FPS distinguishes from camera/render rate: duplicates excluded by caller', () => {
    // The caller only records per UNIQUE camera frame; 10 unique frames
    // over 5 s = 2 processed FPS even if the display is 60 Hz.
    const r = new DiagnosticsRecorder(CONTEXT);
    for (let i = 0; i < 10; i++) {
      r.record(sample(1000 + i * 500, 25, true, 40));
    }
    expect(r.report().processedFps).toBeCloseTo(10 / 4.5, 5); // 10 frames over 4.5 s
  });
});

describe('DiagnosticsRecorder — tracking quality', () => {
  it('valid tracking ratio counts only valid frames', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    for (let i = 0; i < 8; i++) r.record(sample(1000 + i * 100, 20, true, 45));
    for (let i = 0; i < 2; i++) r.record(sample(1800 + i * 100, 20, false, null));
    const report = r.report();
    expect(report.validTrackingRatio).toBeCloseTo(0.8, 5);
  });

  it('a run of invalid frames is ONE loss event with ONE recovery duration', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(1000, 20, true, 45));
    // Loss run: 3 invalid frames = 1 event.
    r.record(sample(1100, 20, false, null));
    r.record(sample(1200, 20, false, null));
    r.record(sample(1300, 20, false, null));
    // Recovery at 1500.
    r.record(sample(1500, 20, true, 45));
    // Second loss: 1 invalid frame.
    r.record(sample(2000, 20, false, null));
    r.record(sample(2100, 20, true, 45));
    const report = r.report();
    expect(report.trackingLossCount).toBe(2);
    expect(report.avgRecoveryMs).toBeCloseTo((400 + 100) / 2, 5);
    expect(report.maxRecoveryMs).toBe(400);
  });

  it('an unresolved loss at stop counts as a loss with no completed recovery', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(1000, 20, true, 45));
    r.record(sample(1100, 20, false, null));
    r.record(sample(1200, 20, false, null));
    const report = r.report();
    expect(report.trackingLossCount).toBe(1);
    expect(report.avgRecoveryMs).toBeNull();
  });

  it('loss frequency is per minute of recording', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    // 10 s recording with 5 loss events → 30/min.
    let t = 0;
    for (let i = 0; i < 5; i++) {
      r.record(sample((t += 100), 20, true, 45));
      r.record(sample((t += 100), 20, false, null));
      r.record(sample((t += 1000), 20, true, 45));
    }
    // Duration approx 5.5 s; assert approximate per-minute value.
    const report = r.report();
    expect(report.trackingLossCount).toBe(5);
    expect(report.trackingLossPerMinute).toBeGreaterThan(40);
    expect(report.trackingLossPerMinute).toBeLessThan(60);
  });
});

describe('DiagnosticsRecorder — angle variability', () => {
  it('stationary-pose variability: std dev of valid angles only', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    const angles = [45.0, 45.2, 44.8, 45.1, 44.9, 45.3];
    angles.forEach((a, i) => r.record(sample(1000 + i * 100, 20, true, a)));
    const report = r.report();
    expect(report.angleStdDevDeg).not.toBeNull();
    expect(report.angleStdDevDeg!).toBeLessThan(0.3);
    expect(report.angleMinDeg).toBeCloseTo(44.8, 5);
    expect(report.angleMaxDeg).toBeCloseTo(45.3, 5);
  });

  it('invalid frames contribute no angle values', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(1000, 20, true, 45));
    r.record(sample(1100, 20, false, null)); // angle null
    r.record(sample(1200, 20, true, 45));
    const report = r.report();
    // Two valid samples of equal value → zero variance.
    expect(report.angleStdDevDeg).toBeCloseTo(0, 5);
  });

  it('fewer than two valid angles yields null variability', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(1000, 20, true, 45));
    expect(r.report().angleStdDevDeg).toBeNull();
  });
});

describe('export helpers', () => {
  it('CSV has a header and one row per sample', () => {
    const samples = [
      sample(1000, 25.5, true, 45.2),
      sample(1100, 30.1, false, null),
    ];
    const csv = samplesToCsv(samples);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('timestamp_ms,latency_ms,tracking_valid,angle_deg,stationary');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('1000.0,25.5,1,45.20,0');
    expect(lines[2]).toBe('1100.0,30.1,0,,0');
  });

  it('experimental columns appear in the CSV only when present (Phase 1 compatibility)', () => {
    // Phase 1 samples: no experimental block → original columns only.
    const phase1 = samplesToCsv([sample(1000, 25, true, 45)]);
    expect(phase1.split('\n')[0]).toBe(
      'timestamp_ms,latency_ms,tracking_valid,angle_deg,stationary',
    );
    // Phase 2 samples: extended columns, nulls explicit as empty cells.
    const phase2 = samplesToCsv([
      { ...sample(1000, 25, true, 45), experimental: {
        angle3dDeg: 47.2, repetitionCount: 2, repetitionPhase: 'upper',
        torsoInclinationDeg: 3.1, shoulderElevationFraction: 0.05,
        alignmentObservation: 'aligned', referenceInclinationDiffDeg: null,
        orientationRotationDeg: -8.0, stablePeakDeg: null, maxAngleDeg: 60,
      } },
    ]);
    const lines = phase2.split('\n');
    expect(lines[0]).toContain('exp_angle_3d_deg');
    expect(lines[0]).toContain('exp_stable_peak_deg');
    expect(lines[1]).toContain('47.2');
    expect(lines[1]).toContain('aligned');
    // null experimental values are explicit empty cells, not stale values.
    expect(lines[1]!.endsWith(',,60')).toBe(true);
  });

  it('JSON export embeds experimental definitions and observations when samples are provided', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record({
      ...sample(1000, 25, true, 45),
      experimental: {
        angle3dDeg: null, repetitionCount: 1, repetitionPhase: 'resting',
        torsoInclinationDeg: 2, shoulderElevationFraction: 0.01,
        alignmentObservation: 'aligned', referenceInclinationDiffDeg: null,
        orientationRotationDeg: null, stablePeakDeg: 45, maxAngleDeg: 45,
      },
    });
    const parsed = JSON.parse(reportToJson(r.report(), r.collectedSamples));
    expect(parsed.metricDefinitions.angle3dDeg).toContain('EXPERIMENTAL');
    expect(parsed.observations).toHaveLength(1);
    expect(parsed.observations[0].experimental.stablePeakDeg).toBe(45);
    // Without samples: no observations array (Phase 1 compatibility).
    const plain = JSON.parse(reportToJson(r.report()));
    expect(plain.observations).toBeUndefined();
  });

  it('JSON export round-trips the report', () => {
    const r = new DiagnosticsRecorder(CONTEXT);
    r.record(sample(1000, 25, true, 45));
    const parsed = JSON.parse(reportToJson(r.report()));
    expect(parsed.context.modelVariant).toBe('lite');
    expect(parsed.context.activeDelegate).toBe('GPU');
    expect(parsed.inferenceCount).toBe(1);
    expect(parsed.processedFps).toBeNull(); // only one sample → no elapsed
  });
});
