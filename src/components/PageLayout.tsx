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
 * MedBridge-style layout: sticky top header with the logo, nav pills and
 * the account area (guest chip + Sign in, or profile dropdown),
 * full-width content below.
 *
 * Responsive header strategy: the nav NEVER shares the brand row below 2xl
 * — squeezed inline it overlapped the brand text and clipped the last
 * items on laptop widths. Below 2xl (phones through desktops) the nav is
 * a full-width left-right scroll strip on its own row under the brand,
 * so the logo is never blocked; at 2xl+ it sits inline, centred.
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
        {/* Top row: brand + account only. */}
        <div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-3 py-2 sm:gap-4 sm:px-6 sm:py-3">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex shrink-0 items-center gap-2 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 sm:gap-3"
            aria-label="DeFrost home"
          >
            <img src="/defrost-icon.png" alt="" className="h-9 w-9 sm:h-11 sm:w-11" />
            <div className="hidden sm:block">
              <p className="text-xl font-bold leading-tight text-sky-700">DeFrost</p>
              <p className="text-sm leading-tight text-slate-500">
                Unfreeze your potential.
              </p>
            </div>
          </button>

          {/* xl+ only: nav inline, centred — genuinely room beside the
              brand and account at wide viewports. */}
          <nav
            aria-label="Main navigation"
            className="hidden min-w-0 flex-1 items-center justify-center gap-1 2xl:flex"
          >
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
          <div className="flex-1 2xl:hidden" />
          <AccountMenu status={account} loading={accountLoading} disabled={accountDisabled} />
        </div>
        {/* Below xl: full-width left-right scroll strip under the brand
            row. The logo is never overlapped; later nav items are reached
            by scrolling/swiping (hidden scrollbar, no arrow buttons). */}
        <nav
          aria-label="Main navigation"
          className="flex items-center gap-1 overflow-x-auto border-t border-slate-100 px-3 py-1.5 [scrollbar-width:none] 2xl:hidden [&::-webkit-scrollbar]:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const active = route === item.route;
            return (
              <button
                key={item.route}
                onClick={() => onNavigate(item.route)}
                aria-current={active ? 'page' : undefined}
                className={`shrink-0 whitespace-nowrap rounded-full px-3 py-2 text-base transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 ${
                  active
                    ? 'bg-sky-100 font-semibold text-sky-800'
                    : 'text-slate-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>
      <main className="flex-1 px-3 py-6 sm:px-6 sm:py-10">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-6 sm:py-5">
          <p className="text-base text-slate-500">
            Your video stays on your device and is never uploaded.
          </p>
          <p className="text-sm text-slate-400 sm:text-base">
            DeFrost — guided frozen shoulder rehabilitation
          </p>
        </div>
      </footer>
    </div>
  );
}
