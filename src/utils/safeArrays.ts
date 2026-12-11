import type {
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  SubtopicItem,
  TaxonomyFacets,
  TopicItem,
} from '../types/content';

export interface NormalizedTaxonomyPayload {
  chapters: ChapterItem[];
  topics: TopicItem[];
  subtopics: SubtopicItem[];
  concepts: ConceptItem[];
  facets: TaxonomyFacets;
}

export const EMPTY_TAXONOMY_FACETS: TaxonomyFacets = {
  exams: [],
  years: [],
  tiers: [],
  shifts: [],
  difficulties: [],
  counts: {
    chapters: 0,
    topics: 0,
    subtopics: 0,
    concepts: 0,
    formulas: 0,
    rules: 0,
    tricks: 0,
    solvedExamples: 0,
    totalCanonicalQuestions: 0,
    readyQuestions: 0,
    reviewRequiredQuestions: 0,
    ineligibleQuestions: 0,
  },
};

export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function safeMap<T, U>(
  value: unknown,
  mapper: (item: T, index: number, array: T[]) => U,
): U[] {
  return asArray<T>(value).map(mapper);
}

function toSafeInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.round(val) : 0;
}

export function normalizeTaxonomyFacets(raw: unknown): TaxonomyFacets {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...EMPTY_TAXONOMY_FACETS,
      counts: { ...EMPTY_TAXONOMY_FACETS.counts },
    };
  }
  const obj = raw as Partial<TaxonomyFacets>;
  const rawCounts =
    obj.counts && typeof obj.counts === 'object' && !Array.isArray(obj.counts)
      ? obj.counts
      : ({} as Partial<TaxonomyFacets['counts']>);

  return {
    exams: asArray(obj.exams),
    years: asArray(obj.years),
    tiers: asArray(obj.tiers),
    shifts: asArray(obj.shifts),
    difficulties: asArray(obj.difficulties),
    counts: {
      chapters: toSafeInt(rawCounts.chapters),
      topics: toSafeInt(rawCounts.topics),
      subtopics: toSafeInt(rawCounts.subtopics),
      concepts: toSafeInt(rawCounts.concepts),
      formulas: toSafeInt(rawCounts.formulas),
      rules: toSafeInt(rawCounts.rules),
      tricks: toSafeInt(rawCounts.tricks),
      solvedExamples: toSafeInt(rawCounts.solvedExamples),
      totalCanonicalQuestions: toSafeInt(rawCounts.totalCanonicalQuestions),
      readyQuestions: toSafeInt(rawCounts.readyQuestions),
      reviewRequiredQuestions: toSafeInt(rawCounts.reviewRequiredQuestions),
      ineligibleQuestions: toSafeInt(rawCounts.ineligibleQuestions),
    },
  };
}

export function normalizeTaxonomyPayload(raw: unknown): NormalizedTaxonomyPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if ('error' in obj && typeof obj.error === 'string' && !Array.isArray(obj.chapters)) {
    return null;
  }
  if (!Array.isArray(obj.chapters) && !Array.isArray(obj.concepts)) {
    return null;
  }

  return {
    chapters: asArray<ChapterItem>(obj.chapters),
    topics: asArray<TopicItem>(obj.topics),
    subtopics: asArray<SubtopicItem>(obj.subtopics),
    concepts: asArray<ConceptItem>(obj.concepts),
    facets: normalizeTaxonomyFacets(obj.facets),
  };
}

export function normalizeItemsListResponse<T>(raw: unknown): {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.items)) {
    return null;
  }
  const items = asArray<T>(obj.items);
  return {
    items,
    total: typeof obj.total === 'number' && Number.isFinite(obj.total) ? obj.total : items.length,
    page: typeof obj.page === 'number' && Number.isFinite(obj.page) && obj.page > 0 ? obj.page : 1,
    limit: typeof obj.limit === 'number' && Number.isFinite(obj.limit) && obj.limit > 0 ? obj.limit : 15,
    totalPages:
      typeof obj.totalPages === 'number' && Number.isFinite(obj.totalPages) && obj.totalPages > 0
        ? obj.totalPages
        : 1,
  };
}

export function normalizeAllocatedResponse(raw: unknown): {
  allocated: CanonicalQuestion[];
  availableRemainingCount: number;
  totalMatchingPoolCount: number;
  excludedCompletedCount: number;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.allocated)) {
    return null;
  }
  const allocated = asArray<CanonicalQuestion>(obj.allocated);
  return {
    allocated,
    availableRemainingCount: toSafeInt(obj.availableRemainingCount),
    totalMatchingPoolCount: toSafeInt(obj.totalMatchingPoolCount),
    excludedCompletedCount: toSafeInt(obj.excludedCompletedCount),
  };
}

export function looksLikeHtmlPayload(text: string): boolean {
  const trimmed = text.trimStart().slice(0, 64).toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body')
  );
}
