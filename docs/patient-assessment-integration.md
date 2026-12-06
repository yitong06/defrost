# Patient Assessment & Atomic Reference Persistence — Integration (Member 3)

For **Abigail (Member 2)** and **Yi Tong (Member 1)**. New backend capabilities
on `feat/patient-assessment`: independent per-exercise assessments, atomic
reference bundle persistence, and daily-activity persistence. All new methods
are on the `DataApi` interface (`src/types/ui.ts`) — no direct service imports
needed in screens.

## 1. Patient assessments (NEW)

One document per `(exerciseId, shoulderSide)` at
`users/{uid}/assessments/{exerciseId}:{shoulderSide}`.

```ts
interface PatientAssessment {
  exerciseId: string;
  shoulderSide: 'left' | 'right';
  baselineAngleDeg: number | null;   // null until established
  establishedAt: number | null;      // epoch ms, alongside the baseline
  prescribedTargetDeg: number | null; // null = none advised (HUMAN-ENTERED)
  updatedAt: number;
}

// DataApi additions (also on the mock adapter):
getAssessment(exerciseId: string, shoulderSide: 'left' | 'right'): Promise<PatientAssessment | null>
establishBaseline(exerciseId: string, shoulderSide: 'left' | 'right', measuredAngleDeg: number): Promise<PatientAssessment>
setPrescribedTarget(exerciseId: string, shoulderSide: 'left' | 'right', targetDeg: number | null): Promise<PatientAssessment>
deleteAssessment(exerciseId: string, shoulderSide: 'left' | 'right'): Promise<void>
```

**Semantics the frontend must respect:**

- `establishBaseline` is **idempotent and transaction-safe**: the FIRST
  confirmed measurement wins; later calls return the existing baseline
  unchanged. Call it ONCE, after a session qualifies.
- **Qualification gate** (call this before offering establishment):
  ```ts
  import { canEstablishBaseline } from '../services/assessment';
  canEstablishBaseline(summary) // true only when: maxMeasuredAngleDeg != null,
                                // validFrameRatio >= 0.6, !wasStoppedEarly
  ```
  Never establish from a demonstration, a video's first frame, an empty
  session, a stopped-early session or unreliable tracking.
- Only `shoulder-movement` supports angle assessments (`SUPPORTED_ANGLE_EXERCISES`).
  Pendulum swing sessions still record normally — just no angle baseline/target
  (the service rejects them with `unsupported-angle-exercise`).
- `setPrescribedTarget(deg | null)` sets or clears the target independently
  of the baseline; null means "no target advised" — render it as such, never
  as 0°.
- Baselines are NEVER overwritten; reference replacement and deletion never
  touch assessments.
- Historical reference angles were NOT migrated: a null assessment means
  "not established", not zero.

## 2. Session snapshots (NEW optional fields)

`SessionSummaryEntry` gains **optional** `exerciseId`,
`assessedBaselineDeg` and `assessedTargetDeg` (null = unavailable). The
camera screen should, at session start:

1. Read the assessment for the session's exercise+side.
2. Pass the snapshots on the summary: `assessedBaselineDeg: assessment?.baselineAngleDeg ?? null`,
   `assessedTargetDeg: assessment?.prescribedTargetDeg ?? null`,
   `exerciseId: 'shoulder-movement'` (or the active exercise).
3. **Target-reached guidance**: guard on `target != null` (and `> 0`), NOT
   just `> 0` — a null target must never trigger guidance. The legacy
   `prescribedTargetDeg: 0` sentinel continues to flow to the engine.

Legacy sessions (no new fields) remain valid and readable; analytics treats
their identity as unknown and never mixes it into identified histories.

## 3. Atomic reference bundle (NEW)

```ts
interface ReferenceBundle {
  exerciseId: string;               // explicit identity (static records have none)
  shoulderSide: 'left' | 'right';
  static: ReferencePoseRecord;      // must match the identity
  sequence: MovementReferenceSequence | null; // null = DELIBERATE static-only
}

// DataApi additions:
saveReferenceBundle(bundle: ReferenceBundle): Promise<void>
deleteReferenceBundle(): Promise<void>
```

- `saveReferenceBundle` validates everything FIRST (ownership, approval,
  sides, exercise match, sequence validity incl. the 300-frame cap and the
  size guard), then commits static + sequence (or static + sequence-DELETION
  for `sequence: null`) in ONE Firestore batch. Failure preserves BOTH
  previous documents.
- **Critical distinction for the ReferenceSetup screen**: `sequence: null`
  means the patient explicitly chose static-only. If a sequence EXISTS but
  fails validation, `saveReferenceBundle` THROWS — it never silently saves
  static-only. The current screen's `saveReferencePose` + catch-and-continue
  flow should migrate to this single call; a rejected promise is a real
  failure to surface, not a downgrade.
- `deleteReferenceBundle` removes both reference documents in one batch;
  assessments survive.

## 4. Daily activities (FIXED — previously discarded)

`PainEntry` gains optional `activities?: Record<string, boolean>`. The
post-session check-in now passes its checkbox state, and both adapters
persist and return it. `PostSessionCheckIn.tsx` already wires this (one
line — coordinate if you're mid-edit on that screen).

## 5. Analytics / passport changes (consumers)

- `buildDailyAngleTrend(sessions, filter?)` — optional
  `{ exerciseId, shoulderSide }` filter; pass the active exercise to avoid
  mixing incompatible histories.
- `DailyAnglePoint.prescribedTargetDeg` is now `number | null` — charts must
  handle null (no target line) instead of 0.
- `PassportSummary.exerciseId` added; baseline/target render from the
  assessment snapshots when present, "not advised" when null. Legacy 0
  sentinels render as unavailable, never as confirmed 0° targets.
- `PassportSummary.angleValueSource` added: `'assessment'` (confirmed) or
  `'legacy-reference'` (a HISTORICAL reference-record value — the UI must
  label these as historical, never as confirmed physiotherapist-prescribed
  targets); null when no values are available.

## 6. Errors

`AssessmentError` and `ReferenceBundleError` carry machine-readable `code`s:
`unsupported-angle-exercise`, `invalid-angle`, `invalid-target`,
`invalid-identifier`, `identity-changed`; `identity-mismatch`,
`side-mismatch`, `exercise-mismatch`, `invalid-sequence`,
`unapproved-sequence`, `sequence-oversize`, `invalid-static-record`.
Messages are patient-friendly; `identity-changed` means "retry" (the sign-in
changed mid-save; nothing was written).

## 7. Frontend integration points (required for end-to-end)

1. **CameraScreen**: assessment snapshot at session start (§2) + the
   baseline-establishment offer after a qualifying session (§1 gate) +
   `target != null` guidance guard.
2. **ReferenceSetup**: migrate `handleSave` to `saveReferenceBundle` (§3) —
   distinguish static-only choice from animated failure explicitly.
3. **My progress / Share with physio**: pass the exercise filter and render
   null targets as "none advised".
4. **PostSessionCheckIn**: already wired (§4) — verify on device.

None of the above is claimed as end-to-end until these call sites adopt the
new APIs; the backend and rules are covered by unit + emulator tests.
