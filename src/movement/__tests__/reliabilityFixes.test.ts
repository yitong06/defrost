import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- M-1: duplicate-frame prevention and M-2: concurrent init --------------
//
// The MediaPipe package is mocked with SHARED controllable mock functions
// so the tests can assert exactly how many landmarker instances were
// created and how many inference calls were made.

const mockDetectForVideo = vi.fn(
  (_video: unknown, _timestamp: number) => ({ landmarks: [] }),
);
const mockClose = vi.fn();
const mockCreateFromOptions = vi.fn(
  async (_fileset: unknown, _opts: unknown) => ({
    detectForVideo: mockDetectForVideo,
    close: mockClose,
  }),
);

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: vi.fn(async () => ({})) },
  PoseLandmarker: { createFromOptions: mockCreateFromOptions },
}));

const { PoseDetectionEngine } = await import('../poseDetection');

const makeVideo = (currentTime = 0) =>
  ({ readyState: 2, currentTime }) as unknown as HTMLVideoElement;

describe('M-1: duplicate frame processing prevention', () => {
  beforeEach(() => {
    mockDetectForVideo.mockClear();
    mockCreateFromOptions.mockClear();
    mockCreateFromOptions.mockImplementation(async () => ({
      detectForVideo: mockDetectForVideo,
      close: mockClose,
    }));
  });

  it('skips inference when the video frame has not changed', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(1.5);
    // Same currentTime (same camera frame) on ten animation ticks.
    for (let tick = 0; tick < 10; tick++) {
      engine.detect(video, 1.5);
    }
    // Only the FIRST tick triggers inference; the other nine are skipped.
    expect(mockDetectForVideo).toHaveBeenCalledTimes(1);
    engine.close();
  });

  it('processes each new camera frame exactly once', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(0);
    // 30 fps camera: currentTime advances every ~33 ms, while a 60 Hz
    // display ticks every ~16 ms — two ticks per camera frame.
    let currentTime = 0;
    for (let tick = 0; tick < 120; tick++) {
      if (tick % 2 === 0) currentTime += 1 / 30;
      (video as unknown as { currentTime: number }).currentTime = currentTime;
      engine.detect(video, currentTime);
    }
    // 60 distinct camera frames → 60 inferences, not 120.
    expect(mockDetectForVideo).toHaveBeenCalledTimes(60);
    engine.close();
  });

  it('frame identity resets after close/init, processing resumes', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(1.0);
    engine.detect(video, 1.0);
    expect(mockDetectForVideo).toHaveBeenCalledTimes(1);
    engine.close();

    await engine.init(); // fresh session
    mockDetectForVideo.mockClear();
    // Same frame id as before the close must now be processed again.
    engine.detect(video, 1.0);
    expect(mockDetectForVideo).toHaveBeenCalledTimes(1);
    engine.close();
  });

  it('MediaPipe timestamps stay strictly increasing across calls', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(0);
    for (let f = 0; f < 5; f++) {
      (video as unknown as { currentTime: number }).currentTime = f;
      engine.detect(video, f);
    }
    const timestamps = mockDetectForVideo.mock.calls.map(
      (c) => c[1] as number,
    );
    for (let i = 1; i < timestamps.length; i++) {
      expect(timestamps[i]!).toBeGreaterThan(timestamps[i - 1]!);
    }
    engine.close();
  });
});

describe('M-2: concurrent MediaPipe initialisation', () => {
  beforeEach(() => {
    mockDetectForVideo.mockClear();
    mockCreateFromOptions.mockClear();
    mockCreateFromOptions.mockImplementation(async () => ({
      detectForVideo: mockDetectForVideo,
      close: mockClose,
    }));
  });

  it('overlapping init() calls share one landmarker creation', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    const [a, b] = await Promise.all([engine.init(), engine.init()]);
    expect(a).toBeUndefined();
    expect(b).toBeUndefined();
    expect(mockCreateFromOptions).toHaveBeenCalledTimes(1); // exactly ONE
    expect(engine.isInitialised).toBe(true);
    engine.close();
  });

  it('a failed init can be retried (in-flight promise cleared)', async () => {
    let attempts = 0;
    mockCreateFromOptions.mockImplementation(async () => {
      attempts++;
      if (attempts === 1) throw new Error('model download failed');
      return { detectForVideo: mockDetectForVideo, close: mockClose };
    });
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await expect(engine.init()).rejects.toThrow('model download failed');
    expect(engine.isInitialised).toBe(false);
    await engine.init(); // retry succeeds
    expect(engine.isInitialised).toBe(true);
    engine.close();
  });

  it('close() during pending init releases the created landmarker', async () => {
    let releaseCreate: (landmarker: unknown) => void = () => {};
    const closeSpy = vi.fn();
    mockCreateFromOptions.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseCreate = resolve as (l: unknown) => void;
        }),
    );
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    const initPromise = engine.init();
    // Let init() advance past the FilesetResolver await so build() is
    // actually in flight before teardown races it.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const rejection = expect(initPromise).rejects.toThrow(
      'closed during initialisation',
    );
    // Teardown races the in-flight creation.
    engine.close();
    // Now the landmarker gets created — after the session was stopped.
    releaseCreate({ detectForVideo: mockDetectForVideo, close: closeSpy });
    await rejection;
    // The late-created landmarker was closed: no leak.
    expect(closeSpy).toHaveBeenCalled();
    expect(engine.isInitialised).toBe(false);
  });

  it('GPU failure falls back to CPU delegate (behaviour preserved)', async () => {
    const delegates: string[] = [];
    mockCreateFromOptions.mockImplementation(
      async (_fs: unknown, opts: unknown) => {
        const delegate = (opts as { baseOptions: { delegate: string } })
          .baseOptions.delegate;
        delegates.push(delegate);
        if (delegate === 'GPU') {
          throw new Error('GPU not supported');
        }
        return { detectForVideo: mockDetectForVideo, close: mockClose };
      },
    );
    const engine = new PoseDetectionEngine({ delegate: 'GPU' });
    await engine.init();
    expect(delegates).toEqual(['GPU', 'CPU']);
    expect(engine.activeDelegate).toBe('CPU');
    engine.close();
  });
});

// --- Analysis-lifecycle (uploaded-video backward seek / reuse) -------------

describe('analysis session lifecycle (backward seek + video reuse)', () => {
  beforeEach(() => {
    mockDetectForVideo.mockClear();
    mockCreateFromOptions.mockClear();
    mockCreateFromOptions.mockImplementation(async () => ({
      detectForVideo: mockDetectForVideo,
      close: mockClose,
    }));
  });

  const makeVideo = (currentTime = 0) =>
    ({ readyState: 2, currentTime }) as unknown as HTMLVideoElement;

  it('regression (P1-4): pre-check then a BACKWARD full pass — early frames are processed after beginAnalysisSession', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(0);
    // Pre-check: t = 0.0 … 2.0 (forward).
    for (let t = 0; t <= 2.0; t += 0.1) {
      (video as unknown as { currentTime: number }).currentTime = t;
      engine.detect(video, t);
    }
    const precheckCalls = mockDetectForVideo.mock.calls.length;
    // WITHOUT a reset, the full pass restarting at t=0 would be rejected:
    (video as unknown as { currentTime: number }).currentTime = 0;
    expect(engine.detect(video, 0)).toBeNull(); // guard active (correct)
    // The uploaded-video pipeline resets the analysis timeline first:
    engine.beginAnalysisSession();
    let processed = 0;
    for (let t = 0; t <= 1.0; t += 0.1) {
      (video as unknown as { currentTime: number }).currentTime = t;
      if (engine.detect(video, t) !== null) processed++;
    }
    // Early frames (t < 2.0, previously consumed by the pre-check) now
    // process — the backward-seek data loss is fixed.
    expect(processed).toBe(11);
    expect(mockDetectForVideo.mock.calls.length).toBeGreaterThan(precheckCalls);
    engine.close();
  });

  it('regression (P1-5): a SECOND video reuses the landmarker after beginAnalysisSession', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    // First video: up to t = 5.0.
    const v1 = makeVideo(0);
    for (let t = 0; t <= 5.0; t += 0.5) {
      (v1 as unknown as { currentTime: number }).currentTime = t;
      engine.detect(v1, t);
    }
    // Second video starts at t = 0 — the OLD frame-id guard would reject
    // everything; the new analysis session resets it without recreating
    // the landmarker:
    engine.beginAnalysisSession();
    expect(mockCreateFromOptions).toHaveBeenCalledTimes(1); // reused
    const v2 = makeVideo(0);
    let processed = 0;
    for (let t = 0; t <= 1.0; t += 0.25) {
      (v2 as unknown as { currentTime: number }).currentTime = t;
      if (engine.detect(v2, t) !== null) processed++;
    }
    expect(processed).toBe(5);
    expect(mockCreateFromOptions).toHaveBeenCalledTimes(1); // still ONE landmarker
    engine.close();
  });

  it('the MediaPipe inference clock stays strictly increasing across analysis sessions', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(0);
    engine.detect(video, 5.0);
    engine.beginAnalysisSession();
    engine.detect(video, 0);
    engine.beginAnalysisSession();
    engine.detect(video, 0);
    const timestamps = mockDetectForVideo.mock.calls.map((c) => c[1] as number);
    for (let i = 1; i < timestamps.length; i++) {
      expect(timestamps[i]!).toBeGreaterThan(timestamps[i - 1]!);
    }
    engine.close();
  });

  it('duplicate frames within one analysis session are still rejected (guard preserved)', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(1.5);
    engine.detect(video, 1.5);
    expect(engine.detect(video, 1.5)).toBeNull(); // duplicate
    expect(engine.detect(video, 1.2)).toBeNull(); // out-of-order within session
    engine.close();
  });

  it('live-camera semantics unchanged: forward-only needs no reset', async () => {
    const engine = new PoseDetectionEngine({ delegate: 'CPU' });
    await engine.init();
    const video = makeVideo(0);
    let processed = 0;
    for (let t = 0; t < 3; t += 0.5) {
      (video as unknown as { currentTime: number }).currentTime = t;
      if (engine.detect(video, t) !== null) processed++;
    }
    expect(processed).toBe(6);
    engine.close();
  });
});

// --- Session aggregation ----------------------------------------------------

import { SessionAggregator } from '../sessionAggregation';
import { MovementObservation } from '../types';
import { armDownPose } from './helpers';

function observation(
  overrides: Partial<MovementObservation>,
): MovementObservation {
  return {
    sessionId: 'session-1',
    patientId: 'test-patient',
    status: 'running',
    angle: { valueDeg: 45, isEstimate: true, timestamp: 1000 },
    tracking: { status: 'ok', visibleLandmarks: true },
    targetAtSession: 45,
    pauseCount: 0,
    timestamp: 1000,
    ...overrides,
  };
}

describe('SessionAggregator', () => {
  it('summarises a normal session with valid measurements', () => {
    const agg = new SessionAggregator();
    agg.bindShoulderSide('left');
    agg.record(observation({ timestamp: 1000, angle: { valueDeg: 30, isEstimate: true, timestamp: 1000 } }));
    agg.record(observation({ timestamp: 2000, angle: { valueDeg: 50, isEstimate: true, timestamp: 2000 } }));
    agg.record(observation({ timestamp: 3000, angle: { valueDeg: 40, isEstimate: true, timestamp: 3000 } }));
    const summary = agg.summarise(4000)!;
    expect(summary).not.toBeNull();
    expect(summary.sessionId).toBe('session-1');
    expect(summary.shoulderSide).toBe('left');
    expect(summary.maxMeasuredAngleDeg).toBe(50);
    expect(summary.prescribedTargetDeg).toBe(45);
    expect(summary.pauseCount).toBe(0);
    expect(summary.wasStoppedEarly).toBe(false);
    expect(summary.startedAtMonotonicMs).toBe(1000);
    expect(summary.endedAtMonotonicMs).toBe(4000);
    expect(summary.durationSec).toBe(3);
    // Epoch fields exist and are in a plausible epoch range (not the
    // monotonic values).
    expect(summary.startedAtEpochMs).not.toBeNull();
    expect(summary.startedAtEpochMs!).toBeGreaterThan(1_000_000_000_000);
    expect(summary.endedAtEpochMs).not.toBeNull();
    expect(summary.endedAtEpochMs!).toBeGreaterThan(1_000_000_000_000);
    expect(summary.validFrameRatio).toBeCloseTo(1, 5);
  });

  it('excludes invalid measurements: no valid frames → null max angle, honest ratio', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000, angle: null, tracking: { status: 'landmarks-not-visible', visibleLandmarks: false } }));
    agg.record(observation({ timestamp: 2000, angle: null, tracking: { status: 'no-person', visibleLandmarks: false } }));
    const summary = agg.summarise(2500)!;
    expect(summary.maxMeasuredAngleDeg).toBeNull();
    expect(summary.validFrameRatio).toBe(0);
    expect(summary.durationSec).toBe(2);
  });

  it('a session with no observations returns null (never invents values)', () => {
    const agg = new SessionAggregator();
    expect(agg.summarise()).toBeNull();
  });

  it('reads the engine-reported cumulative pause count from observations', () => {
    // In the real flow the engine suppresses observations while paused,
    // so pause counts travel ON running observations as a cumulative
    // value stamped by the engine's state machine. This test pins that
    // contract: the aggregator's count follows the observation field.
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000, pauseCount: 0 }));
    agg.record(observation({ timestamp: 2000, pauseCount: 1 })); // one pause since
    agg.record(observation({ timestamp: 3000, pauseCount: 2 })); // second pause
    const summary = agg.summarise(4000)!;
    expect(summary.pauseCount).toBe(2);
  });

  it('integrated flow: engine pause() transitions are counted end-to-end', async () => {
    const { MovementEngine } = await import('../sessionObservation');
    const engine = new MovementEngine({
      patientId: 'p1',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    const agg = new SessionAggregator();
    agg.bindShoulderSide('left');

    engine.start();
    agg.record(engine.processFrame(armDownPose('left'), 1000, 720, 1280)!);

    // Pause and resume twice; paused frames produce no observations.
    engine.pause();
    expect(engine.processFrame(armDownPose('left'), 1100, 720, 1280)).toBeNull();
    engine.resume();
    agg.record(engine.processFrame(armDownPose('left'), 1200, 720, 1280)!);
    engine.pause();
    expect(engine.processFrame(armDownPose('left'), 1300, 720, 1280)).toBeNull();
    engine.resume();
    agg.record(engine.processFrame(armDownPose('left'), 1400, 720, 1280)!);

    expect(agg.summarise(1500)!.pauseCount).toBe(2);
    expect(engine.pauseCount).toBe(2);
  });

  it('a session that ends while paused still reports the final pause count', async () => {
    // The last delivered observation predates the final pause (the engine
    // emits nothing while paused). The engine counts the transition in
    // pause(), and the summary must reflect it even though no observation
    // ever carried it — the caller reads engine.pauseCount, or the last
    // running observation already carried the pre-pause count plus this
    // final one is the engine getter's job. Contract: the aggregator's
    // count is observation-driven; the ENGINE getter is authoritative at
    // stop time. Test both.
    const { MovementEngine } = await import('../sessionObservation');
    const engine = new MovementEngine({
      patientId: 'p1',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    const agg = new SessionAggregator();
    agg.bindShoulderSide('left');

    engine.start();
    agg.record(engine.processFrame(armDownPose('left'), 1000, 720, 1280)!);
    engine.pause(); // final pause — session ends here, paused
    // No further observations: the loop emits nothing while paused.
    const summary = agg.summarise(2000)!;

    // The engine's own getter is authoritative at session end:
    expect(engine.pauseCount).toBe(1);
    // The aggregator's observation-driven count reflects what it saw:
    expect(summary.pauseCount).toBe(0);
    // Integration contract: the session screen should use the engine
    // getter (or stamp it) when ending a session mid-pause. Documented
    // in docs/movement-engine.md.
  });

  it('repeated pause() calls without resume do not inflate the count', async () => {
    const { MovementEngine } = await import('../sessionObservation');
    const engine = new MovementEngine({
      patientId: 'p1',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    engine.pause();
    engine.pause(); // no-op: already paused
    engine.pause(); // no-op
    expect(engine.pauseCount).toBe(1);
    engine.resume();
    engine.pause();
    expect(engine.pauseCount).toBe(2);
  });

  it('paused and stopped observations contribute no measurements', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000, status: 'paused', angle: null }));
    agg.record(observation({ timestamp: 2000, status: 'stopped', angle: null }));
    const summary = agg.summarise(2500)!;
    expect(summary.maxMeasuredAngleDeg).toBeNull();
    expect(summary.validFrameRatio).toBe(0);
  });

  it('snapshots the prescribed target from the first observation only', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000, targetAtSession: 45 }));
    agg.record(observation({ timestamp: 2000, targetAtSession: 99 }));
    const summary = agg.summarise(3000)!;
    expect(summary.prescribedTargetDeg).toBe(45);
  });

  it('duration includes paused time (documented semantics)', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    agg.record(observation({ timestamp: 6000, status: 'paused', angle: null }));
    const summary = agg.summarise(7000)!;
    expect(summary.durationSec).toBe(6);
  });

  it('markStoppedEarly and reset work', () => {
    const agg = new SessionAggregator();
    agg.record(observation({ timestamp: 1000 }));
    agg.markStoppedEarly();
    expect(agg.summarise(2000)!.wasStoppedEarly).toBe(true);
    agg.reset();
    expect(agg.summarise()).toBeNull();
    agg.record(observation({ timestamp: 5000, sessionId: 'session-2' }));
    expect(agg.summarise(6000)!.sessionId).toBe('session-2');
  });

  it('aggregates a realistic mixed session end-to-end', () => {
    const agg = new SessionAggregator();
    agg.bindShoulderSide('right');
    let t = 0;
    // 30 s of good tracking with angles rising 20→61.6.
    for (let i = 0; i < 30; i++) {
      t += 1000;
      agg.record(observation({ timestamp: t, angle: { valueDeg: 20 + i * 1.4, isEstimate: true, timestamp: t } }));
    }
    // One pause (tracking loss), then 10 s more. In the real flow the
    // paused frame produces NO observation; the running observations after
    // the pause carry the engine's cumulative count (1).
    t += 1000;
    for (let i = 0; i < 10; i++) {
      t += 1000;
      agg.record(observation({ timestamp: t, pauseCount: 1, angle: { valueDeg: 55, isEstimate: true, timestamp: t } }));
    }
    const summary = agg.summarise(t)!;
    expect(summary.maxMeasuredAngleDeg).toBeCloseTo(20 + 29 * 1.4, 1);
    expect(summary.pauseCount).toBe(1);
    // First observation at t=1 s, last at t=41 s → 40 s elapsed
    // (the paused second emits no observation).
    expect(summary.durationSec).toBe(40);
    expect(summary.validFrameRatio).toBeCloseTo(1, 5);
  });
});
