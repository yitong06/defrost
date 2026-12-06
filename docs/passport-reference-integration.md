# Passport & Reference Integrity — Frontend Coordination Notes (Member 3)

Pre-submission patch on `fix/passport-reference-integrity` (from main `9589328`).
Three backend fixes; **two require Abigail's coordination before merging**.

## 1. Stop-condition accuracy (backend-only — one screen tweak recommended)

`PassportSummary.lastStopConditionReported` changed type:
**`boolean | null`** (was `boolean`).

- `true` / `false` — the **latest explicitly answered** stop condition,
  retrieved independently of the pain score (post-session check-ins count
  even though `painBefore` is null).
- `null` — **no stop-condition response has been recorded at all**.

**Verified (PainCheckIn.tsx:15-25, PostSessionCheckIn.tsx:35-41):** both
screens initialise `stopCondition` as `null` and gate submission on an
explicit Yes/No answer (`canContinue`/`canSubmit` require non-null). There
is **no default-false write path** — every stored `stopConditionReported`
is patient-answered, so a newer pre-session "No" is a genuine explicit
response and legitimately supersedes an older post-session "Yes". Data-shape
caveat: a hypothetical legacy document lacking the field (the type has been
required since introduction, so none should exist) is skipped by the
`!== undefined` retrieval check — conservative interpretation, never
treated as an answer.

**Screen change needed (ShareWithPhysio.tsx:142):** the current
`summary.lastStopConditionReported ? 'Yes' : 'No'` renders null as "No".
Recommended:

```tsx
value={
  summary.lastStopConditionReported === null ? 'No check-in yet'
  : summary.lastStopConditionReported ? 'Yes' : 'No'
}
```

Until this lands, null silently renders "No" — acceptable (never a false
"Yes"), but the distinction is worth one line.

## 2. Reference retrieval errors (COORDINATION REQUIRED BEFORE MERGE)

`DataApi.getActiveReference` no longer swallows Firebase errors into
`null`. It now returns `null` **only** when the reference document does not
exist, and **propagates** permission/network errors.

**App.tsx (line ~71) must handle the rejection explicitly:**

```tsx
void dataApi
  .getActiveReference()
  .then((saved) => {
    if (!cancelled && saved) setReference(saved);
  })
  .catch(() => {
    // Surface a retry state — do NOT silently clear the reference.
    setReferenceLoadFailed(true); // your state; show "Couldn't load your
    // reference — check your connection" with a Retry action.
  });
```

Without this change, a transient error is now an **unhandled promise
rejection** (better than silently losing the reference, but the retry state
is the intended UX). Merge order: Abigail's App.tsx change should land
first or in the same PR.

## 3. Scoped shoulder side (backend-only)

`PassportSummary.shoulderSide` now comes from the same scoped
(exercise+side) collection as the baseline, target and measurements —
never borrowed from unrelated sessions; "not recorded" when no compatible
records exist. No screen change needed.

## Tests

- Newer post-session stop-condition report (not ignored).
- Subsequent pre-session check-in (latest response semantics documented).
- Explicit false vs null (no response).
- No diary records.
- Mixed shoulder-side scoping (displayed side and baseline from the same
  scope; unrelated sessions excluded).
