import { describe, expect, it } from 'vitest';

import {
  BOUNDARY_MARGIN,
  diagnoseFrame,
  GuidanceStabiliser,
  PositioningGuide,
} from '../positioningGuidance';
import { isMeasurementFresh, MEASUREMENT_FRESHNESS_MS } from '../measurementFreshness';
import { POSE_LANDMARKS } from '../types';
import { armDownPose, armHorizontalPose, withVisibility } from './helpers';

// ---------------------------------------------------------------------------
// Frame diagnosis (pure function)

describe('diagnoseFrame', () => {
  it('ready when the full upper body is well inside the frame', () => {
    expect(diagnoseFrame(armDownPose('left'), 'left')).toBe('ready');
    expect(diagnoseFrame(armHorizontalPose('left', 'left'), 'left')).toBe('ready');
  });

  it('no-person when there are no landmarks', () => {
    expect(diagnoseFrame(null, 'left')).toBe('no-person');
    expect(diagnoseFrame([], 'right')).toBe('no-person');
  });

  it('move-back when both hips are clipped at the bottom boundary', () => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.leftHip]!.y = 0.97; // inside the 8% bottom margin
    pose[POSE_LANDMARKS.rightHip]!.y = 0.98;
    expect(diagnoseFrame(pose, 'left')).toBe('move-back');
  });

  it('too-close when both shoulders are jammed against the side boundaries', () => {
    const pose = armDownPose('left');
    // Shoulders must keep their left/right ordering: ls.x < rs.x.
    pose[POSE_LANDMARKS.leftShoulder]!.x = 0.02;
    pose[POSE_LANDMARKS.rightShoulder]!.x = 0.97;
    expect(diagnoseFrame(pose, 'left')).toBe('too-close');
  });

  it('shoulder-not-visible when the affected arm is clipped at a side boundary', () => {
    const pose = armDownPose('right');
    pose[POSE_LANDMARKS.rightShoulder]!.x = 0.96; // at the right edge
    expect(diagnoseFrame(pose, 'right')).toBe('shoulder-not-visible');
  });

  it('face-camera when the torso is present but the affected side is missing', () => {
    // Right-side monitoring with the right arm invisible but hips visible.
    const pose = armDownPose('right');
    pose[POSE_LANDMARKS.rightShoulder]!.visibility = 0.1;
    pose[POSE_LANDMARKS.rightElbow]!.visibility = 0.1;
    // Right hip stays visible → torso present, arm side turned away.
    expect(diagnoseFrame(pose, 'right')).toBe('face-camera');
  });

  it('hips-not-visible when the hips are unreliable but the arm is visible', () => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.leftHip]!.visibility = 0.1;
    pose[POSE_LANDMARKS.rightHip]!.visibility = 0.1;
    expect(diagnoseFrame(pose, 'left')).toBe('hips-not-visible');
  });

  it('shoulder-not-visible for low visibility on the affected arm alone', () => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.leftElbow]!.visibility = 0.2; // hip + shoulder visible
    expect(diagnoseFrame(pose, 'left')).toBe('shoulder-not-visible');
  });

  it('unavailable when nothing specific can be concluded', () => {
    // Everything below threshold: no specific evidence to name.
    const pose = withVisibility(armDownPose('left'), 0.1);
    expect(diagnoseFrame(pose, 'left')).toBe('unavailable');
  });

  it('low visibility on the UNAFFECTED side does not change the guidance', () => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.rightShoulder]!.visibility = 0.05;
    pose[POSE_LANDMARKS.rightElbow]!.visibility = 0.05;
    expect(diagnoseFrame(pose, 'left')).toBe('ready');
  });

  it('boundary margin is honoured: just inside the margin is fine', () => {
    const pose = armDownPose('left');
    pose[POSE_LANDMARKS.leftHip]!.y = 1 - BOUNDARY_MARGIN - 0.01;
    pose[POSE_LANDMARKS.rightHip]!.y = 1 - BOUNDARY_MARGIN - 0.01;
    expect(diagnoseFrame(pose, 'left')).toBe('ready');
  });
});

// ---------------------------------------------------------------------------
// Temporal stabilisation (hysteresis)

describe('GuidanceStabiliser', () => {
  it('publishes a new guidance only after the stable run', () => {
    const s = new GuidanceStabiliser(3);
    // Initial publication (from the 'unavailable' baseline) also needs
    // the stable run: consistent anti-flicker from the very first frame.
    expect(s.update('ready').id).toBe('unavailable');
    expect(s.update('ready').id).toBe('unavailable');
    expect(s.update('ready').id).toBe('ready');
    // A single conflicting frame must NOT change the published guidance.
    expect(s.update('move-back').id).toBe('ready');
    expect(s.update('ready').id).toBe('ready');
    // Three consecutive move-back frames publish the change.
    expect(s.update('move-back').id).toBe('ready');
    expect(s.update('move-back').id).toBe('ready');
    expect(s.update('move-back').id).toBe('move-back');
  });

  it('guidance does not flicker under alternating single frames', () => {
    const s = new GuidanceStabiliser(3);
    s.update('ready');
    const ids = [];
    for (let i = 0; i < 20; i++) {
      // Alternate: one bad frame, two good frames, repeatedly.
      ids.push(s.update('shoulder-not-visible').id);
      ids.push(s.update('ready').id);
      ids.push(s.update('ready').id);
    }
    expect(new Set(ids).has('shoulder-not-visible')).toBe(false);
  });

  it('recovery to ready requires a stable run, not a single good frame', () => {
    const s = new GuidanceStabiliser(3);
    for (let i = 0; i < 3; i++) s.update('move-back');
    expect(s.current.id).toBe('move-back');
    expect(s.update('ready').id).toBe('move-back');
    expect(s.update('ready').id).toBe('move-back');
    expect(s.update('ready').id).toBe('ready');
  });

  it('reset returns to the unavailable baseline', () => {
    const s = new GuidanceStabiliser(2);
    s.update('ready');
    s.reset();
    expect(s.current.id).toBe('unavailable');
  });
});

describe('PositioningGuide (per-frame pipeline)', () => {
  it('diagnoses and stabilises real landmark frames end-to-end', () => {
    const guide = new PositioningGuide('left', { stableFrames: 2 });
    // Good frame ×2 → ready (first frame is still the baseline window).
    expect(guide.update(armDownPose('left')).id).toBe('unavailable');
    expect(guide.update(armDownPose('left')).id).toBe('ready');
    // A single no-person frame does not flip the guidance…
    expect(guide.update(null).id).toBe('ready');
    // …but with stableFrames=2 the SECOND null frame publishes it.
    expect(guide.update(null).id).toBe('no-person');
    // Sustained recovery restores ready.
    expect(guide.update(armDownPose('left')).id).toBe('no-person');
    expect(guide.update(armDownPose('left')).id).toBe('ready');
  });

  it('ready guidance reports isReady for session gating', () => {
    const guide = new PositioningGuide('right');
    guide.update(armDownPose('right'));
    guide.update(armDownPose('right'));
    guide.update(armDownPose('right'));
    expect(guide.current.isReady).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Measurement freshness (display staleness guard)

describe('isMeasurementFresh', () => {
  const m = (t: number) => ({ valueDeg: 45, isEstimate: true as const, timestamp: t });

  it('fresh within the window', () => {
    expect(isMeasurementFresh(m(1000), 1100)).toBe(true);
    expect(isMeasurementFresh(m(1000), 1000 + MEASUREMENT_FRESHNESS_MS)).toBe(true);
  });

  it('stale outside the window', () => {
    expect(isMeasurementFresh(m(1000), 1000 + MEASUREMENT_FRESHNESS_MS + 1)).toBe(false);
    expect(isMeasurementFresh(m(1000), 5000)).toBe(false);
  });

  it('null is never fresh', () => {
    expect(isMeasurementFresh(null, 1000)).toBe(false);
  });

  it('future or invalid timestamps are not fresh', () => {
    expect(isMeasurementFresh(m(2000), 1000)).toBe(false);
    expect(isMeasurementFresh(m(Number.NaN), 1000)).toBe(false);
  });

  it('custom window is honoured', () => {
    expect(isMeasurementFresh(m(1000), 1300, 300)).toBe(true); // age 300 <= 300
    expect(isMeasurementFresh(m(1000), 1300, 200)).toBe(false); // age 300 > 200
  });
});
