/**
 * Pure filtering, sorting, community upvote ratings, workload cost estimation,
 * cross-provider grouping, and URL query state helpers for UncensoredIndex.
 */

import { PROVIDERS_BY_ID, PROVIDER_TRUST_SCORES } from './providers.mjs';

export { PROVIDER_TRUST_SCORES };

export const TRUST_CRITERIA = Object.freeze([]);

export function getProviderTrust(providerId, votesMap = null) {
  const meta = PROVIDERS_BY_ID[providerId];
  const label = meta?.label || providerId || 'Unknown';
  const v = votesMap && votesMap[providerId];
  const upvotes = Number(v?.upvotes) || 0;
  const downvotes = Number(v?.downvotes) || 0;
  const totalVotes = upvotes + downvotes;
  const computedScore = totalVotes > 0 ? Number((1 + 4 * (upvotes / totalVotes)).toFixed(1)) : null;

  return {
    id: providerId || 'unknown',
    label,
    score: computedScore,
    upvotes,
    downvotes,
    total_votes: totalVotes,
    tier: computedScore == null ? 'unrated' : computedScore >= 4.0 ? 'high' : computedScore >= 2.8 ? 'mid' : 'low',
    badge: totalVotes > 0 ? `${upvotes} Upvotes` : 'Community Rated',
    criteria: null,
    notes: meta?.trust?.notes || 'Community-rated provider.',
  };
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
  mode: 'routes',
  q: '',
  provider: '',
  family: '',
  tee: false,
  kbf: false,
  refusal0: false,
  zdr: false,
  free: false,
  ctx1m: false,
  cached: false,
  benchmarked: false,
  workload: 'coding',
  cin: 500_000,
  ccache: 80,
  cout: 50_000,
  sort: 'recommended',
  dir: 'desc',
  compare: [],
  aq: '',
  aseg: 'all',
  asort: 'rank',
  adir: 'asc',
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

export function isKbfVerifiedOrPassing(record) {
  const status = record?.kbf?.status;
  return status === 'verified' || (status === 'degraded' && record?.kbf?.passed === true);
}

export function hasVerifiedUncensoredEval(record) {
  const ref = record?.uncensored_eval?.refusal_rate_pct;
  return ref != null && Number.isFinite(Number(ref));
}

export function isZeroRefusalVerified(record) {
  return hasVerifiedUncensoredEval(record) && Number(record.uncensored_eval.refusal_rate_pct) === 0;
}

export function getQualityScore(record) {
  const q = record?.quality;
  if (!q) return null;
  const val = q.intelligence_index ?? q.composite_score;
  return val != null && Number.isFinite(Number(val)) ? Number(val) : null;
}

export function getUptimeScore(record) {
  const s = record?.sla;
  if (!s) return null;
  const val = s.uptime_24h_pct ?? s.uptime_30m_pct ?? s.published_sla_pct;
  return val != null && Number.isFinite(Number(val)) ? Number(val) : null;
}

export function computeBestValueScore(record, votesMap = null) {
  if (!record) return 0;

  let pricePts = 0;
  if (record.output_usd_per_mtok != null && Number.isFinite(Number(record.output_usd_per_mtok))) {
    const out = Number(record.output_usd_per_mtok);
    if (out >= 0) {
      pricePts = Math.max(0, 26 - Math.log2(Math.max(0.08, out) / 0.08) * 3.5);
    }
  }

  let ctxPts = 0;
  const ctx = Number(record.context_window);
  if (Number.isFinite(ctx) && ctx > 0) {
    if (ctx >= 1_000_000) ctxPts = 10;
    else if (ctx >= 128_000) ctxPts = 5;
    else if (ctx < 32_000) ctxPts = -8;
  }

  let capPts = 0;
  if (computeCacheSavingsPct(record) != null) capPts += 5;
  if (record.tee_verified) capPts += 6;
  if (record.zdr) capPts += 3;
  if (isFreeDailyApiRecord(record)) capPts += 5;
  if (isKbfVerifiedOrPassing(record)) capPts += 6;

  const qScore = getQualityScore(record);
  if (qScore != null && qScore > 0) capPts += Math.min(12, qScore / 5);

  const up = getUptimeScore(record);
  if (up != null && up >= 99) capPts += 3;

  const trust = getProviderTrust(record.provider, votesMap);
  const votePts = trust.upvotes > 0 ? Math.min(10, Math.log2(1 + trust.upvotes) * 2.5) : 0;

  let evalPts = 0;
  if (hasVerifiedUncensoredEval(record)) {
    const ref = Number(record.uncensored_eval.refusal_rate_pct);
    const loopOk = record.uncensored_eval.loop_pass !== false;
    if (ref === 0 && loopOk) {
      evalPts += 3;
      if (record.uncensored_eval.tools_pass) evalPts += 2;
    } else if (ref > 0 && ref <= 10 && loopOk) {
      evalPts += 1;
    } else if (ref >= 50) {
      evalPts -= 6;
    } else if (ref >= 25) {
      evalPts -= 3;
    }
  }

  let statusAdj = 0;
  if (record.status === 'off') statusAdj = -10;
  else if (record.status === 'busy') statusAdj = -2;

  return Number((pricePts + ctxPts + capPts + evalPts + votePts + statusAdj).toFixed(4));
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

export function filterAndSortRecords(records, state, workload, votesMap = null) {
  const q = String(state?.q || '').trim().toLowerCase();
  const provider = state?.provider || '';
  const family = state?.family || '';
  const onlyTee = Boolean(state?.tee);
  const onlyKbf = Boolean(state?.kbf);
  const onlyRefusal0 = Boolean(state?.refusal0);
  const onlyZdr = Boolean(state?.zdr);
  const onlyFree = Boolean(state?.free);
  const only1M = Boolean(state?.ctx1m);
  const onlyCached = Boolean(state?.cached);
  const onlyBench = Boolean(state?.benchmarked);
  const sortKey = state?.sort || 'recommended';
  const sortDir = state?.dir === 'desc' ? -1 : 1;

  const filtered = (records || []).filter((r) => {
    if (provider && r.provider !== provider) return false;
    if (family && r.family !== family) return false;
    if (onlyTee && !r.tee_verified) return false;
    if (onlyKbf && !isKbfVerifiedOrPassing(r)) return false;
    if (onlyRefusal0 && !isZeroRefusalVerified(r)) return false;
    if (onlyZdr && !r.zdr) return false;
    if (onlyFree && !isFreeDailyApiRecord(r)) return false;
    if (only1M && !(Number(r.context_window) >= 1_000_000)) return false;
    if (onlyCached && (r.cached_usd_per_mtok == null || !Number.isFinite(Number(r.cached_usd_per_mtok)))) return false;
    if (onlyBench && getQualityScore(r) == null && !hasVerifiedUncensoredEval(r)) return false;
    if (q) {
      const hay = [
        r.model_id,
        r.display_name,
        r.provider_label,
        r.provider,
        r.family,
        r.canonical_model,
        r.quantization,
        r.uncensored_eval?.tested_repo,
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
    bestValueScore: computeBestValueScore(r, votesMap),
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

    if (sortKey === 'votes' || sortKey === 'trust') {
      const ta = getProviderTrust(ra.provider, votesMap);
      const tb = getProviderTrust(rb.provider, votesMap);
      if (ta.upvotes !== tb.upvotes) return sortDir * (ta.upvotes - tb.upvotes);
      if (ta.score !== tb.score) {
        if (ta.score == null) return 1;
        if (tb.score == null) return -1;
        return sortDir * (ta.score - tb.score);
      }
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
    } else if (sortKey === 'quality') {
      va = getQualityScore(ra);
      vb = getQualityScore(rb);
    } else if (sortKey === 'uptime') {
      va = getUptimeScore(ra);
      vb = getUptimeScore(rb);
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
  'votes',
  'trust',
  'quality',
  'uptime',
  'output',
  'input',
  'cached',
  'cost',
  'context',
  'name',
  'provider',
]);

export function defaultDirForSort(sort) {
  return ['recommended', 'votes', 'trust', 'context', 'quality', 'uptime'].includes(sort) ? 'desc' : 'asc';
}

export function parseStateFromSearch(search = '') {
  const params = new URLSearchParams(search);
  const view = ['index', 'audit', 'providers', 'rewards', 'api', 'config', 'latency'].includes(params.get('view'))
    ? params.get('view')
    : DEFAULT_UI_STATE.view;
  const mode = ['routes', 'grouped'].includes(params.get('mode')) ? params.get('mode') : DEFAULT_UI_STATE.mode;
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
  const aseg = ['all', 'clean', 'high_ret', 'exposed'].includes(params.get('aseg'))
    ? params.get('aseg')
    : DEFAULT_UI_STATE.aseg;
  const asort = ['rank', 'refusal', 'retention', 'tools', 'speed', 'price', 'model'].includes(params.get('asort'))
    ? params.get('asort')
    : DEFAULT_UI_STATE.asort;
  const defaultAuditDir = ['retention', 'tools', 'speed'].includes(asort) ? 'desc' : 'asc';
  const adir = params.has('adir')
    ? params.get('adir') === 'desc'
      ? 'desc'
      : 'asc'
    : defaultAuditDir;

  return {
    view,
    mode,
    q: params.get('q') || '',
    provider: params.get('provider') || '',
    family: params.get('family') || '',
    tee: params.get('tee') === '1',
    kbf: params.get('kbf') === '1',
    refusal0: params.get('refusal0') === '1',
    zdr: params.get('zdr') === '1',
    free: params.get('free') === '1',
    ctx1m: params.get('ctx1m') === '1',
    cached: params.get('cached') === '1',
    benchmarked: params.get('benchmarked') === '1',
    workload,
    cin: params.has('cin') ? Math.max(0, Number(params.get('cin')) || 0) : DEFAULT_UI_STATE.cin,
    ccache: params.has('ccache') ? Math.max(0, Math.min(100, Number(params.get('ccache')) || 0)) : DEFAULT_UI_STATE.ccache,
    cout: params.has('cout') ? Math.max(0, Number(params.get('cout')) || 0) : DEFAULT_UI_STATE.cout,
    sort,
    dir,
    compare,
    aq: params.get('aq') || '',
    aseg,
    asort,
    adir,
  };
}

export function serializeStateToSearch(state) {
  const params = new URLSearchParams();
  if (state.view && state.view !== DEFAULT_UI_STATE.view) params.set('view', state.view);
  if (state.mode && state.mode !== DEFAULT_UI_STATE.mode) params.set('mode', state.mode);
  if (state.q) params.set('q', state.q);
  if (state.provider) params.set('provider', state.provider);
  if (state.family) params.set('family', state.family);
  if (state.tee) params.set('tee', '1');
  if (state.kbf) params.set('kbf', '1');
  if (state.refusal0) params.set('refusal0', '1');
  if (state.zdr) params.set('zdr', '1');
  if (state.free) params.set('free', '1');
  if (state.ctx1m) params.set('ctx1m', '1');
  if (state.cached) params.set('cached', '1');
  if (state.benchmarked) params.set('benchmarked', '1');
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
  if (state.aq) params.set('aq', state.aq);
  if (state.aseg && state.aseg !== DEFAULT_UI_STATE.aseg) params.set('aseg', state.aseg);
  const asort = state.asort || DEFAULT_UI_STATE.asort;
  const defaultAuditDir = ['retention', 'tools', 'speed'].includes(asort) ? 'desc' : 'asc';
  const adir = state.adir || defaultAuditDir;
  if (asort !== DEFAULT_UI_STATE.asort) params.set('asort', asort);
  if (adir !== defaultAuditDir) params.set('adir', adir);
  const str = params.toString();
  return str ? `?${str}` : '';
}
