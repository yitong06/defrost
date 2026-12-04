import { useEffect, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider, useDataApi } from './DataApiContext';
import { getActiveMovementSequence } from './services/movementSequence';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { ReferenceSetup } from './screens/ReferenceSetup';
import { PainDiary } from './screens/PainDiary';
import { ShareWithPhysio } from './screens/ShareWithPhysio';
import { ComingSoon } from './screens/ComingSoon';
import type { MovementReferenceSequence, ReferencePoseRecord } from './movement/types';

function AppShell() {
  const dataApi = useDataApi();
  const [route, setRoute] = useState<RouteName>('home');
  const [comingSoonTitle, setComingSoonTitle] = useState('');
  const [reference, setReference] = useState<ReferencePoseRecord | null>(null);
  // In-memory blob URL of the uploaded reference video: it cannot survive a
  // page refresh; the saved landmark reference does (Firebase/localStorage).
  const [referenceVideoUrl, setReferenceVideoUrl] = useState<string | null>(null);
  // Animated reference (Follow Yourself 2.0): recorded landmark sequence,
  // loaded from storage on startup; static record is the fallback.
  const [sequence, setSequence] = useState<MovementReferenceSequence | null>(null);

  useEffect(() => {
    let cancelled = false;
    void dataApi.getActiveReference().then((saved) => {
      if (!cancelled && saved) setReference(saved);
    });
    // Animated reference: null = none stored (silent static fallback);
    // a Firebase failure leaves the previous state untouched.
    void getActiveMovementSequence()
      .then((seq) => {
        if (!cancelled && seq) setSequence(seq);
      })
      .catch(() => {
        // Offline/permission problem: keep the in-memory sequence if any;
        // the static ghost fallback still applies inside CameraScreen.
      });
    return () => {
      cancelled = true;
    };
  }, [dataApi]);

  function navigate(next: RouteName) {
    if (next === 'my-progress') {
      setComingSoonTitle('My progress');
      setRoute('coming-soon');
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

  return (
    <PageLayout route={route} onNavigate={navigate}>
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
          onBackToHome={() => setRoute('home')}
          onSetUpReference={() => setRoute('set-reference')}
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
      {route === 'share-with-physio' && <ShareWithPhysio onBack={() => setRoute('home')} />}
      {route === 'coming-soon' && (
        <ComingSoon title={comingSoonTitle} onBack={() => setRoute('home')} />
      )}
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
