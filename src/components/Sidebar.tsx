export type RouteName =
  | 'home'
  | 'start-session'
  | 'exercises'
  | 'pain-diary'
  | 'my-progress'
  | 'share-with-physio'
  | 'coming-soon'
  | 'pause'
  | 'camera'
  | 'set-reference'
  | 'post-session';

export const NAV_ITEMS: { route: RouteName; label: string }[] = [
  { route: 'home', label: 'Home' },
  { route: 'start-session', label: 'Start session' },
  { route: 'exercises', label: 'Exercises' },
  { route: 'pain-diary', label: 'Pain diary' },
  { route: 'set-reference', label: 'My reference' },
  { route: 'my-progress', label: 'My progress' },
  { route: 'share-with-physio', label: 'Share with physio' },
];
