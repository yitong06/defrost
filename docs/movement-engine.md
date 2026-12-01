# Movement Engine — Interfaces and Integration Contract (Member 1)

This document defines the proposed TypeScript interfaces and integration
contract for the computer vision / movement analysis modules. Abigail (Member 2)
consumes these from the React UI; Yonghee (Member 3) consumes the session and
reference structures for Firestore. These are proposals until the team agrees.

## Scope

The movement engine is framework-independent TypeScript: no React, no Firebase
imports. It lives under `src/movement/` and is exercised through a thin React
camera component provided jointly with Member 2.

## Proposed folder structure

```
src/
  movement/                 # Member 1 — pure TypeScript, no React/Firebase
    types.ts                # all interfaces below
    poseDetection.ts        # MediaPipe Pose Landmarker wrapper
    shoulderAngle.ts        # angle math (pure functions)
    landmarkVisibility.ts   # tracking quality checks
    referenceRecording.ts   # capture + validate static reference pose
    ghostOverlay.ts         # reference normalisation + overlay coordinates
    sessionObservation.ts   # start/pause/stop + observation records
    __tests__/              # Vitest unit tests (synthetic landmark data)
  components/               # Member 2 (Abigail)
  services/                 # Member 3 (Yonghee — Firebase)
```

## Core types

```ts
// Body landmarks -----------------------------------------------------------
export interface Landmark {
  x: number; // normalised [0,1], image coordinates
  y: number;
  z: number;
  visibility: number; // [0,1]
}

export type ShoulderSide = 'left' | 'right';

// MediaPipe landmark indices used by DeFrost
export const POSE_LANDMARKS = {
  leftShoulder: 11, rightShoulder: 13 - 2, // placeholder — see note below
} as const;

// Tracking quality ---------------------------------------------------------
export type TrackingStatus =
  | 'ok'
  | 'no-person'
  | 'landmarks-not-visible'
  | 'camera-error'
  | 'paused'
  | 'stopped';

export interface TrackingQuality {
  status: TrackingStatus;
  visibleLandmarks: boolean;   // required landmarks above threshold
  userMessage?: string;        // coordinated wording with Member 2
}

// Angle measurement --------------------------------------------------------
export interface AngleMeasurement {
  valueDeg: number | null;    // null when tracking insufficient
  isEstimate: true;           // always labelled an estimate
  timestamp: number;
}

// Reference pose -----------------------------------------------------------
export interface ReferencePose {
  patientId: string;
  shoulderSide: ShoulderSide;
  landmarks: Landmark[];      // normalised (torso-relative) coordinates
  baselineAngle: number;      // initial recorded ability
  prescribedTargetDeg: number;// set only on professional instruction
  reportedApproval: {
    approved: boolean;
    note?: string;            // patient-reported, not system-verified
  };
  recordedAt: number;
}

// Session observation ------------------------------------------------------
export type SessionStatus = 'idle' | 'running' | 'paused' | 'stopped';

export interface MovementObservation {
  sessionId: string;
  patientId: string;
  status: SessionStatus;
  angle: AngleMeasurement | null;
  tracking: TrackingQuality;
  targetAtSession: number;    // prescribed target used this session
  timestamp: number;
}
```

> Note: the MediaPipe landmark index constants above are illustrative. The real
> indices (shoulder, elbow, hip) will be defined exactly in `types.ts` on Day 1
> from the MediaPipe Pose documentation (11/12 shoulders, 13/14 elbows,
> 23/24 hips).

## Contract with Member 2 (Abigail)

- The engine exposes a small facade (e.g. `MovementEngine` class) with
  `start()`, `pause()`, `stop()`, `onFrame(update)` for UI binding.
- `TrackingQuality.userMessage` carries patient-facing wording; final strings
  are agreed with Abigail.
- Canvas rendering input: the engine emits live landmarks + (optional) ghost
  overlay points in normalised coordinates; the UI maps them to canvas size,
  including mirrored front-camera display.

## Contract with Member 3 (Yonghee)

- `MovementObservation` records are the unit stored per session tick.
- `ReferencePose` is the stored reference document. Re-recording replaces it
  only after confirmation; the old reference is kept until replaced.
- No raw camera frames, images or video leave the device.

## Angle method (summary)

Estimated shoulder abduction/flexion angle = angle between the
shoulder→elbow vector and the shoulder→hip vector, computed in 2D image
coordinates after visibility checks, with clamping before `acos` and a light
moving-average smoother. Full implementation notes live with the code.

## Testing

Unit tests (Vitest, synthetic landmarks) cover: known angles, invalid/missing
landmarks, low visibility, coordinate scaling, mirrored coordinates, reference
normalisation, paused/stopped states. Manual smartphone testing is reported
separately with honest pass/fail status.
