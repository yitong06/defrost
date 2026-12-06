// Member 3 (Yonghee) — E2E integration regression: the EXACT payload shape
// CameraScreen builds today (no exerciseId, no assessment snapshot fields,
// performance.now()-relative startedAt/endedAt) must SAVE successfully
// through the real adapter against the real Firestore emulator, and must
// LIST BACK in My Progress order. This is the regression for the reported
// browser symptom: sessions "saved" but never appearing.
//
// Enable and run:
//   npx.cmd firebase emulators:start --only auth,firestore --project demo-defrost
//   $env:AUTH_EMULATOR = "1"
//   npx.cmd vitest run src/services/__tests__/e2e.session-persistence.emulator.test.ts
//   Remove-Item Env:AUTH_EMULATOR
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const OPT_IN = process.env.AUTH_EMULATOR === '1';
const EMULATOR_HUB_URL = 'http://127.0.0.1:4400/emulators';
const DEMO_PROJECT_ID = 'demo-defrost';

describe.skipIf(!OPT_IN)('E2E session persistence (manual, opt-in)', () => {
  let createFirebaseDataApi: () => import('../../types/ui').DataApi;
  let auth: import('firebase/auth').Auth;
  let db: import('firebase/firestore').Firestore;
  let doc: typeof import('firebase/firestore').doc;
  let getDocFromServer: typeof import('firebase/firestore').getDocFromServer;
  let deleteDoc: typeof import('firebase/firestore').deleteDoc;
  let api: import('../../types/ui').DataApi;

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
        `EMULATOR HUB not reachable at ${EMULATOR_HUB_URL}. Start both emulators with ` +
        `"npx.cmd firebase emulators:start --only auth,firestore --project demo-defrost".`,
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

    createFirebaseDataApi = adapterMod.createFirebaseDataApi;
    api = createFirebaseDataApi();

    // Fresh guest identity for the whole suite.
    await authMod.signOut(auth);
    await authMod.signInAnonymously(auth);
  }, 60_000);

  afterAll(async () => {
    if (auth?.currentUser && db && doc && deleteDoc) {
      const uid = auth.currentUser.uid;
      try {
        await deleteDoc(doc(db, 'users', uid, 'sessions', 'camera-regression-1'));
      } catch { /* gone */ }
      const authMod = await import('firebase/auth').catch(() => null);
      if (authMod) {
        try { await authMod.deleteUser(auth.currentUser); } catch { /* harmless */ }
      }
    }
  }, 60_000);

  it('the EXACT current CameraScreen payload saves and lists back', async () => {
    const uid = auth.currentUser?.uid ?? '';
    // Verbatim shape from CameraScreen.tsx:428-442 — no exerciseId, no
    // assessment snapshot fields, performance.now()-relative times.
    const entry: import('../../types/ui').SessionSummaryEntry = {
      sessionId: 'camera-regression-1',
      timestamp: Date.now(),
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 82,
      baselineAngle: 70,
      prescribedTargetDeg: 0,
      pauseCount: 1,
      wasStoppedEarly: false,
      startedAt: 3521.4, // page-relative (performance.now()-derived)
      endedAt: 9521.4,
      durationSec: 60,
      validFrameRatio: 0.9,
    };

    const outcome = await api.saveSessionSummary(entry);
    expect(outcome.status).toBe('saved');

    // Server-confirmed: the document exists in Firestore.
    const snap = await getDocFromServer(
      doc(db, 'users', uid, 'sessions', 'camera-regression-1'),
    );
    expect(snap.exists()).toBe(true);
    const data = snap.data() as Record<string, unknown>;
    // No exerciseId key was materialised (undefined-safe serialisation).
    expect('exerciseId' in data).toBe(false);
    expect('assessedBaselineDeg' in data).toBe(false);
    expect('assessedTargetDeg' in data).toBe(false);

    // Lists back through the adapter (My Progress path).
    const history = await api.listSessionSummaries();
    const listed = history.find((s) => s.sessionId === 'camera-regression-1');
    expect(listed).toBeDefined();
    // The relative-clock startedAt was NOT used as the event time: the
    // listing timestamp is the confirmed server timestamp (a plausible
    // epoch value), so the session sorts correctly instead of 1970.
    expect(listed?.timestamp).toBeGreaterThanOrEqual(100_000_000_000);
    expect(listed?.timestampUnknown ?? false).toBe(false);
    expect(listed?.maxMeasuredAngleDeg).toBe(82);
  }, 120_000);

  it('a payload WITH exerciseId and assessment snapshots also saves (both shapes valid)', async () => {
    const uid = auth.currentUser?.uid ?? '';
    const entry: import('../../types/ui').SessionSummaryEntry = {
      sessionId: 'camera-regression-2',
      timestamp: Date.now(),
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 85,
      baselineAngle: 70,
      prescribedTargetDeg: 110,
      pauseCount: 0,
      wasStoppedEarly: false,
      startedAt: Date.now() - 60_000, // proper epoch (post-engine-contract)
      endedAt: Date.now(),
      durationSec: 60,
      validFrameRatio: 0.95,
      exerciseId: 'shoulder-movement',
      assessedBaselineDeg: 70,
      assessedTargetDeg: 110,
    };
    const outcome = await api.saveSessionSummary(entry);
    expect(outcome.status).toBe('saved');
    const snap = await getDocFromServer(
      doc(db, 'users', uid, 'sessions', 'camera-regression-2'),
    );
    expect(snap.exists()).toBe(true);
    const data = snap.data() as Record<string, unknown>;
    expect(data.exerciseId).toBe('shoulder-movement');
    expect(data.assessedBaselineDeg).toBe(70);
    expect(data.assessedTargetDeg).toBe(110);
    await deleteDoc(doc(db, 'users', uid, 'sessions', 'camera-regression-2'));
  }, 120_000);

  it('a diary entry with entryId retries to the SAME document (once per logical check-in)', async () => {
    const uid = auth.currentUser?.uid ?? '';
    const base = {
      timestamp: Date.now(),
      painBefore: 4,
      painAfter: null,
      stopConditionReported: false,
      activities: { combingHair: true },
      entryId: 'logical-checkin-1',
    };
    const first = await api.savePainEntry(base);
    expect(first.status).toBe('saved');
    // A manual retry with the SAME entryId/clientTimestamp/payload lands on
    // the same document (no duplicate).
    const retry = await api.savePainEntry(base);
    expect(retry.status).toBe('saved');
    if (retry.status === 'saved' && first.status === 'saved') {
      expect(retry.recordId).toBe(first.recordId);
    }
    // The document exists once under the stable id.
    const snap = await getDocFromServer(
      doc(db, 'users', uid, 'painDiary', 'logical-checkin-1'),
    );
    expect(snap.exists()).toBe(true);
    await deleteDoc(doc(db, 'users', uid, 'painDiary', 'logical-checkin-1'));
  }, 120_000);
});

describe.skipIf(OPT_IN)('E2E session persistence suite — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (AUTH_EMULATOR=1 + emulators running)', () => {
    // Deliberately inert.
  });
});
