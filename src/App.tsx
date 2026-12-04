import { useEffect, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider, useDataApi } from './DataApiContext';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { ReferenceSetup } from './screens/ReferenceSetup';
import { PainDiary } from './screens/PainDiary';
import { ComingSoon } from './screens/ComingSoon';
import type { MovementReferenceSequence, ReferencePoseRecord } from './movement/types';

function AppShell() {
  const dataApi = useDataApi();
  const [route, setRoute] = useState<RouteName>('home');
  const [comingSoonTitle, setComingSoonTitle] = useState('');
  const [reference, setReference] = useState<ReferencePoseRecord | null>(null);
  // In-memory blob URL of the uploaded reference video: it cannot survive a
  // page refresh; the saved landmark reference does (localStorage mock).
  const [referenceVideoUrl, setReferenceVideoUrl] = useState<string | null>(null);
  // Animated reference (Follow Yourself 2.0): recorded landmark sequence;
  // in-memory (blob-like lifetime) until Yonghee's storage lands.
  const [sequence, setSequence] = useState<MovementReferenceSequence | null>(null);

  useEffect(() => {
    let cancelled = false;
    void dataApi.getActiveReference().then((saved) => {
      if (!cancelled && saved) setReference(saved);
    });
    return () => {
      cancelled = true;
    };
  }, [dataApi]);

  function navigate(next: RouteName) {
    if (next === 'my-progress' || next === 'share-with-physio') {
      setComingSoonTitle(next === 'my-progress' ? 'My progress' : 'Share with physio');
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
          onReferenceSaved={handleReferenceSaved}
          onStartSession={() => setRoute('start-session')}
          onBackToHome={() => setRoute('home')}
        />
      )}
      {route === 'pain-diary' && <PainDiary />}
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
