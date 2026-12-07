// Regression tests for standard exercise demo video shoulder mirroring.
//
// The default demonstration clip records the RIGHT anatomical shoulder
// (verified from its precomputed landmark sequence: the right wrist and
// elbow carry the swing while the left arm stays still). When a session
// targets the opposite shoulder, the clip is mirrored for display only —
// landmark identity, the ghost overlay and personal references are
// untouched.
import { describe, expect, it } from 'vitest';
import { shouldMirrorDemoVideo } from '../CameraScreen';
import { DEFAULT_DEMO_VIDEO } from '../CameraScreen';

describe('shouldMirrorDemoVideo (standard exercise demo mirroring)', () => {
  it('keeps the original clip when the session matches the demonstrated side', () => {
    // The clip demonstrates the right shoulder: right-side session shows
    // the original, unmirrored video.
    expect(shouldMirrorDemoVideo('right')).toBe(false);
  });

  it('mirrors the clip when the session works the opposite shoulder', () => {
    expect(shouldMirrorDemoVideo('left')).toBe(true);
  });

  it('mirroring is a pure display decision derived from the session side', () => {
    // Deterministic: the same session side always yields the same choice,
    // and the decision only depends on the side (no other inputs).
    expect(shouldMirrorDemoVideo('left')).toBe(true);
    expect(shouldMirrorDemoVideo('left')).toBe(true);
    expect(shouldMirrorDemoVideo('right')).toBe(false);
    expect(shouldMirrorDemoVideo('right')).toBe(false);
  });

  it('the default demo clip path is unchanged (registry convention)', () => {
    expect(DEFAULT_DEMO_VIDEO).toBe('/exercises/pendulum-swing.mp4');
  });
});
