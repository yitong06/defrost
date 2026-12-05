# Standard exercise demonstration video

Place the approved demonstration clip here as `standard-exercise.mp4`.

Requirements:
- Short (15-30 s), landscape, showing the standard shoulder exercise
  performed correctly, ideally by the physiotherapist who prescribes it.
- Small file (< 10 MB) — it plays alongside the live camera feed.
- No audio needed; the session has its own voice guidance.

Until the clip exists, the session screen detects the missing file and
hides the demo player (no broken video element is shown).

The player is `src/components/DemoVideoPlayer.tsx`; the URL constant is
`DEFAULT_DEMO_VIDEO` in `src/screens/CameraScreen.tsx`.

The personalised ghost guide is the primary follow-along aid; this video
is the reminder of HOW to perform the movement (user interview finding).