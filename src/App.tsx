import { useEffect, useMemo, useRef, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider, useDataApi } from './DataApiContext';
import { getActiveMovementSequence } from './services/movementSequence';
import {
  readActiveExerciseChoice,
  writeActiveExerciseChoice,
  type ActiveExercise,
  type StandardExercise,
} from './services/standardExercises';
import { useAccountStatus } from './hooks/useAccountStatus';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { ReferenceSetup } from './screens/ReferenceSetup';
import { Exercises } from './screens/Exercises';
import { PainDiary } from './screens/PainDiary';
import { ShareWithPhysio } from './screens/ShareWithPhysio';
import { PostSessionCheckIn } from './screens/PostSessionCheckIn';
import { MyProgress } from './screens/MyProgress';
import type { MovementReferenceSequence, ReferencePoseRecord } from './movement/types';
import type { SessionSummaryEntry } from './types/ui';

function AppShell() {
  const dataApi = useDataApi();
  const { loading: accountLoading, status: account } = useAccountStatus();
  const [route, setRoute] = useState<RouteName>('home');
  const [reference, setReference] = useState<ReferencePoseRecord | null>(null);
  // In-memory blob URL of the uploaded reference video: it cannot survive a
  // page refresh; the saved landmark reference does (Firebase/localStorage).
  const [referenceVideoUrl, setReferenceVideoUrl] = useState<string | null>(null);
  // Animated reference (Follow Yourself 2.0): recorded landmark sequence,
  // loaded from storage on startup; static record is the fallback.
  const [sequence, setSequence] = useState<MovementReferenceSequence | null>(null);
  // Exercise source: a standard sample exercise (device-local choice) or
  // the patient's own uploaded reference. Only the CHOICE is persisted;
  // the standard exercise's video/sequence are re-fetched on demand.
  const [activeExercise, setActiveExercise] = useState<ActiveExercise | null>(() =>
    readActiveExerciseChoice(),
  );
  const [standardExercise, setStandardExercise] = useState<StandardExercise | null>(null);
  // Summary of the session that just ended → post-session check-in.
  const [lastSession, setLastSession] = useState<SessionSummaryEntry | null>(null);

  // Identity-change safeguard (docs/account-auth-integration.md rule 2):
  // on a uid change, clear all cached patient-specific UI state and
  // re-fetch for the new identity — otherwise the UI can display (or
  // save!) another identity's information. The STANDARD exercise choice
  // is device-local (not patient data) and intentionally survives.
  const uidRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (accountLoading) return; // identity still restoring: not a change
    const previousUid = uidRef.current;
    if (previousUid !== undefined && account?.uid !== previousUid) {
      setReference(null);
      setSequence(null);
      setReferenceVideoUrl(null);
      setLastSession(null);
    }
    uidRef.current = account?.uid ?? null;
  }, [account, accountLoading]);

  // Auth-dependent data load (re-runs once the identity settles after a
  // refresh: waitForAuthRestoration happens inside useAccountStatus).
  useEffect(() => {
    if (accountLoading) return; // identity still restoring: wait
    if (account === null) return; // signed out: keep screens clear
    let cancelled = false;
    void dataApi.getActiveReference().then((saved) => {
      if (!cancelled && saved) setReference(saved);
    });
    void getActiveMovementSequence()
      .then((seq) => {
        if (!cancelled && seq) setSequence(seq);
      })
      .catch(() => {
        // Offline/permission: static ghost fallback still applies.
      });
    return () => {
      cancelled = true;
    };
  }, [dataApi, accountLoading, account?.uid]);

  // Personal reference overrides the standard exercise: an uploaded
  // physio-approved video is always the better guide.
  const effectiveExercise: ActiveExercise | null = reference
    ? { kind: 'personal' }
    : activeExercise;

  function handleChooseStandard(exercise: StandardExercise) {
    setStandardExercise(exercise);
    const choice: ActiveExercise = {
      kind: 'standard',
      exerciseId: exercise.exerciseId,
      name: exercise.name,
    };
    setActiveExercise(choice);
    writeActiveExerciseChoice(choice);
  }

  function handleUsePersonal() {
    const choice: ActiveExercise = { kind: 'personal' };
    setActiveExercise(choice);
    writeActiveExerciseChoice(choice);
    setRoute('set-reference');
  }

  // What the session screen consumes: the personal record/sequence when
  // present, otherwise the standard exercise's sequence with a synthetic
  // in-memory reference for angle comparison (never persisted).
  const sessionReference: ReferencePoseRecord | null = useMemo(() => {
    if (reference) return reference;
    if (effectiveExercise?.kind === 'standard' && standardExercise) {
      const seq = standardExercise.sequence;
      // Validated sequences have >= 20 frames; fall back to the first one
      // defensively anyway.
      const lastFrame = seq.frames[seq.frames.length - 1] ?? seq.frames[0];
      if (!lastFrame) return null;
      return {
        patientId: 'standard',
        shoulderSide: seq.shoulderSide,
        landmarks: lastFrame.landmarks,
        videoWidth: seq.videoWidth,
        videoHeight: seq.videoHeight,
        referenceAngleDeg: lastFrame.angleDeg,
        // Standard path: baseline is measured at the patient's first real
        // session (Yonghee's backend), so the reference carries none.
        baselineAngle: 0,
        // Standard exercises carry no prescribed target.
        prescribedTargetDeg: 0,
        reportedApproval: { approved: true },
        recordedAt: seq.recordedAt,
      };
    }
    return null;
  }, [reference, effectiveExercise, standardExercise]);

  const sessionSequence: MovementReferenceSequence | null = useMemo(() => {
    if (reference) return sequence;
    if (effectiveExercise?.kind === 'standard' && standardExercise) {
      return standardExercise.sequence;
    }
    return null;
  }, [reference, sequence, effectiveExercise, standardExercise]);

  function navigate(next: RouteName) {
    if (next === 'my-progress') {
      setRoute('my-progress');
      return;
    }
    setRoute(next);
  }

  function handleReferenceSaved(
    record: ReferencePoseRecord,
    seq: MovementReferenceSequence | null,
    videoUrl: string | null,
  ) {
    setReference(record);
    setSequence(seq);
    setReferenceVideoUrl(videoUrl);
    // A personal reference supersedes the standard pick.
    const choice: ActiveExercise = { kind: 'personal' };
    setActiveExercise(choice);
    writeActiveExerciseChoice(choice);
  }

  function handleReferenceDeleted() {
    setReference(null);
    setSequence(null);
    setReferenceVideoUrl(null);
  }

  function handleSessionEnd(summary: SessionSummaryEntry | null) {
    setLastSession(summary);
    setRoute('post-session');
  }

  function handlePostSessionDone() {
    setLastSession(null);
    setRoute('home');
  }

  function handlePostSessionStopCondition() {
    setLastSession(null);
    setRoute('pause');
  }

  // Signed out (explicit logout): the app stays usable; the header's
  // account area offers Sign in and Continue as guest (integration doc).
  // Account switching is blocked only while a LIVE session runs (camera);
  // the reference screen's video upload is local analysis, not an auth or
  // data write, and blocking sign-in there strands a signed-out patient
  // (ensureSignedIn refuses to auto-create a guest after sign-out).
  const accountDisabled = route === 'camera';

  return (
    <PageLayout
      route={route}
      onNavigate={navigate}
      account={account}
      accountLoading={accountLoading}
      accountDisabled={accountDisabled}
    >
      {route === 'home' && <Home onNavigate={navigate} />}
      {route === 'start-session' && (
        <PainCheckIn
          onBack={() => setRoute('home')}
          onStopCondition={() => setRoute('pause')}
          onContinue={() => setRoute('camera')}
        />
      )}
      {route === 'pause' && <Pause onBackToHome={() => setRoute('home')} />}
      {route === 'camera' && (
        <CameraScreen
          reference={sessionReference}
          sequence={sessionSequence}
          referenceVideoUrl={referenceVideoUrl}
          demoVideoUrl={null}
          onSessionEnd={handleSessionEnd}
          onBackToHome={() => setRoute('home')}
          onSetUpReference={() => setRoute('set-reference')}
        />
      )}
      {route === 'post-session' && (
        <PostSessionCheckIn
          lastSummary={
            lastSession
              ? {
                  maxMeasuredAngleDeg: lastSession.maxMeasuredAngleDeg,
                  durationSec: lastSession.durationSec,
                  prescribedTargetDeg: lastSession.prescribedTargetDeg,
                }
              : null
          }
          onDone={handlePostSessionDone}
          onStopCondition={handlePostSessionStopCondition}
        />
      )}
      {route === 'exercises' && (
        <Exercises
          activeExercise={effectiveExercise}
          standardExercise={standardExercise}
          onChooseStandard={handleChooseStandard}
          onUsePersonal={handleUsePersonal}
          onStartSession={() => setRoute('start-session')}
        />
      )}
      {route === 'set-reference' && (
        <ReferenceSetup
          reference={reference}
          sequence={sequence}
          activeExercise={effectiveExercise}
          onBrowseExercises={() => setRoute('exercises')}
          onReferenceSaved={handleReferenceSaved}
          onReferenceDeleted={handleReferenceDeleted}
          onStartSession={() => setRoute('start-session')}
          onBackToHome={() => setRoute('home')}
        />
      )}
      {route === 'pain-diary' && <PainDiary />}
      {route === 'my-progress' && <MyProgress />}
      {route === 'share-with-physio' && <ShareWithPhysio onBack={() => setRoute('home')} />}
    </PageLayout>
  );
}

export default function App() {
  return (
    <DataApiProvider>
      <AppShell />
    </DataApiProvider>
  );
}
