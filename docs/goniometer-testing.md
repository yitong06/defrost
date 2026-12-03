# Preliminary Goniometer Accuracy Testing Procedure (Member 1)

This procedure compares the camera's **estimated** shoulder angle against
a goniometer (a clinician's angle-measuring tool). It is preliminary
TECHNICAL testing of the estimation pipeline. It does NOT establish
clinical effectiveness, and the results must not be presented as
clinical-grade accuracy.

## Setup

- Same exercise: standing shoulder abduction, facing the camera.
- Same affected shoulder side as the configured session.
- Fixed camera setup: phone or laptop on a stand, 1.5–2.5 m from the
  patient, camera at chest height, patient fully in frame with hips
  visible. Do not move the camera between measurements.
- Goniometer: aligned with the shoulder→elbow axis and the
  shoulder→hip axis, matching the angle the engine measures
  (arm angle relative to the torso, NOT absolute elevation).
- Run the camera session (or sandbox) where the live angle readout is
  visible to the person holding the goniometer.
- Record testing conditions for every session: lighting (bright /
  normal / dim), device, browser, camera distance, background.

## Procedure per paired observation

1. The patient holds a static abduction pose at a comfortable angle.
2. Wait for the readout to stabilise (the 5-frame smoothing window).
   Read the camera-estimated angle from the screen.
3. The goniometer holder measures the same pose. Record both values
   immediately.
4. The patient changes to a different angle and repeat.

Aim for **at least 8–12 paired observations** spread across the
patient's comfortable range (low, mid, high angles — e.g. roughly 20°,
40°, 60°, 80° if tolerable, per professional guidance). Never push the
patient past comfortable limits to gather data.

## Recording template

| # | Camera angle (°) | Goniometer (°) | Abs. difference (°) | Tracking quality | Conditions |
|---|---|---|---|---|---|
| 1 | | | | ok / not-visible / no-person | |
| 2 | | | | | |

- One row per paired observation, in order.
- Tracking quality: note if any measurement was taken while tracking
  was degraded — those readings are less trustworthy, not invalid.
- If the camera cannot produce a reading at a pose (tracking
  unavailable), record the goniometer value with camera angle = "no
  reading" and the tracking quality — failed readings are data too.

## Analysis (after genuine data is collected)

- Absolute difference per pair: `|camera − goniometer|`.
- **Mean Absolute Error (MAE)** = average of the absolute differences.
- Note the largest and smallest differences and whether errors grow at
  high or low angles (projection error is angle-dependent).
- Do not remove inconvenient readings; report failures as failures.

## Documenting limitations

The report must state that:

- The angle is a 2D projection from a single camera view; movement
  toward/away from the camera under-reads.
- Goniometer alignment is itself operator-dependent (±a few degrees).
- The camera and goniometer measure the same geometric angle but from
  different vantage points.
- N pairs of preliminary observations do not constitute clinical
  validation.

Fill in the table with real measurements only — no fabricated values.
