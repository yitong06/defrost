import { parseReference, serialiseReference } from '../movement/referenceRecording';
import type { DataApi, PainEntry, SessionSummaryEntry } from '../types/ui';
import type { SaveOutcome } from '../services/writeQueue';
import { sortUnknownLast } from '../services/analytics';
import type { ReferencePoseRecord, ShoulderSide } from '../movement/types';
import type { PatientAssessment } from '../services/assessment';
import type { ReferenceBundle } from '../services/referencePersistence';

const sampleEntries: PainEntry[] = [
  { timestamp: Date.parse('2026-11-30T09:15:00'), painBefore: 6, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-01T10:02:00'), painBefore: 5, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-02T08:40:00'), painBefore: 7, stopConditionReported: true },
];

const REFERENCE_STORAGE_KEY = 'defrost-active-reference-pose';
const SESSIONS_STORAGE_KEY = 'defrost-session-summaries';
const ASSESSMENTS_STORAGE_KEY = 'defrost-patient-assessments';
const SEQUENCE_STORAGE_KEY = 'defrost-active-movement-sequence';

function assessmentDocId(exerciseId: string, side: ShoulderSide): string {
  return `${exerciseId}:${side}`;
}

function readStoredAssessments(): Record<string, PatientAssessment> {
  try {
    const json = window.localStorage.getItem(ASSESSMENTS_STORAGE_KEY);
    if (!json) return {};
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, PatientAssessment>)
      : {};
  } catch {
    return {};
  }
}

export function createMockDataApi(): DataApi {
  const entries: PainEntry[] = [...sampleEntries];
  const sessions: SessionSummaryEntry[] = readStoredSessions();
  const assessments: Record<string, PatientAssessment> = readStoredAssessments();
  const outcomeListeners: Array<(outcome: SaveOutcome) => void> = [];

  function persistAssessments(): void {
    window.localStorage.setItem(ASSESSMENTS_STORAGE_KEY, JSON.stringify(assessments));
  }

  return {
    async savePainEntry(entry: PainEntry): Promise<SaveOutcome> {
      entries.push(entry);
      return { status: 'saved', recordId: `mock-${entries.length}` };
    },
    async listPainEntries(): Promise<PainEntry[]> {
      return sortUnknownLast(entries);
    },
    async saveReferencePose(reference: ReferencePoseRecord): Promise<void> {
      // Mock-only local persistence so the reference survives a page
      // refresh; the backend implementation replaces this.
      window.localStorage.setItem(REFERENCE_STORAGE_KEY, serialiseReference(reference));
    },
    async getActiveReference(): Promise<ReferencePoseRecord | null> {
      const json = window.localStorage.getItem(REFERENCE_STORAGE_KEY);
      if (!json) return null;
      return parseReference(json);
    },

    async deleteReferencePose(): Promise<void> {
      window.localStorage.removeItem(REFERENCE_STORAGE_KEY);
    },

    async saveSessionSummary(summary: SessionSummaryEntry): Promise<SaveOutcome> {
      // Mock-only local persistence so session history survives a page
      // refresh; the backend implementation replaces this.
      sessions.push(summary);
      window.localStorage.setItem(
        SESSIONS_STORAGE_KEY,
        JSON.stringify(sessions.slice(-200)),
      );
      return { status: 'saved', recordId: summary.sessionId };
    },
    async listSessionSummaries(): Promise<SessionSummaryEntry[]> {
      return sortUnknownLast(sessions);
    },

    async getAssessment(exerciseId, shoulderSide): Promise<PatientAssessment | null> {
      return assessments[assessmentDocId(exerciseId, shoulderSide)] ?? null;
    },

    async establishBaseline(exerciseId, shoulderSide, measuredAngleDeg): Promise<PatientAssessment> {
      const key = assessmentDocId(exerciseId, shoulderSide);
      const existing = assessments[key];
      if (existing && existing.baselineAngleDeg !== null) {
        return existing; // established ONCE — idempotent, like the service
      }
      const now = Date.now();
      const updated: PatientAssessment = existing
        ? { ...existing, baselineAngleDeg: measuredAngleDeg, establishedAt: now, updatedAt: now }
        : {
            exerciseId,
            shoulderSide,
            baselineAngleDeg: measuredAngleDeg,
            establishedAt: now,
            prescribedTargetDeg: null,
            updatedAt: now,
          };
      assessments[key] = updated;
      persistAssessments();
      return updated;
    },

    async setPrescribedTarget(exerciseId, shoulderSide, targetDeg): Promise<PatientAssessment> {
      const key = assessmentDocId(exerciseId, shoulderSide);
      const existing = assessments[key];
      const now = Date.now();
      const updated: PatientAssessment = existing
        ? { ...existing, prescribedTargetDeg: targetDeg, updatedAt: now }
        : {
            exerciseId,
            shoulderSide,
            baselineAngleDeg: null,
            establishedAt: null,
            prescribedTargetDeg: targetDeg,
            updatedAt: now,
          };
      assessments[key] = updated;
      persistAssessments();
      return updated;
    },

    async deleteAssessment(exerciseId, shoulderSide): Promise<void> {
      delete assessments[assessmentDocId(exerciseId, shoulderSide)];
      persistAssessments();
    },

    async saveReferenceBundle(bundle: ReferenceBundle): Promise<void> {
      // Mirror of the backend's atomic semantics for local development.
      window.localStorage.setItem(REFERENCE_STORAGE_KEY, serialiseReference(bundle.static));
      if (bundle.sequence !== null) {
        window.localStorage.setItem(SEQUENCE_STORAGE_KEY, JSON.stringify(bundle.sequence));
      } else {
        window.localStorage.removeItem(SEQUENCE_STORAGE_KEY);
      }
    },

    async deleteReferenceBundle(): Promise<void> {
      window.localStorage.removeItem(REFERENCE_STORAGE_KEY);
      window.localStorage.removeItem(SEQUENCE_STORAGE_KEY);
    },

    subscribeToSaveOutcomes(listener) {
      // Mock: saves are immediate, so the listener is simply registered
      // (and immediately hears nothing) — the contract shape is what the
      // frontend integrates against.
      outcomeListeners.push(listener);
      return () => {
        const idx = outcomeListeners.indexOf(listener);
        if (idx >= 0) outcomeListeners.splice(idx, 1);
      };
    },
  };
}

function readStoredSessions(): SessionSummaryEntry[] {
  try {
    const json = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!json) return [];
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as SessionSummaryEntry[]) : [];
  } catch {
    return [];
  }
}
