import { useEffect, useMemo, useRef, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider, useDataApi } from './DataApiContext';
import { getActiveMovementSequence } from './services/movementSequence';
import {
  loadStandardExercise,
  loadStandardExerciseRegistry,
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
import type { SessionExercise } from './screens/CameraScreen';
import { PainDiary } from './screens/PainDiary';
import { ShareWithPhysio } from './screens/ShareWithPhysio';
import { PostSessionCheckIn } from './screens/PostSessionCheckIn';
import { MyProgress } from './screens/MyProgress';
import { Button } from './components/Button';
import { Card } from './components/Card';
import {
  gateStaticReference,
  gateAnimatedReference,
} from './movement/referenceGating';
import { mirrorStandardSequence } from './movement/shoulderMirroring';
import type {
  MovementReferenceSequence,
  ReferencePoseRecord,
} from './movement/types';
import type { SessionSummaryEntry } from './types/ui';
import type { PatientAssessment } from './services/assessment';
import type { SaveOutcome } from './services/writeQueue';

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
  // Reference retrieval failure (getActiveReference now PROPAGATES real
  // Firebase errors instead of returning null — passport-reference doc §2).
  const [referenceLoadFailed, setReferenceLoadFailed] = useState(false);
  // Exercise source: a standard sample exercise (device-local choice) or
  // the patient's own uploaded reference. Only the CHOICE is persisted;
  // the standard exercise's video/sequence are re-fetched on demand.
  const [activeExercise, setActiveExercise] = useState<ActiveExercise | null>(() =>
    readActiveExerciseChoice(),
  );
  const [standardExercise, setStandardExercise] = useState<StandardExercise | null>(null);
  // Summary of the session that just ended → post-session check-in.
  const [lastSession, setLastSession] = useState<SessionSummaryEntry | null>(null);
  // Save outcome of the just-ended session's summary (backend-reliability
  // contract): drives the post-session banner. Pending writes resolve via
  // the subscription below.
  const [lastSaveOutcome, setLastSaveOutcome] = useState<
    'saved' | 'pending' | 'failed' | null
  >(null);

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
    // getActiveReference now PROPAGATES genuine Firebase errors (doc §2):
    // null means "no reference exists"; a rejection must surface a retry
    // state — silently clearing the reference would strand the patient's
    // guide.
    void dataApi
      .getActiveReference()
      .then((saved) => {
        if (!cancelled) {
          setReferenceLoadFailed(false);
          if (saved) setReference(saved);
        }
      })
      .catch(() => {
        if (!cancelled) setReferenceLoadFailed(true);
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

  // Final outcomes of queued (pending) writes — backend-reliability doc §1:
  // the one-time save return may be 'pending'; the terminal result arrives
  // here. Unsubscribe on unmount.
  useEffect(() => {
    const unsubscribe = dataApi.subscribeToSaveOutcomes((outcome: SaveOutcome) => {
      if (outcome.status === 'saved') setLastSaveOutcome('saved');
      else if (outcome.status === 'failed') setLastSaveOutcome('failed');
    });
    return unsubscribe;
  }, [dataApi]);

  // Personal reference overrides the standard exercise: an uploaded
  // physio-approved video is always the better guide.
  const effectiveExercise: ActiveExercise | null = reference
    ? { kind: 'personal' }
    : activeExercise;

  function handleChooseStandard(
    exercise: StandardExercise,
    shoulderSide: 'left' | 'right',
  ) {
    setStandardExercise(exercise);
    // The practice side is the PATIENT's choice, independent of the side
    // demonstrated in the clip (device-local only, never persisted to
    // Firestore). The session engine and demo mirroring key off it.
    const choice: ActiveExercise = {
      kind: 'standard',
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      shoulderSide,
    };
    setActiveExercise(choice);
    writeActiveExerciseChoice(choice);
  }

  // A persisted standard choice survives a page refresh, but the loaded
  // exercise object does not — re-fetch its sequence so the session works
  // after a reload (the choice is device-local, so no auth needed).
  useEffect(() => {
    if (effectiveExercise?.kind !== 'standard' || standardExercise) return;
    let cancelled = false;
    void loadStandardExerciseRegistry().then((entries) => {
      if (cancelled) return;
      const meta = entries.find((e) => e.exerciseId === effectiveExercise.exerciseId);
      if (!meta) return;
      void loadStandardExercise(meta).then((exercise) => {
        if (!cancelled && exercise) setStandardExercise(exercise);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveExercise, standardExercise]);

  function handleUsePersonal() {
    const choice: ActiveExercise = { kind: 'personal' };
    setActiveExercise(choice);
    writeActiveExerciseChoice(choice);
    setRoute('set-reference');
  }

  // The active session's exercise identity (D3): exerciseId + side that
  // flow into the engine, the summary and the assessment lookup. A saved
  // personal reference IS the shoulder-movement exercise; a standard pick
  // carries its own id.
  const sessionExercise: SessionExercise | null = useMemo(() => {
    if (reference) {
      return {
        exerciseId: 'shoulder-movement',
        shoulderSide: reference.shoulderSide,
        name: 'Your exercise',
      };
    }
    if (effectiveExercise?.kind === 'standard' && standardExercise) {
      // The patient-chosen practice side (falls back to the clip's own
      // side for persisted choices saved before the side toggle existed).
      const side = effectiveExercise.shoulderSide ?? standardExercise.shoulderSide;
      return {
        exerciseId: standardExercise.exerciseId,
        shoulderSide: side,
        name: standardExercise.name,
      };
    }
    return null;
  }, [reference, effectiveExercise, standardExercise]);

  // What the session screen consumes: the personal record/sequence when
  // present, otherwise the standard exercise's sequence with a synthetic
  // in-memory reference for angle comparison (never persisted). BOTH are
  // passed through the engine's activation gates (D2): unapproved or
  // exercise/side-mismatched records never become session guidance.
  const sessionReference: ReferencePoseRecord | null = useMemo(() => {
    if (reference) {
      const gate = gateStaticReference(reference, {
        exerciseId: 'shoulder-movement',
        shoulderSide: reference.shoulderSide,
      });
      return gate.active ? reference : null;
    }
    if (effectiveExercise?.kind === 'standard' && standardExercise) {
      const seq = standardExercise.sequence;
      // The patient-chosen practice side (clip side for pre-toggle
      // persisted choices). When it differs from the clip's demonstrated
      // side, the standard sequence is mirrored IN MEMORY (display-space
      // x → 1-x, landmark identity untouched) so the ghost arm appears on
      // the patient's working side. The stored JSON is never modified and
      // personal references are never mirrored.
      const practiceSide = effectiveExercise.shoulderSide ?? seq.shoulderSide;
      const seqForSide =
        practiceSide === seq.shoulderSide
          ? seq
          : mirrorStandardSequence(seq, practiceSide);
      // Validated sequences have >= 20 frames; fall back to the first one
      // defensively anyway.
      const lastFrame = seqForSide.frames[seqForSide.frames.length - 1] ?? seqForSide.frames[0];
      if (!lastFrame) return null;
      // The synthetic standard reference is approval-true and side-matched
      // by construction; exercise-mismatch is impossible (same source).
      return {
        patientId: 'standard',
        shoulderSide: practiceSide,
        landmarks: lastFrame.landmarks,
        videoWidth: seqForSide.videoWidth,
        videoHeight: seqForSide.videoHeight,
        referenceAngleDeg: lastFrame.angleDeg,
        // Standard path: baseline is measured at the patient's first real
        // session (the assessment service), so the reference carries none.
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
    if (reference) {
      const gate = gateAnimatedReference(sequence, {
        exerciseId: 'shoulder-movement',
        shoulderSide: reference.shoulderSide,
      });
      return gate.active ? sequence : null;
    }
    if (effectiveExercise?.kind === 'standard' && standardExercise) {
      const seq = standardExercise.sequence;
      const practiceSide = effectiveExercise.shoulderSide ?? seq.shoulderSide;
      // Mirror the standard sequence in memory for the opposite practice
      // side (display-space flip; the stored asset is untouched). Gated
      // with the practice side so the ghost stays active for both sides.
      const seqForSide =
        practiceSide === seq.shoulderSide
          ? seq
          : mirrorStandardSequence(seq, practiceSide);
      const gate = gateAnimatedReference(seqForSide, {
        exerciseId: standardExercise.exerciseId,
        shoulderSide: practiceSide,
      });
      return gate.active ? seqForSide : null;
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

  function handleSessionSaveOutcome(status: 'saved' | 'pending' | 'failed') {
    setLastSaveOutcome(status);
  }

  function retryReferenceLoad() {
    if (account === null) return;
    setReferenceLoadFailed(false);
    void dataApi
      .getActiveReference()
      .then((saved) => {
        setReferenceLoadFailed(false);
        if (saved) setReference(saved);
      })
      .catch(() => setReferenceLoadFailed(true));
  }

  function handlePostSessionDone() {
    setLastSession(null);
    setRoute('home');
  }

  function handlePostSessionStopCondition() {
    setLastSession(null);
    setRoute('pause');
  }

  // Assessment snapshots for the session's exercise+side (integration doc
  // §2): read once per session start; null fields mean "not established".
  const [assessment, setAssessment] = useState<PatientAssessment | null>(null);
  useEffect(() => {
    if (!sessionExercise) {
      setAssessment(null);
      return;
    }
    let cancelled = false;
    void dataApi
      .getAssessment(sessionExercise.exerciseId, sessionExercise.shoulderSide)
      .then((result) => {
        if (!cancelled) setAssessment(result);
      })
      .catch(() => {
        // Snapshot unavailability is non-fatal: nulls flow through.
        if (!cancelled) setAssessment(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dataApi, sessionExercise]);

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
      {route === 'home' && (
        <>
          {referenceLoadFailed && (
            <Card className="mb-6 border-l-4 border-amber-400">
              <p className="text-lg text-slate-700">
                Your saved reference could not be loaded. Please check your connection.
              </p>
              <Button
                onClick={retryReferenceLoad}
                className="mt-3 bg-sky-700 text-white hover:bg-sky-800"
              >
                Retry
              </Button>
            </Card>
          )}
          <Home onNavigate={navigate} />
        </>
      )}
      {route === 'start-session' && (
        <PainCheckIn
          onBack={() => setRoute('home')}
          onStopCondition={() => setRoute('pause')}
          onContinue={() => setRoute('camera')}
        />
      )}
      {route === 'pause' && <Pause onBackToHome={() => setRoute('home')} />}
      {route === 'camera' &&
        (sessionExercise ? (
          <CameraScreen
            reference={sessionReference}
            sequence={sessionSequence}
            referenceVideoUrl={referenceVideoUrl}
            demoVideoUrl={null}
            exercise={sessionExercise}
            assessedBaselineDeg={assessment?.baselineAngleDeg ?? null}
            assessedTargetDeg={assessment?.prescribedTargetDeg ?? null}
            onSessionEnd={handleSessionEnd}
            onSessionSaveOutcome={handleSessionSaveOutcome}
            onBackToHome={() => setRoute('home')}
            onSetUpReference={() => setRoute('set-reference')}
          />
        ) : (
          <div>
            <h1 className="text-3xl font-bold text-slate-800 sm:text-4xl">Your session</h1>
            <Card className="mt-8">
              <p className="text-lg text-slate-700">
                No exercise chosen yet — pick one on the Exercises page, or upload your
                physiotherapist-approved video in My reference.
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button
                  onClick={() => setRoute('exercises')}
                  className="bg-sky-700 text-white hover:bg-sky-800"
                >
                  Browse exercises
                </Button>
                <Button
                  onClick={() => setRoute('set-reference')}
                  className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
                >
                  Go to My reference
                </Button>
              </div>
            </Card>
          </div>
        ))}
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
          saveOutcome={lastSaveOutcome}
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
