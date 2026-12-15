import { timingSafeEqual } from 'node:crypto';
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
import { PROVIDERS_BY_ID } from '../public/lib/providers.mjs';
import { validateSubmissionPayload } from '../public/lib/rewards.mjs';
import {
  buildLiveMergedIndex,
  CACHE_CONTROL_HEADER,
  fetchMalibuVerifyBundle,
  readStaticSnapshot,
  setStandardApiHeaders,
} from './_live-malibu.mjs';
import { defaultRewardsStore } from './_rewards-store.mjs';
import { defaultVotesStore } from './_votes-store.mjs';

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

async function readJsonBody(req, maxBytes = 8192) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return JSON.parse(req.body || '{}');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request body exceeds 8KB limit');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

function verifyBearerToken(req, expectedToken) {
  const header = String(req.headers?.authorization || '');
  if (!header.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7).trim(), 'utf8');
  const expected = Buffer.from(String(expectedToken || ''), 'utf8');
  if (supplied.length === 0 || supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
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

function sendJson(
  res,
  status,
  payload,
  { head = false, cacheControl = CACHE_CONTROL_HEADER, allowedMethods = 'GET, HEAD, OPTIONS' } = {},
) {
  res.statusCode = status;
  setStandardApiHeaders(res, 'application/json; charset=utf-8', cacheControl, allowedMethods);
  res.setHeader('X-API-Version', '2.0');
  res.end(head ? '' : JSON.stringify(payload));
}

export function createV1Handler(deps = {}) {
  const readFileFn = deps.readFileFn || readFile;
  const fetchFn = deps.fetchFn || fetch;
  const votesStore = deps.votesStore || defaultVotesStore;
  const rewardsStore = deps.rewardsStore || defaultRewardsStore;

  return async function handler(req, res) {
    const { route, segments, query } = parseRequestContext(req);
    const isVotesRoute = route === 'votes';
    const isRewardsRead = route === 'rewards';
    const isSubmissionsPost = route === 'submissions';
    const isRedeemPost = route === 'rewards/redeem';
    const isApprovePost = route === 'rewards/approve';

    const allowedMethods = isVotesRoute
      ? 'GET, POST, HEAD, OPTIONS'
      : isSubmissionsPost || isRedeemPost || isApprovePost
        ? 'POST, OPTIONS'
        : 'GET, HEAD, OPTIONS';

    if (req.method === 'OPTIONS') {
      setStandardApiHeaders(res, 'application/json; charset=utf-8', 'no-store', allowedMethods);
      res.setHeader('X-API-Version', '2.0');
      res.statusCode = 204;
      res.end();
      return;
    }

    const isHead = req.method === 'HEAD';

    if (isVotesRoute && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 4096);
        const provider = String(body?.provider || '').trim().toLowerCase();
        const action = String(body?.action || 'upvote').trim().toLowerCase();
        const previous = body?.previous ? String(body.previous).trim().toLowerCase() : null;

        if (!PROVIDERS_BY_ID[provider]) {
          sendJson(res, 400, { error: 'unknown_provider', provider }, { cacheControl: 'no-store', allowedMethods });
          return;
        }
        if (!['upvote', 'downvote', 'remove'].includes(action)) {
          sendJson(
            res,
            400,
            { error: 'invalid_action', allowed: ['upvote', 'downvote', 'remove'] },
            { cacheControl: 'no-store', allowedMethods },
          );
          return;
        }
        if (previous && !['upvote', 'downvote'].includes(previous)) {
          sendJson(res, 400, { error: 'invalid_previous_vote' }, { cacheControl: 'no-store', allowedMethods });
          return;
        }

        const state = await votesStore.applyVote({ provider, action, previous });
        sendJson(
          res,
          200,
          {
            schema: 'uncensoredindex/votes-v1',
            storage: state.storage,
            provider,
            rating: state.votes[provider],
            votes: state.votes,
          },
          { cacheControl: 'no-store', allowedMethods },
        );
      } catch (err) {
        sendJson(
          res,
          400,
          { error: 'invalid_vote_request', message: err?.message || 'Bad request' },
          { cacheControl: 'no-store', allowedMethods },
        );
      }
      return;
    }

    if (isSubmissionsPost && req.method === 'POST') {
      try {
        const [body, snapshot] = await Promise.all([
          readJsonBody(req, 8192),
          readStaticSnapshot({ readFileFn }).catch(() => ({ records: [] })),
        ]);
        const check = validateSubmissionPayload(body, snapshot);
        if (!check.ok) {
          sendJson(
            res,
            check.status,
            { error: check.error, message: check.message },
            { cacheControl: 'no-store', allowedMethods },
          );
          return;
        }
        const created = await rewardsStore.createSubmission(check.value);
        sendJson(
          res,
          201,
          {
            schema: 'uncensoredindex/submission-v1',
            storage: created.storage,
            submission: created.submission,
            github_issue_url: created.github_issue_url,
          },
          { cacheControl: 'no-store', allowedMethods },
        );
      } catch (err) {
        sendJson(
          res,
          400,
          { error: 'invalid_submission', message: err?.message || 'Bad request' },
          { cacheControl: 'no-store', allowedMethods },
        );
      }
      return;
    }

    if (isRedeemPost && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 4096);
        const result = await rewardsStore.requestRedemption({
          handle: body?.handle,
          coins: body?.coins,
          malibuContact: body?.malibu_contact,
        });
        sendJson(
          res,
          201,
          {
            schema: 'uncensoredindex/redemption-v1',
            storage: result.storage,
            redemption: result.redemption,
            account: result.account,
          },
          { cacheControl: 'no-store', allowedMethods },
        );
      } catch (err) {
        sendJson(
          res,
          err?.status || 400,
          { error: err?.code || 'redemption_failed', message: err?.message || 'Bad request' },
          { cacheControl: 'no-store', allowedMethods },
        );
      }
      return;
    }

    if (isApprovePost && req.method === 'POST') {
      const adminToken = deps.adminToken ?? process.env.REWARDS_ADMIN_TOKEN ?? '';
      if (!adminToken) {
        sendJson(
          res,
          503,
          { error: 'rewards_admin_not_configured', message: 'REWARDS_ADMIN_TOKEN is not configured.' },
          { cacheControl: 'no-store', allowedMethods },
        );
        return;
      }
      if (!verifyBearerToken(req, adminToken)) {
        sendJson(res, 401, { error: 'unauthorized' }, { cacheControl: 'no-store', allowedMethods });
        return;
      }
      try {
        const body = await readJsonBody(req, 4096);
        const result = await rewardsStore.approveSubmission({
          submissionId: body?.submission_id,
          decision: body?.decision || 'verified',
          customCoins: body?.custom_coins,
        });
        sendJson(
          res,
          200,
          {
            schema: 'uncensoredindex/approval-v1',
            storage: result.storage,
            submission: result.submission,
            account: result.account,
          },
          { cacheControl: 'no-store', allowedMethods },
        );
      } catch (err) {
        sendJson(
          res,
          err?.status || 400,
          { error: err?.code || 'approval_failed', message: err?.message || 'Bad request' },
          { cacheControl: 'no-store', allowedMethods },
        );
      }
      return;
    }

    if (req.method !== 'GET' && !isHead) {
      res.setHeader('Allow', allowedMethods);
      sendJson(res, 405, { error: 'method_not_allowed' }, { cacheControl: 'no-store', allowedMethods });
      return;
    }

    try {
      if (isVotesRoute) {
        const state = await votesStore.getAll();
        sendJson(
          res,
          200,
          {
            schema: 'uncensoredindex/votes-v1',
            storage: state.storage,
            votes: state.votes,
          },
          { head: isHead, cacheControl: 'no-store', allowedMethods },
        );
        return;
      }

      if (isRewardsRead) {
        const overview = await rewardsStore.getOverview({ handle: query.handle || null });
        sendJson(res, 200, overview, { head: isHead, cacheControl: 'no-store', allowedMethods });
        return;
      }

      if (route === 'openapi.json') {
        const spec = await readOpenApiSpec(readFileFn);
        if (!spec) {
          sendJson(res, 404, { error: 'openapi_not_found' }, { head: isHead, cacheControl: 'no-store' });
          return;
        }
        sendJson(res, 200, spec, { head: isHead });
        return;
      }

      const [indexPayload, votesState] = await Promise.all([
        buildLiveMergedIndex(deps),
        votesStore.getAll().catch(() => ({ storage: 'ephemeral', votes: null })),
      ]);
      const votesMap = votesState?.votes || null;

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
              votes: '/api/v1/votes',
              rewards: '/api/v1/rewards',
              submissions: '/api/v1/submissions',
              redeem: '/api/v1/rewards/redeem',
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
          const result = queryModels(indexPayload, query, { votesMap });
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
        const detail = getModelBySlug(indexPayload, slug, query, { votesMap });
        if (!detail) {
          sendJson(res, 404, { error: 'model_not_found', model: slug }, { head: isHead, cacheControl: 'no-store' });
          return;
        }
        sendJson(res, 200, detail, { head: isHead });
        return;
      }

      if (head === 'providers') {
        if (segments.length === 1) {
          sendJson(res, 200, queryProviders(indexPayload, query, { votesMap }), { head: isHead });
          return;
        }
        const detail = getProviderById(indexPayload, segments[1], query, { votesMap });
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
        sendJson(res, 200, compareModels(indexPayload, query, { votesMap }), { head: isHead });
        return;
      }

      if (head === 'recommend' && segments.length === 1) {
        sendJson(res, 200, recommendRoute(indexPayload, query, { votesMap }), { head: isHead });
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
        sendJson(res, 200, querySla(indexPayload, query, { votesMap }), { head: isHead });
        return;
      }

      if (head === 'quality' && segments.length === 1) {
        sendJson(res, 200, queryQuality(indexPayload, query, { votesMap }), { head: isHead });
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
