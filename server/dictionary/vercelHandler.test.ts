import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import {
  getVercelDictionaryService,
  handleCategoriesApiRequest,
  handleDictionaryApiRequest,
  handleWordsApiRequest,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from './vercelHandler';
import { DictionaryService } from './dictionaryService';
import { KamusDaringProvider } from './dictionaryProvider';

function createMockReq(opts: {
  method?: string;
  url?: string;
  query?: Record<string, string | string[]>;
}): VercelLikeRequest {
  const req = new PassThrough() as unknown as VercelLikeRequest;
  req.method = opts.method || 'GET';
  req.url = opts.url || '/';
  req.query = opts.query;
  req.headers = {};
  return req;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let bodyText = '';
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), String(value));
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: string | Buffer) {
      if (chunk) bodyText += chunk.toString();
    },
  } as unknown as VercelLikeResponse;

  return {
    res,
    headers,
    getJson: () => JSON.parse(bodyText),
    getBodyText: () => bodyText,
  };
}

function createStubDictionaryService(capturedHeaders: Array<Record<string, string>>) {
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    const reqHeaders = new Headers(init?.headers);
    capturedHeaders.push({
      url,
      userAgent: reqHeaders.get('user-agent') || '',
      accept: reqHeaders.get('accept') || '',
    });

    if (url.includes('/v1/search')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              slug: 'hantam',
              headword: 'hantam',
              syllables: 'han·tam',
              match: 'exact',
              note: null,
              preview: 'pukul atau tinju keras',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('/v1/words/')) {
      const slug = url.split('/v1/words/')[1]?.split('?')[0] || 'hantam';
      return new Response(
        JSON.stringify({
          data: {
            slug,
            headword: slug.replace(/-/g, ' '),
            syllables: slug,
            wordClasses: ['Verba'],
            senses: [{ number: 1, wordClass: 'Verba', definition: 'memukul dengan keras' }],
            relations: [],
            rhymes: [],
          },
          links: {
            web: `https://kamusdaring.web.id/${slug}`,
            self: `https://kamusdaring.web.id/v1/words/${slug}`,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  };

  return new DictionaryService({
    providers: {
      kamusdaring: new KamusDaringProvider({ fetchFn }),
    },
  });
}

test('handleDictionaryApiRequest handles search, word lookup, suggest, featured, CORS, and User-Agent', async () => {
  const captured: Array<Record<string, string>> = [];
  const service = createStubDictionaryService(captured);

  // 1. /api/dictionary/search?q=hantam
  {
    const req = createMockReq({ url: '/api/dictionary/search?q=hantam&limit=5', query: { slug: ['search'], q: 'hantam', limit: '5' } });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.equal(mock.headers.get('access-control-allow-origin'), '*');
    const data = mock.getJson();
    assert.equal(data.status, 'ok');
    assert.equal(data.items[0].slug, 'hantam');
    assert.equal(data.entry.headword, 'hantam');
    assert.ok(captured[0].userAgent.includes('EduZoneKAMUS'));
  }

  // 2. /api/dictionary/words/hantam
  {
    const req = createMockReq({ url: '/api/dictionary/words/hantam', query: { slug: ['words', 'hantam'] } });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.equal(mock.getJson().status, 'found');
  }

  // 3. /api/dictionary?q=hantam (root serverless endpoint fallback)
  {
    const req = createMockReq({ url: '/api/dictionary?q=hantam', query: { q: 'hantam' } });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.equal(mock.getJson().items[0].slug, 'hantam');
  }

  // 4. /api/dictionary/suggest?q=hantam
  {
    const req = createMockReq({ url: '/api/dictionary/suggest?q=hantam', query: { slug: ['suggest'], q: 'hantam' } });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.ok(Array.isArray(mock.getJson().suggestions));
  }

  // 5. /api/dictionary/featured
  {
    const req = createMockReq({ url: '/api/dictionary/featured', query: { slug: ['featured'] } });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.ok(mock.getJson().dailyEntry);
    assert.ok(mock.getJson().popularQueries.length > 0);
  }

  // 6. OPTIONS preflight
  {
    const req = createMockReq({ method: 'OPTIONS', url: '/api/dictionary/search' });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 204);
    assert.equal(mock.headers.get('access-control-allow-origin'), '*');
  }

  // 7. Disallowed POST method
  {
    const req = createMockReq({ method: 'POST', url: '/api/dictionary/search' });
    const mock = createMockRes();
    await handleDictionaryApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 405);
  }
});

test('handleWordsApiRequest handles daily, trending, random, external-lookup, and slug lookup', async () => {
  const captured: Array<Record<string, string>> = [];
  const service = createStubDictionaryService(captured);

  {
    const req = createMockReq({ url: '/api/words/daily', query: { slug: ['daily'] } });
    const mock = createMockRes();
    await handleWordsApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.ok(mock.getJson().entry);
  }

  {
    const req = createMockReq({ url: '/api/words/trending', query: { slug: ['trending'] } });
    const mock = createMockRes();
    await handleWordsApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.ok(mock.getJson().popularQueries.length > 0);
  }

  {
    const req = createMockReq({ url: '/api/words/random', query: { slug: ['random'] } });
    const mock = createMockRes();
    await handleWordsApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.ok(mock.getJson().entry);
  }

  {
    const req = createMockReq({
      url: '/api/words/external-lookup?q=hantam',
      query: { slug: ['external-lookup'], q: 'hantam' },
    });
    const mock = createMockRes();
    await handleWordsApiRequest(req, mock.res, { dictionaryService: service });
    assert.equal(mock.res.statusCode, 200);
    assert.equal(mock.getJson().status, 'found');
  }
});

test('handleCategoriesApiRequest returns curated categories and getVercelDictionaryService honors DICTIONARY_API_BASE_URL', async () => {
  const req = createMockReq({ url: '/api/categories' });
  const mock = createMockRes();
  await handleCategoriesApiRequest(req, mock.res);
  assert.equal(mock.res.statusCode, 200);
  assert.ok(mock.getJson().categories.length > 0);

  const prev = process.env.DICTIONARY_API_BASE_URL;
  process.env.DICTIONARY_API_BASE_URL = 'https://custom-kamus.example.id';
  try {
    const svc = getVercelDictionaryService();
    assert.equal(svc.getProvider('kamusdaring').config.baseUrl, 'https://custom-kamus.example.id/v1');
  } finally {
    if (prev === undefined) delete process.env.DICTIONARY_API_BASE_URL;
    else process.env.DICTIONARY_API_BASE_URL = prev;
    getVercelDictionaryService();
  }
});
