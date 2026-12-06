// Member 3 (Yonghee) — AUTH/FIRESTORE EMULATOR tests for patient assessments
// and atomic reference persistence (manual, opt-in). Covers the REAL
// security rules, REAL transaction concurrency and REAL batch atomicity.
//
// Enable and run:
//   npx.cmd firebase emulators:start --only auth,firestore --project demo-defrost
//   $env:AUTH_EMULATOR = "1"
//   npx.cmd vitest run src/services/__tests__/assessment.emulator.test.ts
//   Remove-Item Env:AUTH_EMULATOR
//
// Without AUTH_EMULATOR=1 this suite is skipped. Like the auth emulator
// suite: both emulators are probed BEFORE any Firebase import, the DEMO
// project namespace is asserted, and production can never be reached.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const OPT_IN = process.env.AUTH_EMULATOR === '1';
const AUTH_EMULATOR_HOST = '127.0.0.1';
const AUTH_EMULATOR_PORT = 9099;
const AUTH_EMULATOR_URL = `http://${AUTH_EMULATOR_HOST}:${AUTH_EMULATOR_PORT}`;
const FIRESTORE_EMULATOR_HOST = '127.0.0.1';
const FIRESTORE_EMULATOR_PORT = 8080;
const EMULATOR_HUB_URL = 'http://127.0.0.1:4400/emulators';
const DEMO_PROJECT_ID = 'demo-defrost';

describe.skipIf(!OPT_IN)('assessment + reference bundle emulator suite (manual, opt-in)', () => {
  let establishBaseline: (e: string, s: 'left' | 'right', a: number) => Promise<import('../assessment').PatientAssessment>;
  let setPrescribedTarget: (e: string, s: 'left' | 'right', t: number | null) => Promise<import('../assessment').PatientAssessment>;
  let getAssessment: (e: string, s: 'left' | 'right') => Promise<import('../assessment').PatientAssessment | null>;
  let saveReferenceBundle: (b: import('../referencePersistence').ReferenceBundle) => Promise<void>;
  let auth: import('firebase/auth').Auth;
  let db: import('firebase/firestore').Firestore;
  let doc: typeof import('firebase/firestore').doc;
  let getDoc: typeof import('firebase/firestore').getDoc;
  let setDoc: typeof import('firebase/firestore').setDoc;
  let deleteDoc: typeof import('firebase/firestore').deleteDoc;
  let serverTimestamp: typeof import('firebase/firestore').serverTimestamp;

  // Second client for cross-UID denial checks.
  let dbClient2: import('firebase/firestore').Firestore;
  let authClient2: import('firebase/auth').Auth;

  beforeAll(async () => {
    // Emulator Hub discovery (documented endpoint) BEFORE any Firebase import.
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
        `--project demo-defrost".`,
      );
    }

    process.env.FIREBASE_AUTH_EMULATOR_HOST = `${AUTH_EMULATOR_HOST}:${AUTH_EMULATOR_PORT}`;
    process.env.FIRESTORE_EMULATOR_HOST = `${FIRESTORE_EMULATOR_HOST}:${FIRESTORE_EMULATOR_PORT}`;
    process.env.VITE_FIREBASE_API_KEY = 'demo-api-key';
    process.env.VITE_FIREBASE_AUTH_DOMAIN = `${DEMO_PROJECT_ID}.firebaseapp.com`;
    process.env.VITE_FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
    process.env.VITE_FIREBASE_STORAGE_BUCKET = `${DEMO_PROJECT_ID}.firebasestorage.app`;
    process.env.VITE_FIREBASE_MESSAGING_SENDER_ID = '0';
    process.env.VITE_FIREBASE_APP_ID = 'demo-app-id';

    const { initializeApp } = await import('firebase/app');
    const authMod = await import('firebase/auth');
    const fsMod = await import('firebase/firestore');
    const services = await import('../assessment');
    const persistence = await import('../referencePersistence');
    const firebaseMod = await import('../firebase');

    auth = firebaseMod.auth;
    db = firebaseMod.db;
    if (auth.app.options.projectId !== DEMO_PROJECT_ID) {
      throw new Error(
        `Expected demo project id ${DEMO_PROJECT_ID} but got ${auth.app.options.projectId}.`,
      );
    }
    try { authMod.connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true }); } catch { /* already */ }
    try { fsMod.connectFirestoreEmulator(db, FIRESTORE_EMULATOR_HOST, FIRESTORE_EMULATOR_PORT); } catch { /* already */ }

    const app2 = initializeApp(
      {
        apiKey: 'demo-api-key',
        authDomain: `${DEMO_PROJECT_ID}.firebaseapp.com`,
        projectId: DEMO_PROJECT_ID,
        storageBucket: `${DEMO_PROJECT_ID}.firebasestorage.app`,
        messagingSenderId: '0',
        appId: 'demo-app-id',
      },
      'assessment-client-2',
    );
    authClient2 = authMod.getAuth(app2);
    authMod.connectAuthEmulator(authClient2, AUTH_EMULATOR_URL, { disableWarnings: true });
    dbClient2 = fsMod.getFirestore(app2);
    fsMod.connectFirestoreEmulator(dbClient2, FIRESTORE_EMULATOR_HOST, FIRESTORE_EMULATOR_PORT);

    establishBaseline = services.establishBaseline;
    setPrescribedTarget = services.setPrescribedTarget;
    getAssessment = services.getAssessment;
    saveReferenceBundle = persistence.saveReferenceBundle;
    doc = fsMod.doc;
    getDoc = fsMod.getDoc;
    setDoc = fsMod.setDoc;
    deleteDoc = fsMod.deleteDoc;
    serverTimestamp = fsMod.serverTimestamp;

    // Fresh anonymous identity for the whole suite.
    await authMod.signOut(auth);
    await authMod.signInAnonymously(auth);
  }, 60_000);

  afterAll(async () => {
    // Best-effort cleanup of this identity's synthetic docs (owner-signed-in).
    // Guarded: if beforeAll failed (emulator missing, wrong project), the
    // service bindings may be uninitialised — cleanup must not throw a
    // second error over the original failure.
    if (auth === undefined || db === undefined || doc === undefined) return;
    const authMod = await import('firebase/auth').catch(() => null);
    if (authMod === null) return;
    if (auth.currentUser) {
      const uid = auth.currentUser.uid;
      for (const path of [
        ['assessments', 'shoulder-movement:right'],
        ['assessments', 'shoulder-movement:left'],
        ['reference', 'current'],
        ['movementSequence', 'current'],
      ]) {
        try {
          await deleteDoc(doc(db, 'users', uid, path[0] ?? '', path[1] ?? ''));
        } catch { /* gone */ }
      }
      try { await authMod.deleteUser(auth.currentUser); } catch { /* harmless */ }
    }
  }, 60_000);

  function landmark() {
    return { x: 0.5, y: 0.4, z: 0, visibility: 0.95 };
  }

  function staticRecord(uid: string) {
    return {
      patientId: uid,
      shoulderSide: 'right' as const,
      landmarks: Array.from({ length: 33 }, () => landmark()),
      videoWidth: 640,
      videoHeight: 480,
      referenceAngleDeg: 90,
      baselineAngle: 70,
      prescribedTargetDeg: 0,
      reportedApproval: { approved: true },
      recordedAt: Date.now(),
      serverCreatedAt: serverTimestamp(),
    };
  }

  function sequence(uid: string) {
    return {
      version: 1 as const,
      patientId: uid,
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right' as const,
      recordedAt: Date.now(),
      videoWidth: 640,
      videoHeight: 480,
      durationMs: 24 * 50,
      frames: Array.from({ length: 25 }, (_, i) => ({
        elapsedMs: i * 50,
        landmarks: Array.from({ length: 33 }, () => landmark()),
        angleDeg: 70 + i,
      })),
      maxAngleDeg: 94,
      baselineAngle: 70,
      prescribedTargetDeg: 0,
      reportedApproval: { approved: true, note: 'emulator test' },
      serverCreatedAt: serverTimestamp(),
    };
  }

  it('concurrent baseline establishment: ONE value wins, idempotent', async () => {
    // Two concurrent establishBaseline calls (real Firestore transactions).
    const [a, b] = await Promise.all([
      establishBaseline('shoulder-movement', 'right', 70),
      establishBaseline('shoulder-movement', 'right', 95),
    ]);
    // Both resolve to the SAME baseline (whichever transaction won).
    expect(a.baselineAngleDeg).toBe(b.baselineAngleDeg);
    const stored = await getAssessment('shoulder-movement', 'right');
    expect(stored?.baselineAngleDeg).toBe(a.baselineAngleDeg);
  });

  it('target-first creation then baseline establishment (rules allow null→value once)', async () => {
    const withTarget = await setPrescribedTarget('shoulder-movement', 'left', 110);
    expect(withTarget.baselineAngleDeg).toBeNull();
    const withBaseline = await establishBaseline('shoulder-movement', 'left', 62);
    expect(withBaseline.baselineAngleDeg).toBe(62);
    expect(withBaseline.prescribedTargetDeg).toBe(110);
  });

  it('RULES: an update changing an ESTABLISHED baseline is denied', async () => {
    const uid = auth.currentUser?.uid ?? '';
    const ref = doc(db, 'users', uid, 'assessments', 'shoulder-movement:right');
    const existing = (await getDoc(ref)).data() as Record<string, unknown>;
    // Attempt to overwrite the established baseline via a raw write.
    await expect(
      setDoc(ref, { ...existing, baselineAngleDeg: 999, updatedAt: Date.now(), serverTimestamp: serverTimestamp() }),
    ).rejects.toThrow();
    // The stored baseline is unchanged.
    const stored = await getAssessment('shoulder-movement', 'right');
    expect(stored?.baselineAngleDeg).not.toBe(999);
  });

  it('RULES: cross-UID assessment access is denied', async () => {
    const authMod = await import('firebase/auth');
    const uid = auth.currentUser?.uid ?? '';
    // A different authenticated user cannot read or write the assessment.
    // The account creation signs client2 IN as the attacker (side effect);
    // the credential result itself is not needed.
    await authMod.createUserWithEmailAndPassword(
      authClient2,
      `attacker-assessment-${Date.now()}@example.com`,
      'attacker-pass',
    );
    const victimRef = doc(dbClient2, 'users', uid, 'assessments', 'shoulder-movement:right');
    await expect(getDoc(victimRef)).rejects.toThrow();
    await expect(
      setDoc(doc(dbClient2, 'users', uid, 'assessments', 'other:side'), {
        exerciseId: 'other', shoulderSide: 'right', baselineAngleDeg: null,
        establishedAt: null, prescribedTargetDeg: null, updatedAt: Date.now(),
        serverTimestamp: serverTimestamp(),
      }),
    ).rejects.toThrow();
    // Unauthenticated access is denied.
    await authMod.signOut(authClient2);
    await expect(getDoc(victimRef)).rejects.toThrow();
  });

  it('RULES: an assessmentId not composed of exerciseId:side is denied', async () => {
    const uid = auth.currentUser?.uid ?? '';
    await expect(
      setDoc(doc(db, 'users', uid, 'assessments', 'wrong-id'), {
        exerciseId: 'shoulder-movement', shoulderSide: 'right', baselineAngleDeg: null,
        establishedAt: null, prescribedTargetDeg: null, updatedAt: Date.now(),
        serverTimestamp: serverTimestamp(),
      }),
    ).rejects.toThrow();
  });

  it('a REJECTED atomic batch preserves both previous reference documents (real emulator)', async () => {
    const fsMod = await import('firebase/firestore');
    const uid = auth.currentUser?.uid ?? '';

    // Seed both previous documents with valid writes.
    await saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: staticRecord(uid) as import('../referencePersistence').ReferenceBundle['static'],
      sequence: sequence(uid) as import('../referencePersistence').ReferenceBundle['sequence'],
    });
    const beforeStatic = (await getDoc(doc(db, 'users', uid, 'reference', 'current'))).data();
    const beforeSeq = (await getDoc(doc(db, 'users', uid, 'movementSequence', 'current'))).data();
    expect(beforeStatic).not.toBeNull();
    expect(beforeSeq).not.toBeNull();

    // Build a batch whose SECOND write violates the security rules (a
    // forged server timestamp): the emulator rejects the whole commit —
    // neither document changes. This exercises real batch atomicity.
    const batch = fsMod.writeBatch(db);
    batch.set(doc(db, 'users', uid, 'reference', 'current'), {
      ...staticRecord(uid),
      patientId: uid,
    });
    batch.set(doc(db, 'users', uid, 'movementSequence', 'current'), {
      ...sequence(uid),
      // Forged timestamp: rules require the serverTimestamp sentinel.
      serverCreatedAt: 12345,
    });
    await expect(batch.commit()).rejects.toThrow();

    // BOTH previous documents are preserved exactly.
    const afterStatic = (await getDoc(doc(db, 'users', uid, 'reference', 'current'))).data();
    const afterSeq = (await getDoc(doc(db, 'users', uid, 'movementSequence', 'current'))).data();
    expect(afterStatic).toEqual(beforeStatic);
    expect(afterSeq).toEqual(beforeSeq);

    // Cleanup.
    await deleteDoc(doc(db, 'users', uid, 'reference', 'current'));
    await deleteDoc(doc(db, 'users', uid, 'movementSequence', 'current'));
  }, 60_000);

  it('atomic bundle: saves static + sequence together; deletion removes both; assessment survives', async () => {
    const uid = auth.currentUser?.uid ?? '';
    await saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: staticRecord(uid) as import('../referencePersistence').ReferenceBundle['static'],
      sequence: sequence(uid) as import('../referencePersistence').ReferenceBundle['sequence'],
    });
    const staticSnap = await getDoc(doc(db, 'users', uid, 'reference', 'current'));
    const seqSnap = await getDoc(doc(db, 'users', uid, 'movementSequence', 'current'));
    expect(staticSnap.exists()).toBe(true);
    expect(seqSnap.exists()).toBe(true);

    // Static-only replacement deletes the sequence atomically.
    await saveReferenceBundle({
      exerciseId: 'shoulder-movement',
      shoulderSide: 'right',
      static: staticRecord(uid) as import('../referencePersistence').ReferenceBundle['static'],
      sequence: null,
    });
    expect((await getDoc(doc(db, 'users', uid, 'reference', 'current'))).exists()).toBe(true);
    expect((await getDoc(doc(db, 'users', uid, 'movementSequence', 'current'))).exists()).toBe(false);

    // Assessment untouched by all reference operations.
    const assessment = await getAssessment('shoulder-movement', 'right');
    expect(assessment).not.toBeNull();

    // Combined deletion: both reference docs gone, assessment still there.
    const { deleteReferenceBundle } = await import('../referencePersistence');
    await deleteReferenceBundle();
    expect((await getDoc(doc(db, 'users', uid, 'reference', 'current'))).exists()).toBe(false);
    expect((await getDoc(doc(db, 'users', uid, 'movementSequence', 'current'))).exists()).toBe(false);
    expect(await getAssessment('shoulder-movement', 'right')).not.toBeNull();
  }, 60_000);

  it('RULES: legacy session writes (no new fields) still validate', async () => {
    const uid = auth.currentUser?.uid ?? '';
    const legacy = {
      sessionId: 'legacy-1',
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 80,
      baselineAngle: 70,
      prescribedTargetDeg: 0,
      pauseCount: 0,
      wasStoppedEarly: false,
      startedAt: Date.now() - 60_000,
      endedAt: Date.now(),
      durationSec: 60,
      validFrameRatio: 0.9,
      serverTimestamp: serverTimestamp(),
    };
    await setDoc(doc(db, 'users', uid, 'sessions', 'legacy-1'), legacy);
    expect((await getDoc(doc(db, 'users', uid, 'sessions', 'legacy-1'))).exists()).toBe(true);

    // New-style session with assessment snapshots validates too.
    const modern = {
      ...legacy,
      exerciseId: 'shoulder-movement',
      assessedBaselineDeg: 70,
      assessedTargetDeg: null,
    };
    await setDoc(doc(db, 'users', uid, 'sessions', 'modern-1'), modern);
    expect((await getDoc(doc(db, 'users', uid, 'sessions', 'modern-1'))).exists()).toBe(true);

    // Cleanup.
    await deleteDoc(doc(db, 'users', uid, 'sessions', 'legacy-1'));
    await deleteDoc(doc(db, 'users', uid, 'sessions', 'modern-1'));
  }, 60_000);
});

describe.skipIf(OPT_IN)('assessment emulator suite — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (AUTH_EMULATOR=1 + emulators running)', () => {
    // Deliberately inert.
  });
});
