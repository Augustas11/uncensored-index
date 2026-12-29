import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalModelSlug,
  mergeCatalogWithMalibu,
  normalizeMalibu,
  sortCatalogRecords,
} from '../public/lib/normalize.mjs';
import { attachQualityToRecords } from '../public/lib/quality.mjs';

export const MALIBU_PRICING_INDEX_URL = 'https://malibu.tech/pricing-index.json';
export const MALIBU_MODEL_HEALTH_URL = 'https://malibu.tech/api/model-health';
export const MALIBU_MODEL_VERIFY_URL = 'https://malibu.tech/api/model-verify';
export const CACHE_CONTROL_HEADER = 'public, s-maxage=300, stale-while-revalidate=600';

export async function readStaticSnapshot({ readFileFn = readFile } = {}) {
  const candidates = [
    new URL('../public/data/index.json', import.meta.url),
    join(process.cwd(), 'public', 'data', 'index.json'),
  ];
  let lastErr = null;
  for (const target of candidates) {
    try {
      const raw = await readFileFn(target, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Unable to read static index snapshot: ${lastErr?.message || 'missing file'}`);
}

export async function readVerifiedEvals({ readFileFn = readFile } = {}) {
  const candidates = [
    new URL('../public/data/verified-evals.json', import.meta.url),
    join(process.cwd(), 'public', 'data', 'verified-evals.json'),
  ];
  for (const target of candidates) {
    try {
      const raw = await readFileFn(target, 'utf8');
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        parsed.schema === 'uncensoredindex/measured-evals-v1' &&
        parsed.models &&
        typeof parsed.models === 'object'
      ) {
        return parsed;
      }
    } catch {
      // try next path or return null when mocked
    }
  }
  return null;
}

export async function fetchJsonUrl(url, { fetchFn = fetch, timeoutMs = 4500 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UncensoredIndex/2.0 (+https://uncensoredindex.ai)',
      },
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status} (${url})`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMalibuCatalog({ fetchFn = fetch, timeoutMs = 4500 } = {}) {
  return fetchJsonUrl(MALIBU_PRICING_INDEX_URL, { fetchFn, timeoutMs });
}

export async function fetchMalibuVerifyBundle({ fetchFn = fetch, timeoutMs = 3500 } = {}) {
  try {
    return await fetchJsonUrl(MALIBU_MODEL_VERIFY_URL, { fetchFn, timeoutMs });
  } catch {
    return null;
  }
}

export async function fetchMalibuSupplementary({ fetchFn = fetch, timeoutMs = 3500 } = {}) {
  const [healthPayload, verifyPayload] = await Promise.all([
    fetchJsonUrl(MALIBU_MODEL_HEALTH_URL, { fetchFn, timeoutMs }).catch(() => null),
    fetchJsonUrl(MALIBU_MODEL_VERIFY_URL, { fetchFn, timeoutMs }).catch(() => null),
  ]);
  return { healthPayload, verifyPayload };
}

export async function buildLiveMergedIndex({
  fetchFn = fetch,
  readFileFn = readFile,
  nowFn = () => new Date().toISOString(),
  timeoutMs = 4500,
  includeMalibuVerify = true,
} = {}) {
  const [basePayload, verifiedEvals] = await Promise.all([
    readStaticSnapshot({ readFileFn }),
    readVerifiedEvals({ readFileFn }),
  ]);
  const nowIso = nowFn();

  try {
    const malibuPromise = fetchMalibuCatalog({ fetchFn, timeoutMs });
    // Only fetch supplementary health/verify when using default fetch or when fetchFn routes URLs
    const suppPromise = includeMalibuVerify
      ? fetchMalibuSupplementary({ fetchFn, timeoutMs: Math.min(timeoutMs, 3500) })
      : Promise.resolve({ healthPayload: null, verifyPayload: null });

    const [malibuPayload, supp] = await Promise.all([malibuPromise, suppPromise]);
    const healthPayload = supp?.healthPayload?.models ? supp.healthPayload : null;
    const verifyPayload = supp?.verifyPayload?.services ? supp.verifyPayload : null;

    return mergeCatalogWithMalibu(basePayload, malibuPayload, {
      malibuFetchedAt: nowIso,
      healthPayload,
      verifyPayload,
      verifiedEvals,
    });
  } catch (err) {
    console.warn('[api/index] falling back to static snapshot:', err?.message || err);
    const evalsSource = verifiedEvals || basePayload?.verified_evals || null;
    const benchMap = basePayload?.benchmarks && typeof basePayload.benchmarks === 'object' ? basePayload.benchmarks : {};
    let rawRecords = Array.isArray(basePayload?.records) ? basePayload.records : [];
    if (evalsSource) {
      rawRecords = attachQualityToRecords(rawRecords, benchMap, canonicalModelSlug, evalsSource);
    }
    const records = sortCatalogRecords(rawRecords);
    return {
      ...basePayload,
      ...(evalsSource ? { verified_evals: evalsSource.models || evalsSource } : {}),
      records,
      total_records: records.length,
      snapshot_generated_at: basePayload?.snapshot_generated_at || basePayload?.generated_at || null,
      live_malibu: false,
      malibu_fallback: true,
    };
  }
}

export async function buildLiveMalibuPayload({
  fetchFn = fetch,
  readFileFn = readFile,
  nowFn = () => new Date().toISOString(),
  timeoutMs = 4500,
} = {}) {
  const nowIso = nowFn();
  const verifiedEvals = await readVerifiedEvals({ readFileFn });
  try {
    const [malibuPayload, supp] = await Promise.all([
      fetchMalibuCatalog({ fetchFn, timeoutMs }),
      fetchMalibuSupplementary({ fetchFn, timeoutMs: Math.min(timeoutMs, 3500) }),
    ]);
    const healthPayload = supp?.healthPayload?.models ? supp.healthPayload : null;
    const verifyPayload = supp?.verifyPayload?.services ? supp.verifyPayload : null;
    let records = normalizeMalibu(malibuPayload, nowIso, { healthPayload, verifyPayload });
    if (records.length === 0) {
      throw new Error('Malibu upstream returned zero uncensored records');
    }
    if (verifiedEvals) {
      records = attachQualityToRecords(records, {}, canonicalModelSlug, verifiedEvals);
    }
    return {
      schema: 'uncensoredindex/malibu-v1',
      generated_at: nowIso,
      upstream_generated_at: malibuPayload?.generated_at || null,
      free_daily_tokens: malibuPayload?.free_daily_tokens || 1000000,
      count: records.length,
      plans: Array.isArray(malibuPayload?.plans) ? malibuPayload.plans : [],
      live: true,
      fallback: false,
      records,
    };
  } catch (err) {
    console.warn('[api/malibu-prices] falling back to static snapshot:', err?.message || err);
    const basePayload = await readStaticSnapshot({ readFileFn });
    let records = (Array.isArray(basePayload?.records) ? basePayload.records : []).filter(
      (r) => r && r.provider === 'malibu',
    );
    const evalsSource = verifiedEvals || basePayload?.verified_evals || null;
    if (evalsSource) {
      records = attachQualityToRecords(records, basePayload?.benchmarks || {}, canonicalModelSlug, evalsSource);
    }
    return {
      schema: 'uncensoredindex/malibu-v1',
      generated_at: basePayload?.generated_at || nowIso,
      upstream_generated_at: basePayload?.malibu_generated_at || null,
      free_daily_tokens: 1000000,
      count: records.length,
      plans: [],
      live: false,
      fallback: true,
      records,
    };
  }
}

export function setStandardApiHeaders(
  res,
  contentType,
  cacheControl = CACHE_CONTROL_HEADER,
  allowedMethods = 'GET, HEAD, OPTIONS',
) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', allowedMethods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Vercel-CDN-Cache-Control', cacheControl);
  res.setHeader('X-Content-Type-Options', 'nosniff');
}
