import { useState } from 'react';
import { PageLayout } from './components/PageLayout';
import type { RouteName } from './components/Sidebar';
import { DataApiProvider } from './DataApiContext';
import { Home } from './screens/Home';
import { PainCheckIn } from './screens/PainCheckIn';
import { Pause } from './screens/Pause';
import { CameraScreen } from './screens/CameraScreen';
import { PainDiary } from './screens/PainDiary';
import { ComingSoon } from './screens/ComingSoon';
import { ShareWithPhysio } from './screens/ShareWithPhysio';

export default function App() {
  const [route, setRoute] = useState<RouteName>('home');
  const [comingSoonTitle, setComingSoonTitle] = useState('');

  function navigate(next: RouteName) {
    if (next === 'my-progress') {
      setComingSoonTitle('My progress');
      setRoute('coming-soon');
      return;
    }
    setRoute(next);
  }

  return (
    <DataApiProvider>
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
          <CameraScreen reference={null} onBackToHome={() => setRoute('home')} />
        )}
        {route === 'pain-diary' && <PainDiary />}
        {route === 'share-with-physio' && (
          <ShareWithPhysio onBack={() => setRoute('home')} />
        )}
        {route === 'coming-soon' && (
          <ComingSoon title={comingSoonTitle} onBack={() => setRoute('home')} />
        )}
      </PageLayout>
    </DataApiProvider>
  );
}
