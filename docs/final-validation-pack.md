# DeFrost Final Validation Pack (Member 1)

Four documents for the final phase: proposal compliance, technical
validation procedure, goniometer data collection, and integration
dependencies + submission evidence. Feature development is FROZEN;
everything below prepares evidence collection, not new code.

---

# 1. Member 1 Proposal Compliance Checklist

Mapping of the original proposal (pp. 13–14: "MediaPipe, angles,
visibility checks, ghost overlay, accuracy testing" + deliverables list)
against the ACTUAL state of main `921456c`.

Status legend:
- **DONE** — implemented + integrated + automated verification
- **READY-NOT-WIRED** — implemented + tested at engine level; frontend
  integration pending (documented)
- **EXPERIMENTAL** — implemented + unit-tested; intentionally NOT in the
  product until physical validation
- **PENDING** — not started

| # | Proposal deliverable | Status | Frontend integration | Automated verification | Physical validation | Remaining dependency | Source / docs |
|---|---|---|---|---|---|---|---|
| 1 | Working real-time CV module (MediaPipe, 33 landmarks, browser inference) | **DONE** | ✅ CameraScreen live | ✅ poseDetection tests incl. lifecycle, GPU/CPU fallback | ❌ not yet performed | — | `poseDetection.ts`; `ai-architecture.md` |
| 2 | Movement angle estimation | **DONE** | ✅ angle card in session | ✅ 30+ angle tests, aspect-correct, dual-clock | ❌ goniometer PENDING (§3 below) | — | `shoulderAngle.ts`; `goniometer-testing.md` |
| 3 | Visibility checks / camera positioning | **DONE** | ✅ stabilised guidance messages + voice | ✅ gate + guidance + hysteresis tests | ❌ | — | `landmarkVisibility.ts`, `positioningGuidance.ts` |
| 4 | Personalised reference recording | **DONE** (superseded workflow: uploaded video, live-recorder kept as engine module) | ✅ ReferenceSetup upload→analyse→review→save | ✅ recorder + gating tests | ❌ real-video usability | — | `movementSequenceRecorder.ts`, `referenceRecording.ts`, `stableReferenceCapture.ts` |
| 5 | Personalised movement comparison / ghost overlay (WOW factor) | **DONE, EXCEEDED** — static + animated | ✅ animated ghost in session + static fallback | ✅ 30+ overlay/player/alignment tests | ❌ alignment quality unverified | — | `ghostOverlay.ts`, `animatedGhost.ts`, `ghostSequencePlayer.ts`; `animated-ghost.md` |
| 6 | Session recording / observations | **DONE** | ✅ aggregator + persistence | ✅ 597-test suite; dual-clock contract | ❌ real sessions | — | `sessionAggregation.ts`; `engine-reliability-integration.md` |
| 7 | Landmark smoothing (visual) | **DONE** (added during testing, beyond proposal) | ✅ wired in CameraScreen | ✅ 16 One-Euro tests | ⚠️ qualitative confirm only; quantitative PENDING | — | `oneEuroFilter.ts`; `landmark-smoothing-integration.md` |
| 8 | Repetition detection (proposal allocates 4 h) | **EXPERIMENTAL** — unit-tested module (27 tests), pending physical validation | ❌ deliberately not integrated | ✅ | ❌ accuracy vs manual counts unvalidated | physical validation → then team decision | `repetitionRecognition.ts`; `movement-intelligence.md` |
| 9 | Basic movement difference flagging (2 h) | **EXPERIMENTAL** — unit-tested compensation observations, pending physical validation | ❌ deliberately not integrated | ✅ 32 tests | ❌ false-positive rate unknown | same | `bodyAlignment.ts` |
| 10 | Accuracy testing (goniometer) | **PENDING** — procedure ready | n/a | n/a (manual measurements) | ❌ **zero data collected** | perform §3 | `goniometer-testing.md` |
| 11 | Diagnostics/benchmarking infra (beyond proposal) | **DONE** — dev-only | n/a (sandbox) | ✅ | ❌ no benchmark runs | perform §2 part B | `diagnosticsMetrics.ts`, `sandbox/diagnostics.html` |

**P0 product-completion items still on teammates** (full list in §4):
exercise-policy wiring (D1), reference-gate calls (D2), and Abigail
passing the actual exerciseId/shoulderSide into saveSessionSummary (D3) —
the backend side of D3 is already complete. The dual-clock timestamp
contract is CONFIRMED compatible with the backend (D4 resolved).

**Automated-verification reporting standard:** the 597 passing regression
tests must ALWAYS be reported alongside the 38 skipped tests
(Firebase-env/emulator-gated) and the one emulator-dependent suite-load
failure (local Firestore emulator absent) — never the passing number
alone.

---

# 2. Technical Validation Procedure (integrated website first)

Test on **the deployed HTTPS URL once Yonghee deploys** (fallback:
localhost). Test participant: consenting healthy volunteer first; the
intended patient only after the volunteer pass. Record results in the
tables provided — genuinely observed outcomes only.

## Part A — The integrated website (priority)

| # | Test | Steps | Pass criteria | Result |
|---|---|---|---|---|
| A1 | Sign-in & guest flow | Open site; allow guest sign-in | Home renders; no dead end | |
| A2 | Exercise selection | Pick an exercise (abduction + pendulum if present) | Library loads, demo video plays | |
| A3 | Reference upload (abduction) | Upload a SHORT (≤30 s) phone video of one slow abduction; analyse | Progress completes; review screen shows peak pose + skeleton; approval + target entry available | |
| A4 | Reference quality | Check the review stats | Sensible angle; peak frame at the movement peak | |
| A5 | Save reference | Approve (patient-reported), set target, save | Static + animated saved; no amber warning | |
| A6 | Guided session start | Start a session from the reference | Camera + live smoothed skeleton; guidance "ready"; angle card live | |
| A7 | Angle behaviour | Arm down / horizontal / overhead | ≈0° / ≈90° / ≈180° (visual check) | |
| A8 | Animated ghost | Observe the ghost during movement | Anchored to torso, follows recorded timing, hides when out of frame | |
| A9 | Tracking loss | Step out of frame | Ghost + skeleton hide; guidance changes; angle suppressed (—, not 0) | |
| A10 | Camera freeze | Cover the lens 3+ s | Freeze warning appears; no stale angle displayed | |
| A11 | Pause / resume | Press pause; move; resume | Guidance/ghost pauses; angle freezes; resume restores; pause counted | |
| A12 | Pain-stop | Report a stop condition mid-session | Session ends terminally; no auto-resume; summary saved; post-session screen | |
| A13 | Session persistence | Complete a session; open My Progress | Session appears with correct date/time and max angle | |
| A14 | Static fallback | Load session with an invalid/unapproved animated reference (or delete sequence) | Static ghost used; honest messaging | |
| A15 | Pendulum session | Run a pendulum session | **No angle/target/abduction reference shown** (policy wiring — may FAIL until Abigail integrates; record honestly) | |
| A16 | Voice guidance | Enable voice during a session | Speaks on state changes only; not per frame; stops on pause/end | |
| A17 | Pause-count integrity | Pause 2×, finish | Summary pauseCount = 2 | |
| A18 | Reference deletion | Delete the reference | Both static + animated cleared; setup offered again | |

## Part B — Diagnostics sandbox (secondary, for evidence numbers)

`/sandbox/diagnostics.html`: 2-min Lite run incl. 30 s stationary →
export CSV+JSON; repeat with Full under identical conditions → compare
latency/FPS/valid-ratio/σ; jitter metric raw-vs-smoothed. `/sandbox/
animated-ghost.html`: record → preview → controls. Keep exports — they
ARE the tracking-reliability evidence (§5).

## Part C — Smartphone (after A passes on desktop)

Same A6–A12 on a phone over HTTPS: mirroring, orientation change,
5-min sustained session, camera permission handling.

---

# 3. Goniometer Accuracy Testing — Data Collection

**PRELIMINARY ENGINEERING VALIDATION, NOT CLINICAL VALIDATION.** The
camera angle is a 2D estimate; the goniometer is operator-dependent;
results must not be presented as clinical accuracy or treatment
effectiveness.

Setup (per `docs/goniometer-testing.md`): same exercise (abduction),
fixed camera 1.5–2.5 m at chest height, goniometer aligned to the
shoulder→elbow and shoulder→hip axes, 8–12 pairs spread across the
comfortable range, comfortable positions only. Record the session
context once, then each pair:

**Session context:** date ______ · participant ID (V1/V2…, no personal
data) ______ · device/browser ______ · model (Lite/Full) ______ ·
lighting ______ · affected shoulder (L/R) ______

| # | Goniometer (°) | Camera estimate (°) | \|diff\| (°) | Tracking quality | Observations |
|---|---|---|---|---|---|
| 1 | | | | ok / not-visible | |
| 2–12 | | | | | |

(Calculate per row when entering data. Failed camera readings: record
the goniometer value with camera = "no reading" — failures are data.)

**Calculations (fill from genuine rows only):**
- MAE = Σ\|diff\| / n = ______
- RMSE = √(Σ(diff²)/n) = ______
- Max \|diff\| = ______
- Valid measurement ratio = paired readings / attempted = ______

Report the sample size and limitations (operator alignment, single-view
projection) alongside the numbers.

---

# 4. Final Integration Dependencies

| # | Dependency | Owner | Blocks | State |
|---|---|---|---|---|
| D1 | exerciseMeasurementPolicy wiring + exerciseId → MovementEngine | Abigail | Pendulum correctness (A15); honest unsupported-exercise UX | Engine-ready (PR #19); frontend call pending |
| D2 | gateStatic/AnimatedReference calls | Abigail | Patient-facing approval correctness (P0-3 product completion) | Engine-ready; frontend call pending |
| D3 | Pass the actual exerciseId and shoulderSide into saveSessionSummary | Abigail | Per-exercise analytics isolation; passport scoping | **Backend already supports it (Yonghee, confirmed)**: exerciseId persistence, Firestore validation, session serialisation, analytics filtering and Passport scoping are in place — only the frontend pass-through of the real values is missing |
| D4 | ~~Confirm resolveEventTime ↔ new epoch startedAt/endedAt~~ | Yonghee | My-Progress correctness (the original bug) | **RESOLVED (Yonghee, confirmed)**: the dual-clock timestamp contract is confirmed compatible with resolveEventTime; no additional timestamp conversion is required |
| D5 | ~~Reference/passport integrity~~ | Yonghee | Passport shows right exercise/side references | **RESOLVED** — merged into main (PR #20, `89001d0`): stop-condition independence, scoped shoulder side, error propagation, verified patient-answered semantics |
| D6 | **Firebase Hosting deployment** | Yonghee | §7 success criterion #1; smartphone testing; ALL Part A/C testing | **NOT YET DEPLOYED — the critical path.** Deployment should follow completion of the outstanding safety and integration requirements (D1, D2, D7); a **preview deployment** may be used earlier for controlled technical testing |
| D7 | Review my 4 coordinated edits (PR #19) | Abigail | Trust in CameraScreen/ReferenceSetup changes | Merged; review requested |
| D8 | Goniometer + real-session evidence collection | Yi Tong (me) + volunteer | Proposal success criteria 2–5 | Blocked on D6 for the deployed-URL variant; localhost possible earlier |

**Critical path: D6 → A1–A18 volunteer pass → intended patient →
evidence collection.**

---

# 5. Submission Evidence Checklist

| # | Evidence | How to obtain | Honest status |
|---|---|---|---|
| E1 | Automated test results | `npx vitest run` output: **597 passing + 38 skipped (Firebase-env/emulator-gated) + 1 emulator-dependent suite-load failure (local Firestore emulator absent); TS strict clean; build ✓** | Ready today (actual numbers, reported in full) |
| E2 | Tracking reliability | diagnostics CSV/JSON exports (Lite + Full, 2-min runs each, §2 Part B) | To collect |
| E3 | Preliminary angle accuracy | §3 goniometer worksheet + MAE/RMSE/max | To collect |
| E4 | Animated ghost demonstration | Screen recording of a real session (A8) + the reference upload flow | To collect (consent recorded) |
| E5 | Real-camera session recording | Screen record Part A on the deployed URL | To collect |
| E6 | Genuine patient feedback | Notes/interview with the intended patient after ≥1 real session | To collect — never fabricated |
| E7 | Timestamped multi-day usage | Firestore session records over ≥2–3 days (verify via My Progress / console) | To collect |
| E8 | Screenshots (with consent) | Home, session with ghost, My Progress, Passport | To collect |

## Real User proof — official organiser guidance (Discord, 6 Dec 2026)

The organisers have clarified the Real User proof requirements:

- **Demo video**: 2 minutes max, showing the Build working.
- **Real User proof** — EITHER option works:
  1. **Include it in the demo video**: show the Real User actually using the
     product ("a great way to show real-world use!"), OR
  2. **Share it separately**: link a short screen recording, screenshots,
     or a statement from them in the Project Description.
- "Make it clear it's a real person using your actual product. Nothing
  more is needed."
- **Top 10 / finals**: the Real User does NOT need to attend; finalist
  teams present live themselves.

**⚠️ Consent warning (organisers'):** get the Real User's agreement
BEFORE recording or screenshotting them, and do not show personal data
they haven't agreed to share.

**Strategic implication:** the strongest option is #1 — a 2-minute demo
video that shows the patient actually using the product covers BOTH the
demo criterion (10%) and the Real User proof (part of 30%) in one
recording. Plan the video around one real session. The consent
conversation with the patient must happen BEFORE any recording.

Presentation framing (honest): engine quality + safety design (E1),
measured reliability (E2), preliminary accuracy with limitations (E3),
the signature animated-ghost demo (E4), real usage (E5–E7). Repetition
counting and alignment feedback are presented as validated-engine
capabilities not yet patient-facing — say exactly that.
