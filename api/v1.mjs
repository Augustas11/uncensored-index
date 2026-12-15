import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  compareModels,
  getModelBySlug,
  getProviderById,
  queryKbf,
  queryModels,
  queryProviders,
  queryQuality,
  querySla,
  recommendRoute,
} from '../public/lib/api-engine.mjs';
import { toCsv } from '../public/lib/normalize.mjs';
import {
  buildLiveMergedIndex,
  CACHE_CONTROL_HEADER,
  fetchMalibuVerifyBundle,
  setStandardApiHeaders,
} from './_live-malibu.mjs';

async function readOpenApiSpec(readFileFn = readFile) {
  const candidates = [
    new URL('../public/openapi.json', import.meta.url),
    join(process.cwd(), 'public', 'openapi.json'),
  ];
  for (const target of candidates) {
    try {
      const raw = await readFileFn(target, 'utf8');
      return JSON.parse(raw);
    } catch {
      // try next path
    }
  }
  return null;
}

function parseRequestContext(req) {
  const url = new URL(req.url || '/api/v1', 'https://uncensoredindex.ai');
  const query = {};
  for (const [k, v] of url.searchParams.entries()) {
    query[k] = v;
  }
  if (req.query && typeof req.query === 'object') {
    for (const [k, v] of Object.entries(req.query)) {
      query[k] = Array.isArray(v) ? v[0] : v;
    }
  }

  let route = '';
  if (query.route != null) {
    route = String(query.route);
    delete query.route;
  } else {
    route = url.pathname.replace(/^\/api\/v1\/?/, '');
  }
  route = route.replace(/^\/+|\/+$/g, '');
  const segments = route ? route.split('/').map((s) => decodeURIComponent(s)) : [];
  return { route, segments, query };
}

function sendJson(res, status, payload, { head = false, cacheControl = CACHE_CONTROL_HEADER } = {}) {
  res.statusCode = status;
  setStandardApiHeaders(res, 'application/json; charset=utf-8', cacheControl);
  res.setHeader('X-API-Version', '2.0');
  res.end(head ? '' : JSON.stringify(payload));
}

export function createV1Handler(deps = {}) {
  const readFileFn = deps.readFileFn || readFile;
  const fetchFn = deps.fetchFn || fetch;

  return async function handler(req, res) {
    if (req.method === 'OPTIONS') {
      setStandardApiHeaders(res, 'application/json; charset=utf-8');
      res.setHeader('X-API-Version', '2.0');
      res.statusCode = 204;
      res.end();
      return;
    }

    const isHead = req.method === 'HEAD';
    if (req.method !== 'GET' && !isHead) {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      sendJson(res, 405, { error: 'method_not_allowed' }, { cacheControl: 'no-store' });
      return;
    }

    try {
      const { route, segments, query } = parseRequestContext(req);

      if (route === 'openapi.json') {
        const spec = await readOpenApiSpec(readFileFn);
        if (!spec) {
          sendJson(res, 404, { error: 'openapi_not_found' }, { head: isHead, cacheControl: 'no-store' });
          return;
        }
        sendJson(res, 200, spec, { head: isHead });
        return;
      }

      const indexPayload = await buildLiveMergedIndex(deps);

      if (segments.length === 0) {
        sendJson(
          res,
          200,
          {
            name: 'UncensoredIndex REST API v1',
            version: '2.0.0',
            usp: 'ALL Providers AND ALL Uncensored AI models in one place',
            generated_at: indexPayload.generated_at,
            live_malibu: Boolean(indexPayload.live_malibu),
            total_records: indexPayload.total_records,
            unique_canonical_models: indexPayload.unique_canonical_models || null,
            providers_count: indexPayload.providers_count || null,
            openapi_url: 'https://uncensoredindex.ai/api/v1/openapi.json',
            endpoints: {
              models: '/api/v1/models',
              model_detail: '/api/v1/models/{canonical_slug}',
              providers: '/api/v1/providers',
              provider_detail: '/api/v1/providers/{provider_id}',
              compare: '/api/v1/compare?model={canonical_slug}',
              recommend: '/api/v1/recommend?priority=balanced',
              kbf: '/api/v1/kbf',
              sla: '/api/v1/sla',
              quality: '/api/v1/quality',
              health: '/api/v1/health',
              openapi: '/api/v1/openapi.json',
            },
          },
          { head: isHead },
        );
        return;
      }

      const head = segments[0];

      if (head === 'health' && segments.length === 1) {
        const sources = Array.isArray(indexPayload.sources) ? indexPayload.sources : [];
        sendJson(
          res,
          200,
          {
            ok: true,
            generated_at: indexPayload.generated_at,
            snapshot_generated_at: indexPayload.snapshot_generated_at,
            live_malibu: Boolean(indexPayload.live_malibu),
            total_records: indexPayload.total_records,
            sources_ok: sources.filter((s) => s.ok).length,
            sources_total: sources.length,
            kbf_meta: indexPayload.kbf_meta || null,
          },
          { head: isHead },
        );
        return;
      }

      if (head === 'models') {
        if (segments.length === 1) {
          const result = queryModels(indexPayload, query);
          if (String(query.format || '').trim().toLowerCase() === 'csv') {
            res.statusCode = 200;
            setStandardApiHeaders(res, 'text/csv; charset=utf-8');
            res.setHeader('X-API-Version', '2.0');
            res.end(isHead ? '' : toCsv(result.items));
            return;
          }
          sendJson(res, 200, result, { head: isHead });
          return;
        }
        const slug = segments.slice(1).join('/');
        const detail = getModelBySlug(indexPayload, slug, query);
        if (!detail) {
          sendJson(res, 404, { error: 'model_not_found', model: slug }, { head: isHead, cacheControl: 'no-store' });
          return;
        }
        sendJson(res, 200, detail, { head: isHead });
        return;
      }

      if (head === 'providers') {
        if (segments.length === 1) {
          sendJson(res, 200, queryProviders(indexPayload, query), { head: isHead });
          return;
        }
        const detail = getProviderById(indexPayload, segments[1], query);
        if (!detail) {
          sendJson(res, 404, { error: 'provider_not_found', provider: segments[1] }, { head: isHead, cacheControl: 'no-store' });
          return;
        }
        sendJson(res, 200, detail, { head: isHead });
        return;
      }

      if (head === 'compare' && segments.length === 1) {
        if (!query.model && !query.canonical && !query.keys) {
          sendJson(
            res,
            400,
            { error: 'missing_comparison_target', message: 'Provide ?model=<canonical_slug> or ?keys=<provider:model_id,...>' },
            { head: isHead, cacheControl: 'no-store' },
          );
          return;
        }
        sendJson(res, 200, compareModels(indexPayload, query), { head: isHead });
        return;
      }

      if (head === 'recommend' && segments.length === 1) {
        sendJson(res, 200, recommendRoute(indexPayload, query), { head: isHead });
        return;
      }

      if (head === 'kbf' && segments.length === 1) {
        const wantReceipts = String(query.include_receipts || '').toLowerCase() === 'true' || query.include_receipts === '1';
        const liveVerify = wantReceipts
          ? (deps.verifyBundle || (await fetchMalibuVerifyBundle({ fetchFn, timeoutMs: 3500 })))
          : null;
        const cacheHdr = wantReceipts ? 'public, s-maxage=60, stale-while-revalidate=300' : CACHE_CONTROL_HEADER;
        sendJson(res, 200, queryKbf(indexPayload, liveVerify, query), { head: isHead, cacheControl: cacheHdr });
        return;
      }

      if (head === 'sla' && segments.length === 1) {
        sendJson(res, 200, querySla(indexPayload, query), { head: isHead });
        return;
      }

      if (head === 'quality' && segments.length === 1) {
        sendJson(res, 200, queryQuality(indexPayload, query), { head: isHead });
        return;
      }

      sendJson(res, 404, { error: 'endpoint_not_found', path: `/api/v1/${route}` }, { head: isHead, cacheControl: 'no-store' });
    } catch (err) {
      sendJson(
        res,
        500,
        { error: 'api_unavailable', message: err?.message || 'Unknown error' },
        { head: isHead, cacheControl: 'no-store' },
      );
    }
  };
}

export default createV1Handler();
