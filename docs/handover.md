# Movement Engine Handover — Member 1 → Members 2 & 3

Status: **code-complete, unit-tested (131/131), integrated into `main`.**
Manual browser, smartphone and goniometer verification remain pending.

## For Abigail (Member 2 — frontend)

Your `feature/frontend-setup` branch is based on `74d81a5`, **before**
the reliability fixes in PR #4. Before integrating the engine:

1. `git merge main` (or rebase onto main) into your branch. There are no
   textual conflicts — you haven't modified `src/movement/` — but your
   branch will otherwise carry the OLD engine (pre coordinate fix, pre
   pause-count). Also run `npm install` (package-lock changed).
2. Read `docs/movement-engine.md` — especially **"Camera screen layout
   contract"** and **"Frontend lifecycle"**. The two non-negotiables:
   the canvas must match the video's visible area (native aspect ratio,
   backing store = display × devicePixelRatio) and `mirrored: true` for
   the front camera.
3. Wiring (`src/movement/index.ts` exports everything):

```tsx
const engine = new MovementEngine({ patientId, shoulderSide, prescribedTargetDeg });
const agg = new SessionAggregator();
// onObservation: drawSkeleton(...) then computeGhostPoints(...) +
// drawGhostSkeleton(...); agg.record(obs); readouts via
// buildMovementComparison(obs.angle, reference, obs.tracking);
```

4. **Session end (exact recipe, including sessions ending while paused):**

```ts
const summary = agg.summarise(Date.now());
if (summary) {
  // The aggregator's pauseCount comes from running observations. If the
  // session ends while PAUSED, no observation carries the final pause —
  // the engine's getter is authoritative. Always override with it:
  summary.pauseCount = engine.pauseCount;
  await saveSessionSummary(summary); // Yonghee's function
}
```

   Call `agg.markStoppedEarly()` when the stop condition fires, before
   `summarise()`. `summarise()` returns null for an empty session —
   persist nothing in that case.
5. **Stop-condition integration:** your `PainCheckIn` already captures
   `stopConditionReported`. Wire that to `engine.pause()` immediately
   (your `Pause.tsx` screen), and `markStoppedEarly()` before
   summarising if the session is abandoned.
6. Your `DataApi` mock returns `PainEntry` — that pairs naturally with
   Yonghee's `savePainDiaryEntry`. For sessions, the summary from
   `agg.summarise()` maps onto his `saveSessionSummary`.
7. `sandbox/cv-test.html` is a working reference implementation of the
   full camera loop (kept on main deliberately) — copy patterns from
   it, not code into the patient UI.
8. Keep the engine out of React render: instantiate once per screen
   mount, call `teardownCameraSession(loop, pose, camera)` on unmount.

## For Yonghee (Member 3 — backend)

Your `feat/firebase-backend` `ReferencePoseRecord` mirrors an older
shape. Three changes needed before merging:

1. **Import the shared type** from `src/movement/types` instead of the
   local mirror in `records.ts`, and add three fields:
   `videoWidth`, `videoHeight` (capture-time video dimensions —
   required for aspect-correct ghost rendering after reload) and
   `referenceAngleDeg` (the measured angle of the reference pose —
   required for the comparison display after reload).
2. **`landmarks` semantics:** stored RAW (MediaPipe normalised
   coordinates) + capture dimensions. Torso-relative normalisation is
   computed at render time by the ghost overlay — never pre-apply it
   before storage. (Update the comment in `records.ts` that says
   "torso-relative, normalised".)
3. **Session summary:** `SessionAggregator.summarise()` produces all
   your `SessionSummaryRecord` fields plus one additive field,
   `validFrameRatio` (valid frames / processed frames — a tracking
   quality signal; safe to ignore or store). `pauseCount` in the
   summary comes from the engine's state machine via observations; the
   session screen ALSO overrides `summary.pauseCount` with
   `engine.pauseCount` (the authoritative getter) before saving, so a
   session that ends while paused is counted correctly.
   `summarise()` returns null for empty sessions — do not persist those.

`serialiseReference` / `parseReference` (with corruption rejection) are
available if useful behind `saveReferencePose`/`getActiveReference`.

## Outstanding manual verification (all members)

- [ ] Browser: camera access, skeleton tracking, ghost alignment
      (move around frame; resize window), angle readouts (arm
      down ≈0°, horizontal ≈90°, overhead ≈180°).
- [ ] Smartphone (HTTPS): repeat browser checks + mirroring +
      orientation change + sustained-session performance.
- [ ] Goniometer accuracy testing: camera-estimated angle vs
      goniometer, multiple measurements, documented conditions and
      error sources. **Not started — 5 December deadline.**
- [ ] After integration: real-device run of the full
      record → exercise → ghost → session-summary flow.
