import type { ReactNode } from 'react';
import { NAV_ITEMS, type RouteName } from './Sidebar';
import { AccountMenu } from './AccountMenu';
import type { AccountStatus } from '../services/auth';

interface PageLayoutProps {
  route: RouteName;
  onNavigate: (route: RouteName) => void;
  /** Live auth status for the header account area. */
  account: AccountStatus | null;
  /** True while initial auth restoration is still in flight. */
  accountLoading?: boolean;
  /** Block account switching (camera / reference recording screens). */
  accountDisabled?: boolean;
  children: ReactNode;
}

/**
 * MedBridge-style layout: sticky top header with the logo, horizontal
 * nav pills and the account area (guest chip + Sign in, or profile
 * dropdown), full-width content below. Same routes, colours and features
 * as the previous sidebar layout — only the chrome changes.
 */
export function PageLayout({
  route,
  onNavigate,
  account,
  accountLoading = false,
  accountDisabled = false,
  children,
}: PageLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-6 py-3">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex shrink-0 items-center gap-3 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            aria-label="DeFrost home"
          >
            <img src="/defrost-icon.png" alt="" className="h-11 w-11" />
            <div className="hidden sm:block">
              <p className="text-xl font-bold leading-tight text-sky-700">DeFrost</p>
              <p className="text-sm leading-tight text-slate-500">
                Unfreeze your potential.
              </p>
            </div>
          </button>
          <nav className="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto">
            {NAV_ITEMS.map((item) => {
              const active = route === item.route;
              return (
                <button
                  key={item.route}
                  onClick={() => onNavigate(item.route)}
                  aria-current={active ? 'page' : undefined}
                  className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2.5 text-base transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 ${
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
          <AccountMenu status={account} loading={accountLoading} disabled={accountDisabled} />
        </div>
      </header>
      <main className="flex-1 px-6 py-10">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-5">
          <p className="text-base text-slate-500">
            Your video stays on your device and is never uploaded.
          </p>
          <p className="text-base text-slate-400">
            DeFrost — guided frozen shoulder rehabilitation
          </p>
        </div>
      </footer>
    </div>
  );
}
