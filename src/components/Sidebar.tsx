export type RouteName =
  | 'home'
  | 'start-session'
  | 'pain-diary'
  | 'my-progress'
  | 'share-with-physio'
  | 'coming-soon'
  | 'pause'
  | 'camera-placeholder';

export const NAV_ITEMS: { route: RouteName; label: string }[] = [
  { route: 'home', label: 'Home' },
  { route: 'start-session', label: 'Start session' },
  { route: 'pain-diary', label: 'Pain diary' },
  { route: 'my-progress', label: 'My progress' },
  { route: 'share-with-physio', label: 'Share with physio' },
];
