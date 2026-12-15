import assert from 'node:assert/strict';
import test from 'node:test';

import { createIndexHandler } from '../api/index.mjs';
import { createMalibuPricesHandler } from '../api/malibu-prices.mjs';
import { generateClientConfig, PROVIDER_PRESETS } from '../public/lib/config-generator.mjs';
import {
  buildCanonicalRouteIndex,
  computeBestValueScore,
  computeCacheSavingsPct,
  computeWorkloadCost,
  filterAndSortRecords,
  getProviderTrust,
  isFreeDailyApiRecord,
  parseStateFromSearch,
  PROVIDER_TRUST_SCORES,
  serializeStateToSearch,
} from '../public/lib/index-utils.mjs';
import {
  buildCurlBenchmarkCommand,
  parseSseDeltaLines,
  summarizeBenchRun,
} from '../public/lib/latency-tester.mjs';
import {
  canonicalModelSlug,
  documentedFeatherlessEntries,
  inferFamily,
  mergeCatalogWithMalibu,
  normalizeMalibu,
  normalizeNanoGpt,
  normalizeNearAi,
  normalizeOpenRouter,
  normalizeUnrestrictable,
  normalizeVenice,
  toCsv,
} from '../public/lib/normalize.mjs';

const TS = '2026-12-15T04:05:23.000Z';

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

test('normalizers extract pricing, context, TEE flags, and distinguish PAYG vs free daily tiers', () => {
  assert.equal(inferFamily('deepseek-v4.1-flash-uncensored'), 'DeepSeek');
  assert.equal(inferFamily('zai-org/glm-5.3-flash-uncensored'), 'GLM');

  const malibu = normalizeMalibu(
    {
      free_daily_tokens: 1000000,
      models: [
        {
          id: 'deepseek-v4.1-flash-uncensored-tee',
          slug: 'deepseek-v4.1-flash-uncensored-tee',
          name: 'DeepSeek V4.1 Flash Uncensored TEE',
          uncensored: true,
          tee: true,
          tier: 'tee',
          status: 'live',
          input_usd_per_mtok: 0.45,
          output_usd_per_mtok: 1.79,
          cached_usd_per_mtok: 0.06,
          context_window: 1048576,
          max_output_tokens: 131072,
        },
        {
          id: 'glm-5.3-flash-uncensored',
          slug: 'glm-5.3-flash-uncensored',
          name: 'GLM 5.3 Flash Uncensored',
          uncensored: true,
          tee: false,
          tier: 'apple_silicon',
          status: 'live',
          input_usd_per_mtok: 0.096,
          output_usd_per_mtok: 0.32,
          cached_usd_per_mtok: 0.024,
          context_window: 200000,
        },
        {
          id: 'deepseek-v4.1-flash-1214-uncensored',
          slug: 'deepseek-v4.1-flash-1214-uncensored',
          name: 'DeepSeek V4.1 Flash 1214 Uncensored',
          uncensored: true,
          tee: false,
          tier: 'router',
          status: 'off',
          input_usd_per_mtok: 0.42,
          output_usd_per_mtok: 1.49,
          cached_usd_per_mtok: 0.018,
          context_window: null,
        },
        {
          id: 'claude-sonnet-5.5',
          name: 'Claude Sonnet 5.5',
          uncensored: false,
          input_usd_per_mtok: 1.2,
          output_usd_per_mtok: 6.0,
        },
      ],
    },
    TS,
  );
  assert.equal(malibu.length, 3);
  assert.equal(malibu[0].tee_verified, true);
  assert.equal(malibu[0].verify_url, 'https://malibu.tech/verify/');
  assert.equal(malibu[0].free_quota_kind, 'payg');
  assert.equal(malibu[0].free_tier, null);

  assert.equal(malibu[1].quantization, 'MLX quantized (signed catalog)');
  assert.equal(malibu[1].free_quota_kind, 'daily_api');
  assert.match(malibu[1].free_tier, /1,000,000 free tokens\/day/);

  assert.equal(malibu[2].model_id, 'deepseek-v4.1-flash-1214-uncensored');
  assert.equal(malibu[2].input_usd_per_mtok, 0.42);
  assert.equal(malibu[2].output_usd_per_mtok, 1.49);
  assert.equal(malibu[2].status, 'off');
  assert.equal(malibu[2].free_quota_kind, 'payg');
  assert.equal(malibu[2].free_tier, null);

  const orRows = normalizeOpenRouter(
    {
      data: [
        {
          id: 'thedrummer/cydonia-24b-v4.1',
          name: 'TheDrummer: Cydonia 24B V4.1',
          description: 'Uncensored and creative writing model',
          context_length: 131072,
          pricing: { prompt: '0.0000003', completion: '0.0000009' },
        },
        { id: 'openai/gpt-5', name: 'GPT-5', description: 'Flagship assistant', pricing: { prompt: '0.000005', completion: '0.000015' } },
      ],
    },
    TS,
  );
  assert.equal(orRows.length, 1);
  assert.equal(orRows[0].family, 'Mistral');
  assert.equal(orRows[0].input_usd_per_mtok, 0.3);
  assert.equal(orRows[0].output_usd_per_mtok, 0.9);
  assert.equal(orRows[0].free_quota_kind, 'payg');

  const veniceRows = normalizeVenice(
    {
      data: [
        {
          id: 'olafangensan-glm-4.7-flash-heretic',
          context_length: 200000,
          model_spec: {
            capabilities: { quantization: 'fp8' },
            pricing: { input: { usd: 0.07 }, output: { usd: 0.4 } },
          },
        },
      ],
    },
    TS,
  );
  assert.equal(veniceRows.length, 1);
  assert.equal(veniceRows[0].quantization, 'fp8');
  assert.equal(veniceRows[0].free_quota_kind, 'web_trial');

  const nanoRows = normalizeNanoGpt(
    {
      data: [
        {
          id: 'xtools-at/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic',
          pricing: { prompt: '0.0000002', completion: '0.0000006' },
        },
      ],
    },
    TS,
  );
  assert.equal(nanoRows.length, 1);
  assert.equal(nanoRows[0].input_usd_per_mtok, 0.2);

  const nearRows = normalizeNearAi(
    {
      data: [
        {
          id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
          context_length: 1048576,
          pricing: { input: 0.3, output: 1.2 },
        },
      ],
    },
    TS,
  );
  assert.equal(nearRows.length, 1);
  assert.equal(nearRows[0].tee_verified, true);
  assert.equal(nearRows[0].input_usd_per_mtok, 0.3);

  const urRows = normalizeUnrestrictable(
    [
      { id: 'glm-5.3-flash-uncensored', kind: 'Uncensored', input: 0.121, output: 0.424, context_window: 200000 },
      { id: 'glm-5.3-abliterated', kind: 'Abliterated', input: 2.328, output: 4.656, context_window: 131072 },
    ],
    TS,
  );
  assert.equal(urRows.length, 2);
  assert.equal(urRows[0].output_usd_per_mtok, 0.424);
  assert.equal(urRows[1].model_id, 'glm-5.3-abliterated');

  const flRows = documentedFeatherlessEntries(TS);
  assert.equal(flRows.length, 1);
  assert.equal(flRows[0].source_type, 'documented_plan');
  assert.equal(flRows[0].free_quota_kind, 'paid_plan');
});

test('canonicalModelSlug groups identical open-weight releases across providers', () => {
  assert.equal(canonicalModelSlug('glm-5.3-flash-uncensored'), 'glm-5.3-flash');
  assert.equal(canonicalModelSlug('glm-5-3-flash-uncensored'), 'glm-5.3-flash');
  assert.equal(canonicalModelSlug('z-ai/glm-5.3-flash-abliterated'), 'glm-5.3-flash');
  assert.equal(canonicalModelSlug('deepseek-v4.1-flash-1214-uncensored'), 'deepseek-v4.1-flash-1214');
  assert.notEqual(canonicalModelSlug('deepseek-v4.1-flash-1214-uncensored'), canonicalModelSlug('deepseek-v4.1-flash-uncensored'));
});

test('mergeCatalogWithMalibu replaces stale Malibu rows and updates live sync metadata', () => {
  const staticSnapshot = {
    schema: 'uncensoredindex/v1',
    generated_at: '2026-12-13T05:00:00.000Z',
    sources: [
      { id: 'malibu', label: 'Malibu', url: 'https://malibu.tech/pricing-index.json', ok: true, count: 1 },
      { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/models', ok: true, count: 1 },
    ],
    records: [
      {
        key: 'malibu:glm-5.3-uncensored',
        provider: 'malibu',
        provider_label: 'Malibu',
        model_id: 'glm-5.3-uncensored',
        display_name: 'GLM 5.3 Uncensored',
        input_usd_per_mtok: 0.99,
        output_usd_per_mtok: 2.99,
      },
      {
        key: 'openrouter:thedrummer/cydonia-24b-v4.1',
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        model_id: 'thedrummer/cydonia-24b-v4.1',
        display_name: 'Cydonia 24B',
        input_usd_per_mtok: 0.3,
        output_usd_per_mtok: 0.5,
      },
    ],
  };

  const liveMalibu = {
    generated_at: '2026-12-15T04:05:23.256Z',
    free_daily_tokens: 1000000,
    models: [
      {
        id: 'glm-5.3-uncensored',
        name: 'GLM 5.3 Uncensored',
        uncensored: true,
        tee: false,
        tier: 'router',
        status: 'live',
        input_usd_per_mtok: 1.25,
        output_usd_per_mtok: 3.15,
        cached_usd_per_mtok: 0.19,
        context_window: 1048576,
      },
      {
        id: 'deepseek-v4.1-flash-1214-uncensored',
        name: 'DeepSeek V4.1 Flash 1214 Uncensored',
        uncensored: true,
        tee: false,
        tier: 'router',
        status: 'off',
        input_usd_per_mtok: 0.42,
        output_usd_per_mtok: 1.49,
        cached_usd_per_mtok: 0.018,
      },
    ],
  };

  const merged = mergeCatalogWithMalibu(staticSnapshot, liveMalibu, { malibuFetchedAt: TS });
  assert.equal(merged.live_malibu, true);
  assert.equal(merged.snapshot_generated_at, '2026-12-13T05:00:00.000Z');
  assert.equal(merged.malibu_generated_at, '2026-12-15T04:05:23.256Z');
  assert.equal(merged.total_records, 3);

  const glm = merged.records.find((r) => r.key === 'malibu:glm-5.3-uncensored');
  const ds1214 = merged.records.find((r) => r.key === 'malibu:deepseek-v4.1-flash-1214-uncensored');
  assert.equal(glm.input_usd_per_mtok, 1.25);
  assert.equal(glm.output_usd_per_mtok, 3.15);
  assert.equal(ds1214.input_usd_per_mtok, 0.42);
  assert.equal(ds1214.output_usd_per_mtok, 1.49);
});

test('API handlers serve merged live Malibu pricing, CSV export, and fallback cleanly', async () => {
  const staticJson = JSON.stringify({
    schema: 'uncensoredindex/v1',
    generated_at: '2026-12-13T05:00:00.000Z',
    sources: [{ id: 'malibu', label: 'Malibu', ok: true, count: 1 }],
    records: [
      {
        key: 'malibu:glm-5.3-uncensored',
        provider: 'malibu',
        provider_label: 'Malibu',
        model_id: 'glm-5.3-uncensored',
        display_name: 'GLM 5.3 Uncensored',
        input_usd_per_mtok: 0.99,
        output_usd_per_mtok: 2.99,
      },
    ],
  });

  const liveHandler = createIndexHandler({
    readFileFn: async () => staticJson,
    nowFn: () => TS,
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        generated_at: '2026-12-15T04:05:23.256Z',
        models: [
          {
            id: 'deepseek-v4.1-flash-1214-uncensored',
            name: 'DeepSeek V4.1 Flash 1214 Uncensored',
            uncensored: true,
            tee: false,
            tier: 'router',
            status: 'off',
            input_usd_per_mtok: 0.42,
            output_usd_per_mtok: 1.49,
          },
        ],
      }),
    }),
  });

  const resJson = makeMockRes();
  await liveHandler({ method: 'GET', url: '/api/index' }, resJson);
  assert.equal(resJson.statusCode, 200);
  assert.equal(resJson.headers['cache-control'], 'public, s-maxage=300, stale-while-revalidate=600');
  const parsed = JSON.parse(resJson.getBody());
  assert.equal(parsed.live_malibu, true);
  assert.equal(parsed.records[0].model_id, 'deepseek-v4.1-flash-1214-uncensored');

  const resCsv = makeMockRes();
  await liveHandler({ method: 'GET', url: '/api/index?format=csv' }, resCsv);
  assert.equal(resCsv.statusCode, 200);
  assert.match(resCsv.headers['content-type'], /text\/csv/);
  assert.match(resCsv.getBody(), /deepseek-v4\.1-flash-1214-uncensored/);

  const fallbackHandler = createIndexHandler({
    readFileFn: async () => staticJson,
    nowFn: () => TS,
    fetchFn: async () => {
      throw new Error('upstream timeout');
    },
  });
  const resFallback = makeMockRes();
  await fallbackHandler({ method: 'GET', url: '/api/index' }, resFallback);
  assert.equal(resFallback.statusCode, 200);
  const parsedFallback = JSON.parse(resFallback.getBody());
  assert.equal(parsedFallback.live_malibu, false);
  assert.equal(parsedFallback.malibu_fallback, true);
  assert.equal(parsedFallback.records[0].model_id, 'glm-5.3-uncensored');

  const malibuOnlyHandler = createMalibuPricesHandler({
    readFileFn: async () => staticJson,
    nowFn: () => TS,
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        generated_at: '2026-12-15T04:05:23.256Z',
        models: [
          {
            id: 'kimi-k3.1-pro-uncensored',
            name: 'Kimi K3.1 Pro Uncensored',
            uncensored: true,
            tee: false,
            tier: 'router',
            input_usd_per_mtok: 1.69,
            output_usd_per_mtok: 3.39,
          },
        ],
      }),
    }),
  });
  const resMalibu = makeMockRes();
  await malibuOnlyHandler({ method: 'GET', url: '/api/malibu-prices' }, resMalibu);
  assert.equal(resMalibu.statusCode, 200);
  const parsedMalibu = JSON.parse(resMalibu.getBody());
  assert.equal(parsedMalibu.count, 1);
  assert.equal(parsedMalibu.records[0].input_usd_per_mtok, 1.69);
});

test('workload estimator, filtering, and URL query state round-trip cleanly', () => {
  const sample = [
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
      free_quota_kind: 'daily_api',
      free_tier: '1,000,000 free tokens/day',
    },
    {
      key: 'malibu:deepseek-v4.1-flash-uncensored-tee',
      provider: 'malibu',
      provider_label: 'Malibu',
      model_id: 'deepseek-v4.1-flash-uncensored-tee',
      display_name: 'DeepSeek V4.1 Flash Uncensored TEE',
      canonical_model: 'deepseek-v4.1-flash',
      family: 'DeepSeek',
      input_usd_per_mtok: 0.45,
      output_usd_per_mtok: 1.79,
      cached_usd_per_mtok: 0.06,
      context_window: 1048576,
      tee_verified: true,
      free_quota_kind: 'payg',
      free_tier: null,
    },
    {
      key: 'venice:glm-5-3-flash-uncensored',
      provider: 'venice',
      provider_label: 'Venice AI',
      model_id: 'glm-5-3-flash-uncensored',
      display_name: 'GLM 5.3 Flash Uncensored',
      canonical_model: 'glm-5.3-flash',
      family: 'GLM',
      input_usd_per_mtok: 0.165,
      output_usd_per_mtok: 0.55,
      cached_usd_per_mtok: 0.033,
      context_window: 1048576,
      tee_verified: false,
      free_quota_kind: 'web_trial',
      free_tier: 'Limited web chat; API requires credits',
    },
  ];

  const cost = computeWorkloadCost(sample[0], { inputTokens: 500_000, cachedShare: 0.8, outputTokens: 50_000 });
  assert.equal(cost.usedCacheDiscount, true);
  // 100K fresh * 0.096/M (0.0096) + 400K cached * 0.024/M (0.0096) + 50K out * 0.32/M (0.016) = 0.0352
  assert.equal(cost.totalUsd, 0.0352);
  assert.equal(computeCacheSavingsPct(sample[0]), 75);

  assert.equal(isFreeDailyApiRecord(sample[0]), true);
  assert.equal(isFreeDailyApiRecord(sample[2]), false);

  const routes = buildCanonicalRouteIndex(sample);
  assert.equal(routes.get('glm-5.3-flash').providers.size, 2);

  const teeOnly = filterAndSortRecords(sample, { tee: true }, { inputTokens: 500_000, cachedShare: 0.8, outputTokens: 50_000 });
  assert.equal(teeOnly.length, 1);
  assert.equal(teeOnly[0].record.provider, 'malibu');

  const query = serializeStateToSearch({
    view: 'index',
    q: 'deepseek',
    provider: 'malibu',
    tee: true,
    ctx1m: true,
    workload: 'coding',
    sort: 'cost',
    dir: 'asc',
    compare: ['malibu:glm-5.3-flash-uncensored', 'venice:glm-5-3-flash-uncensored'],
  });
  const roundTripped = parseStateFromSearch(query);
  assert.equal(roundTripped.q, 'deepseek');
  assert.equal(roundTripped.tee, true);
  assert.equal(roundTripped.ctx1m, true);
  assert.equal(roundTripped.compare.length, 2);
});

test('provider scores default to null until community-voted and objective Best Value + URL state work cleanly', () => {
  const providers = Object.values(PROVIDER_TRUST_SCORES);
  assert.equal(providers.length, 17);
  for (const p of providers) {
    assert.equal(p.score, null, `expected null default score for ${p.id}`);
    assert.equal(p.criteria, null);
  }
  assert.equal(getProviderTrust('malibu').score, null);
  assert.equal(getProviderTrust('malibu', { malibu: { upvotes: 4, downvotes: 0 } }).score, 5.0);
  assert.equal(getProviderTrust('openrouter', { openrouter: { upvotes: 3, downvotes: 1 } }).score, 4.0);

  const sample = [
    {
      key: 'unrestrictable:gemma-3n-e2b-it-uncensored',
      provider: 'unrestrictable',
      provider_label: 'Unrestrictable',
      model_id: 'gemma-3n-e2b-it-uncensored',
      display_name: 'Gemma 3n E2B (Uncensored)',
      input_usd_per_mtok: 0.12,
      output_usd_per_mtok: 0.08,
      cached_usd_per_mtok: 0.12,
      context_window: 8192,
      tee_verified: false,
      free_quota_kind: 'web_trial',
    },
    {
      key: 'malibu:deepseek-v4.1-flash-uncensored',
      provider: 'malibu',
      provider_label: 'Malibu',
      model_id: 'deepseek-v4.1-flash-uncensored',
      display_name: 'DeepSeek V4.1 Flash Uncensored',
      input_usd_per_mtok: 0.15,
      output_usd_per_mtok: 0.55,
      cached_usd_per_mtok: 0.03,
      context_window: 1048576,
      tee_verified: false,
      status: 'live',
      free_quota_kind: 'payg',
    },
    {
      key: 'near-ai:deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
      provider: 'near-ai',
      provider_label: 'NEAR AI Cloud',
      model_id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
      display_name: 'DeepSeek V4.1 Flash 1017 Abliterated',
      input_usd_per_mtok: 0.3,
      output_usd_per_mtok: 1.2,
      cached_usd_per_mtok: 0.006,
      context_window: 1048576,
      tee_verified: true,
      free_quota_kind: 'payg',
    },
  ];

  // NEAR AI has 1M ctx + cache + TEE so scores higher than 8K ctx unrestrictable; Malibu has cache + 1M ctx + lower output price
  assert.ok(computeBestValueScore(sample[1]) > computeBestValueScore(sample[0]));
  assert.ok(computeBestValueScore(sample[2]) > computeBestValueScore(sample[0]));

  // Community upvotes boost Best Value score deterministically
  const baseScore = computeBestValueScore(sample[0]);
  const upvotedScore = computeBestValueScore(sample[0], { unrestrictable: { upvotes: 10, downvotes: 0 } });
  assert.ok(upvotedScore > baseScore);

  const cheapestSorted = filterAndSortRecords(sample, parseStateFromSearch('?sort=output'), {});
  assert.equal(cheapestSorted[0].record.provider, 'unrestrictable');

  const votesSorted = filterAndSortRecords(sample, parseStateFromSearch('?sort=votes'), {}, { near_test: {}, 'near-ai': { upvotes: 5, downvotes: 0 } });
  assert.equal(votesSorted[0].record.provider, 'near-ai');

  assert.equal(serializeStateToSearch(parseStateFromSearch('')), '');
  assert.equal(serializeStateToSearch({ sort: 'votes', dir: 'desc' }), '?sort=votes');
  assert.equal(serializeStateToSearch({ sort: 'output', dir: 'asc' }), '?sort=output');
  assert.equal(serializeStateToSearch({ mode: 'grouped' }), '?mode=grouped');
});

test('toCsv escapes RFC 4180 quotes and neutralizes spreadsheet formula prefixes', () => {
  const csv = toCsv([
    {
      provider: 'malibu',
      provider_label: 'Malibu',
      model_id: '=cmd|test',
      display_name: 'Model, "A"',
      family: 'DeepSeek',
      input_usd_per_mtok: 0.12,
      output_usd_per_mtok: 0.48,
      cached_usd_per_mtok: null,
      context_window: 1048576,
      quantization: '',
      tee_verified: false,
      free_tier: '',
      fee_note: '',
      source_type: 'live_api',
      source_url: 'https://malibu.tech/pricing-index.json',
      fetched_at: TS,
    },
  ]);
  assert.match(csv, /'=cmd\|test/);
  assert.match(csv, /"Model, ""A"""/);
});

test('generateClientConfig produces valid configs across all supported clients', () => {
  assert.equal(PROVIDER_PRESETS[0].id, 'malibu');
  const st = JSON.parse(generateClientConfig({ client: 'sillytavern', providerId: 'malibu', temperature: 0 }).snippet);
  assert.equal(st.custom_url, 'https://api.malibu.tech/v1');
  assert.equal(st.custom_model, 'deepseek-v4.1-flash-uncensored');
  assert.equal(st.temp, 0);

  const janitor = generateClientConfig({ client: 'janitor', providerId: 'malibu' });
  assert.match(janitor.snippet, /https:\/\/api\.malibu\.tech\/v1\/chat\/completions/);

  const libre = generateClientConfig({ client: 'librechat', providerId: 'malibu' });
  assert.match(libre.snippet, /baseURL: "https:\/\/api\.malibu\.tech\/v1"/);

  const claudeCode = generateClientConfig({ client: 'claude-code', providerId: 'malibu' });
  assert.match(claudeCode.snippet, /ANTHROPIC_BASE_URL="https:\/\/api\.malibu\.tech"/);

  const opencode = JSON.parse(generateClientConfig({ client: 'opencode', providerId: 'malibu' }).snippet);
  assert.equal(opencode.provider.malibu.options.baseURL, 'https://api.malibu.tech/v1');

  const cursor = generateClientConfig({ client: 'cursor', providerId: 'malibu' });
  assert.match(cursor.snippet, /Override OpenAI Base URL: https:\/\/api\.malibu\.tech\/v1/);

  const curl = generateClientConfig({ client: 'curl', providerId: 'unrestrictable' });
  assert.match(curl.snippet, /https:\/\/api\.unrestrictable\.ai\/v1\/chat\/completions/);

  const customBad = generateClientConfig({ client: 'openwebui', providerId: 'malibu', customBaseUrl: 'javascript:alert(1)' });
  assert.match(customBad.snippet, /OPENAI_API_BASE_URL=https:\/\/api\.malibu\.tech\/v1/);
});

test('latency SSE parser, summary metrics, and cURL fallback command work cleanly', () => {
  const chunk = [
    'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" world"}}],"usage":{"completion_tokens":12}}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  const parsed = parseSseDeltaLines(chunk);
  assert.equal(parsed.contentTokens, 2);
  assert.equal(parsed.usageCompletionTokens, 12);
  assert.equal(parsed.sawDone, true);

  const summary = summarizeBenchRun({
    startedAt: 1000,
    firstTokenAt: 1250,
    endedAt: 1750,
    chunkTokens: 2,
    usageCompletionTokens: 12,
    status: 200,
  });
  assert.equal(summary.ok, true);
  assert.equal(summary.ttft_ms, 250);
  assert.equal(summary.total_ms, 750);
  assert.equal(summary.tok_per_sec, 24);

  const curlCmd = buildCurlBenchmarkCommand({ baseUrl: 'https://api.malibu.tech/v1/', modelId: 'glm-5.3-flash-uncensored' });
  assert.match(curlCmd, /https:\/\/api\.malibu\.tech\/v1\/chat\/completions/);
  assert.match(curlCmd, /time_starttransfer/);
});
