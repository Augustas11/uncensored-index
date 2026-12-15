/**
 * Community UpVote storage & tally helpers for UncensoredIndex providers.
 * Uses Vercel KV / Upstash REST API when configured via environment variables,
 * falling back cleanly to a warm-instance in-memory store with 0 baseline votes.
 */

import { PROVIDERS, PROVIDERS_BY_ID } from '../public/lib/providers.mjs';

const HASH_KEY = 'uncensoredindex:provider_votes:v1';
const ephemeralCounts = new Map();

function getKvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

export function computeCommunityScore(upvotes, downvotes) {
  const up = Math.max(0, Number(upvotes) || 0);
  const down = Math.max(0, Number(downvotes) || 0);
  const total = up + down;
  if (total === 0) return null;
  return Number((1 + 4 * (up / total)).toFixed(1));
}

export function summarizeVotes(rawMap = {}) {
  const summary = {};
  for (const p of PROVIDERS) {
    const entry = rawMap[p.id] || {};
    const upvotes = Math.max(0, Number(entry.upvotes) || 0);
    const downvotes = Math.max(0, Number(entry.downvotes) || 0);
    const total_votes = upvotes + downvotes;
    summary[p.id] = {
      upvotes,
      downvotes,
      total_votes,
      score: computeCommunityScore(upvotes, downvotes),
    };
  }
  return summary;
}

async function kvCommand(cfg, cmdArray, fetchFn = fetch) {
  const res = await fetchFn(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(cmdArray),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`KV HTTP ${res.status}`);
  const data = await res.json();
  return data?.result;
}

function parseKvHgetallResult(result) {
  const raw = {};
  if (Array.isArray(result)) {
    for (let i = 0; i < result.length; i += 2) {
      const field = String(result[i] || '');
      const val = Number(result[i + 1]) || 0;
      const [prov, kind] = field.split(':');
      if (!prov || !PROVIDERS_BY_ID[prov]) continue;
      if (!raw[prov]) raw[prov] = { upvotes: 0, downvotes: 0 };
      if (kind === 'up') raw[prov].upvotes = Math.max(0, val);
      if (kind === 'down') raw[prov].downvotes = Math.max(0, val);
    }
  } else if (result && typeof result === 'object') {
    for (const [field, valRaw] of Object.entries(result)) {
      const val = Number(valRaw) || 0;
      const [prov, kind] = field.split(':');
      if (!prov || !PROVIDERS_BY_ID[prov]) continue;
      if (!raw[prov]) raw[prov] = { upvotes: 0, downvotes: 0 };
      if (kind === 'up') raw[prov].upvotes = Math.max(0, val);
      if (kind === 'down') raw[prov].downvotes = Math.max(0, val);
    }
  }
  return raw;
}

export function createVotesStore({ fetchFn = fetch, memoryStore = ephemeralCounts } = {}) {
  return {
    async getAll() {
      const cfg = getKvConfig();
      if (cfg) {
        try {
          const result = await kvCommand(cfg, ['HGETALL', HASH_KEY], fetchFn);
          return {
            storage: 'kv',
            votes: summarizeVotes(parseKvHgetallResult(result)),
          };
        } catch {
          // fall back to ephemeral store
        }
      }
      const raw = {};
      for (const [prov, counts] of memoryStore.entries()) {
        raw[prov] = counts;
      }
      return {
        storage: 'ephemeral',
        votes: summarizeVotes(raw),
      };
    },

    async applyVote({ provider, action, previous = null }) {
      if (!PROVIDERS_BY_ID[provider]) {
        throw new Error(`Unknown provider: ${provider}`);
      }
      if (!['upvote', 'downvote', 'remove'].includes(action)) {
        throw new Error(`Invalid vote action: ${action}`);
      }

      let deltaUp = 0;
      let deltaDown = 0;
      if (previous === 'upvote') deltaUp -= 1;
      if (previous === 'downvote') deltaDown -= 1;
      if (action === 'upvote') deltaUp += 1;
      if (action === 'downvote') deltaDown += 1;

      const cfg = getKvConfig();
      if (cfg) {
        try {
          if (deltaUp !== 0) {
            await kvCommand(cfg, ['HINCRBY', HASH_KEY, `${provider}:up`, deltaUp], fetchFn);
          }
          if (deltaDown !== 0) {
            await kvCommand(cfg, ['HINCRBY', HASH_KEY, `${provider}:down`, deltaDown], fetchFn);
          }
          return await this.getAll();
        } catch {
          // fall back to ephemeral store
        }
      }

      const prev = memoryStore.get(provider) || { upvotes: 0, downvotes: 0 };
      memoryStore.set(provider, {
        upvotes: Math.max(0, prev.upvotes + deltaUp),
        downvotes: Math.max(0, prev.downvotes + deltaDown),
      });
      return this.getAll();
    },
  };
}

export const defaultVotesStore = createVotesStore();
