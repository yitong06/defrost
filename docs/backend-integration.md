# Backend Integration — Firebase services (Member 3)

For **Yi Tong (Member 1)** and **Abigail (Member 2)**. Everything backend lives in
`src/services/`. No Firebase usage outside that folder.

## Files

| File | Purpose |
|---|---|
| `src/services/firebase.ts` | SDK init (single entry point) |
| `src/services/auth.ts` | Anonymous sign-in |
| `src/services/records.ts` | Firestore read/write functions |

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
- Session and diary documents are **append-only** — the rules reject updates
  and deletes, which protects the usage history.

## Function signatures

### Reference (Yi Tong's recording flow)

```ts
function saveReferencePose(pose: ReferencePoseRecord): Promise<void>
function getActiveReference(): Promise<ReferencePoseRecord | null>
```

`ReferencePoseRecord`:

```ts
{
  shoulderSide: 'left' | 'right';
  landmarks: Landmark[];        // torso-relative, normalised (no images)
  baselineAngle: number;        // initial recorded ability, degrees
  prescribedTargetDeg: number;  // HUMAN-ENTERED target, degrees
  reportedApproval: { approved: boolean; note?: string };
  recordedAt: number;           // epoch ms
}
```

Usage (after the engine validates a recorded pose **and** the patient confirms):

```ts
import { saveReferencePose, getActiveReference } from '../services/records';

await saveReferencePose({
  shoulderSide: 'right',
  landmarks: recordedLandmarks,
  baselineAngle: 78,          // measured at recording time
  prescribedTargetDeg: 110,   // entered from the physiotherapist's instruction
  reportedApproval: { approved: true, note: 'approved by Siti on 2 Dec' },
  recordedAt: Date.now(),
});

const reference = await getActiveReference(); // null before first recording
```

`saveReferencePose` **replaces** the active reference when called again — show a
confirmation dialog before calling it. There is no archive in the MVP; past
session documents keep their own baseline/target snapshots.

### Sessions (Abigail's camera screen)

The movement engine aggregates observations locally during the session. Write
**one summary document** when the session ends or is stopped — never per frame
or per camera tick:

```ts
function saveSessionSummary(summary: SessionSummaryRecord): Promise<string> // returns doc id
function getSessionHistory(maxCount?: number): Promise<(SessionSummaryRecord & { serverTimestamp: Timestamp | null })[]>
```

`SessionSummaryRecord`:

```ts
{
  sessionId: string;
  shoulderSide: 'left' | 'right';
  maxMeasuredAngleDeg: number | null; // best reach this session (null if tracking never succeeded)
  baselineAngle: number;              // snapshot at session time
  prescribedTargetDeg: number;        // snapshot of the human-entered target
  pauseCount: number;                 // how many times tracking paused
  wasStoppedEarly: boolean;           // stop condition / concerning pain
  startedAt: number;                  // epoch ms
  endedAt: number;                    // epoch ms
  durationSec: number;
}
```

Usage:

```ts
import { saveSessionSummary } from '../services/records';

const docId = await saveSessionSummary({
  sessionId: engine.sessionId,
  shoulderSide: 'right',
  maxMeasuredAngleDeg: engine.maxAngle,
  baselineAngle: reference.baselineAngle,
  prescribedTargetDeg: reference.prescribedTargetDeg,
  pauseCount: engine.pauseCount,
  wasStoppedEarly: engine.stoppedEarly,
  startedAt: engine.startedAt,
  endedAt: Date.now(),
  durationSec: Math.round((Date.now() - engine.startedAt) / 1000),
});
```

### Pain diary + daily activities (Abigail)

```ts
function savePainDiaryEntry(entry: PainDiaryEntry): Promise<string> // returns doc id
function getPainDiaryHistory(maxCount?: number): Promise<(PainDiaryEntry & { serverTimestamp: Timestamp | null })[]>
```

`PainDiaryEntry`:

```ts
{
  painBefore: number | null;         // 0–10 self-report
  painAfter: number | null;          // 0–10 self-report
  activities: Record<string, boolean>; // e.g. { combingHair: true, dressing: false }
  note?: string;
}
```

All history functions return documents **newest-first** with a
`serverTimestamp` (Firestore server time — used for trends and proof of usage).

## Firestore collections

```
users/{uid}
├── reference/current      — one active ReferencePoseRecord (replaceable)
├── sessions/{autoId}      — one SessionSummaryRecord per completed session
└── painDiary/{autoId}     — one PainDiaryEntry per diary save
```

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

## Untested / pending

- All functions are untested until the shared Vite app exists and
  `npm install firebase` runs in the shared `package.json`.
- End-to-end write tests pending security-rules deployment
  (`firebase deploy --only firestore:rules`).
