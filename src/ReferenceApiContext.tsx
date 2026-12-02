import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ReferenceApi } from './types/ui';
import { createMockReferenceApi } from './mock/mockReferenceApi';

const ReferenceApiContext = createContext<ReferenceApi | null>(null);

export function ReferenceApiProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => createMockReferenceApi(), []);
  return (
    <ReferenceApiContext.Provider value={api}>
      {children}
    </ReferenceApiContext.Provider>
  );
}

export function useReferenceApi(): ReferenceApi {
  const api = useContext(ReferenceApiContext);
  if (!api) {
    throw new Error('useReferenceApi must be used inside a ReferenceApiProvider');
  }
  return api;
}
