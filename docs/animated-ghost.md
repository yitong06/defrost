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

## Proposed backend contract (for Yonghee — decision his)

- New collection/document, e.g. `users/{uid}/movementSequence/current`
  storing `MovementReferenceSequence` (versioned; v1 as defined).
- **Payload size (SYNTHETIC-FIXTURE JSON measurement, honestly
  labelled):** a 5 s sequence at 20 Hz (100 frames, 33 landmarks)
  serialises to **≈150 kB of JSON** (≈450 kB at the 300-frame/15 s
  recording cap). **Important distinction: this is JSON string size,
  NOT the actual Firestore document size.** Firestore's storage-size
  accounting (firebase.google.com/docs/firestore/storage-size) adds
  per-field and per-index-entry overhead (map/array entries, UTF-8
  field names, index entries for indexed fields), so the stored size
  of the same payload is LARGER than the raw JSON — by how much
  depends on the document layout and his index configuration. The
  1 MB document limit (firebase.google.com/docs/firestore/quotas)
  therefore cannot be guaranteed fit from JSON measurements alone:
  **Yonghee must verify the actual stored size** (the console shows
  document sizes) against his indexes before adopting. Options if
  tighter is needed: upper-body-only landmarks (11–16, 23–24 → 8 of
  33; ≈37 kB JSON per 5 s), a binary blob in Firebase Storage (then
  only a pointer + metadata in Firestore), or excluding the frames
  array from indexes.
- Validation on read: `version` check, frame ordering, timestamp
  integrity (the player already rejects invalid sequences).
- Access controls: same owner-only rules as the static reference;
  landmark sequences are sensitive movement data.
- Replacement/deletion semantics mirror the static reference
  (replace-on-confirm, no archive in the MVP).
- **No schema/rule changes were made by me — this is a proposal.**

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

## MANDATORY frontend integration requirements (Abigail)

These behaviours REQUIRE frontend wiring — they are NOT yet verified
anywhere (no frontend integration exists):

1. **Session pause pauses playback**: when the session pauses (pain
   check-in, stop condition), the frontend MUST call
   `player.pause()`. Playback does not observe the session state by
   itself.
2. **Pain-stop is terminal**: on a pain-stop, stop playback and do
   not offer automatic resume; tracking recovery must never restart
   the session or playback.
3. **Tracking-loss hides the ghost**: `computeAnimatedGhostPoints`
   returns null → render nothing. This IS automatic (engine-side)
   but only if her render loop checks the null result every frame.
4. **Complete camera freeze**: the loop emits no observations; the
   ghost's last frame must not linger — her draw loop should only
   draw on fresh observations (or clear on a timeout).
5. **Explicit preview vs session playback**: preview (looping, on the
   reference screen) and the guided session's animated ghost are
   SEPARATE player instances; a preview must never auto-start in an
   exercise session.
6. **Anchor smoothing**: pass the SMOOTHED live landmarks (the same
   `LandmarkSmoother` output used for the live skeleton) to
   `computeAnimatedGhostPoints` — raw anchors shake (see the sandbox).
   Measurements stay raw.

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
- Real-camera verification pending (see below).

## Automated verification vs real-camera verification

- **Automated: 359/359 unit tests passing** (323 preserved + 36 new:
  recording lifecycle/limits/quality, timestamp safety, playback
  lifecycle/seek/loop/variable-FR/interpolation/no-extrapolation/gap-
  holding, alignment incl. canvas≠video, mirroring, unreliable-anchor
  hiding, immutability, untrusted-record validation). TypeScript
  strict clean; production build
  unchanged (animated modules absent from the patient bundle).
- **Real-camera: NOTHING performed yet** — recording usability,
  playback smoothness, alignment quality and static fallback are all
  pending manual verification on `sandbox/animated-ghost.html`.

## Manual testing procedure (when ready)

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
