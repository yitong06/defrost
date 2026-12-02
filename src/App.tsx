import { useEffect, useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider } from './DataApiContext';
import { ReferenceApiProvider, useReferenceApi } from './ReferenceApiContext';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { ReferenceScreen } from './screens/ReferenceScreen';
import { PainDiary } from './screens/PainDiary';
import { ComingSoon } from './screens/ComingSoon';
import type { ReferencePoseRecord } from './movement/types';

function AppShell() {
  const referenceApi = useReferenceApi();
  const [route, setRoute] = useState<RouteName>('home');
  const [comingSoonTitle, setComingSoonTitle] = useState('');
  const [reference, setReference] = useState<ReferencePoseRecord | null>(null);

  useEffect(() => {
    let cancelled = false;
    void referenceApi.loadReference().then((saved) => {
      if (!cancelled && saved) setReference(saved);
    });
    return () => {
      cancelled = true;
    };
  }, [referenceApi]);

  function navigate(next: RouteName) {
    if (next === 'my-progress' || next === 'share-with-physio') {
      setComingSoonTitle(next === 'my-progress' ? 'My progress' : 'Share with physio');
      setRoute('coming-soon');
      return;
    }
    setRoute(next);
  }

  return (
    <PageLayout route={route} onNavigate={navigate}>
      {route === 'home' && <Home onNavigate={navigate} />}
      {route === 'start-session' && (
        <PainCheckIn
          onBack={() => setRoute('home')}
          onStopCondition={() => setRoute('pause')}
          onContinue={() => setRoute('camera-placeholder')}
        />
      )}
      {route === 'pause' && <Pause onBackToHome={() => setRoute('home')} />}
      {route === 'camera-placeholder' && (
        <CameraScreen reference={reference} onBackToHome={() => setRoute('home')} />
      )}
      {route === 'reference' && (
        <ReferenceScreen
          reference={reference}
          onReferenceSaved={(record) => setReference(record)}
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
      <ReferenceApiProvider>
        <AppShell />
      </ReferenceApiProvider>
    </DataApiProvider>
  );
}
