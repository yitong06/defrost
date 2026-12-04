# Landmark Smoothing — CameraScreen Integration (Member 1 → Abigail)

Three-line integration of the One Euro Filter `LandmarkSmoother` into
the camera session screen. **Visual rendering only — the measurement
pipeline is untouched.**

## What it is

`LandmarkSmoother` (exported from `src/movement/index.ts`) smooths
landmark *coordinates* for skeleton drawing: heavy smoothing while
stationary (jitter vanishes), light smoothing during movement (no
perceptible lag). Qualitatively confirmed on real camera 4 Dec 2026;
quantitative benchmarking pending.

## The three changes in `src/screens/CameraScreen.tsx`

**1. Create the smoother next to the other engine refs:**

```tsx
import { LandmarkSmoother } from '../movement'; // add to existing imports

const smootherRef = useRef<LandmarkSmoother | null>(null);
```

**2. In `setup()`, after `movement.start()` (and in the draw loop's
data source):** create it per session, and store the SMOOTHED landmarks
for drawing — the measurement observations stay raw:

```tsx
smootherRef.current = new LandmarkSmoother(); // default params
```

In `handleObservation`:

```tsx
// Measurements (obs, angles, comparison) keep RAW landmarks.
// Only the DRAWING input is smoothed:
landmarksRef.current = smootherRef.current
  ? smootherRef.current.smooth(landmarks, performance.now())
  : landmarks;
```

**3. Reset on teardown** (in both the cleanup function and
`handleStopSession`, next to the other null-outs):

```tsx
smootherRef.current?.reset();
smootherRef.current = null;
```

## Why this is safe (verified by 16 unit tests)

- The observation/angle/comparison/repetition pipelines consume the
  RAW `landmarks` argument of `handleObservation` — only the line that
  writes `landmarksRef.current` (the draw loop's input) changes.
- Unreliable landmarks pass through raw and are hidden by the existing
  renderer logic — smoothing never invents positions.
- Tracking loss resets the filter (no stale skeletons); a new session
  creates a fresh smoother.
- Ghost overlay alignment is unaffected (the ghost path uses
  `landmarksRef.current` too — smoothing both keeps live/ghost on the
  same visual basis; the ghost comparison maths remains raw-landmark
  based via the reference record).

## Parameters

Defaults (minCutoff 1.0, beta 0.007) work out of the box. If tuning is
desired later, tune on `sandbox/diagnostics.html` (overlay mode +
jitter metric) first — do not tune in patient-facing code.
