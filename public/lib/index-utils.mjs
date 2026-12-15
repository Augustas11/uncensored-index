/**
 * Pure filtering, sorting, provider trust scoring, workload cost estimation,
 * cross-provider grouping, and URL query state helpers for UncensoredIndex.
 */

export const TRUST_CRITERIA = Object.freeze([
  {
    key: 'pricing',
    label: 'Pricing & Fee Clarity',
    description: 'Live JSON rate card, prompt caching rates, and transparent deposit fees.',
  },
  {
    key: 'privacy',
    label: 'Hardware Privacy / TEE',
    description: 'Verifiable confidential compute enclaves and public attestation endpoints.',
  },
  {
    key: 'provenance',
    label: 'Open-Weight Provenance',
    description: 'Canonical open-weight model slugs without closed-model wrappers mixed in.',
  },
  {
    key: 'onboarding',
    label: 'Free Developer Access',
    description: 'Recurring free daily API quota without a credit card vs. paid-only entry.',
  },
  {
    key: 'api',
    label: 'API & Telemetry',
    description: 'OpenAI and Anthropic compatibility, live status telemetry, and endpoint reliability.',
  },
]);

export const PROVIDER_TRUST_SCORES = Object.freeze({
  malibu: {
    id: 'malibu',
    label: 'Malibu',
    score: 4.9,
    tier: 'high',
    badge: 'Verified Partner',
    criteria: { pricing: 1.0, privacy: 1.0, provenance: 1.0, onboarding: 1.0, api: 0.9 },
    notes:
      'Live JSON rate card with cached prompt rates and 0% Base USDC fees; hardware TEE verification at /verify/ plus signed MLX catalog; 1M free tokens/day on eligible Apple Silicon pool plus Malibu Plans (Starter Plan, Builder Plan, Pro Plan, Max Plan); OpenAI and Anthropic endpoints (-0.1 for no browser CORS on chat completions).',
  },
  'near-ai': {
    id: 'near-ai',
    label: 'NEAR AI Cloud',
    score: 4.1,
    tier: 'mid',
    badge: 'TEE Verified',
    criteria: { pricing: 0.9, privacy: 1.0, provenance: 0.9, onboarding: 0.5, api: 0.8 },
    notes:
      'Public /v1/models pricing with cache-read discounts, Intel TDX & NVIDIA TEE hardware attestation, clean open-weight IDs, and prepaid PAYG billing.',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    score: 3.9,
    tier: 'mid',
    badge: 'Established',
    criteria: { pricing: 0.7, privacy: 0.6, provenance: 0.9, onboarding: 0.7, api: 1.0 },
    notes:
      'Broad multi-router compatibility with OpenAI/Anthropic APIs and browser CORS; 5.5% card deposit fee (5% crypto) and policy-based privacy without hardware TEE attestation.',
  },
  nanogpt: {
    id: 'nanogpt',
    label: 'NanoGPT',
    score: 3.7,
    tier: 'mid',
    badge: 'Crypto PAYG',
    criteria: { pricing: 0.8, privacy: 0.7, provenance: 0.8, onboarding: 0.6, api: 0.8 },
    notes:
      '0% crypto deposit fee from $0.10 minimum and broad open-weight uncensored selection; most entries lack cached prompt pricing and verifiable enclave endpoints.',
  },
  venice: {
    id: 'venice',
    label: 'Venice AI',
    score: 3.6,
    tier: 'mid',
    badge: 'Privacy Focus',
    criteria: { pricing: 0.7, privacy: 0.7, provenance: 0.8, onboarding: 0.6, api: 0.8 },
    notes:
      'Public model spec pricing with quantization metadata and limited web chat; API access requires prepaid credits or paid Pro/Max plans without public TEE verification.',
  },
  featherless: {
    id: 'featherless',
    label: 'Featherless AI',
    score: 3.0,
    tier: 'low',
    badge: 'Plan Based',
    criteria: { pricing: 0.5, privacy: 0.5, provenance: 0.8, onboarding: 0.5, api: 0.7 },
    notes:
      'Flat concurrency plans and broad Hugging Face checkpoint hosting; no unified per-model JSON rate card and human-only limits on the $25 Chat Plan.',
  },
  unrestrictable: {
    id: 'unrestrictable',
    label: 'Unrestrictable',
    score: 2.7,
    tier: 'low',
    badge: 'Prepaid Only',
    criteria: { pricing: 0.6, privacy: 0.5, provenance: 0.5, onboarding: 0.5, api: 0.6 },
    notes:
      'Public pricing JSON with cache-read rates; catalog mixes closed-wrapper variants with open weights, requires prepaid credits ($3+ min) for API calls, and has no TEE verification.',
  },
});

export function getProviderTrust(providerId) {
  return (
    PROVIDER_TRUST_SCORES[providerId] || {
      id: providerId || 'unknown',
      label: providerId || 'Unknown',
      score: 2.5,
      tier: 'low',
      badge: 'Unrated',
      criteria: { pricing: 0.5, privacy: 0.5, provenance: 0.5, onboarding: 0.5, api: 0.5 },
      notes: 'Provider has not been benchmarked against all five public catalog criteria.',
    }
  );
}

export const WORKLOAD_PRESETS = Object.freeze([
  {
    id: 'coding',
    label: 'Coding Agent',
    inputTokens: 500_000,
    cachedShare: 0.8,
    outputTokens: 50_000,
    summary: '500K in (80% cached) · 50K out',
  },
  {
    id: 'roleplay',
    label: 'Roleplay / Chat',
    inputTokens: 40_000,
    cachedShare: 0.5,
    outputTokens: 10_000,
    summary: '40K in (50% cached) · 10K out',
  },
  {
    id: 'longctx',
    label: 'Long Context',
    inputTokens: 250_000,
    cachedShare: 0.2,
    outputTokens: 20_000,
    summary: '250K in (20% cached) · 20K out',
  },
  {
    id: 'baseline',
    label: '1M + 1M Mix',
    inputTokens: 1_000_000,
    cachedShare: 0,
    outputTokens: 1_000_000,
    summary: '1M uncached in · 1M out',
  },
  {
    id: 'custom',
    label: 'Custom',
    inputTokens: 500_000,
    cachedShare: 0.5,
    outputTokens: 50_000,
    summary: 'Custom token volume',
  },
]);

export const DEFAULT_UI_STATE = Object.freeze({
  view: 'index',
  q: '',
  provider: '',
  family: '',
  tee: false,
  free: false,
  ctx1m: false,
  cached: false,
  workload: 'coding',
  cin: 500_000,
  ccache: 80,
  cout: 50_000,
  sort: 'recommended',
  dir: 'desc',
  compare: [],
});

export function getEffectiveWorkload(state) {
  const id = state?.workload || 'coding';
  const preset = WORKLOAD_PRESETS.find((p) => p.id === id) || WORKLOAD_PRESETS[0];
  if (id !== 'custom') return preset;
  const inputTokens = Math.max(0, Number(state?.cin) || 0);
  const outputTokens = Math.max(0, Number(state?.cout) || 0);
  const cachedPct = Math.max(0, Math.min(100, Number(state?.ccache) || 0));
  return {
    ...preset,
    inputTokens,
    outputTokens,
    cachedShare: cachedPct / 100,
    summary: `${Math.round(inputTokens / 1000)}K in (${cachedPct}% cached) · ${Math.round(outputTokens / 1000)}K out`,
  };
}

export function computeWorkloadCost(record, workload) {
  if (!record) return null;
  const hasIn = record.input_usd_per_mtok != null && Number.isFinite(Number(record.input_usd_per_mtok));
  const hasOut = record.output_usd_per_mtok != null && Number.isFinite(Number(record.output_usd_per_mtok));
  if (!hasIn && !hasOut) return null;

  const inRate = hasIn ? Number(record.input_usd_per_mtok) : 0;
  const outRate = hasOut ? Number(record.output_usd_per_mtok) : 0;
  const hasCached = record.cached_usd_per_mtok != null && Number.isFinite(Number(record.cached_usd_per_mtok));
  const cachedRate = hasCached ? Number(record.cached_usd_per_mtok) : inRate;

  const inputTokens = Math.max(0, Number(workload?.inputTokens) || 0);
  const outputTokens = Math.max(0, Number(workload?.outputTokens) || 0);
  const cachedShare = Math.max(0, Math.min(1, Number(workload?.cachedShare) || 0));

  const freshIn = inputTokens * (1 - cachedShare);
  const cachedIn = inputTokens * cachedShare;
  const totalUsd =
    (freshIn / 1_000_000) * inRate +
    (cachedIn / 1_000_000) * cachedRate +
    (outputTokens / 1_000_000) * outRate;

  const usedCacheDiscount = Boolean(cachedShare > 0 && hasCached && hasIn && cachedRate < inRate);
  return {
    totalUsd: Number(totalUsd.toFixed(6)),
    usedCacheDiscount,
  };
}

export function computeCacheSavingsPct(record) {
  if (!record) return null;
  const inp = Number(record.input_usd_per_mtok);
  const cached = record.cached_usd_per_mtok != null ? Number(record.cached_usd_per_mtok) : NaN;
  if (!Number.isFinite(inp) || inp <= 0 || !Number.isFinite(cached) || cached >= inp) return null;
  const pct = Math.round((1 - cached / inp) * 100);
  return pct > 0 ? pct : null;
}

export function isFreeDailyApiRecord(record) {
  if (!record) return false;
  if (record.free_quota_kind) return record.free_quota_kind === 'daily_api';
  return Boolean(record.free_tier && (record.provider === 'malibu' || String(record.model_id || '').endsWith(':free')));
}

export function computeBestValueScore(record) {
  if (!record) return 0;
  const trust = getProviderTrust(record.provider);
  const base = trust.score * 20;

  let pricePts = 0;
  if (record.output_usd_per_mtok != null && Number.isFinite(Number(record.output_usd_per_mtok))) {
    const out = Number(record.output_usd_per_mtok);
    if (out >= 0) {
      pricePts = Math.max(0, 18 - Math.log2(Math.max(0.1, out) / 0.1) * 3.5);
    }
  }

  let ctxPts = 0;
  const ctx = Number(record.context_window);
  if (Number.isFinite(ctx) && ctx > 0) {
    if (ctx >= 1_000_000) ctxPts = 8;
    else if (ctx >= 128_000) ctxPts = 4;
    else if (ctx < 32_000) ctxPts = -10;
  }

  let capPts = 0;
  if (computeCacheSavingsPct(record) != null) capPts += 4;
  if (record.tee_verified) capPts += 5;
  if (isFreeDailyApiRecord(record)) capPts += 4;

  let statusAdj = 0;
  if (record.status === 'off') statusAdj = -8;
  else if (record.status === 'busy') statusAdj = -2;

  return Number((base + pricePts + ctxPts + capPts + statusAdj).toFixed(4));
}

export function buildCanonicalRouteIndex(records) {
  const bySlug = new Map();
  for (const r of records || []) {
    const slug = r.canonical_model || '';
    if (!slug) continue;
    let bucket = bySlug.get(slug);
    if (!bucket) {
      bucket = { records: [], providers: new Set() };
      bySlug.set(slug, bucket);
    }
    bucket.records.push(r);
    bucket.providers.add(r.provider);
  }
  return bySlug;
}

export function filterAndSortRecords(records, state, workload) {
  const q = String(state?.q || '').trim().toLowerCase();
  const provider = state?.provider || '';
  const family = state?.family || '';
  const onlyTee = Boolean(state?.tee);
  const onlyFree = Boolean(state?.free);
  const only1M = Boolean(state?.ctx1m);
  const onlyCached = Boolean(state?.cached);
  const sortKey = state?.sort || 'recommended';
  const sortDir = state?.dir === 'desc' ? -1 : 1;

  const filtered = (records || []).filter((r) => {
    if (provider && r.provider !== provider) return false;
    if (family && r.family !== family) return false;
    if (onlyTee && !r.tee_verified) return false;
    if (onlyFree && !isFreeDailyApiRecord(r)) return false;
    if (only1M && !(Number(r.context_window) >= 1_000_000)) return false;
    if (onlyCached && (r.cached_usd_per_mtok == null || !Number.isFinite(Number(r.cached_usd_per_mtok)))) return false;
    if (q) {
      const hay = [
        r.model_id,
        r.display_name,
        r.provider_label,
        r.provider,
        r.family,
        r.canonical_model,
        r.quantization,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const enriched = filtered.map((r) => ({
    record: r,
    workloadCost: computeWorkloadCost(r, workload),
    bestValueScore: computeBestValueScore(r),
  }));

  enriched.sort((a, b) => {
    const ra = a.record;
    const rb = b.record;

    if (sortKey === 'recommended') {
      if (a.bestValueScore !== b.bestValueScore) {
        return sortDir * (a.bestValueScore - b.bestValueScore);
      }
      return (ra.output_usd_per_mtok ?? 1e9) - (rb.output_usd_per_mtok ?? 1e9);
    }

    if (sortKey === 'trust') {
      const ta = getProviderTrust(ra.provider).score;
      const tb = getProviderTrust(rb.provider).score;
      if (ta !== tb) return sortDir * (ta - tb);
      return (ra.output_usd_per_mtok ?? 1e9) - (rb.output_usd_per_mtok ?? 1e9);
    }

    if (sortKey === 'name') {
      return sortDir * String(ra.display_name || ra.model_id).localeCompare(String(rb.display_name || rb.model_id));
    }
    if (sortKey === 'provider') {
      const cmp = String(ra.provider_label).localeCompare(String(rb.provider_label));
      if (cmp !== 0) return sortDir * cmp;
      return String(ra.display_name || ra.model_id).localeCompare(String(rb.display_name || rb.model_id));
    }

    let va = null;
    let vb = null;
    if (sortKey === 'input') {
      va = ra.input_usd_per_mtok;
      vb = rb.input_usd_per_mtok;
    } else if (sortKey === 'cached') {
      va = ra.cached_usd_per_mtok;
      vb = rb.cached_usd_per_mtok;
    } else if (sortKey === 'context') {
      va = ra.context_window;
      vb = rb.context_window;
    } else if (sortKey === 'cost') {
      va = a.workloadCost?.totalUsd ?? null;
      vb = b.workloadCost?.totalUsd ?? null;
    } else {
      va = ra.output_usd_per_mtok;
      vb = rb.output_usd_per_mtok;
    }

    const aNull = va == null || !Number.isFinite(Number(va));
    const bNull = vb == null || !Number.isFinite(Number(vb));
    if (aNull && bNull) {
      return String(ra.display_name || ra.model_id).localeCompare(String(rb.display_name || rb.model_id));
    }
    if (aNull) return 1;
    if (bNull) return -1;
    if (Number(va) !== Number(vb)) return sortDir * (Number(va) - Number(vb));
    return String(ra.display_name || ra.model_id).localeCompare(String(rb.display_name || rb.model_id));
  });

  return enriched;
}

const VALID_SORTS = new Set([
  'recommended',
  'trust',
  'output',
  'input',
  'cached',
  'cost',
  'context',
  'name',
  'provider',
]);

export function defaultDirForSort(sort) {
  return ['recommended', 'trust', 'context'].includes(sort) ? 'desc' : 'asc';
}

export function parseStateFromSearch(search = '') {
  const params = new URLSearchParams(search);
  const view = ['index', 'config', 'latency'].includes(params.get('view'))
    ? params.get('view')
    : DEFAULT_UI_STATE.view;
  const sort = VALID_SORTS.has(params.get('sort')) ? params.get('sort') : DEFAULT_UI_STATE.sort;
  const dir = params.has('dir')
    ? params.get('dir') === 'asc'
      ? 'asc'
      : 'desc'
    : defaultDirForSort(sort);
  const workload = WORKLOAD_PRESETS.some((p) => p.id === params.get('workload'))
    ? params.get('workload')
    : DEFAULT_UI_STATE.workload;
  const rawCompare = params.get('compare');
  const compare = rawCompare
    ? rawCompare.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4)
    : [];

  return {
    view,
    q: params.get('q') || '',
    provider: params.get('provider') || '',
    family: params.get('family') || '',
    tee: params.get('tee') === '1',
    free: params.get('free') === '1',
    ctx1m: params.get('ctx1m') === '1',
    cached: params.get('cached') === '1',
    workload,
    cin: params.has('cin') ? Math.max(0, Number(params.get('cin')) || 0) : DEFAULT_UI_STATE.cin,
    ccache: params.has('ccache') ? Math.max(0, Math.min(100, Number(params.get('ccache')) || 0)) : DEFAULT_UI_STATE.ccache,
    cout: params.has('cout') ? Math.max(0, Number(params.get('cout')) || 0) : DEFAULT_UI_STATE.cout,
    sort,
    dir,
    compare,
  };
}

export function serializeStateToSearch(state) {
  const params = new URLSearchParams();
  if (state.view && state.view !== DEFAULT_UI_STATE.view) params.set('view', state.view);
  if (state.q) params.set('q', state.q);
  if (state.provider) params.set('provider', state.provider);
  if (state.family) params.set('family', state.family);
  if (state.tee) params.set('tee', '1');
  if (state.free) params.set('free', '1');
  if (state.ctx1m) params.set('ctx1m', '1');
  if (state.cached) params.set('cached', '1');
  if (state.workload && state.workload !== DEFAULT_UI_STATE.workload) params.set('workload', state.workload);
  if (state.workload === 'custom') {
    params.set('cin', String(state.cin));
    params.set('ccache', String(state.ccache));
    params.set('cout', String(state.cout));
  }
  const sort = state.sort || DEFAULT_UI_STATE.sort;
  const dir = state.dir || defaultDirForSort(sort);
  if (sort !== DEFAULT_UI_STATE.sort) params.set('sort', sort);
  if (dir !== (sort === DEFAULT_UI_STATE.sort ? DEFAULT_UI_STATE.dir : defaultDirForSort(sort))) {
    params.set('dir', dir);
  }
  if (Array.isArray(state.compare) && state.compare.length > 0) {
    params.set('compare', state.compare.slice(0, 4).join(','));
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}
