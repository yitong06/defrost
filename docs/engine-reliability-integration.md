# Movement Engine Reliability Fixes — Integration Guide (Member 1)

Branch `fix/movement-engine-reliability-2` (merged via PR #19). Resolves
the engine-level P0 findings from Yonghee's integration audit. All
items below are merged into main and the frontend wiring they required
has landed (commit `45cf948` and later); this document records the
contracts for future maintenance.

## 1. Dual-clock timestamp contract (P0-1 — fixed)

`SessionSummary` (sessionAggregation.ts) carries:
- `startedAtEpochMs` / `endedAtEpochMs` — wall clock, captured at the first
  observation / at summarise. **Patient history, ordering, passport.**
- `startedAtMonotonicMs` / `endedAtMonotonicMs` — observation-clock values.
  **Duration maths only** (immune to system clock changes).

CameraScreen persists `summary.startedAtEpochMs ?? Date.now()` into the
EXISTING `startedAt`/`endedAt` fields. These are true epoch values →
`resolveEventTime` takes them event-time-first; the
`< PLAUSIBLE_EPOCH_MS` heuristic never fires on them → **no double
conversion**. Legacy documents unchanged (server-time fallback). No schema
change. Sessions with only invalid observations still get honest
timestamps; sessions with NO observations produce no summary at all
(never a fabricated time).

## 2. Exercise measurement policy (P0-2 — implemented and wired)

`exerciseCapabilities.ts` + `MovementEngine(exerciseId)`:
- `shoulder-movement` / missing id → abduction angle supported (backwards
  compatible: every existing record and test).
- `pendulum-swing` / unknown explicit ids → angle SUPPRESSED: observations
  carry a **null angle** (never zero, never misleading); tracking, session
  duration, pause and pain monitoring all still work.
- `exerciseMeasurementPolicy()` centralises display/persist/trends/target
  decisions.

CameraScreen passes the active `exerciseId` into `MovementEngine` and
uses the policy to hide the angle card, target guidance and reference
comparison for unsupported exercises; null angles render as
"unavailable" (never 0) and `maxMeasuredAngleDeg` persists as null
(never 0). Session summaries carry `exerciseId` for per-exercise
analytics scoping.

## 3. Reference activation gates (P0-3 — implemented and wired)

`gateStaticReference` / `gateAnimatedReference` (referenceGating.ts): a
reference activates as exercise guidance ONLY when patient-reported
approved + exercise-matching + shoulder-matching + structurally valid.
Preview is unaffected (the gates are for ACTIVATION). Mixed static/animated
from different recordings: each is gated independently — an unapproved or
mismatched one cannot become guidance; the approved matching one can.
Static fallback cannot bypass approval (gated identically).

The activation paths in App.tsx call both gates; a rejected reference
renders its honest reason (unapproved / wrong exercise / wrong side /
invalid) instead of becoming guidance.

## 4. Video analysis lifecycle (P1-4/5 — fixed)

`poseDetection.beginAnalysisSession()` resets the frame-identity guard
(landmarker preserved, inference clock stays strictly increasing).
Verified: pre-check-then-backward-seek processes all early frames
(previously dropped); consecutive videos don't inherit frame-id state;
duplicate/out-of-order rejection preserved; live-camera behaviour
unchanged. **Landmarker temporal contamination between unrelated videos:
not a risk in the Tasks Vision API** — VIDEO mode runs per-frame detection
with a tracking-confidence gate (no persistent filter carries poses
across videos, unlike the legacy solution API). Documented limitation:
`minTrackingConfidence` semantics apply to the synthetic inference
timeline we drive, which is monotonic across analyses — acceptable.
Source-video timestamps: `video.currentTime * 1000` unchanged (original
movement timing preserved; frame-identity is now decoupled from it).

ReferenceSetup calls `beginAnalysisSession()` at analysis start and
before the full pass, and `sampleCurrentFrame` applies the per-landmark
visibility gate (§5).

## 5. Reference quality validation (P1-6 — fixed)

The original finding: `sampleCurrentFrame` validated only angle
computability, not per-landmark reliability. Fixed: it now applies the
engine's own `checkLandmarkVisibility` gate — same philosophy as
MovementSequenceRecorder. Remaining equivalent-quality behaviour
verified: finite coordinates (angle computation rejects non-finite),
dimension validity, 300-frame cap with uniform thinning, min-frame
floors with clear failure messages, gaps never reconstructed (player
returns unavailable poses), failed analysis preserves the previous
reference.

**Known UX limitation (retained, genuine):** the upload pipeline has no
valid-tracking-RATIO disclosure — samples silently skip bad frames, so
the quality is visible only as a shortened sequence. A ratio/coverage
readout on the review screen would match the recorder's quality
summary; a future enhancement, not required for correctness.

## Verification results (actual, at merge)

At merge: 597 passed | 38 skipped (Firebase-env/emulator-gated suites) |
1 suite-load failure (firestore.rules — local emulator absent;
environment-dependent). TypeScript strict clean; production build ✓ 9.94s.
30 new tests: clock contract (8), exercise capabilities (11), reference
gating (12), analysis lifecycle (5), plus aggregator/test updates. No
manual-camera or clinical claims. (The full suite has since grown with
later work — see README for current numbers.)

## P0 status summary (all merged)

- P0-1 (timestamps): **fixed and product-complete** — the dual-clock
  epoch contract is confirmed compatible with `resolveEventTime`; no
  double conversion.
- P0-2 (exercise measurement): **fixed and wired** — CameraScreen
  passes `exerciseId` into `MovementEngine` and applies
  `exerciseMeasurementPolicy` (angle card, baseline/target cards,
  comparison gating, null max-angle persistence).
- P0-3 (reference approval): **fixed and wired** — `gateStaticReference`
  / `gateAnimatedReference` are called on activation paths in App.tsx.
- P1-4/5/6: **fixed and merged**, including the coordinated
  ReferenceSetup edits (`beginAnalysisSession`, per-landmark visibility
  gate in `sampleCurrentFrame`).
