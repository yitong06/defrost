# DeFrost Comprehensive Manual Testing Procedure (Member 1)

One procedure covering Phase 1 and Phase 2 movement-engine features.
**Use consenting healthy volunteers first.** Never force prolonged or
painful positions. Do not fabricate results — record what actually
happens, including failures.

**Primary tool:** `npx vite` → http://localhost:5173/sandbox/diagnostics.html
(dev only; Phase 1 and Phase 2 experimental panels). The Phase 1
sandbox (http://localhost:5173/sandbox/cv-test.html) covers stable
reference capture and ghost overlay. Smartphone tests need HTTPS
(tunnel or deployed Firebase Hosting). Same-device, same-position,
same-lighting for any comparison.

**Nothing in this procedure has been performed yet** — it is prepared
for genuine data collection only.

## A. Camera and model initialisation

| # | Test | Acceptance criteria |
|---|---|---|
| A1 | Start session (Lite) | Camera + model init times displayed; delegate shown |
| A2 | Model loading | First vs subsequent load in page session labelled |
| A3 | Camera permission denied | Clear error, no hang, retry works |

## B. Lite vs Full benchmarking

| # | Test | Acceptance criteria |
|---|---|---|
| B1 | 2-min Lite session incl. 30 s stationary | CSV+JSON exported |
| B2 | 2-min Full session, same conditions | CSV+JSON exported |
| B3 | Compare | Same delegate for a fair comparison (if not, disclose); record latency, FPS, valid ratio, loss rate, recovery, σ |

## C. Tracking reliability

| # | Test | Acceptance criteria |
|---|---|---|
| C1 | Stand 1.5–2.5 m, full upper body | Tracking valid, guidance "ready" |
| C2 | Step out of frame | "no-person" within ~3 frames; recovery restores tracking |
| C3 | Partial visibility (arm out) | Specific guidance ("shoulder not visible"); angle suppressed |
| C4 | Lighting variation (bright/normal/dim) | Record behaviour honestly — we do NOT detect lighting |
| C5 | 5-min sustained session | No degradation/leak; fps stable |

## D. Positioning guidance

| # | Test | Acceptance criteria |
|---|---|---|
| D1 | Move too close | "too-close"/"move-back" guidance; no flicker |
| D2 | Turn torso away | "face-camera" guidance |
| D3 | Rapid single-frame perturbations | Message stable (hysteresis) |

## E. Angle and measurement

| # | Test | Acceptance criteria |
|---|---|---|
| E1 | Arm down/horizontal/up | ≈0°/≈90°/≈180° readouts |
| E2 | Stationary 30 s (Start/End Stationary) | Stationary σ recorded; overall σ separate |
| E3 | Temporary obstruction (hand over camera) | Angle suppressed immediately; recovery clears stale values |
| E4 | Ghost overlay (with a reference) | Aligned; moves/scales with patient; hides on loss |

## F. Repetition recognition (EXPERIMENTAL)

| # | Test | Acceptance criteria |
|---|---|---|
| F1 | 10 slow deliberate abductions | Counter ≈ manual count (record both) |
| F2 | 10 fast abductions | Counter ≈ manual count |
| F3 | Partial movements (raise halfway, return) | NOT counted |
| F4 | Tracking loss mid-cycle | Incomplete cycle discarded; count preserved |
| F5 | Pause during session | Counting frozen; count preserved; resume works |

**Data template:** | # | manual count | app count | notes |

## G. Body alignment (EXPERIMENTAL)

| # | Test | Acceptance criteria |
|---|---|---|
| G1 | Upright, still | "aligned" after persistence |
| G2 | Deliberate torso lean | "torso-inclined" within ~0.5 s; stops when upright |
| G3 | Deliberate shoulder hike | Elevation observation; neutral message only |
| G4 | Natural standing | No false positives over 60 s |

## H. Stable peak and 2D/3D comparison (EXPERIMENTAL)

| # | Test | Acceptance criteria |
|---|---|---|
| H1 | Hold peak 3+ s | Stable peak appears near max; compare values |
| H2 | Quick tap to a high angle | Stable peak does NOT jump (spike rejected) |
| H3 | Slow raises to 3 different levels | Stable peak tracks the sustained maxima |
| H4 | 2D vs 3D panel, stationary 30 s | Both angles + difference recorded; agreement noted |

**Data template (H4):** | t | 2D° | 3D° | diff° |

## I. Goniometer paired measurements

Per `docs/goniometer-testing.md`: same exercise, fixed camera, 8–12
paired observations per model, model column filled, MAE/RMSE/bias/
max-error/valid-ratio computed from genuine data only. Comfortable
positions only.

## J. Smartphone (HTTPS)

| # | Test | Acceptance criteria |
|---|---|---|
| J1 | Full flow on phone | Camera works; mirroring correct |
| J2 | Orientation change | Overlay stays aligned |
| J3 | 5-min session | Performance sustained |
| J4 | Pain-stop flow (if integrated) | Session stops; no auto-resume on tracking recovery |

## J5. Stable reference capture and complete session states

| # | Test | Acceptance criteria |
|---|---|---|
| J5a | Stable reference capture (sandbox cv-test or integrated flow) | Capture requires the full valid window; progress visible; cancellable |
| J5b | Re-record with tracking loss mid-capture | Existing reference preserved; clear failure reason |
| J5c | Camera freeze during capture (cover the lens) | Timeout fires via polling; capture fails cleanly |
| J5d | Pause → resume → complete → stop full session flow | Counts/state preserved across pause; stop terminal; no auto-resume |
| J5e | Pain-stop mid-exercise | Session stops; summary reflects wasStoppedEarly; tracking recovery does NOT resume |

**Data template:** | step | expected | observed | pass/fail |

## K. Recording rules

- Record device, browser, lighting, camera position, subject identity
  (volunteer number only — no personal data).
- Failed readings are data: record them.
- Nothing is "passed" unless actually performed. Simulated/demonstration
  data must be labelled as such.
