import { describe, expect, it } from 'vitest';
import { GhostSequencePlayer } from '../ghostSequencePlayer';
import type { MovementReferenceSequence } from '../types';

/** A minimal valid sequence: 25 frames, 33 landmarks, 50 ms apart. */
function makeSequence(frames = 25): MovementReferenceSequence {
  const landmark = (i: number) => ({ x: 0.5, y: 0.5, z: 0, visibility: 1, index: i });
  return {
    version: 1,
    patientId: 'test',
    exerciseId: 'shoulder-movement',
    shoulderSide: 'right',
    recordedAt: 0,
    videoWidth: 640,
    videoHeight: 480,
    durationMs: (frames - 1) * 50,
    frames: Array.from({ length: frames }, (_, i) => ({
      elapsedMs: i * 50,
      landmarks: Array.from({ length: 33 }, (_, j) => landmark(j)),
      angleDeg: 45 + i,
    })),
    maxAngleDeg: 45 + frames - 1,
    baselineAngle: 45,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: true },
  };
}

describe('GhostSequencePlayer paused getter', () => {
  it('starts paused before play()', () => {
    const player = new GhostSequencePlayer(makeSequence());
    expect(player.isLoaded).toBe(true);
    expect(player.paused).toBe(true);
  });

  it('reports playing after play() and paused again after pause()', () => {
    const player = new GhostSequencePlayer(makeSequence());
    player.play();
    expect(player.paused).toBe(false);
    player.pause();
    expect(player.paused).toBe(true);
  });

  it('a paused player does not advance on update', () => {
    const player = new GhostSequencePlayer(makeSequence());
    player.play();
    // First update only seeds the clock; the second advances.
    player.update(1000);
    player.update(1100);
    expect(player.state.playbackTimeMs).toBeGreaterThan(0);
    player.pause();
    const frozenAt = player.state.playbackTimeMs;
    player.update(5000);
    expect(player.state.playbackTimeMs).toBe(frozenAt);
  });

  it('a loaded loop player paused via pause() keeps its position for resume', () => {
    const player = new GhostSequencePlayer(makeSequence(), { loop: true });
    player.play();
    player.update(1000);
    player.update(1100);
    const position = player.state.playbackTimeMs;
    expect(position).toBeGreaterThan(0);
    player.pause();
    player.update(9000);
    expect(player.state.playbackTimeMs).toBe(position);
    player.play();
    player.update(9100);
    // Resumes FROM the frozen position, not from zero.
    expect(player.state.playbackTimeMs).toBeGreaterThanOrEqual(position);
  });
});
