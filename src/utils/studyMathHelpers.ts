import type { LastActivityState, UserProgress, WeaknessRecord } from '../types/content';

export const APP_TIMEZONE = 'Asia/Kolkata';

export function toNonNegInt(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(0, Math.round(value)));
}

export function toValidDocId(
  raw: string | null | undefined,
  fallback = 'UNRESOLVED',
  maxLen = 128,
): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, maxLen);
  return cleaned || fallback;
}

export function toBoundedChapterId(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').trim().slice(0, 64);
  return cleaned || 'UNRESOLVED';
}

export function sanitizeBoundedStrings(arr: unknown, maxCount: number, maxLen = 128): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().slice(0, maxLen))
    .slice(0, maxCount);
}

export function sanitizeBoundedStringMap(
  obj: unknown,
  maxEntries: number,
  maxKeyLen = 64,
  maxValLen = 16,
): Record<string, string> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const entries: Array<[string, string]> = [];
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    if (entries.length >= maxEntries) break;
    const key = rawKey.trim().slice(0, maxKeyLen);
    if (!key || typeof rawVal !== 'string') continue;
    entries.push([key, rawVal.trim().slice(0, maxValLen)]);
  }
  return Object.fromEntries(entries);
}

export function sanitizeChapterSolvedCounts(obj: unknown): Record<string, number> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const entries: Array<[string, number]> = [];
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    if (entries.length >= 40) break;
    const key = rawKey.trim().slice(0, 64);
    if (!key) continue;
    entries.push([key, toNonNegInt(rawVal)]);
  }
  return Object.fromEntries(entries);
}

const VALID_LAST_ACTIVITY_TYPES = new Set<LastActivityState['type']>([
  'PRACTICE',
  'RAPID10',
  'MOCK',
  'CONCEPT',
  'PYQ',
]);

const VALID_LAST_ACTIVITY_TABS = new Set<LastActivityState['tab']>([
  'dashboard',
  'concepts',
  'practice',
  'rapid10',
  'mock',
  'pyq_index',
  'weakness',
  'daily_log',
]);

export function sanitizeLastActivity(
  activity: Omit<LastActivityState, 'updatedAtMs'> | LastActivityState | null | undefined,
): LastActivityState | undefined {
  if (!activity || typeof activity !== 'object') return undefined;
  if (!VALID_LAST_ACTIVITY_TYPES.has(activity.type) || !VALID_LAST_ACTIVITY_TABS.has(activity.tab)) {
    return undefined;
  }
  const clean: LastActivityState = {
    type: activity.type,
    tab: activity.tab,
    title:
      typeof activity.title === 'string' && activity.title.trim()
        ? activity.title.trim().slice(0, 180)
        : 'Study Session',
    updatedAtMs:
      'updatedAtMs' in activity && typeof activity.updatedAtMs === 'number' && Number.isFinite(activity.updatedAtMs)
        ? Math.max(0, Math.round(activity.updatedAtMs))
        : Date.now(),
  };
  if (typeof activity.subtitle === 'string' && activity.subtitle.trim()) {
    clean.subtitle = activity.subtitle.trim().slice(0, 200);
  }
  if (typeof activity.sessionId === 'string' && activity.sessionId.trim()) {
    clean.sessionId = activity.sessionId.trim().slice(0, 128);
  }
  if (typeof activity.chapterId === 'string' && activity.chapterId.trim()) {
    clean.chapterId = activity.chapterId.trim().slice(0, 64);
  }
  if (typeof activity.conceptId === 'string' && activity.conceptId.trim()) {
    clean.conceptId = activity.conceptId.trim().slice(0, 64);
  }
  if (typeof activity.canonicalId === 'string' && activity.canonicalId.trim()) {
    clean.canonicalId = activity.canonicalId.trim().slice(0, 64);
  }
  if (typeof activity.currentIndex === 'number' && Number.isFinite(activity.currentIndex)) {
    clean.currentIndex = Math.max(0, Math.min(199, Math.round(activity.currentIndex)));
  }
  if (typeof activity.totalCount === 'number' && Number.isFinite(activity.totalCount)) {
    clean.totalCount = Math.max(0, Math.min(200, Math.round(activity.totalCount)));
  }
  return clean;
}

export function normalizeUserProgressPayload(
  uid: string,
  existing: Partial<UserProgress> | Record<string, unknown> | null | undefined,
  overrides: Partial<Omit<UserProgress, 'uid' | 'updatedAt'>> = {},
): Omit<UserProgress, 'updatedAt'> {
  const src = existing && typeof existing === 'object' ? (existing as Partial<UserProgress>) : {};
  const mergedLastActivity =
    overrides.lastActivity !== undefined
      ? sanitizeLastActivity(overrides.lastActivity)
      : sanitizeLastActivity(src.lastActivity);

  const normalized: Omit<UserProgress, 'updatedAt'> = {
    uid,
    pyqsSolved: toNonNegInt(overrides.pyqsSolved ?? src.pyqsSolved),
    pyqsAttempted: toNonNegInt(overrides.pyqsAttempted ?? src.pyqsAttempted),
    correctCount: toNonNegInt(overrides.correctCount ?? src.correctCount),
    incorrectCount: toNonNegInt(overrides.incorrectCount ?? src.incorrectCount),
    skippedCount: toNonNegInt(overrides.skippedCount ?? src.skippedCount),
    totalStudySeconds: toNonNegInt(overrides.totalStudySeconds ?? src.totalStudySeconds),
    currentStreak: toNonNegInt(overrides.currentStreak ?? src.currentStreak),
    longestStreak: toNonNegInt(overrides.longestStreak ?? src.longestStreak),
    lastStudyDate:
      typeof (overrides.lastStudyDate ?? src.lastStudyDate) === 'string'
        ? String(overrides.lastStudyDate ?? src.lastStudyDate).trim().slice(0, 16)
        : '',
    completedConceptIds: sanitizeBoundedStrings(
      overrides.completedConceptIds ?? src.completedConceptIds,
      100,
      128,
    ),
    chapterSolvedCounts: sanitizeChapterSolvedCounts(
      overrides.chapterSolvedCounts ?? src.chapterSolvedCounts,
    ),
  };

  if (mergedLastActivity) {
    normalized.lastActivity = mergedLastActivity;
  }

  return normalized;
}

export function isOfflineOrUnavailableError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string'
      ? (error as { code: string }).code.toLowerCase()
      : '';
  if (code.includes('unavailable') || code.includes('network')) {
    return true;
  }
  const msg =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string'
        ? (error as { message: string }).message
        : typeof error === 'string'
          ? error
          : '';
  const lower = msg.toLowerCase();
  return (
    lower.includes('client is offline') ||
    lower.includes('could not reach cloud firestore') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  );
}

export function toSortMillis(ts: unknown): number {
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const n = Date.parse(ts);
    return Number.isNaN(n) ? 0 : n;
  }
  if (
    ts &&
    typeof ts === 'object' &&
    'seconds' in ts &&
    typeof (ts as { seconds: unknown }).seconds === 'number'
  ) {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return 0;
}

export function sortByCreatedDesc<T extends { createdAt?: unknown }>(rows: T[], maxRows: number): T[] {
  return [...rows]
    .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
    .slice(0, Math.max(0, maxRows));
}

export function sortByDateKeyDesc<T extends { dateKey: string }>(rows: T[], maxRows: number): T[] {
  return [...rows]
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
    .slice(0, Math.max(0, maxRows));
}

export function getTodayDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getPreviousDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return dt.toISOString().slice(0, 10);
}

export function computeWeaknessClassification(params: {
  attempts: number;
  correct: number;
  incorrect: number;
  recentOutcomes: string[];
}): {
  accuracy: number;
  classification: WeaknessRecord['classification'];
  confidence: WeaknessRecord['confidence'];
} {
  const { attempts, correct, incorrect, recentOutcomes } = params;
  const graded = correct + incorrect;
  const accuracy = graded > 0 ? Math.round((correct / graded) * 1000) / 10 : 0;

  if (attempts < 3 || graded < 3) {
    return {
      accuracy,
      classification: 'INSUFFICIENT_EVIDENCE',
      confidence: 'LOW',
    };
  }

  const confidence: WeaknessRecord['confidence'] = attempts >= 6 ? 'HIGH' : 'MEDIUM';
  const lastThree = recentOutcomes.slice(-3);
  const recentCorrectCount = lastThree.filter((o) => o === 'CORRECT').length;

  if (accuracy >= 75) {
    return { accuracy, classification: 'STRONG', confidence };
  }
  if (accuracy < 55) {
    return {
      accuracy,
      classification: lastThree.length === 3 && recentCorrectCount >= 2 ? 'IMPROVING' : 'WEAK',
      confidence,
    };
  }
  return {
    accuracy,
    classification: recentCorrectCount >= 2 ? 'IMPROVING' : incorrect >= 2 ? 'WEAK' : 'IMPROVING',
    confidence,
  };
}
