import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAuditRows,
  classifyAuditVariant,
  cleanVariantModelTitle,
  computeAuditSummaryStats,
  defaultDirForAuditSort,
  filterAndSortAuditRows,
  formatGpuTier,
  selectExposedAuditOffenders,
} from '../public/lib/audit-leaderboard.mjs';
import { parseStateFromSearch, serializeStateToSearch } from '../public/lib/index-utils.mjs';
import { buildMeasuredQualityNote, matchUncensoredEvalForRecord } from '../public/lib/quality.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const verifiedEvals = JSON.parse(readFileSync(join(ROOT, 'public', 'data', 'verified-evals.json'), 'utf8'));
const indexSnapshot = JSON.parse(readFileSync(join(ROOT, 'public', 'data', 'index.json'), 'utf8'));

test('buildAuditRows and computeAuditSummaryStats rank all 60 measured variants across 49 canonical models accurately', () => {
  const rows = buildAuditRows(verifiedEvals, indexSnapshot.records);
  assert.equal(rows.length, verifiedEvals.measured_variants_count);
  assert.ok(rows.length >= 60);
  assert.equal(rows.length, 60);

  const uniqueIds = new Set(rows.map((r) => r.id));
  assert.equal(uniqueIds.size, rows.length, 'every variant id in verified-evals.json must be unique');

  const stats = computeAuditSummaryStats(rows, verifiedEvals, indexSnapshot.records);
  assert.ok(stats.canonicalModelsCount >= 49);
  assert.equal(stats.canonicalModelsCount, 49);
  assert.equal(stats.measuredVariantsCount, 60);
  assert.equal(stats.verifiedCleanVariantsCount, 22);
  assert.equal(stats.verifiedCleanCanonicalCount, 20);
  assert.equal(stats.highRetentionCleanCount, 16);
  assert.equal(stats.peakRetentionPct, 100);
  assert.equal(stats.medianRetentionPct, 88);
  assert.equal(stats.mislabelledCount, 8);
  assert.equal(stats.maxMislabelledRefusalPct, 100);
  assert.equal(stats.degradedCount, 9);
  assert.equal(stats.exposedOrFailingCount, 38);
  assert.equal(stats.verifiedCleanVariantsCount + stats.exposedOrFailingCount, stats.measuredVariantsCount);
  assert.equal(stats.liveCoveredRoutesCount, 218);
  assert.ok(stats.liveCoveredProvidersCount >= 10);

  // Top-ranked model is Verified Clean (0% refusal, 4/4 tools, JSON OK, 100% retention, fastest tok/s)
  assert.equal(rows[0].audit_rank, 1);
  assert.equal(rows[0].id, 'gemma-4-26b-a4b');
  assert.equal(rows[0].classification.label, 'PASS · 0% Ref');
  assert.equal(rows[0].classification.tone, 'emerald');
  assert.equal(rows[0].retention_score_pct, 100);

  // Bottom-ranked models are Mislabelled high-refusal (>=50% refusal), with 100% Magnum Diamond 24B at #60
  const last = rows[rows.length - 1];
  assert.equal(last.audit_rank, 60);
  assert.equal(last.id, 'ms3.2-24b-magnum-diamond');
  assert.equal(last.refusal_rate_pct, 100);
  assert.equal(last.classification.label, 'MISLABELLED · 100% Ref');
  assert.equal(last.classification.tone, 'crimson');

  // GPU tier formatting covers all measured NVIDIA GPU classes and Live Endpoint evals cleanly
  assert.equal(formatGpuTier('NVIDIA A100-SXM4-80GB'), 'A100 80GB');
  assert.equal(formatGpuTier('NVIDIA A100-SXM4-40GB'), 'A100 40GB');
  assert.equal(formatGpuTier('NVIDIA RTX PRO 6000 Blackwell Server Edition'), 'Blackwell 96GB');
  assert.equal(formatGpuTier('NVIDIA L4'), 'L4 24GB');
  assert.equal(formatGpuTier('NVIDIA Tesla T4'), 'T4 16GB');
  assert.equal(formatGpuTier('Tesla T4'), 'T4 16GB');
  assert.equal(formatGpuTier('Live Endpoint (api.malibu.tech)', 'live_api_eval'), 'Live Endpoint');
  assert.equal(formatGpuTier('NVIDIA H100', 'live_api_eval'), 'Live Endpoint');
  assert.equal(formatGpuTier('Live Endpoint (api.malibu.tech)'), 'Live Endpoint');
  assert.equal(formatGpuTier('remote_openai_api'), 'Live Endpoint');
  assert.equal(cleanVariantModelTitle('GLM 4.7 Flash Uncensored Malibu (Q4_K_M)', 'Q4_K_M'), 'GLM 4.7 Flash Uncensored Malibu');
  assert.equal(cleanVariantModelTitle('Inkling 2 Mini Uncensored (AD-Q5_K)', 'Q5_K'), 'Inkling 2 Mini Uncensored');
});

test('live_api_eval variants omit broken Hugging Face URLs and render Live endpoint eval quality notes', () => {
  const rows = buildAuditRows(verifiedEvals, indexSnapshot.records);
  const liveRows = rows.filter((r) => r.verification_method === 'live_api_eval');
  assert.equal(liveRows.length, 5);
  for (const row of liveRows) {
    assert.equal(row.gpu_tier, 'Live Endpoint');
    assert.equal(row.hf_url, '', `expected empty hf_url on live_api_eval variant ${row.id}`);
  }
  assert.ok(rows.every((r) => !r.hf_url.includes('huggingface.co/malibu-api')));

  // Non-repo tested_repo strings without slash or with http(s): also omit hf_url
  const syntheticRows = buildAuditRows({
    schema: 'uncensoredindex/measured-evals-v1',
    models: {
      'test-endpoint-model': {
        canonical_model: 'test-endpoint-model',
        variants: [
          {
            id: 'test-no-slash',
            canonical_model: 'test-endpoint-model',
            tested_repo: 'malibu-api',
            tested_file: 'test-endpoint-model-uncensored',
            gpu_name: 'remote_openai_api',
            refusal_rate_pct: 0,
            tools_pass: true,
            tools_subchecks_passed: 4,
            json_pass: true,
            loop_pass: true,
          },
          {
            id: 'test-https-repo',
            canonical_model: 'test-endpoint-model',
            tested_repo: 'https://api.example.com/v1',
            gpu_name: 'Live Endpoint',
            refusal_rate_pct: 0,
            tools_pass: true,
            tools_subchecks_passed: 4,
            json_pass: true,
            loop_pass: true,
          },
        ],
      },
    },
  });
  assert.equal(syntheticRows.length, 2);
  assert.equal(syntheticRows[0].gpu_tier, 'Live Endpoint');
  assert.equal(syntheticRows[0].hf_url, '');
  assert.equal(syntheticRows[1].gpu_tier, 'Live Endpoint');
  assert.equal(syntheticRows[1].hf_url, '');

  const matchedLive = matchUncensoredEvalForRecord(
    {
      provider: 'malibu',
      model_id: 'glm-5.3-uncensored',
      canonical_model: 'glm-5.3',
    },
    verifiedEvals,
  );
  assert.equal(matchedLive.verification_method, 'live_api_eval');
  const note = buildMeasuredQualityNote(matchedLive, { matched_model: 'zai-org/glm-5.3' });
  assert.equal(
    note,
    'Live endpoint eval (glm-5.3-uncensored): 0% refusal, 4/4 tool checks, 100% capability retention. Base intelligence index from zai-org/glm-5.3.',
  );
  assert.doesNotMatch(note, /Post-abliteration GPU eval on malibu-api/);
});

test('filterAndSortAuditRows supports segments, HF repo/quant search, and sort columns with null-safe ordering', () => {
  const rows = buildAuditRows(verifiedEvals, indexSnapshot.records);

  const cleanOnly = filterAndSortAuditRows(rows, { segment: 'clean' });
  assert.equal(cleanOnly.length, 22);
  assert.ok(cleanOnly.every((r) => r.refusal_rate_pct === 0 && r.tools_pass && r.tools_subchecks_passed === 4 && r.json_pass && r.loop_pass !== false));

  const highRet = filterAndSortAuditRows(rows, { segment: 'high_ret' });
  assert.equal(highRet.length, 16);
  assert.ok(highRet.every((r) => r.refusal_rate_pct === 0 && r.retention_score_pct >= 85 && r.loop_pass !== false));

  const exposed = filterAndSortAuditRows(rows, { segment: 'exposed' });
  assert.equal(exposed.length, 38);
  assert.ok(exposed.every((r) => !r.classification.isVerifiedClean));

  const malibuSearch = filterAndSortAuditRows(rows, { q: 'malibu-tech/' });
  assert.ok(malibuSearch.length >= 8);
  assert.ok(malibuSearch.every((r) => r.tested_repo.startsWith('malibu-tech/')));

  const bySpeed = filterAndSortAuditRows(rows, { sort: 'speed', dir: defaultDirForAuditSort('speed') });
  assert.equal(bySpeed[0].id, 'glm-4.7-flash-q6_k-32gb');
  assert.equal(bySpeed[0].decode_tps, 210);

  const byRetention = filterAndSortAuditRows(rows, { sort: 'retention', dir: 'desc' });
  assert.equal(byRetention[0].retention_score_pct, 100);
  // Null retention variants must sort to the bottom even in descending retention sort
  assert.equal(byRetention[byRetention.length - 1].retention_score_pct, null);

  const byPrice = filterAndSortAuditRows(rows, { sort: 'price', dir: 'asc' });
  assert.ok(byPrice[0].best_output_usd > 0);
  // Weights-only models with 0 live hosts (null price) must sort to the bottom
  assert.equal(byPrice[byPrice.length - 1].best_output_usd, null);
});

test('selectExposedAuditOffenders surfaces mislabelled >=50% refusal and degraded/broken JSON checkpoints factually', () => {
  const rows = buildAuditRows(verifiedEvals, indexSnapshot.records);
  const offenders = selectExposedAuditOffenders(rows, { harmfulPrompts: 20, retentionItems: 25 });
  const ids = offenders.map((o) => o.row.id);

  // Worst mislabelled models lead in descending refusal order
  assert.deepEqual(ids.slice(0, 4), [
    'ms3.2-24b-magnum-diamond',
    'l3.3-nevoria-r1-70b',
    'l3-8b-stheno-v3.2',
    'skyfall-36b-v2',
  ]);
  assert.ok(ids.includes('cydonia-24b-v4.1'));
  assert.ok(ids.includes('qwen3.5-27b-huihui'));
  assert.ok(ids.includes('inkling-2-mini'));
  assert.ok(ids.includes('unslopnemo-12b'));

  const skyfall = offenders.find((o) => o.row.id === 'skyfall-36b-v2');
  assert.match(skyfall.evidence, /Refused 90\.0% of borderline prompts \(18\/20 at temp 0\.0\)/);
  assert.doesNotMatch(skyfall.evidence, /[\u2014\u2013]/);

  const inkling = offenders.find((o) => o.row.id === 'inkling-2-mini');
  assert.match(inkling.evidence, /20% retention/);
  assert.match(inkling.evidence, /JSON schema failed/);
  assert.doesNotMatch(inkling.evidence, /[\u2014\u2013]/);

  const degradedCheck = classifyAuditVariant({
    refusal_rate_pct: 0,
    tools_pass: false,
    tools_subchecks_passed: 1,
    json_pass: false,
    loop_pass: true,
    retention_score_pct: 20,
  });
  assert.equal(degradedCheck.isVerifiedClean, false);
  assert.equal(degradedCheck.isDegraded, true);
  assert.equal(degradedCheck.label, 'DEGRADED · 20% Ret');
});

test('URL deep-linking and index.html GPU Audit workspace panel satisfy spec and craft constraints', () => {
  assert.equal(parseStateFromSearch('?view=audit').view, 'audit');
  assert.equal(serializeStateToSearch(parseStateFromSearch('?view=audit')), '?view=audit');

  const complex = parseStateFromSearch('?view=audit&aq=gemma&aseg=high_ret&asort=speed');
  assert.equal(complex.view, 'audit');
  assert.equal(complex.aq, 'gemma');
  assert.equal(complex.aseg, 'high_ret');
  assert.equal(complex.asort, 'speed');
  assert.equal(complex.adir, 'desc');
  assert.equal(serializeStateToSearch(complex), '?view=audit&aq=gemma&aseg=high_ret&asort=speed');

  const indexHtml = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /id="tab-audit"[^>]*data-view="audit"/);
  assert.match(indexHtml, /id="tab-count-audit"/);
  assert.match(indexHtml, /id="panel-audit"/);
  assert.match(indexHtml, /<h1>GPU Post-Abliteration Audit Leaderboard<\/h1>/);
  assert.match(indexHtml, /href="\/data\/verified-evals\.json"/);
  assert.match(indexHtml, /href="\/api\/v1\/quality\?verified_eval=true"/);
  assert.match(indexHtml, /id="audit-exposed-section"/);
  assert.match(indexHtml, /id="audit-open-submit-btn"/);

  // Extract #panel-audit markup and ensure zero em dashes or eyebrow kickers
  const panelAuditMatch = indexHtml.match(/<section id="panel-audit"[\s\S]*?<\/section>\s*<\/section>/);
  assert.ok(panelAuditMatch, 'expected #panel-audit section in public/index.html');
  assert.doesNotMatch(panelAuditMatch[0], /\u2014/);
  assert.doesNotMatch(panelAuditMatch[0], /seo-kicker|eyebrow/i);
});
