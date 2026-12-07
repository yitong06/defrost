# Backend Reliability — Failed-Write Recovery & Timestamp Policy (Member 3)

For **Abigail (Member 2)**. Bounded in-memory write recovery and a
consistent event-time policy (merged). All new API surface is on the
`DataApi` interface.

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

## 5. Auth generation & save-status subscription (NEW)

### subscribeToSaveOutcomes (DataApi)

```ts
subscribeToSaveOutcomes(listener: (outcome: SaveOutcome) => void): () => void
```

Identity-safe: notifications are delivered only while the subscribing
session's identity is current. Covers the full lifecycle: the one-time
`enqueue()` return, background retries, unresolved offline SDK writes that
eventually resolve, and honest unconfirmed states.

### Auth generation semantics

Pending operations survive **same-uid re-authentication** (including the
guest→account upgrade). They are invalidated — payloads purged, retries
stopped — on genuine identity boundaries: **logout**, **direct uid
change**, and **login following a logout** (even back to the same uid).
A save whose captured original uid changes mid-operation fails with a
typed identity error; nothing is silently re-attributed.

### Offline SDK-accepted writes

A `setDoc` promise that stays unresolved while offline is tracked (never
resubmitted); the public save returns `pending` so navigation is never
blocked, and the eventual terminal outcome arrives via
`subscribeToSaveOutcomes`. If the server cannot be reached to confirm an
ambiguous write, the state stays **unconfirmed pending** — never falsely
reported as saved or permanently failed.

### Manual diary retries (Abigail)

One LOGICAL check-in must preserve across retries: the **same `entryId`**
(new optional `PainEntry` field), the **same `clientTimestamp`**, and an
**identical payload** — a retry then lands on the same document.

### Relative-clock compatibility (heuristic)

The movement engine's monotonic `startedAt`/`endedAt` (performance.now
-derived, page-relative ms) are NOT epoch event times. Values before
2001-09-09 (`PLAUSIBLE_EPOCH_MS`, a compatibility heuristic, not
definitive validation) fall back to the confirmed server timestamp; else
unknown. The engine's dual-clock epoch contract has since landed
(epoch `startedAt`/`endedAt` persisted by CameraScreen); the heuristic
remains as a legacy-document fallback only.

## 6. Frontend integration checklist (all landed)

1. The `catch(() => {})` handlers use the outcome pattern (§1) with
   post-session pending/failed banners.
2. `timestampUnknown` entries render as "time unknown" (they sort last).
3. Post-session banner states: saving/pending/saved/failed.
4. Save-outcome subscriptions consume final outcomes of writes that
   returned `pending`.
5. Manual diary retries preserve entryId + clientTimestamp + payload (§5).
6. CameraScreen passes `exerciseId` on session summaries (per-exercise
   analytics scoping).
