import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  getReadableErrorMessage,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type { ExamFamily, UserProfile } from '../types/content';
import { isOfflineOrUnavailableError, normalizeUserProgressPayload } from '../utils/studyMathHelpers';

const ADMIN_EMAILS = [
  'prabhatkirar1@gmail.com',
  'prabhatkirar6@gmail.com',
  'prabhatkirar12@gmail.com',
];
const GUEST_PREFS_KEY = 'ssc_math_guest_prefs_v1';

interface GuestPreferences {
  targetExam: ExamFamily;
  targetCycle: string;
}

function readGuestPreferences(): GuestPreferences {
  if (typeof window === 'undefined') {
    return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
  }
  try {
    const raw = localStorage.getItem(GUEST_PREFS_KEY);
    if (!raw) return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
    const parsed = JSON.parse(raw) as Partial<GuestPreferences>;
    const validExams: ExamFamily[] = ['SSC CGL', 'SSC CHSL', 'SSC GD', 'SSC CPO'];
    const targetExam =
      parsed.targetExam && validExams.includes(parsed.targetExam)
        ? parsed.targetExam
        : 'SSC CGL';
    const targetCycle =
      typeof parsed.targetCycle === 'string' && parsed.targetCycle.trim()
        ? parsed.targetCycle.trim()
        : '2026-27';
    return { targetExam, targetCycle };
  } catch {
    return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
  }
}

interface AuthContextValue {
  authReady: boolean;
  activeUid: string | null;
  user: User | null;
  profile: UserProfile | null;
  targetExam: ExamFamily;
  targetCycle: string;
  isAdmin: boolean;
  authError: string | null;
  signingIn: boolean;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  updateTargetPreferences: (targetExam: ExamFamily, targetCycle: string) => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isBootstrappedAdmin(email: string | null | undefined, emailVerified: boolean): boolean {
  if (!email || !emailVerified) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase());
}

const PROFILE_CACHE_PREFIX = 'ssc_math_user_profile_v1:';

function readCachedUserProfile(uid: string): UserProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    return null;
  }
}

function writeCachedUserProfile(uid: string, prof: UserProfile): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PROFILE_CACHE_PREFIX}${uid}`, JSON.stringify(prof));
  } catch {
    // Ignore storage quota errors
  }
}

const USER_PROFILE_REQUIRED_KEYS = [
  'uid',
  'email',
  'displayName',
  'photoURL',
  'role',
  'targetExam',
  'targetCycle',
  'createdAt',
  'updatedAt',
  'lastLoginAt',
] as const;

const USER_PROGRESS_REQUIRED_KEYS = [
  'uid',
  'pyqsSolved',
  'pyqsAttempted',
  'correctCount',
  'incorrectCount',
  'skippedCount',
  'totalStudySeconds',
  'currentStreak',
  'longestStreak',
  'lastStudyDate',
  'completedConceptIds',
  'chapterSolvedCounts',
  'updatedAt',
] as const;

const USER_PROGRESS_ALLOWED_KEYS = new Set<string>([
  ...USER_PROGRESS_REQUIRED_KEYS,
  'lastActivity',
]);

function needsUserProfileSchemaRepair(data: Record<string, unknown>, uid: string): boolean {
  const keys = Object.keys(data);
  if (keys.length !== USER_PROFILE_REQUIRED_KEYS.length) return true;
  for (const reqKey of USER_PROFILE_REQUIRED_KEYS) {
    if (!(reqKey in data)) return true;
  }
  if (data.uid !== uid) return true;
  if (typeof data.email !== 'string' || !data.email.trim()) return true;
  if (typeof data.displayName !== 'string') return true;
  if (typeof data.photoURL !== 'string') return true;
  if (data.role !== 'student' && data.role !== 'admin') return true;
  if (!['SSC CGL', 'SSC CHSL', 'SSC GD', 'SSC CPO'].includes(String(data.targetExam))) return true;
  if (typeof data.targetCycle !== 'string' || !data.targetCycle.trim()) return true;
  return false;
}

function needsProgressSchemaRepair(data: Record<string, unknown>, uid: string): boolean {
  for (const reqKey of USER_PROGRESS_REQUIRED_KEYS) {
    if (!(reqKey in data)) return true;
  }
  for (const key of Object.keys(data)) {
    if (!USER_PROGRESS_ALLOWED_KEYS.has(key)) return true;
  }
  if (data.uid !== uid) return true;
  if (!Array.isArray(data.completedConceptIds)) return true;
  if (!data.chapterSolvedCounts || typeof data.chapterSolvedCounts !== 'object' || Array.isArray(data.chapterSolvedCounts)) {
    return true;
  }
  return false;
}

async function ensureUserRecords(firebaseUser: User): Promise<UserProfile> {
  const uid = firebaseUser.uid;
  const email = (firebaseUser.email ?? '').slice(0, 200);
  const safeDisplayName = (firebaseUser.displayName ?? (email.split('@')[0] || 'Student')).slice(0, 160);
  const safePhotoUrl = (firebaseUser.photoURL ?? '').slice(0, 1000);
  const isBootAdmin = isBootstrappedAdmin(email, firebaseUser.emailVerified);
  const userPath = `users/${uid}`;
  const progressPath = `user_progress/${uid}`;

  let existingSnap;
  let progSnap;
  let adminSnap = null;
  try {
    const [uSnap, pSnap, aSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'user_progress', uid)),
      isBootAdmin ? getDoc(doc(db, 'admins', uid)).catch(() => null) : Promise.resolve(null),
    ]);
    existingSnap = uSnap;
    progSnap = pSnap;
    adminSnap = aSnap;
  } catch (err) {
    const cached = readCachedUserProfile(uid);
    if (cached && isOfflineOrUnavailableError(err)) {
      return cached;
    }
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  let resolvedProfile: UserProfile;
  const guestDefaults = readGuestPreferences();

  if (!existingSnap.exists()) {
    const newProfile: UserProfile = {
      uid,
      email,
      displayName: safeDisplayName,
      photoURL: safePhotoUrl,
      role: isBootAdmin ? 'admin' : 'student',
      targetExam: guestDefaults.targetExam,
      targetCycle: guestDefaults.targetCycle.slice(0, 32) || '2026-27',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'users', uid), newProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
    resolvedProfile = {
      ...newProfile,
      role: isBootAdmin ? 'admin' : 'student',
    };
  } else {
    const rawData = existingSnap.data() as Record<string, unknown>;
    const data = rawData as Partial<UserProfile>;
    const validExams: ExamFamily[] = ['SSC CGL', 'SSC CHSL', 'SSC GD', 'SSC CPO'];
    const safeTargetExam =
      data.targetExam && validExams.includes(data.targetExam)
        ? data.targetExam
        : guestDefaults.targetExam;
    const safeTargetCycle =
      typeof data.targetCycle === 'string' && data.targetCycle.trim()
        ? data.targetCycle.trim().slice(0, 32)
        : guestDefaults.targetCycle.slice(0, 32) || '2026-27';
    const nextDisplayName = (firebaseUser.displayName ?? data.displayName ?? safeDisplayName).slice(0, 160);
    const nextPhotoUrl = (firebaseUser.photoURL ?? data.photoURL ?? '').slice(0, 1000);
    const nextRole = isBootAdmin ? 'admin' : data.role === 'admin' ? 'admin' : 'student';
    const nextEmail = (typeof data.email === 'string' && data.email.trim() ? data.email : email).slice(0, 200);

    resolvedProfile = {
      uid,
      email: nextEmail,
      displayName: nextDisplayName,
      photoURL: nextPhotoUrl,
      role: nextRole,
      targetExam: safeTargetExam,
      targetCycle: safeTargetCycle,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
      lastLoginAt: data.lastLoginAt,
    };

    try {
      if (needsUserProfileSchemaRepair(rawData, uid)) {
        await setDoc(doc(db, 'users', uid), {
          uid,
          email: nextEmail,
          displayName: nextDisplayName,
          photoURL: nextPhotoUrl,
          role: nextRole,
          targetExam: safeTargetExam,
          targetCycle: safeTargetCycle,
          createdAt: data.createdAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
        });
      } else {
        await updateDoc(doc(db, 'users', uid), {
          displayName: nextDisplayName,
          photoURL: nextPhotoUrl,
          targetExam: safeTargetExam,
          targetCycle: safeTargetCycle,
          lastLoginAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      if (!isOfflineOrUnavailableError(err)) {
        handleFirestoreError(err, OperationType.UPDATE, userPath);
      }
    }
  }

  const syncTasks: Promise<unknown>[] = [];

  if (!progSnap.exists() || needsProgressSchemaRepair(progSnap.data() as Record<string, unknown>, uid)) {
    const normalizedProg = normalizeUserProgressPayload(
      uid,
      progSnap.exists() ? (progSnap.data() as Record<string, unknown>) : null,
    );
    syncTasks.push(
      setDoc(doc(db, 'user_progress', uid), {
        ...normalizedProg,
        updatedAt: serverTimestamp(),
      }).catch((err) => {
        if (!isOfflineOrUnavailableError(err)) {
          handleFirestoreError(err, OperationType.WRITE, progressPath);
        }
      }),
    );
  }

  if (isBootAdmin && adminSnap && !adminSnap.exists()) {
    syncTasks.push(
      setDoc(doc(db, 'admins', uid), {
        uid,
        email,
        grantedAt: serverTimestamp(),
      }).catch(() => {}),
    );
  }

  if (syncTasks.length > 0) {
    await Promise.all(syncTasks);
  }

  writeCachedUserProfile(uid, {
    uid: resolvedProfile.uid,
    email: resolvedProfile.email,
    displayName: resolvedProfile.displayName,
    photoURL: resolvedProfile.photoURL,
    role: resolvedProfile.role,
    targetExam: resolvedProfile.targetExam,
    targetCycle: resolvedProfile.targetCycle,
  });

  return resolvedProfile;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [guestPrefs, setGuestPrefs] = useState<GuestPreferences>(() => readGuestPreferences());
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let authSeq = 0;
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      const seq = ++authSeq;
      if (!fbUser) {
        setUser(null);
        setProfile(null);
        setAuthReady(true);
        return;
      }

      if (!fbUser.emailVerified) {
        setUser(null);
        setProfile(null);
        setAuthError('Please sign in with a verified Google email address.');
        setAuthReady(true);
        return;
      }

      const cached = readCachedUserProfile(fbUser.uid);
      if (cached) {
        setProfile(cached);
      }

      try {
        const prof = await ensureUserRecords(fbUser);
        if (seq !== authSeq) return;
        setUser(fbUser);
        setProfile(prof);
        setAuthError(null);
      } catch (err) {
        if (seq !== authSeq) return;
        if (cached && isOfflineOrUnavailableError(err)) {
          setUser(fbUser);
          setProfile(cached);
          setAuthError(null);
        } else {
          setUser(null);
          setProfile(null);
          setAuthError(
            getReadableErrorMessage(err, 'Unable to initialize your account profile. Please try again.'),
          );
        }
      } finally {
        if (seq === authSeq) {
          setAuthReady(true);
        }
      }
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
        setAuthError('Sign-in window was closed before completing login.');
      } else if (msg.includes('popup-blocked')) {
        setAuthError('Pop-up was blocked by your browser. Please allow pop-ups and try again.');
      } else {
        setAuthError(getReadableErrorMessage(err, 'Google Sign-In failed.'));
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
  }, []);

  const updateTargetPreferences = useCallback(
    async (nextExam: ExamFamily, nextCycle: string) => {
      if (!user) {
        const next: GuestPreferences = { targetExam: nextExam, targetCycle: nextCycle };
        setGuestPrefs(next);
        try {
          localStorage.setItem(GUEST_PREFS_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota issues
        }
        return;
      }
      const path = `users/${user.uid}`;
      const safeCycle = nextCycle.trim().slice(0, 32) || '2026-27';
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          targetExam: nextExam,
          targetCycle: safeCycle,
          lastLoginAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setProfile((prev) => {
          if (!prev) return prev;
          const updated = { ...prev, targetExam: nextExam, targetCycle: safeCycle };
          writeCachedUserProfile(user.uid, updated);
          return updated;
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [user],
  );

  const isAdmin = useMemo(() => {
    if (!user || !profile) return false;
    return (
      profile.role === 'admin' ||
      isBootstrappedAdmin(user.email, user.emailVerified)
    );
  }, [user, profile]);

  const activeUid = authReady && !authError && user && profile ? user.uid : null;
  const targetExam = profile?.targetExam ?? guestPrefs.targetExam;
  const targetCycle = profile?.targetCycle ?? guestPrefs.targetCycle;

  const value = useMemo<AuthContextValue>(
    () => ({
      authReady,
      activeUid,
      user,
      profile,
      targetExam,
      targetCycle,
      isAdmin,
      authError,
      signingIn,
      signInWithGoogle,
      logout,
      updateTargetPreferences,
      clearAuthError: () => setAuthError(null),
    }),
    [
      authReady,
      activeUid,
      user,
      profile,
      targetExam,
      targetCycle,
      isAdmin,
      authError,
      signingIn,
      signInWithGoogle,
      logout,
      updateTargetPreferences,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
