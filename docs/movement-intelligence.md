# Movement Intelligence (Member 1, Phase 2) — experimental algorithms

Phase 2 custom movement-analysis algorithms. **All features in this
document are ISOLATED from the production patient experience** — they
live in the movement engine and the dev-only diagnostics sandbox
(`sandbox/diagnostics.html`) until validated with real cameras. Nothing
here is a medical measurement, diagnosis or assessment.

Everything below is deterministic, testable mathematics built by our
team on top of MediaPipe's pretrained landmarks (see
`docs/ai-architecture.md` for the pretrained-vs-custom boundary).

## 1. Repetition recognition (`repetitionRecognition.ts`)

**Purpose:** count OBSERVED abduction movement cycles per session.

**State machine:** `resting → raising → upper → lowering → (count) → resting`,
with `lost` for tracking interruptions.

**How a cycle counts:**
1. `resting` — the session's observed rest angle is learned (slow EMA).
2. `raising` — the angle exceeds rest + `raiseDeltaDeg` (default 15°).
   Must sustain for `minRaiseDurationMs` (250 ms) or it resets (spike
   rejection). Falling back within `hysteresisDeg` of rest aborts
   (incomplete movement).
3. `upper` — qualified raise. Peak angle tracked.
4. `lowering` — angle drops `hysteresisDeg` below the observed PEAK
   (relative, not absolute). Must sustain `minLowerDurationMs` (200 ms).
5. Cycle completes when the angle returns near rest; count increments.

**Key properties (all unit-tested):**
- OBSERVED cycles, not prescribed-target achievement — no universal
  minimum angle; patients with limited mobility count their own cycles.
- Angle thresholds + time durations → FPS-independent (a fast 50 ms-step
  cycle and a slow 200 ms-step cycle both count).
- Tracking loss resets only the INCOMPLETE cycle; completed counts
  survive. Fragments never combine across loss or >1 s gaps.
- Pause freezes counting (counts preserved); stop is terminal; reset
  clears per session.
- Stale (backwards) timestamps ignored entirely.

**Public interface:** `RepetitionRecognizer` — `update(observation)`
per frame; `result` = `{ phase, repetitionCount, measurementAvailable }`;
`stop()`, `reset()`.

**Config:** `RepetitionConfig` (all EXPERIMENTAL ENGINEERING PARAMETERS
requiring real-world validation).

## 2. Experimental stable peak (`stablePeakEstimator.ts`)

**Purpose:** spike-resistant peak angle for diagnostic comparison —
implements the proposal in `docs/session-spike-analysis.md` WITHOUT
touching production `maxMeasuredAngleDeg` (unchanged) or
`SessionSummary` (unchanged).

**Definition (time-based):** an angle qualifies when observations hold
within `consistencyDeg` (3°) of the window peak for `minDurationMs`
(300 ms) with ≥ `minObservations` (3) valid samples and no gap >
`maxObservationGapMs` (500 ms). A HIGHER angle re-anchors the window;
the stable peak only ever rises.

**Honesty properties:** returns null when evidence is insufficient;
isolated spikes/short bursts cannot qualify; interrupted sequences never
combine; the promoted value is always an OBSERVED maximum, never
fabricated.

**Known limitations:** rapid genuine movements may not sustain the
window (under-count); systematic measurement bias passes consistency by
definition. Adoption as `stableMaxMeasuredAngleDeg` requires team
agreement + real-camera evidence.

**Interface:** `StablePeakEstimator` — `update(angle, timestamp)`,
`state` = `{ stablePeakDeg, candidateActive, candidatePeakDeg }`,
`reset()`.

## 3. Body alignment analysis (`bodyAlignment.ts`)

**Purpose:** observable, neutral alignment differences — NEVER medical
correctness.

**Calculations (all aspect-ratio-correct, normalised — no absolute
pixels):**
- Torso inclination: mid-shoulder→mid-hip angle from vertical in pixel
  space. Mirroring preserves the magnitude (no special handling needed).
- Shoulder elevation difference: (right.y − left.y)/shoulder-width — a
  dimensionless fraction; scale-invariant.
- Shoulder-line inclination: angle of the shoulder line from horizontal.

**Personalised comparison:** current vs saved-reference alignment,
PHASE-GUARDED — comparisons only run when the current movement angle is
within 12° of the reference's recorded angle; fundamentally different
movement positions return null (natural differences are never
mislabelled).

**Persistence:** an observation must hold `persistenceMs` (500 ms)
before publication (single-frame feedback impossible); `unavailable`
publishes immediately (honesty about lost data).

**Observations (neutral ids):** `aligned`, `torso-inclined`,
`shoulder-elevation-difference`, `reference-shoulder-difference`,
`unavailable` — messages are patient-safe ("Observable torso inclination
has changed"), never corrective prescriptions.

**Interface:** pure functions (`computeTorsoGeometry`,
`torsoInclinationDeg`, `shoulderElevationFraction`,
`shoulderLineInclinationDeg`, `compareReferenceAlignment`) +
`BodyAlignmentAnalyzer` pipeline + `AlignmentObservationFilter`.

## 4. Experimental 3D pose analysis (`pose3d.ts`)

**Purpose:** investigate MediaPipe's estimated world landmarks. **NOT
assumed more accurate than 2D; production angle unchanged.**

- **3D shoulder angle** (`computeShoulderAngle3d`): angle between the
  3D world-space shoulder→elbow and shoulder→hip vectors — the same
  vector construction as production 2D, one more dimension. This is a
  GEOMETRIC estimate, not a clinically measured anatomical angle.
- **Body orientation** (`observeBodyOrientation`): shoulder-line depth
  difference (z) relative to shoulder width → arcsin rotation estimate;
  observation ids `facing-camera` / `rotated` (>15°) / `unavailable`.
  Model-estimated depth only — not an anatomical rotation measurement.
- **2D/3D comparison** (`compareAngles2d3d`): both angles + difference +
  availability for the diagnostics panel.

**World landmarks:** metre-scale, hip-centred. **CORRECTION (review
checkpoint):** the installed `@mediapipe/tasks-vision` types DO define
`visibility` on world landmarks (`Landmark` interface) — an earlier
report claiming otherwise was wrong. All 3D functions now gate on the
required landmarks' world-visibility scores (missing/non-finite/below
threshold → unavailable), with a conservative fallback to the
SAME-observation image-landmark visibility when a world score is
absent at runtime. Coordinate presence alone is never treated as
sufficient reliability evidence. The diagnostics page passes the
image landmarks from the same frame as the fallback.

**Input safety:** missing/short arrays, non-finite coordinates,
zero-length (degenerate) vectors → null, never a fabricated value;
acos clamped for numerical stability.

## 5. Landmark visual smoothing (`oneEuroFilter.ts`)

**Purpose:** reduce visible skeleton jitter (shaking landmarks) while
remaining responsive during intentional movement. **VISUAL RENDERING
ONLY** — the shoulder angle, reference capture, repetition recognition
and session summaries continue to consume raw observations.

**Root cause it addresses (confirmed by code inspection):** raw
MediaPipe landmark coordinates flowed directly into every skeleton
renderer (CameraScreen, cv-test, diagnostics) with no landmark-level
smoothing anywhere; the only smoothing in the engine was the
5-frame angle average; the MediaPipe Tasks Vision API exposes no
built-in landmark smoothing option.

**Algorithm:** the One Euro Filter (Casiez/Roussel/Vogel, CHI 2012) —
a speed-adaptive low-pass filter: heavy smoothing at low speed
(stationary → jitter vanishes), light smoothing at high speed
(movement → no lag). One independent filter per axis per landmark;
timestamps drive the adaptive cutoff (variable FPS safe); visibility
is passed through unsmoothed (reliability gating stays honest).

**Safety:** unreliable or non-finite landmarks pass through RAW and
reset their filters (nothing is invented, interpolated or held);
tracking loss resets everything (no stale skeletons); landmark-count
changes (model/session switch) reset everything; input arrays are
never mutated; duplicate/regressed timestamps are ignored.

**Defaults (ENGINEERING PARAMETERS — tune on the diagnostics page):**
minCutoff 1.0 Hz, beta 0.007, dCutoff 1.0 Hz.

**Manual verification record (genuine, honest):**
- QUALITATIVE: 4 Dec 2026 — real-camera testing on
  `sandbox/diagnostics.html` by Yi Tong confirmed the skeletal
  landmarks follow movements more smoothly with the filter enabled.
  Initial visual improvement confirmed and accepted.
- QUANTITATIVE: jitter measurements and detailed parameter
  benchmarking (including Lite vs Full with identical filter settings)
  remain PENDING — no numeric jitter-reduction claim is made from
  real-camera testing. Unit-test evidence (synthetic data, seeded
  noise) shows >90% stationary-jitter variance reduction.

## Configuration summary (all experimental defaults)

| Module | Parameters |
|---|---|
| Repetition | raiseDelta 15°, hysteresis 10°, minRaise 250 ms, minLower 200 ms, maxGap 1000 ms |
| Stable peak | consistency 3°, duration 300 ms, minObs 3, maxGap 500 ms |
| Alignment | inclThreshold 10°, elevThreshold 0.18, refIncl 6°, refElev 0.12, persistence 500 ms |
| 3D / orientation | rotation threshold 15° |

## Safety restrictions

- Observed cycles ≠ prescribed-target achievement; no universal
  minimum angle; targets are human-entered only.
- No counting while paused/stopped; stop is terminal.
- Alignment observations are neutral; no correctness/safety
  classification; no corrective prescriptions; cannot block exercise.
- 3D estimates are experimental; never presented as clinical
  measurements.
- Nothing here feeds the patient website until validated.

## Verification levels (explicit)

| Level | Meaning | Status |
|---|---|---|
| 1. Implemented | Code exists, typed, exported | All modules above |
| 2. Automated verification | Unit tests on synthetic data | **307/307 passing**. Test-count history: Phase 2 starting baseline 202; initial Phase 2 implementation 280 (+78); final review checkpoint 304 (+24); final targeted verification 307 (+3: complete-freeze gap protection). Total Phase 2 additions: 105 (repetition 27, stable peak 19, alignment 32, pose3d 25 incl. world-visibility gates, diagnostics 4) |
| 3. Browser loading verification | Modules transpile + page serves | Diagnostics page + all modules HTTP 200 |
| 4. Real-camera validation | Genuine measurements | **NONE PERFORMED** |
| 5. Patient-facing integration | In the production website | **NONE — all Phase 2 features are experimental and isolated** |

TypeScript strict clean; production build unchanged with the
experimental modules verified absent from the bundle.

## Required physical validation

- Repetition counting accuracy vs manually counted reps (≥30 reps
  across speeds/subjects).
- Alignment observations vs deliberately varied postures (lean,
  shoulder hike) — false-positive and false-negative rates.
- Stable-peak behaviour vs genuine rapid movements (the known
  under-count risk).
- 2D vs 3D angle agreement and stationary stability (diagnostics page
  side-by-side).

## Integration notes (AFTER validation)

- **Abigail:** `RepetitionRecognizer` feeds from the loop callback
  (angle + status per frame); display `repetitionCount`/`phase`.
  Alignment observations render via `id`-keyed styling. Nothing else
  changes; no experimental feature should be integrated before
  validation.
- **Yonghee:** nothing — no schema/contract changes in this phase. The
  stable-peak field remains a proposal awaiting evidence and agreement.
