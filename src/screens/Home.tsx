import { Activity, BookHeart, Camera, Share2, TrendingUp, Video } from 'lucide-react';
import type { RouteName } from '../components/Sidebar';

interface HomeProps {
  onNavigate: (route: RouteName) => void;
}

/**
 * MedBridge-style home: an eyebrow label + hero band, then a card grid
 * where each card has an icon thumbnail, title, description and a
 * category tag — same destinations, colours and features as before.
 */
const cards: {
  route: RouteName;
  title: string;
  description: string;
  tag: string;
  icon: typeof Activity;
}[] = [
  {
    route: 'start-session',
    title: 'Start session',
    description: 'Check in and begin today’s guided exercise.',
    tag: 'Daily practice',
    icon: Activity,
  },
  {
    route: 'exercises',
    title: 'Exercises',
    description: 'Pick a guided exercise and follow the moving ghost.',
    tag: 'Standard library',
    icon: Video,
  },
  {
    route: 'set-reference',
    title: 'My reference',
    description: 'Upload the movement your physiotherapist approved.',
    tag: 'My reference',
    icon: Camera,
  },
  {
    route: 'my-progress',
    title: 'My progress',
    description: 'See your recorded session history.',
    tag: 'Recovery',
    icon: TrendingUp,
  },
  {
    route: 'pain-diary',
    title: 'Pain diary',
    description: 'Review the pain notes you have recorded.',
    tag: 'Self-report',
    icon: BookHeart,
  },
  {
    route: 'share-with-physio',
    title: 'Share with physio',
    description: 'Send your records to your physiotherapist.',
    tag: 'Recovery passport',
    icon: Share2,
  },
];

export function Home({ onNavigate }: HomeProps) {
  return (
    <div>
      {/* Hero band (MedBridge-style eyebrow + heading + intro line). */}
      <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-sky-100 via-white to-white p-8 ring-1 ring-slate-200">
        <div className="flex flex-wrap items-center gap-4">
          <img
            src="/defrost-logo.png"
            alt="DeFrost — Unfreeze your potential"
            className="h-16 w-auto"
          />
          <p className="text-base font-semibold uppercase tracking-widest text-sky-700">
            Guided rehabilitation
          </p>
        </div>
        <h1 className="mt-2 text-4xl font-bold text-slate-800">
          Welcome to DeFrost
        </h1>
        <p className="mt-3 max-w-2xl text-xl text-slate-600">
          Your physiotherapist's guidance, between visits — follow your own
          recorded movement, safely and at your own pace.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            onClick={() => onNavigate('start-session')}
            className="min-h-[48px] rounded-full bg-sky-700 px-8 text-lg font-medium text-white shadow-sm transition-colors hover:bg-sky-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2"
          >
            Start today’s session
          </button>
          <button
            onClick={() => onNavigate('set-reference')}
            className="min-h-[48px] rounded-full bg-white px-8 text-lg font-medium text-slate-800 shadow-sm ring-1 ring-slate-300 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2"
          >
            Set up your reference
          </button>
        </div>
      </section>

      {/* Card grid with icon thumbnails + category tags. */}
      <section className="mt-10">
        <h2 className="text-2xl font-semibold text-slate-800">Your exercise plan</h2>
        <div className="mt-4 grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {cards.map(({ route, title, description, tag, icon: Icon }) => (
            <button
              key={route}
              onClick={() => onNavigate(route)}
              className="group flex flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 ring-slate-200 transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            >
              <div className="flex h-28 items-center justify-center bg-gradient-to-br from-sky-50 to-sky-100">
                <Icon
                  className="h-12 w-12 text-sky-700 transition-transform group-hover:scale-110"
                  aria-hidden
                />
              </div>
              <div className="flex flex-1 flex-col p-6">
                <span className="w-fit rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600">
                  {tag}
                </span>
                <h3 className="mt-3 text-2xl font-semibold text-slate-800">{title}</h3>
                <p className="mt-2 text-lg text-slate-600">{description}</p>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
