export interface PainEntry {
  timestamp: number;
  painBefore: number;
  stopConditionReported: boolean;
}

export interface DataApi {
  savePainEntry(entry: PainEntry): Promise<void>;
  listPainEntries(): Promise<PainEntry[]>;
}
