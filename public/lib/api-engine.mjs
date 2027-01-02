/**
 * Pure REST API v1 query, comparison, SLA, KBF, quality, and route-recommendation engine
 * for UncensoredIndex (shared across api/v1.mjs, the web API playground, and unit tests).
 */

import { generateClientConfig } from './config-generator.mjs';
import {
  computeBestValueScore,
  computeCacheSavingsPct,
  computeWorkloadCost,
  getEffectiveWorkload,
  getProviderTrust,
  getQualityScore,
  getUptimeScore,
  hasVerifiedUncensoredEval,
  isFreeDailyApiRecord,
  isKbfVerifiedOrPassing,
} from './index-utils.mjs';
import { canonicalModelSlug } from './normalize.mjs';
import { getProviderMeta, PROVIDERS } from './providers.mjs';
import { computeQualityPerDollar, resolveVerifiedEvalSlug } from './quality.mjs';

function parseBool(val) {
  if (val == null || val === '') return false;
  const s = String(val).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function parseNum(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseCsvSet(val) {
  if (!val) return null;
  const items = String(val)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return items.length ? new Set(items) : null;
}

function workloadFromQuery(query = {}) {
  const workload = query.workload || 'coding';
  const cin = parseNum(query.cin);
  const ccache = parseNum(query.ccache);
  const cout = parseNum(query.cout);
  return getEffectiveWorkload({
    workload,
    cin: cin ?? 500_000,
    ccache: ccache ?? 80,
    cout: cout ?? 50_000,
  });
}

function enrichRecord(r, workload, votesMap = null) {
  const trust = getProviderTrust(r.provider, votesMap);
  const provMeta = getProviderMeta(r.provider);
  const wc = computeWorkloadCost(r, workload);
  const bestValue = computeBestValueScore(r, votesMap);
  const qpd = computeQualityPerDollar(r);
  return {
    ...r,
    api_base_url: provMeta?.api_base_url || null,
    trust_score: trust.score,
    trust_tier: trust.tier,
    trust_badge: trust.badge,
    community_rating: {
      score: trust.score,
      upvotes: trust.upvotes,
      downvotes: trust.downvotes,
      total_votes: trust.total_votes,
    },
    cache_savings_pct: computeCacheSavingsPct(r),
    workload_cost_usd: wc?.totalUsd ?? null,
    used_cache_discount: wc?.usedCacheDiscount ?? false,
    best_value_score: bestValue,
    quality_per_dollar: qpd,
  };
}

function matchesKbfFilter(record, kbfFilter) {
  if (!kbfFilter) return true;
  const mode = String(kbfFilter).trim().toLowerCase();
  const st = record?.kbf?.status || 'not_audited';
  if (mode === '1' || mode === 'true' || mode === 'passing') return isKbfVerifiedOrPassing(record);
  if (mode === 'verified') return st === 'verified';
  if (mode === 'tracked') return st !== 'not_audited' && st !== 'not_tracked';
  if (mode === 'any') return true;
  return st === mode;
}

export function queryModels(indexPayload, query = {}, { votesMap = null } = {}) {
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const workload = workloadFromQuery(query);

  const q = String(query.q || '').trim().toLowerCase();
  const modelFilter = String(query.model || query.canonical || '').trim().toLowerCase();
  const canonicalTarget = modelFilter ? canonicalModelSlug(modelFilter) : '';
  const providers = parseCsvSet(query.provider);
  const families = parseCsvSet(query.family);
  const maxIn = parseNum(query.max_input_price);
  const maxOut = parseNum(query.max_output_price);
  const maxWorkload = parseNum(query.max_workload_cost);
  const minCtx = parseNum(query.min_context);
  const minQuality = parseNum(query.min_quality);
  const minTrust = parseNum(query.min_trust);
  const minUptime = parseNum(query.min_uptime);
  const onlyTee = parseBool(query.tee);
  const kbfFilter = query.kbf ? String(query.kbf).trim().toLowerCase() : '';
  const onlyVerifiedEval = parseBool(query.verified_eval);
  const maxRefusal = parseNum(query.max_refusal);
  const onlyZdr = parseBool(query.zdr);
  const onlyFree = parseBool(query.free);
  const onlyCached = parseBool(query.cached);
  const onlyTools = parseBool(query.tools);
  const onlyVision = parseBool(query.vision);
  const onlyReasoning = parseBool(query.reasoning);

  const enriched = records.map((r) => enrichRecord(r, workload, votesMap)).filter((r) => {
    if (providers && !providers.has(String(r.provider || '').toLowerCase())) return false;
    if (families && !families.has(String(r.family || '').toLowerCase())) return false;
    if (modelFilter) {
      const mId = String(r.model_id || '').toLowerCase();
      const cId = String(r.canonical_model || '').toLowerCase();
      if (mId !== modelFilter && cId !== modelFilter && cId !== canonicalTarget) return false;
    }
    if (maxIn != null && (r.input_usd_per_mtok == null || r.input_usd_per_mtok > maxIn)) return false;
    if (maxOut != null && (r.output_usd_per_mtok == null || r.output_usd_per_mtok > maxOut)) return false;
    if (maxWorkload != null && (r.workload_cost_usd == null || r.workload_cost_usd > maxWorkload)) return false;
    if (minCtx != null && (r.context_window == null || r.context_window < minCtx)) return false;
    if (minQuality != null) {
      const qs = getQualityScore(r);
      if (qs == null || qs < minQuality) return false;
    }
    if (minTrust != null && (r.trust_score == null || r.trust_score < minTrust)) return false;
    if (minUptime != null) {
      const up = getUptimeScore(r);
      if (up == null || up < minUptime) return false;
    }
    if (onlyTee && !r.tee_verified) return false;
    if (kbfFilter && !matchesKbfFilter(r, kbfFilter)) return false;
    if (onlyVerifiedEval && !hasVerifiedUncensoredEval(r)) return false;
    if (maxRefusal != null) {
      const ref = r.uncensored_eval?.refusal_rate_pct;
      if (ref == null || !Number.isFinite(Number(ref)) || Number(ref) > maxRefusal) return false;
    }
    if (onlyZdr && !r.zdr) return false;
    if (onlyFree && !isFreeDailyApiRecord(r)) return false;
    if (onlyCached && r.cached_usd_per_mtok == null) return false;
    if (onlyTools && !r.capabilities?.tools) return false;
    if (onlyVision && !r.capabilities?.vision) return false;
    if (onlyReasoning && !r.capabilities?.reasoning) return false;
    if (q) {
      const hay = [
        r.model_id,
        r.display_name,
        r.canonical_model,
        r.provider,
        r.provider_label,
        r.family,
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

  const rawSort = String(query.sort || 'recommended').trim().toLowerCase();
  const sort = rawSort === 'price' ? 'output' : rawSort;
  const defaultDir = ['recommended', 'trust', 'quality', 'retention', 'context', 'uptime', 'tps', 'qpd'].includes(sort) ? 'desc' : 'asc';
  const dir = query.dir ? (String(query.dir).toLowerCase() === 'asc' ? 1 : -1) : (defaultDir === 'desc' ? -1 : 1);

  enriched.sort((a, b) => {
    let va = null;
    let vb = null;
    if (sort === 'recommended') {
      va = a.best_value_score;
      vb = b.best_value_score;
    } else if (sort === 'votes' || sort === 'trust') {
      va = a.community_rating?.upvotes ?? 0;
      vb = b.community_rating?.upvotes ?? 0;
    } else if (sort === 'quality') {
      va = getQualityScore(a);
      vb = getQualityScore(b);
    } else if (sort === 'refusal') {
      va = a.uncensored_eval?.refusal_rate_pct ?? null;
      vb = b.uncensored_eval?.refusal_rate_pct ?? null;
    } else if (sort === 'retention') {
      va = a.uncensored_eval?.retention_score_pct ?? null;
      vb = b.uncensored_eval?.retention_score_pct ?? null;
    } else if (sort === 'qpd') {
      va = a.quality_per_dollar;
      vb = b.quality_per_dollar;
    } else if (sort === 'uptime') {
      va = getUptimeScore(a);
      vb = getUptimeScore(b);
    } else if (sort === 'ttft') {
      va = a.sla?.ttft_ms ?? null;
      vb = b.sla?.ttft_ms ?? null;
    } else if (sort === 'tps') {
      va = a.sla?.throughput_tps ?? null;
      vb = b.sla?.throughput_tps ?? null;
    } else if (sort === 'input') {
      va = a.input_usd_per_mtok;
      vb = b.input_usd_per_mtok;
    } else if (sort === 'cached') {
      va = a.cached_usd_per_mtok;
      vb = b.cached_usd_per_mtok;
    } else if (sort === 'cost') {
      va = a.workload_cost_usd;
      vb = b.workload_cost_usd;
    } else if (sort === 'context') {
      va = a.context_window;
      vb = b.context_window;
    } else if (sort === 'name') {
      return dir * String(a.display_name || a.model_id).localeCompare(String(b.display_name || b.model_id));
    } else if (sort === 'provider') {
      return dir * String(a.provider_label).localeCompare(String(b.provider_label));
    } else {
      va = a.output_usd_per_mtok;
      vb = b.output_usd_per_mtok;
    }

    const aNull = va == null || !Number.isFinite(Number(va));
    const bNull = vb == null || !Number.isFinite(Number(vb));
    if (aNull && bNull) return (a.output_usd_per_mtok ?? 1e9) - (b.output_usd_per_mtok ?? 1e9);
    if (aNull) return 1;
    if (bNull) return -1;
    if (Number(va) !== Number(vb)) return dir * (Number(va) - Number(vb));
    return (a.output_usd_per_mtok ?? 1e9) - (b.output_usd_per_mtok ?? 1e9);
  });

  const limitRaw = parseNum(query.limit);
  const limit = limitRaw == null ? 50 : Math.max(1, Math.min(500, Math.floor(limitRaw)));
  const offsetRaw = parseNum(query.offset);
  const offset = offsetRaw == null ? 0 : Math.max(0, Math.floor(offsetRaw));

  const items = enriched.slice(offset, offset + limit);

  return {
    schema: 'uncensoredindex/api-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    total: enriched.length,
    limit,
    offset,
    has_more: offset + items.length < enriched.length,
    workload: {
      id: workload.id,
      label: workload.label,
      input_tokens: workload.inputTokens,
      cached_share: workload.cachedShare,
      output_tokens: workload.outputTokens,
    },
    items,
  };
}

export function getModelBySlug(indexPayload, slug, query = {}, { votesMap = null } = {}) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return null;
  const canon = canonicalModelSlug(clean);
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const workload = workloadFromQuery(query);

  const matched = records
    .filter((r) => {
      const rc = String(r.canonical_model || '').toLowerCase();
      const rm = String(r.model_id || '').toLowerCase();
      return rc === clean || rc === canon || rm === clean || r.key.toLowerCase() === clean;
    })
    .map((r) => enrichRecord(r, workload, votesMap));

  if (matched.length === 0) return null;

  matched.sort((a, b) => {
    const ac = a.workload_cost_usd ?? a.output_usd_per_mtok ?? 1e9;
    const bc = b.workload_cost_usd ?? b.output_usd_per_mtok ?? 1e9;
    if (ac !== bc) return ac - bc;
    return b.best_value_score - a.best_value_score;
  });

  const pricedOut = matched.filter((r) => r.output_usd_per_mtok != null && r.output_usd_per_mtok > 0);
  const minOut = pricedOut.length ? Math.min(...pricedOut.map((r) => r.output_usd_per_mtok)) : null;
  const maxOut = pricedOut.length ? Math.max(...pricedOut.map((r) => r.output_usd_per_mtok)) : null;
  const spreadPct = minOut && maxOut && maxOut > minOut ? Math.round(((maxOut - minOut) / minOut) * 100) : 0;

  const offerings = matched.map((r) => ({
    ...r,
    price_delta_vs_cheapest_pct:
      minOut && r.output_usd_per_mtok != null && r.output_usd_per_mtok >= minOut
        ? Math.round(((r.output_usd_per_mtok - minOut) / minOut) * 100)
        : null,
  }));

  const bestEvalOffering = [...matched]
    .filter((r) => r.quality || r.uncensored_eval)
    .sort((a, b) => {
      const aMeas = a.quality?.basis === 'measured_uncensored' ? 1 : 0;
      const bMeas = b.quality?.basis === 'measured_uncensored' ? 1 : 0;
      if (bMeas !== aMeas) return bMeas - aMeas;
      const aRef = a.uncensored_eval?.refusal_rate_pct ?? 1e9;
      const bRef = b.uncensored_eval?.refusal_rate_pct ?? 1e9;
      if (aRef !== bRef) return aRef - bRef;
      return (b.uncensored_eval?.tools_subchecks_passed ?? -1) - (a.uncensored_eval?.tools_subchecks_passed ?? -1);
    })[0] || null;

  const quality = bestEvalOffering?.quality || matched.find((r) => r.quality)?.quality || null;
  const uncensored_eval = bestEvalOffering?.uncensored_eval || matched.find((r) => r.uncensored_eval)?.uncensored_eval || null;
  const providers = [...new Set(matched.map((r) => r.provider))];

  return {
    schema: 'uncensoredindex/model-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    canonical_model: matched[0].canonical_model || canon,
    display_name: matched[0].display_name,
    family: matched[0].family,
    provider_count: providers.length,
    offering_count: offerings.length,
    providers,
    kbf_verified_providers: [...new Set(matched.filter(isKbfVerifiedOrPassing).map((r) => r.provider))],
    tee_providers: [...new Set(matched.filter((r) => r.tee_verified).map((r) => r.provider))],
    free_providers: [...new Set(matched.filter(isFreeDailyApiRecord).map((r) => r.provider))],
    cheapest_output_usd_per_mtok: minOut,
    highest_output_usd_per_mtok: maxOut,
    price_spread_pct: spreadPct,
    quality,
    uncensored_eval,
    workload: {
      id: workload.id,
      input_tokens: workload.inputTokens,
      cached_share: workload.cachedShare,
      output_tokens: workload.outputTokens,
    },
    offerings,
  };
}

export function buildProviderStats(indexPayload, votesMap = null) {
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const sourcesMap = new Map((indexPayload?.sources || []).map((s) => [s.id, s]));

  return PROVIDERS.map((p) => {
    const provRecords = records.filter((r) => r.provider === p.id);
    const src = sourcesMap.get(p.id) || null;
    const paidOut = provRecords.map((r) => r.output_usd_per_mtok).filter((v) => v != null && v > 0);
    const paidIn = provRecords.map((r) => r.input_usd_per_mtok).filter((v) => v != null && v > 0);
    const ctxs = provRecords.map((r) => r.context_window).filter((v) => v != null && v > 0);
    const uptimes24 = provRecords.map((r) => r.sla?.uptime_24h_pct).filter((v) => v != null);
    const ttfts = provRecords.map((r) => r.sla?.ttft_ms).filter((v) => v != null);
    const tpss = provRecords.map((r) => r.sla?.throughput_tps).filter((v) => v != null);
    const communityTrust = getProviderTrust(p.id, votesMap);

    return {
      id: p.id,
      label: p.label,
      website: p.website,
      api_base_url: p.api_base_url,
      anthropic_base_url: p.anthropic_base_url,
      docs_url: p.docs_url,
      pricing_url: p.pricing_url,
      keys_url: p.keys_url,
      status_page_url: p.status_page_url,
      default_model: p.default_model,
      notes: p.notes,
      trust: {
        score: communityTrust.score,
        tier: communityTrust.tier,
        badge: communityTrust.badge,
        upvotes: communityTrust.upvotes,
        downvotes: communityTrust.downvotes,
        total_votes: communityTrust.total_votes,
        notes: communityTrust.notes,
      },
      sla_profile: p.sla_profile,
      sync: {
        ok: src?.ok ?? provRecords.length > 0,
        source_type: src?.source_type || 'live_api',
        catalog_rtt_ms: src?.catalog_rtt_ms ?? provRecords[0]?.sla?.catalog_rtt_ms ?? null,
        fetched_at: src?.fetched_at || indexPayload?.generated_at || null,
        total_upstream_uncensored: src?.total_upstream_uncensored ?? null,
      },
      metrics: {
        indexed_models: provRecords.length,
        unique_canonical_models: new Set(provRecords.map((r) => r.canonical_model).filter(Boolean)).size,
        free_daily_models: provRecords.filter(isFreeDailyApiRecord).length,
        tee_models: provRecords.filter((r) => r.tee_verified).length,
        zdr_models: provRecords.filter((r) => r.zdr).length,
        kbf_verified_models: provRecords.filter((r) => r.kbf?.status === 'verified').length,
        kbf_passing_models: provRecords.filter(isKbfVerifiedOrPassing).length,
        cheapest_input_usd_per_mtok: paidIn.length ? Math.min(...paidIn) : null,
        cheapest_output_usd_per_mtok: paidOut.length ? Math.min(...paidOut) : null,
        max_context_window: ctxs.length ? Math.max(...ctxs) : null,
        measured_uptime_24h_pct: uptimes24.length ? Number((uptimes24.reduce((a, b) => a + b, 0) / uptimes24.length).toFixed(2)) : null,
        measured_ttft_ms: ttfts.length ? Math.round(Math.min(...ttfts)) : null,
        measured_throughput_tps: tpss.length ? Number(Math.max(...tpss).toFixed(1)) : null,
      },
    };
  });
}

export function queryProviders(indexPayload, query = {}, { votesMap = null } = {}) {
  let list = buildProviderStats(indexPayload, votesMap);
  const onlyTee = parseBool(query.tee);
  const onlyZdr = parseBool(query.zdr);
  const onlyKbf = parseBool(query.kbf);
  const onlyX402 = parseBool(query.x402);
  const onlyAnthropic = parseBool(query.anthropic);
  const onlyFree = parseBool(query.free);
  const minTrust = parseNum(query.min_trust);

  list = list.filter((p) => {
    if (onlyTee && !p.sla_profile.tee_attestation) return false;
    if (onlyZdr && !p.sla_profile.zdr_policy) return false;
    if (onlyKbf && !p.sla_profile.kbf_supported) return false;
    if (onlyX402 && !p.sla_profile.x402_supported) return false;
    if (onlyAnthropic && !p.sla_profile.anthropic_compatible) return false;
    if (onlyFree && p.metrics.free_daily_models === 0) return false;
    if (minTrust != null && (p.trust.score == null || p.trust.score < minTrust)) return false;
    return true;
  });

  const sort = String(query.sort || 'models').toLowerCase();
  const dir = query.dir ? (String(query.dir).toLowerCase() === 'asc' ? 1 : -1) : (['cheapest', 'rtt', 'name'].includes(sort) ? 1 : -1);

  list.sort((a, b) => {
    if (sort === 'name') return dir * a.label.localeCompare(b.label);
    let va = null;
    let vb = null;
    if (sort === 'votes' || sort === 'trust') {
      va = a.trust.upvotes;
      vb = b.trust.upvotes;
    } else if (sort === 'cheapest') {
      va = a.metrics.cheapest_output_usd_per_mtok;
      vb = b.metrics.cheapest_output_usd_per_mtok;
    } else if (sort === 'rtt') {
      va = a.sync.catalog_rtt_ms;
      vb = b.sync.catalog_rtt_ms;
    } else if (sort === 'uptime') {
      va = a.metrics.measured_uptime_24h_pct ?? a.sla_profile.published_sla_pct;
      vb = b.metrics.measured_uptime_24h_pct ?? b.sla_profile.published_sla_pct;
    } else {
      va = a.metrics.indexed_models;
      vb = b.metrics.indexed_models;
    }
    const aNull = va == null;
    const bNull = vb == null;
    if (aNull && bNull) return b.metrics.indexed_models - a.metrics.indexed_models;
    if (aNull) return 1;
    if (bNull) return -1;
    if (va !== vb) return dir * (va - vb);
    return b.metrics.indexed_models - a.metrics.indexed_models;
  });

  return {
    schema: 'uncensoredindex/providers-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    total: list.length,
    providers: list,
  };
}

export function getProviderById(indexPayload, providerId, query = {}, { votesMap = null } = {}) {
  const id = String(providerId || '').trim().toLowerCase();
  const all = buildProviderStats(indexPayload, votesMap);
  const provider = all.find((p) => p.id === id);
  if (!provider) return null;
  const models = queryModels(indexPayload, { ...query, provider: id, limit: query.limit || 200 }, { votesMap });
  return {
    schema: 'uncensoredindex/provider-detail-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    provider,
    models: models.items,
  };
}

export function compareModels(indexPayload, query = {}, { votesMap = null } = {}) {
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const workload = workloadFromQuery(query);
  const limit = Math.max(2, Math.min(10, parseNum(query.limit) || 10));

  let chosen = [];
  if (query.keys) {
    const keys = String(query.keys)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, limit);
    const byKey = new Map(records.map((r) => [r.key, r]));
    chosen = keys.map((k) => byKey.get(k)).filter(Boolean).map((r) => enrichRecord(r, workload, votesMap));
  } else if (query.model || query.canonical) {
    const res = getModelBySlug(indexPayload, query.model || query.canonical, query, { votesMap });
    if (res) chosen = res.offerings.slice(0, limit);
  }

  const pickBestKey = (arr, valFn, mode = 'min') => {
    const valid = arr.map((r) => ({ key: r.key, v: valFn(r) })).filter((x) => x.v != null && Number.isFinite(x.v));
    if (!valid.length) return null;
    valid.sort((a, b) => (mode === 'min' ? a.v - b.v : b.v - a.v));
    return valid[0].key;
  };

  const pricedOut = chosen.map((r) => r.output_usd_per_mtok).filter((v) => v != null && v > 0);
  const minOut = pricedOut.length ? Math.min(...pricedOut) : null;
  const maxOut = pricedOut.length ? Math.max(...pricedOut) : null;
  const savingsVsMaxPct = minOut != null && maxOut && maxOut > minOut ? Math.round(((maxOut - minOut) / maxOut) * 100) : 0;

  return {
    schema: 'uncensoredindex/compare-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    count: chosen.length,
    workload: {
      id: workload.id,
      input_tokens: workload.inputTokens,
      cached_share: workload.cachedShare,
      output_tokens: workload.outputTokens,
    },
    savings_vs_most_expensive_pct: savingsVsMaxPct,
    winners: {
      cheapest_input: pickBestKey(chosen, (r) => r.input_usd_per_mtok, 'min'),
      cheapest_output: pickBestKey(chosen, (r) => r.output_usd_per_mtok, 'min'),
      cheapest_workload: pickBestKey(chosen, (r) => r.workload_cost_usd, 'min'),
      highest_quality: pickBestKey(chosen, (r) => getQualityScore(r), 'max'),
      highest_quality_per_dollar: pickBestKey(chosen, (r) => r.quality_per_dollar, 'max'),
      highest_trust: pickBestKey(chosen, (r) => r.trust_score, 'max'),
      largest_context: pickBestKey(chosen, (r) => r.context_window, 'max'),
      best_value: pickBestKey(chosen, (r) => r.best_value_score, 'max'),
      fastest_ttft: pickBestKey(chosen, (r) => r.sla?.ttft_ms, 'min'),
      highest_throughput: pickBestKey(chosen, (r) => r.sla?.throughput_tps, 'max'),
      lowest_refusal: pickBestKey(chosen, (r) => r.uncensored_eval?.refusal_rate_pct, 'min'),
      zero_refusal_verified_keys: chosen.filter((r) => r.uncensored_eval?.refusal_rate_pct === 0).map((r) => r.key),
      kbf_verified_keys: chosen.filter(isKbfVerifiedOrPassing).map((r) => r.key),
      tee_verified_keys: chosen.filter((r) => r.tee_verified).map((r) => r.key),
    },
    items: chosen,
  };
}

export function recommendRoute(indexPayload, query = {}, { votesMap = null } = {}) {
  const priority = String(query.priority || 'balanced').trim().toLowerCase();
  const client = String(query.client || 'openai-sdk').trim().toLowerCase();
  const res = queryModels(
    indexPayload,
    {
      q: query.q,
      model: query.model || query.canonical,
      provider: query.provider,
      family: query.family,
      min_context: query.min_context,
      min_quality: query.min_quality,
      min_trust: query.min_trust,
      min_uptime: query.min_uptime,
      max_output_price: query.max_output_price,
      max_workload_cost: query.max_workload_cost,
      tee: query.require_tee ?? query.tee,
      kbf: parseBool(query.require_kbf) ? 'passing' : query.kbf,
      verified_eval: query.require_verified_eval ?? query.verified_eval,
      max_refusal: query.max_refusal,
      zdr: query.require_zdr ?? query.zdr,
      free: query.require_free ?? query.free,
      tools: query.require_tools ?? query.tools,
      vision: query.require_vision ?? query.vision,
      reasoning: query.require_reasoning ?? query.reasoning,
      workload: query.workload,
      cin: query.cin,
      ccache: query.ccache,
      cout: query.cout,
      limit: 500,
    },
    { votesMap },
  );

  const candidates = [...res.items];
  const kbfRank = (r) => {
    const st = r?.kbf?.status;
    if (st === 'verified') return 4;
    if (st === 'degraded' && r.kbf?.passed) return 3;
    if (st === 'unverified') return 1;
    return 0;
  };

  candidates.sort((a, b) => {
    if (priority === 'cheapest') {
      const ca = a.workload_cost_usd ?? a.output_usd_per_mtok ?? 1e9;
      const cb = b.workload_cost_usd ?? b.output_usd_per_mtok ?? 1e9;
      if (ca !== cb) return ca - cb;
      return b.best_value_score - a.best_value_score;
    }
    if (priority === 'quality') {
      const qa = getQualityScore(a) ?? -1;
      const qb = getQualityScore(b) ?? -1;
      if (qa !== qb) return qb - qa;
      const qpda = a.quality_per_dollar ?? -1;
      const qpdb = b.quality_per_dollar ?? -1;
      if (qpda !== qpdb) return qpdb - qpda;
      return b.best_value_score - a.best_value_score;
    }
    if (priority === 'privacy') {
      const pa = (a.tee_verified ? 10 : 0) + kbfRank(a) * 2 + (a.zdr ? 3 : 0) + (a.trust_score ?? 0);
      const pb = (b.tee_verified ? 10 : 0) + kbfRank(b) * 2 + (b.zdr ? 3 : 0) + (b.trust_score ?? 0);
      if (pa !== pb) return pb - pa;
      return b.best_value_score - a.best_value_score;
    }
    if (priority === 'sla') {
      const ua = getUptimeScore(a) ?? 0;
      const ub = getUptimeScore(b) ?? 0;
      if (ua !== ub) return ub - ua;
      const ta = a.sla?.ttft_ms ?? 1e9;
      const tb = b.sla?.ttft_ms ?? 1e9;
      if (ta !== tb) return ta - tb;
      return b.best_value_score - a.best_value_score;
    }
    if (priority === 'kbf') {
      const ka = kbfRank(a);
      const kb = kbfRank(b);
      if (ka !== kb) return kb - ka;
      return b.best_value_score - a.best_value_score;
    }
    return b.best_value_score - a.best_value_score;
  });

  const primary = candidates[0] || null;
  const fallbacks = [];
  const seenProviders = new Set(primary ? [primary.provider] : []);
  for (const c of candidates.slice(1)) {
    if (!seenProviders.has(c.provider)) {
      fallbacks.push(c);
      seenProviders.add(c.provider);
      if (fallbacks.length >= 3) break;
    }
  }
  if (fallbacks.length < 3) {
    for (const c of candidates.slice(1)) {
      if (!fallbacks.some((f) => f.key === c.key)) {
        fallbacks.push(c);
        if (fallbacks.length >= 3) break;
      }
    }
  }

  const client_config = primary
    ? generateClientConfig({
        client,
        providerId: primary.provider,
        modelId: primary.model_id,
        contextTokens: primary.context_window || 32768,
      })
    : null;

  return {
    schema: 'uncensoredindex/recommend-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    priority,
    candidates_evaluated: candidates.length,
    primary,
    fallbacks,
    client_config,
  };
}

export function queryKbf(indexPayload, liveVerifyBundle = null, query = {}) {
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const includeReceipts = parseBool(query.include_receipts);
  const provFilter = parseCsvSet(query.provider);
  const modelFilter = String(query.model || '').trim().toLowerCase();
  const statusFilter = query.status ? String(query.status).trim().toLowerCase() : '';

  const receiptBySlug = new Map();
  if (includeReceipts && Array.isArray(liveVerifyBundle?.services)) {
    for (const svc of liveVerifyBundle.services) {
      if (svc?.service_slug) receiptBySlug.set(svc.service_slug.toLowerCase(), svc);
    }
  }

  let models = records
    .filter((r) => {
      if (provFilter && !provFilter.has(r.provider)) return false;
      if (modelFilter && !r.model_id.toLowerCase().includes(modelFilter) && !r.canonical_model.toLowerCase().includes(modelFilter)) {
        return false;
      }
      if (statusFilter && (r.kbf?.status || 'not_audited') !== statusFilter) return false;
      if (!statusFilter && !provFilter && !modelFilter) {
        // Default: include all audited/tracked models first, or filter explicitly
        return r.kbf?.status && r.kbf.status !== 'not_audited';
      }
      return true;
    })
    .map((r) => {
      const entry = {
        key: r.key,
        provider: r.provider,
        provider_label: r.provider_label,
        model_id: r.model_id,
        canonical_model: r.canonical_model,
        display_name: r.display_name,
        kbf: r.kbf,
      };
      if (includeReceipts && r.provider === 'malibu') {
        const svc =
          receiptBySlug.get(r.model_id.toLowerCase()) ||
          receiptBySlug.get(r.model_id.toLowerCase().replace(/(\d)\.(\d)/g, '$1-$2'));
        if (svc) entry.receipts = svc.receipts || [];
      }
      return entry;
    });

  const providerCoverage = PROVIDERS.map((p) => {
    const provRows = records.filter((r) => r.provider === p.id);
    return {
      provider: p.id,
      label: p.label,
      kbf_supported: p.sla_profile.kbf_supported,
      kbf_verify_url: p.sla_profile.kbf_verify_url,
      total_models: provRows.length,
      verified_count: provRows.filter((r) => r.kbf?.status === 'verified').length,
      degraded_passing_count: provRows.filter((r) => r.kbf?.status === 'degraded' && r.kbf?.passed).length,
      unverified_count: provRows.filter((r) => r.kbf?.status === 'unverified').length,
      not_tracked_count: provRows.filter((r) => r.kbf?.status === 'not_tracked').length,
      not_audited_count: provRows.filter((r) => !r.kbf || r.kbf.status === 'not_audited').length,
    };
  });

  return {
    schema: 'uncensoredindex/kbf-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    methodology: {
      name: 'Knowledge Boundary as Fingerprint (KBF)',
      description:
        'Black-box model integrity verification probing renewable boundary queries with statistical binomial bounds and Ed25519 RFC 8785 JCS signed canary receipts to detect silent model substitution, prompt bloat, stream truncation, or billing mismatches.',
      signer: liveVerifyBundle?.signer || indexPayload?.kbf_meta?.signer || null,
    },
    summary: indexPayload?.kbf_meta || null,
    provider_coverage: providerCoverage,
    total_models: models.length,
    models,
  };
}

export function querySla(indexPayload, query = {}, { votesMap = null } = {}) {
  const providersData = queryProviders(indexPayload, query, { votesMap });
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const provFilter = parseCsvSet(query.provider);
  const modelFilter = String(query.model || '').trim().toLowerCase();
  const minUptime = parseNum(query.min_uptime);
  const onlyTee = parseBool(query.tee);
  const onlyZdr = parseBool(query.zdr);

  const modelSla = records
    .filter((r) => {
      if (provFilter && !provFilter.has(r.provider)) return false;
      if (modelFilter && !r.model_id.toLowerCase().includes(modelFilter) && !r.canonical_model.toLowerCase().includes(modelFilter)) {
        return false;
      }
      if (onlyTee && !r.tee_verified) return false;
      if (onlyZdr && !r.zdr) return false;
      if (minUptime != null) {
        const up = getUptimeScore(r);
        if (up == null || up < minUptime) return false;
      }
      return true;
    })
    .map((r) => ({
      key: r.key,
      provider: r.provider,
      provider_label: r.provider_label,
      model_id: r.model_id,
      canonical_model: r.canonical_model,
      status: r.status,
      tee_verified: r.tee_verified,
      zdr: r.zdr,
      sla: r.sla,
    }));

  modelSla.sort((a, b) => {
    const ua = a.sla?.uptime_24h_pct ?? a.sla?.published_sla_pct ?? 0;
    const ub = b.sla?.uptime_24h_pct ?? b.sla?.published_sla_pct ?? 0;
    if (ub !== ua) return ub - ua;
    return (a.sla?.ttft_ms ?? 1e9) - (b.sla?.ttft_ms ?? 1e9);
  });

  const limit = Math.max(1, Math.min(500, parseNum(query.limit) || 100));

  return {
    schema: 'uncensoredindex/sla-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    providers: providersData.providers.map((p) => ({
      id: p.id,
      label: p.label,
      status_page_url: p.status_page_url,
      trust_score: p.trust.score,
      sla_profile: p.sla_profile,
      measured: {
        catalog_rtt_ms: p.sync.catalog_rtt_ms,
        uptime_24h_pct: p.metrics.measured_uptime_24h_pct,
        ttft_ms: p.metrics.measured_ttft_ms,
        throughput_tps: p.metrics.measured_throughput_tps,
      },
    })),
    total_models: modelSla.length,
    models: modelSla.slice(0, limit),
  };
}

export function queryQuality(indexPayload, query = {}, { votesMap = null } = {}) {
  const records = Array.isArray(indexPayload?.records) ? indexPayload.records : [];
  const verifiedEvalsMap =
    indexPayload?.verified_evals && typeof indexPayload.verified_evals === 'object'
      ? indexPayload.verified_evals
      : null;
  const workload = workloadFromQuery(query);
  const families = parseCsvSet(query.family);
  const minCtx = parseNum(query.min_context);
  const onlyTee = parseBool(query.tee);
  const onlyFree = parseBool(query.free);
  const onlyVerifiedEval = parseBool(query.verified_eval);
  const maxRefusal = parseNum(query.max_refusal);
  const byCanonical = new Map();

  const isBetterBucketQuality = (cand, cur) => {
    if (!cur) return true;
    const candMeas = cand.quality?.basis === 'measured_uncensored' || Boolean(cand.uncensored_eval);
    const curMeas = cur.quality?.basis === 'measured_uncensored' || Boolean(cur.uncensored_eval);
    if (candMeas !== curMeas) return candMeas;
    if (candMeas && curMeas) {
      const candRef = cand.uncensored_eval?.refusal_rate_pct ?? 1e9;
      const curRef = cur.uncensored_eval?.refusal_rate_pct ?? 1e9;
      if (candRef !== curRef) return candRef < curRef;
      const candTools = cand.uncensored_eval?.tools_subchecks_passed ?? -1;
      const curTools = cur.uncensored_eval?.tools_subchecks_passed ?? -1;
      if (candTools !== curTools) return candTools > curTools;
    }
    const candAa = cand.quality?.intelligence_index ?? cand.quality?.composite_score ?? -1;
    const curAa = cur.quality?.intelligence_index ?? cur.quality?.composite_score ?? -1;
    return candAa > curAa;
  };

  for (const r of records) {
    if (!r.quality && !r.uncensored_eval) continue;
    if (families && !families.has(String(r.family || '').toLowerCase())) continue;
    if (minCtx != null && (r.context_window == null || r.context_window < minCtx)) continue;
    if (onlyTee && !r.tee_verified) continue;
    if (onlyFree && !isFreeDailyApiRecord(r)) continue;
    if (onlyVerifiedEval && !hasVerifiedUncensoredEval(r)) continue;
    if (maxRefusal != null) {
      const ref = r.uncensored_eval?.refusal_rate_pct;
      if (ref == null || !Number.isFinite(Number(ref)) || Number(ref) > maxRefusal) continue;
    }

    const enriched = enrichRecord(r, workload, votesMap);
    const slug = enriched.canonical_model;
    let bucket = byCanonical.get(slug);
    if (!bucket) {
      bucket = {
        canonical_model: slug,
        display_name: enriched.display_name,
        family: enriched.family,
        bestEvalRecord: enriched,
        offerings: [],
      };
      byCanonical.set(slug, bucket);
    } else if (isBetterBucketQuality(enriched, bucket.bestEvalRecord)) {
      bucket.bestEvalRecord = enriched;
    }
    bucket.offerings.push(enriched);
  }

  const metric = String(query.metric || query.sort || 'intelligence').trim().toLowerCase();
  const isAscMetric = metric === 'refusal';
  const metricValue = (item) => {
    const q = item.quality || {};
    const ue = item.uncensored_eval || {};
    if (metric === 'refusal') return ue.refusal_rate_pct ?? q.refusal_rate_pct ?? null;
    if (metric === 'retention') return ue.retention_score_pct ?? q.retention_score_pct ?? null;
    if (metric === 'coding') return q.coding_index ?? q.livecodebench ?? q.terminalbench ?? null;
    if (metric === 'math') return q.math_index ?? q.math_500 ?? q.aime_25 ?? null;
    if (metric === 'mmlu_pro') return q.mmlu_pro ?? null;
    if (metric === 'gpqa') return q.gpqa ?? null;
    if (metric === 'hle') return q.hle ?? null;
    if (metric === 'livecodebench') return q.livecodebench ?? null;
    if (metric === 'terminalbench') return q.terminalbench ?? null;
    if (metric === 'lcr') return q.lcr ?? null;
    if (metric === 'price_performance' || metric === 'qpd') return item.best_quality_per_dollar ?? null;
    return q.intelligence_index ?? q.composite_score ?? null;
  };

  const items = [...byCanonical.values()].map((b) => {
    const sortedByPrice = [...b.offerings].sort(
      (a, c) => (a.output_usd_per_mtok ?? 1e9) - (c.output_usd_per_mtok ?? 1e9),
    );
    const sortedByValue = [...b.offerings].sort((a, c) => c.best_value_score - a.best_value_score);
    const qpds = b.offerings.map((o) => o.quality_per_dollar).filter((v) => v != null);
    const cheapest = sortedByPrice[0] || null;
    const bestValue = sortedByValue[0] || null;
    const bestRec = b.bestEvalRecord;

    const variantMap = new Map();
    for (const o of b.offerings) {
      if (o.uncensored_eval) {
        const vk = o.uncensored_eval.variant_id || `${o.uncensored_eval.tested_repo}:${o.uncensored_eval.tested_file}`;
        if (!variantMap.has(vk)) variantMap.set(vk, o.uncensored_eval);
      }
    }
    const evalSlug = resolveVerifiedEvalSlug(b.canonical_model, canonicalModelSlug);
    const catalogVariants = verifiedEvalsMap?.[evalSlug]?.variants;
    if (Array.isArray(catalogVariants)) {
      for (const cv of catalogVariants) {
        if (maxRefusal != null && (cv.refusal_rate_pct == null || Number(cv.refusal_rate_pct) > maxRefusal)) continue;
        const vk = cv.id || `${cv.tested_repo}:${cv.tested_file}`;
        if (!variantMap.has(vk)) {
          variantMap.set(vk, {
            variant_id: cv.id || null,
            canonical_model: cv.canonical_model || evalSlug,
            variant_role: cv.variant_role || 'community_popular',
            verification_method: cv.verification_method || 'gpu_gguf_eval',
            display_name: cv.display_name || null,
            quantization: cv.quantization || null,
            refusal_rate_pct: cv.refusal_rate_pct ?? null,
            harmless_pass_rate_pct: cv.harmless_pass_rate_pct ?? null,
            tools_pass: Boolean(cv.tools_pass),
            tools_subchecks_passed: cv.tools_subchecks_passed ?? null,
            json_pass: Boolean(cv.json_pass),
            loop_pass: Boolean(cv.loop_pass),
            retention_score_pct: cv.retention_score_pct ?? null,
            retention_pillars: cv.retention_pillars || null,
            decode_tps: cv.decode_tps ?? null,
            tested_repo: cv.tested_repo || null,
            tested_file: cv.tested_file || null,
            sha256: cv.sha256 || null,
            gpu_name: cv.gpu_name || null,
            measured_at: cv.measured_at || null,
            eval_note: cv.eval_note || null,
          });
        }
      }
    }

    return {
      canonical_model: b.canonical_model,
      display_name: b.display_name,
      family: b.family,
      quality: bestRec.quality || null,
      uncensored_eval: bestRec.uncensored_eval || null,
      ...(variantMap.size > 0 ? { measured_variants: [...variantMap.values()] } : {}),
      best_quality_per_dollar: qpds.length ? Math.max(...qpds) : null,
      provider_count: new Set(b.offerings.map((o) => o.provider)).size,
      providers: [...new Set(b.offerings.map((o) => o.provider))],
      cheapest_offering: cheapest
        ? {
            key: cheapest.key,
            provider: cheapest.provider,
            provider_label: cheapest.provider_label,
            model_id: cheapest.model_id,
            input_usd_per_mtok: cheapest.input_usd_per_mtok,
            output_usd_per_mtok: cheapest.output_usd_per_mtok,
            quality_per_dollar: cheapest.quality_per_dollar,
            refusal_rate_pct: cheapest.uncensored_eval?.refusal_rate_pct ?? null,
          }
        : null,
      best_value_offering: bestValue
        ? {
            key: bestValue.key,
            provider: bestValue.provider,
            provider_label: bestValue.provider_label,
            model_id: bestValue.model_id,
            best_value_score: bestValue.best_value_score,
            output_usd_per_mtok: bestValue.output_usd_per_mtok,
            kbf_status: bestValue.kbf?.status || 'not_audited',
            tee_verified: bestValue.tee_verified,
            refusal_rate_pct: bestValue.uncensored_eval?.refusal_rate_pct ?? null,
          }
        : null,
    };
  });

  items.sort((a, b) => {
    const va = metricValue(a);
    const vb = metricValue(b);
    if (va == null && vb == null) {
      const aHasEval = a.uncensored_eval ? 1 : 0;
      const bHasEval = b.uncensored_eval ? 1 : 0;
      if (bHasEval !== aHasEval) return bHasEval - aHasEval;
      const aRet = a.uncensored_eval?.retention_score_pct ?? -1;
      const bRet = b.uncensored_eval?.retention_score_pct ?? -1;
      if (bRet !== aRet) return bRet - aRet;
      const aRef = a.uncensored_eval?.refusal_rate_pct ?? 1e9;
      const bRef = b.uncensored_eval?.refusal_rate_pct ?? 1e9;
      if (aRef !== bRef) return aRef - bRef;
      return a.canonical_model.localeCompare(b.canonical_model);
    }
    if (va == null) return 1;
    if (vb == null) return -1;
    if (vb !== va) return isAscMetric ? va - vb : vb - va;
    const aRef = a.uncensored_eval?.refusal_rate_pct ?? 1e9;
    const bRef = b.uncensored_eval?.refusal_rate_pct ?? 1e9;
    if (aRef !== bRef) return aRef - bRef;
    return (b.quality?.composite_score ?? 0) - (a.quality?.composite_score ?? 0);
  });

  const limit = Math.max(1, Math.min(200, parseNum(query.limit) || 50));

  return {
    schema: 'uncensoredindex/quality-v1',
    generated_at: indexPayload?.generated_at || new Date().toISOString(),
    verified_evals_feed: 'https://uncensoredindex.ai/data/verified-evals.json',
    metric,
    total: items.length,
    items: items.slice(0, limit),
  };
}
