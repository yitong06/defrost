import type { ReactNode } from 'react';
import { NAV_ITEMS, type RouteName } from './Sidebar';

interface PageLayoutProps {
  route: RouteName;
  onNavigate: (route: RouteName) => void;
  children: ReactNode;
}

export function PageLayout({ route, onNavigate, children }: PageLayoutProps) {
  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="flex w-[260px] shrink-0 flex-col border-r border-slate-200 bg-white px-4 py-6">
        <div className="px-3 pb-6">
          <span className="text-2xl font-bold text-sky-700">DeFrost</span>
          <p className="mt-1 text-base text-slate-500">Unfreeze your potential.</p>
        </div>
        <nav className="flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const active = route === item.route;
            return (
              <button
                key={item.route}
                onClick={() => onNavigate(item.route)}
                aria-current={active ? 'page' : undefined}
                className={`min-h-[48px] rounded-xl px-3 text-left text-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 ${
                  active
                    ? 'bg-sky-100 font-semibold text-sky-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </aside>
      <main className="flex-1 px-8 py-10">
        <div className="mx-auto w-full max-w-[960px]">{children}</div>
      </main>
    </div>
  );
}
