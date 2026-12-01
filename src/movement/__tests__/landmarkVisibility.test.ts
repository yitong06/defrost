import { describe, expect, it } from 'vitest';

import {
  checkLandmarkVisibility,
  isTrackingUsable,
} from '../landmarkVisibility';
import {
  armDownPose,
  withVisibility,
} from './helpers';

describe('checkLandmarkVisibility', () => {
  it('reports ok when all required landmarks are visible', () => {
    const result = checkLandmarkVisibility(armDownPose('left'), 'left');
    expect(result.quality.status).toBe('ok');
    expect(result.quality.visibleLandmarks).toBe(true);
    expect(result.missing).toEqual([]);
  });

  it('reports no-person for empty or missing landmark arrays', () => {
    expect(checkLandmarkVisibility(null, 'left').quality.status).toBe('no-person');
    expect(checkLandmarkVisibility([], 'right').quality.status).toBe('no-person');
  });

  it('reports landmarks-not-visible when visibility is below threshold', () => {
    const pose = withVisibility(armDownPose('left'), 0.3);
    const result = checkLandmarkVisibility(pose, 'left');
    expect(result.quality.status).toBe('landmarks-not-visible');
    expect(result.quality.visibleLandmarks).toBe(false);
    expect(result.missing.length).toBe(3);
  });

  it('accepts landmarks exactly at the threshold (>= is visible)', () => {
    const pose = withVisibility(armDownPose('right'), 0.5);
    const result = checkLandmarkVisibility(pose, 'right');
    expect(result.quality.status).toBe('ok');
  });

  it('supports a custom visibility threshold', () => {
    const pose = withVisibility(armDownPose('left'), 0.65);
    expect(
      checkLandmarkVisibility(pose, 'left', { visibilityThreshold: 0.7 }).quality
        .status,
    ).toBe('landmarks-not-visible');
    expect(
      checkLandmarkVisibility(pose, 'left', { visibilityThreshold: 0.6 }).quality
        .status,
    ).toBe('ok');
  });

  it('ignores low visibility on the unaffected side', () => {
    const pose = armDownPose('left');
    // Hide the right-side landmarks: monitoring the left side must stay ok.
    pose[12]!.visibility = 0.1;
    pose[14]!.visibility = 0.1;
    pose[24]!.visibility = 0.1;
    const result = checkLandmarkVisibility(pose, 'left');
    expect(result.quality.status).toBe('ok');
  });

  it('treats non-finite visibility as not visible', () => {
    const pose = armDownPose('left');
    pose[13]!.visibility = Number.NaN;
    const result = checkLandmarkVisibility(pose, 'left');
    expect(result.quality.status).toBe('landmarks-not-visible');
  });

  it('provides a user-facing message for every failure mode', () => {
    expect(
      checkLandmarkVisibility(null, 'left').quality.userMessage,
    ).toBeDefined();
    expect(
      checkLandmarkVisibility(
        withVisibility(armDownPose('left'), 0.2),
        'left',
      ).quality.userMessage,
    ).toBeDefined();
  });
});

describe('isTrackingUsable', () => {
  it('only treats ok as usable', () => {
    expect(isTrackingUsable('ok')).toBe(true);
    for (const status of [
      'no-person',
      'landmarks-not-visible',
      'camera-error',
      'paused',
      'stopped',
    ] as const) {
      expect(isTrackingUsable(status)).toBe(false);
    }
  });
});
