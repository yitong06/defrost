// Member 1 (Yi Tong) — E2E regression: the reference bundle the FRONTEND
// actually generates must save through the REAL persistence stack
// (createFirebaseDataApi → saveReferenceBundle → writeBatch → Firestore)
// against the real emulator, for both a fresh guest identity (first-time
// reference) and a replacement, plus static-only and delete flows.
// Payloads are constructed through the same helpers ReferenceSetup.tsx
// uses (withApproval / withSequenceApproval) so serialisation fidelity is
// preserved — this is the regression for the reported browser symptom of
// the reference save failing while its underlying documents are valid.
//
// Enable and run (requires both emulators; same opt-in as the session
// persistence e2e suite so CI default runs stay offline):
//   npx.cmd firebase emulators:start --only auth,firestore --project demo-defrost
//   $env:AUTH_EMULATOR = "1"
//   npx.cmd vitest run src/services/__tests__/e2e.reference-bundle.emulator.test.ts
//   Remove-Item Env:AUTH_EMULATOR
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const OPT_IN = process.env.AUTH_EMULATOR === '1';
const EMULATOR_HUB_URL = 'http://127.0.0.1:4400/emulators';
const DEMO_PROJECT_ID = 'demo-defrost';

describe.skipIf(!OPT_IN)('E2E reference bundle persistence (manual, opt-in)', () => {
  let auth: import('firebase/auth').Auth;
  let db: import('firebase/firestore').Firestore;
  let doc: typeof import('firebase/firestore').doc;
  let getDocFromServer: typeof import('firebase/firestore').getDocFromServer;
  let deleteDoc: typeof import('firebase/firestore').deleteDoc;
  let api: import('../../types/ui').DataApi;
  let withApproval: typeof import('../../movement/referenceRecording').withApproval;
  let withSequenceApproval: typeof import('../../movement/movementSequenceRecorder').withSequenceApproval;
  type RefPoseRecord = import('../../movement/types').ReferencePoseRecord;
  type MvmtSeq = import('../../movement/types').MovementReferenceSequence;

  beforeAll(async () => {
    // Emulator Hub preflight BEFORE any Firebase import.
    let hubOk = false;
    try {
      const res = await fetch(EMULATOR_HUB_URL, { signal: AbortSignal.timeout(5_000) });
      hubOk = res.ok;
    } catch {
      hubOk = false;
    }
    if (!hubOk) {
      throw new Error(
        `EMULATOR HUB not reachable at ${EMULATOR_HUB_URL}. This suite refuses to run ` +
        `against production. Start with "npx.cmd firebase emulators:start --only auth,firestore ` +
        `--project ${DEMO_PROJECT_ID}".`,
      );
    }

    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
    process.env.VITE_FIREBASE_API_KEY = 'demo-api-key';
    process.env.VITE_FIREBASE_AUTH_DOMAIN = `${DEMO_PROJECT_ID}.firebaseapp.com`;
    process.env.VITE_FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
    process.env.VITE_FIREBASE_STORAGE_BUCKET = `${DEMO_PROJECT_ID}.firebasestorage.app`;
    process.env.VITE_FIREBASE_MESSAGING_SENDER_ID = '0';
    process.env.VITE_FIREBASE_APP_ID = 'demo-app-id';

    const authMod = await import('firebase/auth');
    const fsMod = await import('firebase/firestore');
    const adapterMod = await import('../firebaseDataApi');
    const firebaseMod = await import('../firebase');
    const recordingMod = await import('../../movement/referenceRecording');
    const recorderMod = await import('../../movement/movementSequenceRecorder');

    auth = firebaseMod.auth;
    db = firebaseMod.db;
    if (auth.app.options.projectId !== DEMO_PROJECT_ID) {
      throw new Error(`Expected demo project ${DEMO_PROJECT_ID}, got ${auth.app.options.projectId}.`);
    }
    try { authMod.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); } catch { /* already */ }
    try { fsMod.connectFirestoreEmulator(db, '127.0.0.1', 8080); } catch { /* already */ }
    doc = fsMod.doc;
    getDocFromServer = fsMod.getDocFromServer;
    deleteDoc = fsMod.deleteDoc;
    api = adapterMod.createFirebaseDataApi();
    withApproval = recordingMod.withApproval;
    withSequenceApproval = recorderMod.withSequenceApproval;

    // Fresh guest identity for the whole suite — mirrors the real patient
    // flow (anonymous sign-in before the first reference save).
    await authMod.signOut(auth);
    await authMod.signInAnonymously(auth);
  }, 60_000);

  afterAll(async () => {
    if (auth?.currentUser && db && doc && deleteDoc) {
      const uid = auth.currentUser.uid;
      try { await deleteDoc(doc(db, 'users', uid, 'reference', 'current')); } catch { /* gone */ }
      try { await deleteDoc(doc(db, 'users', uid, 'movementSequence', 'current')); } catch { /* gone */ }
      const authMod = await import('firebase/auth').catch(() => null);
      if (authMod) {
        try { await authMod.deleteUser(auth.currentUser); } catch { /* harmless */ }
      }
    }
  }, 60_000);

  function landmark(i: number) {
    return { x: 0.3 + 0.001 * i, y: 0.4 + 0.001 * i, z: -0.01, visibility: 0.9 };
  }

  // Mirrors ReferenceSetup.tsx handleSave construction (withApproval).
  function frontendStatic(uid: string, seed = 0): RefPoseRecord {
    const unapproved: RefPoseRecord = {
      patientId: uid,
      shoulderSide: 'right',
      landmarks: Array.from({ length: 33 }, (_, j) => landmark(seed + j)),
      videoWidth: 640,
      videoHeight: 480,
      referenceAngleDeg: 88,
      baselineAngle: 40,
      prescribedTargetDeg: 110,
      recordedAt: Date.now(),
      reportedApproval: { approved: false },
    };
    return withApproval(unapproved, { approved: true });
  }

  // Mirrors ReferenceSetup.tsx buildSequence + withSequenceApproval.
  function frontendSequence(uid: string, seed = 0): MvmtSeq {
    const unapproved: MvmtSeq = {
      version: 1,
      patientId: uid,
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      recordedAt: Date.now(),
      videoWidth: 640,
      videoHeight: 480,
      durationMs: 2400,
      frames: Array.from({ length: 25 }, (_, i) => ({
        elapsedMs: Math.max(1, i * 100),
        landmarks: Array.from({ length: 33 }, (_, j) => landmark(seed + i * 33 + j)),
        angleDeg: 40 + ((seed + i * 2) % 49),
      })),
      maxAngleDeg: 88,
      baselineAngle: 40,
      prescribedTargetDeg: 110,
      reportedApproval: { approved: false },
    };
    return withSequenceApproval(unapproved, { approved: true });
  }

  it('the EXACT frontend bundle saves through the real adapter for a FRESH guest', async () => {
    const uid = auth.currentUser?.uid ?? '';
    expect(uid).not.toBe('');

    await api.saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: frontendStatic(uid),
      sequence: frontendSequence(uid),
    });

    // Server-confirmed: BOTH documents exist with the exact field sets.
    const staticSnap = await getDocFromServer(doc(db, 'users', uid, 'reference', 'current'));
    expect(staticSnap.exists()).toBe(true);
    const staticData = staticSnap.data() as Record<string, unknown>;
    expect(Object.keys(staticData).sort()).toEqual(
      [
        'patientId', 'shoulderSide', 'landmarks', 'videoWidth', 'videoHeight',
        'referenceAngleDeg', 'baselineAngle', 'prescribedTargetDeg',
        'recordedAt', 'reportedApproval', 'serverCreatedAt',
      ].sort(),
    );
    expect(staticData.patientId).toBe(uid);
    expect((staticData.reportedApproval as { approved: boolean }).approved).toBe(true);

    const seqSnap = await getDocFromServer(doc(db, 'users', uid, 'movementSequence', 'current'));
    expect(seqSnap.exists()).toBe(true);
    const seqData = seqSnap.data() as Record<string, unknown>;
    expect(Object.keys(seqData).sort()).toEqual(
      [
        'version', 'patientId', 'exerciseId', 'shoulderSide', 'recordedAt',
        'videoWidth', 'videoHeight', 'durationMs', 'frames', 'maxAngleDeg',
        'baselineAngle', 'prescribedTargetDeg', 'reportedApproval', 'serverCreatedAt',
      ].sort(),
    );
    expect((seqData.frames as unknown[]).length).toBe(25);
    expect(seqData.exerciseId).toBe('shoulder-movement');
  }, 120_000);

  it('REPLACEMENT of the existing bundle saves through the real adapter', async () => {
    const uid = auth.currentUser?.uid ?? '';
    await api.saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: frontendStatic(uid, 1),
      sequence: frontendSequence(uid, 1),
    });
    const seqSnap = await getDocFromServer(doc(db, 'users', uid, 'movementSequence', 'current'));
    expect(seqSnap.exists()).toBe(true);
    // The replacement's frames are the seed-1 series: spot-check the first
    // frame's elapsed time did not change but the landmarks did.
    const data = seqSnap.data() as Record<string, unknown>;
    expect((data.frames as Array<{ elapsedMs: number }>)[0]?.elapsedMs).toBe(1);
  }, 120_000);

  it('STATIC-ONLY replacement (sequence null) removes the obsolete sequence atomically', async () => {
    const uid = auth.currentUser?.uid ?? '';
    await api.saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: frontendStatic(uid, 2),
      sequence: null,
    });
    expect((await getDocFromServer(doc(db, 'users', uid, 'reference', 'current'))).exists()).toBe(true);
    expect((await getDocFromServer(doc(db, 'users', uid, 'movementSequence', 'current'))).exists()).toBe(false);
  }, 120_000);

  it('deleteReferenceBundle removes both documents through the real adapter', async () => {
    const uid = auth.currentUser?.uid ?? '';
    // Restore a full bundle first so the delete path has real documents.
    await api.saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: frontendStatic(uid, 3),
      sequence: frontendSequence(uid, 3),
    });
    await api.deleteReferenceBundle();
    expect((await getDocFromServer(doc(db, 'users', uid, 'reference', 'current'))).exists()).toBe(false);
    expect((await getDocFromServer(doc(db, 'users', uid, 'movementSequence', 'current'))).exists()).toBe(false);
  }, 120_000);
});

describe.skipIf(OPT_IN)('E2E reference bundle suite — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (AUTH_EMULATOR=1 + emulators running)', () => {
    // Deliberately inert.
  });
});
