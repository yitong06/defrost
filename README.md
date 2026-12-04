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

The following describes our intended integrated experience. Individual components are at different stages of implementation and validation.

| Feature | What it offers |
| --- | --- |
| AI-powered movement tracking | Live pose estimation, skeleton visualisation, estimated shoulder angles and tracking confidence. |
| Follow Yourself 2.0 | A personalised animated ghost of the patient's previously recorded movement. |
| Safety and pain monitoring | Pain recording, tracking-loss handling, pause and stop controls. |
| Personal progress | Historical angle trends, activity consistency, pain diary and daily activity monitoring. |
| Recovery Passport | An optional summary of recorded rehabilitation activity for the patient or physiotherapist. |

### Follow Yourself 2.0

Instead of relying solely on a generic demonstration, patients can record and follow their own movement reference.

The movement engine and backend support recording, previewing, patient-reported professional approval, persistent storage, animated playback, replacement and static-reference fallback. The ghost is aligned to the live torso and reproduces recorded landmarks rather than generating predicted movements.

Baseline, current measured angle and professionally prescribed target are kept separate. Patients should never force themselves to match the ghost's timing or range.

### Guided Rehabilitation Experience — In Development

Our target interface brings together three complementary layers:

1. A small, professionally approved exercise demonstration video in the top-left corner.
2. The patient's live camera feed with skeleton and estimated shoulder angle tracking.
3. A personalised animated ghost overlaid on the live camera feed.

Simple English voice prompts are also a priority addition, using browser speech synthesis for positioning, tracking and session guidance. These enhancements are informed by our target user's feedback and remain subject to integration and testing.

### Personal Progress & Recovery Passport

Session summaries and pain diary entries support historical mobility trends, activity consistency, baseline and latest measurements, observed changes and reported stop conditions. The Recovery Passport presents these observations for optional sharing, without interpreting them as clinical recovery outcomes.

## Intended User Journey

1. Position the camera for the supported shoulder exercise.
2. Record and preview a personalised movement reference.
3. Confirm reported professional approval and save the reference.
4. Begin a guided session with live tracking and the animated ghost.
5. Pause or stop when necessary.
6. Record pain and daily activity difficulties.
7. Review progress and optionally share the Recovery Passport.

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

Verified development milestone — 4 December 2026:

| Verification | Result |
| --- | --- |
| Automated regression tests | 424 passed |
| Firestore security rules tests | 16 passed |
| Firebase cloud smoke tests | 7 passed |
| TypeScript checks | Passed |
| Production build | Passed |
| Production dependency audit | 0 reported vulnerabilities at verification |

Cloud smoke testing verified storage, retrieval, replacement and deletion of animated movement references, including a synthetic sequence containing **300 frames and 9,900 landmarks**. Firestore security rules and the movement-sequence indexing exemption have been deployed to the team project.

These results are a dated engineering milestone, not a live CI badge or evidence of clinical effectiveness. Development dependency audit findings remain outstanding.

### Run Tests

```bash
npx vitest run --exclude "**/firestore.rules.test.ts" --exclude "**/smoke.movement-sequence.manual.test.ts"
npx tsc --noEmit
```

For security rules tests, start the Firestore emulator (Firebase CLI and compatible Java required):

```bash
firebase emulators:start --only firestore --project demo-defrost
```

In a separate terminal:

```bash
npx vitest run src/services/__tests__/firestore.rules.test.ts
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

## 🚀 Development Roadmap

| Milestone | Status as of 4 December 2026 |
| --- | --- |
| Movement engine and animated ghost engine | Implemented; real-camera validation ongoing |
| Firebase backend, security rules and indexes | Implemented, tested and merged |
| Frontend integration | In progress |
| Exercise demonstration and English voice guidance | Priority additions |
| Initial target-user interview | Completed |
| Integrated patient usability testing | Pending |
| Final public deployment | Pending |

Further enhancements, subject to time and validation: repetition counting, body alignment and compensation observations, and enhanced movement analytics.

Our priority is a reliable, complete experience for the initial supported exercise before expanding scope.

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
