import { describe, expect, it } from 'vitest';

import { drawSkeleton, toCanvasPoint } from '../skeletonRenderer';
import { makeLandmark } from './helpers';

describe('toCanvasPoint', () => {
  it('maps normalised coordinates to canvas pixels', () => {
    const p = toCanvasPoint(makeLandmark(0.25, 0.5), 400, 200, false);
    expect(p.x).toBeCloseTo(100, 6);
    expect(p.y).toBeCloseTo(100, 6);
  });

  it('mirrors x for front-camera display', () => {
    const p = toCanvasPoint(makeLandmark(0.25, 0.5), 400, 200, true);
    expect(p.x).toBeCloseTo(300, 6); // (1 - 0.25) * 400
    expect(p.y).toBeCloseTo(100, 6);
  });
});

describe('drawSkeleton', () => {
  it('does not throw for null, empty or sparse landmarks', () => {
    const ctx = createContextStub();
    expect(() => drawSkeleton(ctx, null)).not.toThrow();
    expect(() => drawSkeleton(ctx, [])).not.toThrow();
    // Only hips visible, no shoulder/elbow: bones skipped, joints drawn.
    expect(() =>
      drawSkeleton(ctx, new Array(33).fill(makeLandmark(0.5, 0.5, 0))),
    ).not.toThrow();
  });

  it('draws joints only for visible landmarks', () => {
    const ctx = createContextStub();
    const landmarks = new Array(33).fill(null).map(() => makeLandmark(0.5, 0.5, 0));
    landmarks[11] = makeLandmark(0.5, 0.3, 0.9); // visible
    landmarks[12] = makeLandmark(0.5, 0.3, 0.2); // below threshold
    drawSkeleton(ctx, landmarks, {}, 0.5);
    // One joint arc + no bones (both shoulders needed for that bone).
    expect(ctx.arcCalls).toBe(1);
    expect(ctx.strokeCalls).toBe(1);
  });
});

/** Minimal canvas 2D context stub: records calls instead of drawing. */
function createContextStub() {
  const stub = {
    canvas: { width: 400, height: 300 },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    stroke: () => undefined,
    fill: () => undefined,
    arc: () => undefined,
    arcCalls: 0,
    strokeCalls: 0,
  };
  return new Proxy(stub, {
    get(target, prop: string) {
      if (prop === 'arc') {
        return () => {
          target.arcCalls++;
        };
      }
      if (prop === 'stroke') {
        return () => {
          target.strokeCalls++;
        };
      }
      return (target as Record<string, unknown>)[prop];
    },
  }) as unknown as CanvasRenderingContext2D & { arcCalls: number; strokeCalls: number };
}
