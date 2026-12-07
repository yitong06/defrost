<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/defrost-logo-dark-v2.png">
    <source media="(prefers-color-scheme: light)" srcset="public/defrost-logo.png">
    <img src="public/defrost-logo.png" alt="DeFrost — Unfreeze your potential" width="520" />
  </picture>

  <p><em>Follow your own progress, at your own pace.</em></p>

  <img src="https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/MediaPipe-0097A7" alt="MediaPipe" />
  <img src="https://img.shields.io/badge/Firebase-FFCA28?logo=firebase&logoColor=black" alt="Firebase" />

  <p><strong>ILMUcode: Jom Bina Hackathon 2026 · Team HackaHee</strong></p>
</div>

---

DeFrost is an AI-powered, personalised home rehabilitation companion for individuals with frozen shoulder. Using a device camera and browser-based computer vision, it helps patients observe their movements, follow personalised references and monitor progress between physiotherapy appointments.

## 💙 The Story Behind DeFrost

DeFrost was inspired by a team member's mother, who attends physiotherapy for frozen shoulder at approximately RM150 per visit, excluding transportation. Although physiotherapy has helped her, exercising independently at home remains challenging.

Our initial target-user interview identified five difficulties:

- Uncertainty about whether exercise positioning is correct.
- Uncertainty about continuing exercises when experiencing significant pain.
- Reliance on memory of instructions from previous physiotherapy appointments.
- Dependence on family members to visually assess improvements in shoulder mobility.
- A preference for video demonstrations and voice navigation.

DeFrost aims to bridge the gap between professional physiotherapy and independent home exercise, without replacing professional care.

## ✨ Core Features

| Feature | What it offers |
| --- | --- |
| AI-powered movement tracking | Live pose estimation, skeleton visualisation, estimated shoulder angles and tracking confidence. |
| Follow Yourself 2.0 | A personalised animated ghost of the patient's previously recorded movement. |
| Standard exercise library | Preloaded exercise demonstration video with a precomputed guided ghost, a left/right practice-shoulder selection, and automatic demonstration mirroring for the opposite shoulder. |
| Safety and pain monitoring | Pain recording, tracking-loss handling, pause and stop controls. |
| Personal progress | Historical angle trends, activity consistency, pain diary and daily activity monitoring. |
| Recovery Passport | An optional summary of recorded rehabilitation activity for the patient or physiotherapist. |

### Follow Yourself 2.0

Instead of relying solely on a generic demonstration, patients can record and follow their own movement reference.

The movement engine and backend support recording, previewing, patient-reported professional approval, persistent storage, animated playback, replacement and static-reference fallback. The ghost is aligned to the live torso and reproduces recorded landmarks rather than generating predicted movements.

Baseline, current measured angle and professionally prescribed target are kept separate. Patients should never force themselves to match the ghost's timing or range.

**Current limitations of reference switching and mirroring:**

- **Switching between a standard exercise and a personal reference is manual.** Choosing a standard exercise on the Exercises page sets it as the active reference; uploading a personal video replaces it (the personal reference always takes precedence). There is no one-tap toggle to flip between the two mid-journey — the patient re-selects via the Exercises page or My reference.
- **Personal reference video mirroring is a manual, display-only preference.** The patient toggles it at reference review (persisted per device); the saved landmarks, measurements and ghost data are never altered. Standard-exercise mirroring, by contrast, is automatic based on the chosen practice shoulder.
- The personal animated reference currently supports the shoulder-abduction movement (`shoulder-movement`); other movement types are future work.

### Guided Rehabilitation Experience

The integrated session experience brings together:

1. A standard exercise demonstration video when the patient has no personal reference yet — automatically mirrored when the patient practises on the shoulder opposite the one demonstrated, so the moving arm always appears on their working side. The patient chooses their practice shoulder (left/right) on the exercise card; the standard guided ghost follows the same orientation in memory.
2. The patient's live camera feed with skeleton and estimated shoulder angle tracking.
3. A personalised animated ghost overlaid on the live camera feed, with the static ghost as fallback. Personal reference playback includes an optional display-only mirror preference chosen by the patient at reference review; the saved landmarks, measurements and ghost data are never altered.

Simple English voice prompts use browser speech synthesis for positioning, tracking and session guidance. Repetition counting, body alignment observations and enhanced analytics are implemented at engine level and remain experimental pending real-camera validation.

### Personal Progress & Recovery Passport

Session summaries and pain diary entries support historical mobility trends, activity consistency, baseline and latest measurements, observed changes and reported stop conditions. The Recovery Passport presents these observations for optional sharing, without interpreting them as clinical recovery outcomes.

## Intended User Journey

1. Continue as a guest or create an account to keep progress across devices.
2. Choose a standard exercise from the library and select which shoulder to practise; the demonstration video and guided ghost adapt to that choice. Or upload a short phone video of your own movement to create a personalised reference.
3. Review the analysed reference, confirm reported professional approval and save it.
4. Begin a guided session with live tracking, the animated ghost and voice guidance.
5. Pause or stop when necessary; pain and stop conditions are recorded at check-in.
6. Review progress and optionally share the Recovery Passport.

## 🛠️ Technology Stack

| Technology | Purpose |
| --- | --- |
| React, TypeScript, Vite | Frontend and build tooling |
| Tailwind CSS | Mobile-first interface |
| Google MediaPipe Tasks Vision | On-device pose estimation |
| HTML Canvas | Skeleton and ghost rendering |
| Recharts | Progress visualisation |
| Firebase Authentication | Patient-specific identity |
| Cloud Firestore | Persistent records |
| Firebase Hosting | Website deployment |
| Vitest, Firebase Emulator Suite | Automated testing and security validation |

## System Architecture

```mermaid
flowchart TD
    A[Device camera] --> B[MediaPipe pose estimation]
    B --> C[Movement analysis]
    C --> D[Live skeleton and animated ghost]
    C --> E[Session summaries]
    F[Pain diary] --> G[Cloud Firestore]
    E --> G
    G --> H[Progress and Recovery Passport]
    G --> D
    I[Firebase Authentication] --> G
```

Camera footage is processed on-device. Numerical movement landmarks and rehabilitation records, rather than raw camera footage, are stored in Firestore.

### Firestore Data Structure

```text
users/{uid}/
├── reference/current
├── movementSequence/current
├── sessions/{sessionId}
└── painDiary/{entryId}
```

Owner-scoped security rules protect patient records. Animated movement sequences are validated before storage, and the `frames` field is exempted from Firestore indexing.

## ⚡ Getting Started

The deployed application is live at **https://defrost-919d0.web.app** (current build, includes all features described below). To run it locally or contribute:

**Prerequisites:** Node.js, npm, Git, a camera-enabled browser and a Firebase project with Anonymous Authentication and Cloud Firestore enabled.

```bash
git clone https://github.com/yitong06/defrost.git
cd defrost
npm ci
```

Copy `.env.example` to `.env` in the repository root:

```powershell
Copy-Item .env.example .env
```

On macOS/Linux, use `cp .env.example .env`.

Populate the six Firebase web configuration values:

```env
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

Find these under Firebase Console → Project Settings → General → Your Apps → SDK setup and configuration. The `.env` file is git-ignored. For a separate Firebase project, deploy the repository's Firestore rules and indexes to that project before testing.

```bash
npm run dev
```

Open the local URL displayed in the terminal. To generate a production build:

```bash
npm run build
```

The production output is generated in `dist/`. Windows PowerShell users with script execution restrictions can use `npm.cmd` and `npx.cmd` instead.

## 🧪 Testing & Validation

Verified development milestone — 8 December 2026:

| Verification | Result |
| --- | --- |
| Automated regression tests (default offline run) | 636 passed, 50 skipped (opt-in emulator/cloud suites); 1 suite-load failure — `firestore.rules.test.ts` requires the local Firestore emulator, which is not running in the default offline run (environment dependency, not a code defect; the suite passes with the emulator) |
| Reference-bundle rules + e2e emulator suites | 11 passed (opt-in, with emulators) |
| Firestore security rules tests | 18 passed (emulator) |
| Firebase cloud smoke tests | 7 passed (opt-in, team project) |
| TypeScript strict checks | Passed |
| Production build | Passed |
| Production dependency audit | 0 reported vulnerabilities at verification |

Cloud smoke testing verified storage, retrieval, replacement and deletion of animated movement references, including a synthetic sequence containing **300 frames and 9,900 landmarks**. The atomic reference bundle (static + animated sequence saved in one Firestore batch, all-or-nothing) is covered by batch-level rules tests and end-to-end adapter tests. Firestore security rules and the movement-sequence indexing exemption have been deployed to the team project.

These results are a dated engineering milestone, not a live CI badge or evidence of clinical effectiveness. Real-camera usability testing is limited to qualitative verification so far; systematic physical validation (goniometer accuracy comparison, repetition-count accuracy, smartphone conditions) is deferred future work. Development dependency audit findings remain outstanding.

**Resolved issue:** a reference save was reported failing in the team
production environment on 7 December 2026. Dev-only diagnostics
(`diag/reference-save-failure`) identified the root cause on 8 December:
the document-size estimator used Node's `Buffer.byteLength`, which does not
exist in browsers ("Buffer is not defined"), crashing every reference save
before any Firestore call. The fix replaces it with the browser-standard
`TextEncoder` (PR #22, merged); the live deployment contains the fix, and
reference saving works end to end. No Firestore rules, validation or
persistence behaviour changed.

### Verification levels

To keep claims honest, we distinguish five levels:

| Level | Meaning | Examples |
| --- | --- |
| Implemented | Code exists, typed, exported | All product features |
| Automated verification | Unit/rules/emulator tests on synthetic data | 636 passed offline; 50 skipped are opt-in emulator/cloud suites |
| Confirmed manual verification | Performed on a real camera | Initialisation, tracking, angle readouts, ghost alignment, jitter smoothing (qualitative, 4 Dec 2026) |
| Experimental | Implemented and unit-tested, deliberately isolated from the patient experience | Repetition counting, body alignment observations, stable peak, 3D pose (see `docs/movement-intelligence.md`) |
| Deferred physical accuracy validation | Not performed; no accuracy claims made | Goniometer angle comparison, Lite-vs-Full benchmark, smartphone condition matrix |

### Run Tests

```bash
npx vitest run --exclude "**/firestore.rules.test.ts" --exclude "**/smoke.movement-sequence.manual.test.ts"
npx tsc --noEmit
```

For security rules and emulator suites, start the emulators (Firebase CLI and a JDK 11+ required):

```bash
firebase emulators:start --only auth,firestore --project demo-defrost
```

In a separate terminal:

```bash
npx vitest run src/services/__tests__/firestore.rules.test.ts
AUTH_EMULATOR=1 npx vitest run src/services/__tests__/e2e.reference-bundle.emulator.test.ts
```

See [technical documentation](docs/) for further implementation and testing details. The cloud smoke suite is an explicit opt-in test against the team Firebase project; ordinary development should use local tests.

## 🛡️ Privacy & Safety

DeFrost is a monitoring companion, not a clinically validated medical device or substitute for professional physiotherapy.

- Movement measurements are estimates, not diagnoses.
- Exercise prescriptions and target adjustments remain with the treating professional.
- Professional approval is patient-reported, not independently verified by DeFrost.
- Patients should stop if experiencing sharp or significant pain and seek professional guidance when needed.
- Unreliable tracking should not produce misleading measurements.
- Raw camera footage is not uploaded or stored.
- Movement landmarks and rehabilitation records are sensitive personal data; real-user testing requires informed consent.
- Anonymous authentication is browser-dependent and does not guarantee account recovery after local browser data is cleared.
- Hackathon-terms compliance (including section 16.2 on participant data) has not been formally assessed or confirmed by the organisers; the safeguards above are the team's implementation, not an organiser endorsement.

## 🚀 Development Roadmap

| Milestone | Status as of 8 December 2026 |
| --- | --- |
| Movement engine, animated ghost and voice guidance | Implemented and integrated; systematic real-camera validation deferred |
| Firebase backend, security rules, indexes and write recovery | Implemented, tested and merged |
| Frontend integration (exercise policy, reference gates, save outcomes) | Implemented and merged |
| Exercise library with demonstration videos and practice-shoulder selection | Implemented and merged |
| Session, mobile and desktop layout refinements | Implemented |
| Initial target-user interview | Completed |
| Integrated patient usability testing | Pending |
| Public deployment | **Live**: https://defrost-919d0.web.app (deployed 7 December 2026, build matching this repository state) |

Deferred future work: physical accuracy validation against goniometer measurements, repetition counting and body alignment observations (implemented at engine level, experimental), and multilingual support.

Our priority is a reliable, complete experience for the initial supported exercise before expanding scope.

## 📚 Credits & Attribution

DeFrost builds on the following third-party work. Licence information is
taken from each package's published licence declaration; we do not claim
endorsement by any of these projects.

**Pose estimation (the AI core):**
- [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) v0.10
  (`@mediapipe/tasks-vision`, Apache-2.0) by the Google MediaPipe team —
  on-device pose estimation.
- [BlazePose GHUM](https://developers.google.com/mediapipe/solutions/vision/pose_landmarker)
  neural networks by Google Research — pretrained; we did not train,
  fine-tune or modify them. The model files are loaded at runtime from
  Google's public `storage.googleapis.com/mediapipe-models` hosting.

**Platform and libraries:**
- [Firebase](https://firebase.google.com) v11 (Apache-2.0) by Google —
  Authentication, Cloud Firestore and Hosting.
- [React](https://react.dev) v19 and React DOM (MIT) by Meta and the
  React community.
- [Recharts](https://recharts.org) v3 (MIT) — progress visualisation.
- [lucide-react](https://lucide.dev) v1 (ISC) — interface icons.
- [Tailwind CSS](https://tailwindcss.com) v3 (MIT) and PostCSS/Autoprefixer
  (MIT) — styling.
- [Vite](https://vite.dev) v5 (MIT) — build tooling; Vitest v2 (MIT) —
  automated testing; TypeScript v5 (Apache-2.0) by Microsoft.

**Research:**
- The visual landmark smoothing uses the One Euro Filter:
  Casiez, J., Roussel, N. and Vogel, D. (2012). "1€ Filter: A Simple
  Speed-based Low-pass Filter for Noisy Input in Interactive Systems."
  *Proceedings of the ACM CHI Conference on Human Factors in Computing
  Systems.* Our implementation was written from the published algorithm.

**Assets:**
- DeFrost logo and icons were created for this project by the team.
- The exercise demonstration video and landmark data in
  `public/exercises/` were recorded and prepared by the team.
- No custom web fonts are used; the interface uses the browser's system
  font stack.

**Acknowledgement:**
- Built for the **ILMUcode: Jom Bina Hackathon 2026** organised by
  ILMUcode.

## 👥 Meet Team HackaHee

| Member | Focus |
| --- | --- |
| Yi Tong | Computer vision, movement analysis, animated ghost engine and camera validation |
| Abigail | Frontend, UI/UX, guided rehabilitation workflow and integration |
| Yonghee | Firebase backend, security, analytics, Recovery Passport, deployment and user research |

Built for **ILMUcode: Jom Bina Hackathon 2026** — *Build Something Useful for Someone You Know.*

Development period: 1–7 December 2026.

---

<div align="center">
  <img src="public/defrost-icon.png" alt="DeFrost symbol" width="64" />
  <p><strong>Unfreeze your potential.</strong></p>
</div>
