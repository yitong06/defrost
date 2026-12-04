// Member 3 (Yonghee) — DEVELOPMENT-ONLY Firestore storage smoke test.
//
// This file is NOT part of the automated test suite: it is excluded from
// `vitest run` by filename tag (".manual.") and runs ONLY when executed
// explicitly against the developer's own Firebase project. It never appears
// in the production bundle (not imported anywhere in src/ app code).
//
// Purpose: end-to-end verification of movementSequence persistence against
// REAL Firestore:
//   save → load → verify → replace → verify unapproved rejection → delete.
//
// Safety: every record lives under a FRESHLY created anonymous identity's
// users/{uid} subtree. Existing patient records are never read or written
// (the security rules would deny cross-UID access anyway). The temporary
// identity is deleted in cleanup (best-effort; anonymous accounts with no
// data cost nothing).
//
// Run (PowerShell, from the repo root, dev server not required):
//   npx.cmd tsx scripts/smoke-movement-sequence.manual.ts
// (tsx: npm.cmd install -D tsx  — or use npx.cmd tsx without installing.)
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  signInAnonymously,
  deleteUser,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { readFileSync } from 'node:fs';

// Load .env (Vite's import.meta.env is unavailable outside the app build).
function loadEnv(): Record<string, string> {
  const raw = readFileSync('.env', 'utf8');
  const env: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const match = /^VITE_([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) env[`VITE_${match[1]}`] = match[2];
  }
  return env;
}

const env = loadEnv();
for (const key of [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
]) {
  if (!env[key]) {
    console.error(`[smoke] Missing ${key} in .env — aborting before touching Firebase.`);
    process.exit(1);
  }
}

// Inject the .env values into process.env before the app modules read them.
Object.assign(process.env, env);

const app = initializeApp({
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
});

// The service imports './firebase', which calls initializeApp itself; a
// second initializeApp with the same config returns the SAME app, so auth/db
// below and inside the service share one instance.
const auth = getAuth(app);
const db = getFirestore(app);

import {
  saveMovementSequence,
  getActiveMovementSequence,
  deleteMovementSequence,
  estimateSequenceDocBytes,
} from '../src/services/movementSequence';
import type { MovementReferenceSequence, Landmark } from '../src/movement/types';

// ---------------------------------------------------------------------------
// Synthetic data — the worst case: 300 frames × 33 landmarks, approved.
// ---------------------------------------------------------------------------

function makeLandmark(i: number, j: number): Landmark {
  return {
    x: 0.1 + ((i * 7 + j * 3) % 80) / 100,
    y: 0.2 + ((i * 5 + j * 11) % 70) / 100,
    z: ((i + j) % 10) / 50 - 0.1,
    visibility: 0.85 + ((i + j) % 15) / 100,
  };
}

function makeSequence(uid: string, seed: number): MovementReferenceSequence {
  const frames = Array.from({ length: 300 }, (_, i) => ({
    elapsedMs: i * 50,
    landmarks: Array.from({ length: 33 }, (_, j) => makeLandmark(i + seed, j)),
    angleDeg: 70 + ((i * 3 + seed) % 25),
  }));
  return {
    version: 1,
    patientId: uid,
    exerciseId: 'smoke-test-abduction',
    shoulderSide: 'right',
    recordedAt: Date.parse('2026-12-04T10:00:00Z'),
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 299 * 50,
    frames,
    maxAngleDeg: 94,
    baselineAngle: 70,
    prescribedTargetDeg: 110,
    reportedApproval: { approved: true, note: 'smoke-test synthetic approval' },
  };
}

// ---------------------------------------------------------------------------
// Tiny assertion helpers (this is a manual script, not a vitest suite).
// ---------------------------------------------------------------------------

let failures = 0;
function check(label: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.error(`  ✗ ${label} ${detail}`);
  }
}

async function main(): Promise<void> {
  console.log('[smoke] Signing in a FRESH anonymous identity…');
  const cred = await signInAnonymously(auth);
  const user: User = cred.user;
  const uid = user.uid;
  console.log(`[smoke] Test identity uid: ${uid} (isolated users/${uid}/ subtree)`);

  const first = makeSequence(uid, 0);
  const bytes = estimateSequenceDocBytes(first);
  console.log(`[smoke] Estimated document size: ${bytes.toLocaleString()} bytes (~${(bytes / 1024).toFixed(0)} kB)`);
  check('estimate under 1 MiB document limit', bytes < 1_048_576, `${bytes} bytes`);

  try {
    console.log('[smoke] 1. Saving the approved 300-frame sequence…');
    await saveMovementSequence(first);
    check('save succeeded', true);

    console.log('[smoke] 2. Retrieving the active sequence…');
    const loaded = await getActiveMovementSequence();
    check('retrieved non-null', loaded !== null);
    if (loaded) {
      check('frame count is 300', loaded.frames.length === 300, `${loaded.frames.length}`);
      check('landmark count per frame is 33', loaded.frames.every((f) => f.landmarks.length === 33));
      check('patientId matches the test identity', loaded.patientId === uid);
      check('durationMs round-trips', loaded.durationMs === first.durationMs, `${loaded.durationMs}`);
      check('maxAngleDeg round-trips', loaded.maxAngleDeg === first.maxAngleDeg);
      const firstFrame = loaded.frames[0];
      const origFirst = first.frames[0];
      check(
        'landmark values round-trip',
        firstFrame !== undefined &&
          origFirst !== undefined &&
          firstFrame.landmarks.length === origFirst.landmarks.length &&
          firstFrame.landmarks.every((l, j) => {
            const o = origFirst.landmarks[j];
            return o !== undefined && l.x === o.x && l.y === o.y && l.z === o.z && l.visibility === o.visibility;
          }),
      );
      check('serverCreatedAt sentinel not exposed', (loaded as { serverCreatedAt?: unknown }).serverCreatedAt === undefined);
    }

    console.log('[smoke] 3. Replacing with a second valid sequence…');
    const second = makeSequence(uid, 500); // different synthetic values
    await saveMovementSequence(second);
    const reloaded = await getActiveMovementSequence();
    check('replacement retrieved non-null', reloaded !== null);
    check(
      'replacement is the NEW sequence',
      reloaded !== null &&
        reloaded.frames[299] !== undefined &&
        second.frames[299] !== undefined &&
        reloaded.frames[299]?.landmarks[0]?.x === second.frames[299]?.landmarks[0]?.x,
    );

    console.log('[smoke] 4. Attempting an UNapproved replacement…');
    const unapproved: MovementReferenceSequence = {
      ...makeSequence(uid, 900),
      reportedApproval: { approved: false },
    };
    let rejected = false;
    try {
      await saveMovementSequence(unapproved);
    } catch (err) {
      rejected = err instanceof Error && /not approved/i.test(err.message);
    }
    check('unapproved save rejected with the expected error', rejected);
    const afterReject = await getActiveMovementSequence();
    check(
      'previous reference unchanged after rejection',
      afterReject !== null &&
        afterReject.frames[299] !== undefined &&
        second.frames[299] !== undefined &&
        afterReject.frames[299]?.landmarks[0]?.x === second.frames[299]?.landmarks[0]?.x,
    );

    console.log('[smoke] 5. Deleting the active sequence…');
    await deleteMovementSequence();
    const afterDelete = await getActiveMovementSequence();
    check('retrieval returns null after deletion', afterDelete === null);
  } finally {
    // Cleanup: data already deleted above; best-effort identity removal.
    try {
      await deleteDocByPath(uid);
      console.log('[smoke] Cleanup: movementSequence document removed (if any remained).');
    } catch {
      // Document already deleted in step 5 — nothing to do.
    }
    try {
      await deleteUser(user);
      console.log('[smoke] Cleanup: temporary anonymous identity deleted.');
    } catch (err) {
      console.warn(
        '[smoke] Cleanup: could not delete the anonymous identity (this is ' +
          'harmless — it has no data; you can ignore it).',
        err instanceof Error ? err.message : err,
      );
    }
    await deleteApp(app);
  }

  console.log(failures === 0 ? '[smoke] ALL CHECKS PASSED' : `[smoke] ${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

async function deleteDocByPath(uid: string): Promise<void> {
  const { deleteDoc, doc } = await import('firebase/firestore');
  await deleteDoc(doc(db, 'users', uid, 'movementSequence', 'current'));
}

void main().catch((err: unknown) => {
  console.error('[smoke] Unexpected failure:', err);
  process.exitCode = 1;
});
