# Movement Engine — Interfaces and Integration Contract (Member 1)

This document defines the TypeScript interfaces and integration contract
for the computer vision / movement analysis modules. Abigail (Member 2)
consumes these from the React UI; Yonghee (Member 3) consumes the session
and reference structures for Firestore.

## Scope

The movement engine is framework-independent TypeScript: no React, no
Firebase imports. It lives under `src/movement/` and is exercised through
a thin React camera component provided jointly with Member 2.

## Folder structure

```
src/
  movement/                 # Member 1 — pure TypeScript, no React/Firebase
    types.ts                # all interfaces below + shared constants
    poseDetection.ts        # MediaPipe Pose Landmarker wrapper
    shoulderAngle.ts        # angle math (pure functions)
    landmarkVisibility.ts   # tracking quality checks
    camera.ts               # getUserMedia wrapper + cleanup
    skeletonRenderer.ts     # live skeleton canvas rendering
    referenceRecording.ts   # capture + validate static reference pose
    ghostOverlay.ts         # ghost normalisation + overlay coordinates
    movementComparison.ts   # baseline/target/reference/current snapshot
    sessionObservation.ts   # start/pause/stop + observation records
    sessionAggregation.ts   # session-level summary for the backend
    movementLoop.ts         # rAF loop + duplicate-frame guard + teardown
    oneEuroFilter.ts        # visual landmark smoothing (One Euro Filter)
    animatedGhost.ts        # animated ghost alignment
    ghostSequencePlayer.ts  # recorded-sequence playback
    movementSequenceRecorder.ts # reference-sequence recording
    exerciseCapabilities.ts # per-exercise measurement policy
    referenceGating.ts      # reference activation gates
    positioningGuidance.ts  # stabilised patient guidance
    shoulderMirroring.ts    # standard-sequence display mirror (x → 1-x)
    voiceGuidance.ts        # browser speech synthesis guidance (teammate-built)
    stableReferenceCapture.ts # window-based capture alternative (engine module; unused by the integrated upload pipeline — contract and configuration defaults documented in the module source)
    __tests__/              # Vitest unit tests (synthetic landmark data)
  hooks/                    # Member 2 — React hooks (voice, auth status)
  components/               # Member 2 (Abigail)
  services/                 # Member 3 (Yonghee — Firebase)
```

## Camera screen layout contract (Abigail — IMPORTANT)

The video element and the canvas overlay must display the SAME image area.
Two supported layouts:

1. **Aspect-preserving (recommended; used by `sandbox/cv-test.html`):**
   size the display container to the video's native aspect ratio (set
   `aspect-ratio` from `video.videoWidth/videoHeight` on
   `loadedmetadata`). Canvas backing store = `displaySize ×
   devicePixelRatio`. Then a normalised landmark maps to
   `(x*canvas.width, y*canvas.height)` and everything aligns.

2. **Cover-cropped (optional):** if the video fills a fixed box via
   `object-fit: cover`, the canvas must NOT be that box. Compute the
   visible image area (crop offsets) first and size the canvas to it.

Resize handling: listen for window `resize` and `orientationchange`;
re-read `getBoundingClientRect() × devicePixelRatio` and update
`canvas.width/height`. Re-render on the next observation frame.

Mirroring: the front camera is displayed CSS-mirrored
(`transform: scaleX(-1)`). Both `drawSkeleton` and the ghost overlay
accept a `mirrored` flag and mirror around the canvas centre exactly
once. Use `mirrored: true` for the front camera.

### Standard-exercise shoulder mirroring (implemented)

A standard exercise clip demonstrates ONE anatomical shoulder. The
patient picks their practice side on the exercise card; when it is
opposite the demonstrated side:

- The demonstration video and library thumbnail are CSS-mirrored
  (`DemoVideoPlayer` / `Exercises`), display-only.
- The standard sequence is mirrored IN MEMORY for the session
  (`src/movement/shoulderMirroring.ts`): every landmark's x is reflected
  (x → 1 - x) — a display-space flip with NO left/right landmark-index
  swapping, because MediaPipe indices are anatomical labels and a
  horizontal mirror does not relabel anatomy. The retagged sequence
  (`shoulderSide` = practice side) passes the reference gates; the stored
  JSON asset is never modified. Arm elevation angles are invariant under
  the flip.
- The standard clip's demonstrated shoulder is pinned to the shipped
  asset's landmark evidence, asserted by
  `src/screens/__tests__/standardAssetOrientation.test.ts` (a re-recorded
  clip with the opposite moving arm fails the test instead of silently
  mis-mirroring).

Personal references are never mirrored by this logic. Personal reference
PLAYBACK has an optional display-only mirror preference the patient
chooses at reference review (`src/services/personalVideoMirrorPref.ts`,
device-local); when enabled, the session flips the personal video and the
computed ghost canvas points together (display coordinates only —
stored landmarks, angles and tracking are untouched).

## Core types

```ts
export interface Landmark {
  x: number; // normalised [0,1], image coordinates
  y: number;
  z: number;
  visibility: number; // [0,1]
}

export type ShoulderSide = 'left' | 'right';

export const POSE_LANDMARKS = {
  leftShoulder: 11, rightShoulder: 12,
  leftElbow: 13, rightElbow: 14,
  leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24,
} as const;

// MediaPipe landmark indices are stable across versions.
```

`landmarkVisibilityScore(landmark)` is the single shared visibility
normalisation: missing/undefined/NaN → 0. Both the visibility gate, the
live renderer and the ghost renderer use it — do not re-implement.

## Angle measurement

The estimated shoulder angle = angle between shoulder→elbow and
shoulder→hip vectors in pixel space, computed with the ACTUAL video
dimensions (`processFrame(landmarks, timestamp, videoWidth,
videoHeight)`). The loop passes `video.videoWidth/videoHeight`
automatically. Angles are estimates from one 2D camera view; movement
toward/away from the camera under-reads. Never present as clinical
measurements.

## Positioning guidance (Member 2 integration)

`PositioningGuide` (`positioningGuidance.ts`) converts per-frame
landmarks into stabilised, actionable patient guidance:

```ts
const guide = new PositioningGuide(shoulderSide); // default: 3-frame hysteresis
// in the loop callback:
const guidance = guide.update(landmarks); // { id, message, isReady }
```

- Stable ids (`ready`, `no-person`, `move-back`, `too-close`,
  `face-camera`, `shoulder-not-visible`, `hips-not-visible`,
  `unavailable`) — style/icon by id; wording is in the module.
- Hysteresis: a new message must hold ~3 consecutive frames before
  publication, so single unstable frames cannot flicker the guidance.
  This affects ONLY the displayed message (see safety below).
- Guidance is grounded in observable landmark evidence only. It cannot
  detect lighting or hardware problems and does not claim to.

**Measurement freshness (display guard):** observation angle timestamps
come from `performance.now()` (set in MovementLoop). Before displaying
the current angle, gate it with `isMeasurementFresh(obs.angle,
performance.now())` — never `Date.now()` (different epoch; mixing
clocks makes everything look stale or future-dated). A null angle is
never fresh.

**Safety separation (all integrators):** the guidance message and the
measurement pipeline are independent layers. A stabilised `ready`
message does NOT make measurements valid: angle gating, ghost hiding
(`computeGhostPoints` returns null the moment landmarks are lost) and
session state (`stop()` is terminal — tracking recovery cannot
auto-resume a pain-stopped session) all key off the real per-frame
tracking quality, not the displayed guidance. Session start should
require: `guide.current.isReady && obs.angle !== null &&
isMeasurementFresh(obs.angle, performance.now()) &&
obs.tracking.status === 'ok'`.

**Known limitation:** the confidence fields in `TrackingConfig`
(`minPosePresenceConfidence`, `minTrackingConfidence`) equal the
MediaPipe defaults. Configuring them explicitly decouples them from the
visibility threshold for future tuning — it is NOT a confirmed fix for
the reported inconsistent detection; real-camera testing is pending.

## Reference recording and storage (Yonghee)

`ReferencePoseRecord`:

```ts
{
  patientId: string;
  shoulderSide: 'left' | 'right';
  landmarks: Landmark[];       // RAW MediaPipe normalised coordinates
  videoWidth: number;          // capture-time video dimensions
  videoHeight: number;         // (needed for aspect-correct ghost rendering)
  referenceAngleDeg: number;   // measured angle of the reference pose
  baselineAngle: number;       // initial recorded ability
  prescribedTargetDeg: number; // HUMAN-ENTERED per professional instruction
  reportedApproval: { approved: boolean; note?: string };
  recordedAt: number;          // epoch ms
}
```

**Storage format clarification (agreed semantics):** the stored
`landmarks` are RAW MediaPipe normalised coordinates together with
capture-time `videoWidth/videoHeight`. Torso-relative normalisation is
computed at render time by the ghost overlay — it is NOT pre-applied
before storage. This keeps alignment maths changeable without migrating
stored data.

The record is JSON-serialisable; `serialiseReference` /
`parseReference` (with corruption rejection) are available. The
reference is now persisted through the atomic reference bundle
(`src/services/referencePersistence.ts`), which saves the static
record and animated sequence together in one Firestore batch;
`saveReferenceBundle`/`deleteReferenceBundle` are the current API.

Capture flow: the integrated upload pipeline samples the analysed
video, gates each sample through landmark visibility, and routes the
peak pose through `captureReference(...)` — validation runs first and
a failed analysis produces no record. Approval is applied with
`withApproval` after the patient confirms; it is patient-reported, never
system-verified.

## Session summary integration (Yonghee)

`SessionAggregator` (in `sessionAggregation.ts`) produces exactly the
`SessionSummaryRecord` the backend contract expects:

```ts
{
  sessionId, shoulderSide,
  maxMeasuredAngleDeg: number | null,  // best valid reach; null = never tracked
  prescribedTargetDeg,                 // snapshot at session start
  pauseCount,                          // from engine-reported cumulative count
  wasStoppedEarly, endedAt, startedAt,
  durationSec,                         // INCLUDES paused time
  validFrameRatio,                     // valid frames / processed frames
}
```

Per-frame observations are NOT persisted — feed the aggregator from the
loop callback and write ONE summary via `saveSessionSummary` when the
session ends. `summarise()` returns null for an empty session (do not
persist those).

**Pause counting contract:** the engine's state machine counts
running→paused transitions and stamps the cumulative `pauseCount` on
every running observation (observations are suppressed while paused).
The aggregator reads that field. If a session ends while paused, no
observation carries the final count — the session screen must read
`engine.pauseCount` (the authoritative getter) at stop time and pass it
to the summary.

## MediaPipe initialisation and cleanup

- `init()` is concurrency-safe (overlapping calls share one landmarker)
  and falls back GPU → CPU automatically. Retry after failure works.
- `close()` during a pending `init()` releases anything created after
  teardown — no leaked GPU/wasm resources.
- The loop skips duplicate camera frames (identity =
  `video.currentTime`), keeping MediaPipe timestamps strictly
  increasing.
- `teardownCameraSession(loop, pose, camera)` on every screen exit:
  stops the rAF loop, closes MediaPipe, stops camera tracks. Safe
  repeatedly and with nulls.

## Frontend lifecycle (Abigail)

1. On mount: `openCamera(video)` → `await pose.init()` →
   `new MovementEngine(...)` → `engine.start()` →
   `new MovementLoop({...}).start()` and `new PositioningGuide(side)`.
2. Per frame: render `drawSkeleton` (then ghost via
   `computeGhostPoints` + `drawGhostSkeleton`); readouts via
   `buildMovementComparison(obs.angle, reference, obs.tracking)` —
   **pass the actual `obs.tracking`, never a hardcoded
   `{status: 'ok'}`**, so degraded tracking is reflected in the
   comparison. Guidance via `guide.update(landmarks)`; angle display
   gated by `isMeasurementFresh(obs.angle, performance.now())`.
3. `engine.pause()/resume()/stop()` for session control; a
   `SessionAggregator.record(obs)` per observation;
   `summarise()` + `saveSessionSummary` on session end.
4. On unmount: `teardownCameraSession(...)` and `aggregator.reset()`.
5. Reference capture: the integrated flow analyses an uploaded short
   video (seek-based sampling through `PoseDetectionEngine` +
   `beginAnalysisSession()`), picks the peak pose via
   `captureReference(...)` and saves through the atomic
   `saveReferenceBundle` (see `src/services/referencePersistence.ts`).
   Re-record through the same flow — a failed analysis returns early
   and the stored reference stays.

## Safety requirements (all members)

- Baseline, prescribed target, reference angle and current angle are
  separate values; the engine never derives or updates the prescribed
  target from performance.
- Monitoring pauses when landmarks are unreliable; paused/stopped
  sessions record nothing.
- The ghost is a visual reference only — presentation must never
  instruct patients to force movements toward it.
- No raw camera footage is stored; only numeric landmarks/angles leave
  the frame loop.
- Patient-reported approval is clearly labelled as patient-reported.
- No recovery percentages, correctness scores or medical conclusions.

## Known limitations

- 2D single-view estimation: toward/away camera movement under-reads.
- Ghost alignment assumes an upright torso (no rotation correction).
- Uniform torso-length scaling approximates perspective at fixed
  camera distance (MVP assumption).
- Systematic physical accuracy validation (e.g. goniometer comparison)
  is deferred future work; no clinical accuracy claim is made.
