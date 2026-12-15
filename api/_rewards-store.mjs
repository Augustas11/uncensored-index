/**
 * Storage & ledger engine for Community Submissions, Coins rewards, and
 * Malibu API credit redemptions. Uses Vercel KV / Upstash REST API when configured
 * via environment variables, with an isolated warm-instance fallback otherwise.
 */

import { randomBytes } from 'node:crypto';
import {
  buildGitHubSubmissionUrl,
  coinsToUsd,
  normalizeHandle,
  REWARD_SCHEDULE,
} from '../public/lib/rewards.mjs';

const SUBMISSIONS_KEY = 'uncensoredindex:rewards:submissions:v1';
const LEDGER_KEY = 'uncensoredindex:rewards:ledger:v1';
const REDEMPTIONS_KEY = 'uncensoredindex:rewards:redemptions:v1';

const defaultMemoryState = {
  submissions: [],
  ledger: {},
  redemptions: [],
};

function getKvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

async function kvCommand(cfg, cmdArray, fetchFn = fetch) {
  const res = await fetchFn(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(cmdArray),
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) throw new Error(`KV HTTP ${res.status}`);
  const data = await res.json();
  return data?.result;
}

async function loadState(memoryState, fetchFn) {
  const cfg = getKvConfig();
  if (cfg) {
    try {
      const [subRaw, ledRaw, redRaw] = await Promise.all([
        kvCommand(cfg, ['GET', SUBMISSIONS_KEY], fetchFn),
        kvCommand(cfg, ['GET', LEDGER_KEY], fetchFn),
        kvCommand(cfg, ['GET', REDEMPTIONS_KEY], fetchFn),
      ]);
      return {
        storage: 'kv',
        cfg,
        state: {
          submissions: subRaw ? JSON.parse(subRaw) : [],
          ledger: ledRaw ? JSON.parse(ledRaw) : {},
          redemptions: redRaw ? JSON.parse(redRaw) : [],
        },
      };
    } catch {
      // fall back to ephemeral store
    }
  }
  return { storage: 'ephemeral', cfg: null, state: memoryState };
}

async function persistState(ctx, fetchFn) {
  if (ctx.storage === 'kv' && ctx.cfg) {
    await Promise.all([
      kvCommand(ctx.cfg, ['SET', SUBMISSIONS_KEY, JSON.stringify(ctx.state.submissions.slice(0, 500))], fetchFn),
      kvCommand(ctx.cfg, ['SET', LEDGER_KEY, JSON.stringify(ctx.state.ledger)], fetchFn),
      kvCommand(ctx.cfg, ['SET', REDEMPTIONS_KEY, JSON.stringify(ctx.state.redemptions.slice(0, 500))], fetchFn),
    ]);
  }
}

function ensureAccount(ledger, handle) {
  if (!ledger[handle]) {
    ledger[handle] = {
      handle,
      verified_coins: 0,
      redeemed_coins: 0,
      pending_redemption_coins: 0,
      verified_submissions: 0,
      pending_submissions: 0,
    };
  }
  return ledger[handle];
}

function sanitizeAccount(acc, submissions, redemptions) {
  const availableCoins = Math.max(
    0,
    (acc.verified_coins || 0) - (acc.redeemed_coins || 0) - (acc.pending_redemption_coins || 0),
  );
  const pendingCoins = submissions
    .filter((s) => s.handle === acc.handle && s.status === 'pending')
    .reduce((sum, s) => sum + (s.potential_coins || 0), 0);

  return {
    handle: acc.handle,
    verified_coins: acc.verified_coins || 0,
    pending_coins: pendingCoins,
    redeemed_coins: acc.redeemed_coins || 0,
    pending_redemption_coins: acc.pending_redemption_coins || 0,
    available_coins: availableCoins,
    usd_credit_value: coinsToUsd(availableCoins),
    verified_submissions: acc.verified_submissions || 0,
    pending_submissions: acc.pending_submissions || 0,
    submissions: submissions.filter((s) => s.handle === acc.handle).slice(0, 20),
    redemptions: redemptions
      .filter((r) => r.handle === acc.handle)
      .slice(0, 20)
      .map(({ malibu_contact, ...pub }) => pub),
  };
}

export function createRewardsStore({ fetchFn = fetch, memoryState = defaultMemoryState } = {}) {
  return {
    async getOverview({ handle = null } = {}) {
      const ctx = await loadState(memoryState, fetchFn);
      const { submissions, ledger, redemptions } = ctx.state;

      const leaderboard = Object.values(ledger)
        .filter((acc) => (acc.verified_coins || 0) > 0)
        .sort((a, b) => {
          if (b.verified_coins !== a.verified_coins) return b.verified_coins - a.verified_coins;
          return (b.verified_submissions || 0) - (a.verified_submissions || 0);
        })
        .slice(0, 25)
        .map((acc, idx) => ({
          rank: idx + 1,
          handle: acc.handle,
          verified_coins: acc.verified_coins,
          usd_value: coinsToUsd(acc.verified_coins),
          verified_submissions: acc.verified_submissions || 0,
        }));

      const normHandle = handle ? normalizeHandle(handle) : null;
      const account = normHandle
        ? sanitizeAccount(
            ledger[normHandle] || {
              handle: normHandle,
              verified_coins: 0,
              redeemed_coins: 0,
              pending_redemption_coins: 0,
              verified_submissions: 0,
              pending_submissions: 0,
            },
            submissions,
            redemptions,
          )
        : null;

      return {
        schema: 'uncensoredindex/rewards-v1',
        storage: ctx.storage,
        schedule: REWARD_SCHEDULE,
        totals: {
          total_submissions: submissions.length,
          pending_submissions: submissions.filter((s) => s.status === 'pending').length,
          verified_submissions: submissions.filter((s) => s.status === 'verified').length,
          total_coins_awarded: Object.values(ledger).reduce((s, a) => s + (a.verified_coins || 0), 0),
          total_redemptions: redemptions.length,
        },
        leaderboard,
        recent_submissions: submissions.slice(0, 25),
        account,
      };
    },

    async createSubmission(validated) {
      const ctx = await loadState(memoryState, fetchFn);
      const id = `sub_${randomBytes(6).toString('hex')}`;
      const submission = {
        id,
        type: validated.type,
        handle: validated.handle,
        provider_name: validated.provider_name,
        model_id: validated.model_id,
        source_url: validated.source_url,
        notes: validated.notes,
        status: 'pending',
        potential_coins: validated.potential_coins,
        awarded_coins: 0,
        created_at: new Date().toISOString(),
        verified_at: null,
      };

      ctx.state.submissions.unshift(submission);
      const acc = ensureAccount(ctx.state.ledger, validated.handle);
      acc.pending_submissions = (acc.pending_submissions || 0) + 1;

      await persistState(ctx, fetchFn);
      return {
        storage: ctx.storage,
        submission,
        github_issue_url: buildGitHubSubmissionUrl(submission),
      };
    },

    async approveSubmission({ submissionId, decision = 'verified', customCoins = null }) {
      if (!['verified', 'rejected'].includes(decision)) {
        throw new Error('Decision must be verified or rejected');
      }
      const ctx = await loadState(memoryState, fetchFn);
      const sub = ctx.state.submissions.find((s) => s.id === submissionId);
      if (!sub) {
        const err = new Error('Submission not found');
        err.code = 'submission_not_found';
        err.status = 404;
        throw err;
      }
      if (sub.status !== 'pending') {
        const err = new Error(`Submission already ${sub.status}`);
        err.code = 'already_reviewed';
        err.status = 409;
        throw err;
      }

      const acc = ensureAccount(ctx.state.ledger, sub.handle);
      acc.pending_submissions = Math.max(0, (acc.pending_submissions || 1) - 1);

      sub.status = decision;
      sub.verified_at = new Date().toISOString();

      if (decision === 'verified') {
        const award =
          customCoins != null && Number.isFinite(Number(customCoins)) && Number(customCoins) > 0
            ? Math.floor(Number(customCoins))
            : sub.potential_coins;
        sub.awarded_coins = award;
        acc.verified_coins = (acc.verified_coins || 0) + award;
        acc.verified_submissions = (acc.verified_submissions || 0) + 1;
      } else {
        sub.awarded_coins = 0;
      }

      await persistState(ctx, fetchFn);
      return {
        storage: ctx.storage,
        submission: sub,
        account: sanitizeAccount(acc, ctx.state.submissions, ctx.state.redemptions),
      };
    },

    async requestRedemption({ handle, coins, malibuContact }) {
      const normHandle = normalizeHandle(handle);
      if (!normHandle) {
        const err = new Error('Valid handle is required');
        err.code = 'invalid_handle';
        err.status = 400;
        throw err;
      }
      const nCoins = Number(coins);
      if (
        !Number.isInteger(nCoins) ||
        nCoins < REWARD_SCHEDULE.min_redeem_coins ||
        nCoins % REWARD_SCHEDULE.redeem_step_coins !== 0
      ) {
        const err = new Error(
          `Redeem at least ${REWARD_SCHEDULE.min_redeem_coins} Coins in multiples of ${REWARD_SCHEDULE.redeem_step_coins}.`,
        );
        err.code = 'invalid_coins_amount';
        err.status = 400;
        throw err;
      }

      const contact = String(malibuContact || '').trim();
      if (contact.length < 4 || contact.length > 160 || !contact.includes('@')) {
        const err = new Error('Provide the email address registered on your Malibu account.');
        err.code = 'invalid_malibu_contact';
        err.status = 400;
        throw err;
      }

      const ctx = await loadState(memoryState, fetchFn);
      const acc = ensureAccount(ctx.state.ledger, normHandle);
      const available =
        (acc.verified_coins || 0) - (acc.redeemed_coins || 0) - (acc.pending_redemption_coins || 0);

      if (available < nCoins) {
        const err = new Error(`Insufficient verified Coins (${available} available, ${nCoins} requested).`);
        err.code = 'insufficient_coins';
        err.status = 409;
        throw err;
      }

      acc.pending_redemption_coins = (acc.pending_redemption_coins || 0) + nCoins;
      const redemption = {
        id: `rdm_${randomBytes(6).toString('hex')}`,
        handle: normHandle,
        coins: nCoins,
        usd_value: coinsToUsd(nCoins),
        malibu_contact: contact,
        status: 'pending_fulfillment',
        created_at: new Date().toISOString(),
      };
      ctx.state.redemptions.unshift(redemption);

      await persistState(ctx, fetchFn);
      const { malibu_contact, ...publicRedemption } = redemption;
      return {
        storage: ctx.storage,
        redemption: publicRedemption,
        account: sanitizeAccount(acc, ctx.state.submissions, ctx.state.redemptions),
      };
    },
  };
}

export const defaultRewardsStore = createRewardsStore();
