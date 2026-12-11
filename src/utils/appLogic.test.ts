import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanMathArtifacts } from './mathText.ts';
import {
  detectEmbeddedIframe,
  getStandaloneAppUrl,
  resolveInstallGuidanceMode,
} from './pwaHelpers.ts';
import { parseShareUrl } from './shareLink.ts';
import {
  computeWeaknessClassification,
  getPreviousDateKey,
  getTodayDateKey,
  isOfflineOrUnavailableError,
  normalizeUserProgressPayload,
  sanitizeBoundedStringMap,
  sanitizeLastActivity,
  sortByCreatedDesc,
  sortByDateKeyDesc,
  toSortMillis,
  toValidDocId,
} from './studyMathHelpers.ts';

describe('studyMathHelpers', () => {
  it('sanitizes Firestore document IDs safely and within length limits', () => {
    assert.equal(toValidDocId('Q/123:Algebra?'), 'Q_123_Algebra_');
    assert.equal(toValidDocId('   ', 'FALLBACK_ID'), 'FALLBACK_ID');
    assert.equal(toValidDocId('a'.repeat(200), 'FALLBACK', 128).length, 128);
  });

  it('sorts timestamped records descending in memory without composite index dependency', () => {
    const items = [
      { id: 'old', createdAt: { seconds: 100 } },
      { id: 'newest', createdAt: { seconds: 300 } },
      { id: 'mid', createdAt: 200_000 },
    ];
    const sorted = sortByCreatedDesc(items, 2);
    assert.deepEqual(
      sorted.map((x) => x.id),
      ['newest', 'mid'],
    );
    assert.equal(toSortMillis('2025-01-15T10:00:00Z'), Date.parse('2025-01-15T10:00:00Z'));
  });

  it('sorts daily log dateKeys descending', () => {
    const logs = [{ dateKey: '2025-01-01' }, { dateKey: '2025-03-10' }, { dateKey: '2025-02-05' }];
    assert.deepEqual(
      sortByDateKeyDesc(logs, 3).map((l) => l.dateKey),
      ['2025-03-10', '2025-02-05', '2025-01-01'],
    );
  });

  it('computes weakness classifications across insufficient, strong, improving, and weak states', () => {
    assert.equal(
      computeWeaknessClassification({
        attempts: 2,
        correct: 2,
        incorrect: 0,
        recentOutcomes: ['CORRECT', 'CORRECT'],
      }).classification,
      'INSUFFICIENT_EVIDENCE',
    );

    const strong = computeWeaknessClassification({
      attempts: 8,
      correct: 7,
      incorrect: 1,
      recentOutcomes: ['CORRECT', 'CORRECT', 'CORRECT'],
    });
    assert.equal(strong.classification, 'STRONG');
    assert.equal(strong.confidence, 'HIGH');

    const improving = computeWeaknessClassification({
      attempts: 5,
      correct: 2,
      incorrect: 3,
      recentOutcomes: ['INCORRECT', 'CORRECT', 'CORRECT'],
    });
    assert.equal(improving.classification, 'IMPROVING');

    const weak = computeWeaknessClassification({
      attempts: 5,
      correct: 1,
      incorrect: 4,
      recentOutcomes: ['INCORRECT', 'INCORRECT', 'CORRECT'],
    });
    assert.equal(weak.classification, 'WEAK');
  });

  it('calculates IST date keys and previous calendar date', () => {
    const sample = new Date('2025-05-01T19:00:00.000Z'); // 2025-05-02 00:30 IST
    assert.equal(getTodayDateKey(sample), '2025-05-02');
    assert.equal(getPreviousDateKey('2025-03-01'), '2025-02-28');
  });

  it('normalizes legacy or partial user_progress docs to match Firestore security rules', () => {
    const normalized = normalizeUserProgressPayload(
      'uid-123',
      {
        uid: 'wrong-uid',
        pyqsSolved: -5,
        pyqsAttempted: 12.7,
        correctCount: '8',
        completedConceptIds: ['CON-1', 42, ''],
        chapterSolvedCounts: { 'CH/01': 3.4, 'CH-02': -2 },
        legacyExtraField: 'should-be-dropped',
      },
      { skippedCount: 2 },
    );

    assert.equal(normalized.uid, 'uid-123');
    assert.equal(normalized.pyqsSolved, 0);
    assert.equal(normalized.pyqsAttempted, 13);
    assert.equal(normalized.correctCount, 0);
    assert.equal(normalized.skippedCount, 2);
    assert.deepEqual(normalized.completedConceptIds, ['CON-1']);
    assert.deepEqual(normalized.chapterSolvedCounts, { 'CH/01': 3, 'CH-02': 0 });
    assert.equal('legacyExtraField' in normalized, false);
  });

  it('sanitizes lastActivity resume pointers and bounded string maps', () => {
    assert.equal(sanitizeLastActivity(null), undefined);
    const valid = sanitizeLastActivity({
      type: 'MOCK',
      tab: 'mock',
      title: 'SSC CGL Mock',
      currentIndex: 999,
      totalCount: 25,
      updatedAtMs: 12345.6,
      sessionId: 'mock/abc',
    });
    assert.deepEqual(valid, {
      type: 'MOCK',
      tab: 'mock',
      title: 'SSC CGL Mock',
      sessionId: 'mock/abc',
      currentIndex: 199,
      totalCount: 25,
      updatedAtMs: 12346,
    });

    const map = sanitizeBoundedStringMap({ 'Q/1': 'a', '': 'b', 'Q-2': 'long-option-trimmed' }, 2, 10, 4);
    assert.deepEqual(map, { 'Q/1': 'a', 'Q-2': 'long' });
  });

  it('distinguishes genuine offline/unavailable errors from permission or rule failures', () => {
    assert.equal(isOfflineOrUnavailableError({ code: 'unavailable', message: 'offline' }), true);
    assert.equal(
      isOfflineOrUnavailableError(new Error('Failed to get document because the client is offline.')),
      true,
    );
    assert.equal(
      isOfflineOrUnavailableError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }),
      false,
    );
  });
});

describe('mathText', () => {
  it('renders subscripted Greek variables, degree notations, and fractions cleanly', () => {
    assert.equal(cleanMathArtifacts('\\theta_1 + \\alpha_2 = 135^°'), 'θ₁ + α₂ = 135°');
    assert.equal(cleanMathArtifacts('x = 135^{\\circ} - \\theta_{2}'), 'x = 135° - θ₂');
    assert.equal(cleanMathArtifacts('\\frac{3}{4} + \\sqrt{16}'), '3/4 + √16');
  });
});

describe('pwaHelpers', () => {
  it('detects embedded iframe contexts including cross-origin SecurityError', () => {
    const topObj = {};
    const selfObj = {};
    assert.equal(detectEmbeddedIframe({ self: selfObj, top: topObj }), true);
    assert.equal(detectEmbeddedIframe({ self: topObj, top: topObj }), false);

    const throwingWin = {
      get self() {
        return {};
      },
      get top() {
        throw new Error('Blocked a frame with origin');
      },
    };
    assert.equal(detectEmbeddedIframe(throwingWin), true);
  });

  it('normalizes standalone launch URL cleanly and resolves install guidance priority', () => {
    assert.equal(
      getStandaloneAppUrl('https://ais-dev-example.run.app/?tab=practice#hash'),
      'https://ais-dev-example.run.app/?tab=practice',
    );
    assert.equal(
      resolveInstallGuidanceMode({
        isInstalled: true,
        isInstallable: true,
        isInIframe: true,
        isIOS: false,
      }),
      'installed',
    );
    assert.equal(
      resolveInstallGuidanceMode({
        isInstalled: false,
        isInstallable: false,
        isInIframe: true,
        isIOS: false,
      }),
      'iframe',
    );
    assert.equal(
      resolveInstallGuidanceMode({
        isInstalled: false,
        isInstallable: true,
        isInIframe: false,
        isIOS: false,
      }),
      'native',
    );
    assert.equal(
      resolveInstallGuidanceMode({
        isInstalled: false,
        isInstallable: false,
        isInIframe: false,
        isIOS: true,
      }),
      'ios',
    );
  });
});

describe('shareLink', () => {
  it('parses valid share query targets and ignores unknown tabs', () => {
    assert.deepEqual(parseShareUrl('?tab=rapid10&chapter=ch1&q=Q-42'), {
      tab: 'rapid10',
      chapterId: 'ch1',
      conceptId: undefined,
      qId: 'Q-42',
    });
    assert.equal(parseShareUrl('?tab=admin').tab, undefined);
  });
});
