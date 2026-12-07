# DeFrost Comprehensive Manual Testing Procedure (Member 1)

One procedure covering the movement-engine features. **Use consenting
healthy volunteers first.** Never force prolonged or painful positions.
Do not fabricate results — record what actually happens, including
failures.

**Primary tool:** `npx vite` → http://localhost:5173/sandbox/diagnostics.html
(dev only; experimental panels). The sandbox at
http://localhost:5173/sandbox/cv-test.html covers stable reference
capture and ghost overlay, and /sandbox/animated-ghost.html covers
animated ghost recording and playback. Smartphone tests need HTTPS
(tunnel or deployed Firebase Hosting). Same-device, same-position,
same-lighting for any comparison.

**Status:** real-camera checks A1–A3, C1, E1–E4 were performed
qualitatively on 4 December 2026 (initialisation, tracking, angle
readouts, ghost alignment, jitter smoothing) with satisfactory results.
Systematic data collection for the remaining sections is deferred —
fill tables only from genuine runs.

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

## I. Accuracy comparison — deferred

A systematic accuracy comparison of the camera-estimated angle against
a physical reference measurement (e.g. a goniometer held by a second
person) is deferred future work. If performed later: same exercise,
fixed camera, 8–12 paired observations across the comfortable range,
record failures as "no reading", compute MAE/RMSE/bias from genuine
rows only, and report the sample size and single-view 2D limitations
alongside the numbers. No clinical accuracy claim is made from it.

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

## J6. Standard-exercise practice-shoulder selection and mirroring

| # | Test | Acceptance criteria |
|---|---|---|
| J6a | Right shoulder selected (clip's own side) | Demo video and ghost unmirrored; ghost arm on the patient's working side |
| J6b | Left shoulder selected | Demo video CSS-flipped; ghost's moving arm on the patient's working side; angle tracks the patient's left arm |
| J6c | Switch sides repeatedly, restart session | No stale orientation: video, ghost and toggle always agree |
| J6d | Personal reference with practice-side choice active | Personal ghost/video unmirrored (unless the patient enabled their own display-mirror preference) |
| J6e | Reload with a side selected | Choice persists; mirrored state identical after refresh |
| J6f | Pendulum session either side | No angle/target/reference comparison shown (measurement policy) |

## K. Recording rules

- Record device, browser, lighting, camera position, subject identity
  (volunteer number only — no personal data).
- Failed readings are data: record them.
- Nothing is "passed" unless actually performed. Simulated/demonstration
  data must be labelled as such.
