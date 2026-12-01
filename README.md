# DeFrost

**Unfreeze your potential.**

DeFrost is an AI-powered personalised frozen shoulder rehabilitation companion.
It uses a smartphone camera and browser-based pose estimation (MediaPipe) to
observe, estimate and record shoulder movements at home, and compares them with
a personalised, professionally approved movement reference ("Follow Yourself").

The physiotherapist remains responsible for exercise prescriptions, treatment
decisions and target adjustments. DeFrost does not provide medical advice or
diagnoses, and movement measurements are labelled as estimates only.

## Status

- **Hackathon:** ILMU Hackathon, 1–7 December 2026
- **First deployment deadline:** 2 December 2026
- **Essential features deadline:** 5 December 2026

## Team

| Member | Area | Responsibility |
|---|---|---|
| Yi Tong | Computer Vision & Movement Analysis | MediaPipe, angles, visibility checks, ghost overlay, accuracy testing |
| Abigail | Frontend & UI/UX | Mobile interface, camera screen, pain diary, dashboard |
| Yonghee | Backend & Analytics | Firebase, session records, reference storage, summary, deployment |

## Planned technology

- React + Vite + TypeScript, Tailwind CSS (mobile-first, responsive)
- Google MediaPipe Tasks Vision (Pose Landmarker, on-device)
- HTML Canvas for live skeleton and ghost overlay
- Firebase Auth / Firestore / Hosting

See `docs/` for the movement engine interfaces and integration contracts.

## Safety principles

- Never encourage the patient to force a movement to match the reference.
- Prescribed targets change only on professional instruction.
- Monitoring pauses when landmark tracking quality is insufficient.
- No raw camera footage is uploaded or stored.
