import { Router, type Request, type Response } from 'express';
import type { AppSettingsState, DictionaryEntry, DictionarySearchItem } from '../../src/types/kamus';
import { DictionaryService } from './dictionaryService';

interface DictionaryControllerDeps {
  dictionaryService: DictionaryService;
  getSettings: () => Promise<AppSettingsState>;
  recordSearchTerm?: (req: Request, term: string) => Promise<void>;
}

const CURATED_FEATURED_SLUGS = [
  'karunia',
  'integritas',
  'literasi',
  'gotong-royong',
  'pendidikan',
  'kreativitas',
];

export function createDictionaryRouter(deps: DictionaryControllerDeps): Router {
  const router = Router();
  const { dictionaryService, getSettings, recordSearchTerm } = deps;

  router.get('/search', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '');
      const limit = Math.max(1, Math.min(12, Number(req.query.limit || 8)));
      const settings = await getSettings();

      const searchOutcome = await dictionaryService.searchWords(q, {
        limit,
        settings,
      });

      if (q.trim().length >= 2 && recordSearchTerm) {
        recordSearchTerm(req, q.trim()).catch(() => {});
      }

      // If exact/canonical match exists as top result, optionally enrich primary entry
      let primaryEntry: DictionaryEntry | null = null;
      const exactHit = searchOutcome.items.find(
        (item) =>
          item.match === 'exact' ||
          item.match === 'baku_redirect' ||
          item.headword.toLowerCase() === searchOutcome.query.toLowerCase()
      );
      if (exactHit) {
        const detail = await dictionaryService.lookupWord(exactHit.slug, { settings });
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

      res.status(statusCode).json({
        ...searchOutcome,
        entry: primaryEntry,
      });
    } catch (err) {
      res.status(503).json({
        status: 'error',
        query: String(req.query.q || ''),
        items: [],
        entry: null,
        message: 'Layanan kamus sedang tidak dapat dihubungi. Silakan coba kembali.',
        error: (err as Error).message,
      });
    }
  });

  router.get('/suggest', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '');
      const settings = await getSettings();
      const searchOutcome = await dictionaryService.searchWords(q, {
        limit: 7,
        settings,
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
        res.status(searchOutcome.status === 'rate_limited' ? 429 : 503).json({
          suggestions: [],
          didYouMean: [],
          source: searchOutcome.source,
          message: searchOutcome.message,
          error: searchOutcome.message,
        });
        return;
      }

      res.json({
        suggestions: exactAndPrefix.length > 0 ? exactAndPrefix : searchOutcome.items,
        didYouMean: typoSuggestions,
        source: searchOutcome.source,
        message: searchOutcome.message,
      });
    } catch {
      res.status(503).json({
        suggestions: [],
        didYouMean: [],
        error: 'Layanan kamus sedang tidak dapat dihubungi. Silakan coba kembali.',
      });
    }
  });

  router.get('/words/:slug', async (req: Request, res: Response) => {
    try {
      const slug = String(req.params.slug || '');
      const settings = await getSettings();
      const outcome = await dictionaryService.lookupWord(slug, { settings });

      if (outcome.status === 'found' && outcome.entry && recordSearchTerm) {
        recordSearchTerm(req, outcome.entry.headword).catch(() => {});
      }

      const httpStatus =
        outcome.status === 'found'
          ? 200
          : outcome.status === 'not_found'
            ? 404
            : outcome.status === 'rate_limited'
              ? 429
              : 503;

      res.status(httpStatus).json(outcome);
    } catch {
      res.status(503).json({
        status: 'error',
        query: String(req.params.slug || ''),
        entry: null,
        suggestions: [],
        message: 'Layanan kamus sedang tidak dapat dihubungi. Silakan coba kembali.',
      });
    }
  });

  router.get('/featured', async (_req: Request, res: Response) => {
    try {
      const settings = await getSettings();
      const dayIndex = Math.floor(Date.now() / 86_400_000) % CURATED_FEATURED_SLUGS.length;
      const todaySlug = CURATED_FEATURED_SLUGS[dayIndex];

      const dailyOutcome = await dictionaryService.lookupWord(todaySlug, { settings });
      const popularQueries = CURATED_FEATURED_SLUGS.map((slug) => ({
        word: slug.replace(/-/g, ' '),
        slug,
      }));

      res.json({
        date: new Date().toISOString().slice(0, 10),
        dailyEntry: dailyOutcome.status === 'found' ? dailyOutcome.entry : null,
        popularQueries,
        source: dailyOutcome.source,
        status: dailyOutcome.status,
      });
    } catch {
      res.json({
        date: new Date().toISOString().slice(0, 10),
        dailyEntry: null,
        popularQueries: CURATED_FEATURED_SLUGS.map((slug) => ({
          word: slug.replace(/-/g, ' '),
          slug,
        })),
        status: 'error',
      });
    }
  });

  return router;
}
