# Animated Personalised Ghost — Follow Yourself 2.0 (Member 1)

The animated movement reference: the patient's own previously recorded,
professionally approved movement sequence replayed as the ghost overlay
while live tracking continues. **The playback reproduces RECORDED
landmark data — it is not AI-generated movement prediction and does not
predict rehabilitation outcomes.**

## Architecture

```
Recording:  camera loop ──▶ MovementSequenceRecorder ──▶ MovementReferenceSequence
                        (visibility gate, sampling,       (versioned record:
                         quality checks)                   timestamped frames)

Playback:   MovementReferenceSequence ──▶ GhostSequencePlayer ──▶ interpolated frame
                                          (timestamp clock,          (visual only)
                                           play/pause/seek)               │
                                                                             ▼
Rendering:  live landmarks ──▶ computeAnimatedGhostPoints (reuses the STATIC ghost
                             transform exactly: torso-relative normalisation →
                             live-torso re-anchor → shared video→canvas map)
                                    │
                                    ▼
                        drawGhostSkeleton (dashed overlay)
```

## Reference sequence format (`MovementReferenceSequence`)

```ts
{
  version: 1,                       // contract version
  patientId, exerciseId, shoulderSide,
  recordedAt,                       // epoch ms
  videoWidth, videoHeight,          // capture dimensions (aspect-correct)
  durationMs,                       // last frame elapsed − first
  frames: [{ elapsedMs, landmarks /* 33, immutable snapshot */, angleDeg }],
  maxAngleDeg,                      // max across frames (recorded fact)
  baselineAngle, prescribedTargetDeg,   // caller inputs (never auto-modified)
  reportedApproval,                 // patient-reported; NEVER inherited
}
```

Landmarks use the SAME normalised convention as the static
`ReferencePoseRecord` (raw MediaPipe coordinates + capture dimensions).
**Sensitive movement data: landmark numbers only — never footage,
photos or audio.** Persistence and access controls are Yonghee's
(proposed contract below).

## Recording lifecycle (`movementSequenceRecorder.ts`)

`idle → recording → completed | cancelled | failed`. Explicit `start()`
(anchors the duration limit on the caller's monotonic clock) and
`finish()`; `cancel()` at any time. Per-frame: visibility gate,
dimension-consistency, duplicate/stale timestamp rejection, immutable
deep-copy snapshots, a 20 Hz sampling limiter and an enforced frame-
count cap (300; further frames ignored). Poll-based timeout fires
even with ZERO arriving observations. Quality checks (engineering
parameters): ≥20 valid frames, ≥0.6 valid ratio, ≥1 s duration; gaps
>500 ms are PRESERVED as gaps and disclosed (`excessiveGaps`,
`longestGapMs`) — never reconstructed. Failed/cancelled recordings
produce NO sequence; the caller's previous reference is untouched.

## Playback (`ghostSequencePlayer.ts`)

Elapsed-TIME based (not frame counts): any render frame rate reproduces
the same animation. Controls: play/pause/resume/stop/restart/seek;
loop for explicit preview only; playback completes and stops (play
restarts from the beginning). A render-stall guard caps each update's
advance at 500 ms so a frozen clock cannot teleport the animation.
**Interpolation**: linear blending between adjacent frames only when
≤500 ms apart; across LONGER recorded gaps the playback pose is
**UNAVAILABLE (null)** — the ghost hides for that interval and missing
movement is never reconstructed or held; no extrapolation before the
first or beyond the last recorded frame (boundary frames held);
interpolated frames are flagged `isInterpolated` and their angles are
visual-only.
The patient is never required to match the ghost's timing or range;
playback does NOT advance with the patient's movement (phase
synchronisation is a documented future option, not implemented).

## Alignment (`animatedGhost.ts`)

The playback frame passes through the EXACT static-ghost pipeline
(`ghostOverlay.ts`): torso-relative normalisation with the sequence's
capture dimensions → re-anchor to the live torso → the single shared
video→canvas transform with mirroring once. Identical math ⇒ the
animated ghost cannot drift from the patient. Unreliable live torso
anchors (shoulders/hips below the visibility threshold) hide the ghost
IMMEDIATELY. Recorded frames are never modified.

## Static ghost compatibility

The static `ReferencePoseRecord` and its pipeline are untouched. A
failed animated-sequence load (`GhostSequencePlayer.isLoaded ===
false`) allows the static ghost as fallback. No migration; animated
references never replace static ones automatically.

## Safety

Unreliable measurements suppressed immediately; stale measurements
never displayed; ghost hidden on unreliable live anchors; approval
never inherited (each sequence starts unapproved, patient-reported
only); baseline/prescribed target are inputs and never modified by
playback; no movement-correctness scores or recovery percentages; pain-
stop session state remains terminal (the player is UI-driven and
respects the session lifecycle via the frontend). The reference frame
angle is presented as an observed value distinct from the patient's
measured angle.

## Backend contract (implemented — Member 3)

- Collection/document: `users/{uid}/movementSequence/current` storing
  `MovementReferenceSequence` v1 + `serverCreatedAt` (see
  `docs/movement-sequence-backend.md` for the full API).
- Worst-case payload (300 frames × 33 landmarks) is ≈445 kB under
  Firestore storage-size accounting — inside the 1 MiB document limit,
  with the `frames` array exempted from single-field indexes and a
  conservative client-side guard (`MAX_SEQUENCE_DOC_BYTES = 900 kB`).
- Validation on read: `version` check, frame ordering, timestamp
  integrity (the player rejects invalid sequences) plus full
  client-side validation on save and load.
- Access controls: owner-only rules, `approved == true` required on
  write, patientId must equal the signed-in uid.
- Replacement/deletion semantics mirror the static reference
  (replace-on-confirm; deletion via the atomic bundle removes both).

## Frontend integration (for Abigail — after validation)

Recording: instantiate `MovementSequenceRecorder` on the reference
screen, `start()` on the patient's action, feed per loop callback with
`setDimensions()`, poll `checkTimeout()` on a 500 ms timer, `finish()`
on stop (or `cancel()`); show `quality` as the progress/result panel;
confirmation dialog then `withSequenceApproval()` + Yonghee's save.
Playback: `GhostSequencePlayer(sequence)`; render per frame via
`computeAnimatedGhostPoints(sequence, player.state.currentFrame,
landmarks, …)` + `drawGhostSkeleton`; Play/Pause/Restart buttons;
`player.update(performance.now())` each tick; hide the ghost when the
result is null; static fallback when a sequence fails to load.
Cleanup: player is stateless per mount; reset the recorder.
Recommended patient experience: minimal controls — "Watch your
reference" (preview, looping) and the animated ghost during the guided
session; no speed controls in v1.

## Frontend integration requirements (all wired in the product)

These behaviours are wired in the integrated product (CameraScreen /
ReferenceSetup); they remain the contract to preserve in any future
change:

1. **Session pause pauses playback**: when the session pauses (pain
   check-in, stop condition), the frontend calls `player.pause()`.
   Playback does not observe the session state by itself.
2. **Pain-stop is terminal**: on a pain-stop, playback stops with no
   automatic resume; tracking recovery never restarts the session or
   playback.
3. **Tracking-loss hides the ghost**: `computeAnimatedGhostPoints`
   returns null → nothing is rendered. This is automatic (engine-side)
   as long as the render loop checks the null result every frame.
4. **Complete camera freeze**: the loop emits no observations; the
   draw loop only draws on fresh observations so the ghost's last
   frame never lingers.
5. **Explicit preview vs session playback**: preview (looping, on the
   reference screen) and the guided session's animated ghost are
   SEPARATE player instances; a preview never auto-starts in an
   exercise session.
6. **Anchor smoothing**: the SMOOTHED live landmarks (the same
   `LandmarkSmoother` output used for the live skeleton) are passed to
   `computeAnimatedGhostPoints`; measurements stay raw.

## Approval and replacement workflow

- New/replacement sequences ALWAYS start unapproved; approval is
  patient-reported only (no verification mechanism exists — and none
  is claimed).
- Preview-before-adoption: an unapproved recording MAY be previewed
  for review (the sandbox and player support it); it must NOT become
  the active exercise reference until the patient confirms approval.
- Failed/cancelled replacement → previous valid reference preserved
  (engine guarantee).
- The static `ReferencePoseRecord` remains the fallback: if an
  animated sequence fails validation on load, use the approved static
  reference.
- The reference's exerciseId and shoulderSide MUST match the active
  session before use (the frontend checks; the player validates the
  record's shape, not the session match).
- Baseline and prescribed target are inputs, never modified.

## Known limitations

- Interpolation is linear (chord, not arc) — visually fine at 20 Hz
  sampling; slow arcs may show slight flattening mid-segment.
- The 500 ms interpolation/hold threshold is an engineering parameter.
- Phase synchronisation (following the patient's pace) is NOT
  implemented — recorded-time playback only, per the v1 scope.
- Real-camera verification: qualitative only so far; systematic
  validation deferred (see below).

## Automated verification vs real-camera verification

- **Automated:** the recording, playback and alignment modules carry
  36+ dedicated unit tests (lifecycle/limits/quality, timestamp safety,
  playback lifecycle/seek/loop/variable-FR/interpolation/no-extrapolation/
  gap-holding, alignment incl. canvas≠video, mirroring, unreliable-anchor
  hiding, immutability, untrusted-record validation), plus the atomic
  bundle rules/e2e suites covering persistence. TypeScript strict clean.
- **Real-camera:** the integrated upload → analyse → preview → save →
  session-ghost flow is functional in the product; the recording path
  used in production is the UPLOADED-VIDEO pipeline (seek-based
  sampling). Systematic real-camera validation of recording usability,
  playback smoothness and alignment quality is deferred future work —
  no quantitative claims are made.

## Manual testing procedure (sandbox; for systematic validation if performed)

1. Start camera → live skeleton (smoothed) visible.
2. Start Reference Recording → perform ONE slow comfortable abduction
   (~4 s) → Stop. Expect: completed, ~60–100 valid frames, 0 gaps,
   quality green.
3. Preview Recorded Movement → the ghost animates your recorded
   movement (dashed), looping; move around — it stays anchored to your
   torso; step out of frame — it hides; return — it reappears.
4. Ghost mode → static (first frame) → compare; → off.
5. Cancel a recording mid-way → previous sequence preserved.
6. Cover the camera during recording → timeout fires (~15 s) → failed,
   previous preserved.
7. Record quality checks: a too-short (<1 s) recording fails; a
   recording with tracking loss shows gaps in the quality panel.
