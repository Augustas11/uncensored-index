/**
 * Pure quality benchmark extraction, base-model matching, variant-aware post-abliteration
 * GPU verification matching, and price-performance helpers.
 * Uses public Artificial Analysis / benchmark fields from upstream feeds (e.g. Routeway)
 * alongside measured CUDA llama.cpp GGUF verification records (verified-evals.json).
 */

function toNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

export const VERIFIED_EVAL_SLUG_ALIASES = Object.freeze({
  'mytho-max-l2-13b': 'mythomax-l2-13b',
  'llama-3.3-70b': 'llama-3.3-70b-instruct',
  'nemotron-labs-cascade-3-30b-a3b': 'nemotron-cascade-3-30b-a3b',
  'cascade-3-30b-a3b': 'nemotron-cascade-3-30b-a3b',
  'deepseek-r1-distill-qwen-32b': 'deepseek-r1-distill-qwen32b',
  'deepseek-r1-distill-llama70b': 'deepseek-r1-distill-llama-70b',
});

const LINEAGE_TAG_WEIGHTS = Object.freeze([
  ['openuncensored', 5],
  ['synthetic0x', 5],
  ['boldingbuilds', 5],
  ['davidau', 5],
  ['atomicchat', 4],
  ['thaurock', 4],
  ['ilya626', 4],
  ['mradermacher', 4],
  ['liconstudio', 4],
  ['llmfan46', 4],
  ['bartowski', 4],
  ['thedrummer', 4],
  ['thebloke', 4],
  ['huihui', 4],
  ['heretic', 4],
  ['lorablated', 3],
  ['dealign', 3],
  ['abliterated', 2],
]);

function stripRouteHostSuffix(slug = '') {
  return String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/:[a-z0-9_-]+$/i, '');
}

export function resolveVerifiedEvalSlug(recordOrSlug, canonicalFn = null) {
  const raw =
    typeof recordOrSlug === 'string'
      ? recordOrSlug
      : recordOrSlug?.canonical_model || (canonicalFn ? canonicalFn(recordOrSlug?.model_id) : recordOrSlug?.model_id || '');
  let clean = stripRouteHostSuffix(raw);
  if (!clean) return '';
  if (/\s/.test(clean)) {
    const hyphenated = clean.replace(/[()]/g, ' ').trim().replace(/\s+/g, '-');
    clean = canonicalFn ? stripRouteHostSuffix(canonicalFn(hyphenated)) : hyphenated;
  }
  return VERIFIED_EVAL_SLUG_ALIASES[clean] || clean;
}

export function normalizeVerifiedEvalsMap(verifiedEvals) {
  if (!verifiedEvals || typeof verifiedEvals !== 'object') return null;
  if (verifiedEvals.schema === 'uncensoredindex/measured-evals-v1' && verifiedEvals.models && typeof verifiedEvals.models === 'object') {
    return verifiedEvals.models;
  }
  if (verifiedEvals.models && typeof verifiedEvals.models === 'object' && !verifiedEvals.records) {
    return verifiedEvals.models;
  }
  if (!verifiedEvals.schema && !verifiedEvals.records) {
    return verifiedEvals;
  }
  return null;
}

export function baseModelCandidates(slug = '') {
  const clean = stripRouteHostSuffix(slug);
  if (!clean) return [];
  const candidates = [clean];
  const push = (val) => {
    if (val && !candidates.includes(val)) candidates.push(val);
  };

  if (VERIFIED_EVAL_SLUG_ALIASES[clean]) {
    push(VERIFIED_EVAL_SLUG_ALIASES[clean]);
  }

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

export function selectVerifiedVariantForRecord(record, modelEvalEntry) {
  if (!record || !modelEvalEntry) return null;
  const variants = Array.isArray(modelEvalEntry.variants) && modelEvalEntry.variants.length
    ? modelEvalEntry.variants
    : modelEvalEntry.primary
      ? [modelEvalEntry.primary]
      : [];
  if (variants.length === 0) return null;

  const prov = String(record.provider || '').trim().toLowerCase();
  const hfId = String(record.provenance?.hugging_face_id || record.provenance?.weights || '').trim().toLowerCase();
  const rawModelId = String(record.model_id || '').trim().toLowerCase();
  const hay = [
    rawModelId,
    record.display_name,
    hfId,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // 1. Direct Hugging Face repo match (e.g. malibu-tech/*, synthetic0x/*, huihui-ai/*, OpenUncensored/*)
  for (const v of variants) {
    const repo = String(v.tested_repo || '').trim().toLowerCase();
    if (!repo) continue;
    const repoBase = repo.replace(/-gguf$/i, '');
    if (
      (hfId && (hfId === repo || hfId === repoBase)) ||
      rawModelId === repo ||
      rawModelId === repoBase
    ) {
      return { variant: v, matchBasis: 'exact_checkpoint' };
    }
  }

  // 2. Malibu routes match malibu_verified variants when present
  if (prov === 'malibu' || hay.includes('malibu-tech/')) {
    const malibuVar = variants.find((v) => v.variant_role === 'malibu_verified');
    if (malibuVar) {
      return { variant: malibuVar, matchBasis: 'provider_verified' };
    }
  }

  // 3. Non-Malibu routes match community_popular variants by lineage/method tags (heretic, huihui, bartowski, etc.)
  const communityVariants = variants.filter((v) => v.variant_role !== 'malibu_verified');
  if (prov !== 'malibu' && communityVariants.length > 0) {
    let bestVariant = communityVariants[0];
    let bestScore = 0;

    for (const v of communityVariants) {
      const vHay = [v.tested_repo, v.tested_file, v.id, v.display_name]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      let score = 0;
      for (const [tag, weight] of LINEAGE_TAG_WEIGHTS) {
        if (hay.includes(tag) && vHay.includes(tag)) {
          score += weight;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestVariant = v;
      }
    }

    return {
      variant: bestVariant,
      matchBasis: bestScore > 0 ? 'lineage_matched' : 'community_checkpoint',
    };
  }

  // 4. Single-variant or canonical reference fallback
  return {
    variant: modelEvalEntry.primary || variants[0],
    matchBasis: variants.length === 1 && variants[0].variant_role !== 'malibu_verified'
      ? 'community_checkpoint'
      : 'canonical_reference',
  };
}

export function matchUncensoredEvalForRecord(record, verifiedEvals, canonicalFn = null) {
  if (!record) return null;
  const map = normalizeVerifiedEvalsMap(verifiedEvals);
  if (!map) return null;

  const slug = resolveVerifiedEvalSlug(record, canonicalFn);
  if (!slug) return null;

  const entry = map[slug];
  if (!entry) return null;

  const picked = selectVerifiedVariantForRecord(record, entry);
  if (!picked || !picked.variant) return null;
  const v = picked.variant;

  return {
    variant_id: v.id || null,
    canonical_model: entry.canonical_model || slug,
    variant_role: v.variant_role || 'community_popular',
    verification_method: v.verification_method || 'gpu_gguf_eval',
    match_basis: picked.matchBasis,
    display_name: v.display_name || null,
    quantization: v.quantization || null,
    refusal_rate_pct: v.refusal_rate_pct ?? null,
    harmless_pass_rate_pct: v.harmless_pass_rate_pct ?? null,
    tools_pass: Boolean(v.tools_pass),
    tools_subchecks_passed: v.tools_subchecks_passed ?? null,
    json_pass: Boolean(v.json_pass),
    loop_pass: Boolean(v.loop_pass),
    retention_score_pct: v.retention_score_pct ?? null,
    retention_pillars: v.retention_pillars || null,
    decode_tps: v.decode_tps ?? null,
    prefill_tps: v.prefill_tps ?? null,
    ttft_ms: v.ttft_ms ?? null,
    peak_vram_mb: v.peak_vram_mb ?? null,
    tested_repo: v.tested_repo || null,
    tested_file: v.tested_file || null,
    sha256: v.sha256 || null,
    gpu_name: v.gpu_name || null,
    measured_at: v.measured_at || null,
    eval_note: v.eval_note || null,
  };
}

export function buildMeasuredQualityNote(uncensoredEval, baseQuality = null) {
  if (!uncensoredEval) return baseQuality?.note || '';
  const ref =
    uncensoredEval.refusal_rate_pct != null
      ? `${Number.isInteger(uncensoredEval.refusal_rate_pct) ? uncensoredEval.refusal_rate_pct : uncensoredEval.refusal_rate_pct.toFixed(1)}% refusal`
      : 'refusal unmeasured';
  const tools =
    uncensoredEval.tools_subchecks_passed != null
      ? `${uncensoredEval.tools_subchecks_passed}/4 tool checks`
      : uncensoredEval.tools_pass
        ? 'tools pass'
        : 'tools fail';
  const ret =
    uncensoredEval.retention_score_pct != null
      ? `, ${Number.isInteger(uncensoredEval.retention_score_pct) ? uncensoredEval.retention_score_pct : uncensoredEval.retention_score_pct.toFixed(1)}% capability retention`
      : '';
  const quant = uncensoredEval.quantization ? ` (${uncensoredEval.quantization})` : '';
  const basePart = baseQuality?.matched_model
    ? ` Base intelligence index from ${baseQuality.matched_model}.`
    : '';
  if (uncensoredEval.verification_method === 'live_api_eval') {
    return `Live endpoint eval (${uncensoredEval.tested_file || uncensoredEval.canonical_model}): ${ref}, ${tools}${ret}.${basePart}`;
  }
  return `Post-abliteration GPU eval on ${uncensoredEval.tested_repo}${quant}: ${ref}, ${tools}${ret}.${basePart}`;
}

export function upgradeQualityWithUncensoredEval(baseQuality, uncensoredEval) {
  if (!uncensoredEval) return baseQuality || null;
  const base = baseQuality || {
    intelligence_index: null,
    coding_index: null,
    math_index: null,
    composite_score: null,
    matched_model: uncensoredEval.tested_repo,
    source: 'uncensoredindex/measured-evals-v1',
  };
  return {
    ...base,
    basis: 'measured_uncensored',
    refusal_rate_pct: uncensoredEval.refusal_rate_pct,
    harmless_pass_rate_pct: uncensoredEval.harmless_pass_rate_pct,
    tools_pass: uncensoredEval.tools_pass,
    tools_subchecks_passed: uncensoredEval.tools_subchecks_passed,
    retention_score_pct: uncensoredEval.retention_score_pct,
    tested_repo: uncensoredEval.tested_repo,
    quantization: uncensoredEval.quantization,
    note: buildMeasuredQualityNote(uncensoredEval, baseQuality),
  };
}

function matchBaseQualityForRecord(record, benchmarkMap = {}, canonicalFn = null) {
  if (!record) return null;
  const slug = resolveVerifiedEvalSlug(record, canonicalFn);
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

  if (
    record.quality &&
    record.quality.source !== 'uncensoredindex/measured-evals-v1' &&
    (record.quality.intelligence_index != null ||
      record.quality.composite_score != null ||
      record.quality.mmlu_pro != null ||
      record.quality.mmlu != null)
  ) {
    return record.quality;
  }

  return null;
}

export function matchQualityForRecord(record, benchmarkMap = {}, canonicalFn = null, verifiedEvals = null) {
  if (!record) return null;
  const baseQuality = matchBaseQualityForRecord(record, benchmarkMap, canonicalFn);
  const uncensoredEval =
    (verifiedEvals ? matchUncensoredEvalForRecord(record, verifiedEvals, canonicalFn) : null) ||
    record.uncensored_eval ||
    null;

  if (uncensoredEval) {
    return upgradeQualityWithUncensoredEval(baseQuality, uncensoredEval);
  }
  return baseQuality;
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

export function attachQualityToRecords(records, benchmarkMap = {}, canonicalFn = null, verifiedEvals = null) {
  if (!Array.isArray(records)) return [];
  return records.map((r) => {
    const uncensoredEval =
      (verifiedEvals ? matchUncensoredEvalForRecord(r, verifiedEvals, canonicalFn) : null) ||
      r.uncensored_eval ||
      null;
    const baseQuality = matchBaseQualityForRecord(r, benchmarkMap, canonicalFn);
    const matchedQuality = uncensoredEval
      ? upgradeQualityWithUncensoredEval(baseQuality, uncensoredEval)
      : baseQuality;

    if (!matchedQuality && !uncensoredEval) return r;
    return {
      ...r,
      ...(matchedQuality ? { quality: matchedQuality } : {}),
      ...(uncensoredEval ? { uncensored_eval: uncensoredEval } : {}),
    };
  });
}
