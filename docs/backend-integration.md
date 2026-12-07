# Backend Integration — Firebase services (Member 3)

For **Yi Tong (Member 1)** and **Abigail (Member 2)**. Everything backend lives in
`src/services/`. No Firebase usage outside that folder.

## Files

| File | Purpose |
|---|---|
| `src/services/firebase.ts` | SDK init (single entry point) |
| `src/services/auth.ts` | Anonymous + permanent account auth (see `docs/account-auth-integration.md`) |
| `src/services/records.ts` | Sessions and pain diary persistence |
| `src/services/writeQueue.ts` | Bounded write recovery + save outcomes (see `docs/backend-reliability.md`) |
| `src/services/movementSequence.ts` | Animated sequence persistence (see `docs/movement-sequence-backend.md`) |
| `src/services/referencePersistence.ts` | Atomic reference bundle (static + sequence, see `docs/patient-assessment-integration.md`) |
| `src/services/assessment.ts` | Per-exercise assessments (see `docs/patient-assessment-integration.md`) |
| `src/services/analytics.ts` | Progress analytics |
| `src/services/passport.ts` | Recovery Passport summary |
| `src/services/standardExercises.ts` | Standard exercise registry loader |
| `src/services/firebaseDataApi.ts` | `DataApi` adapter tying the above to the UI |

## Initialization order (Abigail)

Call this once, at the top of app boot, before rendering any screen that needs
data:

```ts
import { ensureSignedIn } from '../services/auth';

const user = await ensureSignedIn(); // anonymous sign-in, resolves with the user
// user.uid is the patientId used implicitly by every records function
```

If `ensureSignedIn()` rejects, show a retry message — nothing else in the app
will work until sign-in succeeds.

## Data ownership & privacy

- Every record is stored under `users/{uid}/…` — automatically scoped to the
  signed-in patient. Firestore rules enforce this server-side.
- **No raw camera frames, images or video are ever stored.** Only numeric
  landmarks, angles, scores and timestamps.
- `prescribedTargetDeg` is **human-entered** (professional instruction, keyed in
  by the patient). No code derives it from performance.
- Session and diary documents are **append-only** — the rules reject updates,
  protecting the usage history (owner-initiated privacy deletion is allowed).

## Function signatures

### Reference (Yi Tong's recording flow)

The reference is saved through the **atomic reference bundle**
(`src/services/referencePersistence.ts`, described in
`docs/patient-assessment-integration.md`):

```ts
saveReferenceBundle(bundle: ReferenceBundle): Promise<void>   // static + sequence in ONE batch
deleteReferenceBundle(): Promise<void>                        // both documents in ONE batch
getActiveReference(): Promise<ReferencePoseRecord | null>     // null when none exists; THROWS on Firebase errors
```

`ReferencePoseRecord` now carries `videoWidth`/`videoHeight` (capture
dimensions, needed for aspect-correct ghost rendering) and
`referenceAngleDeg` (measured angle of the reference pose), and
`landmarks` are stored RAW (MediaPipe normalised coordinates) —
torso-relative normalisation happens at render time. The full shape is
defined in `src/movement/types.ts`.

Usage (after the analysis pipeline validates the pose **and** the patient
confirms approval):

```ts
await dataApi.saveReferenceBundle({
  exerciseId: 'shoulder-movement',
  shoulderSide: 'right',
  static: approvedRecord,
  sequence: approvedSequence ?? null, // null = deliberate static-only
});
```

A failed validation or rejected batch preserves BOTH previous documents
(all-or-nothing). Show a real error on rejection — never a silent
downgrade to static-only.

### Sessions (Abigail's camera screen)

The movement engine aggregates observations locally during the session. Write
**one summary document** when the session ends or is stopped — never per frame
or per camera tick. `saveSessionSummary` returns a `SaveOutcome`
(`saved | pending | failed`) rather than `void` — see
`docs/backend-reliability.md` for the outcome pattern and write queue:

```ts
saveSessionSummary(summary: SessionSummaryEntry): Promise<SaveOutcome>
savePainEntry(entry: PainEntry): Promise<SaveOutcome>
subscribeToSaveOutcomes(listener: (outcome: SaveOutcome) => void): () => void
```

`SessionSummaryEntry` (via the `DataApi` interface, `src/types/ui.ts`):

```ts
{
  sessionId: string;
  timestamp: number;                 // epoch ms capture time
  shoulderSide: 'left' | 'right';
  maxMeasuredAngleDeg: number | null; // best reach this session (null if angle not supported/never tracked)
  baselineAngle: number;              // snapshot at session time
  prescribedTargetDeg: number;        // snapshot of the human-entered target
  pauseCount: number;                 // engine-authoritative pause count
  wasStoppedEarly: boolean;           // stop condition / concerning pain
  startedAt: number;                  // epoch ms (dual-clock contract)
  endedAt: number;                    // epoch ms
  durationSec: number;
  validFrameRatio: number | null;
  exerciseId?: string;                // per-exercise identity (analytics scoping)
  assessedBaselineDeg?: number | null; // assessment snapshots
  assessedTargetDeg?: number | null;
}
```

Usage (through the screen's `dataApi`):

```ts
const outcome = await dataApi.saveSessionSummary(entry);
if (outcome.status !== 'saved') { /* surface pending/failed honestly */ }
```

### Pain diary + daily activities (Abigail)

```ts
savePainEntry(entry: PainEntry): Promise<SaveOutcome>
```

`PainEntry` (via the `DataApi` interface):

```ts
{
  timestamp: number;                 // epoch ms, captured at check-in (persisted as clientTimestamp)
  painBefore: number | null;         // 0–10 self-report
  painAfter: number | null;          // 0–10 self-report
  activities: Record<string, boolean>; // e.g. { combingHair: true, dressing: false }
  stopConditionReported: boolean;    // explicitly patient-answered
  note?: string;
  entryId?: string;                  // preserve across manual retries (idempotent)
}
```

History functions return documents **newest-first**; event time (the
patient's own check-in time) is preferred over server time — see the
event-time policy in `docs/backend-reliability.md`.

## Firestore collections

```
users/{uid}
├── reference/current           — one active ReferencePoseRecord (replaceable)
├── movementSequence/current    — one active animated MovementReferenceSequence
├── assessments/{exerciseId}:{side} — per-exercise baseline/target records
├── sessions/{autoId}           — one SessionSummaryRecord per completed session
└── painDiary/{autoId}          — one diary entry per check-in
```

Session and diary documents are append-only (updates denied by rules);
the reference documents are replaceable/deletable by their owner.

## Error handling

Every function throws `Error("Not signed in — call ensureSignedIn() first.")`
if called before authentication. Firestore rejections surface as
`permission-denied` if the rules reject a write (e.g. invalid field values) —
treat these as bugs to report, not something to retry.

## Deployed configuration

- Firebase project: `defrost-919d0` (Spark plan)
- Auth: **Anonymous** enabled
- Firestore region: `asia-southeast1`
- Config lives in `.env` (never committed); template in `.env.example`

## Deployment

Deploy the website and Firestore rules/indexes with the Firebase CLI
(JDK 11+ required for emulators):

```bash
npm ci
npm run build
npx firebase deploy --only hosting,firestore:rules,firestore:indexes --project defrost-919d0
```

Hosting serves `dist/` with SPA rewrites (see `firebase.json`). The
Firestore region is `asia-southeast1`; config lives in `.env` (never
committed; template in `.env.example`).

## Verification status

All service surfaces are covered by unit tests and, for the rules and
atomic bundle paths, by emulator suites (`firestore.rules.test.ts`,
`referenceBundle.rules.test.ts`, `assessment.emulator.test.ts`,
`e2e.session-persistence.emulator.test.ts`,
`e2e.reference-bundle.emulator.test.ts` — the latter opt-in via
`AUTH_EMULATOR=1`). Cloud smoke tests run explicitly against the team
project.
