import assert from 'node:assert/strict';
import test from 'node:test';

import { generateClientConfig, PROVIDER_PRESETS } from '../public/lib/config-generator.mjs';
import { parseSseDeltaLines, summarizeBenchRun } from '../public/lib/latency-tester.mjs';
import {
  documentedFeatherlessEntries,
  inferFamily,
  normalizeMalibu,
  normalizeNanoGpt,
  normalizeNearAi,
  normalizeOpenRouter,
  normalizeUnrestrictable,
  normalizeVenice,
  toCsv,
} from '../public/lib/normalize.mjs';

const TS = '2026-12-13T05:00:00.000Z';

test('normalizers extract uncensored pricing, context, TEE flags, and infer family cleanly', () => {
  assert.equal(inferFamily('deepseek-v4.1-flash-uncensored'), 'DeepSeek');
  assert.equal(inferFamily('zai-org/glm-5.3-flash-uncensored'), 'GLM');

  const malibu = normalizeMalibu(
    {
      models: [
        {
          id: 'deepseek-v4.1-flash-uncensored-tee',
          slug: 'deepseek-v4.1-flash-uncensored-tee',
          name: 'DeepSeek V4.1 Flash Uncensored TEE',
          uncensored: true,
          tee: true,
          tier: 'tee',
          input_usd_per_mtok: 0.29,
          output_usd_per_mtok: 1.19,
          cached_usd_per_mtok: 0.029,
          context_window: 1048576,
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
  assert.equal(malibu.length, 1);
  assert.equal(malibu[0].tee_verified, true);
  assert.equal(malibu[0].verify_url, 'https://malibu.tech/verify/');
  assert.equal(malibu[0].input_usd_per_mtok, 0.29);
  assert.equal(malibu[0].context_window, 1048576);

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
  assert.equal(veniceRows[0].output_usd_per_mtok, 0.4);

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
    [{ id: 'glm-5.3-flash-uncensored', kind: 'Uncensored', input: 0.121, output: 0.424, context_window: 200000 }],
    TS,
  );
  assert.equal(urRows.length, 1);
  assert.equal(urRows[0].output_usd_per_mtok, 0.424);

  const flRows = documentedFeatherlessEntries(TS);
  assert.equal(flRows.length, 1);
  assert.equal(flRows[0].source_type, 'documented_plan');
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

test('generateClientConfig produces valid configs across clients with Malibu preset', () => {
  assert.equal(PROVIDER_PRESETS[0].id, 'malibu');
  const st = JSON.parse(generateClientConfig({ client: 'sillytavern', providerId: 'malibu' }).snippet);
  assert.equal(st.custom_url, 'https://api.malibu.tech/v1');
  assert.equal(st.custom_model, 'deepseek-v4.1-flash-uncensored');

  const janitor = generateClientConfig({ client: 'janitor', providerId: 'malibu' });
  assert.match(janitor.snippet, /https:\/\/api\.malibu\.tech\/v1\/chat\/completions/);

  const libre = generateClientConfig({ client: 'librechat', providerId: 'malibu' });
  assert.match(libre.snippet, /baseURL: "https:\/\/api\.malibu\.tech\/v1"/);

  const claudeCode = generateClientConfig({ client: 'claude-code', providerId: 'malibu' });
  assert.match(claudeCode.snippet, /ANTHROPIC_BASE_URL="https:\/\/api\.malibu\.tech"/);

  const customBad = generateClientConfig({ client: 'openwebui', providerId: 'malibu', customBaseUrl: 'javascript:alert(1)' });
  assert.match(customBad.snippet, /OPENAI_API_BASE_URL=https:\/\/api\.malibu\.tech\/v1/);
});

test('latency SSE parser and metrics summary compute TTFT and decode tok/s', () => {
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
});
