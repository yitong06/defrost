# DeFrost AI Architecture (Member 1)

How DeFrost combines **pretrained deep learning** (Google MediaPipe) with
**our own movement-analysis algorithms**. This document exists so the
team can describe the technology honestly — what is AI, what is our
engineering, what is verified, and what is not.

## Architecture diagram

```
┌──────────────────────── Patient's smartphone ────────────────────────┐
│                                                                      │
│  Camera (getUserMedia)                                               │
│      │                                                               │
│      ▼                                                               │
│  ┌─────────────────────────────────────────┐                         │
│  │ MediaPipe Pose Landmarker (PRETRAINED)  │  ← BlazePose GHUM      │
│  │  - runs fully on-device (WASM/GPU)      │    neural networks     │
│  │  - VIDEO mode, GPU→CPU delegate         │    (Google-trained)    │
│  │  - outputs 33 body landmarks +          │                         │
│  │    per-landmark visibility scores       │                         │
│  └─────────────────────────────────────────┘                         │
│      │  normalised [0,1] coordinates + visibility                    │
│      ▼                                                               │
│  ┌─────────────────────────────────────────┐                         │
│  │ DeFrost movement engine (OUR CODE)      │  ← TypeScript, no ML   │
│  │  1. Duplicate-frame guard               │                         │
│  │  2. Landmark visibility validation      │                         │
│  │  3. Positioning guidance (+hysteresis)  │                         │
│  │  4. Aspect-correct 2D angle (vectors)   │                         │
│  │  5. Moving-average smoothing            │                         │
│  │  6. Stable reference capture (window +  │                         │
│  │     representative frame)               │                         │
│  │  7. Torso-relative normalisation        │                         │
│  │  8. Ghost overlay alignment             │                         │
│  │  9. Movement comparison (observations)  │                         │
│  │ 10. Session aggregation + pause count   │                         │
│  └─────────────────────────────────────────┘                         │
│      │  numeric measurements only (never frames)                     │
│      ▼                                                               │
│  Firestore (users/{uid}: reference, session summaries, diary)       │
│      │                                                               │
│      ▼                                                               │
│  My Progress dashboard + Recovery Passport (observed trends only)   │
└──────────────────────────────────────────────────────────────────────┘
```

## Pretrained AI components (NOT trained by us)

- **MediaPipe Pose Landmarker** (`@mediapipe/tasks-vision`): a
  production-grade pose-estimation pipeline running in the browser via
  WebAssembly.
- **BlazePose GHUM** neural networks, two variants:
  - **Lite** (production default): pose detector 224×224×3, landmarker
    256×256×3, float16.
  - **Full** (development benchmarking only): same input shapes, higher
    capacity.
- The model detects **one person** and predicts **33 body landmarks**
  (nose, eyes, shoulders, elbows, wrists, hips, knees, …) with
  per-landmark **visibility scores**, in real time on-device.
- **Inference delegates**: GPU (WebGL/WebGPU) preferred, CPU fallback —
  chosen automatically at init; the active delegate is reported.
- We set `minPoseDetectionConfidence`, `minPosePresenceConfidence` and
  `minTrackingConfidence` (all 0.5 = MediaPipe defaults, independently
  configurable) decoupled from our landmark-visibility threshold (also
  0.5, a different quantity).

We did **not** train, fine-tune or modify these networks. No training
data was collected; no GPU infrastructure is used.

## Algorithms developed by our team (not machine learning)

Everything in `src/movement/` except the MediaPipe wrapper is
conventional, explainable mathematics and state machines:

| Component | Method |
|---|---|
| Shoulder angle | Angle between shoulder→elbow and shoulder→hip vectors, computed in pixel space (aspect-correct via video dimensions), clamped acos, moving-average smoothing |
| Visibility validation | Configurable threshold gate on shared, normalised visibility scores |
| Positioning guidance | Boundary-margin + visibility evidence rules mapped to stable message ids, with N-frame hysteresis |
| Reference capture | Validity-gated window; representative frame = the valid frame whose angle is closest to the window's median angle |
| Ghost overlay | Torso-relative normalisation (mid-hip anchor, torso-length scale) + re-anchoring to the live pose; one shared video→canvas transform |
| Session aggregation | Observation-driven max-angle, engine-authoritative pause count, valid-frame ratio |
| Measurement freshness | performance.now()-based staleness guard for display |
| Repetition recognition (Phase 2, experimental) | Time-hysteresis finite state machine over the angle series; observed cycles, FPS-independent |
| Stable peak estimation (Phase 2, experimental) | Time-window consistency qualification; spike-resistant |
| Body alignment analysis (Phase 2, experimental) | Aspect-correct torso/shoulder geometry, scale-invariant fractions, phase-guarded reference comparison |
| 3D pose analysis (Phase 2, experimental) | World-landmark vector angles and orientation estimates |

These are deterministic, testable (188 unit tests) and tunable —
deliberately lightweight for smartphone browsers.

## Verification status (honest table)

| Capability | Status |
|---|---|
| Landmark detection on a live camera | **Unverified in real browser** (module complete; manual test pending) |
| Aspect-correct angle math | Unit-verified with synthetic landmarks incl. portrait/landscape |
| Ghost alignment (canvas ≠ video, DPR, mirroring) | Unit-verified numerically; **visual verification pending** |
| Stable reference capture | Unit-verified; **real-camera usability pending** |
| Positioning guidance correctness | Unit-verified rules; **live-condition behaviour pending** |
| Session aggregation + pause counting | Unit-verified incl. end-while-paused contract |
| Lite vs Full benchmark | **Harness ready (`sandbox/diagnostics.html`); no measurements collected** |
| Goniometer accuracy | **Procedure ready (`docs/goniometer-testing.md`); no data** |
| Repetition counting | Unit-verified state machine; **real-camera accuracy vs manual counts pending** |
| Body alignment observations | Unit-verified geometry; **live false-positive rate pending** |
| Stable peak estimator | Unit-verified; **comparison vs production max pending** |
| 3D angle / orientation | Unit-verified math; **agreement vs 2D pending; not assumed more accurate** |

No benchmark or accuracy numbers exist yet. Any performance claims in
the demo must come from the CSV/JSON exports of the diagnostics page
and the goniometer worksheet, after genuine measurement.

## Model benchmarking methodology (development only)

`sandbox/diagnostics.html` (kept out of the patient website) lets a
developer select Lite or Full before a session, then records — under
identical measurement definitions — model variant, delegate, confidences,
camera resolution, init times, per-inference latency, processed FPS
(unique camera frames / second, distinct from camera and render rates),
valid-tracking ratio, loss events and recovery durations, stationary
angle σ, and angle min/max. Exports CSV (per-frame) and JSON (summary).
Procedure: same device, same camera position, same lighting, same
subject movements, ≥2 minutes per model, stationary segment included.
Production stays on Lite unless genuine data shows Full is better
overall.

## Known limitations

- 2D projection: movement toward/away from the camera under-reads the
  angle; a single camera cannot provide clinical-grade 3D measurement.
- BlazePose landmark visibility is a model-estimated score, not a
  physical measurement.
- 3D "world landmarks" from MediaPipe remain unexplored and unvalidated
  for our use case.
- Smoothing (5-frame moving average) trades ~150 ms of latency for
  display stability.
- Guidance detects geometric problems only (boundaries/visibility); it
  cannot assess lighting or hardware quality.
