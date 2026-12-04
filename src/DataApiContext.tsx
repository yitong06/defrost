import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { DataApi } from './types/ui';
import { createFirebaseDataApi } from './services/firebaseDataApi';

const DataApiContext = createContext<DataApi | null>(null);

export function DataApiProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => createFirebaseDataApi(), []);
  return <DataApiContext.Provider value={api}>{children}</DataApiContext.Provider>;
}

export function useDataApi(): DataApi {
  const api = useContext(DataApiContext);
  if (!api) {
    throw new Error('useDataApi must be used inside a DataApiProvider');
  }
  return api;
}
