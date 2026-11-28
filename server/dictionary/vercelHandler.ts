import type { IncomingMessage, ServerResponse } from 'http';
import type {
  AppSettingsState,
  DictionaryEntry,
  DictionarySearchItem,
} from '../../src/types/kamus';
import { SEED_CATEGORIES } from '../../src/data/seedDictionary';
import { DictionaryService } from './dictionaryService';
import { KamusDaringProvider, resolveDictionaryApiBaseUrl } from './dictionaryProvider';

export interface VercelLikeRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
}

export interface VercelLikeResponse extends ServerResponse {
  status?: (code: number) => VercelLikeResponse;
  json?: (body: unknown) => void;
  send?: (body: unknown) => void;
}

const CURATED_FEATURED_SLUGS = [
  'karunia',
  'integritas',
  'literasi',
  'gotong-royong',
  'pendidikan',
  'kreativitas',
];

const RANDOM_WORD_POOL = [
  ...CURATED_FEATURED_SLUGS,
  'empati',
  'konservasi',
  'nusantara',
  'bijaksana',
  'analisis',
  'kualitas',
  'nasihat',
];

const DEFAULT_VERCEL_SETTINGS: AppSettingsState = {
  siteName: 'EduZone KAMUS',
  tagline: 'Kenali Kata. Pahami Makna. Kuasai Bahasa.',
  aiDailyLimit: 30,
  allowPublicWordSuggestions: false,
  externalLookupEnabled: true,
  externalProvider: 'kamusdaring',
  externalCacheDurationMinutes: 60,
};

let cachedBaseUrl: string | null = null;
let cachedService: DictionaryService | null = null;

export function getVercelDictionaryService(): DictionaryService {
  const currentBaseUrl = resolveDictionaryApiBaseUrl();
  if (!cachedService || cachedBaseUrl !== currentBaseUrl) {
    cachedBaseUrl = currentBaseUrl;
    cachedService = new DictionaryService({
      providers: {
        kamusdaring: new KamusDaringProvider({ baseUrl: currentBaseUrl }),
      },
    });
  }
  return cachedService;
}

function setCorsHeaders(res: VercelLikeResponse, cacheControl: string): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
}

export function sendJson(
  res: VercelLikeResponse,
  statusCode: number,
  payload: unknown,
  cacheControl = 'no-store'
): void {
  setCorsHeaders(res, cacheControl);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const statusTarget = res.status(statusCode);
    if (typeof statusTarget?.json === 'function') {
      statusTarget.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function handlePreflightOrInvalidMethod(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
    res.statusCode = 204;
    res.end();
    return true;
  }
  if (method !== 'GET') {
    sendJson(res, 405, {
      status: 'error',
      message: 'Metode tidak diizinkan. Gunakan GET.',
    });
    return true;
  }
  return false;
}

function parseUrlParts(req: VercelLikeRequest): {
  pathname: string;
  searchParams: URLSearchParams;
} {
  const rawUrl = req.url || '/';
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    return {
      pathname: parsed.pathname,
      searchParams: parsed.searchParams,
    };
  } catch {
    const [pathPart, queryPart = ''] = rawUrl.split('?');
    return {
      pathname: pathPart || '/',
      searchParams: new URLSearchParams(queryPart),
    };
  }
}

function getQueryParam(
  req: VercelLikeRequest,
  searchParams: URLSearchParams,
  key: string
): string {
  const fromSearch = searchParams.get(key);
  if (fromSearch !== null) return fromSearch;
  const raw = req.query?.[key];
  if (Array.isArray(raw)) return String(raw[0] || '');
  return raw !== undefined ? String(raw) : '';
}

function resolveSegments(
  req: VercelLikeRequest,
  pathname: string,
  basePrefix: string
): string[] {
  const qSlug = req.query?.slug;
  if (Array.isArray(qSlug) && qSlug.length > 0) {
    return qSlug.map((s) => decodeURIComponent(String(s))).filter(Boolean);
  }
  if (typeof qSlug === 'string' && qSlug.trim()) {
    return qSlug
      .split('/')
      .map((s) => decodeURIComponent(s.trim()))
      .filter(Boolean);
  }

  let trimmed = pathname;
  if (trimmed.startsWith(basePrefix)) {
    trimmed = trimmed.slice(basePrefix.length);
  }
  return trimmed
    .split('/')
    .map((s) => {
      try {
        return decodeURIComponent(s.trim());
      } catch {
        return s.trim();
      }
    })
    .filter(Boolean);
}

export async function handleDictionaryApiRequest(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  deps?: { dictionaryService?: DictionaryService }
): Promise<void> {
  if (handlePreflightOrInvalidMethod(req, res)) return;

  const dictionaryService = deps?.dictionaryService || getVercelDictionaryService();
  const { pathname, searchParams } = parseUrlParts(req);
  const segments = resolveSegments(req, pathname, '/api/dictionary');
  const action = getQueryParam(req, searchParams, 'action').trim().toLowerCase();
  const qParam = getQueryParam(req, searchParams, 'q').trim();
  const wordParam = getQueryParam(req, searchParams, 'word').trim();
  const slugParam = getQueryParam(req, searchParams, 'slug').trim();

  const routeKey = segments[0]?.toLowerCase() || action || '';

  try {
    // 1. /api/dictionary/featured or ?action=featured
    if (routeKey === 'featured') {
      const dayIndex = Math.floor(Date.now() / 86_400_000) % CURATED_FEATURED_SLUGS.length;
      const todaySlug = CURATED_FEATURED_SLUGS[dayIndex];
      const dailyOutcome = await dictionaryService.lookupWord(todaySlug, {
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      const popularQueries = CURATED_FEATURED_SLUGS.map((slug) => ({
        word: slug.replace(/-/g, ' '),
        slug,
      }));
      sendJson(
        res,
        200,
        {
          date: new Date().toISOString().slice(0, 10),
          dailyEntry: dailyOutcome.status === 'found' ? dailyOutcome.entry : null,
          popularQueries,
          source: dailyOutcome.source,
          status: dailyOutcome.status,
        },
        'public, s-maxage=300, stale-while-revalidate=600'
      );
      return;
    }

    // 2. /api/dictionary/suggest?q=... or ?action=suggest
    if (routeKey === 'suggest') {
      const searchOutcome = await dictionaryService.searchWords(qParam, {
        limit: 7,
        settings: DEFAULT_VERCEL_SETTINGS,
      });

      const exactAndPrefix: DictionarySearchItem[] = [];
      const typoSuggestions: DictionarySearchItem[] = [];
      for (const item of searchOutcome.items) {
        if (item.match === 'typo_correction') {
          typoSuggestions.push(item);
        } else {
          exactAndPrefix.push(item);
        }
      }

      if (searchOutcome.status === 'error' || searchOutcome.status === 'rate_limited') {
        sendJson(res, searchOutcome.status === 'rate_limited' ? 429 : 503, {
          suggestions: [],
          didYouMean: [],
          source: searchOutcome.source,
          message: searchOutcome.message,
          error: searchOutcome.message,
        });
        return;
      }

      sendJson(
        res,
        200,
        {
          suggestions: exactAndPrefix.length > 0 ? exactAndPrefix : searchOutcome.items,
          didYouMean: typoSuggestions,
          source: searchOutcome.source,
          message: searchOutcome.message,
        },
        'public, s-maxage=120, stale-while-revalidate=300'
      );
      return;
    }

    // 3. /api/dictionary/words/:slug or ?slug=... / ?word=...
    if (
      routeKey === 'words' ||
      routeKey === 'word' ||
      (!routeKey && (slugParam || wordParam) && !qParam)
    ) {
      const targetSlug = segments[1] || slugParam || wordParam || '';
      const outcome = await dictionaryService.lookupWord(targetSlug, {
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      const httpStatus =
        outcome.status === 'found'
          ? 200
          : outcome.status === 'not_found'
            ? 404
            : outcome.status === 'rate_limited'
              ? 429
              : 503;

      sendJson(
        res,
        httpStatus,
        outcome,
        httpStatus === 200 ? 'public, s-maxage=300, stale-while-revalidate=600' : 'no-store'
      );
      return;
    }

    // 4. /api/dictionary/search?q=... or /api/dictionary?q=...
    if (routeKey === 'search' || (!routeKey && qParam)) {
      const limitRaw = Number(getQueryParam(req, searchParams, 'limit') || 8);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(12, limitRaw)) : 8;
      const searchOutcome = await dictionaryService.searchWords(qParam, {
        limit,
        settings: DEFAULT_VERCEL_SETTINGS,
      });

      let primaryEntry: DictionaryEntry | null = null;
      const exactHit = searchOutcome.items.find(
        (item) =>
          item.match === 'exact' ||
          item.match === 'baku_redirect' ||
          item.headword.toLowerCase() === searchOutcome.query.toLowerCase()
      );
      if (exactHit) {
        const detail = await dictionaryService.lookupWord(exactHit.slug, {
          settings: DEFAULT_VERCEL_SETTINGS,
        });
        if (detail.status === 'found') {
          primaryEntry = detail.entry;
        }
      }

      const statusCode =
        searchOutcome.status === 'rate_limited'
          ? 429
          : searchOutcome.status === 'error'
            ? 503
            : 200;

      sendJson(
        res,
        statusCode,
        {
          ...searchOutcome,
          entry: primaryEntry,
        },
        statusCode === 200 ? 'public, s-maxage=180, stale-while-revalidate=300' : 'no-store'
      );
      return;
    }

    sendJson(res, 400, {
      status: 'error',
      query: '',
      items: [],
      entry: null,
      message: 'Parameter pencarian (q) atau kata (slug) wajib disertakan.',
    });
  } catch (err) {
    sendJson(res, 503, {
      status: 'error',
      query: qParam || slugParam || wordParam || '',
      items: [],
      entry: null,
      message: 'Layanan kamus sedang tidak dapat dihubungi. Silakan coba kembali.',
      error: (err as Error).message,
    });
  }
}

export async function handleWordsApiRequest(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  deps?: { dictionaryService?: DictionaryService }
): Promise<void> {
  if (handlePreflightOrInvalidMethod(req, res)) return;

  const dictionaryService = deps?.dictionaryService || getVercelDictionaryService();
  const { pathname, searchParams } = parseUrlParts(req);
  const segments = resolveSegments(req, pathname, '/api/words');
  const first = segments[0]?.toLowerCase() || '';

  try {
    if (!first) {
      const q = getQueryParam(req, searchParams, 'q').trim();
      const letter = getQueryParam(req, searchParams, 'letter').trim();
      const page = Math.max(1, Number(getQueryParam(req, searchParams, 'page') || 1));
      const pageSize = Math.max(1, Math.min(24, Number(getQueryParam(req, searchParams, 'pageSize') || 12)));
      const effectiveQuery = q || letter;

      if (!effectiveQuery) {
        sendJson(res, 200, {
          items: [],
          didYouMean: [],
          total: 0,
          page,
          pageSize,
          totalPages: 1,
        });
        return;
      }

      const searchOutcome = await dictionaryService.searchWords(effectiveQuery, {
        limit: pageSize,
        settings: DEFAULT_VERCEL_SETTINGS,
      });

      sendJson(res, 200, {
        items: searchOutcome.items,
        didYouMean: [],
        total: searchOutcome.items.length,
        page: 1,
        pageSize,
        totalPages: 1,
        source: searchOutcome.source,
        message: searchOutcome.message,
      });
      return;
    }

    if (first === 'suggest') {
      const q = getQueryParam(req, searchParams, 'q').trim();
      if (!q) {
        sendJson(res, 200, { suggestions: [], didYouMean: [] });
        return;
      }
      const outcome = await dictionaryService.searchWords(q, {
        limit: 7,
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      sendJson(res, 200, {
        suggestions: outcome.items.filter((i) => i.match !== 'typo_correction'),
        didYouMean: outcome.items.filter((i) => i.match === 'typo_correction'),
        source: outcome.source,
        message: outcome.message,
      });
      return;
    }

    if (first === 'daily') {
      const today = new Date().toISOString().slice(0, 10);
      const dayIndex = Math.floor(Date.now() / 86_400_000) % CURATED_FEATURED_SLUGS.length;
      const slug = CURATED_FEATURED_SLUGS[dayIndex];
      const outcome = await dictionaryService.lookupWord(slug, {
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      sendJson(
        res,
        200,
        {
          date: today,
          entry: outcome.status === 'found' ? outcome.entry : null,
          word: null,
          source: outcome.source,
        },
        'public, s-maxage=300, stale-while-revalidate=600'
      );
      return;
    }

    if (first === 'trending') {
      sendJson(
        res,
        200,
        {
          trending: [],
          popularQueries: CURATED_FEATURED_SLUGS.map((slug) => ({
            word: slug.replace(/-/g, ' '),
            slug,
          })),
        },
        'public, s-maxage=300, stale-while-revalidate=600'
      );
      return;
    }

    if (first === 'random') {
      const pick = RANDOM_WORD_POOL[Math.floor(Math.random() * RANDOM_WORD_POOL.length)];
      const outcome = await dictionaryService.lookupWord(pick, {
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      if (outcome.status === 'found' && outcome.entry) {
        sendJson(res, 200, {
          entry: outcome.entry,
          word: { slug: outcome.entry.slug, word: outcome.entry.headword },
        });
        return;
      }
      sendJson(res, 404, { error: outcome.message });
      return;
    }

    if (first === 'external-lookup') {
      const q = getQueryParam(req, searchParams, 'q').trim();
      const lookupResult = await dictionaryService.lookupWord(q, {
        settings: DEFAULT_VERCEL_SETTINGS,
      });
      sendJson(res, 200, {
        status: lookupResult.status,
        entry: lookupResult.entry,
        suggestions: lookupResult.suggestions,
        message: lookupResult.message,
        providerName: lookupResult.source.providerName,
        sourceDocsUrl: lookupResult.source.docsUrl,
        cacheStatus: lookupResult.cacheStatus,
      });
      return;
    }

    // /api/words/:slug
    const outcome = await dictionaryService.lookupWord(segments[0], {
      settings: DEFAULT_VERCEL_SETTINGS,
    });
    if (outcome.status === 'found' && outcome.entry) {
      sendJson(
        res,
        200,
        outcome,
        'public, s-maxage=300, stale-while-revalidate=600'
      );
      return;
    }
    const statusCode =
      outcome.status === 'not_found'
        ? 404
        : outcome.status === 'rate_limited'
          ? 429
          : 503;
    sendJson(res, statusCode, { error: outcome.message, ...outcome });
  } catch (err) {
    sendJson(res, 503, {
      status: 'error',
      error: (err as Error).message,
      message: 'Layanan kamus sedang tidak dapat dihubungi. Silakan coba kembali.',
    });
  }
}

export async function handleCategoriesApiRequest(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflightOrInvalidMethod(req, res)) return;
  sendJson(
    res,
    200,
    { categories: SEED_CATEGORIES },
    'public, s-maxage=3600, stale-while-revalidate=86400'
  );
}
