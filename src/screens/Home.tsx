import { Activity, BookHeart, Camera, Share2, TrendingUp } from 'lucide-react';
import type { RouteName } from '../components/Sidebar';

interface HomeProps {
  onNavigate: (route: RouteName) => void;
}

const cards: { route: RouteName; title: string; description: string; icon: typeof Activity }[] = [
  {
    route: 'start-session',
    title: 'Start session',
    description: 'Check in and begin today’s guided exercise.',
    icon: Activity,
  },
  {
    route: 'pain-diary',
    title: 'Pain diary',
    description: 'Review the pain notes you have recorded.',
    icon: BookHeart,
  },
  {
    route: 'my-progress',
    title: 'My progress',
    description: 'See your recorded session history.',
    icon: TrendingUp,
  },
  {
    route: 'share-with-physio',
    title: 'Share with physio',
    description: 'Send your records to your physiotherapist.',
    icon: Share2,
  },
  {
    route: 'set-reference',
    title: 'Set up reference',
    description: 'Record the movement your physiotherapist approved.',
    icon: Camera,
  },
];

export function Home({ onNavigate }: HomeProps) {
  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Welcome to DeFrost</h1>
      <p className="mt-3 text-xl text-slate-600">
        Your physiotherapist's guidance, between visits
      </p>
      <div className="mt-10 grid grid-cols-2 gap-6 xl:grid-cols-3">
        {cards.map(({ route, title, description, icon: Icon }) => (
          <button
            key={route}
            onClick={() => onNavigate(route)}
            className="rounded-2xl bg-white p-8 text-left shadow-sm ring-1 ring-slate-200 transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
          >
            <Icon className="h-10 w-10 text-sky-700" aria-hidden />
            <h2 className="mt-4 text-2xl font-semibold text-slate-800">{title}</h2>
            <p className="mt-2 text-lg text-slate-600">{description}</p>
          </button>
        ))}
      </div>
    </div>
  );
}
