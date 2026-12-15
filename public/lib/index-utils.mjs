/**
 * Pure filtering, sorting, workload cost estimation, cross-provider grouping,
 * and URL query state helpers for UncensoredIndex.
 */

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
  sort: 'output',
  dir: 'asc',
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
  const sortKey = state?.sort || 'output';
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
  }));

  enriched.sort((a, b) => {
    const ra = a.record;
    const rb = b.record;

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

export function parseStateFromSearch(search = '') {
  const params = new URLSearchParams(search);
  const view = ['index', 'config', 'latency'].includes(params.get('view'))
    ? params.get('view')
    : DEFAULT_UI_STATE.view;
  const sort = ['output', 'input', 'cached', 'cost', 'context', 'name', 'provider'].includes(params.get('sort'))
    ? params.get('sort')
    : DEFAULT_UI_STATE.sort;
  const dir = params.get('dir') === 'desc' ? 'desc' : (sort === 'context' && !params.has('dir') ? 'desc' : DEFAULT_UI_STATE.dir);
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
  if (state.sort && state.sort !== DEFAULT_UI_STATE.sort) params.set('sort', state.sort);
  if (state.dir && state.dir !== DEFAULT_UI_STATE.dir) params.set('dir', state.dir);
  if (Array.isArray(state.compare) && state.compare.length > 0) {
    params.set('compare', state.compare.slice(0, 4).join(','));
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}
