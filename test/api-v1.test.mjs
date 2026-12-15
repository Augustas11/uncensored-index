import assert from 'node:assert/strict';
import test from 'node:test';

import { createV1Handler } from '../api/v1.mjs';
import {
  canonicalModelSlug,
  normalizeAimlapi,
  normalizeChutes,
  normalizeDeepInfra,
  normalizeElectronHub,
  normalizeFeatherlessLive,
  normalizeHuggingFaceRouter,
  normalizeMalibu,
  normalizeMancer,
  normalizeMorpheus,
  normalizeOpenRouter,
  normalizePpq,
  normalizeRedPill,
  normalizeRouteway,
} from '../public/lib/normalize.mjs';
import { PROVIDERS } from '../public/lib/providers.mjs';
import {
  computeQualityPerDollar,
  extractBenchmarksFromRouteway,
  matchQualityForRecord,
} from '../public/lib/quality.mjs';

const TS = '2026-12-15T06:00:00.000Z';

function makeMockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 0,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    end(chunk = '') {
      body += chunk;
    },
    getBody() {
      return body;
    },
  };
}

test('all 17 providers are registered with null default scores and valid SLA profiles', () => {
  assert.equal(PROVIDERS.length, 17);
  for (const p of PROVIDERS) {
    assert.equal(p.trust.score, null, `expected null default score for ${p.id}`);
    assert.equal(p.trust.criteria, null, `expected null default criteria for ${p.id}`);
    assert.ok(p.api_base_url.startsWith('https://'));
    assert.equal(typeof p.sla_profile.zdr_policy, 'boolean');
    assert.equal(typeof p.sla_profile.kbf_supported, 'boolean');
  }
});

test('new provider normalizers parse pricing, TEE, ZDR, KBF, and SLA telemetry accurately', () => {
  const chutes = normalizeChutes(
    {
      data: [
        {
          id: 'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE',
          price: { input: { usd: 0.35 }, output: { usd: 1.4 }, input_cache_read: { usd: 0.049 } },
          context_length: 1048576,
          max_output_length: 393216,
          quantization: 'fp8',
          confidential_compute: true,
          supported_features: ['tools', 'reasoning'],
          input_modalities: ['text', 'image'],
        },
      ],
    },
    TS,
  );
  assert.equal(chutes.length, 1);
  assert.equal(chutes[0].tee_verified, true);
  assert.equal(chutes[0].zdr, true);
  assert.equal(chutes[0].input_usd_per_mtok, 0.35);
  assert.equal(chutes[0].cached_usd_per_mtok, 0.049);
  assert.equal(chutes[0].capabilities.tools, true);
  assert.equal(chutes[0].capabilities.vision, true);

  const redpill = normalizeRedPill(
    {
      data: [
        {
          id: 'phala/qwen4-35b-a3b-uncensored',
          name: 'Phala: Qwen4 35B A3B Uncensored',
          uncensored: true,
          is_tee: true,
          context_length: 1048576,
          pricing: { prompt: '0.00000006', completion: '0.00000036', input_cache_read: '0.000000003' },
          supported_features: ['tools', 'reasoning'],
        },
      ],
    },
    TS,
  );
  assert.equal(redpill.length, 1);
  assert.equal(redpill[0].tee_verified, true);
  assert.equal(redpill[0].input_usd_per_mtok, 0.06);
  assert.equal(redpill[0].output_usd_per_mtok, 0.36);
  assert.equal(redpill[0].cached_usd_per_mtok, 0.003);

  const routewayPayload = {
    data: [
      {
        id: 'glm-5.3-flash-uncensored',
        name: 'Z.ai: GLM 5.3 Flash Uncensored',
        description: 'Community uncensored build',
        context_length: 262144,
        available: true,
        pricing: {
          input: { price_per_million_t: 0.2 },
          output: { price_per_million_t: 0.8 },
          caching: { read: { price_per_million_t: 0.08 } },
        },
        capabilities: { vision: true, function_call: true, reasoning: true },
      },
      {
        id: 'glm-5.3-flash',
        name: 'GLM 5.3 Flash',
        description: 'Mentions uncensored in description only, should not match strict id+name filter',
        benchmarks: {
          artificial_analysis_intelligence_index: 27.8,
          hle: 0.45,
        },
      },
    ],
  };
  const rwRows = normalizeRouteway(routewayPayload, TS);
  assert.equal(rwRows.length, 1);
  assert.equal(rwRows[0].output_usd_per_mtok, 0.8);
  assert.equal(rwRows[0].cached_usd_per_mtok, 0.08);
  assert.equal(rwRows[0].status, 'live');

  const benchMap = extractBenchmarksFromRouteway(routewayPayload, canonicalModelSlug);
  const matched = matchQualityForRecord(rwRows[0], benchMap, canonicalModelSlug);
  assert.equal(matched.intelligence_index, 27.8);
  assert.equal(matched.basis, 'base_model');
  assert.equal(computeQualityPerDollar({ ...rwRows[0], quality: matched }), 79.43);

  const deepinfra = normalizeDeepInfra(
    [
      {
        model_name: 'Gryphe/MythoMax-L2-13b',
        deprecated: 1796161613,
        pricing: { cents_per_input_token: 0.00004, cents_per_output_token: 0.00004 },
      },
      {
        model_name: 'Sao10K/L3.3-70B-Euryale-v2.3',
        deprecated: null,
        private: 0,
        zdr: true,
        max_tokens: 131072,
        quantization: 'fp8',
        pricing: { cents_per_input_token: 0.000085, cents_per_output_token: 0.000085 },
      },
    ],
    TS,
  );
  assert.equal(deepinfra.length, 1);
  assert.equal(deepinfra[0].input_usd_per_mtok, 0.85);
  assert.equal(deepinfra[0].zdr, true);

  const ppq = normalizePpq(
    {
      data: [
        {
          id: 'venice/deepseek-v4-1-flash-1017-uncensored',
          name: 'DeepSeek V4.1 Flash 1017 Uncensored',
          privacyLevel: 'zdr',
          tags: ['uncensored'],
          context_length: 1000000,
          pricing: { input_per_1M_tokens: 0.34, output_per_1M_tokens: 1.39, cache_read_per_1M_tokens: 0.01 },
        },
      ],
    },
    TS,
  );
  assert.equal(ppq.length, 1);
  assert.equal(ppq[0].zdr, true);
  assert.equal(ppq[0].canonical_model, 'deepseek-v4.1-flash-1017');

  const mancer = normalizeMancer(
    {
      data: [
        { id: 'mytholite', name: 'MythoLite', public: true, pricing: { prompt: 0, completion: 0, cached: 0 }, limits: { context: 2560, completion: 150 } },
        { id: 'magnum-72b-v4', name: 'Magnum 72B v4', public: true, pricing: { prompt: 1, completion: 2, cached: 1 }, limits: { context: 32768, completion: 4096 } },
      ],
    },
    TS,
  );
  assert.equal(mancer.length, 2);
  assert.equal(mancer[0].free_quota_kind, 'daily_api');
  assert.equal(mancer[1].output_usd_per_mtok, 2);

  const hf = normalizeHuggingFaceRouter(
    {
      data: [
        {
          id: 'dphn/Dolphin-Mistral-24B-Venice-Edition',
          providers: [
            {
              provider: 'venice',
              provider_name: 'Venice',
              status: 'live',
              context_length: 128000,
              first_token_latency_ms: 669,
              throughput: 66,
              uptime_last_day_percent: 100,
              pricing: { input: 0.2, output: 0.9 },
            },
          ],
        },
      ],
    },
    TS,
  );
  assert.equal(hf.length, 1);
  assert.equal(hf[0].sla.uptime_24h_pct, 100);
  assert.equal(hf[0].sla.ttft_ms, 669);
  assert.equal(hf[0].sla.throughput_tps, 66);

  const fl = normalizeFeatherlessLive(
    {
      data: [
        { id: 'dphn/Dolphin-Mistral-24B-Venice-Edition', is_gated: false, created: 100, context_length: 32768, pricing: { input: 0.7, output: 1.16 } },
        { id: 'some/gated-uncensored', is_gated: true, created: 200, pricing: { input: 1, output: 2 } },
      ],
    },
    TS,
    { existingCanonicals: new Set(['dolphin-mistral-24b']), maxModels: 10 },
  );
  assert.equal(fl.records.length, 1);
  assert.equal(fl.totalUncensoredFound, 1);

  const orWithEp = normalizeOpenRouter(
    {
      data: [
        {
          id: 'thedrummer/cydonia-24b-v4.1',
          name: 'TheDrummer: Cydonia 24B V4.1',
          context_length: 131072,
          pricing: { prompt: '0.0000003', completion: '0.0000005' },
          supported_parameters: ['tools', 'response_format'],
        },
      ],
    },
    TS,
    {
      endpointsByModel: {
        'thedrummer/cydonia-24b-v4.1': [
          { provider_name: 'Parasail', status: 0, uptime_last_1d: 99.93, uptime_last_30m: 100, quantization: 'bf16' },
        ],
      },
    },
  );
  assert.equal(orWithEp[0].sla.uptime_24h_pct, 99.93);
  assert.deepEqual(orWithEp[0].sla.underlying_providers, ['Parasail']);

  const aiml = normalizeAimlapi({
    data: [
      { id: 'aimlapi/glm-5.3-flash-uncensored', type: 'anthropic/messages', info: { name: 'GLM 5.3 Flash Uncensored', contextLength: 200000 } },
      { id: 'aimlapi/glm-5.3-flash-uncensored', type: 'openai/chat-completions', info: { name: 'GLM 5.3 Flash Uncensored', contextLength: 200000 } },
    ],
  }, TS);
  assert.equal(aiml.length, 1);

  const eh = normalizeElectronHub({ data: [{ id: 'venice-uncensored-1.2:free', name: 'Venice Uncensored 1.2 (free)', context_length: 40000 }] }, TS);
  assert.equal(eh[0].free_quota_kind, 'daily_api');

  const mor = normalizeMorpheus({ data: [{ id: 'DeepSeek V4.1 Flash 1017 Abliterated', blockchainID: '0x123' }] }, TS);
  assert.equal(mor.length, 1);
});

test('normalizeMalibu merges live model-health and KBF receipts cleanly', () => {
  const rows = normalizeMalibu(
    {
      free_daily_tokens: 1000000,
      models: [
        {
          id: 'deepseek-v4.1-flash-1214-uncensored',
          slug: 'deepseek-v4.1-flash-1214-uncensored',
          name: 'DeepSeek V4.1 Flash 1214 Uncensored',
          uncensored: true,
          tee: false,
          tier: 'router',
          status: 'live',
          input_usd_per_mtok: 0.42,
          output_usd_per_mtok: 1.49,
          context_window: 1048576,
        },
      ],
    },
    TS,
    {
      nowMs: 1797314000000,
      healthPayload: {
        models: [
          {
            id: 'deepseek-v4.1-flash-1214-uncensored',
            capabilities: { tools: true, vision: false, reasoning: true, response_format: true },
          },
        ],
      },
      verifyPayload: {
        signer: { public_key: 'abc' },
        services: [
          {
            service_slug: 'deepseek-v4-1-flash-1214-uncensored',
            status: 'VERIFIED',
            verified_routes: 2,
            failing_routes: 0,
            receipts: [
              {
                issued_at: 1797313617551,
                payload: {
                  expires_at: 1797328017551,
                  verdict: 'PASS',
                  checks: { kbf_verdict: 'SAME', kbf_passed: true, prompt_bloat_passed: true },
                },
              },
            ],
          },
        ],
      },
    },
  );
  assert.equal(rows[0].kbf.status, 'verified');
  assert.equal(rows[0].kbf.passed, true);
  assert.equal(rows[0].kbf.verified_routes, 2);
  assert.equal(rows[0].kbf.checks.kbf_verdict, 'SAME');
  assert.equal(rows[0].capabilities.tools, true);
});

test('REST API v1 serves all endpoints, filters, comparisons, KBF, SLA, quality, and recommendations', async () => {
  const snapshot = {
    schema: 'uncensoredindex/v2',
    generated_at: TS,
    snapshot_generated_at: TS,
    sources: [
      { id: 'malibu', label: 'Malibu', ok: true, count: 1, catalog_rtt_ms: 120 },
      { id: 'chutes', label: 'Chutes AI', ok: true, count: 1, catalog_rtt_ms: 210 },
    ],
    kbf_meta: { tracked_count: 1, verified_count: 1, degraded_count: 0, failing_count: 0 },
    records: [
      {
        key: 'malibu:glm-5.3-flash-uncensored',
        provider: 'malibu',
        provider_label: 'Malibu',
        model_id: 'glm-5.3-flash-uncensored',
        display_name: 'GLM 5.3 Flash Uncensored',
        canonical_model: 'glm-5.3-flash',
        family: 'GLM',
        input_usd_per_mtok: 0.096,
        output_usd_per_mtok: 0.32,
        cached_usd_per_mtok: 0.024,
        context_window: 200000,
        tee_verified: false,
        zdr: true,
        free_quota_kind: 'daily_api',
        free_tier: '1,000,000 free tokens/day',
        capabilities: { tools: true, vision: false, reasoning: true, json_mode: true, streaming: true },
        kbf: { status: 'verified', verdict: 'PASS', passed: true, verified_routes: 2, failing_routes: 0 },
        sla: { uptime_24h_pct: 99.95, ttft_ms: 220, throughput_tps: 95, catalog_rtt_ms: 120, published_sla_pct: 99.9 },
        quality: { intelligence_index: 27.8, coding_index: 24.0, composite_score: 27.8, matched_model: 'glm-5.3-flash', basis: 'base_model' },
      },
      {
        key: 'chutes:dealignai/GLM-5.3-Flash-UNCENSORED-TEE',
        provider: 'chutes',
        provider_label: 'Chutes AI',
        model_id: 'dealignai/GLM-5.3-Flash-UNCENSORED-TEE',
        display_name: 'GLM-5.3-Flash-UNCENSORED-TEE',
        canonical_model: 'glm-5.3-flash',
        family: 'GLM',
        input_usd_per_mtok: 0.25,
        output_usd_per_mtok: 0.9,
        cached_usd_per_mtok: 0.05,
        context_window: 262144,
        tee_verified: true,
        zdr: true,
        free_quota_kind: 'payg',
        capabilities: { tools: true, vision: false, reasoning: true, json_mode: true, streaming: true },
        kbf: { status: 'not_audited', verdict: null, passed: null },
        sla: { catalog_rtt_ms: 210, published_sla_pct: null },
        quality: { intelligence_index: 27.8, coding_index: 24.0, composite_score: 27.8, matched_model: 'glm-5.3-flash', basis: 'base_model' },
      },
    ],
  };

  const handler = createV1Handler({
    readFileFn: async () => JSON.stringify(snapshot),
    fetchFn: async () => {
      throw new Error('offline');
    },
  });

  const call = async (url, method = 'GET') => {
    const res = makeMockRes();
    await handler({ method, url }, res);
    return { status: res.statusCode, headers: res.headers, body: res.getBody() };
  };

  const root = await call('/api/v1');
  assert.equal(root.status, 200);
  assert.equal(JSON.parse(root.body).version, '2.0.0');

  const models = await call('/api/v1/models?kbf=verified&tools=true');
  assert.equal(models.status, 200);
  assert.equal(JSON.parse(models.body).total, 1);

  const modelDetail = await call('/api/v1/models/glm-5.3-flash');
  assert.equal(modelDetail.status, 200);
  assert.equal(JSON.parse(modelDetail.body).provider_count, 2);

  const providers = await call('/api/v1/providers?tee=true');
  assert.equal(providers.status, 200);
  assert.ok(JSON.parse(providers.body).providers.every((p) => p.sla_profile.tee_attestation));

  const compare = await call('/api/v1/compare?model=glm-5.3-flash');
  assert.equal(compare.status, 200);
  const cmpJson = JSON.parse(compare.body);
  assert.equal(cmpJson.winners.cheapest_output, 'malibu:glm-5.3-flash-uncensored');
  assert.deepEqual(cmpJson.winners.tee_verified_keys, ['chutes:dealignai/GLM-5.3-Flash-UNCENSORED-TEE']);

  const recommend = await call('/api/v1/recommend?priority=privacy&require_tee=true&client=curl');
  assert.equal(recommend.status, 200);
  const recJson = JSON.parse(recommend.body);
  assert.equal(recJson.primary.provider, 'chutes');
  assert.match(recJson.client_config.snippet, /llm\.chutes\.ai\/v1\/chat\/completions/);

  const kbf = await call('/api/v1/kbf');
  assert.equal(kbf.status, 200);
  assert.equal(JSON.parse(kbf.body).total_models, 1);

  const sla = await call('/api/v1/sla');
  assert.equal(sla.status, 200);
  assert.equal(JSON.parse(sla.body).providers.length, 17);

  const quality = await call('/api/v1/quality?metric=intelligence');
  assert.equal(quality.status, 200);
  assert.equal(JSON.parse(quality.body).items[0].canonical_model, 'glm-5.3-flash');

  const notFound = await call('/api/v1/models/nonexistent-model-xyz');
  assert.equal(notFound.status, 404);

  const badMethod = await call('/api/v1/models', 'POST');
  assert.equal(badMethod.status, 405);
});

import { readFileSync } from 'node:fs';
import { createVotesStore } from '../api/_votes-store.mjs';

test('community upvote store and /api/v1/votes endpoint work end-to-end with null defaults', async () => {
  const store = createVotesStore({ memoryStore: new Map() });
  const initial = await store.getAll();
  assert.equal(initial.storage, 'ephemeral');
  assert.equal(initial.votes.malibu.score, null);
  assert.equal(initial.votes.malibu.upvotes, 0);
  assert.equal(initial.votes.chutes.score, null);

  const handler = createV1Handler({
    votesStore: store,
    readFileFn: async () => JSON.stringify({ schema: 'uncensoredindex/v2', generated_at: TS, sources: [], records: [] }),
    fetchFn: async () => {
      throw new Error('offline');
    },
  });

  const postVote = async (payload) => {
    const res = makeMockRes();
    await handler({ method: 'POST', url: '/api/v1/votes', body: payload }, res);
    return { status: res.statusCode, body: JSON.parse(res.getBody()) };
  };

  const up1 = await postVote({ provider: 'chutes', action: 'upvote', previous: null });
  assert.equal(up1.status, 200);
  assert.equal(up1.body.rating.upvotes, 1);
  assert.equal(up1.body.rating.score, 5.0);

  const toggleOff = await postVote({ provider: 'chutes', action: 'remove', previous: 'upvote' });
  assert.equal(toggleOff.status, 200);
  assert.equal(toggleOff.body.rating.upvotes, 0);
  assert.equal(toggleOff.body.rating.score, null);

  const badProv = await postVote({ provider: 'nonexistent', action: 'upvote' });
  assert.equal(badProv.status, 400);
  assert.equal(badProv.body.error, 'unknown_provider');

  const getRes = makeMockRes();
  await handler({ method: 'GET', url: '/api/v1/votes' }, getRes);
  assert.equal(getRes.statusCode, 200);
  const votesJson = JSON.parse(getRes.getBody());
  assert.equal(votesJson.votes.malibu.score, null);
});

test('public/index.html uses unclipped square Malibu logo and collapsible 17-provider wall', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /src="\/malibu-logo-mark\.png"/);
  assert.doesNotMatch(html, /malibu-logo-mark-white\.png/);
  assert.match(html, /id="provider-wall-toggle"/);
  assert.match(html, /aria-controls="provider-wall"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<section class="provider-wall" id="provider-wall"[^>]*\bhidden\b/);
  assert.match(html, /All 17 Uncensored AI Providers/);
});
