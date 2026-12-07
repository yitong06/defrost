# Reference-Save Failure — Diagnostic Procedure (Member 3)

**Branch:** `diag/reference-save-failure` (from main `0f496d3`). Diagnostic
logging only — no persistence, rules or validation changes.

## Where the error was being suppressed

`ReferenceSetup.tsx` `handleSave()` catch → generic "check your internet
connection" message; the underlying error (most likely a **Firestore rules
denial inside the batch commit** — these return **HTTP 200** and reject via
the WebChannel response, which is why the Network tab shows 200s and the
response bodies are opaque protocol data) was never surfaced.

## What the diagnostics log (dev-only, sanitised)

`src/services/saveDiagnostics.ts`:
- `logSaveAttempt` — which save branch runs: static-only vs animated,
  frame count, landmark count, byte estimate, target/baseline metadata,
  static field names.
- `logSaveFailure` — error **code** (e.g. `permission-denied`),
  sanitised/truncated message, failing operation, payload SHAPE (field
  names/counts/types only).

**Privacy:** no landmarks, no health values, no tokens, no identifiers.
Strings are logged as `string[length]` only. Production builds log nothing
(`import.meta.env.DEV` gate).

## Reproducing the failure

1. **Run the dev build** (diagnostics only exist in dev):
   ```powershell
   git checkout diag/reference-save-failure
   npm.cmd install
   npm.cmd run dev
   ```
2. Open the app, sign in as a guest (or any account).
3. Upload the reference video exactly as Abigail does → review → Save.
4. When the generic error appears, check the **browser console** for:
   - `[reference-save] attempt saveReferenceBundle {hasSequence, approved,
     frameCount, …}` — which branch is failing.
   - `[reference-save] attempt batch staged {mode, …}` — the batch shape.
   - `[reference-save] FAILED batch.commit (reference bundle) {code:
     'permission-denied', message: …}` — **the actual cause**. The message
     names the DENIED RULE PATH (e.g. `false for 'create' @
     L…, …users/xxx/movementSequence/current`), which pinpoints the exact
     rules line.
5. If NO `FAILED` entry appears, the rejection is client-side — the
   console then shows which pre-batch validation threw (the
   `ReferenceBundleError` code appears in the `handleSave` failure log).

## Known candidates the log will discriminate (from static analysis)

All checks that COULD reject the batch, verified against the frontend flow:

| Candidate | Status |
|---|---|
| Sentinel field mismatch (serverCreatedAt vs rules) | rules use `isServerCreatedAtSentinel` for both docs — consistent |
| 20-frame floor vs frontend | sub-20-frame sequences become null (static-only) — handled |
| Landmark shape (extra MediaPipe fields) | detectForVideo emits x/y/z/visibility only — expected OK |
| Approval gate (sequence must be approved) | only approved sequences reach the write — expected OK |
| Patient/uid mismatch | patientId captured via ensureSignedIn at analysis — expected OK |
| Size guard | dev log prints `sequenceBytesEstimate` — compare vs 900 kB |
| **Rules denial inside batch.commit** | **prime suspect** — surfaces only via the new FAILED log; production rules may differ from the local `firestore.rules` (deploy drift) |
| Doc-size/field limits on the REAL payload | frame/landmark counts + byte estimate in the attempt log |

**Key hypothesis to test first:** the deployed production ruleset differs
from the repository's `firestore.rules` (deploy drift — e.g. an older
movementSequence block, or a missing `update` allowance for a pre-existing
`current` document). The logged denial path will confirm or refute this
immediately. Compare with:

```powershell
# Fetch the DEPLOYED ruleset:
npx.cmd firebase firestore:rules:get  # (or Console → Firestore → Rules)
# and diff against the repo's firestore.rules.
```

## Report back

Paste the console's `[reference-save]` entries (they are sanitised — safe
to share) and, if `permission-denied`, the rule path + line from the
message. That identifies the root cause definitively before any fix.
