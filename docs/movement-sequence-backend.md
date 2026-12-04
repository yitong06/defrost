# Animated Reference Persistence — Backend Integration (Member 3)

For **Yi Tong (Member 1)** and **Abigail (Member 2)**. Follow Yourself 2.0
storage lives in `src/services/movementSequence.ts`. Nothing else in the app
should touch `users/{uid}/movementSequence/current` directly.

## Storage model

- One document: `users/{uid}/movementSequence/current` — the ACTIVE animated
  movement reference (`MovementReferenceSequence` version 1 + a server-side
  `serverCreatedAt` timestamp).
- Owner-only access, enforced by Firestore rules; `patientId` must equal the
  signed-in uid. The document ID is pinned to `current`.
- The `frames` array is **exempted from single-field indexes**
  (`firestore.indexes.json`) — it is never queried and would otherwise
  duplicate ~445 kB into the index.
- Worst-case payload (300 frames × 33 landmarks) is ≈445 kB under Firestore
  storage-size accounting — comfortably inside the 1 MiB document limit. A
  conservative client-side guard (`MAX_SEQUENCE_DOC_BYTES = 900 kB`) refuses
  anything larger before it reaches Firestore.
- The static reference, sessions, pain diary, analytics and Recovery Passport
  are UNCHANGED. The static ghost remains the fallback whenever an animated
  sequence is missing or invalid.

## API

```ts
isValidMovementSequence(seq: MovementReferenceSequence | null | undefined): boolean
isApprovedSequence(seq: MovementReferenceSequence): boolean
estimateSequenceDocBytes(seq: MovementReferenceSequence): number
saveMovementSequence(seq: MovementReferenceSequence): Promise<void>
getActiveMovementSequence(): Promise<MovementReferenceSequence | null>
deleteMovementSequence(): Promise<void>
```

All Firestore access awaits anonymous authentication first.

- `saveMovementSequence` **throws** (and writes nothing) when the sequence is
  invalid, UNapproved, owned by a different patient, or oversized. The
  previous active reference is preserved on every refusal.
- `getActiveMovementSequence` returns `null` when no document exists or the
  stored document is corrupt/tampered → **render the static ghost instead**.
  It THROWS on real Firebase failures (permission-denied, network) so the
  caller can distinguish "missing data" from "access problem".
- `deleteMovementSequence` removes the active sequence (privacy).

## Preview-before-save workflow (Abigail — recording screen)

1. Record with `MovementSequenceRecorder` (Yi Tong's engine). Failed/cancelled
   recordings produce no sequence — nothing to save, previous reference
   untouched.
2. Preview the UNAPPROVED sequence in LOCAL MEMORY:
   `new GhostSequencePlayer(sequence)` renders it. **Do not call any save
   function yet** — `saveMovementSequence` rejects unapproved sequences.
3. On the patient's explicit confirmation, apply approval:
   `withSequenceApproval(sequence, { approved: true, note? })` (returns a new
   sequence; approval is never inherited from the previous reference).
4. Then save: `await saveMovementSequence(approvedSequence)`.
5. On save failure, show an error and keep the previous active reference.

## Session playback (Abigail — camera screen)

```ts
const seq = await getActiveMovementSequence();
if (seq) {
  const player = new GhostSequencePlayer(seq);
  // render via computeAnimatedGhostPoints + drawGhostSkeleton per frame
} else {
  // fall back to the approved STATIC reference (ReferencePoseRecord)
}
```

Wrap the load in try/catch: a thrown error means Firebase trouble (retry /
offline message); `null` means "no valid animated reference" (silent static
fallback — not an error state).

## Error handling summary

| Situation | `getActiveMovementSequence` | UI behaviour |
|---|---|---|
| No reference recorded / deleted | `null` | static ghost |
| Stored document corrupt | `null` | static ghost |
| Permission / network failure | throws | error state, retry |

| Situation | `saveMovementSequence` | UI behaviour |
|---|---|---|
| Unapproved | throws "not approved" | stay in preview flow |
| Invalid / wrong owner / oversized | throws | error, previous reference kept |
| Success | resolves | confirmation, new reference active |

## Limits & known limitations

- Validation on save AND load reuses `GhostSequencePlayer.validate` (full
  per-frame/per-landmark checks) plus storage-time checks: patientId, exact
  33 landmarks per frame, 20–300 frames, angle ranges 0–360, durationMs
  consistency.
- Firestore rules cannot loop over array elements; they validate frame count,
  sampled frame structure (first/last frame, first/last landmark per sampled
  frame), ownership, approval and scalar ranges. Full validation is
  client-side on both save and load — defence in depth.
- Approval must be explicit on every save (`approved == true` enforced in the
  rules); unapproved sequences stay in local memory for preview only.
