import { useEffect, useRef, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider, useDataApi } from './DataApiContext';
import { getActiveMovementSequence } from './services/movementSequence';
import { useAccountStatus } from './hooks/useAccountStatus';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { ReferenceSetup } from './screens/ReferenceSetup';
import { PainDiary } from './screens/PainDiary';
import { ShareWithPhysio } from './screens/ShareWithPhysio';
import { PostSessionCheckIn } from './screens/PostSessionCheckIn';
import { MyProgress } from './screens/MyProgress';
import { AccountPanel } from './components/AccountPanel';
import type { MovementReferenceSequence, ReferencePoseRecord } from './movement/types';
import type { SessionSummaryEntry } from './types/ui';

function AppShell() {
  const dataApi = useDataApi();
  const account = useAccountStatus();
  const [route, setRoute] = useState<RouteName>('home');
  const [reference, setReference] = useState<ReferencePoseRecord | null>(null);
  // In-memory blob URL of the uploaded reference video: it cannot survive a
  // page refresh; the saved landmark reference does (Firebase/localStorage).
  const [referenceVideoUrl, setReferenceVideoUrl] = useState<string | null>(null);
  // Animated reference (Follow Yourself 2.0): recorded landmark sequence,
  // loaded from storage on startup; static record is the fallback.
  const [sequence, setSequence] = useState<MovementReferenceSequence | null>(null);
  // Summary of the session that just ended → post-session check-in.
  const [lastSession, setLastSession] = useState<SessionSummaryEntry | null>(null);

  // Identity-change safeguard (docs/account-auth-integration.md rule 2):
  // on a uid change, clear all cached patient-specific UI state and
  // re-fetch for the new identity — otherwise the UI can display (or
  // save!) another identity's information.
  const uidRef = useRef(account?.uid);
  useEffect(() => {
    const previousUid = uidRef.current;
    if (previousUid !== undefined && account && previousUid !== account.uid) {
      setReference(null);
      setSequence(null);
      setReferenceVideoUrl(null);
      setLastSession(null);
    }
    uidRef.current = account?.uid;
  }, [account]);

  // Auth-dependent data load (re-runs once the identity settles after a
  // refresh: waitForAuthRestoration happens inside useAccountStatus).
  useEffect(() => {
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
  }, [dataApi, account?.uid]);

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

  // Signed out (explicit logout): the logged-out screen with exactly two
  // actions — Sign in and Continue as guest (integration doc).
  if (account === null) {
    return (
      <PageLayout route={route} onNavigate={navigate} account={account}>
        <h1 className="text-4xl font-bold text-slate-800">Welcome back</h1>
        <p className="mt-3 text-xl text-slate-600">
          Sign in to your account, or continue as a guest.
        </p>
        <div className="mt-8 max-w-xl">
          <AccountPanel status={account} />
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout route={route} onNavigate={navigate} account={account}>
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
          reference={reference}
          sequence={sequence}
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
      {route === 'set-reference' && (
        <ReferenceSetup
          reference={reference}
          sequence={sequence}
          onReferenceSaved={handleReferenceSaved}
          onReferenceDeleted={handleReferenceDeleted}
          onStartSession={() => setRoute('start-session')}
          onBackToHome={() => setRoute('home')}
        />
      )}
      {route === 'pain-diary' && <PainDiary />}
      {route === 'my-progress' && <MyProgress />}
      {route === 'share-with-physio' && <ShareWithPhysio onBack={() => setRoute('home')} />}
      <div className="mt-12 max-w-xl">
        <AccountPanel
          status={account}
          disabled={route === 'camera' || route === 'set-reference'}
          disabledReason="Account switching is unavailable while a session or recording is in progress."
        />
      </div>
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
