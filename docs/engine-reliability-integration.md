# Movement Engine Reliability Fixes — Integration Guide (Member 1)

Branch `fix/movement-engine-reliability-2`. Resolves the engine-level P0
findings from Yonghee's integration audit. 597 tests passing (was 491).

## 1. Dual-clock timestamp contract (P0-1 — FIXED at engine level)

`SessionSummary` (sessionAggregation.ts) now carries:
- `startedAtEpochMs` / `endedAtEpochMs` — wall clock, captured at the first
  observation / at summarise. **Patient history, ordering, passport.**
- `startedAtMonotonicMs` / `endedAtMonotonicMs` — observation-clock values.
  **Duration maths only** (immune to system clock changes).

**Yonghee (compatibility):** CameraScreen's coordinated edit persists
`summary.startedAtEpochMs ?? Date.now()` into the EXISTING `startedAt`/
`endedAt` fields. These are true epoch values → `resolveEventTime` takes
them event-time-first; his `< PLAUSIBLE_EPOCH_MS` heuristic never fires on
them → **no double conversion**. Legacy documents unchanged (server-time
fallback). No schema change. Sessions with only invalid observations still
get honest timestamps; sessions with NO observations produce no summary at
all (never a fabricated time).

**Abigail:** no action needed beyond reviewing the CameraScreen.tsx edit
(epoch fields into startedAt/endedAt).

## 2. Exercise measurement policy (P0-2 — ENGINE FIXED; frontend wiring pending)

`exerciseCapabilities.ts` + `MovementEngine(exerciseId)`:
- `shoulder-movement` / missing id → abduction angle supported (backwards
  compatible: every existing record and test).
- `pendulum-swing` / unknown explicit ids → angle SUPPRESSED: observations
  carry a **null angle** (never zero, never misleading); tracking, session
  duration, pause and pain monitoring all still work.
- `exerciseMeasurementPolicy()` centralises display/persist/trends/target
  decisions.

**Abigail (required):** pass `exerciseId` into `MovementEngine` from the
active session; use `exerciseMeasurementPolicy(exerciseId)` to hide the
angle card, target guidance and reference comparison for unsupported
exercises. Null angles must render as "—" (unavailable), not 0.

**Yonghee (required for full analytics isolation):** the backend currently
does not persist `exerciseId` on session summaries — analytics cannot
scope ROM trends per exercise. Until he adds it (his schema decision),
pendulum sessions persist `maxMeasuredAngleDeg: null` (engine-guaranteed),
which analytics should treat as "no abduction measurement" rather than
skip-quietly. **P0-2 is engine-complete but NOT product-complete until
both wire this.**

## 3. Reference activation gates (P0-3 — ENGINE FIXED; frontend call pending)

`gateStaticReference` / `gateAnimatedReference` (referenceGating.ts): a
reference activates as exercise guidance ONLY when patient-reported
approved + exercise-matching + shoulder-matching + structurally valid.
Preview is unaffected (the gates are for ACTIVATION). Mixed static/animated
from different recordings: each is gated independently — an unapproved or
mismatched one cannot become guidance; the approved matching one can.
Static fallback cannot bypass approval (gated identically).

**Abigail (required):** call the gates where CameraScreen currently
activates `reference`/`sequence`, and render the rejection reason
(`unapproved` → "not yet approved"; `exercise-mismatch` → wrong exercise;
etc.). **The patient-facing approval issue is NOT resolved until this call
exists** — the gates are available and tested, not yet invoked.

## 4. Video analysis lifecycle (P1-4/5 — FIXED; coordinated frontend edits included)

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

**Abigail (review):** three coordinated edits in ReferenceSetup.tsx —
`beginAnalysisSession()` at analysis start and before the full pass, plus
the per-landmark visibility gate in `sampleCurrentFrame` (below).

## 5. Reference quality validation (P1-6 — one gap FIXED; one frontend note)

Yonghee's landmark-visibility finding CONFIRMED: `sampleCurrentFrame`
validated only angle computability, not per-landmark reliability. Fixed
(coordinated edit): it now applies the engine's own
`checkLandmarkVisibility` gate — same philosophy as
MovementSequenceRecorder. Remaining equivalent-quality behaviour already
verified: finite coordinates (angle computation rejects non-finite),
dimension validity, 300-frame cap with uniform thinning, min-frame floors
with clear failure messages, gaps never reconstructed (player returns
unavailable poses), failed analysis preserves the previous reference.
**Frontend note for Abigail:** the upload pipeline has no
valid-tracking-RATIO disclosure (samples silently skip bad frames; the
quality is visible only as a shortened sequence). A ratio/coverage readout
on the review screen would match the recorder's quality summary — her
decision, not required for correctness.

## Verification results (actual)

597 passed | 38 skipped (Firebase-env/emulator-gated suites) | 1
suite-load failure (firestore.rules — local emulator absent;
environment-dependent). TypeScript strict clean; production build ✓ 9.94s;
main + all sandbox pages serving. 30 new tests: clock contract (8),
exercise capabilities (11), reference gating (12), analysis lifecycle (5,
in reliabilityFixes), plus aggregator/test updates. No manual-camera or
clinical claims.

## P0 status summary

- P0-1 (timestamps): **fixed at engine level; product-complete** after
  Yonghee confirms his resolveEventTime integration (no code change
  needed on his side).
- P0-2 (exercise measurement): **fixed at engine level; REQUIRES Abigail
  (policy wiring) + Yonghee (exerciseId persistence for analytics).**
- P0-3 (reference approval): **fixed at engine level; REQUIRES Abigail to
  call the gates.**
- P1-4/5/6: **fixed**, including the three coordinated ReferenceSetup
  edits awaiting Abigail's review.
