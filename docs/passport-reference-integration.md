# Passport & Reference Integrity — Coordination Notes (Member 3)

Fixes merged via PR #20 (stop-condition accuracy, reference retrieval
error propagation, scoped shoulder side). This document records the
semantics and the coordination points that landed with them.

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

ShareWithPhysio renders the tri-state honestly — `null` as "No check-in
yet", explicit `true`/`false` as "Yes"/"No" — so a missing response is
never displayed as an answered "No".

## 2. Reference retrieval errors (landed)

`DataApi.getActiveReference` no longer swallows Firebase errors into
`null`. It returns `null` **only** when the reference document does not
exist, and **propagates** permission/network errors.

App.tsx handles the rejection with a retry state
(`referenceLoadFailed`) instead of silently clearing the reference.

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
