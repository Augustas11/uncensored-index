#!/usr/bin/env node
/**
 * Fetches live public model catalogs across Open-Weight Uncensored providers,
 * normalizes entries into public/data/index.json and public/data/index.csv.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  documentedFeatherlessEntries,
  normalizeMalibu,
  normalizeNanoGpt,
  normalizeNearAi,
  normalizeOpenRouter,
  normalizeUnrestrictable,
  normalizeVenice,
  toCsv,
} from '../public/lib/normalize.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'public', 'data');

const SOURCES = [
  {
    id: 'malibu',
    label: 'Malibu',
    url: 'https://malibu.tech/pricing-index.json',
    normalize: normalizeMalibu,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/models',
    normalize: normalizeOpenRouter,
  },
  {
    id: 'venice',
    label: 'Venice AI',
    url: 'https://api.venice.ai/api/v1/models',
    normalize: normalizeVenice,
  },
  {
    id: 'nanogpt',
    label: 'NanoGPT',
    url: 'https://nano-gpt.com/api/v1/models?detailed=true',
    normalize: normalizeNanoGpt,
  },
  {
    id: 'near-ai',
    label: 'NEAR AI Cloud',
    url: 'https://cloud-api.near.ai/v1/models',
    normalize: normalizeNearAi,
  },
  {
    id: 'unrestrictable',
    label: 'Unrestrictable',
    url: 'https://unrestrictable.ai/pricing-index.json',
    normalize: normalizeUnrestrictable,
  },
];

async function fetchJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'UncensoredIndex/0.1 (+https://uncensoredindex.ai)' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const fetchedAt = new Date().toISOString();
  const records = [];
  const sourceStatus = [];

  for (const src of SOURCES) {
    try {
      const payload = await fetchJson(src.url);
      const normalized = src.normalize(payload, fetchedAt);
      records.push(...normalized);
      sourceStatus.push({ id: src.id, label: src.label, url: src.url, ok: true, count: normalized.length });
      console.log(`sync: ${src.id} OK (${normalized.length} uncensored entries)`);
    } catch (err) {
      sourceStatus.push({ id: src.id, label: src.label, url: src.url, ok: false, count: 0, error: err.message });
      console.warn(`sync: ${src.id} FAILED (${err.message})`);
    }
  }

  const documented = documentedFeatherlessEntries(fetchedAt);
  records.push(...documented);
  sourceStatus.push({
    id: 'featherless',
    label: 'Featherless AI',
    url: 'https://featherless.ai/pricing',
    ok: true,
    count: documented.length,
    source_type: 'documented_plan',
  });

  // Sort predictably: TEE/free-tier priority within cost ascending, nulls last
  records.sort((a, b) => {
    const ap = a.output_usd_per_mtok ?? Number.POSITIVE_INFINITY;
    const bp = b.output_usd_per_mtok ?? Number.POSITIVE_INFINITY;
    if (ap !== bp) return ap - bp;
    return a.display_name.localeCompare(b.display_name);
  });

  if (records.length === 0) {
    throw new Error('Zero records produced across all upstream sources.');
  }

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(
    join(DATA_DIR, 'index.json'),
    JSON.stringify(
      {
        schema: 'uncensoredindex/v1',
        generated_at: fetchedAt,
        total_records: records.length,
        sources: sourceStatus,
        disclosure: 'Open-source MIT index maintained and sponsored by Malibu (malibu.tech). All live rates are pulled directly from upstream public endpoints.',
        records,
      },
      null,
      2,
    ),
  );
  writeFileSync(join(DATA_DIR, 'index.csv'), toCsv(records));
  console.log(`sync: wrote ${records.length} total records to public/data/index.{json,csv}`);
}

main().catch((err) => {
  console.error(`sync-index failed: ${err.message}`);
  process.exit(1);
});
