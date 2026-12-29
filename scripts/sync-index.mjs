#!/usr/bin/env node
/**
 * Fetches live public model catalogs, KBF receipts, quality benchmarks, and endpoint SLA telemetry
 * across all Open-Weight Uncensored providers, normalizing entries into
 * public/data/index.json, public/data/index.csv, and public/llms.txt.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalModelSlug,
  documentedFeatherlessEntries,
  normalizeAimlapi,
  normalizeChutes,
  normalizeDeepInfra,
  normalizeElectronHub,
  normalizeFeatherlessLive,
  normalizeHuggingFaceRouter,
  normalizeMalibu,
  normalizeMancer,
  normalizeMorpheus,
  normalizeNanoGpt,
  normalizeNearAi,
  normalizeOpenRouter,
  normalizePpq,
  normalizeRedPill,
  normalizeRouteway,
  normalizeUnrestrictable,
  normalizeVenice,
  sortCatalogRecords,
  summarizeKbfMeta,
  toCsv,
} from '../public/lib/normalize.mjs';
import { PROVIDERS } from '../public/lib/providers.mjs';
import { attachQualityToRecords, extractBenchmarksFromRouteway } from '../public/lib/quality.mjs';
import { buildSeoPages } from './build-seo-pages.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const DATA_DIR = join(PUBLIC_DIR, 'data');
const USER_AGENT = 'UncensoredIndex/2.0 (+https://uncensoredindex.ai)';

const STANDARD_SOURCES = [
  { id: 'malibu', label: 'Malibu', url: 'https://malibu.tech/pricing-index.json', normalize: normalizeMalibu },
  { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/models', normalize: normalizeOpenRouter },
  { id: 'venice', label: 'Venice AI', url: 'https://api.venice.ai/api/v1/models', normalize: normalizeVenice },
  { id: 'nanogpt', label: 'NanoGPT', url: 'https://nano-gpt.com/api/v1/models?detailed=true', normalize: normalizeNanoGpt },
  { id: 'near-ai', label: 'NEAR AI Cloud', url: 'https://cloud-api.near.ai/v1/models', normalize: normalizeNearAi },
  { id: 'unrestrictable', label: 'Unrestrictable', url: 'https://unrestrictable.ai/pricing-index.json', normalize: normalizeUnrestrictable },
  { id: 'chutes', label: 'Chutes AI', url: 'https://llm.chutes.ai/v1/models', normalize: normalizeChutes },
  { id: 'redpill', label: 'RedPill / Phala', url: 'https://api.redpill.ai/v1/models', normalize: normalizeRedPill },
  { id: 'routeway', label: 'Routeway', url: 'https://api.routeway.ai/v1/models', normalize: normalizeRouteway },
  { id: 'ppq', label: 'PPQ.ai', url: 'https://api.ppq.ai/models', normalize: normalizePpq },
  { id: 'deepinfra', label: 'DeepInfra', url: 'https://api.deepinfra.com/models/list', normalize: normalizeDeepInfra },
  { id: 'mancer', label: 'Mancer', url: 'https://neuro.mancer.tech/oai/v1/models', normalize: normalizeMancer },
  { id: 'aimlapi', label: 'AI/ML API', url: 'https://api.aimlapi.com/models', normalize: normalizeAimlapi },
  { id: 'electronhub', label: 'Electron Hub', url: 'https://api.electronhub.ai/v1/models', normalize: normalizeElectronHub },
  { id: 'morpheus', label: 'Morpheus', url: 'https://api.mor.org/api/v1/models', normalize: normalizeMorpheus },
  { id: 'huggingface', label: 'Hugging Face Router', url: 'https://router.huggingface.co/v1/models', normalize: normalizeHuggingFaceRouter },
];

async function fetchJsonTimed(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rttMs = Math.round(performance.now() - t0);
    return { json, rttMs };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOptionalJson(url, timeoutMs = 6000) {
  try {
    const { json } = await fetchJsonTimed(url, timeoutMs);
    return json;
  } catch {
    return null;
  }
}

export function buildLlmsTxt({ fetchedAt, totalRecords, uniqueCanonicals, okSourcesCount }) {
  return [
    '# UncensoredIndex',
    '',
    '> ALL Providers AND ALL Uncensored AI models in one place. Live open-weight uncensored AI model pricing, quality benchmarks, KBF (Knowledge Boundary as Fingerprint) integrity verification, service SLA telemetry, client config generator, and browser latency tester. Sponsored and maintained in open source (MIT) by Malibu (https://malibu.tech).',
    '',
    `- REST API v1 Discovery: https://uncensoredindex.ai/api/v1`,
    `- REST API v1 Models Query: https://uncensoredindex.ai/api/v1/models`,
    `- REST API v1 Providers & SLA: https://uncensoredindex.ai/api/v1/providers`,
    `- REST API v1 Compare Models: https://uncensoredindex.ai/api/v1/compare`,
    `- REST API v1 Route Optimizer: https://uncensoredindex.ai/api/v1/recommend`,
    `- REST API v1 KBF Integrity Audit: https://uncensoredindex.ai/api/v1/kbf`,
    `- REST API v1 Service SLA: https://uncensoredindex.ai/api/v1/sla`,
    `- REST API v1 Quality Benchmarks: https://uncensoredindex.ai/api/v1/quality`,
    `- REST API v1 0% Refusal GPU-Verified Models: https://uncensoredindex.ai/api/v1/quality?verified_eval=true&max_refusal=0`,
    `- Measured Post-Abliteration GGUF Verification Dataset: https://uncensoredindex.ai/data/verified-evals.json`,
    `- REST API v1 Community Votes: https://uncensoredindex.ai/api/v1/votes`,
    `- REST API v1 Rewards & Submissions: https://uncensoredindex.ai/api/v1/rewards`,
    `- REST API v1 Submit Missing Listing: https://uncensoredindex.ai/api/v1/submissions`,
    `- OpenAPI 3.1 Specification: https://uncensoredindex.ai/api/v1/openapi.json`,
    `- Live merged legacy feed (auto-pulls Malibu every 5 min): https://uncensoredindex.ai/api/index`,
    `- Live Malibu pricing endpoint: https://uncensoredindex.ai/api/malibu-prices`,
    `- Static Index JSON snapshot: https://uncensoredindex.ai/data/index.json`,
    `- Static Index CSV snapshot: https://uncensoredindex.ai/data/index.csv`,
    `- Models Directory: https://uncensoredindex.ai/models/`,
    `- Providers Directory: https://uncensoredindex.ai/providers/`,
    `- Sitemap: https://uncensoredindex.ai/sitemap.xml`,
    `- Snapshot status: ${totalRecords} model routes (${uniqueCanonicals} unique canonical models) across ${okSourcesCount}/${PROVIDERS.length} synced providers (last snapshot ${fetchedAt})`,
    '- Upstream sources:',
    ...PROVIDERS.map((p) => `  - ${p.label}: ${p.pricing_url}`),
    '',
  ].join('\n');
}

async function main() {
  const fetchedAt = new Date().toISOString();
  const rawRecords = [];
  const sourceStatus = [];
  let malibuGeneratedAt = null;
  let benchmarkMap = {};

  // Read previous snapshot so transient single-provider fetch glitches preserve last-known-good routes
  let previousSnapshot = null;
  const existingIndexPath = join(DATA_DIR, 'index.json');
  if (existsSync(existingIndexPath)) {
    try {
      previousSnapshot = JSON.parse(readFileSync(existingIndexPath, 'utf8'));
      if (previousSnapshot?.benchmarks && typeof previousSnapshot.benchmarks === 'object') {
        benchmarkMap = { ...previousSnapshot.benchmarks };
      }
    } catch {
      previousSnapshot = null;
    }
  }

  // Fetch Malibu supplementary KBF & health feeds in parallel with all standard catalogs
  const [malibuHealthPayload, malibuVerifyPayload, standardResults] = await Promise.all([
    fetchOptionalJson('https://malibu.tech/api/model-health', 7000),
    fetchOptionalJson('https://malibu.tech/api/model-verify', 7000),
    Promise.all(
      STANDARD_SOURCES.map(async (src) => {
        try {
          const { json, rttMs } = await fetchJsonTimed(src.url, 15000);
          return { src, ok: true, payload: json, rttMs };
        } catch (err) {
          return { src, ok: false, error: err.message, rttMs: null };
        }
      }),
    ),
  ]);

  // Harvest OpenRouter per-model endpoint SLA telemetry for matched uncensored models
  const openRouterRes = standardResults.find((r) => r.src.id === 'openrouter' && r.ok);
  const endpointsByModel = {};
  if (openRouterRes) {
    const initialOr = normalizeOpenRouter(openRouterRes.payload, fetchedAt);
    await Promise.all(
      initialOr.slice(0, 20).map(async (rec) => {
        const epJson = await fetchOptionalJson(
          `https://openrouter.ai/api/v1/models/${rec.model_id}/endpoints`,
          6000,
        );
        if (Array.isArray(epJson?.data?.endpoints)) {
          endpointsByModel[rec.model_id] = epJson.data.endpoints;
        }
      }),
    );
  }

  for (const res of standardResults) {
    const { src } = res;
    if (!res.ok) {
      const prevRecords = Array.isArray(previousSnapshot?.records)
        ? previousSnapshot.records.filter((r) => r && r.provider === src.id)
        : [];
      if (prevRecords.length > 0) {
        rawRecords.push(...prevRecords);
        const prevSrc = (previousSnapshot?.sources || []).find((s) => s?.id === src.id) || {};
        sourceStatus.push({
          id: src.id,
          label: src.label,
          url: src.url,
          ok: true,
          cached_fallback: true,
          count: prevRecords.length,
          error: res.error,
          catalog_rtt_ms: prevSrc.catalog_rtt_ms ?? null,
          fetched_at: prevSrc.fetched_at || previousSnapshot?.generated_at || fetchedAt,
        });
        console.warn(`sync: ${src.id} FAILED (${res.error}); preserved ${prevRecords.length} cached snapshot entries`);
      } else {
        sourceStatus.push({
          id: src.id,
          label: src.label,
          url: src.url,
          ok: false,
          count: 0,
          error: res.error,
          catalog_rtt_ms: null,
        });
        console.warn(`sync: ${src.id} FAILED (${res.error})`);
      }
      continue;
    }

    if (src.id === 'malibu' && res.payload?.generated_at) {
      malibuGeneratedAt = res.payload.generated_at;
    }
    if (src.id === 'routeway') {
      benchmarkMap = extractBenchmarksFromRouteway(res.payload, canonicalModelSlug);
      console.log(`sync: extracted ${Object.keys(benchmarkMap).length} benchmark keys from Routeway`);
    }

    let normalized;
    if (src.id === 'malibu') {
      normalized = src.normalize(res.payload, fetchedAt, {
        healthPayload: malibuHealthPayload,
        verifyPayload: malibuVerifyPayload,
      });
    } else if (src.id === 'openrouter') {
      normalized = src.normalize(res.payload, fetchedAt, { endpointsByModel });
    } else {
      normalized = src.normalize(res.payload, fetchedAt);
    }

    // Attach measured catalog RTT to each provider record's SLA object
    normalized = normalized.map((rec) => ({
      ...rec,
      sla: {
        ...rec.sla,
        catalog_rtt_ms: res.rttMs,
      },
    }));

    rawRecords.push(...normalized);
    sourceStatus.push({
      id: src.id,
      label: src.label,
      url: src.url,
      ok: true,
      count: normalized.length,
      catalog_rtt_ms: res.rttMs,
      fetched_at: fetchedAt,
      ...(src.id === 'malibu' && malibuGeneratedAt ? { upstream_generated_at: malibuGeneratedAt } : {}),
    });
    console.log(`sync: ${src.id} OK (${normalized.length} uncensored entries, ${res.rttMs} ms)`);
  }

  // Featherless live API (prioritizing canonical overlap with existing providers)
  const existingCanonicals = new Set(rawRecords.map((r) => r.canonical_model).filter(Boolean));
  const featherlessAllUrl = 'https://api.featherless.ai/v1/models?available_on_current_plan=false';
  const featherlessFallbackUrl = 'https://api.featherless.ai/v1/models';
  try {
    let flFetch;
    try {
      flFetch = await fetchJsonTimed(featherlessAllUrl, 20000);
    } catch {
      flFetch = await fetchJsonTimed(featherlessFallbackUrl, 15000);
    }
    const { records: flRecords, totalUncensoredFound } = normalizeFeatherlessLive(flFetch.json, fetchedAt, {
      existingCanonicals,
      maxModels: 60,
    });
    const flWithRtt = flRecords.map((rec) => ({
      ...rec,
      sla: { ...rec.sla, catalog_rtt_ms: flFetch.rttMs },
    }));
    rawRecords.push(...flWithRtt);
    sourceStatus.push({
      id: 'featherless',
      label: 'Featherless AI',
      url: featherlessAllUrl,
      ok: true,
      count: flWithRtt.length,
      total_upstream_uncensored: totalUncensoredFound,
      catalog_rtt_ms: flFetch.rttMs,
      source_type: 'live_api',
      fetched_at: fetchedAt,
    });
    console.log(`sync: featherless OK (${flWithRtt.length} indexed of ${totalUncensoredFound} uncensored HF checkpoints, ${flFetch.rttMs} ms)`);
  } catch (err) {
    const documented = documentedFeatherlessEntries(fetchedAt);
    rawRecords.push(...documented);
    sourceStatus.push({
      id: 'featherless',
      label: 'Featherless AI',
      url: 'https://featherless.ai/pricing',
      ok: true,
      count: documented.length,
      source_type: 'documented_plan',
      fallback_reason: err.message,
      fetched_at: fetchedAt,
    });
    console.warn(`sync: featherless live failed (${err.message}); using documented_plan fallback`);
  }

  // Load static GPU-measured post-abliteration verification dataset (verified-evals.json)
  const verifiedEvalsPath = join(DATA_DIR, 'verified-evals.json');
  let verifiedEvals = null;
  if (existsSync(verifiedEvalsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(verifiedEvalsPath, 'utf8'));
      if (parsed?.schema === 'uncensoredindex/measured-evals-v1' && parsed?.models) {
        verifiedEvals = parsed;
        console.log(
          `sync: loaded ${parsed.canonical_models_count} canonical models (${parsed.measured_variants_count} variants) from verified-evals.json`,
        );
      }
    } catch (err) {
      console.warn(`sync: unable to parse verified-evals.json (${err.message})`);
    }
  }

  // Attach quality benchmarks and post-abliteration GPU verification across all records
  const withQuality = attachQualityToRecords(rawRecords, benchmarkMap, canonicalModelSlug, verifiedEvals);
  const records = sortCatalogRecords(withQuality);
  if (records.length === 0) {
    throw new Error('Zero records produced across all upstream sources.');
  }

  const uniqueCanonicals = new Set(records.map((r) => r.canonical_model).filter(Boolean)).size;
  const providersCount = new Set(records.map((r) => r.provider).filter(Boolean)).size;
  const kbfMeta = summarizeKbfMeta(malibuVerifyPayload, records);
  const verifiedEvalsMeta = verifiedEvals
    ? {
        schema: verifiedEvals.schema,
        generated_at: verifiedEvals.generated_at,
        canonical_models_count: verifiedEvals.canonical_models_count,
        measured_variants_count: verifiedEvals.measured_variants_count,
        matched_routes_count: records.filter((r) => r.uncensored_eval != null).length,
      }
    : null;

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(
    join(DATA_DIR, 'index.json'),
    JSON.stringify(
      {
        schema: 'uncensoredindex/v2',
        generated_at: fetchedAt,
        snapshot_generated_at: fetchedAt,
        malibu_generated_at: malibuGeneratedAt,
        total_records: records.length,
        unique_canonical_models: uniqueCanonicals,
        providers_count: providersCount,
        sources: sourceStatus,
        kbf_meta: kbfMeta,
        ...(verifiedEvalsMeta ? { verified_evals_meta: verifiedEvalsMeta } : {}),
        ...(verifiedEvals?.models ? { verified_evals: verifiedEvals.models } : {}),
        benchmarks: benchmarkMap,
        disclosure:
          'Open-source MIT index maintained and sponsored by Malibu (malibu.tech). All live rates are pulled directly from upstream public endpoints.',
        records,
      },
      null,
      2,
    ),
  );
  writeFileSync(join(DATA_DIR, 'index.csv'), toCsv(records));
  writeFileSync(
    join(PUBLIC_DIR, 'llms.txt'),
    buildLlmsTxt({
      fetchedAt,
      totalRecords: records.length,
      uniqueCanonicals,
      okSourcesCount: sourceStatus.filter((s) => s.ok).length,
    }),
  );
  console.log(
    `sync: wrote ${records.length} total records (${uniqueCanonicals} unique canonical models) across ${providersCount} providers`,
  );
  const seo = buildSeoPages({ rootDir: ROOT, writeHtml: true, writeSitemap: true });
  console.log(
    `sync: built ${seo.modelsCount} model pages, ${seo.providersCount} provider pages, ${seo.urlsCount} sitemap URLs`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`sync-index failed: ${err.message}`);
    process.exit(1);
  });
}
