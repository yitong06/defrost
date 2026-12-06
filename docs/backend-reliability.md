# Backend Reliability — Failed-Write Recovery & Timestamp Policy (Member 3)

For **Abigail (Member 2)**. Two changes on `fix/backend-reliability`:
bounded in-memory write recovery and a consistent event-time policy. All new
API surface is on the `DataApi` interface.

## 1. Save outcomes (the screens' contract)

`savePainEntry` and `saveSessionSummary` now RETURN an outcome instead of
`void`:

```ts
type SaveOutcome =
  | { status: 'saved'; recordId: string }
  | { status: 'pending'; recordId: string; attempts: number }
  | { status: 'failed'; recordId: string; reason: string; permanent: boolean };
```

**The existing `catch(() => {})` handlers in CameraScreen and
PostSessionCheckIn must not keep silently swallowing failures.** Minimal
integration (status banner on the post-session screen):

```ts
const outcome = await dataApi.saveSessionSummary(entry);
if (outcome.status === 'saved') setSaveState('saved');
else if (outcome.status === 'pending') setSaveState('pending'); // retrying automatically
else setSaveState('failed'); // outcome.reason is patient-friendly — show it
```

Recommended states: **saving → pending ("Retrying…") → saved / failed**.
A `pending` outcome resolves automatically (bounded retries with backoff) —
and the FINAL outcome is delivered through the queue's subscription, not
just the one-time return value:

```ts
import { createFirebaseDataApi } from '../services/firebaseDataApi';
// Exposed via the adapter module — subscribe once, update the banner:
// (integration hook for Abigail; see writeQueue.subscribeToOutcomes)
```

`subscribeToOutcomes(listener)` fires with every write's terminal
`SaveOutcome` (saved/failed), including ones whose `enqueue()` already
returned `pending`. Notifications for a PREVIOUS identity are never
delivered after logout or account switching. Do not claim end-to-end
recovery until the screens consume these outcomes — the backend never
reports a failed write as saved.

### Failure model (what the patient should be told)

| Outcome | Meaning | UI |
|---|---|---|
| `saved` | Confirmed by the server (or an identical record already exists) | "Saved" |
| `pending` | Transient network failure; retrying (max 3, backoff) | "Saving — retrying…" |
| `failed` + `permanent` | Permission/validation/conflict — no retry | Show `reason` |

## 2. Recovery semantics — honest limitations

- **In-memory only.** Nothing survives a page refresh or browser close — no
  localStorage, no persistent IndexedDB. Health data is deliberately kept
  out of unprotected persistent storage (same-origin IndexedDB does not
  isolate patients on shared browsers or protect against XSS).
- **What IS covered:** transient in-session network blips — the queue
  retries with backoff while the app is open.
- **What is NOT covered:** losing connectivity and then closing the browser
  before the write resolves. The write is LOST — but it was reported as
  `pending`/`failed`, never silently discarded as "saved".
- **Stable record IDs:** sessions write under their own `sessionId`; diary
  entries under a capture-time UUID — a retry lands on the same document
  (idempotent), so retries never duplicate records.
- **Ambiguous commits:** if a write error does not prove failure (the SDK
  may have accepted it), the queue checks the server: an identical existing
  record (server timestamps excluded) → `saved`; a conflicting payload →
  `failed` (conflict), never overwritten (history is immutable).
- **Identity binding:** every queued write is bound to the UID that created
  it; retries recheck the current identity. Guest→account upgrade (same
  UID) keeps pending writes replaying to the same subtree. Logout or
  account switching stops retries and PURGES the previous identity's
  payloads from memory — no cross-account replay, no cross-account failure
  details.
- The queue never resubmits an operation already awaiting server
  acknowledgement, and concurrent flushes are single-flight.

## 3. Event-time policy (history that never lies about "when")

Diary entries now carry `clientTimestamp` (epoch ms, captured at check-in —
the `PainEntry.timestamp` the screens already send is finally persisted).
Ordering everywhere uses:

```ts
resolveEventTime({ startedAt?, clientTimestamp?, serverTimestamp }): {
  ms: number | null;             // null = unknown, NEVER Date.now()
  source: 'event' | 'server' | 'unknown';
  pendingServerAck: boolean;     // server timestamp still pending
}
```

- **Event time first** (session `startedAt` / diary `clientTimestamp`) —
  the patient-history time, so a write acknowledged a day later still shows
  its original date.
- **Confirmed server timestamp** is the legacy fallback (old documents).
- **Pending/missing both** → `unknown`: `SessionSummaryEntry.timestamp` and
  diary entries get `timestampUnknown: true` and sort LAST — never "just
  now" (the old `Date.now()` fallback is gone).
- Legacy documents (no `clientTimestamp`) keep working via their server
  timestamps.
- **Unknown timestamps** map to `timestamp: 0` + `timestampUnknown: true` —
  never a `MAX_SAFE_INTEGER` sentinel — and both adapters sort unknown
  entries LAST via the shared `sortUnknownLast` comparator (direction
  independent). Screens should render `timestampUnknown` entries as "time
  unknown" instead of formatting `timestamp`.

## 4. Firestore rules

`painDiary` create now accepts an optional `clientTimestamp` (positive
number) — legacy documents without it still validate; updates remain
denied (immutability preserved). Emulator coverage added for both plus the
invalid-value rejection.

## 5. Frontend integration checklist

1. Replace the two `catch(() => {})` handlers with the outcome pattern (§1).
2. Render `timestampUnknown` entries as "time unknown" (they sort last).
3. Post-session banner states: saving/pending/saved/failed.
4. Optional: surface `pendingFor(uid)` count if the patient navigates away
   while a retry is in flight.
