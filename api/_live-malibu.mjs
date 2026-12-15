import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  mergeCatalogWithMalibu,
  normalizeMalibu,
  sortCatalogRecords,
} from '../public/lib/normalize.mjs';

export const MALIBU_PRICING_INDEX_URL = 'https://malibu.tech/pricing-index.json';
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

export async function fetchMalibuCatalog({ fetchFn = fetch, timeoutMs = 4500 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(MALIBU_PRICING_INDEX_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UncensoredIndex/0.2 (+https://uncensoredindex.ai)',
      },
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`Malibu upstream HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function buildLiveMergedIndex({
  fetchFn = fetch,
  readFileFn = readFile,
  nowFn = () => new Date().toISOString(),
  timeoutMs = 4500,
} = {}) {
  const basePayload = await readStaticSnapshot({ readFileFn });
  const nowIso = nowFn();

  try {
    const malibuPayload = await fetchMalibuCatalog({ fetchFn, timeoutMs });
    return mergeCatalogWithMalibu(basePayload, malibuPayload, { malibuFetchedAt: nowIso });
  } catch (err) {
    console.warn('[api/index] falling back to static snapshot:', err?.message || err);
    const records = sortCatalogRecords(Array.isArray(basePayload?.records) ? basePayload.records : []);
    return {
      ...basePayload,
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
  try {
    const malibuPayload = await fetchMalibuCatalog({ fetchFn, timeoutMs });
    const records = normalizeMalibu(malibuPayload, nowIso);
    if (records.length === 0) {
      throw new Error('Malibu upstream returned zero uncensored records');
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
    const records = (Array.isArray(basePayload?.records) ? basePayload.records : []).filter(
      (r) => r && r.provider === 'malibu',
    );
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

export function setStandardApiHeaders(res, contentType) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Cache-Control', CACHE_CONTROL_HEADER);
  res.setHeader('Vercel-CDN-Cache-Control', CACHE_CONTROL_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
}
