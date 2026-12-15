#!/usr/bin/env node
/**
 * Fetches live public model catalogs across Open-Weight Uncensored providers,
 * normalizes entries into public/data/index.json, public/data/index.csv, and public/llms.txt.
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
  sortCatalogRecords,
  toCsv,
} from '../public/lib/normalize.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const DATA_DIR = join(PUBLIC_DIR, 'data');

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
      headers: { Accept: 'application/json', 'User-Agent': 'UncensoredIndex/0.2 (+https://uncensoredindex.ai)' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function buildLlmsTxt({ fetchedAt, totalRecords, okSourcesCount }) {
  return [
    '# UncensoredIndex',
    '',
    '> Live open-weight uncensored AI model pricing, cached rates, context windows, quantization, and hardware TEE attestation index across hosted routers, plus client config generator and browser latency tester. Sponsored and maintained in open source (MIT) by Malibu (https://malibu.tech).',
    '',
    `- Live merged API feed (auto-pulls Malibu every 5 min): https://uncensoredindex.ai/api/index`,
    `- Live Malibu pricing endpoint: https://uncensoredindex.ai/api/malibu-prices`,
    `- Static Index JSON snapshot: https://uncensoredindex.ai/data/index.json`,
    `- Static Index CSV snapshot: https://uncensoredindex.ai/data/index.csv`,
    `- Snapshot status: ${totalRecords} models across ${okSourcesCount} synced providers (last snapshot ${fetchedAt})`,
    '- Upstream sources:',
    '  - https://malibu.tech/pricing-index.json',
    '  - https://openrouter.ai/api/v1/models',
    '  - https://api.venice.ai/api/v1/models',
    '  - https://nano-gpt.com/api/v1/models?detailed=true',
    '  - https://cloud-api.near.ai/v1/models',
    '  - https://unrestrictable.ai/pricing-index.json',
    '  - https://featherless.ai/pricing',
    '',
  ].join('\n');
}

async function main() {
  const fetchedAt = new Date().toISOString();
  const rawRecords = [];
  const sourceStatus = [];
  let malibuGeneratedAt = null;

  for (const src of SOURCES) {
    try {
      const payload = await fetchJson(src.url);
      if (src.id === 'malibu' && payload?.generated_at) {
        malibuGeneratedAt = payload.generated_at;
      }
      const normalized = src.normalize(payload, fetchedAt);
      rawRecords.push(...normalized);
      sourceStatus.push({
        id: src.id,
        label: src.label,
        url: src.url,
        ok: true,
        count: normalized.length,
        fetched_at: fetchedAt,
        ...(src.id === 'malibu' && malibuGeneratedAt ? { upstream_generated_at: malibuGeneratedAt } : {}),
      });
      console.log(`sync: ${src.id} OK (${normalized.length} uncensored entries)`);
    } catch (err) {
      sourceStatus.push({ id: src.id, label: src.label, url: src.url, ok: false, count: 0, error: err.message });
      console.warn(`sync: ${src.id} FAILED (${err.message})`);
    }
  }

  const documented = documentedFeatherlessEntries(fetchedAt);
  rawRecords.push(...documented);
  sourceStatus.push({
    id: 'featherless',
    label: 'Featherless AI',
    url: 'https://featherless.ai/pricing',
    ok: true,
    count: documented.length,
    source_type: 'documented_plan',
    fetched_at: fetchedAt,
  });

  const records = sortCatalogRecords(rawRecords);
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
        snapshot_generated_at: fetchedAt,
        malibu_generated_at: malibuGeneratedAt,
        total_records: records.length,
        sources: sourceStatus,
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
      okSourcesCount: sourceStatus.filter((s) => s.ok).length,
    }),
  );
  console.log(`sync: wrote ${records.length} total records to public/data/index.{json,csv} and public/llms.txt`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`sync-index failed: ${err.message}`);
    process.exit(1);
  });
}
