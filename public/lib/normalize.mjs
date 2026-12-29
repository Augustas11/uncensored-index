/**
 * Pure upstream model-catalog normalizers, KBF & SLA enrichers, live merge,
 * and CSV serializer for uncensoredindex.ai.
 * Zero side effects: accepts parsed upstream JSON payloads and emits normalized records.
 */

import { getProviderMeta } from './providers.mjs';
import { attachQualityToRecords } from './quality.mjs';

export const UNCENSORED_RE =
  /\b(uncensor\w*|abliterat\w*|heretic|dolphin|lorablated|urial|dealign\w*|lexi)\b/i;

export const STRICT_UNCENSORED_RE =
  /\b(uncensor\w*|abliterat\w*|heretic|dolphin|lorablated|urial|dealign\w*|lexi|cydonia|rocinante|mythomax|euryale|lumimaid|magnum|anubis|behemoth|valkyrie|skyfall|stheno|fimbulvetr|unslop\w*|unfiltered|unaligned|miqu|noromaid|kunoichi|wayfarer|nevoria|violet-lotus|aion-rp|venice-edition|venice-uncensored|remm-slerp|weaver-alpha|dans-pe|mytholite)\b/i;

export function inferFamily(text = '') {
  const s = String(text || '');
  if (/deepseek/i.test(s)) return 'DeepSeek';
  if (/\bglm\b/i.test(s)) return 'GLM';
  if (/qwen/i.test(s)) return 'Qwen';
  if (/kimi/i.test(s)) return 'Kimi';
  if (/llama|mytho|euryale|stheno|remm/i.test(s)) return 'Llama';
  if (/mistral|cydonia|mixtral|nemo|unslop/i.test(s)) return 'Mistral';
  if (/hermes|nous/i.test(s)) return 'Hermes';
  if (/gemma/i.test(s)) return 'Gemma';
  if (/minimax/i.test(s)) return 'MiniMax';
  if (/inkling/i.test(s)) return 'Inkling';
  return 'Other';
}

export function isUncensoredCandidate(entry, { includeDescription = true } = {}) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.uncensored === true) return true;
  if (Array.isArray(entry.tags) && entry.tags.some((t) => String(t).toLowerCase() === 'uncensored')) return true;
  const kind = String(entry.kind || '').toLowerCase();
  if (kind === 'uncensored' || kind === 'abliterated') return true;
  if (Array.isArray(entry.model_spec?.traits) && entry.model_spec.traits.includes('most_uncensored')) return true;

  const fields = [entry.id, entry.name, entry.model, entry.model_name, entry.slug, entry.info?.name];
  if (includeDescription) fields.push(entry.description, entry.info?.description);
  const hay = fields.filter(Boolean).join(' ');
  return STRICT_UNCENSORED_RE.test(hay);
}

export function canonicalModelSlug(modelId = '') {
  let s = String(modelId || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('/')) {
    s = s.split('/').pop();
  }
  s = s.replace(/:(free|thinking|extended|beta)$/i, '');
  s = s.replace(/^(huihui|olafangensan|xtools-at|dealignai|phala|venice|aimlapi|e2ee)-/i, '');
  s = s.replace(/-it-/g, '-');
  // Unify compact version strings and hyphenated version numbers (avoid touching param counts like -27b, -31b, -70b)
  s = s.replace(/v(\d)-(\d)(?![0-9]*[bm])/g, 'v$1.$2');
  s = s.replace(/v(\d)(\d)(?=-|$)/g, 'v$1.$2');
  s = s.replace(/qwen(\d)(\d)/g, 'qwen$1.$2');
  s = s.replace(/(\d)-(\d)(?![0-9]*[bm])(?=-|$)/g, '$1.$2');
  s = s.replace(/qwen-(\d)/g, 'qwen$1');
  // Strip trailing modifier/privacy/quantization suffixes repeatedly
  let prev;
  do {
    prev = s;
    s = s.replace(/-(uncensored|abliterated|heretic|dealign|tee|p|fp8|fp16|bf16|nvfp4|lora|turbo|roleplay|rp)$/i, '');
  } while (s !== prev);
  return s;
}

export function toRoundUsdPerMtok(raw, { perToken = false, perCentToken = false } = {}) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  let scaled = n;
  if (perToken) scaled = n * 1_000_000;
  else if (perCentToken) scaled = n * 10_000;
  return Number(scaled.toFixed(6));
}

function defaultKbf(provider) {
  const meta = getProviderMeta(provider);
  return {
    status: meta?.sla_profile?.kbf_supported ? 'not_tracked' : 'not_audited',
    verdict: null,
    passed: null,
    verified_routes: null,
    failing_routes: null,
    checked_at: null,
    expires_at: null,
    verify_url: meta?.sla_profile?.kbf_verify_url || null,
    signer_pinned: null,
    checks: null,
  };
}

function defaultSla(provider, overrides = {}) {
  const meta = getProviderMeta(provider);
  const prof = meta?.sla_profile || {};
  return {
    uptime_5m_pct: overrides.uptime_5m_pct ?? null,
    uptime_30m_pct: overrides.uptime_30m_pct ?? null,
    uptime_24h_pct: overrides.uptime_24h_pct ?? null,
    ttft_ms: overrides.ttft_ms ?? null,
    throughput_tps: overrides.throughput_tps ?? null,
    catalog_rtt_ms: overrides.catalog_rtt_ms ?? null,
    published_sla_pct: overrides.published_sla_pct ?? prof.published_sla_pct ?? null,
    underlying_providers: Array.isArray(overrides.underlying_providers) ? overrides.underlying_providers : [],
  };
}

function makeRecord({
  provider,
  providerLabel,
  modelId,
  displayName,
  modelUrl,
  inputUsdPerMtok = null,
  outputUsdPerMtok = null,
  cachedUsdPerMtok = null,
  contextWindow = null,
  maxOutputTokens = null,
  quantization = null,
  tier = null,
  status = null,
  teeVerified = false,
  verifyUrl = null,
  zdr = null,
  freeTier = null,
  freeQuotaKind = 'payg',
  feeNote = '',
  capabilities = null,
  kbf = null,
  sla = null,
  quality = null,
  uncensoredEval = null,
  provenance = null,
  sourceUrl,
  sourceType = 'live_api',
  fetchedAt,
}) {
  const meta = getProviderMeta(provider);
  const resolvedZdr = zdr != null ? Boolean(zdr) : Boolean(teeVerified || meta?.sla_profile?.zdr_policy);
  const resolvedCaps = {
    tools: capabilities?.tools ?? null,
    vision: capabilities?.vision ?? null,
    reasoning: capabilities?.reasoning ?? null,
    json_mode: capabilities?.json_mode ?? null,
    streaming: capabilities?.streaming ?? true,
  };

  return {
    key: `${provider}:${modelId}`,
    provider,
    provider_label: providerLabel || meta?.label || provider,
    model_id: modelId,
    display_name: displayName || modelId,
    canonical_model: canonicalModelSlug(modelId),
    family: inferFamily(`${modelId} ${displayName || ''}`),
    model_url: modelUrl || sourceUrl,
    input_usd_per_mtok: inputUsdPerMtok,
    output_usd_per_mtok: outputUsdPerMtok,
    cached_usd_per_mtok: cachedUsdPerMtok,
    context_window: Number.isFinite(Number(contextWindow)) && Number(contextWindow) > 0 ? Number(contextWindow) : null,
    max_output_tokens: Number.isFinite(Number(maxOutputTokens)) && Number(maxOutputTokens) > 0 ? Number(maxOutputTokens) : null,
    quantization: quantization || null,
    tier: tier || null,
    status: status || null,
    tee_verified: Boolean(teeVerified),
    verify_url: verifyUrl || null,
    zdr: resolvedZdr,
    free_tier: freeTier || null,
    free_quota_kind: freeQuotaKind,
    fee_note: feeNote || meta?.sla_profile?.fee_structure || '',
    capabilities: resolvedCaps,
    kbf: kbf || defaultKbf(provider),
    sla: sla || defaultSla(provider),
    quality: quality || null,
    uncensored_eval: uncensoredEval || null,
    provenance: provenance || null,
    source_url: sourceUrl,
    source_type: sourceType,
    fetched_at: fetchedAt,
  };
}

function indexMalibuVerify(verifyPayload) {
  const bySlug = new Map();
  const services = Array.isArray(verifyPayload?.services) ? verifyPayload.services : [];
  for (const svc of services) {
    if (!svc || !svc.service_slug) continue;
    const keys = new Set([
      String(svc.service_slug).toLowerCase(),
      String(svc.service_slug).toLowerCase().replace(/(\d)-(\d)/g, '$1.$2'),
      String(svc.model_family || '').toLowerCase(),
      String(svc.model_family || '').toLowerCase().replace(/(\d)-(\d)/g, '$1.$2'),
    ]);
    for (const k of keys) {
      if (!k) continue;
      const existing = bySlug.get(k);
      if (!existing || (svc.status === 'VERIFIED' && existing.status !== 'VERIFIED') || (svc.verified_routes || 0) > (existing.verified_routes || 0)) {
        bySlug.set(k, svc);
      }
    }
  }
  return bySlug;
}

function buildMalibuKbf(m, healthItem, verifyMap, verifyPayload, nowMs) {
  const candidates = [
    String(m.id || '').toLowerCase(),
    String(m.slug || '').toLowerCase(),
    String(m.id || '').toLowerCase().replace(/(\d)-(\d)/g, '$1.$2'),
    String(m.id || '').toLowerCase().replace(/-tee$/i, ''),
  ].filter(Boolean);

  let svc = null;
  for (const c of candidates) {
    svc = verifyMap.get(c);
    if (svc) break;
  }

  if (svc) {
    const receipts = Array.isArray(svc.receipts) ? [...svc.receipts] : [];
    receipts.sort((a, b) => (b.issued_at || 0) - (a.issued_at || 0));
    const latest = receipts[0] || null;
    const payload = latest?.payload || null;
    const expiresAtMs = payload?.expires_at ? Number(payload.expires_at) : null;
    const isExpired = expiresAtMs != null && Number.isFinite(expiresAtMs) && expiresAtMs < nowMs;

    let status = String(svc.status || '').toLowerCase() || 'unverified';
    if (isExpired && status === 'verified') status = 'expired';

    const checks = payload?.checks || null;
    return {
      status,
      verdict: payload?.verdict || (checks?.kbf_verdict ? `KBF:${checks.kbf_verdict}` : null),
      passed: checks?.kbf_passed ?? (status === 'verified'),
      verified_routes: Number.isFinite(Number(svc.verified_routes)) ? Number(svc.verified_routes) : null,
      failing_routes: Number.isFinite(Number(svc.failing_routes)) ? Number(svc.failing_routes) : null,
      checked_at: latest?.issued_at ? new Date(latest.issued_at).toISOString() : (healthItem?.kbf_checked_at || null),
      expires_at: expiresAtMs ? new Date(expiresAtMs).toISOString() : null,
      verify_url: `https://malibu.tech/verify/#${encodeURIComponent(svc.service_slug)}`,
      signer_pinned: Boolean(verifyPayload?.signer?.public_key),
      checks: checks
        ? {
            kbf_verdict: checks.kbf_verdict ?? null,
            kbf_passed: checks.kbf_passed ?? null,
            assay_purity: checks.assay_purity ?? null,
            assay_passed: checks.assay_passed ?? null,
            prompt_bloat_passed: checks.prompt_bloat_passed ?? null,
            completion_billing_passed: checks.completion_billing_passed ?? null,
            stream_integrity_passed: checks.stream_integrity_passed ?? null,
            tool_call_integrity_passed: checks.tool_call_integrity_passed ?? null,
          }
        : null,
    };
  }

  if (healthItem?.kbf_status) {
    return {
      status: healthItem.kbf_status,
      verdict: healthItem.kbf_status === 'verified' ? 'PASS' : null,
      passed: healthItem.kbf_status === 'verified' ? true : null,
      verified_routes: null,
      failing_routes: null,
      checked_at: healthItem.kbf_checked_at || null,
      expires_at: null,
      verify_url: healthItem.kbf_verify_url || 'https://malibu.tech/verify/',
      signer_pinned: healthItem.kbf_signer_pinned ?? null,
      checks: null,
    };
  }

  return defaultKbf('malibu');
}

export function normalizeMalibu(payload, fetchedAt, { healthPayload = null, verifyPayload = null, nowMs = Date.now() } = {}) {
  const list = Array.isArray(payload?.models) ? payload.models : [];
  const freeDailyTokens = Number(payload?.free_daily_tokens);
  const dailyLabel =
    Number.isFinite(freeDailyTokens) && freeDailyTokens > 0
      ? freeDailyTokens.toLocaleString('en-US')
      : '1,000,000';

  const healthById = new Map();
  for (const h of Array.isArray(healthPayload?.models) ? healthPayload.models : []) {
    if (h?.id) healthById.set(h.id, h);
    if (h?.slug) healthById.set(h.slug, h);
  }
  const verifyMap = indexMalibuVerify(verifyPayload);

  return list
    .filter((m) => m && m.uncensored === true)
    .map((m) => {
      const tier = m.tier || null;
      const isApplePool = tier === 'apple_silicon' || tier === 'pool';
      const healthItem = healthById.get(m.id) || healthById.get(m.slug) || null;
      const kbf = buildMalibuKbf(m, healthItem, verifyMap, verifyPayload, nowMs);

      return makeRecord({
        provider: 'malibu',
        providerLabel: 'Malibu',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: m.url || `https://malibu.tech/models/${m.slug || m.id}/`,
        inputUsdPerMtok: toRoundUsdPerMtok(m.input_usd_per_mtok),
        outputUsdPerMtok: toRoundUsdPerMtok(m.output_usd_per_mtok),
        cachedUsdPerMtok: toRoundUsdPerMtok(m.cached_usd_per_mtok),
        contextWindow: m.context_window || healthItem?.context_window,
        maxOutputTokens: m.max_output_tokens || healthItem?.max_output_tokens,
        quantization: isApplePool ? 'MLX quantized (signed catalog)' : null,
        tier,
        status: m.status || healthItem?.status || null,
        teeVerified: m.tee === true,
        verifyUrl: m.tee === true ? 'https://malibu.tech/verify/' : null,
        zdr: true,
        freeTier: isApplePool ? `${dailyLabel} free tokens/day (eligible Apple Silicon pool)` : null,
        freeQuotaKind: isApplePool ? 'daily_api' : 'payg',
        feeNote: '0% Base USDC deposit fee; x402 per-call supported',
        capabilities: healthItem?.capabilities
          ? {
              tools: Boolean(healthItem.capabilities.tools),
              vision: Boolean(healthItem.capabilities.vision),
              reasoning: Boolean(healthItem.capabilities.reasoning),
              json_mode: Boolean(healthItem.capabilities.response_format),
              streaming: true,
            }
          : null,
        kbf,
        provenance: healthItem?.provenance || null,
        sourceUrl: 'https://malibu.tech/pricing-index.json',
        fetchedAt,
      });
    });
}

export function normalizeOpenRouter(payload, fetchedAt, { endpointsByModel = {} } = {}) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: true }))
    .map((m) => {
      const isFreeRoute = String(m.id || '').endsWith(':free');
      const eps = Array.isArray(endpointsByModel?.[m.id]) ? endpointsByModel[m.id] : [];
      const activeEps = eps.filter((e) => e && e.status === 0);
      const refEps = activeEps.length ? activeEps : eps;
      const uptimes24h = refEps.map((e) => Number(e.uptime_last_1d)).filter(Number.isFinite);
      const uptimes30m = refEps.map((e) => Number(e.uptime_last_30m)).filter(Number.isFinite);
      const uptimes5m = refEps.map((e) => Number(e.uptime_last_5m)).filter(Number.isFinite);
      const latencies = refEps.map((e) => Number(e.latency_last_30m)).filter((n) => Number.isFinite(n) && n > 0);
      const throughputs = refEps.map((e) => Number(e.throughput_last_30m)).filter((n) => Number.isFinite(n) && n > 0);
      const supportedParams = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const inputMods = Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : [];

      return makeRecord({
        provider: 'openrouter',
        providerLabel: 'OpenRouter',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: `https://openrouter.ai/${m.id}`,
        inputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.prompt, { perToken: true }),
        outputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.completion, { perToken: true }),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.input_cache_read, { perToken: true }),
        contextWindow: m.context_length,
        maxOutputTokens: m?.top_provider?.max_completion_tokens || refEps[0]?.max_completion_tokens || null,
        quantization: refEps[0]?.quantization || m?.top_provider?.quantization || m?.architecture?.instruct_type || null,
        status: refEps.length ? (activeEps.length ? 'live' : 'off') : null,
        teeVerified: false,
        freeTier: isFreeRoute ? 'Upstream :free rate-limited tier' : null,
        freeQuotaKind: isFreeRoute ? 'daily_api' : 'payg',
        feeNote: '5.5% credit purchase fee on card ($0.80 min), 5% crypto',
        capabilities: {
          tools: supportedParams.includes('tools'),
          vision: inputMods.includes('image'),
          reasoning: supportedParams.includes('reasoning') || supportedParams.includes('include_reasoning'),
          json_mode: supportedParams.includes('response_format') || supportedParams.includes('structured_outputs'),
          streaming: true,
        },
        sla: defaultSla('openrouter', {
          uptime_5m_pct: uptimes5m.length ? Number(Math.max(...uptimes5m).toFixed(2)) : null,
          uptime_30m_pct: uptimes30m.length ? Number(Math.max(...uptimes30m).toFixed(2)) : null,
          uptime_24h_pct: uptimes24h.length ? Number(Math.max(...uptimes24h).toFixed(2)) : null,
          ttft_ms: latencies.length ? Math.round(Math.min(...latencies)) : null,
          throughput_tps: throughputs.length ? Number(Math.max(...throughputs).toFixed(1)) : null,
          underlying_providers: [...new Set(refEps.map((e) => e.provider_name).filter(Boolean))],
        }),
        provenance: m.hugging_face_id ? { hugging_face_id: m.hugging_face_id } : null,
        sourceUrl: 'https://openrouter.ai/api/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeVenice(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const caps = m?.model_spec?.capabilities || {};
      return makeRecord({
        provider: 'venice',
        providerLabel: 'Venice AI',
        modelId: m.id,
        displayName: m?.model_spec?.name || m.id,
        modelUrl: 'https://venice.ai/models',
        inputUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.input?.usd),
        outputUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.output?.usd),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.cache_input?.usd),
        contextWindow: m?.model_spec?.availableContextTokens || m.context_length,
        quantization: caps.quantization || null,
        status: m?.model_spec?.offline ? 'off' : 'live',
        teeVerified: Boolean(caps.supportsTee),
        zdr: true,
        freeTier: 'Limited web chat; API requires credits / $18+ Pro subscription',
        freeQuotaKind: 'web_trial',
        feeNote: 'PAYG credits or Pro/Max subscriptions ($18-$200/mo) / DIEM',
        capabilities: {
          tools: caps.supportsFunctionCalling ?? null,
          vision: caps.supportsVision ?? null,
          reasoning: caps.supportsReasoning ?? null,
          json_mode: caps.supportsResponseSchema ?? null,
          streaming: true,
        },
        sourceUrl: 'https://api.venice.ai/api/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeNanoGpt(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const promptRaw = m?.pricing?.prompt ?? m?.pricing?.input;
      const completionRaw = m?.pricing?.completion ?? m?.pricing?.output;
      const perToken = Number(promptRaw) > 0 && Number(promptRaw) < 0.001;
      return makeRecord({
        provider: 'nanogpt',
        providerLabel: 'NanoGPT',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://nano-gpt.com/api',
        inputUsdPerMtok: toRoundUsdPerMtok(promptRaw, { perToken }),
        outputUsdPerMtok: toRoundUsdPerMtok(completionRaw, { perToken }),
        contextWindow: m.context_length,
        maxOutputTokens: m.max_output_tokens,
        zdr: true,
        freeTier: null,
        freeQuotaKind: 'payg',
        feeNote: '0% crypto deposit fee ($0.10 min, 29 coins including XMR/USDC)',
        capabilities: m.capabilities
          ? {
              tools: m.capabilities.tool_calling ?? null,
              vision: m.capabilities.vision ?? null,
              reasoning: m.capabilities.reasoning ?? null,
              json_mode: null,
              streaming: true,
            }
          : null,
        sourceUrl: 'https://nano-gpt.com/api/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeNearAi(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const inUsd = m?.pricing?.input ?? m?.pricing?.prompt;
      const outUsd = m?.pricing?.output ?? m?.pricing?.completion;
      const perToken = typeof inUsd === 'string' && Number(inUsd) > 0 && Number(inUsd) < 0.001;
      return makeRecord({
        provider: 'near-ai',
        providerLabel: 'NEAR AI Cloud',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://cloud.near.ai/',
        inputUsdPerMtok: toRoundUsdPerMtok(inUsd, { perToken }),
        outputUsdPerMtok: toRoundUsdPerMtok(outUsd, { perToken }),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.input_cache_read, { perToken: true }),
        contextWindow: m.context_length,
        teeVerified: true,
        verifyUrl: 'https://cloud-api.near.ai/v1/models',
        zdr: true,
        freeTier: null,
        freeQuotaKind: 'payg',
        feeNote: 'Intel TDX & NVIDIA TEE hardware attestation included',
        sourceUrl: 'https://cloud-api.near.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeUnrestrictable(payload, fetchedAt) {
  const list = Array.isArray(payload) ? payload : payload?.models || payload?.data || [];
  return list
    .filter((m) => {
      if (!m || (m.input == null && m.output == null)) return false;
      const kind = String(m.kind || '').trim().toLowerCase();
      if (kind) return kind === 'uncensored' || kind === 'abliterated';
      return isUncensoredCandidate(m, { includeDescription: false });
    })
    .map((m) =>
      makeRecord({
        provider: 'unrestrictable',
        providerLabel: 'Unrestrictable',
        modelId: m.id,
        displayName: m.model || m.id,
        modelUrl: m.url || `https://unrestrictable.ai/models/${m.id}`,
        inputUsdPerMtok: toRoundUsdPerMtok(m.input),
        outputUsdPerMtok: toRoundUsdPerMtok(m.output),
        cachedUsdPerMtok: toRoundUsdPerMtok(m.cache_read),
        contextWindow: m.context_window,
        teeVerified: false,
        zdr: false,
        freeTier: '10 free browser turns; API requires prepaid credits ($3+ min)',
        freeQuotaKind: 'web_trial',
        feeNote: 'Prepaid PAYG balance only',
        sourceUrl: 'https://unrestrictable.ai/pricing-index.json',
        fetchedAt,
      }),
    );
}

export function normalizeChutes(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const inUsd = m?.price?.input?.usd ?? m?.pricing?.prompt;
      const outUsd = m?.price?.output?.usd ?? m?.pricing?.completion;
      const cachedUsd = m?.price?.input_cache_read?.usd ?? m?.pricing?.input_cache_read;
      const features = Array.isArray(m.supported_features) ? m.supported_features : [];
      const mods = Array.isArray(m.input_modalities) ? m.input_modalities : [];
      return makeRecord({
        provider: 'chutes',
        providerLabel: 'Chutes AI',
        modelId: m.id,
        displayName: m.id.split('/').pop(),
        modelUrl: m.chute_id ? `https://chutes.ai/app/chute/${m.chute_id}` : 'https://chutes.ai/',
        inputUsdPerMtok: toRoundUsdPerMtok(inUsd),
        outputUsdPerMtok: toRoundUsdPerMtok(outUsd),
        cachedUsdPerMtok: toRoundUsdPerMtok(cachedUsd),
        contextWindow: m.context_length || m.max_model_len,
        maxOutputTokens: m.max_output_length,
        quantization: m.quantization || null,
        status: 'live',
        teeVerified: Boolean(m.confidential_compute),
        verifyUrl: m.confidential_compute ? 'https://llm.chutes.ai/v1/models' : null,
        zdr: Boolean(m.confidential_compute),
        freeQuotaKind: 'payg',
        feeNote: 'PAYG credits, subscription, or Bittensor TAO',
        capabilities: {
          tools: features.includes('tools'),
          vision: mods.includes('image'),
          reasoning: features.includes('reasoning'),
          json_mode: features.includes('json_mode') || features.includes('structured_outputs'),
          streaming: true,
        },
        provenance: m.root ? { weights: m.root } : null,
        sourceUrl: 'https://llm.chutes.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeRedPill(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const features = Array.isArray(m.supported_features) ? m.supported_features : [];
      const mods = Array.isArray(m.input_modalities) ? m.input_modalities : [];
      return makeRecord({
        provider: 'redpill',
        providerLabel: 'RedPill / Phala',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://redpill.ai/',
        inputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.prompt, { perToken: true }),
        outputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.completion, { perToken: true }),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.input_cache_read, { perToken: true }),
        contextWindow: m.context_length,
        maxOutputTokens: m.max_output_length,
        status: 'live',
        teeVerified: Boolean(m.is_tee),
        verifyUrl: m.is_tee ? 'https://redpill.ai/' : null,
        zdr: true,
        freeQuotaKind: 'payg',
        feeNote: 'Phala Cloud confidential TEE inference; prepaid PAYG',
        capabilities: {
          tools: features.includes('tools'),
          vision: mods.includes('image'),
          reasoning: Boolean(m.reasoning) || features.includes('reasoning'),
          json_mode: features.includes('json_mode') || features.includes('structured_outputs'),
          streaming: true,
        },
        provenance: m.hugging_face_id ? { hugging_face_id: m.hugging_face_id } : null,
        sourceUrl: 'https://api.redpill.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeRouteway(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const p = m.pricing || {};
      const inUsd = p.input?.price_per_million_t ?? (typeof p.prompt === 'number' || typeof p.prompt === 'string' ? p.prompt : null);
      const outUsd = p.output?.price_per_million_t ?? (typeof p.completion === 'number' || typeof p.completion === 'string' ? p.completion : null);
      const cachedUsd = p.caching?.read?.price_per_million_t ?? p.input_cache_read ?? null;
      const isFree = String(m.id || '').endsWith(':free') || (inUsd === 0 && outUsd === 0);
      const caps = m.capabilities || {};
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      return makeRecord({
        provider: 'routeway',
        providerLabel: 'Routeway',
        modelId: m.id,
        displayName: m.short_name || m.name || m.id,
        modelUrl: 'https://routeway.ai/',
        inputUsdPerMtok: toRoundUsdPerMtok(inUsd),
        outputUsdPerMtok: toRoundUsdPerMtok(outUsd),
        cachedUsdPerMtok: toRoundUsdPerMtok(cachedUsd),
        contextWindow: m.context_length,
        status: m.available === true ? 'live' : m.available === false ? 'off' : null,
        teeVerified: false,
        zdr: false,
        freeTier: isFree ? 'Free router allowance' : null,
        freeQuotaKind: isFree ? 'daily_api' : 'payg',
        feeNote: 'PAYG credits and free tier allowances',
        capabilities: {
          tools: caps.function_call ?? params.includes('tools'),
          vision: caps.vision ?? null,
          reasoning: caps.reasoning ?? null,
          json_mode: params.includes('response_format'),
          streaming: true,
        },
        sourceUrl: 'https://api.routeway.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizePpq(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const p = m.pricing || {};
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const mods = Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : [];
      return makeRecord({
        provider: 'ppq',
        providerLabel: 'PPQ.ai',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://ppq.ai/',
        inputUsdPerMtok: toRoundUsdPerMtok(p.input_per_1M_tokens),
        outputUsdPerMtok: toRoundUsdPerMtok(p.output_per_1M_tokens),
        cachedUsdPerMtok: toRoundUsdPerMtok(p.cache_read_per_1M_tokens),
        contextWindow: m.context_length,
        status: 'live',
        teeVerified: false,
        zdr: m.privacyLevel === 'zdr',
        freeQuotaKind: 'payg',
        feeNote: 'Prepaid crypto / Lightning / card PAYG',
        capabilities: {
          tools: params.includes('tools'),
          vision: mods.includes('image'),
          reasoning: params.includes('reasoning_effort') || params.includes('reasoning'),
          json_mode: params.includes('response_format'),
          streaming: true,
        },
        sourceUrl: 'https://api.ppq.ai/models',
        fetchedAt,
      });
    });
}

export function normalizeDeepInfra(payload, fetchedAt) {
  const list = Array.isArray(payload) ? payload : payload?.data || [];
  return list
    .filter((m) => m && !m.deprecated && m.private !== 1 && isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const p = m.pricing || {};
      const inUsd = toRoundUsdPerMtok(p.cents_per_input_token, { perCentToken: true });
      const outUsd = toRoundUsdPerMtok(p.cents_per_output_token, { perCentToken: true });
      const cachedUsd = toRoundUsdPerMtok(p.rate_per_input_token_cached, { perToken: true });
      const mmlu = m.mmlu != null && Number.isFinite(Number(m.mmlu)) ? Number(m.mmlu) : null;
      return makeRecord({
        provider: 'deepinfra',
        providerLabel: 'DeepInfra',
        modelId: m.model_name,
        displayName: m.model_name.split('/').pop(),
        modelUrl: `https://deepinfra.com/${m.model_name}`,
        inputUsdPerMtok: inUsd,
        outputUsdPerMtok: outUsd,
        cachedUsdPerMtok: cachedUsd,
        contextWindow: m.max_tokens,
        quantization: m.quantization || null,
        status: 'live',
        teeVerified: false,
        zdr: Boolean(m.zdr),
        freeQuotaKind: 'payg',
        feeNote: 'Standard card / invoice PAYG (no platform markup)',
        quality: mmlu != null
          ? {
              mmlu_pro: mmlu > 1 ? Number((mmlu / 100).toFixed(4)) : mmlu,
              composite_score: Number((mmlu > 1 ? mmlu : mmlu * 100).toFixed(2)),
              matched_model: m.model_name,
              source: 'deepinfra/mmlu',
              basis: 'direct',
              note: 'Upstream DeepInfra reported MMLU score.',
            }
          : null,
        provenance: { hugging_face_id: m.model_name },
        sourceUrl: 'https://api.deepinfra.com/models/list',
        fetchedAt,
      });
    });
}

export function normalizeMancer(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => m && m.public !== false && isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const p = m.pricing || {};
      const isFree = Number(p.prompt) === 0 && Number(p.completion) === 0;
      return makeRecord({
        provider: 'mancer',
        providerLabel: 'Mancer',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://mancer.tech/',
        inputUsdPerMtok: toRoundUsdPerMtok(p.prompt),
        outputUsdPerMtok: toRoundUsdPerMtok(p.completion),
        cachedUsdPerMtok: toRoundUsdPerMtok(p.cached),
        contextWindow: m.limits?.context,
        maxOutputTokens: m.limits?.completion,
        status: 'live',
        teeVerified: false,
        zdr: true,
        freeTier: isFree ? 'Free tier rate-limited model' : null,
        freeQuotaKind: isFree ? 'daily_api' : 'payg',
        feeNote: 'Prepaid credits PAYG; MythoLite free tier',
        sourceUrl: 'https://neuro.mancer.tech/oai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeFeatherlessLive(payload, fetchedAt, { existingCanonicals = new Set(), maxModels = 60 } = {}) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const candidates = list.filter(
    (m) =>
      m &&
      !m.is_gated &&
      isUncensoredCandidate(m, { includeDescription: false }) &&
      (m.pricing?.input != null || m.pricing?.output != null),
  );

  const prioritizedFamilies = new Set(['DeepSeek', 'GLM', 'Qwen', 'Gemma', 'Llama', 'Mistral', 'Kimi', 'MiniMax', 'Hermes']);
  const scored = candidates.map((m) => {
    const canon = canonicalModelSlug(m.id);
    const fam = inferFamily(m.id);
    const inOverlap = existingCanonicals.has(canon) ? 2 : 0;
    const isMajorFam = prioritizedFamilies.has(fam) ? 1 : 0;
    return { m, priority: inOverlap + isMajorFam, created: Number(m.created) || 0 };
  });

  scored.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.created - a.created;
  });

  const selected = scored.slice(0, Math.max(1, maxModels)).map(({ m }) => {
    const features = m.features || {};
    return makeRecord({
      provider: 'featherless',
      providerLabel: 'Featherless AI',
      modelId: m.id,
      displayName: m.id.split('/').pop(),
      modelUrl: `https://featherless.ai/models/${encodeURIComponent(m.id)}`,
      inputUsdPerMtok: toRoundUsdPerMtok(m.pricing?.input),
      outputUsdPerMtok: toRoundUsdPerMtok(m.pricing?.output),
      contextWindow: m.context_length,
      maxOutputTokens: m.max_completion_tokens,
      quantization: m.model_class || null,
      status: 'live',
      teeVerified: false,
      zdr: true,
      freeTier: 'PAYG from $5 (up to 256K ctx); Chat/Unlimited plans ($25+/mo)',
      freeQuotaKind: 'paid_plan',
      feeNote: `Concurrency cost ${m.concurrency_cost ?? 1} unit(s); live PAYG & subscription plans (${candidates.length} uncensored HF checkpoints)`,
      capabilities: {
        tools: features.tool_use ?? null,
        vision: null,
        reasoning: null,
        json_mode: null,
        streaming: true,
      },
      provenance: { hugging_face_id: m.id },
      sourceUrl: 'https://api.featherless.ai/v1/models?available_on_current_plan=false',
      fetchedAt,
    });
  });

  return {
    records: selected,
    totalUncensoredFound: candidates.length,
  };
}

export function normalizeAimlapi(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const byId = new Map();
  for (const m of list) {
    if (!m || !m.id || !isUncensoredCandidate(m, { includeDescription: false })) continue;
    const prev = byId.get(m.id);
    if (!prev || m.type === 'openai/chat-completions') {
      byId.set(m.id, m);
    }
  }

  return [...byId.values()].map((m) =>
    makeRecord({
      provider: 'aimlapi',
      providerLabel: 'AI/ML API',
      modelId: m.id,
      displayName: m.info?.name || m.id,
      modelUrl: 'https://aimlapi.com/models',
      contextWindow: m.info?.contextLength,
      status: 'live',
      teeVerified: false,
      zdr: false,
      freeQuotaKind: 'payg',
      feeNote: 'Prepaid credits with dynamic demand pricing (per-token USD not published in /models)',
      sourceUrl: 'https://api.aimlapi.com/models',
      fetchedAt,
    }),
  );
}

export function normalizeElectronHub(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) => {
      const isFree = String(m.id || '').endsWith(':free');
      const meta = m.metadata || {};
      return makeRecord({
        provider: 'electronhub',
        providerLabel: 'Electron Hub',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: 'https://electronhub.ai/',
        contextWindow: m.context_length || m.max_model_len,
        status: 'live',
        teeVerified: false,
        zdr: false,
        freeTier: isFree ? 'Free daily :free uncensored route' : null,
        freeQuotaKind: isFree ? 'daily_api' : 'payg',
        feeNote: 'Free daily allowance + subscription / coefficient credits (no USD/1M feed)',
        capabilities: {
          tools: meta.function_call ?? null,
          vision: meta.vision ?? null,
          reasoning: meta.reasoning ?? null,
          json_mode: null,
          streaming: true,
        },
        sourceUrl: 'https://api.electronhub.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeMorpheus(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m, { includeDescription: false }))
    .map((m) =>
      makeRecord({
        provider: 'morpheus',
        providerLabel: 'Morpheus',
        modelId: m.id,
        displayName: m.id,
        modelUrl: 'https://mor.org/',
        status: 'live',
        teeVerified: false,
        zdr: false,
        freeQuotaKind: 'payg',
        feeNote: 'Decentralized P2P MOR token compute network',
        provenance: m.blockchainID ? { revision: m.blockchainID } : null,
        sourceUrl: 'https://api.mor.org/api/v1/models',
        fetchedAt,
      }),
    );
}

export function normalizeHuggingFaceRouter(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  const rows = [];

  for (const m of list) {
    if (!isUncensoredCandidate(m, { includeDescription: false })) continue;
    const providers = Array.isArray(m.providers) && m.providers.length ? m.providers : [{ provider: 'hf-router', status: 'live' }];
    for (const p of providers) {
      const routeId = p.provider && p.provider !== 'hf-router' ? `${m.id}:${p.provider}` : m.id;
      const mods = Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : [];
      const params = Array.isArray(p.supported_parameters) ? p.supported_parameters : [];
      rows.push(
        makeRecord({
          provider: 'huggingface',
          providerLabel: 'Hugging Face Router',
          modelId: routeId,
          displayName: `${m.id.split('/').pop()} (${p.provider_name || p.provider})`,
          modelUrl: `https://huggingface.co/${m.id}`,
          inputUsdPerMtok: toRoundUsdPerMtok(p?.pricing?.input),
          outputUsdPerMtok: toRoundUsdPerMtok(p?.pricing?.output),
          contextWindow: p.context_length,
          maxOutputTokens: p.max_completion_tokens,
          quantization: p.quantization || null,
          status: p.status || 'live',
          teeVerified: false,
          zdr: false,
          freeTier: p.is_free ? 'Free HF Router tier' : null,
          freeQuotaKind: p.is_free ? 'daily_api' : 'payg',
          feeNote: `Routed via ${p.provider_name || p.provider}; HF Pro ($9/mo) or PAYG`,
          capabilities: {
            tools: p.supports_tools ?? params.includes('tools'),
            vision: mods.includes('image'),
            reasoning: null,
            json_mode: p.supports_structured_output ?? params.includes('response_format'),
            streaming: true,
          },
          sla: defaultSla('huggingface', {
            uptime_24h_pct: p.uptime_last_day_percent != null ? Number(Number(p.uptime_last_day_percent).toFixed(2)) : null,
            ttft_ms: p.first_token_latency_ms != null ? Math.round(Number(p.first_token_latency_ms)) : null,
            throughput_tps: p.throughput != null ? Number(Number(p.throughput).toFixed(1)) : null,
            underlying_providers: [p.provider_name || p.provider].filter(Boolean),
          }),
          provenance: { hugging_face_id: m.id },
          sourceUrl: 'https://router.huggingface.co/v1/models',
          fetchedAt,
        }),
      );
    }
  }

  return rows;
}

export function documentedFeatherlessEntries(fetchedAt) {
  return [
    makeRecord({
      provider: 'featherless',
      providerLabel: 'Featherless AI',
      modelId: 'catalog:50k-hf-checkpoints',
      displayName: '50,000+ Hugging Face Checkpoints (Documented Plans)',
      modelUrl: 'https://featherless.ai/pricing',
      inputUsdPerMtok: null,
      outputUsdPerMtok: null,
      contextWindow: 262144,
      quantization: 'Varies per HF checkpoint',
      teeVerified: false,
      zdr: true,
      freeTier: 'Chat Plan $25/mo (unlimited human chat, 32K ctx, 4 concurrent units); PAYG from $5 (256K ctx)',
      freeQuotaKind: 'paid_plan',
      feeNote: 'Public pricing is plan/concurrency-based when live checkpoint feed is unavailable',
      sourceUrl: 'https://featherless.ai/pricing',
      sourceType: 'documented_plan',
      fetchedAt,
    }),
  ];
}

export function sortCatalogRecords(records) {
  return [...records].sort((a, b) => {
    const ap = a.output_usd_per_mtok ?? Number.POSITIVE_INFINITY;
    const bp = b.output_usd_per_mtok ?? Number.POSITIVE_INFINITY;
    if (ap !== bp) return ap - bp;
    return String(a.display_name || a.model_id).localeCompare(String(b.display_name || b.model_id));
  });
}

export function summarizeKbfMeta(verifyPayload, records = []) {
  const malibuRecords = records.filter((r) => r.provider === 'malibu');
  return {
    generated_at: verifyPayload?.generated_at || null,
    signer: verifyPayload?.signer || null,
    tracked_count: malibuRecords.filter((r) => r.kbf?.status && r.kbf.status !== 'not_tracked' && r.kbf.status !== 'not_audited').length,
    verified_count: malibuRecords.filter((r) => r.kbf?.status === 'verified').length,
    degraded_count: malibuRecords.filter((r) => r.kbf?.status === 'degraded').length,
    failing_count: malibuRecords.filter((r) => r.kbf?.status === 'failing' || r.kbf?.status === 'expired').length,
  };
}

export function mergeCatalogWithMalibu(
  basePayload,
  malibuPayload,
  { malibuFetchedAt = new Date().toISOString(), healthPayload = null, verifyPayload = null, verifiedEvals = null } = {},
) {
  const baseRecords = Array.isArray(basePayload?.records) ? basePayload.records : [];
  const evalsSource = verifiedEvals || basePayload?.verified_evals || null;
  const benchMap = basePayload?.benchmarks && typeof basePayload.benchmarks === 'object' ? basePayload.benchmarks : {};

  let nonMalibu = baseRecords
    .filter((r) => r && r.provider !== 'malibu')
    .map((r) => ({
      ...r,
      canonical_model: r.canonical_model || canonicalModelSlug(r.model_id),
      free_quota_kind: r.free_quota_kind || inferLegacyQuotaKind(r),
      zdr: r.zdr ?? Boolean(r.tee_verified || getProviderMeta(r.provider)?.sla_profile?.zdr_policy),
      kbf: r.kbf || defaultKbf(r.provider),
      sla: r.sla || defaultSla(r.provider),
      capabilities: r.capabilities || { tools: null, vision: null, reasoning: null, json_mode: null, streaming: true },
    }));

  if (evalsSource) {
    nonMalibu = attachQualityToRecords(nonMalibu, benchMap, canonicalModelSlug, evalsSource);
  }

  let freshMalibu = normalizeMalibu(malibuPayload, malibuFetchedAt, { healthPayload, verifyPayload });
  if (freshMalibu.length === 0) {
    throw new Error('Upstream Malibu catalog returned zero uncensored models');
  }

  if (Object.keys(benchMap).length > 0 || evalsSource) {
    freshMalibu = attachQualityToRecords(freshMalibu, benchMap, canonicalModelSlug, evalsSource);
  }

  const mergedRecords = sortCatalogRecords([...nonMalibu, ...freshMalibu]);
  const existingSources = Array.isArray(basePayload?.sources) ? basePayload.sources : [];
  let sawMalibuSource = false;
  const updatedSources = existingSources.map((src) => {
    if (src?.id !== 'malibu') return src;
    sawMalibuSource = true;
    return {
      ...src,
      ok: true,
      count: freshMalibu.length,
      fetched_at: malibuFetchedAt,
      upstream_generated_at: malibuPayload?.generated_at || null,
      live: true,
    };
  });
  if (!sawMalibuSource) {
    updatedSources.unshift({
      id: 'malibu',
      label: 'Malibu',
      url: 'https://malibu.tech/pricing-index.json',
      ok: true,
      count: freshMalibu.length,
      fetched_at: malibuFetchedAt,
      upstream_generated_at: malibuPayload?.generated_at || null,
      live: true,
    });
  }

  const uniqueCanonicals = new Set(mergedRecords.map((r) => r.canonical_model).filter(Boolean)).size;
  const providersCount = new Set(mergedRecords.map((r) => r.provider).filter(Boolean)).size;
  const resolvedVerifiedEvals = evalsSource?.models || evalsSource || basePayload?.verified_evals || null;

  return {
    schema: basePayload?.schema || 'uncensoredindex/v2',
    generated_at: malibuFetchedAt,
    snapshot_generated_at: basePayload?.snapshot_generated_at || basePayload?.generated_at || null,
    malibu_generated_at: malibuPayload?.generated_at || null,
    malibu_synced_at: malibuFetchedAt,
    live_malibu: true,
    total_records: mergedRecords.length,
    unique_canonical_models: uniqueCanonicals,
    providers_count: providersCount,
    sources: updatedSources,
    kbf_meta: verifyPayload ? summarizeKbfMeta(verifyPayload, mergedRecords) : (basePayload?.kbf_meta || null),
    benchmarks: basePayload?.benchmarks || null,
    ...(basePayload?.verified_evals_meta ? { verified_evals_meta: basePayload.verified_evals_meta } : {}),
    ...(resolvedVerifiedEvals ? { verified_evals: resolvedVerifiedEvals } : {}),
    disclosure:
      basePayload?.disclosure ||
      'Open-source MIT index maintained and sponsored by Malibu (malibu.tech). All live rates are pulled directly from upstream public endpoints.',
    records: mergedRecords,
  };
}

function inferLegacyQuotaKind(record) {
  if (!record?.free_tier) return 'payg';
  if (record.provider === 'malibu') return record.tee_verified ? 'payg' : 'daily_api';
  if (record.provider === 'openrouter' && String(record.model_id || '').endsWith(':free')) return 'daily_api';
  if (record.provider === 'featherless') return 'paid_plan';
  return 'web_trial';
}

function escapeCsvCell(value) {
  if (value == null) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(records) {
  const headers = [
    'provider',
    'provider_label',
    'model_id',
    'display_name',
    'family',
    'input_usd_per_mtok',
    'output_usd_per_mtok',
    'cached_usd_per_mtok',
    'context_window',
    'quantization',
    'tee_verified',
    'free_tier',
    'fee_note',
    'source_type',
    'source_url',
    'fetched_at',
    'canonical_model',
    'zdr',
    'kbf_status',
    'intelligence_index',
    'uptime_24h_pct',
    'ttft_ms',
    'throughput_tps',
    'trust_score',
    'refusal_rate_pct',
    'tools_subchecks_passed',
    'retention_score_pct',
    'eval_tested_repo',
  ];
  const lines = [headers.join(',')];
  for (const rec of records) {
    const row = {
      ...rec,
      zdr: rec.zdr ?? '',
      kbf_status: rec.kbf?.status ?? '',
      intelligence_index: rec.quality?.intelligence_index ?? rec.quality?.composite_score ?? '',
      uptime_24h_pct: rec.sla?.uptime_24h_pct ?? '',
      ttft_ms: rec.sla?.ttft_ms ?? '',
      throughput_tps: rec.sla?.throughput_tps ?? '',
      trust_score: rec.trust_score ?? '',
      refusal_rate_pct: rec.uncensored_eval?.refusal_rate_pct ?? '',
      tools_subchecks_passed: rec.uncensored_eval?.tools_subchecks_passed ?? '',
      retention_score_pct: rec.uncensored_eval?.retention_score_pct ?? '',
      eval_tested_repo: rec.uncensored_eval?.tested_repo ?? '',
    };
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}
