/**
 * Pure upstream model-catalog normalizers and CSV serializer for uncensoredindex.ai.
 * Zero side effects: accepts parsed upstream JSON payloads and emits normalized records.
 */

const UNCENSORED_RE = /\b(uncensor|uncensored|abliterat|abliterated|heretic|dolphin|lorablated|urial|dealign|lexi)\b/i;

export function inferFamily(text = '') {
  const s = String(text || '');
  if (/deepseek/i.test(s)) return 'DeepSeek';
  if (/\bglm\b/i.test(s)) return 'GLM';
  if (/qwen/i.test(s)) return 'Qwen';
  if (/kimi/i.test(s)) return 'Kimi';
  if (/llama/i.test(s)) return 'Llama';
  if (/mistral|cydonia|mixtral/i.test(s)) return 'Mistral';
  if (/hermes|nous/i.test(s)) return 'Hermes';
  if (/gemma/i.test(s)) return 'Gemma';
  if (/minimax/i.test(s)) return 'MiniMax';
  if (/inkling/i.test(s)) return 'Inkling';
  return 'Other';
}

export function isUncensoredCandidate(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.uncensored === true) return true;
  if (String(entry.kind || '').toLowerCase() === 'uncensored') return true;
  const hay = [entry.id, entry.name, entry.model, entry.slug, entry.description].filter(Boolean).join(' ');
  return UNCENSORED_RE.test(hay);
}

export function toRoundUsdPerMtok(raw, { perToken = false } = {}) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const scaled = perToken ? n * 1_000_000 : n;
  return Number(scaled.toFixed(6));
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
  quantization = null,
  teeVerified = false,
  verifyUrl = null,
  freeTier = null,
  feeNote = '',
  sourceUrl,
  sourceType = 'live_api',
  fetchedAt,
}) {
  return {
    key: `${provider}:${modelId}`,
    provider,
    provider_label: providerLabel,
    model_id: modelId,
    display_name: displayName || modelId,
    family: inferFamily(`${modelId} ${displayName || ''}`),
    model_url: modelUrl || sourceUrl,
    input_usd_per_mtok: inputUsdPerMtok,
    output_usd_per_mtok: outputUsdPerMtok,
    cached_usd_per_mtok: cachedUsdPerMtok,
    context_window: Number.isFinite(Number(contextWindow)) && Number(contextWindow) > 0 ? Number(contextWindow) : null,
    quantization: quantization || null,
    tee_verified: Boolean(teeVerified),
    verify_url: verifyUrl || null,
    free_tier: freeTier || null,
    fee_note: feeNote,
    source_url: sourceUrl,
    source_type: sourceType,
    fetched_at: fetchedAt,
  };
}

export function normalizeMalibu(payload, fetchedAt) {
  const list = Array.isArray(payload?.models) ? payload.models : [];
  return list
    .filter((m) => m && m.uncensored === true)
    .map((m) =>
      makeRecord({
        provider: 'malibu',
        providerLabel: 'Malibu',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: m.url || `https://malibu.tech/models/${m.slug || m.id}/`,
        inputUsdPerMtok: toRoundUsdPerMtok(m.input_usd_per_mtok),
        outputUsdPerMtok: toRoundUsdPerMtok(m.output_usd_per_mtok),
        cachedUsdPerMtok: toRoundUsdPerMtok(m.cached_usd_per_mtok),
        contextWindow: m.context_window,
        quantization: m.tier === 'pool' ? 'MLX quantized (signed catalog)' : null,
        teeVerified: m.tee === true,
        verifyUrl: m.tee === true ? 'https://malibu.tech/verify/' : null,
        freeTier: m.tee ? null : '1,000,000 free tokens/day (eligible Apple Silicon pool)',
        feeNote: '0% Base USDC deposit fee; x402 per-call supported',
        sourceUrl: 'https://malibu.tech/pricing-index.json',
        fetchedAt,
      }),
    );
}

export function normalizeOpenRouter(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m))
    .map((m) =>
      makeRecord({
        provider: 'openrouter',
        providerLabel: 'OpenRouter',
        modelId: m.id,
        displayName: m.name || m.id,
        modelUrl: `https://openrouter.ai/${m.id}`,
        inputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.prompt, { perToken: true }),
        outputUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.completion, { perToken: true }),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.pricing?.input_cache_read, { perToken: true }),
        contextWindow: m.context_length,
        quantization: m?.top_provider?.quantization || m?.architecture?.instruct_type || null,
        teeVerified: false,
        freeTier: String(m.id || '').endsWith(':free') ? 'Upstream :free rate-limited tier' : null,
        feeNote: '5.5% credit purchase fee on card ($0.80 min), 5% crypto',
        sourceUrl: 'https://openrouter.ai/api/v1/models',
        fetchedAt,
      }),
    );
}

export function normalizeVenice(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m) || m?.model_spec?.traits?.includes('most_uncensored'))
    .map((m) =>
      makeRecord({
        provider: 'venice',
        providerLabel: 'Venice AI',
        modelId: m.id,
        displayName: m?.model_spec?.name || m.id,
        modelUrl: 'https://venice.ai/models',
        inputUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.input?.usd),
        outputUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.output?.usd),
        cachedUsdPerMtok: toRoundUsdPerMtok(m?.model_spec?.pricing?.cache_input?.usd),
        contextWindow: m?.model_spec?.availableContextTokens || m.context_length,
        quantization: m?.model_spec?.capabilities?.quantization || null,
        teeVerified: Boolean(m?.model_spec?.privacy === 'private' && false),
        freeTier: 'Limited web chat; API requires credits / $18+ Pro subscription',
        feeNote: 'PAYG credits or Pro/Max subscriptions ($18-$200/mo) / DIEM',
        sourceUrl: 'https://api.venice.ai/api/v1/models',
        fetchedAt,
      }),
    );
}

export function normalizeNanoGpt(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m))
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
        freeTier: null,
        feeNote: '0% crypto deposit fee ($0.10 min, 29 coins including XMR/USDC)',
        sourceUrl: 'https://nano-gpt.com/api/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeNearAi(payload, fetchedAt) {
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((m) => isUncensoredCandidate(m))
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
        freeTier: null,
        feeNote: 'Intel TDX & NVIDIA TEE hardware attestation included',
        sourceUrl: 'https://cloud-api.near.ai/v1/models',
        fetchedAt,
      });
    });
}

export function normalizeUnrestrictable(payload, fetchedAt) {
  const list = Array.isArray(payload) ? payload : (payload?.models || payload?.data || []);
  return list
    .filter((m) => m && String(m.kind || '').toLowerCase() === 'uncensored' && (m.input != null || m.output != null))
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
        freeTier: '10 free browser turns; API requires prepaid credits ($3+ min)',
        feeNote: 'Prepaid PAYG balance only',
        sourceUrl: 'https://unrestrictable.ai/pricing-index.json',
        fetchedAt,
      }),
    );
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
      freeTier: 'Chat Plan $25/mo (unlimited human chat, 32K ctx, 4 concurrent units); PAYG from $5 (256K ctx)',
      feeNote: 'Public pricing is plan/concurrency-based rather than per-model catalog JSON',
      sourceUrl: 'https://featherless.ai/pricing',
      sourceType: 'documented_plan',
      fetchedAt,
    }),
  ];
}

function escapeCsvCell(value) {
  if (value == null) return '';
  let str = String(value);
  // Prevent CSV spreadsheet formula injection if downloaded into Excel/Sheets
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
  ];
  const lines = [headers.join(',')];
  for (const rec of records) {
    lines.push(headers.map((h) => escapeCsvCell(rec[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}
