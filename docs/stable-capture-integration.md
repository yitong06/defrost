# Stable Reference Capture — Frontend Integration (Member 1 → Abigail)

`StableReferenceCapture` is the recommended reference-recording flow. It
replaces the single-shot "capture what's on screen now" with a short
observation window, so an unstable frame can never become the patient's
permanent ghost. The single-frame `captureReference()` remains available
and unchanged if you prefer it for a first integration.

**Status: implemented and unit-tested; NOT yet integrated into any
screen and NOT physically verified with a real camera.**

## Integration recipe

```tsx
const captureRef = useRef<StableReferenceCapture | null>(null);

function beginCapture(reference: ReferencePoseRecord | null) {
  captureRef.current = new StableReferenceCapture({
    patientId,
    shoulderSide,              // same side the session uses
    baselineAngle: reference?.baselineAngle ?? measuredBaseline,
    prescribedTargetDeg: target, // human-entered only — never derived
  });
  // Begin the timeout window at the moment the patient initiates capture,
  // on the same monotonic clock the frame timestamps use.
  captureRef.current.start(performance.now());
}

// In the camera loop's onObservation callback:
captureRef.current?.feed({
  landmarks,
  timestamp: performance.now(),
  videoWidth: video.videoWidth,
  videoHeight: video.videoHeight,
});

// Render progress (per frame):
const p = captureRef.current.progress;
// p.validFrames / p.totalFrames → progress bar ("6 of 10 good frames")
// p.angleSpreadDeg → stability feedback
// p.elapsedMs → time pressure display
```

## Completion rules (what to render)

- **Success**: when `progress.validFrames >= windowSize` (default 10),
  call `finish()`. If `result.ok`, show the confirmation dialog, then
  swap the stored reference and save via Yonghee's
  `saveReferencePose`. If `!result.ok`, show the failure reason and
  keep the existing reference.
- **Failure reasons to display** (map to friendly copy):
  `insufficient-valid-frames` (premature finish or too much tracking
  loss), `discontinuous-window` (tracking was lost for too long —
  "let's try again"), `excessive-angle-variation` (the patient moved —
  "try to hold still"), `timeout` (took too long; offer retry),
  `invalid-dimensions`, or the underlying single-frame reasons.
- **Cancellation**: a Cancel button at ALL times → `capture.cancel()`;
  nothing is produced, the existing reference is untouched. This also
  covers "the position is uncomfortable" — the patient never has to
  hold a pose to complete a capture they want to abandon.
- **Initiate and poll the timeout**: when the patient presses Capture,
  call `captureRef.current.start(performance.now())` — the timeout
  window then begins at the moment of initiation. Run a timer (~1 s)
  that calls `captureRef.current.checkTimeout(performance.now())` while
  capturing. This fires the timeout both when tracking is completely
  lost (no frames arriving) AND when **zero frames ever arrive** (e.g.
  the camera never detects the patient). On `true`, call `finish()` and
  show the timeout message. Use `performance.now()` consistently — the
  same monotonic clock as the frame timestamps; never mix in
  `Date.now()`.

## Hard requirements

- **Minimum valid frames is a floor**: a capture cannot succeed with
  fewer than `windowSize` (default 10) valid, unique, temporally
  continuous observations. Do not lower it to make capture "easier" —
  a shorter window is a worse reference.
- **Approval**: a newly captured reference always starts **unapproved**.
  Only the patient's explicit confirmation (patient-reported, never
  system-verified) sets `reportedApproval.approved` — use
  `withApproval()` after their confirmation.
- **Baseline and target are inputs**, never modified by capture: pass
  the existing values in; the flow must not derive or update them.
- **Landmarks are snapshotted** by the engine: the stored reference
  cannot be mutated by later camera frames — no defensive copying
  needed on your side.

## Configuration defaults (engineering values, tunable)

| Field | Default | Meaning |
|---|---|---|
| `windowSize` | 10 | minimum valid frames to succeed |
| `minValidRatio` | 0.7 | valid / total offered frames |
| `maxAngleSpreadDeg` | 8 | max angle range within the window — **engineering default, not clinically derived; needs real-world tuning** |
| `timeoutMs` | 15000 | overall capture timeout |
| `maxFrameGapMs` | 1000 | max gap between consecutive valid frames (~30 frames at 30fps) — same caveat |

## Implementation status summary

| Layer | Status |
|---|---|
| Capture engine (window, continuity, timeout, representative frame) | Implemented + unit-tested (199 tests) |
| Frontend screen wiring | **Not implemented (yours)** |
| Firestore persistence | Yonghee's `saveReferencePose` (unmerged branch) |
| Real-camera usability | **Not performed** — window/timing defaults need live tuning |
