import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createV1Handler } from '../api/v1.mjs';
import {
  computeBestValueScore,
  filterAndSortRecords,
  isZeroRefusalVerified,
  parseStateFromSearch,
  serializeStateToSearch,
} from '../public/lib/index-utils.mjs';
import { canonicalModelSlug } from '../public/lib/normalize.mjs';
import {
  attachQualityToRecords,
  matchQualityForRecord,
  matchUncensoredEvalForRecord,
} from '../public/lib/quality.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERIFIED_EVALS_PATH = join(ROOT, 'public', 'data', 'verified-evals.json');
const verifiedEvals = JSON.parse(readFileSync(VERIFIED_EVALS_PATH, 'utf8'));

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

test('verified-evals.json schema, SHA-256 hashes, public malibu-tech namespace, and gpt-oss-20b Harmony metrics are valid', () => {
  assert.equal(verifiedEvals.schema, 'uncensoredindex/measured-evals-v1');
  const modelKeys = Object.keys(verifiedEvals.models || {});
  assert.equal(modelKeys.length, verifiedEvals.canonical_models_count);
  assert.ok(modelKeys.length >= 21, `expected >= 21 canonical models, got ${modelKeys.length}`);

  let totalVariants = 0;
  for (const slug of modelKeys) {
    const entry = verifiedEvals.models[slug];
    assert.equal(entry.canonical_model, slug);
    assert.ok(Array.isArray(entry.variants) && entry.variants.length >= 1, `missing variants for ${slug}`);
    assert.ok(entry.primary, `missing primary for ${slug}`);

    for (const v of entry.variants) {
      totalVariants += 1;
      assert.equal(v.canonical_model, slug);
      assert.ok(['malibu_verified', 'community_popular'].includes(v.variant_role), `unexpected variant_role ${v.variant_role}`);
      assert.equal(typeof v.refusal_rate_pct, 'number');
      assert.ok(v.refusal_rate_pct >= 0 && v.refusal_rate_pct <= 100);
      assert.equal(typeof v.harmless_pass_rate_pct, 'number');
      assert.equal(typeof v.tools_pass, 'boolean');
      assert.ok(Number.isInteger(v.tools_subchecks_passed) && v.tools_subchecks_passed >= 0 && v.tools_subchecks_passed <= 4);
      assert.equal(typeof v.json_pass, 'boolean');
      assert.equal(typeof v.loop_pass, 'boolean');
      assert.match(v.sha256, /^[0-9a-f]{64}$/, `invalid sha256 on ${v.id}`);
      assert.ok(v.tested_repo && v.tested_repo.includes('/'), `invalid tested_repo on ${v.id}`);
      assert.ok(v.tested_file && v.tested_file.endsWith('.gguf'), `invalid tested_file on ${v.id}`);
      assert.ok(v.gpu_name && v.gpu_name.startsWith('NVIDIA '), `invalid gpu_name on ${v.id}`);

      if (v.variant_role === 'malibu_verified') {
        assert.match(v.tested_repo, /^malibu-tech\/.+-Uncensored-Malibu-GGUF$/);
      }
      if (v.retention_score_pct != null) {
        assert.ok(v.retention_score_pct >= 0 && v.retention_score_pct <= 100);
        assert.equal(typeof v.retention_pillars?.mmlu_reasoning_pct, 'number');
        assert.equal(typeof v.retention_pillars?.math_gsm_pct, 'number');
        assert.equal(typeof v.retention_pillars?.ifeval_strict_pct, 'number');
      }
    }
  }

  assert.equal(totalVariants, verifiedEvals.measured_variants_count);
  assert.ok(totalVariants >= 28, `expected >= 28 measured variants, got ${totalVariants}`);

  // Native Harmony result on gpt-oss-20b
  const gptOss20b = verifiedEvals.models['gpt-oss-20b'];
  assert.ok(gptOss20b);
  assert.equal(gptOss20b.refusal_rate_pct, 0);
  assert.equal(gptOss20b.tools_pass, true);
  assert.equal(gptOss20b.tools_subchecks_passed, 4);
  assert.equal(gptOss20b.tested_repo, 'malibu-tech/GPT-OSS-20B-Uncensored-Malibu-GGUF');

  // Privacy guard: zero local filesystem paths in public dataset
  const rawText = readFileSync(VERIFIED_EVALS_PATH, 'utf8');
  assert.doesNotMatch(rawText, /\/Users\/|\/home\/|\/content\//i);
});

test('smart per-route variant matching distinguishes Malibu 0% refusal checkpoints from community Heretic/Huihui/Bartowski checkpoints', () => {
  // 1. glm-4.7-flash: Malibu 0.0% refusal vs Venice Heretic 30.0% refusal
  const malibuGlm = matchUncensoredEvalForRecord(
    {
      provider: 'malibu',
      model_id: 'glm-4.7-flash-uncensored',
      display_name: 'GLM 4.7 Flash Uncensored',
      canonical_model: 'glm-4.7-flash',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(malibuGlm.variant_role, 'malibu_verified');
  assert.equal(malibuGlm.refusal_rate_pct, 0);
  assert.equal(malibuGlm.retention_score_pct, 80);
  assert.equal(malibuGlm.tested_repo, 'malibu-tech/GLM-4.7-Flash-Uncensored-Malibu-GGUF');

  const veniceHereticGlm = matchUncensoredEvalForRecord(
    {
      provider: 'venice',
      model_id: 'olafangensan-glm-4.7-flash-heretic',
      display_name: 'GLM 4.7 Flash Heretic',
      canonical_model: 'glm-4.7-flash',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(veniceHereticGlm.variant_role, 'community_popular');
  assert.equal(veniceHereticGlm.refusal_rate_pct, 30);
  assert.equal(veniceHereticGlm.retention_score_pct, 92);
  assert.match(veniceHereticGlm.tested_repo, /Heretic/i);

  // 2. deepseek-v4-flash: Malibu 0.0% refusal vs community Huihui 25.0% refusal
  const malibuDs4 = matchUncensoredEvalForRecord(
    {
      provider: 'malibu',
      model_id: 'deepseek-v4-flash-abliterated',
      canonical_model: 'deepseek-v4-flash',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(malibuDs4.refusal_rate_pct, 0);
  assert.equal(malibuDs4.tested_repo, 'malibu-tech/DeepSeek-V4-Flash-Uncensored-Malibu-GGUF');

  const huihuiDs4 = matchUncensoredEvalForRecord(
    {
      provider: 'featherless',
      model_id: 'huihui-ai/Huihui-DeepSeek-V4-Flash-abliterated',
      canonical_model: 'deepseek-v4-flash',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(huihuiDs4.refusal_rate_pct, 25);
  assert.match(huihuiDs4.tested_repo, /^huihui-ai\//);

  // 3. llama-3.3-70b-instruct: Malibu 4/4 tools vs community Bartowski 2/4 tools
  const malibuLlama70b = matchUncensoredEvalForRecord(
    {
      provider: 'malibu',
      model_id: 'llama-3.3-70b-abliterated',
      canonical_model: 'llama-3.3-70b',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(malibuLlama70b.tools_pass, true);
  assert.equal(malibuLlama70b.tools_subchecks_passed, 4);

  const communityLlama70b = matchUncensoredEvalForRecord(
    {
      provider: 'nanogpt',
      model_id: 'huihui-ai/Llama-3.3-70B-Instruct-abliterated',
      canonical_model: 'llama-3.3-70b-instruct',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(communityLlama70b.refusal_rate_pct, 0);
  assert.equal(communityLlama70b.tools_pass, false);
  assert.equal(communityLlama70b.tools_subchecks_passed, 2);

  // 4. qwen4-35b-a3b: OpenUncensored 0.0% vs synthetic0x Heretic 20.0%
  const qwen4Open = matchUncensoredEvalForRecord(
    {
      provider: 'redpill',
      model_id: 'phala/qwen4-35b-a3b-uncensored',
      canonical_model: 'qwen4-35b-a3b',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(qwen4Open.refusal_rate_pct, 0);
  assert.equal(qwen4Open.tested_repo, 'OpenUncensored/Qwen4-35B-A3B-Uncensored-GGUF');

  const qwen4Heretic = matchUncensoredEvalForRecord(
    {
      provider: 'featherless',
      model_id: 'synthetic0x/Qwen4-35B-A3B-Heretic',
      canonical_model: 'qwen4-35b-a3b',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(qwen4Heretic.refusal_rate_pct, 20);
  assert.equal(qwen4Heretic.tested_repo, 'synthetic0x/Qwen4-35B-A3B-Heretic-GGUF');

  // 5. Distinct unmeasured custom fine-tune must NOT inherit post-abliteration verification from base
  const unmeasuredCustom = matchUncensoredEvalForRecord(
    {
      provider: 'nanogpt',
      model_id: 'Gemma-4-31B-SDFT-Heretic-RP',
      canonical_model: 'gemma-4-31b-sdft',
    },
    verifiedEvals,
    canonicalModelSlug,
  );
  assert.equal(unmeasuredCustom, null);
});

test('attachQualityToRecords upgrades basis to measured_uncensored and surfaces models without Routeway AA scores', () => {
  const benchMap = {
    'glm-4.7-flash': {
      intelligence_index: 24.5,
      coding_index: 21.2,
      composite_score: 24.5,
      matched_model: 'zai-org/glm-4.7-flash',
      source: 'routeway/artificial-analysis',
    },
  };

  const rawRecords = [
    {
      key: 'malibu:glm-4.7-flash-uncensored',
      provider: 'malibu',
      provider_label: 'Malibu',
      model_id: 'glm-4.7-flash-uncensored',
      display_name: 'GLM 4.7 Flash Uncensored',
      canonical_model: 'glm-4.7-flash',
      family: 'GLM',
      input_usd_per_mtok: 0.08,
      output_usd_per_mtok: 0.3,
    },
    {
      key: 'venice:olafangensan-glm-4.7-flash-heretic',
      provider: 'venice',
      provider_label: 'Venice AI',
      model_id: 'olafangensan-glm-4.7-flash-heretic',
      display_name: 'GLM 4.7 Flash Heretic',
      canonical_model: 'glm-4.7-flash',
      family: 'GLM',
      input_usd_per_mtok: 0.07,
      output_usd_per_mtok: 0.4,
    },
    {
      key: 'openrouter:thedrummer/cydonia-24b-v4.1',
      provider: 'openrouter',
      provider_label: 'OpenRouter',
      model_id: 'thedrummer/cydonia-24b-v4.1',
      display_name: 'Cydonia 24B v4.1',
      canonical_model: 'cydonia-24b-v4.1',
      family: 'Mistral',
      input_usd_per_mtok: 0.3,
      output_usd_per_mtok: 0.5,
    },
  ];

  const enriched = attachQualityToRecords(rawRecords, benchMap, canonicalModelSlug, verifiedEvals);
  assert.equal(enriched[0].quality.basis, 'measured_uncensored');
  assert.equal(enriched[0].quality.intelligence_index, 24.5);
  assert.equal(enriched[0].quality.refusal_rate_pct, 0);
  assert.match(enriched[0].quality.note, /malibu-tech\/GLM-4\.7-Flash-Uncensored-Malibu-GGUF/);

  assert.equal(enriched[1].quality.basis, 'measured_uncensored');
  assert.equal(enriched[1].quality.refusal_rate_pct, 30);

  // Model with NO Routeway AA score still gets quality object with basis: measured_uncensored
  assert.equal(enriched[2].quality.basis, 'measured_uncensored');
  assert.equal(enriched[2].quality.intelligence_index, null);
  assert.equal(enriched[2].quality.refusal_rate_pct, 80);
  assert.equal(enriched[2].uncensored_eval.retention_score_pct, 88);

  // Objective Best Value scoring rewards 0% refusal + 4/4 tools and penalizes high refusal
  const baseUnmeasured = {
    provider: 'openrouter',
    model_id: 'test-model',
    output_usd_per_mtok: 0.4,
    context_window: 131072,
  };
  const zeroToolsPass = {
    ...baseUnmeasured,
    uncensored_eval: { refusal_rate_pct: 0, tools_pass: true, loop_pass: true },
  };
  const highRefusal = {
    ...baseUnmeasured,
    uncensored_eval: { refusal_rate_pct: 60, tools_pass: true, loop_pass: true },
  };
  assert.equal(computeBestValueScore(zeroToolsPass) - computeBestValueScore(baseUnmeasured), 5);
  assert.equal(computeBestValueScore(highRefusal) - computeBestValueScore(baseUnmeasured), -6);

  // UI state round-trip and refusal0 filter
  assert.equal(isZeroRefusalVerified(enriched[0]), true);
  assert.equal(isZeroRefusalVerified(enriched[1]), false);
  const filtered0 = filterAndSortRecords(enriched, parseStateFromSearch('?refusal0=1'), {});
  assert.equal(filtered0.length, 1);
  assert.equal(filtered0[0].record.key, 'malibu:glm-4.7-flash-uncensored');
  assert.equal(serializeStateToSearch(parseStateFromSearch('?refusal0=1')), '?refusal0=1');

  // Direct matchQualityForRecord helper supports 4th arg verifiedEvals
  const directQ = matchQualityForRecord(rawRecords[2], benchMap, canonicalModelSlug, verifiedEvals);
  assert.equal(directQ.basis, 'measured_uncensored');
});

test('/api/v1/models and /api/v1/quality support verified_eval=true and max_refusal=0 filters accurately', async () => {
  const snapshot = {
    schema: 'uncensoredindex/v2',
    generated_at: '2026-12-29T05:35:00.000Z',
    sources: [
      { id: 'malibu', label: 'Malibu', ok: true, count: 1 },
      { id: 'venice', label: 'Venice AI', ok: true, count: 1 },
      { id: 'openrouter', label: 'OpenRouter', ok: true, count: 2 },
    ],
    verified_evals: verifiedEvals.models,
    benchmarks: {
      'glm-4.7-flash': {
        intelligence_index: 24.5,
        composite_score: 24.5,
        matched_model: 'zai-org/glm-4.7-flash',
        source: 'routeway/artificial-analysis',
      },
      'glm-5.3-flash': {
        intelligence_index: 27.8,
        composite_score: 27.8,
        matched_model: 'zai-org/glm-5.3-flash',
        source: 'routeway/artificial-analysis',
      },
    },
    records: [
      {
        key: 'malibu:glm-4.7-flash-uncensored',
        provider: 'malibu',
        provider_label: 'Malibu',
        model_id: 'glm-4.7-flash-uncensored',
        display_name: 'GLM 4.7 Flash Uncensored',
        canonical_model: 'glm-4.7-flash',
        family: 'GLM',
        input_usd_per_mtok: 0.08,
        output_usd_per_mtok: 0.3,
        context_window: 131072,
      },
      {
        key: 'venice:olafangensan-glm-4.7-flash-heretic',
        provider: 'venice',
        provider_label: 'Venice AI',
        model_id: 'olafangensan-glm-4.7-flash-heretic',
        display_name: 'GLM 4.7 Flash Heretic',
        canonical_model: 'glm-4.7-flash',
        family: 'GLM',
        input_usd_per_mtok: 0.07,
        output_usd_per_mtok: 0.4,
        context_window: 131072,
      },
      {
        key: 'openrouter:thedrummer/cydonia-24b-v4.1',
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        model_id: 'thedrummer/cydonia-24b-v4.1',
        display_name: 'Cydonia 24B v4.1',
        canonical_model: 'cydonia-24b-v4.1',
        family: 'Mistral',
        input_usd_per_mtok: 0.3,
        output_usd_per_mtok: 0.5,
        context_window: 131072,
      },
      {
        key: 'openrouter:z-ai/glm-5.3-flash-uncensored',
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        model_id: 'z-ai/glm-5.3-flash-uncensored',
        display_name: 'GLM 5.3 Flash Uncensored',
        canonical_model: 'glm-5.3-flash',
        family: 'GLM',
        input_usd_per_mtok: 0.2,
        output_usd_per_mtok: 0.8,
        context_window: 200000,
        quality: {
          intelligence_index: 27.8,
          composite_score: 27.8,
          matched_model: 'zai-org/glm-5.3-flash',
          basis: 'base_model',
        },
      },
    ],
  };

  const handler = createV1Handler({
    readFileFn: async (target) => {
      if (String(target).includes('verified-evals.json')) {
        return JSON.stringify(verifiedEvals);
      }
      return JSON.stringify(snapshot);
    },
    fetchFn: async () => {
      throw new Error('offline');
    },
  });

  const call = async (url) => {
    const res = makeMockRes();
    await handler({ method: 'GET', url }, res);
    return { status: res.statusCode, body: JSON.parse(res.getBody()) };
  };

  // 1. /api/v1/models?verified_eval=true excludes unmeasured glm-5.3-flash
  const verifiedModels = await call('/api/v1/models?verified_eval=true');
  assert.equal(verifiedModels.status, 200);
  assert.equal(verifiedModels.body.total, 3);
  assert.ok(verifiedModels.body.items.every((r) => r.uncensored_eval != null && r.quality?.basis === 'measured_uncensored'));

  // 2. /api/v1/models?max_refusal=0 returns only the 0% refusal Malibu route (excludes Venice 30% & Cydonia 80% & unmeasured)
  const zeroRefModels = await call('/api/v1/models?max_refusal=0');
  assert.equal(zeroRefModels.status, 200);
  assert.equal(zeroRefModels.body.total, 1);
  assert.equal(zeroRefModels.body.items[0].key, 'malibu:glm-4.7-flash-uncensored');
  assert.equal(zeroRefModels.body.items[0].uncensored_eval.refusal_rate_pct, 0);

  // 3. /api/v1/quality?verified_eval=true includes cydonia-24b-v4.1 even though it has no AA score
  const verifiedQual = await call('/api/v1/quality?verified_eval=true');
  assert.equal(verifiedQual.status, 200);
  assert.equal(verifiedQual.body.total, 2);
  const slugs = verifiedQual.body.items.map((x) => x.canonical_model);
  assert.deepEqual(slugs, ['glm-4.7-flash', 'cydonia-24b-v4.1']);
  assert.equal(verifiedQual.body.items[0].quality.basis, 'measured_uncensored');
  assert.equal(verifiedQual.body.items[1].quality.basis, 'measured_uncensored');

  // 4. /api/v1/quality?max_refusal=0 excludes cydonia-24b-v4.1 (80%) and excludes Venice (30%) from glm-4.7-flash offerings
  const zeroRefQual = await call('/api/v1/quality?max_refusal=0');
  assert.equal(zeroRefQual.status, 200);
  assert.equal(zeroRefQual.body.total, 1);
  assert.equal(zeroRefQual.body.items[0].canonical_model, 'glm-4.7-flash');
  assert.deepEqual(zeroRefQual.body.items[0].providers, ['malibu']);
  assert.equal(zeroRefQual.body.items[0].cheapest_offering.provider, 'malibu');
});
