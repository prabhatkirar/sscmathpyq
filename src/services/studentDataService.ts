import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  BookmarkEntry,
  CanonicalQuestion,
  ContentReviewOverride,
  DailyLogEntry,
  ExamFamily,
  LastActivityState,
  MockAttempt,
  PracticeSession,
  QuestionLedgerEntry,
  Rapid10Session,
  StudySessionLog,
  UserProgress,
  WeaknessRecord,
} from '../types/content';

import {
  APP_TIMEZONE,
  computeWeaknessClassification,
  getPreviousDateKey,
  getTodayDateKey,
  normalizeUserProgressPayload,
  sanitizeBoundedStringMap,
  sanitizeBoundedStrings,
  sanitizeLastActivity,
  sortByCreatedDesc,
  sortByDateKeyDesc,
  toBoundedChapterId,
  toNonNegInt,
  toSortMillis,
  toValidDocId,
} from '../utils/studyMathHelpers';

export {
  APP_TIMEZONE,
  computeWeaknessClassification,
  getPreviousDateKey,
  getTodayDateKey,
  sortByCreatedDesc,
  sortByDateKeyDesc,
  toSortMillis,
  toValidDocId,
};

const GUEST_STORAGE_KEY = 'ssc_math_guest_data_v1';

const progressWriteQueues = new Map<string, Promise<void>>();

function enqueueProgressWrite<T>(uid: string, task: () => Promise<T>): Promise<T> {
  const prev = progressWriteQueues.get(uid) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  progressWriteQueues.set(uid, tail);
  return run;
}

function isGuestUid(uid: string | null | undefined): uid is null | undefined | 'guest' {
  return !uid || uid === 'guest';
}

export function isVerifiedAnswerStatus(status: string | undefined): boolean {
  return (
    status === 'SOURCE_VERIFIED' ||
    status === 'MATHEMATICALLY_VERIFIED' ||
    status === 'VERIFIED_TEXT'
  );
}

interface GuestStoreState {
  progress: UserProgress;
  ledger: Record<string, QuestionLedgerEntry>;
  practiceSessions: Record<string, PracticeSession>;
  rapid10Sessions: Record<string, Rapid10Session>;
  mockAttempts: Record<string, MockAttempt>;
  studySessions: Record<string, StudySessionLog>;
  dailyLogs: Record<string, DailyLogEntry>;
  weaknessRecords: Record<string, WeaknessRecord>;
  bookmarks: Record<string, BookmarkEntry>;
}

function createEmptyGuestState(): GuestStoreState {
  return {
    progress: {
      uid: 'guest',
      pyqsSolved: 0,
      pyqsAttempted: 0,
      correctCount: 0,
      incorrectCount: 0,
      skippedCount: 0,
      totalStudySeconds: 0,
      currentStreak: 0,
      longestStreak: 0,
      lastStudyDate: '',
      completedConceptIds: [],
      chapterSolvedCounts: {},
    },
    ledger: {},
    practiceSessions: {},
    rapid10Sessions: {},
    mockAttempts: {},
    studySessions: {},
    dailyLogs: {},
    weaknessRecords: {},
    bookmarks: {},
  };
}

function readGuestStore(): GuestStoreState {
  if (typeof window === 'undefined') return createEmptyGuestState();
  try {
    const raw = localStorage.getItem(GUEST_STORAGE_KEY);
    if (!raw) return createEmptyGuestState();
    const parsed = JSON.parse(raw) as Partial<GuestStoreState>;
    const empty = createEmptyGuestState();
    return {
      progress: parsed.progress ?? empty.progress,
      ledger: parsed.ledger ?? {},
      practiceSessions: parsed.practiceSessions ?? {},
      rapid10Sessions: parsed.rapid10Sessions ?? {},
      mockAttempts: parsed.mockAttempts ?? {},
      studySessions: parsed.studySessions ?? {},
      dailyLogs: parsed.dailyLogs ?? {},
      weaknessRecords: parsed.weaknessRecords ?? {},
      bookmarks: parsed.bookmarks ?? {},
    };
  } catch {
    return createEmptyGuestState();
  }
}

function writeGuestStore(state: GuestStoreState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getUserProgress(uid: string | null | undefined): Promise<UserProgress | null> {
  if (isGuestUid(uid)) {
    return readGuestStore().progress;
  }
  const path = `user_progress/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'user_progress', uid));
    return snap.exists() ? (snap.data() as UserProgress) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveLastActivity(
  uid: string | null | undefined,
  activity: Omit<LastActivityState, 'updatedAtMs'>,
): Promise<void> {
  const clean = sanitizeLastActivity(activity);
  if (!clean) return;
  if (isGuestUid(uid)) {
    const store = readGuestStore();
    store.progress = {
      ...store.progress,
      lastActivity: clean,
    };
    writeGuestStore(store);
    return;
  }

  const ref = doc(db, 'user_progress', uid);
  const path = `user_progress/${uid}`;
  await enqueueProgressWrite(uid, async () => {
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const normalized = normalizeUserProgressPayload(
          uid,
          snap.exists() ? (snap.data() as Record<string, unknown>) : null,
          { lastActivity: clean },
        );
        tx.set(ref, {
          ...normalized,
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function getLedgerEntries(uid: string | null | undefined): Promise<QuestionLedgerEntry[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().ledger ?? {});
  }
  const path = `question_history/${uid}/ledger`;
  try {
    const q = query(collection(db, 'question_history', uid, 'ledger'), where('uid', '==', uid), limit(3500));
    const snap = await getDocs(q);
    return (snap?.docs ?? []).map((d) => d.data() as QuestionLedgerEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/**
 * Atomically reserves questions in question_history/{uid}/ledger inside a Firestore transaction
 * (or localStorage ledger for Guest users) to prevent duplicate allocation across sessions.
 */
export async function reserveQuestionsAtomically(params: {
  uid: string | null | undefined;
  sessionId: string;
  mode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  candidates: CanonicalQuestion[];
  targetCount: number;
}): Promise<CanonicalQuestion[]> {
  const { uid, sessionId, mode, candidates = [], targetCount } = params;
  const safeCandidates = Array.isArray(candidates) ? candidates : [];
  const reserved: CanonicalQuestion[] = [];
  const batchLimit = Math.min(safeCandidates.length, 40);
  const chunk = safeCandidates.slice(0, batchLimit);

  const safeSessionId = toValidDocId(sessionId, 'session');

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    for (let i = 0; i < chunk.length && reserved.length < targetCount; i++) {
      const q = chunk[i];
      const safeCanonicalId = toValidDocId(q.canonicalId, 'UNRESOLVED');
      if (store.ledger[safeCanonicalId]) continue;
      reserved.push(q);
      store.ledger[safeCanonicalId] = {
        uid: 'guest',
        canonicalId: safeCanonicalId,
        status: 'ALLOCATED',
        allocatedSessionId: safeSessionId,
        allocatedMode: mode,
        lastAnswer: '',
        lastOutcome: 'UNATTEMPTED',
        attemptCount: 0,
        timeSpentSec: 0,
        conceptId: toValidDocId(q.conceptId, 'UNRESOLVED', 64),
        chapterId: toBoundedChapterId(q.chapterId),
        allocatedAt: now,
        updatedAt: now,
      };
    }
    writeGuestStore(store);
    return reserved;
  }

  try {
    await runTransaction(db, async (tx) => {
      const safeChunk = chunk.map((q) => ({
        q,
        safeCanonicalId: toValidDocId(q.canonicalId, 'UNRESOLVED'),
      }));
      const refs = safeChunk.map((item) => doc(db, 'question_history', uid, 'ledger', item.safeCanonicalId));
      const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));

      for (let i = 0; i < safeChunk.length && reserved.length < targetCount; i++) {
        const { q, safeCanonicalId } = safeChunk[i];
        const snap = snaps[i];
        if (snap.exists()) {
          continue;
        }
        reserved.push(q);
        tx.set(refs[i], {
          uid,
          canonicalId: safeCanonicalId,
          status: 'ALLOCATED',
          allocatedSessionId: safeSessionId,
          allocatedMode: mode,
          lastAnswer: '',
          lastOutcome: 'UNATTEMPTED',
          attemptCount: 0,
          timeSpentSec: 0,
          conceptId: toValidDocId(q.conceptId, 'UNRESOLVED', 64),
          chapterId: toBoundedChapterId(q.chapterId),
          allocatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `question_history/${uid}/ledger`);
  }

  return reserved;
}

/**
 * Records an actual question attempt/completion outcome and atomically updates:
 * - question_history/{uid}/ledger/{canonicalId}
 * - user_progress/{uid}
 * - daily_logs/{uid}/days/{dateKey}
 * - weakness_records/{uid}/concepts/{conceptId}
 */
export async function recordQuestionAttempt(params: {
  uid: string | null | undefined;
  question: CanonicalQuestion;
  sessionId: string;
  mode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  selectedOption: string;
  outcome: 'CORRECT' | 'INCORRECT' | 'SKIPPED';
  timeSpentSec: number;
  formulaErrorSuspected?: boolean;
}): Promise<void> {
  const {
    uid,
    question,
    sessionId,
    mode,
    selectedOption,
    outcome,
    timeSpentSec,
    formulaErrorSuspected = false,
  } = params;

  const dateKey = getTodayDateKey();
  const prevDateKey = getPreviousDateKey(dateKey);
  const safeCanonicalId = toValidDocId(question.canonicalId, 'UNRESOLVED');
  const safeSessionId = toValidDocId(sessionId, 'session');
  const conceptId = toValidDocId(question.conceptId, 'UNRESOLVED', 64);
  const chapterId = toBoundedChapterId(question.chapterId);
  const deltaSec = Math.max(0, Math.round(timeSpentSec));

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existingLedger = store.ledger[safeCanonicalId];
    const wasAlreadyCompleted = existingLedger?.status === 'COMPLETED';
    const prevAttemptCount = existingLedger?.attemptCount ?? 0;
    const prevLedgerTime = existingLedger?.timeSpentSec ?? 0;

    store.ledger[safeCanonicalId] = {
      uid: 'guest',
      canonicalId: safeCanonicalId,
      status: 'COMPLETED',
      allocatedSessionId: safeSessionId,
      allocatedMode: mode,
      lastAnswer: selectedOption.slice(0, 16),
      lastOutcome: outcome,
      attemptCount: prevAttemptCount + 1,
      timeSpentSec: prevLedgerTime + deltaSec,
      conceptId,
      chapterId,
      allocatedAt: existingLedger?.allocatedAt ?? now,
      completedAt: now,
      updatedAt: now,
    };

    const wData = store.weaknessRecords[conceptId];
    const wAttempts = (wData?.attempts ?? 0) + 1;
    const wCorrect = (wData?.correct ?? 0) + (outcome === 'CORRECT' ? 1 : 0);
    const wIncorrect = (wData?.incorrect ?? 0) + (outcome === 'INCORRECT' ? 1 : 0);
    const wSkipped = (wData?.skipped ?? 0) + (outcome === 'SKIPPED' ? 1 : 0);
    const wTime = (wData?.totalTimeSec ?? 0) + deltaSec;
    const wFormulaErrors =
      (wData?.formulaErrors ?? 0) +
      (outcome === 'INCORRECT' && (formulaErrorSuspected || (question.relatedFormulas?.length ?? 0) > 0) ? 1 : 0);
    const wRecent = [...(wData?.recentOutcomes ?? []), outcome].slice(-20);
    const computed = computeWeaknessClassification({
      attempts: wAttempts,
      correct: wCorrect,
      incorrect: wIncorrect,
      recentOutcomes: wRecent,
    });

    store.weaknessRecords[conceptId] = {
      uid: 'guest',
      conceptId,
      chapterId,
      attempts: wAttempts,
      correct: wCorrect,
      incorrect: wIncorrect,
      skipped: wSkipped,
      totalTimeSec: wTime,
      formulaErrors: wFormulaErrors,
      recentOutcomes: wRecent,
      accuracy: computed.accuracy,
      classification: computed.classification,
      confidence: computed.confidence,
    };

    const dData = store.dailyLogs[dateKey];
    const conceptsSet = new Set(dData?.conceptsStudied ?? []);
    if (conceptId !== 'UNRESOLVED') conceptsSet.add(conceptId);
    const conceptsArr = Array.from(conceptsSet).slice(0, 100);

    store.dailyLogs[dateKey] = {
      uid: 'guest',
      dateKey,
      timezone: APP_TIMEZONE,
      questionsAttempted: (dData?.questionsAttempted ?? 0) + 1,
      questionsCompleted: (dData?.questionsCompleted ?? 0) + (wasAlreadyCompleted ? 0 : 1),
      correctAnswers: (dData?.correctAnswers ?? 0) + (outcome === 'CORRECT' ? 1 : 0),
      incorrectAnswers: (dData?.incorrectAnswers ?? 0) + (outcome === 'INCORRECT' ? 1 : 0),
      practiceDurationSec: (dData?.practiceDurationSec ?? 0) + (mode !== 'MOCK' ? deltaSec : 0),
      mockDurationSec: (dData?.mockDurationSec ?? 0) + (mode === 'MOCK' ? deltaSec : 0),
      conceptsStudied: conceptsArr,
      sessionsCount: dData?.sessionsCount ?? 1,
    };

    const pData = store.progress;
    const prevLastDate = pData.lastStudyDate ?? '';
    let nextStreak = pData.currentStreak ?? 0;
    if (prevLastDate !== dateKey) {
      nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
    }
    const nextLongest = Math.max(pData.longestStreak ?? 0, nextStreak);
    const chapterSolved = { ...(pData.chapterSolvedCounts ?? {}) };
    if (!wasAlreadyCompleted && outcome !== 'SKIPPED' && chapterId !== 'UNRESOLVED') {
      chapterSolved[chapterId] = (chapterSolved[chapterId] ?? 0) + 1;
    }
    const completedConcepts = new Set(pData.completedConceptIds ?? []);
    if (computed.classification === 'STRONG' && wAttempts >= 3 && conceptId !== 'UNRESOLVED') {
      completedConcepts.add(conceptId);
    }

    store.progress = {
      uid: 'guest',
      pyqsSolved: (pData.pyqsSolved ?? 0) + (wasAlreadyCompleted ? 0 : 1),
      pyqsAttempted: (pData.pyqsAttempted ?? 0) + 1,
      correctCount: (pData.correctCount ?? 0) + (outcome === 'CORRECT' ? 1 : 0),
      incorrectCount: (pData.incorrectCount ?? 0) + (outcome === 'INCORRECT' ? 1 : 0),
      skippedCount: (pData.skippedCount ?? 0) + (outcome === 'SKIPPED' ? 1 : 0),
      totalStudySeconds: (pData.totalStudySeconds ?? 0) + deltaSec,
      currentStreak: nextStreak,
      longestStreak: nextLongest,
      lastStudyDate: dateKey,
      completedConceptIds: Array.from(completedConcepts).slice(0, 100),
      chapterSolvedCounts: chapterSolved,
    };

    writeGuestStore(store);
    return;
  }

  const ledgerRef = doc(db, 'question_history', uid, 'ledger', safeCanonicalId);
  const progressRef = doc(db, 'user_progress', uid);
  const dailyRef = doc(db, 'daily_logs', uid, 'days', dateKey);
  const weaknessRef = doc(db, 'weakness_records', uid, 'concepts', conceptId);

  await enqueueProgressWrite(uid, async () => {
    try {
      await runTransaction(db, async (tx) => {
        const [ledgerSnap, progSnap, dailySnap, weakSnap] = await Promise.all([
          tx.get(ledgerRef),
          tx.get(progressRef),
          tx.get(dailyRef),
          tx.get(weaknessRef),
        ]);

        const wasAlreadyCompleted =
          ledgerSnap.exists() && (ledgerSnap.data() as QuestionLedgerEntry).status === 'COMPLETED';
        const prevAttemptCount = ledgerSnap.exists()
          ? toNonNegInt((ledgerSnap.data() as QuestionLedgerEntry).attemptCount)
          : 0;
        const prevLedgerTime = ledgerSnap.exists()
          ? toNonNegInt((ledgerSnap.data() as QuestionLedgerEntry).timeSpentSec)
          : 0;

        // 1. Update Ledger
        if (ledgerSnap.exists()) {
          tx.update(ledgerRef, {
            status: 'COMPLETED',
            allocatedSessionId: safeSessionId,
            allocatedMode: mode,
            lastAnswer: selectedOption.slice(0, 16),
            lastOutcome: outcome,
            attemptCount: prevAttemptCount + 1,
            timeSpentSec: prevLedgerTime + deltaSec,
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(ledgerRef, {
            uid,
            canonicalId: safeCanonicalId,
            status: 'COMPLETED',
            allocatedSessionId: safeSessionId,
            allocatedMode: mode,
            lastAnswer: selectedOption.slice(0, 16),
            lastOutcome: outcome,
            attemptCount: 1,
            timeSpentSec: deltaSec,
            conceptId,
            chapterId,
            allocatedAt: serverTimestamp(),
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // 2. Update Weakness Record
        const wData = weakSnap.exists() ? (weakSnap.data() as Partial<WeaknessRecord>) : null;
        const wAttempts = toNonNegInt(wData?.attempts) + 1;
        const wCorrect = toNonNegInt(wData?.correct) + (outcome === 'CORRECT' ? 1 : 0);
        const wIncorrect = toNonNegInt(wData?.incorrect) + (outcome === 'INCORRECT' ? 1 : 0);
        const wSkipped = toNonNegInt(wData?.skipped) + (outcome === 'SKIPPED' ? 1 : 0);
        const wTime = toNonNegInt(wData?.totalTimeSec) + deltaSec;
        const wFormulaErrors =
          toNonNegInt(wData?.formulaErrors) +
          (outcome === 'INCORRECT' && (formulaErrorSuspected || (question.relatedFormulas?.length ?? 0) > 0) ? 1 : 0);
        const wRecent = [...sanitizeBoundedStrings(wData?.recentOutcomes, 20, 32), outcome].slice(-20);
        const computed = computeWeaknessClassification({
          attempts: wAttempts,
          correct: wCorrect,
          incorrect: wIncorrect,
          recentOutcomes: wRecent,
        });

        tx.set(weaknessRef, {
          uid,
          conceptId,
          chapterId,
          attempts: wAttempts,
          correct: wCorrect,
          incorrect: wIncorrect,
          skipped: wSkipped,
          totalTimeSec: wTime,
          formulaErrors: wFormulaErrors,
          recentOutcomes: wRecent,
          accuracy: computed.accuracy,
          classification: computed.classification,
          confidence: computed.confidence,
          updatedAt: serverTimestamp(),
        });

        // 3. Update Daily Log
        const dData = dailySnap.exists() ? (dailySnap.data() as Partial<DailyLogEntry>) : null;
        const conceptsSet = new Set(sanitizeBoundedStrings(dData?.conceptsStudied, 100, 64));
        if (conceptId !== 'UNRESOLVED') conceptsSet.add(conceptId);
        const conceptsArr = Array.from(conceptsSet).slice(0, 100);

        tx.set(dailyRef, {
          uid,
          dateKey,
          timezone: APP_TIMEZONE,
          questionsAttempted: toNonNegInt(dData?.questionsAttempted) + 1,
          questionsCompleted: toNonNegInt(dData?.questionsCompleted) + (wasAlreadyCompleted ? 0 : 1),
          correctAnswers: toNonNegInt(dData?.correctAnswers) + (outcome === 'CORRECT' ? 1 : 0),
          incorrectAnswers: toNonNegInt(dData?.incorrectAnswers) + (outcome === 'INCORRECT' ? 1 : 0),
          practiceDurationSec: toNonNegInt(dData?.practiceDurationSec) + (mode !== 'MOCK' ? deltaSec : 0),
          mockDurationSec: toNonNegInt(dData?.mockDurationSec) + (mode === 'MOCK' ? deltaSec : 0),
          conceptsStudied: conceptsArr,
          sessionsCount: Math.max(1, toNonNegInt(dData?.sessionsCount)),
          updatedAt: serverTimestamp(),
        });

        // 4. Update User Progress (normalized to guarantee complete valid schema)
        const pData = progSnap.exists()
          ? normalizeUserProgressPayload(uid, progSnap.data() as Record<string, unknown>)
          : normalizeUserProgressPayload(uid, null);
        const prevLastDate = pData.lastStudyDate;
        let nextStreak = pData.currentStreak;
        if (prevLastDate !== dateKey) {
          nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
        }
        const nextLongest = Math.max(pData.longestStreak, nextStreak);
        const chapterSolved = { ...pData.chapterSolvedCounts };
        if (!wasAlreadyCompleted && outcome !== 'SKIPPED' && chapterId !== 'UNRESOLVED') {
          chapterSolved[chapterId] = (chapterSolved[chapterId] ?? 0) + 1;
        }
        const completedConcepts = new Set(pData.completedConceptIds);
        if (computed.classification === 'STRONG' && wAttempts >= 3 && conceptId !== 'UNRESOLVED') {
          completedConcepts.add(conceptId);
        }

        const nextProgPayload = normalizeUserProgressPayload(uid, pData, {
          pyqsSolved: pData.pyqsSolved + (wasAlreadyCompleted ? 0 : 1),
          pyqsAttempted: pData.pyqsAttempted + 1,
          correctCount: pData.correctCount + (outcome === 'CORRECT' ? 1 : 0),
          incorrectCount: pData.incorrectCount + (outcome === 'INCORRECT' ? 1 : 0),
          skippedCount: pData.skippedCount + (outcome === 'SKIPPED' ? 1 : 0),
          totalStudySeconds: pData.totalStudySeconds + deltaSec,
          currentStreak: nextStreak,
          longestStreak: nextLongest,
          lastStudyDate: dateKey,
          completedConceptIds: Array.from(completedConcepts).slice(0, 100),
          chapterSolvedCounts: chapterSolved,
        });

        tx.set(progressRef, {
          ...nextProgPayload,
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `question_history/${uid}/ledger/${safeCanonicalId}`);
    }
  });
}

export async function createPracticeSessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  filters: Record<string, string | number | boolean>;
  questionIds: string[];
  title: string;
  chapterNames: string[];
}): Promise<void> {
  const { uid, sessionId, filters, questionIds, title, chapterNames } = params;
  const safeSessionId = toValidDocId(sessionId, 'prac');
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 100);
  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.practiceSessions[safeSessionId] = {
      uid: 'guest',
      sessionId: safeSessionId,
      filters,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      status: 'ACTIVE',
      correctCount: 0,
      incorrectCount: 0,
      durationSeconds: 0,
      createdAt: now,
    };
    store.studySessions[safeSessionId] = {
      uid: 'guest',
      sessionId: safeSessionId,
      mode: 'PRACTICE',
      title: title.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'practice_attempts', uid, 'sessions', safeSessionId), {
      uid,
      sessionId: safeSessionId,
      filters,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      status: 'ACTIVE',
      correctCount: 0,
      incorrectCount: 0,
      durationSeconds: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', safeSessionId), {
      uid,
      sessionId: safeSessionId,
      mode: 'PRACTICE',
      title: title.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `practice_attempts/${uid}/sessions/${safeSessionId}`);
  }
}

export async function updatePracticeSessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  currentIndex?: number;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  complete?: boolean;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, currentIndex, correctCount, incorrectCount, durationSeconds, complete, totalQuestions } = params;
  const safeSessionId = toValidDocId(sessionId, 'prac');
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;
  const clampedIndex =
    typeof currentIndex === 'number' && Number.isFinite(currentIndex)
      ? Math.max(0, Math.min(199, Math.round(currentIndex)))
      : undefined;

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.practiceSessions[safeSessionId];
    if (existing && existing.status === 'ACTIVE') {
      store.practiceSessions[safeSessionId] = {
        ...existing,
        answers,
        outcomes,
        ...(clampedIndex !== undefined ? { currentIndex: clampedIndex } : {}),
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        durationSeconds: safeDuration,
        status: complete ? 'COMPLETED' : 'ACTIVE',
        updatedAt: now,
        ...(complete ? { completedAt: now } : {}),
      };
    }
    const existingLog = store.studySessions[safeSessionId];
    if (existingLog && existingLog.status === 'ACTIVE') {
      store.studySessions[safeSessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        status: complete ? 'COMPLETED' : 'ACTIVE',
        updatedAt: now,
        ...(complete ? { completedAt: now } : {}),
      };
    }
    writeGuestStore(store);
    return;
  }

  const practiceRef = doc(db, 'practice_attempts', uid, 'sessions', safeSessionId);
  const studyRef = doc(db, 'study_sessions', uid, 'items', safeSessionId);
  const safeAnswers = sanitizeBoundedStringMap(answers, 100, 64, 16);
  const safeOutcomes = sanitizeBoundedStringMap(outcomes, 100, 64, 16);
  try {
    await runTransaction(db, async (tx) => {
      const [practiceSnap, studySnap] = await Promise.all([tx.get(practiceRef), tx.get(studyRef)]);
      if (!practiceSnap.exists() || (practiceSnap.data() as PracticeSession).status !== 'ACTIVE') {
        return;
      }
      tx.update(practiceRef, {
        answers: safeAnswers,
        outcomes: safeOutcomes,
        ...(clampedIndex !== undefined ? { currentIndex: clampedIndex } : {}),
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        durationSeconds: safeDuration,
        status: complete ? 'COMPLETED' : 'ACTIVE',
        ...(complete ? { completedAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp(),
      });
      if (studySnap.exists()) {
        tx.update(studyRef, {
          correctCount: safeCorrect,
          accuracy,
          durationSeconds: safeDuration,
          status: complete ? 'COMPLETED' : 'ACTIVE',
          ...(complete ? { completedAt: serverTimestamp() } : {}),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `practice_attempts/${uid}/sessions/${safeSessionId}`);
  }
}

export async function createRapid10SessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  chapterIds: string[];
  topicIds: string[];
  conceptIds: string[];
  questionIds: string[];
  chapterNames: string[];
}): Promise<void> {
  const { uid, sessionId, chapterIds, topicIds, conceptIds, questionIds, chapterNames } = params;
  const safeSessionId = toValidDocId(sessionId, 'r10');
  const safeChapterIds = sanitizeBoundedStrings(chapterIds, 40);
  const safeTopicIds = sanitizeBoundedStrings(topicIds, 60);
  const safeConceptIds = sanitizeBoundedStrings(conceptIds, 80);
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 20);
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.rapid10Sessions[safeSessionId] = {
      uid: 'guest',
      sessionId: safeSessionId,
      chapterIds: safeChapterIds,
      topicIds: safeTopicIds,
      conceptIds: safeConceptIds,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      conceptBreakdown: {},
      status: 'ACTIVE',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      createdAt: now,
    };
    store.studySessions[safeSessionId] = {
      uid: 'guest',
      sessionId: safeSessionId,
      mode: 'RAPID10',
      title: `Rapid 10 (${safeQuestionIds.length} Questions)`,
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'rapid10_history', uid, 'sessions', safeSessionId), {
      uid,
      sessionId: safeSessionId,
      chapterIds: safeChapterIds,
      topicIds: safeTopicIds,
      conceptIds: safeConceptIds,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      conceptBreakdown: {},
      status: 'ACTIVE',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', safeSessionId), {
      uid,
      sessionId: safeSessionId,
      mode: 'RAPID10',
      title: `Rapid 10 (${safeQuestionIds.length} Questions)`,
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `rapid10_history/${uid}/sessions/${safeSessionId}`);
  }
}

export async function updateRapid10ProgressDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  currentIndex: number;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, currentIndex, correctCount, incorrectCount, durationSeconds, totalQuestions } = params;
  const safeSessionId = toValidDocId(sessionId, 'r10');
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;
  const clampedIndex = toNonNegInt(currentIndex, 49);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.rapid10Sessions[safeSessionId];
    if (existing && existing.status === 'ACTIVE') {
      store.rapid10Sessions[safeSessionId] = {
        ...existing,
        answers,
        outcomes,
        currentIndex: clampedIndex,
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        updatedAt: now,
      };
    }
    const existingLog = store.studySessions[safeSessionId];
    if (existingLog && existingLog.status === 'ACTIVE') {
      store.studySessions[safeSessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        updatedAt: now,
      };
    }
    writeGuestStore(store);
    return;
  }

  const rapidRef = doc(db, 'rapid10_history', uid, 'sessions', safeSessionId);
  const studyRef = doc(db, 'study_sessions', uid, 'items', safeSessionId);
  const safeAnswers = sanitizeBoundedStringMap(answers, 20, 64, 16);
  const safeOutcomes = sanitizeBoundedStringMap(outcomes, 20, 64, 16);
  try {
    await runTransaction(db, async (tx) => {
      const [rapidSnap, studySnap] = await Promise.all([tx.get(rapidRef), tx.get(studyRef)]);
      if (!rapidSnap.exists() || (rapidSnap.data() as Rapid10Session).status !== 'ACTIVE') {
        return;
      }
      tx.update(rapidRef, {
        answers: safeAnswers,
        outcomes: safeOutcomes,
        currentIndex: clampedIndex,
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        updatedAt: serverTimestamp(),
      });
      if (studySnap.exists()) {
        tx.update(studyRef, {
          correctCount: safeCorrect,
          accuracy,
          durationSeconds: safeDuration,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `rapid10_history/${uid}/sessions/${safeSessionId}`);
  }
}

export async function completeRapid10SessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  conceptBreakdown: Record<string, { correct: number; total: number }>;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, conceptBreakdown, correctCount, incorrectCount, durationSeconds, totalQuestions } = params;
  const safeSessionId = toValidDocId(sessionId, 'r10');
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;
  const boundedBreakdown = Object.fromEntries(Object.entries(conceptBreakdown).slice(0, 20));

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.rapid10Sessions[safeSessionId];
    if (existing) {
      store.rapid10Sessions[safeSessionId] = {
        ...existing,
        answers,
        outcomes,
        conceptBreakdown: boundedBreakdown,
        status: 'COMPLETED',
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        completedAt: now,
      };
    }
    const existingLog = store.studySessions[safeSessionId];
    if (existingLog) {
      store.studySessions[safeSessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        status: 'COMPLETED',
        completedAt: now,
      };
    }
    writeGuestStore(store);
    return;
  }

  const rapidRef = doc(db, 'rapid10_history', uid, 'sessions', safeSessionId);
  const studyRef = doc(db, 'study_sessions', uid, 'items', safeSessionId);
  const safeAnswers = sanitizeBoundedStringMap(answers, 20, 64, 16);
  const safeOutcomes = sanitizeBoundedStringMap(outcomes, 20, 64, 16);
  try {
    await runTransaction(db, async (tx) => {
      const [rapidSnap, studySnap] = await Promise.all([tx.get(rapidRef), tx.get(studyRef)]);
      if (!rapidSnap.exists() || (rapidSnap.data() as Rapid10Session).status !== 'ACTIVE') {
        return;
      }
      tx.update(rapidRef, {
        answers: safeAnswers,
        outcomes: safeOutcomes,
        conceptBreakdown: boundedBreakdown,
        status: 'COMPLETED',
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        completedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (studySnap.exists()) {
        tx.update(studyRef, {
          correctCount: safeCorrect,
          accuracy,
          durationSeconds: safeDuration,
          status: 'COMPLETED',
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `rapid10_history/${uid}/sessions/${safeSessionId}`);
  }
}

export async function createMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  examName: ExamFamily;
  targetCycle: string;
  tier: string;
  label: string;
  compositionSummary: string;
  questionIds: string[];
  timeLimitSeconds: number;
  chapterNames: string[];
}): Promise<void> {
  const { uid, mockId, examName, targetCycle, tier, label, compositionSummary, questionIds, timeLimitSeconds, chapterNames } = params;
  const safeMockId = toValidDocId(mockId, 'mock');
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 120);
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);
  const safeTimeLimit = Math.min(14400, Math.max(60, toNonNegInt(timeLimitSeconds, 14400)));
  const initialStatuses: MockAttempt['questionStatuses'] = {};
  safeQuestionIds.forEach((qid, idx) => {
    initialStatuses[qid] = idx === 0 ? 'not_answered' : 'not_visited';
  });

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.mockAttempts[safeMockId] = {
      uid: 'guest',
      mockId: safeMockId,
      examName,
      targetCycle: targetCycle.slice(0, 32) || '2026-27',
      tier: tier.slice(0, 32) || 'Tier I',
      label: label.slice(0, 120),
      compositionSummary: compositionSummary.slice(0, 400),
      questionIds: safeQuestionIds,
      responses: {},
      questionStatuses: initialStatuses,
      markedForReview: [],
      timeLimitSeconds: safeTimeLimit,
      remainingSeconds: safeTimeLimit,
      currentIndex: 0,
      status: 'IN_PROGRESS',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      unattemptedCount: safeQuestionIds.length,
      accuracy: 0,
      createdAt: now,
    };
    store.studySessions[safeMockId] = {
      uid: 'guest',
      sessionId: safeMockId,
      mode: 'MOCK',
      title: label.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'mock_attempts', uid, 'tests', safeMockId), {
      uid,
      mockId: safeMockId,
      examName,
      targetCycle: targetCycle.slice(0, 32) || '2026-27',
      tier: tier.slice(0, 32) || 'Tier I',
      label: label.slice(0, 120),
      compositionSummary: compositionSummary.slice(0, 400),
      questionIds: safeQuestionIds,
      responses: {},
      questionStatuses: initialStatuses,
      markedForReview: [],
      timeLimitSeconds: safeTimeLimit,
      remainingSeconds: safeTimeLimit,
      currentIndex: 0,
      status: 'IN_PROGRESS',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      unattemptedCount: safeQuestionIds.length,
      accuracy: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', safeMockId), {
      uid,
      sessionId: safeMockId,
      mode: 'MOCK',
      title: label.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `mock_attempts/${uid}/tests/${safeMockId}`);
  }
}

export async function autosaveMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  responses: Record<string, string>;
  questionStatuses: MockAttempt['questionStatuses'];
  markedForReview: string[];
  remainingSeconds: number;
  currentIndex: number;
}): Promise<void> {
  const { uid, mockId, responses, questionStatuses, markedForReview, remainingSeconds, currentIndex } = params;
  const safeMockId = toValidDocId(mockId, 'mock');
  const safeRemaining = toNonNegInt(remainingSeconds, 14400);
  const safeIndex = toNonNegInt(currentIndex, 119);
  const safeMarked = sanitizeBoundedStrings(markedForReview, 120);
  const safeResponses = sanitizeBoundedStringMap(responses, 120, 64, 16);
  const safeStatuses = sanitizeBoundedStringMap(questionStatuses, 120, 64, 24) as MockAttempt['questionStatuses'];

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const existing = store.mockAttempts[safeMockId];
    if (existing && existing.status === 'IN_PROGRESS') {
      store.mockAttempts[safeMockId] = {
        ...existing,
        responses: safeResponses,
        questionStatuses: safeStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
      };
      writeGuestStore(store);
    }
    return;
  }

  const mockRef = doc(db, 'mock_attempts', uid, 'tests', safeMockId);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(mockRef);
      if (!snap.exists() || (snap.data() as MockAttempt).status !== 'IN_PROGRESS') {
        return;
      }
      tx.update(mockRef, {
        responses: safeResponses,
        questionStatuses: safeStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `mock_attempts/${uid}/tests/${safeMockId}`);
  }
}

export async function submitMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  questions: CanonicalQuestion[];
  responses: Record<string, string>;
  questionStatuses: MockAttempt['questionStatuses'];
  markedForReview: string[];
  remainingSeconds: number;
  timeLimitSeconds: number;
  currentIndex: number;
}): Promise<{
  score: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  accuracy: number;
}> {
  const { uid, mockId, questions = [], responses, questionStatuses, markedForReview, remainingSeconds, timeLimitSeconds, currentIndex } = params;
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const safeMockId = toValidDocId(mockId, 'mock');
  const safeRemaining = toNonNegInt(remainingSeconds, 14400);
  const safeTimeLimit = Math.max(60, toNonNegInt(timeLimitSeconds, 14400));
  const safeIndex = toNonNegInt(currentIndex, 119);
  const safeMarked = sanitizeBoundedStrings(markedForReview, 120);
  const safeResponses = sanitizeBoundedStringMap(responses, 120, 64, 16);
  const safeStatuses = sanitizeBoundedStringMap(questionStatuses, 120, 64, 24) as MockAttempt['questionStatuses'];
  const perQuestionTime = Math.max(
    10,
    Math.round((safeTimeLimit - safeRemaining) / Math.max(1, safeQuestions.length)),
  );

  let correctCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;

  const evaluated = safeQuestions.map((q) => {
    const ans = safeResponses[q.canonicalId];
    if (!ans) {
      unattemptedCount += 1;
      return {
        q,
        selectedOption: '',
        outcome: 'SKIPPED' as const,
        timeSpentSec: 5,
      };
    }
    if (isVerifiedAnswerStatus(q.answerStatus) && q.correctAnswer && ans === q.correctAnswer) {
      correctCount += 1;
      return {
        q,
        selectedOption: ans,
        outcome: 'CORRECT' as const,
        timeSpentSec: perQuestionTime,
      };
    }
    incorrectCount += 1;
    return {
      q,
      selectedOption: ans,
      outcome: 'INCORRECT' as const,
      timeSpentSec: perQuestionTime,
    };
  });

  // SSC standard marking: +2 for correct, -0.5 for incorrect
  const score = Math.round((correctCount * 2 - incorrectCount * 0.5) * 100) / 100;
  const attempted = correctCount + incorrectCount;
  const accuracy = attempted > 0 ? Math.min(100, Math.round((correctCount / attempted) * 1000) / 10) : 0;
  const elapsed = Math.max(0, safeTimeLimit - safeRemaining);

  if (isGuestUid(uid)) {
    for (const item of evaluated) {
      await recordQuestionAttempt({
        uid,
        question: item.q,
        sessionId: safeMockId,
        mode: 'MOCK',
        selectedOption: item.selectedOption,
        outcome: item.outcome,
        timeSpentSec: item.timeSpentSec,
      });
    }
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.mockAttempts[safeMockId];
    if (existing) {
      store.mockAttempts[safeMockId] = {
        ...existing,
        responses: safeResponses,
        questionStatuses: safeStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
        status: 'SUBMITTED',
        score,
        correctCount,
        incorrectCount,
        unattemptedCount,
        accuracy,
        submittedAt: now,
      };
    }
    const existingLog = store.studySessions[safeMockId];
    if (existingLog) {
      store.studySessions[safeMockId] = {
        ...existingLog,
        correctCount,
        accuracy,
        durationSeconds: elapsed,
        status: 'COMPLETED',
        completedAt: now,
      };
    }
    writeGuestStore(store);
    return { score, correctCount, incorrectCount, unattemptedCount, accuracy };
  }

  const dateKey = getTodayDateKey();
  const prevDateKey = getPreviousDateKey(dateKey);
  const mockRef = doc(db, 'mock_attempts', uid, 'tests', safeMockId);
  const studyRef = doc(db, 'study_sessions', uid, 'items', safeMockId);
  const progressRef = doc(db, 'user_progress', uid);
  const dailyRef = doc(db, 'daily_logs', uid, 'days', dateKey);

  const evaluatedUniqueMap = new Map<string, (typeof evaluated)[number]>();
  for (const item of evaluated) {
    const cid = toValidDocId(item.q.canonicalId, 'UNRESOLVED');
    if (!evaluatedUniqueMap.has(cid)) {
      evaluatedUniqueMap.set(cid, item);
    }
  }
  const uniqueEvaluated = Array.from(evaluatedUniqueMap.values());

  return enqueueProgressWrite(uid, async () => {
    try {
      const uniqueConceptIds = Array.from(
        new Set(uniqueEvaluated.map((item) => toValidDocId(item.q.conceptId, 'UNRESOLVED', 64))),
      );
      const resultSummary = await runTransaction(db, async (tx) => {
        const ledgerRefs = uniqueEvaluated.map((item) =>
          doc(db, 'question_history', uid, 'ledger', toValidDocId(item.q.canonicalId, 'UNRESOLVED')),
        );
        const weaknessRefs = uniqueConceptIds.map((cid) =>
          doc(db, 'weakness_records', uid, 'concepts', cid),
        );

        const [mockSnap, studySnap, progSnap, dailySnap, ...restSnaps] = await Promise.all([
          tx.get(mockRef),
          tx.get(studyRef),
          tx.get(progressRef),
          tx.get(dailyRef),
          ...ledgerRefs.map((r) => tx.get(r)),
          ...weaknessRefs.map((r) => tx.get(r)),
        ]);

        if (mockSnap.exists() && (mockSnap.data() as MockAttempt).status === 'SUBMITTED') {
          const existingMock = mockSnap.data() as MockAttempt;
          return {
            score: existingMock.score,
            correctCount: existingMock.correctCount,
            incorrectCount: existingMock.incorrectCount,
            unattemptedCount: existingMock.unattemptedCount,
            accuracy: existingMock.accuracy,
          };
        }

        const ledgerSnaps = restSnaps.slice(0, ledgerRefs.length);
        const weaknessSnaps = restSnaps.slice(ledgerRefs.length);

        const conceptAccMap = new Map<
          string,
          {
            chapterId: string;
            attempts: number;
            correct: number;
            incorrect: number;
            skipped: number;
            totalTimeSec: number;
            formulaErrors: number;
            recentOutcomes: string[];
          }
        >();

        uniqueConceptIds.forEach((cid, i) => {
          const snap = weaknessSnaps[i];
          const existingW = snap.exists() ? (snap.data() as Partial<WeaknessRecord>) : null;
          conceptAccMap.set(cid, {
            chapterId: toBoundedChapterId(existingW?.chapterId),
            attempts: toNonNegInt(existingW?.attempts),
            correct: toNonNegInt(existingW?.correct),
            incorrect: toNonNegInt(existingW?.incorrect),
            skipped: toNonNegInt(existingW?.skipped),
            totalTimeSec: toNonNegInt(existingW?.totalTimeSec),
            formulaErrors: toNonNegInt(existingW?.formulaErrors),
            recentOutcomes: sanitizeBoundedStrings(existingW?.recentOutcomes, 20, 32),
          });
        });

        const dData = dailySnap.exists() ? (dailySnap.data() as Partial<DailyLogEntry>) : null;
        const dailyConcepts = new Set(sanitizeBoundedStrings(dData?.conceptsStudied, 100, 64));
        let newlyCompletedCount = 0;
        let totalDeltaSec = 0;

        const pData = progSnap.exists()
          ? normalizeUserProgressPayload(uid, progSnap.data() as Record<string, unknown>)
          : normalizeUserProgressPayload(uid, null);
        const chapterSolved = { ...pData.chapterSolvedCounts };
        const completedConcepts = new Set(pData.completedConceptIds);

        // 1. Apply each question to ledger & aggregate counters
        evaluated.forEach((item, idx) => {
          const lSnap = ledgerSnaps[idx];
          const lRef = ledgerRefs[idx];
          const existingL = lSnap.exists() ? (lSnap.data() as QuestionLedgerEntry) : null;
          const wasAlreadyCompleted = existingL?.status === 'COMPLETED';
          const safeCid = toValidDocId(item.q.canonicalId, 'UNRESOLVED');
          const cid = toValidDocId(item.q.conceptId, 'UNRESOLVED', 64);
          const chId = toBoundedChapterId(item.q.chapterId);

          if (!wasAlreadyCompleted) {
            newlyCompletedCount += 1;
            if (item.outcome !== 'SKIPPED' && chId !== 'UNRESOLVED') {
              chapterSolved[chId] = (chapterSolved[chId] ?? 0) + 1;
            }
          }
          totalDeltaSec += item.timeSpentSec;
          if (cid !== 'UNRESOLVED') dailyConcepts.add(cid);

          if (existingL) {
            tx.update(lRef, {
              status: 'COMPLETED',
              allocatedSessionId: safeMockId,
              allocatedMode: 'MOCK',
              lastAnswer: item.selectedOption.slice(0, 16),
              lastOutcome: item.outcome,
              attemptCount: toNonNegInt(existingL.attemptCount) + 1,
              timeSpentSec: toNonNegInt(existingL.timeSpentSec) + item.timeSpentSec,
              completedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(lRef, {
              uid,
              canonicalId: safeCid,
              status: 'COMPLETED',
              allocatedSessionId: safeMockId,
              allocatedMode: 'MOCK',
              lastAnswer: item.selectedOption.slice(0, 16),
              lastOutcome: item.outcome,
              attemptCount: 1,
              timeSpentSec: item.timeSpentSec,
              conceptId: cid,
              chapterId: chId,
              allocatedAt: serverTimestamp(),
              completedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          const acc = conceptAccMap.get(cid);
          if (acc) {
            if (chId !== 'UNRESOLVED') acc.chapterId = chId;
            acc.attempts += 1;
            if (item.outcome === 'CORRECT') acc.correct += 1;
            else if (item.outcome === 'INCORRECT') acc.incorrect += 1;
            else acc.skipped += 1;
            acc.totalTimeSec += item.timeSpentSec;
            if (item.outcome === 'INCORRECT' && (item.q.relatedFormulas?.length ?? 0) > 0) {
              acc.formulaErrors += 1;
            }
            acc.recentOutcomes = [...acc.recentOutcomes, item.outcome].slice(-20);
          }
        });

        // 2. Write aggregated weakness records
        uniqueConceptIds.forEach((cid, i) => {
          const acc = conceptAccMap.get(cid)!;
          const computed = computeWeaknessClassification({
            attempts: acc.attempts,
            correct: acc.correct,
            incorrect: acc.incorrect,
            recentOutcomes: acc.recentOutcomes,
          });
          if (computed.classification === 'STRONG' && acc.attempts >= 3 && cid !== 'UNRESOLVED') {
            completedConcepts.add(cid);
          }
          tx.set(weaknessRefs[i], {
            uid,
            conceptId: cid,
            chapterId: acc.chapterId,
            attempts: acc.attempts,
            correct: acc.correct,
            incorrect: acc.incorrect,
            skipped: acc.skipped,
            totalTimeSec: acc.totalTimeSec,
            formulaErrors: acc.formulaErrors,
            recentOutcomes: acc.recentOutcomes,
            accuracy: computed.accuracy,
            classification: computed.classification,
            confidence: computed.confidence,
            updatedAt: serverTimestamp(),
          });
        });

        // 3. Write daily log
        const conceptsArr = Array.from(dailyConcepts).slice(0, 100);
        tx.set(dailyRef, {
          uid,
          dateKey,
          timezone: APP_TIMEZONE,
          questionsAttempted: toNonNegInt(dData?.questionsAttempted) + evaluated.length,
          questionsCompleted: toNonNegInt(dData?.questionsCompleted) + newlyCompletedCount,
          correctAnswers: toNonNegInt(dData?.correctAnswers) + correctCount,
          incorrectAnswers: toNonNegInt(dData?.incorrectAnswers) + incorrectCount,
          practiceDurationSec: toNonNegInt(dData?.practiceDurationSec),
          mockDurationSec: toNonNegInt(dData?.mockDurationSec) + totalDeltaSec,
          conceptsStudied: conceptsArr,
          sessionsCount: Math.max(1, toNonNegInt(dData?.sessionsCount)),
          updatedAt: serverTimestamp(),
        });

        // 4. Write user progress (normalized full payload)
        const prevLastDate = pData.lastStudyDate;
        let nextStreak = pData.currentStreak;
        if (prevLastDate !== dateKey) {
          nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
        }
        const nextLongest = Math.max(pData.longestStreak, nextStreak);
        const nextProgPayload = normalizeUserProgressPayload(uid, pData, {
          pyqsSolved: pData.pyqsSolved + newlyCompletedCount,
          pyqsAttempted: pData.pyqsAttempted + evaluated.length,
          correctCount: pData.correctCount + correctCount,
          incorrectCount: pData.incorrectCount + incorrectCount,
          skippedCount: pData.skippedCount + unattemptedCount,
          totalStudySeconds: pData.totalStudySeconds + totalDeltaSec,
          currentStreak: nextStreak,
          longestStreak: nextLongest,
          lastStudyDate: dateKey,
          completedConceptIds: Array.from(completedConcepts).slice(0, 100),
          chapterSolvedCounts: chapterSolved,
        });
        tx.set(progressRef, {
          ...nextProgPayload,
          updatedAt: serverTimestamp(),
        });

        // 5. Finalize mock attempt & study session log
        if (!mockSnap.exists()) {
          throw new Error('Mock test record could not be found.');
        }
        tx.update(mockRef, {
          responses: safeResponses,
          questionStatuses: safeStatuses,
          markedForReview: safeMarked,
          remainingSeconds: safeRemaining,
          currentIndex: safeIndex,
          status: 'SUBMITTED',
          score,
          correctCount,
          incorrectCount,
          unattemptedCount,
          accuracy,
          submittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (studySnap.exists()) {
          tx.update(studyRef, {
            correctCount,
            accuracy,
            durationSeconds: elapsed,
            status: 'COMPLETED',
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        return { score, correctCount, incorrectCount, unattemptedCount, accuracy };
      });

      return resultSummary;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `mock_attempts/${uid}/tests/${safeMockId}`);
    }
  });
}

export async function listStudySessions(uid: string | null | undefined, maxRows = 15): Promise<StudySessionLog[]> {
  if (isGuestUid(uid)) {
    return sortByCreatedDesc(Object.values(readGuestStore().studySessions ?? {}), maxRows).map((s) => ({
      ...s,
      chapterNames: Array.isArray(s.chapterNames) ? s.chapterNames : [],
    }));
  }
  const path = `study_sessions/${uid}/items`;
  try {
    const fetchCap = Math.min(500, Math.max(maxRows * 5, 100));
    const q = query(
      collection(db, 'study_sessions', uid, 'items'),
      where('uid', '==', uid),
      limit(fetchCap),
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      (snap?.docs ?? []).map((d) => {
        const s = d.data() as StudySessionLog;
        return {
          ...s,
          chapterNames: Array.isArray(s.chapterNames) ? s.chapterNames : [],
        };
      }),
      maxRows,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listMockAttempts(uid: string | null | undefined, maxRows = 15): Promise<MockAttempt[]> {
  if (isGuestUid(uid)) {
    return sortByCreatedDesc(Object.values(readGuestStore().mockAttempts ?? {}), maxRows).map((m) => ({
      ...m,
      questionIds: Array.isArray(m.questionIds) ? m.questionIds : [],
      markedForReview: Array.isArray(m.markedForReview) ? m.markedForReview : [],
    }));
  }
  const path = `mock_attempts/${uid}/tests`;
  try {
    const fetchCap = Math.min(500, Math.max(maxRows * 5, 100));
    const q = query(
      collection(db, 'mock_attempts', uid, 'tests'),
      where('uid', '==', uid),
      limit(fetchCap),
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      (snap?.docs ?? []).map((d) => {
        const m = d.data() as MockAttempt;
        return {
          ...m,
          questionIds: Array.isArray(m.questionIds) ? m.questionIds : [],
          markedForReview: Array.isArray(m.markedForReview) ? m.markedForReview : [],
        };
      }),
      maxRows,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listRapid10History(uid: string | null | undefined, maxRows = 15): Promise<Rapid10Session[]> {
  if (isGuestUid(uid)) {
    return sortByCreatedDesc(Object.values(readGuestStore().rapid10Sessions ?? {}), maxRows).map((r) => ({
      ...r,
      chapterIds: Array.isArray(r.chapterIds) ? r.chapterIds : [],
      topicIds: Array.isArray(r.topicIds) ? r.topicIds : [],
      conceptIds: Array.isArray(r.conceptIds) ? r.conceptIds : [],
      questionIds: Array.isArray(r.questionIds) ? r.questionIds : [],
    }));
  }
  const path = `rapid10_history/${uid}/sessions`;
  try {
    const fetchCap = Math.min(500, Math.max(maxRows * 5, 100));
    const q = query(
      collection(db, 'rapid10_history', uid, 'sessions'),
      where('uid', '==', uid),
      limit(fetchCap),
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      (snap?.docs ?? []).map((d) => {
        const r = d.data() as Rapid10Session;
        return {
          ...r,
          chapterIds: Array.isArray(r.chapterIds) ? r.chapterIds : [],
          topicIds: Array.isArray(r.topicIds) ? r.topicIds : [],
          conceptIds: Array.isArray(r.conceptIds) ? r.conceptIds : [],
          questionIds: Array.isArray(r.questionIds) ? r.questionIds : [],
        };
      }),
      maxRows,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listPracticeHistory(uid: string | null | undefined, maxRows = 15): Promise<PracticeSession[]> {
  if (isGuestUid(uid)) {
    return sortByCreatedDesc(Object.values(readGuestStore().practiceSessions ?? {}), maxRows).map((p) => ({
      ...p,
      questionIds: Array.isArray(p.questionIds) ? p.questionIds : [],
    }));
  }
  const path = `practice_attempts/${uid}/sessions`;
  try {
    const fetchCap = Math.min(500, Math.max(maxRows * 5, 100));
    const q = query(
      collection(db, 'practice_attempts', uid, 'sessions'),
      where('uid', '==', uid),
      limit(fetchCap),
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      (snap?.docs ?? []).map((d) => {
        const p = d.data() as PracticeSession;
        return {
          ...p,
          questionIds: Array.isArray(p.questionIds) ? p.questionIds : [],
        };
      }),
      maxRows,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listDailyLogs(uid: string | null | undefined, maxRows = 60): Promise<DailyLogEntry[]> {
  if (isGuestUid(uid)) {
    return sortByDateKeyDesc(Object.values(readGuestStore().dailyLogs ?? {}), maxRows).map((l) => ({
      ...l,
      conceptsStudied: Array.isArray(l.conceptsStudied) ? l.conceptsStudied : [],
    }));
  }
  const path = `daily_logs/${uid}/days`;
  try {
    const fetchCap = Math.min(500, Math.max(maxRows * 5, 120));
    const q = query(
      collection(db, 'daily_logs', uid, 'days'),
      where('uid', '==', uid),
      limit(fetchCap),
    );
    const snap = await getDocs(q);
    return sortByDateKeyDesc(
      (snap?.docs ?? []).map((d) => {
        const l = d.data() as DailyLogEntry;
        return {
          ...l,
          conceptsStudied: Array.isArray(l.conceptsStudied) ? l.conceptsStudied : [],
        };
      }),
      maxRows,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listWeaknessRecords(uid: string | null | undefined): Promise<WeaknessRecord[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().weaknessRecords ?? {})
      .slice(0, 100)
      .map((w) => ({
        ...w,
        recentOutcomes: Array.isArray(w.recentOutcomes) ? w.recentOutcomes : [],
      }));
  }
  const path = `weakness_records/${uid}/concepts`;
  try {
    const q = query(
      collection(db, 'weakness_records', uid, 'concepts'),
      where('uid', '==', uid),
      limit(100),
    );
    const snap = await getDocs(q);
    return (snap?.docs ?? []).map((d) => {
      const w = d.data() as WeaknessRecord;
      return {
        ...w,
        recentOutcomes: Array.isArray(w.recentOutcomes) ? w.recentOutcomes : [],
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listBookmarks(uid: string | null | undefined): Promise<BookmarkEntry[]> {
  if (isGuestUid(uid)) {
    return sortByCreatedDesc(Object.values(readGuestStore().bookmarks ?? {}), 200);
  }
  const path = `bookmarks/${uid}/items`;
  try {
    const q = query(
      collection(db, 'bookmarks', uid, 'items'),
      where('uid', '==', uid),
      limit(500),
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      (snap?.docs ?? []).map((d) => d.data() as BookmarkEntry),
      200,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function toggleBookmarkItem(
  uid: string | null | undefined,
  question: CanonicalQuestion,
  currentlyBookmarked: boolean,
): Promise<boolean> {
  const safeCanonicalId = toValidDocId(question.canonicalId, 'UNRESOLVED');
  const safeChapterId = toBoundedChapterId(question.chapterId);
  const safeConceptId = toValidDocId(question.conceptId, 'UNRESOLVED', 64);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    if (currentlyBookmarked) {
      delete store.bookmarks[safeCanonicalId];
      writeGuestStore(store);
      return false;
    }
    store.bookmarks[safeCanonicalId] = {
      uid: 'guest',
      canonicalId: safeCanonicalId,
      chapterId: safeChapterId,
      conceptId: safeConceptId,
      examName: (question.examMetadata?.examName ?? 'SSC').slice(0, 64),
      note: '',
      createdAt: Date.now(),
    };
    writeGuestStore(store);
    return true;
  }

  const ref = doc(db, 'bookmarks', uid, 'items', safeCanonicalId);
  const path = `bookmarks/${uid}/items/${safeCanonicalId}`;
  try {
    if (currentlyBookmarked) {
      await deleteDoc(ref);
      return false;
    }
    await setDoc(ref, {
      uid,
      canonicalId: safeCanonicalId,
      chapterId: safeChapterId,
      conceptId: safeConceptId,
      examName: (question.examMetadata?.examName ?? 'SSC').slice(0, 64),
      note: '',
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listContentReviews(): Promise<ContentReviewOverride[]> {
  const path = 'content_reviews';
  try {
    const snap = await getDocs(query(collection(db, 'content_reviews'), limit(500)));
    return (snap?.docs ?? []).map((d) => d.data() as ContentReviewOverride);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveContentReview(params: {
  canonicalId: string;
  reviewDecision: ContentReviewOverride['reviewDecision'];
  reviewedByUid: string;
  reviewedByEmail: string;
  notes: string;
}): Promise<void> {
  const safeCanonicalId = toValidDocId(params.canonicalId, 'UNRESOLVED');
  const path = `content_reviews/${safeCanonicalId}`;
  try {
    await setDoc(doc(db, 'content_reviews', safeCanonicalId), {
      canonicalId: safeCanonicalId,
      reviewDecision: params.reviewDecision,
      reviewedByUid: params.reviewedByUid,
      reviewedByEmail: params.reviewedByEmail.slice(0, 200),
      notes: params.notes.slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export interface ResumeCandidates {
  activeMock: MockAttempt | null;
  activePractice: PracticeSession | null;
  activeRapid10: Rapid10Session | null;
  lastActivity: LastActivityState | null;
}

export async function getResumeCandidates(
  uid: string | null | undefined,
  existingProgress?: UserProgress | null,
): Promise<ResumeCandidates> {
  const [progress, mocks, practices, rapid10s] = await Promise.all([
    existingProgress !== undefined ? Promise.resolve(existingProgress) : getUserProgress(uid),
    listMockAttempts(uid, 5),
    listPracticeHistory(uid, 5),
    listRapid10History(uid, 5),
  ]);

  return {
    activeMock: mocks.find((m) => m.status === 'IN_PROGRESS') ?? null,
    activePractice: practices.find((p) => p.status === 'ACTIVE') ?? null,
    activeRapid10: rapid10s.find((r) => r.status === 'ACTIVE') ?? null,
    lastActivity: progress?.lastActivity ?? null,
  };
}

