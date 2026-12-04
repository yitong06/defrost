import { describe, expect, it } from 'vitest';

import {
  GuidanceStabiliser,
  PositioningGuide,
} from '../positioningGuidance';
import { MovementEngine } from '../sessionObservation';
import { computeGhostPoints } from '../ghostOverlay';
import { isMeasurementFresh } from '../measurementFreshness';
import { ReferencePoseRecord } from '../types';
import { armDownPose, armHorizontalPose, withVisibility } from './helpers';

const W = 720;
const H = 1280;

function makeReference(): ReferencePoseRecord {
  return {
    patientId: 'p',
    shoulderSide: 'left',
    landmarks: armHorizontalPose('left', 'left'),
    videoWidth: W,
    videoHeight: H,
    referenceAngleDeg: 90,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true },
    recordedAt: 1,
  };
}

/**
 * Safety separation contract: the guidance STABILISER is a display-layer
 * concern only. It must never relax measurement gating, ghost hiding, or
 * session-state behaviour. These tests pin the separation.
 */
describe('guidance/message and measurement separation (safety)', () => {
  it('a stabilised ready message does NOT make unreliable measurements valid', () => {
    const guide = new PositioningGuide('left', { stableFrames: 2 });
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();

    // Publish 'ready' from good frames.
    guide.update(armDownPose('left'));
    guide.update(armDownPose('left'));
    expect(guide.current.id).toBe('ready');

    // Now tracking degrades: ONE bad frame. The DISPLAYED guidance stays
    // 'ready' (hysteresis), but the MEASUREMENT must be suppressed in the
    // SAME frame — the two layers are independent.
    const lowVisibilityPose = withVisibility(armDownPose('left'), 0.1);
    const obs = engine.processFrame(lowVisibilityPose, 1000, W, H)!;
    expect(guide.current.id).toBe('ready'); // display layer, unchanged
    expect(obs.angle).toBeNull(); // measurement layer, suppressed
    expect(obs.tracking.status).toBe('landmarks-not-visible');
  });

  it('session readiness requires current valid tracking, not the guidance message', () => {
    // Simulate the session-start gate the frontend should implement:
    // angle must exist AND be fresh AND tracking ok — the guidance
    // message alone is never sufficient.
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    const guide = new PositioningGuide('left', { stableFrames: 1 });

    const obs = engine.processFrame(armDownPose('left'), 1000, W, H)!;
    guide.update(armDownPose('left'));

    const sessionReady =
      guide.current.isReady &&
      obs.angle !== null &&
      isMeasurementFresh(obs.angle, 1000) &&
      obs.tracking.status === 'ok';

    // With genuine good data all conditions hold.
    expect(sessionReady).toBe(true);

    // Stale measurement + still-ready message → NOT session ready.
    const staleReady =
      guide.current.isReady && isMeasurementFresh(obs.angle, 1000 + 100_000);
    expect(staleReady).toBe(false);
  });

  it('the ghost overlay hides immediately when tracking is lost, regardless of guidance', () => {
    const reference = makeReference();
    // Live landmarks → ghost computed.
    const ghost = computeGhostPoints(reference, armDownPose('left'), W, H, W, H, false);
    expect(ghost).not.toBeNull();
    // No landmarks → ghost hidden in the SAME frame (computeGhostPoints
    // is pure per-frame; no stabilisation applies to it).
    expect(computeGhostPoints(reference, null, W, H, W, H, false)).toBeNull();
    expect(computeGhostPoints(reference, [], W, H, W, H, false)).toBeNull();
  });

  it('tracking recovery does not auto-resume a STOPPED (pain-stop) session', () => {
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    engine.stop(); // pain-stop condition
    // Tracking fully recovers afterwards:
    const recovered = engine.processFrame(armDownPose('left'), 2000, W, H);
    // Stopped sessions emit NOTHING: no observations, no measurements,
    // no guidance-driven resumption. Only an explicit start() begins a
    // new session.
    expect(recovered).toBeNull();
    expect(engine.sessionStatus).toBe('stopped');
    expect(engine.resume).toBeDefined(); // resume exists but only un-pauses
    engine.resume(); // resume on stopped is a no-op
    expect(engine.sessionStatus).toBe('stopped');
    expect(engine.processFrame(armDownPose('left'), 3000, W, H)).toBeNull();
  });

  it('GuidanceStabiliser holds the message only — it stores no measurements', () => {
    const s = new GuidanceStabiliser(3);
    const out = s.update('ready');
    // The stabilised output carries only guidance fields; any angle the
    // UI shows must come from the observation pipeline independently.
    expect(Object.keys(out)).toEqual(
      expect.arrayContaining(['id', 'message', 'isReady']),
    );
    expect(Object.keys(out)).not.toContain('angle');
  });
});
