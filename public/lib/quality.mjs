/**
 * Pure quality benchmark extraction, base-model matching, and price-performance helpers.
 * Uses public Artificial Analysis / benchmark fields from upstream feeds (e.g. Routeway)
 * and clearly labels base_model vs direct benchmark provenance.
 */

function toNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

export function baseModelCandidates(slug = '') {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return [];
  const candidates = [clean];
  const push = (val) => {
    if (val && !candidates.includes(val)) candidates.push(val);
  };

  // Strip trailing dates and variant tags
  const strippedDate = clean.replace(/-(?:\d{4}|fast|turbo|exp|preview|instruct|chat|it|rp|apex|gembrain|sdft|uncensored|abliterated|heretic|roleplay|think|thinking|v\d+(?:\.\d+)?)+$/g, '');
  push(strippedDate);

  const strippedBase = clean.replace(/-\d{4}(?:-[a-z0-9]+)*$/g, '');
  push(strippedBase);

  const strippedVariant = strippedBase.replace(/-(?:fast|turbo|exp|preview|instruct|chat|it|rp|apex|gembrain|sdft|v\d+(?:\.\d+)?)+$/g, '');
  push(strippedVariant);

  // Progressively trim trailing hyphenated custom tune suffixes, but never drop parameter-size or distilled-base markers (e.g. 9b, qwen3.5)
  const parts = clean.split('-');
  for (let i = parts.length - 1; i >= 2; i -= 1) {
    const dropped = parts.slice(i).join('-');
    if (/\b\d+(?:\.\d+)?[bm]\b|qwen|llama|gemma|mistral|deepseek/i.test(dropped)) {
      break;
    }
    const prefix = parts.slice(0, i).join('-');
    if (/(?:b|flash|pro|mini|max|plus|nano|ultra|\d+\.\d+)$/i.test(prefix)) {
      push(prefix);
    }
  }

  return candidates;
}

function computeCompositeScore(b) {
  if (!b) return null;
  if (b.intelligence_index != null && b.intelligence_index > 0) {
    return Number(Math.min(100, b.intelligence_index).toFixed(2));
  }
  const fracMetrics = [
    b.mmlu_pro,
    b.gpqa,
    b.hle,
    b.livecodebench,
    b.scicode,
    b.math_500,
    b.aime_25,
    b.lcr,
    b.terminalbench,
    b.ifbench,
  ].filter((v) => v != null && Number.isFinite(v));
  if (fracMetrics.length > 0) {
    const avg = fracMetrics.reduce((acc, v) => acc + (v <= 1 ? v * 100 : v), 0) / fracMetrics.length;
    return Number(Math.min(100, avg).toFixed(2));
  }
  return null;
}

function isBetterEntry(next, prev) {
  if (!prev) return true;
  const nextHasAa = next.intelligence_index != null;
  const prevHasAa = prev.intelligence_index != null;
  if (nextHasAa !== prevHasAa) return nextHasAa;
  const nextCount = Object.values(next).filter((v) => v != null).length;
  const prevCount = Object.values(prev).filter((v) => v != null).length;
  return nextCount > prevCount;
}

export function extractBenchmarksFromRouteway(payload, canonicalFn) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const bySlug = {};

  for (const m of list) {
    if (!m || !m.benchmarks || typeof m.benchmarks !== 'object') continue;
    const b = m.benchmarks;
    const extracted = {
      intelligence_index: toNum(b.artificial_analysis_intelligence_index),
      coding_index: toNum(b.artificial_analysis_coding_index),
      math_index: toNum(b.artificial_analysis_math_index),
      mmlu_pro: toNum(b.mmlu_pro),
      gpqa: toNum(b.gpqa),
      hle: toNum(b.hle),
      livecodebench: toNum(b.livecodebench),
      scicode: toNum(b.scicode),
      math_500: toNum(b.math_500),
      aime_25: toNum(b.aime_25 ?? b.aime),
      ifbench: toNum(b.ifbench),
      lcr: toNum(b.lcr),
      terminalbench: toNum(b.terminalbench_v4_0 ?? b.terminalbench_v2_1 ?? b.terminalbench_hard),
      tau2: toNum(b.tau2),
    };

    const hasAny = Object.values(extracted).some((v) => v != null);
    if (!hasAny) continue;

    const composite_score = computeCompositeScore(extracted);
    const canon = canonicalFn ? canonicalFn(m.id) : String(m.id || '').toLowerCase();
    const entry = {
      ...extracted,
      composite_score,
      matched_model: m.id,
      source: 'routeway/artificial-analysis',
    };

    for (const candidate of baseModelCandidates(canon)) {
      const existing = bySlug[candidate];
      if (!existing || (candidate === canon && isBetterEntry(entry, existing)) || isBetterEntry(entry, existing)) {
        bySlug[candidate] = entry;
      }
    }
  }

  return bySlug;
}

export function matchQualityForRecord(record, benchmarkMap = {}, canonicalFn = null) {
  if (!record) return null;
  const slug = record.canonical_model || (canonicalFn ? canonicalFn(record.model_id) : '');
  const candidates = baseModelCandidates(slug);

  for (const cand of candidates) {
    const hit = benchmarkMap?.[cand];
    if (hit) {
      const rawId = String(record.model_id || '').toLowerCase().split('/').pop();
      const hitId = String(hit.matched_model || '').toLowerCase().split('/').pop();
      const isDirect = rawId === hitId;
      return {
        ...hit,
        basis: isDirect ? 'direct' : 'base_model',
        note: isDirect
          ? 'Measured directly on this model identifier.'
          : `Inherited from base open-weight checkpoint (${hit.matched_model}); abliteration or fine-tuning may affect edge behavior.`,
      };
    }
  }

  if (record.quality?.mmlu_pro != null || record.quality?.mmlu != null) {
    return record.quality;
  }

  return null;
}

export function computeQualityPerDollar(record) {
  const score = record?.quality?.intelligence_index ?? record?.quality?.composite_score;
  if (score == null || !Number.isFinite(Number(score)) || Number(score) <= 0) return null;

  const hasIn = record.input_usd_per_mtok != null && Number.isFinite(Number(record.input_usd_per_mtok));
  const hasOut = record.output_usd_per_mtok != null && Number.isFinite(Number(record.output_usd_per_mtok));
  if (!hasIn && !hasOut) return null;

  const inp = hasIn ? Number(record.input_usd_per_mtok) : Number(record.output_usd_per_mtok);
  const out = hasOut ? Number(record.output_usd_per_mtok) : inp;
  const blended = (inp * 3 + out) / 4;
  return Number((Number(score) / Math.max(0.05, blended)).toFixed(2));
}

export function attachQualityToRecords(records, benchmarkMap = {}, canonicalFn = null) {
  if (!Array.isArray(records)) return [];
  return records.map((r) => {
    const matched = matchQualityForRecord(r, benchmarkMap, canonicalFn);
    if (!matched) return r;
    return {
      ...r,
      quality: matched,
    };
  });
}
