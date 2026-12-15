/**
 * Pure Community Submission & Coins Reward System rules, SSRF-safe URL validation,
 * duplicate checks, and Malibu API credit exchange helpers.
 */

import { PROVIDERS } from './providers.mjs';

export const REWARD_SCHEDULE = Object.freeze({
  coins_per_usd: 100,
  min_redeem_coins: 500,
  redeem_step_coins: 100,
  partner_label: 'Malibu',
  partner_redeem_url: 'https://malibu.tech/console/keys/?utm_source=uncensoredindex&utm_medium=rewards',
  submission_types: {
    new_provider: {
      id: 'new_provider',
      label: 'New Provider',
      coins: 500,
      usd: 5.0,
      description: 'Add a missing uncensored inference provider with a public models or pricing endpoint.',
    },
    missing_model: {
      id: 'missing_model',
      label: 'Missing Model',
      coins: 100,
      usd: 1.0,
      description: 'Report an uncensored or abliterated model missing from an indexed provider.',
    },
    data_fix: {
      id: 'data_fix',
      label: 'Price / SLA / KBF Fix',
      coins: 50,
      usd: 0.5,
      description: 'Report stale pricing, broken links, or updated TEE/SLA verification metadata.',
    },
  },
  monthly_top_bonuses: [
    { rank: 1, coins: 2000, usd: 20.0 },
    { rank: 2, coins: 1000, usd: 10.0 },
    { rank: 3, coins: 500, usd: 5.0 },
  ],
});

const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{1,38}$/;

export function normalizeHandle(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return HANDLE_RE.test(cleaned) ? cleaned : null;
}

function isPrivateOrLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) {
    return true;
  }
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validatePublicHttpsUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 400) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    if (!parsed.hostname.includes('.')) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function coinsToUsd(coins) {
  const n = Number(coins);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Number((n / REWARD_SCHEDULE.coins_per_usd).toFixed(2));
}

export function validateSubmissionPayload(body = {}, indexPayload = null) {
  const type = String(body?.type || '').trim().toLowerCase();
  const typeMeta = REWARD_SCHEDULE.submission_types[type];
  if (!typeMeta) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_submission_type',
      message: 'Choose new_provider, missing_model, or data_fix.',
    };
  }

  const handle = normalizeHandle(body?.handle);
  if (!handle) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_handle',
      message: 'Handle must be 2-39 characters (letters, numbers, ., _, or -).',
    };
  }

  const providerName = String(body?.provider_name || '').trim();
  if (providerName.length < 2 || providerName.length > 80) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_provider_name',
      message: 'Provider name must be between 2 and 80 characters.',
    };
  }

  const sourceUrl = validatePublicHttpsUrl(body?.source_url);
  if (!sourceUrl) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_source_url',
      message: 'Provide a valid public https:// URL to the provider pricing or models endpoint.',
    };
  }

  const modelId = String(body?.model_id || '').trim();
  if (type === 'missing_model' && modelId.length < 2) {
    return {
      ok: false,
      status: 400,
      error: 'missing_model_id',
      message: 'Model ID is required when submitting a missing model.',
    };
  }
  if (modelId.length > 160) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_model_id',
      message: 'Model ID must be 160 characters or fewer.',
    };
  }

  const notes = String(body?.notes || '').trim().slice(0, 600);

  // Duplicate checks against currently indexed providers & models
  const submittedHost = new URL(sourceUrl).hostname.toLowerCase();
  const provNameLower = providerName.toLowerCase();

  if (type === 'new_provider') {
    const dupProvider = PROVIDERS.find((p) => {
      if (p.id === provNameLower || p.label.toLowerCase() === provNameLower) return true;
      for (const u of [p.website, p.api_base_url, p.pricing_url]) {
        if (!u) continue;
        try {
          const host = new URL(u).hostname.toLowerCase();
          if (host === submittedHost) return true;
        } catch {
          // ignore
        }
      }
      return false;
    });
    if (dupProvider) {
      return {
        ok: false,
        status: 409,
        error: 'already_indexed',
        message: `${dupProvider.label} is already indexed. Use Missing Model or Price / SLA Fix instead.`,
      };
    }
  }

  if (type === 'missing_model' && Array.isArray(indexPayload?.records)) {
    const mLower = modelId.toLowerCase();
    const dupRecord = indexPayload.records.find((r) => {
      if (!r) return false;
      const matchesProv =
        r.provider === provNameLower ||
        String(r.provider_label || '').toLowerCase() === provNameLower;
      if (!matchesProv) return false;
      return String(r.model_id || '').toLowerCase() === mLower;
    });
    if (dupRecord) {
      return {
        ok: false,
        status: 409,
        error: 'already_indexed',
        message: `${dupRecord.model_id} is already indexed under ${dupRecord.provider_label}.`,
      };
    }
  }

  return {
    ok: true,
    value: {
      type,
      handle,
      provider_name: providerName,
      model_id: modelId || null,
      source_url: sourceUrl,
      notes: notes || null,
      potential_coins: typeMeta.coins,
    },
  };
}

export function buildGitHubSubmissionUrl(submission) {
  const title = `[${submission.type}] ${submission.provider_name}${submission.model_id ? ` · ${submission.model_id}` : ''}`;
  const bodyLines = [
    `Submission ID: ${submission.id}`,
    `Type: ${submission.type} (+${submission.potential_coins} Coins on verification)`,
    `Submitter Handle: @${submission.handle}`,
    `Provider: ${submission.provider_name}`,
    submission.model_id ? `Model ID: ${submission.model_id}` : null,
    `Source URL: ${submission.source_url}`,
    submission.notes ? `Notes: ${submission.notes}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const params = new URLSearchParams({
    title,
    body: bodyLines,
  });
  return `https://github.com/Augustas11/uncensored-index/issues/new?${params.toString()}`;
}
