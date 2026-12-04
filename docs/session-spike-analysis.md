# Session Measurement Spike Investigation (Member 1) — findings, no production change

Investigation of whether isolated measurement spikes can inflate
`SessionSummary.maxMeasuredAngleDeg`. Requested by the team;
**no production code was changed** — this document presents findings and
a proposal for Yonghee's agreement.

## Current definition

`maxMeasuredAngleDeg` = the maximum of every recorded observation's
smoothed angle (5-frame moving average), where "recorded" means the
visibility gate passed and the session was running.

## Analysis

Mitigations already in place:

1. **Visibility gate**: only frames where all three required landmarks
   exceed 0.5 visibility contribute.
2. **5-frame moving-average smoothing**: a *single-frame* landmark spike
   cannot reach the max alone — the smoothed value rises by roughly
   spike/5. A +20° single-frame spike lifts the displayed angle by only
   ~4°.
3. **Smoother reset on tracking loss** prevents pre-loss values leaking
   into recovery.

Remaining spike paths (genuine, though narrow):

1. **Sustained multi-frame noise** (2–5 consecutive unstable frames that
   still pass the visibility gate) can raise the smoothed value
   substantially — e.g. 3 consecutive +20° noisy frames lift the
   average by up to +12° for a few samples.
2. **Systematic bias at certain poses** (e.g. arm crossing the torso
   line) produces a *plausible but wrong* angle that passes all gates —
   indistinguishable from a genuine reach without additional evidence.
3. **A real momentary overshoot** is a legitimate measurement by
   current definition — the max is intentionally "best observed reach".

## Proposed definition (for discussion — NOT implemented)

Add an OPTIONAL, additive field to `SessionSummary`:

```
stableMaxMeasuredAngleDeg: number | null
```

defined as: an angle qualifies as the stable maximum only when it (or a
value within a small tolerance, e.g. 2°) is observed in at least **3
consecutive valid observations**. Raw observations are retained and
`maxMeasuredAngleDeg` keeps its current definition — nothing is
discarded, both values are reported, and historical comparability of
the existing field is untouched.

**These parameters (3 consecutive observations, 2° tolerance) are
EXPERIMENTAL ENGINEERING VALUES, not clinically derived figures.** They
require real-device validation before being relied upon.

**Known limitation — frame-count thresholds are device-dependent:** "3
consecutive observations" means different durations on different
devices: at 30 processed FPS it is ~100 ms, but on a slower phone
running 10 FPS it is ~300 ms. A time-based window (e.g. "observed
within 250 ms") would be device-independent but adds clock assumptions.
If the team adopts the field, decide explicitly which basis to use and
record it in the field's documentation.

Pros: honest peak validation, cheap (~15 lines in the aggregator),
additive to the Firestore document, no change to any existing consumer
(Yonghee's passport reads `maxMeasuredAngleDeg` today and can adopt the
stable field when he chooses).

Cons: a new field for Yonghee to map; slightly longer summary semantics
to document.

## Evidence plan

The diagnostics page's per-frame CSV export + the goniometer worksheet
provide the data to decide: if recorded sessions show single-frame or
short-burst spikes near the max, the stable field is worth adding; if
measurements are clean, skip it (the 5-frame average is already
sufficient).

**Decision needed from Yonghee (and Abigail for display):** adopt the
additive `stableMaxMeasuredAngleDeg` field, or keep the single
definition. Until agreed, no change.
