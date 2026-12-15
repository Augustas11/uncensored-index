import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createRewardsStore } from '../api/_rewards-store.mjs';
import { createV1Handler } from '../api/v1.mjs';
import {
  coinsToUsd,
  normalizeHandle,
  REWARD_SCHEDULE,
  validatePublicHttpsUrl,
  validateSubmissionPayload,
} from '../public/lib/rewards.mjs';

const TS = '2026-12-15T07:00:00.000Z';

function makeMockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 0,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    end(chunk = '') {
      body += chunk;
    },
    getBody() {
      return body;
    },
  };
}

test('reward URL validator blocks SSRF/local targets and allows public HTTPS URLs', () => {
  assert.equal(validatePublicHttpsUrl('https://api.example-llm.ai/v1/models'), 'https://api.example-llm.ai/v1/models');
  assert.equal(validatePublicHttpsUrl('http://api.example-llm.ai/v1/models'), null);
  assert.equal(validatePublicHttpsUrl('https://localhost/v1/models'), null);
  assert.equal(validatePublicHttpsUrl('https://127.0.0.1/models'), null);
  assert.equal(validatePublicHttpsUrl('https://169.254.169.254/latest'), null);
  assert.equal(validatePublicHttpsUrl('https://10.0.0.5/models'), null);
  assert.equal(validatePublicHttpsUrl('https://192.168.1.1/models'), null);
  assert.equal(validatePublicHttpsUrl('https://user:pass@api.example-llm.ai/models'), null);

  assert.equal(normalizeHandle('@Alice_Dev.1'), 'alice_dev.1');
  assert.equal(normalizeHandle('x'), null);
  assert.equal(coinsToUsd(500), 5.0);
  assert.equal(REWARD_SCHEDULE.coins_per_usd, 100);
});

test('submission validation rejects already-indexed providers and models with 409', () => {
  const snapshot = {
    records: [
      {
        provider: 'chutes',
        provider_label: 'Chutes AI',
        model_id: 'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE',
      },
    ],
  };

  const dupProv = validateSubmissionPayload(
    {
      type: 'new_provider',
      handle: 'hunter1',
      provider_name: 'Malibu Mirror',
      source_url: 'https://malibu.tech/pricing-index.json',
    },
    snapshot,
  );
  assert.equal(dupProv.ok, false);
  assert.equal(dupProv.status, 409);
  assert.equal(dupProv.error, 'already_indexed');

  const dupModel = validateSubmissionPayload(
    {
      type: 'missing_model',
      handle: 'hunter1',
      provider_name: 'Chutes AI',
      model_id: 'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE',
      source_url: 'https://llm.chutes.ai/v1/models',
    },
    snapshot,
  );
  assert.equal(dupModel.ok, false);
  assert.equal(dupModel.status, 409);
  assert.equal(dupModel.error, 'already_indexed');
});

test('full rewards lifecycle: submit -> admin approve -> leaderboard -> redeem Malibu credits with privacy redaction', async () => {
  const store = createRewardsStore({
    memoryState: { submissions: [], ledger: {}, redemptions: [] },
  });
  const handler = createV1Handler({
    adminToken: 'test-admin-secret-token',
    rewardsStore: store,
    readFileFn: async () =>
      JSON.stringify({ schema: 'uncensoredindex/v2', generated_at: TS, sources: [], records: [] }),
    fetchFn: async () => {
      throw new Error('offline');
    },
  });

  const call = async (url, method = 'GET', body = null, headers = {}) => {
    const res = makeMockRes();
    await handler({ method, url, body, headers }, res);
    return { status: res.statusCode, json: JSON.parse(res.getBody()) };
  };

  // 1. Initial rewards state starts honestly empty
  const initRes = await call('/api/v1/rewards');
  assert.equal(initRes.status, 200);
  assert.deepEqual(initRes.json.leaderboard, []);
  assert.equal(initRes.json.totals.total_submissions, 0);

  // 2. Submit a new provider -> 201 pending (+500 potential Coins, 0 verified)
  const subRes = await call('/api/v1/submissions', 'POST', {
    type: 'new_provider',
    handle: '@TopHunter',
    provider_name: 'Nebius Uncensored Cloud',
    source_url: 'https://api.studio.nebius.example/v1/models',
    notes: 'Supports DeepSeek V4.1 Flash Abliterated',
  });
  assert.equal(subRes.status, 201);
  assert.equal(subRes.json.submission.status, 'pending');
  assert.equal(subRes.json.submission.potential_coins, 500);
  assert.equal(subRes.json.submission.awarded_coins, 0);
  assert.match(subRes.json.github_issue_url, /github\.com\/Augustas11\/uncensored-index\/issues\/new/);
  const subId = subRes.json.submission.id;

  // 3. Unauthenticated approval must fail with 401
  const badAuth = await call(
    '/api/v1/rewards/approve',
    'POST',
    { submission_id: subId, decision: 'verified' },
    { authorization: 'Bearer wrong-token' },
  );
  assert.equal(badAuth.status, 401);

  // 4. Cannot redeem before approval
  const earlyRedeem = await call('/api/v1/rewards/redeem', 'POST', {
    handle: 'tophunter',
    coins: 500,
    malibu_contact: 'hunter@example.com',
  });
  assert.equal(earlyRedeem.status, 409);
  assert.equal(earlyRedeem.json.error, 'insufficient_coins');

  // 5. Maintainer approves submission -> credits 500 Coins & adds to leaderboard
  const approveRes = await call(
    '/api/v1/rewards/approve',
    'POST',
    { submission_id: subId, decision: 'verified' },
    { authorization: 'Bearer test-admin-secret-token' },
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.json.submission.status, 'verified');
  assert.equal(approveRes.json.submission.awarded_coins, 500);
  assert.equal(approveRes.json.account.available_coins, 500);

  // 6. Double-approval is rejected cleanly (409)
  const dupApprove = await call(
    '/api/v1/rewards/approve',
    'POST',
    { submission_id: subId, decision: 'verified' },
    { authorization: 'Bearer test-admin-secret-token' },
  );
  assert.equal(dupApprove.status, 409);

  // 7. Reject redemption under 500 Coins
  const lowRedeem = await call('/api/v1/rewards/redeem', 'POST', {
    handle: 'tophunter',
    coins: 100,
    malibu_contact: 'hunter@example.com',
  });
  assert.equal(lowRedeem.status, 400);

  // 8. Valid redemption of 500 Coins -> $5.00 Malibu API credit voucher
  const redeemRes = await call('/api/v1/rewards/redeem', 'POST', {
    handle: 'tophunter',
    coins: 500,
    malibu_contact: 'hunter@example.com',
  });
  assert.equal(redeemRes.status, 201);
  assert.equal(redeemRes.json.redemption.coins, 500);
  assert.equal(redeemRes.json.redemption.usd_value, 5);
  assert.equal(redeemRes.json.redemption.malibu_contact, undefined);
  assert.equal(redeemRes.json.account.available_coins, 0);

  // 9. Public handle lookup shows leaderboard & redacts private malibu_contact
  const afterRes = await call('/api/v1/rewards?handle=tophunter');
  assert.equal(afterRes.status, 200);
  assert.equal(afterRes.json.leaderboard[0].handle, 'tophunter');
  assert.equal(afterRes.json.leaderboard[0].verified_coins, 500);
  assert.equal(afterRes.json.account.redemptions.length, 1);
  assert.equal(afterRes.json.account.redemptions[0].malibu_contact, undefined);
});

test('public/index.html renders prominent Submit CTA, modal, and Rewards tab', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="submit-cta-bar"/);
  assert.match(html, /id="submit-dialog"/);
  assert.match(html, /id="panel-rewards"/);
  assert.match(html, /Exchange Coins for Malibu API Credits/);
});
