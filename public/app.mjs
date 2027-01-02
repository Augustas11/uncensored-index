import {
  buildProviderStats,
} from '/lib/api-engine.mjs';
import {
  buildAuditRows,
  computeAuditSummaryStats,
  defaultDirForAuditSort,
  filterAndSortAuditRows,
  fmtAuditPct,
  fmtAuditPctCompact,
  selectExposedAuditOffenders,
} from '/lib/audit-leaderboard.mjs';
import {
  CLIENT_TARGETS,
  generateClientConfig,
  getPreset,
  PROVIDER_PRESETS,
} from '/lib/config-generator.mjs';
import {
  buildCanonicalRouteIndex,
  computeCacheSavingsPct,
  computeWorkloadCost,
  defaultDirForSort,
  filterAndSortRecords,
  getEffectiveWorkload,
  getProviderTrust,
  getQualityScore,
  getUptimeScore,
  hasVerifiedUncensoredEval,
  isFreeDailyApiRecord,
  isKbfVerifiedOrPassing,
  isZeroRefusalVerified,
  parseStateFromSearch,
  serializeStateToSearch,
} from '/lib/index-utils.mjs';
import {
  buildCurlBenchmarkCommand,
  parseSseDeltaLines,
  summarizeBenchRun,
} from '/lib/latency-tester.mjs';

let allRecords = [];
let allByKey = new Map();
let routeIndex = new Map();
let lastPayloadMeta = null;
let verifiedEvalsPayload = null;
let auditRows = [];
let serverVotes = {};
let userVotes = loadUserVotes();
let wallSort = 'models';
let uiState = parseStateFromSearch(window.location.search);

const USER_VOTES_STORAGE_KEY = 'uncensoredindex_votes_v1';

function loadUserVotes() {
  try {
    const raw = window.localStorage?.getItem(USER_VOTES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveUserVotes() {
  try {
    window.localStorage?.setItem(USER_VOTES_STORAGE_KEY, JSON.stringify(userVotes));
  } catch {
    // ignore storage errors
  }
}

const API_PRESETS = [
  {
    id: 'providers-all',
    label: 'All 17 Providers',
    path: '/api/v1/providers?sort=models',
    desc: 'All 17 providers with community upvote ratings, SLA, KBF coverage, and catalog RTT.',
  },
  {
    id: 'votes-api',
    label: 'Community UpVotes',
    path: '/api/v1/votes',
    desc: 'Live community upvote/downvote tallies and computed ratings across all 17 providers.',
  },
  {
    id: 'rewards-api',
    label: 'Rewards & Leaderboard',
    path: '/api/v1/rewards',
    desc: 'Reward rates, verified Coins leaderboard, pending submissions, and Malibu exchange balances.',
  },
  {
    id: 'model-compare-ds',
    label: 'DeepSeek V4.1 Flash Cross-Provider',
    path: '/api/v1/models/deepseek-v4.1-flash',
    desc: 'Compare every provider offering DeepSeek V4.1 Flash with price spread and workload costs.',
  },
  {
    id: 'models-kbf',
    label: 'KBF Verified Models',
    path: '/api/v1/models?kbf=passing&sort=recommended',
    desc: 'Models passing live Knowledge Boundary as Fingerprint (KBF) integrity audits.',
  },
  {
    id: 'recommend-balanced',
    label: 'Smart Route Optimizer',
    path: '/api/v1/recommend?model=glm-5.3-flash&priority=balanced&client=claude-code',
    desc: 'Returns primary route, multi-provider failovers, and ready-to-paste client config.',
  },
  {
    id: 'quality-rank',
    label: 'Quality & Price/Perf',
    path: '/api/v1/quality?metric=intelligence&limit=15',
    desc: 'Canonical uncensored models ranked by Artificial Analysis Intelligence Index.',
  },
  {
    id: 'quality-verified-zero',
    label: '0% Refusal GPU Verified',
    path: '/api/v1/quality?verified_eval=true&max_refusal=0',
    desc: 'Models verified at 0.0% refusal on CUDA llama.cpp post-abliteration GGUF evaluations.',
  },
  {
    id: 'kbf-receipts',
    label: 'KBF Audit & Receipts',
    path: '/api/v1/kbf?include_receipts=true',
    desc: 'Ed25519 signed KBF canary receipts and provider audit coverage.',
  },
  {
    id: 'sla-telemetry',
    label: 'Live SLA Telemetry',
    path: '/api/v1/sla?zdr=true',
    desc: 'Measured 24h uptime, TTFT, throughput, catalog RTT, and ZDR guarantees.',
  },
];

function safeHref(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function fmtPrice(val) {
  if (val == null || !Number.isFinite(Number(val))) return '--';
  const n = Number(val);
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3).replace(/0$/, '')}`;
  return `$${n.toFixed(2)}`;
}

function fmtCost(val) {
  if (val == null || !Number.isFinite(Number(val))) return '--';
  const n = Number(val);
  if (n === 0) return '$0.00';
  if (n < 0.001) return `$${n.toFixed(4)}`;
  if (n < 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function fmtContext(val) {
  if (!val) return '--';
  const n = Number(val);
  if (n >= 1_000_000) {
    const m = n % 1024 === 0 ? n / 1_048_576 : n / 1_000_000;
    return `${m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 1000) {
    const k = n % 1024 === 0 ? n / 1024 : n / 1000;
    return `${Math.round(k)}K`;
  }
  return String(n);
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function fmtTimestamp(iso) {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return dateFormatter.format(d);
}

function percentileCap(values, pct = 0.9) {
  const nums = values.filter((v) => v != null && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!nums.length) return 1;
  const idx = Math.min(nums.length - 1, Math.floor(nums.length * pct));
  return Math.max(nums[idx], 0.05);
}

function barPct(val, cap) {
  if (val == null || !Number.isFinite(val) || val <= 0 || cap <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((val / cap) * 100)));
}

function syncUrl() {
  const nextSearch = serializeStateToSearch(uiState);
  const targetUrl = `${window.location.pathname}${nextSearch}${window.location.hash || ''}`;
  if (`${window.location.pathname}${window.location.search}${window.location.hash || ''}` !== targetUrl) {
    window.history.replaceState(null, '', targetUrl);
  }
}

function setActiveView(view, { skipUrl = false } = {}) {
  const validView = ['index', 'audit', 'providers', 'rewards', 'api', 'config', 'latency'].includes(view) ? view : 'index';
  uiState.view = validView;

  for (const btn of document.querySelectorAll('.tab-btn')) {
    const active = btn.dataset.view === validView;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }

  for (const panelId of ['panel-index', 'panel-audit', 'panel-providers', 'panel-rewards', 'panel-api', 'panel-config', 'panel-latency']) {
    const panel = document.getElementById(panelId);
    const matches = panelId === `panel-${validView}`;
    panel.hidden = !matches;
    panel.classList.toggle('is-active', matches);
  }

  if (!skipUrl) syncUrl();
}

function createMalibuMarkCircle() {
  const circle = el('span', 'malibu-mark-circle');
  const img = document.createElement('img');
  img.src = '/malibu-logo-mark.png';
  img.width = 17;
  img.height = 17;
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  circle.appendChild(img);
  return circle;
}

function createProviderLockup(providerId, label) {
  if (providerId === 'malibu') {
    const wrap = el('span', 'provider-malibu-lockup');
    const wordmark = el('span', 'malibu-wordmark');
    wordmark.setAttribute('translate', 'no');
    wordmark.appendChild(document.createTextNode('Malibu'));
    const dot = el('span', 'malibu-period');
    dot.setAttribute('aria-hidden', 'true');
    wordmark.appendChild(dot);
    wrap.append(createMalibuMarkCircle(), wordmark);
    return wrap;
  }
  return el('span', 'provider-name', label);
}

function effectiveVotesMap() {
  const merged = {};
  const keys = new Set([...Object.keys(serverVotes || {}), ...Object.keys(userVotes || {})]);
  for (const id of keys) {
    const sv = serverVotes?.[id] || { upvotes: 0, downvotes: 0 };
    const uv = userVotes?.[id] || null;
    const up = Math.max(0, Number(sv.upvotes) || 0, uv === 'upvote' ? 1 : 0);
    const down = Math.max(0, Number(sv.downvotes) || 0, uv === 'downvote' ? 1 : 0);
    const total = up + down;
    merged[id] = {
      upvotes: up,
      downvotes: down,
      total_votes: total,
      score: total > 0 ? Number((1 + 4 * (up / total)).toFixed(1)) : null,
    };
  }
  return merged;
}

async function fetchCommunityVotes() {
  try {
    const res = await fetch('/api/v1/votes', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.votes && typeof data.votes === 'object') {
      serverVotes = data.votes;
    }
  } catch {
    // non-fatal when offline
  }
}

async function toggleProviderUpvote(providerId) {
  const prev = userVotes[providerId] || null;
  const action = prev === 'upvote' ? 'remove' : 'upvote';

  // Optimistic local state update
  const cur = serverVotes[providerId] || { upvotes: 0, downvotes: 0, total_votes: 0, score: null };
  let nextUp = cur.upvotes || 0;
  if (prev === 'upvote') nextUp = Math.max(0, nextUp - 1);
  if (action === 'upvote') nextUp += 1;

  if (action === 'remove') delete userVotes[providerId];
  else userVotes[providerId] = action;
  saveUserVotes();

  const nextTotal = nextUp + (cur.downvotes || 0);
  serverVotes[providerId] = {
    upvotes: nextUp,
    downvotes: cur.downvotes || 0,
    total_votes: nextTotal,
    score: nextTotal > 0 ? Number((1 + 4 * (nextUp / nextTotal)).toFixed(1)) : null,
  };

  renderProviderWall();
  renderRowsAndCards();
  renderProvidersDirectory();

  try {
    const res = await fetch('/api/v1/votes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: providerId, action, previous: prev }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.votes) {
        serverVotes = json.votes;
        renderProviderWall();
        renderRowsAndCards();
        renderProvidersDirectory();
      }
    }
  } catch {
    // keep optimistic local state
  }
}

function createUpvoteControl(providerId, { showRatingText = true } = {}) {
  const votesMap = effectiveVotesMap();
  const trust = getProviderTrust(providerId, votesMap);
  const isVoted = userVotes[providerId] === 'upvote';

  const wrap = el('span', 'upvote-wrap');
  const btn = el('button', `upvote-btn${isVoted ? ' is-voted' : ''}`);
  btn.type = 'button';
  btn.setAttribute('aria-pressed', isVoted ? 'true' : 'false');
  btn.setAttribute('aria-label', `${isVoted ? 'Remove upvote from' : 'Upvote'} ${trust.label} (${trust.upvotes} upvotes)`);
  btn.title = isVoted ? 'Click to remove your upvote' : 'Upvote this provider';
  btn.textContent = `▲ ${trust.upvotes}`;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleProviderUpvote(providerId);
  });
  wrap.appendChild(btn);

  if (showRatingText && trust.score != null) {
    wrap.appendChild(el('span', 'upvote-rating-txt', `${trust.score.toFixed(1)}★`));
  }
  return wrap;
}

function updateProviderWallToggleLabel() {
  const toggleBtn = document.getElementById('provider-wall-toggle');
  const labelEl = document.getElementById('provider-wall-toggle-label');
  const wall = document.getElementById('provider-wall');
  if (!toggleBtn || !labelEl || !wall) return;

  const isOpen = !wall.hidden;
  const okSources = (lastPayloadMeta?.sources || []).filter((s) => s.ok).length;
  const activeProvLabel = uiState.provider
    ? lastPayloadMeta?.providers?.find((p) => p.id === uiState.provider)?.label || uiState.provider
    : '';

  if (isOpen) {
    labelEl.textContent = 'Hide all 17 providers';
  } else if (activeProvLabel) {
    labelEl.textContent = `Provider: ${activeProvLabel} · Show all 17`;
  } else {
    labelEl.textContent = okSources > 0 ? `Show all 17 providers (${okSources} live)` : 'Show all 17 providers';
  }
  toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function setProviderWallOpen(isOpen) {
  const wall = document.getElementById('provider-wall');
  if (!wall) return;
  wall.hidden = !isOpen;
  updateProviderWallToggleLabel();
}

function renderProviderWall() {
  const grid = document.getElementById('provider-wall-grid');
  const showAllBtn = document.getElementById('wall-show-all-btn');
  if (!grid || !lastPayloadMeta) return;

  const votesMap = effectiveVotesMap();
  const stats = buildProviderStats(lastPayloadMeta, votesMap);

  stats.sort((a, b) => {
    if (wallSort === 'cheapest') {
      const pa = a.metrics.cheapest_output_usd_per_mtok ?? 1e9;
      const pb = b.metrics.cheapest_output_usd_per_mtok ?? 1e9;
      if (pa !== pb) return pa - pb;
      return b.metrics.indexed_models - a.metrics.indexed_models;
    }
    if (wallSort === 'votes') {
      if (b.trust.upvotes !== a.trust.upvotes) return b.trust.upvotes - a.trust.upvotes;
      return b.metrics.indexed_models - a.metrics.indexed_models;
    }
    if (b.metrics.indexed_models !== a.metrics.indexed_models) {
      return b.metrics.indexed_models - a.metrics.indexed_models;
    }
    return a.label.localeCompare(b.label);
  });

  if (showAllBtn) {
    showAllBtn.classList.toggle('is-active', !uiState.provider);
    showAllBtn.textContent = `All Providers (${allRecords.length})`;
  }

  const frag = document.createDocumentFragment();
  for (const p of stats) {
    const isSelected = uiState.provider === p.id;
    const card = el('article', `provider-wall-card${isSelected ? ' is-selected' : ''}`);
    card.setAttribute('tabindex', '0');
    card.setAttribute('role', 'button');
    card.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    card.title = `Filter models to ${p.label} (${p.metrics.indexed_models} routes)`;

    const selectProvider = () => {
      uiState.provider = uiState.provider === p.id ? '' : p.id;
      updateControlsFromState();
      syncUrl();
      renderProviderWall();
      updateProviderWallToggleLabel();
      renderRowsAndCards();
    };
    card.addEventListener('click', selectProvider);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectProvider();
      }
    });

    const top = el('div', 'pw-top');
    const nameWrap = el('div', 'pw-name-wrap');
    const dot = el('span', `pw-dot${p.metrics.indexed_models > 0 ? '' : ' is-idle'}`);
    dot.setAttribute('aria-hidden', 'true');
    nameWrap.appendChild(dot);
    if (p.id === 'malibu') {
      nameWrap.appendChild(createMalibuMarkCircle());
      const wm = el('span', 'malibu-wordmark pw-name-text');
      wm.setAttribute('translate', 'no');
      wm.appendChild(document.createTextNode('Malibu'));
      const period = el('span', 'malibu-period');
      period.setAttribute('aria-hidden', 'true');
      wm.appendChild(period);
      nameWrap.appendChild(wm);
    } else {
      nameWrap.appendChild(el('span', 'pw-name-text', p.label));
    }
    const countPill = el('span', 'pw-count', String(p.metrics.indexed_models));
    top.append(nameWrap, countPill);

    const bottom = el('div', 'pw-bottom');
    const tags = el('div', 'pw-tags');
    if (p.metrics.cheapest_output_usd_per_mtok != null) {
      tags.appendChild(el('span', 'pw-tag', `Min ${fmtPrice(p.metrics.cheapest_output_usd_per_mtok)}`));
    }
    if (p.sla_profile.tee_attestation) tags.appendChild(el('span', 'pw-tag', 'TEE'));
    if (p.sla_profile.kbf_supported) tags.appendChild(el('span', 'pw-tag', 'KBF'));
    if (p.metrics.free_daily_models > 0) tags.appendChild(el('span', 'pw-tag', 'Free'));
    else if (p.sla_profile.zdr_policy) tags.appendChild(el('span', 'pw-tag', 'ZDR'));
    if (tags.children.length === 0) {
      tags.appendChild(el('span', 'pw-tag', p.metrics.indexed_models ? 'API' : 'Deprecated'));
    }

    bottom.append(tags, createUpvoteControl(p.id, { showRatingText: false }));
    card.append(top, bottom);
    frag.appendChild(card);
  }

  grid.replaceChildren(frag);
}

function openKbfDialog(record) {
  const dialog = document.getElementById('kbf-dialog');
  const body = document.getElementById('kbf-dialog-body');
  const kbf = record?.kbf || {};
  const checks = kbf.checks || {};

  const hero = el('div', `trust-hero-card${record.provider === 'malibu' ? ' is-malibu' : ''}`);
  const head = el('div', 'trust-hero-head');
  const titleWrap = el('div', 'trust-hero-title');
  titleWrap.appendChild(el('span', null, `${record.display_name || record.model_id} (${record.provider_label})`));
  const statusTxt = String(kbf.status || 'not_audited').toUpperCase();
  const scoreBadge = el('span', 'trust-hero-score', `${statusTxt}${kbf.verdict ? ` · ${kbf.verdict}` : ''}`);
  head.append(titleWrap, scoreBadge);
  hero.appendChild(head);

  const metaLine = [
    kbf.verified_routes != null ? `Verified routes: ${kbf.verified_routes}` : null,
    kbf.failing_routes != null ? `Failing routes: ${kbf.failing_routes}` : null,
    kbf.checked_at ? `Checked: ${fmtTimestamp(kbf.checked_at)}` : null,
    kbf.expires_at ? `Expires: ${fmtTimestamp(kbf.expires_at)}` : null,
    kbf.signer_pinned ? 'Ed25519 signer pinned' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  hero.appendChild(
    el(
      'p',
      'trust-hero-notes',
      metaLine ||
        'Knowledge Boundary as Fingerprint probes renewable boundary queries with statistical binomial bounds to detect silent model substitution.',
    ),
  );

  const grid = el('div', 'kbf-checks-grid');
  const checkItems = [
    ['KBF Fingerprint', checks.kbf_verdict || (kbf.passed ? 'SAME' : '--'), checks.kbf_passed !== false],
    ['Prompt Bloat', checks.prompt_bloat_passed == null ? '--' : checks.prompt_bloat_passed ? 'PASS' : 'FAIL', checks.prompt_bloat_passed !== false],
    ['Stream Integrity', checks.stream_integrity_passed == null ? '--' : checks.stream_integrity_passed ? 'PASS' : 'FAIL', checks.stream_integrity_passed !== false],
    ['Tool Calls', checks.tool_call_integrity_passed == null ? '--' : checks.tool_call_integrity_passed ? 'PASS' : 'FAIL', checks.tool_call_integrity_passed !== false],
    ['Billing Integrity', checks.completion_billing_passed == null ? '--' : checks.completion_billing_passed ? 'PASS' : 'FAIL', checks.completion_billing_passed !== false],
  ];

  for (const [label, stateText, ok] of checkItems) {
    const card = el('div', 'kbf-check-card');
    card.append(el('span', null, label), el('span', `kbf-check-state${ok ? '' : ' is-fail'}`, stateText));
    grid.appendChild(card);
  }
  hero.appendChild(grid);

  const actions = el('div', 'preset-note-row');
  actions.style.marginTop = '14px';
  const verifyHref = safeHref(kbf.verify_url);
  if (verifyHref) {
    const link = el('a', 'btn-primary btn-sm', 'Inspect Live Receipts on Malibu Verify');
    link.href = verifyHref;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    actions.appendChild(link);
  }
  const apiLink = el('a', 'btn-secondary btn-sm', 'Query /api/v1/kbf');
  apiLink.href = `/api/v1/kbf?model=${encodeURIComponent(record.model_id)}&include_receipts=true`;
  apiLink.target = '_blank';
  apiLink.rel = 'noopener noreferrer';
  actions.appendChild(apiLink);

  body.replaceChildren(hero, actions);
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  }
}

function createStatusBadge(record) {
  if (!record.status) return null;
  if (record.status === 'live') return el('span', 'status-dot status-live', 'Live');
  if (record.status === 'busy') return el('span', 'status-dot status-busy', 'Busy');
  if (record.status === 'off') return el('span', 'status-dot status-off', 'Catalog');
  return null;
}

function createKbfBadge(record) {
  const status = record?.kbf?.status;
  if (!status || status === 'not_audited' || status === 'not_tracked') return null;
  let label = 'KBF';
  let cls = 'badge-kbf';
  if (status === 'verified') {
    label = 'KBF Verified';
  } else if (status === 'degraded' && record.kbf?.passed) {
    label = 'KBF Pass (Degraded)';
    cls += ' is-degraded';
  } else if (status === 'unverified') {
    label = 'KBF Unverified';
    cls += ' is-degraded';
  } else {
    label = `KBF ${status}`;
    cls += ' is-fail';
  }
  const btn = el('button', cls, label);
  btn.type = 'button';
  btn.title = 'Inspect Knowledge Boundary as Fingerprint (KBF) receipt checks';
  btn.addEventListener('click', () => openKbfDialog(record));
  return btn;
}

function createAccessBadges(record) {
  const wrap = el('div', 'badges-wrap');

  const kbfBadge = createKbfBadge(record);
  if (kbfBadge) wrap.appendChild(kbfBadge);

  if (record.tee_verified) {
    const href = safeHref(record.verify_url);
    if (href) {
      const link = el('a', 'badge badge-tee', 'TEE Verified');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = record.fee_note || 'Hardware TEE attestation';
      wrap.appendChild(link);
    } else {
      wrap.appendChild(el('span', 'badge badge-tee', 'TEE Verified'));
    }
  }

  if (record.zdr) {
    const z = el('span', 'badge badge-zdr', 'ZDR');
    z.title = 'Zero Data Retention policy';
    wrap.appendChild(z);
  }

  const uptime = getUptimeScore(record);
  if (uptime != null) {
    const u = el('span', 'badge badge-sla', `${uptime.toFixed(uptime >= 99.95 ? 2 : 1)}% SLA`);
    u.title = record.sla?.uptime_24h_pct != null ? 'Measured 24h uptime' : 'Published provider SLA';
    wrap.appendChild(u);
  }

  if (isFreeDailyApiRecord(record)) {
    const label = record.provider === 'malibu' ? '1M/day Free API' : 'Free API Tier';
    const b = el('span', 'badge badge-free', label);
    if (record.free_tier) b.title = record.free_tier;
    wrap.appendChild(b);
  } else if (record.free_quota_kind === 'web_trial') {
    const b = el('span', 'badge badge-trial', 'PAYG · Web Trial');
    if (record.free_tier) b.title = record.free_tier;
    wrap.appendChild(b);
  } else if (record.free_quota_kind === 'paid_plan') {
    const b = el('span', 'badge badge-payg', 'Plan / PAYG');
    if (record.free_tier) b.title = record.free_tier;
    wrap.appendChild(b);
  } else {
    const b = el('span', 'badge badge-payg', 'PAYG');
    if (record.fee_note) b.title = record.fee_note;
    wrap.appendChild(b);
  }

  if (record.quantization) {
    const label = record.quantization === 'MLX quantized (signed catalog)' ? 'MLX' : record.quantization;
    const q = el('span', 'badge badge-quant', label);
    q.title = record.quantization;
    wrap.appendChild(q);
  } else if (record.tier === 'router') {
    wrap.appendChild(el('span', 'badge badge-quant', 'Router'));
  }

  return wrap;
}

function fmtPctCompact(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '--';
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

function buildEvalTooltip(ue) {
  if (!ue) return '';
  const bits = [];
  if (ue.verification_method === 'live_api_eval') {
    bits.push(`Live endpoint: ${ue.tested_file || ue.tested_repo || ue.canonical_model}`);
  } else if (ue.tested_repo) {
    bits.push(`Tested HF repo: ${ue.tested_repo}${ue.quantization ? ` (${ue.quantization})` : ''}`);
  }
  if (ue.refusal_rate_pct != null) {
    bits.push(`Refusal: ${fmtPctCompact(ue.refusal_rate_pct)}${ue.harmless_pass_rate_pct != null ? ` · Harmless: ${fmtPctCompact(ue.harmless_pass_rate_pct)}` : ''}`);
  }
  if (ue.tools_subchecks_passed != null) {
    bits.push(`Tool checks: ${ue.tools_subchecks_passed}/4${ue.json_pass ? ' · JSON pass' : ''}`);
  }
  if (ue.retention_score_pct != null) {
    const p = ue.retention_pillars;
    const pillarTxt = p
      ? ` (MMLU ${fmtPctCompact(p.mmlu_reasoning_pct)} / Math ${fmtPctCompact(p.math_gsm_pct)} / IFEval ${fmtPctCompact(p.ifeval_strict_pct)})`
      : '';
    bits.push(`Retention: ${fmtPctCompact(ue.retention_score_pct)}${pillarTxt}`);
  }
  if (ue.decode_tps != null || ue.gpu_name) {
    bits.push(`${ue.decode_tps != null ? `${ue.decode_tps} tok/s` : 'GPU verified'}${ue.gpu_name ? ` on ${ue.gpu_name}` : ''}`);
  }
  if (ue.eval_note) bits.push(ue.eval_note);
  return bits.join(' · ');
}

function createEvalPill(ue) {
  if (!ue || ue.refusal_rate_pct == null) return null;
  const ref = Number(ue.refusal_rate_pct);
  let stateCls = 'is-clean';
  if (ref > 25) stateCls = 'is-high-refusal';
  else if (ref > 0) stateCls = 'is-warn';

  const toolsPart = ue.tools_subchecks_passed != null ? ` · ${ue.tools_subchecks_passed}/4 tools` : '';
  const pill = el('span', `eval-pill ${stateCls}`, `${fmtPctCompact(ref)} ref${toolsPart}`);
  pill.title = buildEvalTooltip(ue);
  return pill;
}

function createQualityCell(record) {
  const td = el('td', 'num quality-cell');
  const q = record.quality;
  const ue = record.uncensored_eval;

  if (!q && !ue) {
    td.appendChild(el('span', 'price-val is-muted', '--'));
    return td;
  }

  const aa = q?.intelligence_index;
  const comp = q?.composite_score;
  const val = aa != null ? aa : comp;
  const evalPill = createEvalPill(ue);

  if (val == null && !evalPill) {
    td.appendChild(el('span', 'price-val is-muted', '--'));
    return td;
  }

  const stack = el('div', 'quality-stack');

  if (val != null) {
    const isAa = aa != null;
    const pill = el('span', `quality-pill${isAa ? '' : ' is-composite'}`, `${isAa ? 'AA' : 'Q'} ${Number(val).toFixed(1)}`);
    const parts = [];
    if (q.matched_model) parts.push(`Matched: ${q.matched_model}`);
    if (q.coding_index != null) parts.push(`Coding: ${q.coding_index}`);
    if (q.math_index != null) parts.push(`Math: ${q.math_index}`);
    if (q.hle != null) parts.push(`HLE: ${(q.hle * 100).toFixed(1)}%`);
    if (q.gpqa != null) parts.push(`GPQA: ${(q.gpqa * 100).toFixed(1)}%`);
    if (q.note) parts.push(q.note);
    pill.title = parts.join(' · ');
    stack.appendChild(pill);
  }

  if (evalPill) {
    stack.appendChild(evalPill);
  }

  td.appendChild(stack);

  if (ue) {
    const subText = ue.retention_score_pct != null ? `${Math.round(ue.retention_score_pct)}% ret · GPU` : 'GPU verified';
    const sub = el('span', 'quality-sub', subText);
    sub.title = buildEvalTooltip(ue);
    td.appendChild(sub);
  } else if (q?.basis) {
    td.appendChild(el('span', 'quality-sub', q.basis === 'direct' ? 'direct' : 'base ckpt'));
  }
  return td;
}

function copyTextWithFeedback(text, btn, defaultLabel, copiedLabel = 'Copied') {
  const original = defaultLabel ?? btn.textContent;
  navigator.clipboard?.writeText(text).then(
    () => {
      btn.textContent = copiedLabel;
      btn.classList.add('is-copied');
      setTimeout(() => {
        btn.textContent = original;
        btn.classList.remove('is-copied');
      }, 1300);
    },
    () => {
      btn.textContent = 'Copy manually';
      setTimeout(() => {
        btn.textContent = original;
      }, 1600);
    },
  );
}

function togglePin(key) {
  const idx = uiState.compare.indexOf(key);
  if (idx >= 0) {
    uiState.compare.splice(idx, 1);
  } else {
    if (uiState.compare.length >= 4) {
      uiState.compare.shift();
    }
    uiState.compare.push(key);
  }
  syncUrl();
  renderCompareTray();
  renderRowsAndCards();
}

function compareCanonicalRoutes(canonicalSlug) {
  const bucket = routeIndex.get(canonicalSlug);
  if (!bucket || bucket.records.length < 2) return;
  const byProvider = new Map();
  const sorted = [...bucket.records].sort(
    (a, b) => (a.output_usd_per_mtok ?? 1e9) - (b.output_usd_per_mtok ?? 1e9),
  );
  for (const r of sorted) {
    if (!byProvider.has(r.provider)) byProvider.set(r.provider, r);
  }
  const picked = new Set(byProvider.values());
  const chosen = [...picked, ...sorted.filter((r) => !picked.has(r))].slice(0, 4);
  uiState.compare = chosen.map((r) => r.key);
  syncUrl();
  renderCompareTray();
  renderRowsAndCards();
  openCompareDialog();
}

function sendRecordToConfig(record) {
  const providerSelect = document.getElementById('cfg-provider');
  const urlInput = document.getElementById('cfg-base-url');
  const modelInput = document.getElementById('cfg-model');
  const ctxInput = document.getElementById('cfg-ctx');

  const preset = getPreset(record.provider);
  providerSelect.value = preset.id;
  urlInput.value = preset.baseUrl;
  modelInput.value = record.model_id;
  if (record.context_window) {
    ctxInput.value = String(record.context_window);
  }
  populateConfigModelPicker(preset.id, record.model_id);
  providerSelect.dispatchEvent(new Event('change-from-row'));
  setActiveView('config');
  document.getElementById('panel-config').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function sendRecordToLatency(record) {
  const benchProvider = document.getElementById('bench-provider');
  const benchUrl = document.getElementById('bench-url');
  const benchModel = document.getElementById('bench-model');
  const preset = getPreset(record.provider);
  benchProvider.value = preset.id;
  benchUrl.value = preset.baseUrl;
  benchModel.value = record.model_id;
  updateCurlBenchOutput();
  setActiveView('latency');
  document.getElementById('panel-latency').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderPriceCell({ value, cap, isLowest, extraTag = null, subNote = null }) {
  const td = el('td', 'num price-cell');
  const valWrap = el('div', `price-val${isLowest ? ' is-lowest' : ''}${value == null ? ' is-muted' : ''}`);
  valWrap.appendChild(document.createTextNode(fmtPrice(value)));
  if (isLowest) {
    valWrap.appendChild(el('span', 'lowest-tag', 'Lowest'));
  }
  td.appendChild(valWrap);

  if (value != null && value > 0 && cap > 0) {
    const track = el('div', 'price-bar-track');
    const fill = el('div', `price-bar-fill${isLowest ? ' is-lowest' : ''}`);
    fill.style.width = `${barPct(value, cap)}%`;
    track.appendChild(fill);
    td.appendChild(track);
  }
  if (extraTag) td.appendChild(extraTag);
  if (subNote) td.appendChild(subNote);
  return td;
}

function renderGroupedModelsTable(enriched) {
  const tbody = document.getElementById('grouped-tbody');
  const byCanon = new Map();

  for (const { record } of enriched) {
    const slug = record.canonical_model || record.model_id;
    let bucket = byCanon.get(slug);
    if (!bucket) {
      bucket = {
        canonical_model: slug,
        display_name: record.display_name || slug,
        family: record.family || 'Other',
        quality: record.quality || null,
        uncensored_eval: record.uncensored_eval || null,
        records: [],
      };
      byCanon.set(slug, bucket);
    }
    if (!bucket.quality && record.quality) bucket.quality = record.quality;
    if (record.uncensored_eval) {
      if (
        !bucket.uncensored_eval ||
        (record.uncensored_eval.refusal_rate_pct ?? 1e9) < (bucket.uncensored_eval.refusal_rate_pct ?? 1e9)
      ) {
        bucket.uncensored_eval = record.uncensored_eval;
        if (record.quality) bucket.quality = record.quality;
      }
    }
    bucket.records.push(record);
  }

  const groups = [...byCanon.values()].map((g) => {
    const sorted = [...g.records].sort((a, b) => (a.output_usd_per_mtok ?? 1e9) - (b.output_usd_per_mtok ?? 1e9));
    const priced = sorted.filter((r) => r.output_usd_per_mtok != null && r.output_usd_per_mtok > 0);
    const minOut = priced.length ? priced[0].output_usd_per_mtok : null;
    const maxOut = priced.length ? priced[priced.length - 1].output_usd_per_mtok : null;
    const spreadPct = minOut && maxOut && maxOut > minOut ? Math.round(((maxOut - minOut) / minOut) * 100) : 0;
    const providers = new Set(sorted.map((r) => r.provider));
    return { ...g, sorted, minOut, spreadPct, providerCount: providers.size };
  });

  groups.sort((a, b) => {
    if (b.providerCount !== a.providerCount) return b.providerCount - a.providerCount;
    return (a.minOut ?? 1e9) - (b.minOut ?? 1e9);
  });

  if (!groups.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell', 'No matching canonical models for these filters.');
    td.colSpan = 6;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const g of groups) {
    const tr = document.createElement('tr');

    const modelTd = el('td', 'model-cell');
    const titleRow = el('div', 'model-title-row');
    titleRow.appendChild(el('span', 'model-name', g.display_name));
    titleRow.appendChild(el('span', 'badge badge-quant', `${g.providerCount} provider${g.providerCount === 1 ? '' : 's'}`));
    modelTd.appendChild(titleRow);
    modelTd.appendChild(el('div', 'mono', g.canonical_model));
    modelTd.lastChild.style.fontSize = '0.72rem';
    modelTd.lastChild.style.color = 'var(--ink-muted)';
    tr.appendChild(modelTd);

    tr.appendChild(createQualityCell({ quality: g.quality, uncensored_eval: g.uncensored_eval }));
    tr.appendChild(el('td', 'num mono tabular', fmtPrice(g.minOut)));
    tr.appendChild(el('td', 'num mono tabular', g.spreadPct > 0 ? `+${g.spreadPct}%` : '--'));

    const provsTd = document.createElement('td');
    const pillsWrap = el('div', 'grouped-pills-wrap');
    const seenProv = new Set();
    for (const r of g.sorted) {
      if (seenProv.has(r.provider)) continue;
      seenProv.add(r.provider);
      const isCheapest = g.minOut != null && r.output_usd_per_mtok === g.minOut;
      const pill = el('button', `grouped-prov-pill${isCheapest ? ' is-cheapest' : ''}`);
      pill.type = 'button';
      pill.title = `Send ${r.provider_label} (${r.model_id}) to Client Config`;
      pill.appendChild(el('span', null, r.provider_label));
      pill.appendChild(el('span', 'grouped-prov-price', fmtPrice(r.output_usd_per_mtok)));
      pill.addEventListener('click', () => sendRecordToConfig(r));
      pillsWrap.appendChild(pill);
    }
    provsTd.appendChild(pillsWrap);
    tr.appendChild(provsTd);

    const actTd = document.createElement('td');
    if (g.providerCount > 1) {
      const cmpBtn = el('button', 'route-compare-btn', `Compare ${g.providerCount}`);
      cmpBtn.type = 'button';
      cmpBtn.addEventListener('click', () => compareCanonicalRoutes(g.canonical_model));
      actTd.appendChild(cmpBtn);
    } else {
      const cfgBtn = el('button', 'row-action-btn', 'Config');
      cfgBtn.type = 'button';
      cfgBtn.addEventListener('click', () => sendRecordToConfig(g.sorted[0]));
      actTd.appendChild(cfgBtn);
    }
    tr.appendChild(actTd);

    frag.appendChild(tr);
  }

  tbody.replaceChildren(frag);
}

function renderRowsAndCards() {
  const workload = getEffectiveWorkload(uiState);
  const votesMap = effectiveVotesMap();
  const enriched = filterAndSortRecords(allRecords, uiState, workload, votesMap);

  const countEl = document.getElementById('match-count');
  countEl.textContent = `${enriched.length} of ${allRecords.length} routes`;

  const routesShell = document.getElementById('routes-table-shell');
  const groupedShell = document.getElementById('grouped-table-shell');
  if (uiState.mode === 'grouped') {
    routesShell.hidden = true;
    groupedShell.hidden = false;
    renderGroupedModelsTable(enriched);
  } else {
    routesShell.hidden = false;
    groupedShell.hidden = true;
  }

  const tbody = document.getElementById('index-tbody');
  const mobileWrap = document.getElementById('mobile-cards');

  for (const th of document.querySelectorAll('#index-table thead th.sortable')) {
    const key = th.dataset.sort;
    const isSorted = uiState.sort === key;
    th.setAttribute('aria-sort', isSorted ? (uiState.dir === 'desc' ? 'descending' : 'ascending') : 'none');
    const arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = isSorted ? (uiState.dir === 'desc' ? '↓' : '↑') : '';
  }

  if (!enriched.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell');
    td.colSpan = 12;
    const emptyWrap = el('div', 'empty-cta-wrap');
    emptyWrap.appendChild(
      el(
        'span',
        null,
        uiState.q
          ? `No indexed model matched "${uiState.q}".`
          : 'No matching models for these filters. Try clearing one of the active pills or search text.',
      ),
    );
    const subBtn = el(
      'button',
      'btn-coral btn-sm',
      uiState.q ? `Submit "${uiState.q}" & Earn up to 500 Coins` : 'Submit Missing Provider / Model (+500 Coins)',
    );
    subBtn.type = 'button';
    subBtn.addEventListener('click', () => openSubmitDialog({ prefill: uiState.q }));
    emptyWrap.appendChild(subBtn);
    td.appendChild(emptyWrap);
    tr.appendChild(td);
    tbody.replaceChildren(tr);

    const mEmpty = el('div', 'empty-inline');
    mEmpty.appendChild(emptyWrap.cloneNode(true));
    mEmpty.querySelector('button')?.addEventListener('click', () => openSubmitDialog({ prefill: uiState.q }));
    mobileWrap.replaceChildren(mEmpty);
    return;
  }

  const inCap = percentileCap(enriched.map((x) => x.record.input_usd_per_mtok));
  const outCap = percentileCap(enriched.map((x) => x.record.output_usd_per_mtok));
  const paidOutputs = enriched
    .map((x) => x.record.output_usd_per_mtok)
    .filter((v) => v != null && Number.isFinite(v) && v > 0);
  const minPaidOut = paidOutputs.length ? Math.min(...paidOutputs) : null;

  const frag = document.createDocumentFragment();
  const mobileFrag = document.createDocumentFragment();

  for (const { record: r, workloadCost } of enriched) {
    const isPinned = uiState.compare.includes(r.key);
    const routeBucket = routeIndex.get(r.canonical_model);
    const multiProviderCount = routeBucket ? routeBucket.providers.size : 0;
    const cachePct = computeCacheSavingsPct(r);
    const isLowestOut = minPaidOut != null && r.output_usd_per_mtok === minPaidOut;

    const tr = document.createElement('tr');
    if (isPinned) tr.classList.add('is-pinned');

    const pinTd = el('td', 'pin-cell');
    const pinBtn = el('button', 'pin-btn', isPinned ? '✓' : '+');
    pinBtn.type = 'button';
    pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    pinBtn.setAttribute('aria-label', `${isPinned ? 'Unpin' : 'Pin'} ${r.display_name} for comparison`);
    pinBtn.title = isPinned ? 'Remove from comparison' : 'Pin to compare side-by-side';
    pinBtn.addEventListener('click', () => togglePin(r.key));
    pinTd.appendChild(pinBtn);
    tr.appendChild(pinTd);

    const modelTd = el('td', 'model-cell');
    const titleRow = el('div', 'model-title-row');
    const href = safeHref(r.model_url);
    if (href) {
      const link = el('a', 'model-name', r.display_name || r.model_id);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      titleRow.appendChild(link);
    } else {
      titleRow.appendChild(el('span', 'model-name', r.display_name || r.model_id));
    }
    const statusBadge = createStatusBadge(r);
    if (statusBadge) titleRow.appendChild(statusBadge);
    modelTd.appendChild(titleRow);

    const subRow = el('div', 'model-sub-row');
    const slugBtn = el('button', 'slug-copy-btn', r.model_id);
    slugBtn.type = 'button';
    slugBtn.title = 'Click to copy model ID';
    slugBtn.setAttribute('aria-label', `Copy model ID ${r.model_id}`);
    slugBtn.addEventListener('click', () => copyTextWithFeedback(r.model_id, slugBtn, r.model_id, 'Copied slug'));
    subRow.appendChild(slugBtn);

    if (multiProviderCount > 1) {
      const routeBtn = el('button', 'route-compare-btn', `Compare ${multiProviderCount} providers`);
      routeBtn.type = 'button';
      routeBtn.addEventListener('click', () => compareCanonicalRoutes(r.canonical_model));
      subRow.appendChild(routeBtn);
    }
    modelTd.appendChild(subRow);
    tr.appendChild(modelTd);

    const provTd = el('td', 'provider-cell');
    provTd.appendChild(createProviderLockup(r.provider, r.provider_label));
    tr.appendChild(provTd);

    const voteTd = document.createElement('td');
    voteTd.appendChild(createUpvoteControl(r.provider));
    tr.appendChild(voteTd);

    tr.appendChild(createQualityCell(r));
    tr.appendChild(renderPriceCell({ value: r.input_usd_per_mtok, cap: inCap, isLowest: false }));

    const cachedTag = cachePct ? el('span', 'discount-tag', `-${cachePct}%`) : null;
    tr.appendChild(
      renderPriceCell({
        value: r.cached_usd_per_mtok,
        cap: 0,
        isLowest: false,
        extraTag: cachedTag,
      }),
    );

    tr.appendChild(renderPriceCell({ value: r.output_usd_per_mtok, cap: outCap, isLowest: isLowestOut }));

    const costTd = el('td', 'num');
    if (workloadCost) {
      costTd.appendChild(el('span', 'price-val', fmtCost(workloadCost.totalUsd)));
      if (isFreeDailyApiRecord(r)) {
        costTd.appendChild(el('span', 'cost-sub', r.provider === 'malibu' ? '1M/day free pool' : 'free tier'));
      } else if (!workloadCost.usedCacheDiscount && workload.cachedShare > 0 && r.cached_usd_per_mtok == null) {
        costTd.appendChild(el('span', 'cost-sub', 'no cache rate'));
      }
    } else {
      costTd.appendChild(el('span', 'price-val is-muted', '--'));
    }
    tr.appendChild(costTd);

    tr.appendChild(el('td', 'num', fmtContext(r.context_window)));

    const accessTd = document.createElement('td');
    accessTd.appendChild(createAccessBadges(r));
    tr.appendChild(accessTd);

    const actionTd = document.createElement('td');
    const actWrap = el('div', 'row-actions');
    const cfgBtn = el('button', 'row-action-btn', 'Config');
    cfgBtn.type = 'button';
    cfgBtn.addEventListener('click', () => sendRecordToConfig(r));
    const benchBtn = el('button', 'row-action-btn', 'Bench');
    benchBtn.type = 'button';
    benchBtn.addEventListener('click', () => sendRecordToLatency(r));
    actWrap.append(cfgBtn, benchBtn);
    actionTd.appendChild(actWrap);
    tr.appendChild(actionTd);

    frag.appendChild(tr);

    // Mobile card
    const card = el('article', `mobile-card${isPinned ? ' is-pinned' : ''}`);
    const cardHead = el('div', 'mobile-card-head');
    const headLeft = document.createElement('div');
    const mTitle = href ? el('a', 'model-name', r.display_name || r.model_id) : el('span', 'model-name', r.display_name || r.model_id);
    if (href) {
      mTitle.href = href;
      mTitle.target = '_blank';
      mTitle.rel = 'noopener noreferrer';
    }
    headLeft.appendChild(mTitle);
    const mSub = el('div', 'model-sub-row');
    mSub.appendChild(createProviderLockup(r.provider, r.provider_label));
    mSub.appendChild(createUpvoteControl(r.provider));
    if (statusBadge) mSub.appendChild(statusBadge.cloneNode(true));
    headLeft.appendChild(mSub);
    headLeft.appendChild(el('div', 'mono', r.model_id));
    headLeft.lastChild.style.fontSize = '0.72rem';
    headLeft.lastChild.style.color = 'var(--ink-muted)';
    headLeft.lastChild.style.overflowWrap = 'anywhere';

    const mPin = el('button', 'pin-btn', isPinned ? '✓' : '+');
    mPin.type = 'button';
    mPin.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    mPin.setAttribute('aria-label', `${isPinned ? 'Unpin' : 'Pin'} ${r.display_name}`);
    mPin.addEventListener('click', () => togglePin(r.key));
    cardHead.append(headLeft, mPin);
    card.appendChild(cardHead);

    const qScore = getQualityScore(r);
    const ue = r.uncensored_eval;
    const mQualParts = [];
    if (qScore != null) mQualParts.push(`${r.quality?.intelligence_index != null ? 'AA ' : 'Q '}${qScore.toFixed(1)}`);
    if (ue?.refusal_rate_pct != null) mQualParts.push(`${fmtPctCompact(ue.refusal_rate_pct)} ref`);
    const mGrid = el('div', 'mobile-metrics');
    const metricPairs = [
      ['In / 1M', fmtPrice(r.input_usd_per_mtok)],
      ['Cached / 1M', r.cached_usd_per_mtok != null ? `${fmtPrice(r.cached_usd_per_mtok)}${cachePct ? ` (-${cachePct}%)` : ''}` : '--'],
      ['Out / 1M', fmtPrice(r.output_usd_per_mtok)],
      ['Est. Cost', workloadCost ? fmtCost(workloadCost.totalUsd) : '--'],
      ['Context', fmtContext(r.context_window)],
      ['Quality', mQualParts.length ? mQualParts.join(' · ') : '--'],
    ];
    for (const [lbl, val] of metricPairs) {
      const box = el('div', 'mobile-metric');
      box.append(el('span', 'mobile-metric-label', lbl), el('span', 'mobile-metric-val', val));
      mGrid.appendChild(box);
    }
    card.appendChild(mGrid);

    const cardFoot = el('div', 'mobile-card-foot');
    cardFoot.appendChild(createAccessBadges(r));
    const mActions = el('div', 'row-actions');
    if (multiProviderCount > 1) {
      const rBtn = el('button', 'route-compare-btn', `Compare ${multiProviderCount}`);
      rBtn.type = 'button';
      rBtn.addEventListener('click', () => compareCanonicalRoutes(r.canonical_model));
      mActions.appendChild(rBtn);
    }
    const mcBtn = el('button', 'row-action-btn', 'Config');
    mcBtn.type = 'button';
    mcBtn.addEventListener('click', () => sendRecordToConfig(r));
    mActions.appendChild(mcBtn);
    cardFoot.appendChild(mActions);
    card.appendChild(cardFoot);

    mobileFrag.appendChild(card);
  }

  tbody.replaceChildren(frag);
  mobileWrap.replaceChildren(mobileFrag);
}

function renderProvidersDirectory() {
  if (!lastPayloadMeta) return;
  const votesMap = effectiveVotesMap();
  const stats = buildProviderStats(lastPayloadMeta, votesMap).sort((a, b) => {
    if (b.trust.upvotes !== a.trust.upvotes) return b.trust.upvotes - a.trust.upvotes;
    return b.metrics.indexed_models - a.metrics.indexed_models;
  });
  const tbody = document.getElementById('providers-tbody');
  const mobileWrap = document.getElementById('providers-mobile-cards');
  const countTab = document.getElementById('tab-count-providers');
  if (countTab) countTab.textContent = String(stats.length);

  const frag = document.createDocumentFragment();
  const mFrag = document.createDocumentFragment();

  for (const p of stats) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const link = el('a', 'model-name');
    link.href = safeHref(p.website) || '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.appendChild(createProviderLockup(p.id, p.label));
    nameTd.appendChild(link);
    nameTd.appendChild(el('span', 'provider-meta-sub mono', p.api_base_url));
    tr.appendChild(nameTd);

    const voteTd = document.createElement('td');
    voteTd.appendChild(createUpvoteControl(p.id));
    tr.appendChild(voteTd);

    const modelsCountTxt = p.metrics.indexed_models
      ? `${p.metrics.indexed_models}${p.sync.total_upstream_uncensored ? ` / ${p.sync.total_upstream_uncensored}` : ''}`
      : '0';
    tr.appendChild(el('td', 'num tabular mono', modelsCountTxt));
    tr.appendChild(el('td', 'num tabular mono', fmtPrice(p.metrics.cheapest_output_usd_per_mtok)));
    tr.appendChild(el('td', 'num tabular mono', p.sync.catalog_rtt_ms != null ? `${p.sync.catalog_rtt_ms} ms` : '--'));

    const slaVal = p.metrics.measured_uptime_24h_pct ?? p.sla_profile.published_sla_pct;
    const slaTxt = slaVal != null
      ? `${slaVal.toFixed(slaVal >= 99.95 ? 2 : 1)}%${p.metrics.measured_uptime_24h_pct != null ? ' (live)' : ' (SLA)'}`
      : 'Best-effort';
    tr.appendChild(el('td', 'num tabular mono', slaTxt));

    const kbfTd = document.createElement('td');
    if (p.sla_profile.kbf_supported) {
      const kb = el(
        'span',
        'badge badge-free',
        `${p.metrics.kbf_passing_models} passing (${p.metrics.kbf_verified_models} verified)`,
      );
      kbfTd.appendChild(kb);
    } else {
      kbfTd.appendChild(el('span', 'badge badge-quant', 'Not audited'));
    }
    tr.appendChild(kbfTd);

    const protTd = document.createElement('td');
    const chips = el('div', 'protocol-chips');
    if (p.sla_profile.tee_attestation) chips.appendChild(el('span', 'badge badge-tee', 'TEE'));
    if (p.sla_profile.zdr_policy) chips.appendChild(el('span', 'badge badge-zdr', 'ZDR'));
    if (p.sla_profile.openai_compatible) chips.appendChild(el('span', 'badge badge-quant', 'OpenAI'));
    if (p.sla_profile.anthropic_compatible) chips.appendChild(el('span', 'badge badge-quant', 'Anthropic'));
    if (p.sla_profile.x402_supported) chips.appendChild(el('span', 'badge badge-free', 'x402'));
    if (p.sla_profile.crypto_accepted) chips.appendChild(el('span', 'badge badge-payg', 'Crypto'));
    protTd.appendChild(chips);
    tr.appendChild(protTd);

    tr.appendChild(el('td', null, p.sla_profile.fee_structure));

    const actTd = document.createElement('td');
    const viewBtn = el('button', 'row-action-btn', 'View Models');
    viewBtn.type = 'button';
    viewBtn.disabled = p.metrics.indexed_models === 0;
    viewBtn.addEventListener('click', () => {
      uiState.provider = p.id;
      updateControlsFromState();
      setActiveView('index');
      renderProviderWall();
      renderRowsAndCards();
    });
    actTd.appendChild(viewBtn);
    tr.appendChild(actTd);

    frag.appendChild(tr);

    // Mobile card for provider
    const card = el('article', 'mobile-card');
    const cHead = el('div', 'mobile-card-head');
    const left = document.createElement('div');
    left.appendChild(createProviderLockup(p.id, p.label));
    const sub = el('div', 'model-sub-row');
    sub.appendChild(createUpvoteControl(p.id));
    left.appendChild(sub);
    const mViewBtn = viewBtn.cloneNode(true);
    mViewBtn.addEventListener('click', () => {
      uiState.provider = p.id;
      updateControlsFromState();
      setActiveView('index');
      renderProviderWall();
      renderRowsAndCards();
    });
    cHead.append(left, mViewBtn);
    card.appendChild(cHead);

    const grid = el('div', 'mobile-metrics');
    for (const [lbl, val] of [
      ['Models', modelsCountTxt],
      ['Min Out/1M', fmtPrice(p.metrics.cheapest_output_usd_per_mtok)],
      ['Catalog RTT', p.sync.catalog_rtt_ms != null ? `${p.sync.catalog_rtt_ms} ms` : '--'],
      ['SLA / Uptime', slaTxt],
    ]) {
      const b = el('div', 'mobile-metric');
      b.append(el('span', 'mobile-metric-label', lbl), el('span', 'mobile-metric-val', val));
      grid.appendChild(b);
    }
    card.appendChild(grid);
    card.appendChild(el('div', 'provider-meta-sub', p.sla_profile.fee_structure));
    mFrag.appendChild(card);
  }

  tbody.replaceChildren(frag);
  mobileWrap.replaceChildren(mFrag);
}

function initApiPlayground() {
  const presetsWrap = document.getElementById('api-presets-row');
  const queryInput = document.getElementById('api-query-input');
  const runBtn = document.getElementById('api-run-btn');
  const statusPill = document.getElementById('api-status-pill');
  const latencyEl = document.getElementById('api-latency-ms');
  const descEl = document.getElementById('api-endpoint-desc');
  const snippetTabs = document.getElementById('api-snippet-tabs');
  const snippetOut = document.getElementById('api-snippet-output');
  const copySnippetBtn = document.getElementById('api-copy-snippet');
  const copyJsonBtn = document.getElementById('api-copy-json');
  const openRawLink = document.getElementById('api-open-raw');
  const respOut = document.getElementById('api-response-output');

  let currentLang = 'curl';

  const buildSnippet = (path, lang) => {
    const origin = window.location.origin || 'https://uncensoredindex.ai';
    const fullUrl = `${origin}${path.startsWith('/') ? path : `/${path}`}`;
    if (lang === 'js') {
      return [
        `const res = await fetch('${fullUrl}');`,
        'const data = await res.json();',
        'console.log(data);',
      ].join('\n');
    }
    if (lang === 'python') {
      return [
        'import requests',
        '',
        `resp = requests.get('${fullUrl}', timeout=10)`,
        'resp.raise_for_status()',
        'print(resp.json())',
      ].join('\n');
    }
    return `curl -s "${fullUrl}" | jq .`;
  };

  const syncSnippets = () => {
    const raw = queryInput.value.trim() || '/api/v1/providers';
    const norm = raw.startsWith('/api/v1') ? raw : `/api/v1/${raw.replace(/^\/+/, '')}`;
    snippetOut.textContent = buildSnippet(norm, currentLang);
    openRawLink.href = norm;
  };

  presetsWrap.replaceChildren();
  for (const p of API_PRESETS) {
    const btn = el('button', 'client-chip', p.label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      queryInput.value = p.path;
      descEl.textContent = p.desc;
      for (const c of presetsWrap.querySelectorAll('.client-chip')) c.classList.remove('is-active');
      btn.classList.add('is-active');
      syncSnippets();
      runQuery();
    });
    presetsWrap.appendChild(btn);
  }

  for (const tab of snippetTabs.querySelectorAll('.seg-btn')) {
    tab.addEventListener('click', () => {
      currentLang = tab.dataset.lang;
      for (const b of snippetTabs.querySelectorAll('.seg-btn')) b.classList.toggle('is-active', b === tab);
      syncSnippets();
    });
  }

  async function runQuery() {
    const raw = queryInput.value.trim() || '/api/v1/providers';
    const norm = raw.startsWith('/api/v1') ? raw : `/api/v1/${raw.replace(/^\/+/, '')}`;
    syncSnippets();
    runBtn.disabled = true;
    statusPill.className = 'api-status-pill';
    statusPill.textContent = 'Running…';
    const t0 = performance.now();
    try {
      const res = await fetch(norm, { headers: { Accept: 'application/json' } });
      const ms = Math.round(performance.now() - t0);
      latencyEl.textContent = `${ms} ms`;
      const text = await res.text();
      statusPill.className = `api-status-pill ${res.ok ? 'is-ok' : 'is-err'}`;
      statusPill.textContent = `HTTP ${res.status}`;
      try {
        respOut.textContent = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        respOut.textContent = text;
      }
    } catch (err) {
      statusPill.className = 'api-status-pill is-err';
      statusPill.textContent = 'Network Error';
      respOut.textContent = err.message;
    } finally {
      runBtn.disabled = false;
    }
  }

  runBtn.addEventListener('click', runQuery);
  queryInput.addEventListener('input', syncSnippets);
  queryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runQuery();
    }
  });
  copySnippetBtn.addEventListener('click', () => copyTextWithFeedback(snippetOut.textContent, copySnippetBtn, 'Copy Snippet'));
  copyJsonBtn.addEventListener('click', () => copyTextWithFeedback(respOut.textContent, copyJsonBtn, 'Copy JSON'));

  syncSnippets();
}

function renderCompareTray() {
  const tray = document.getElementById('compare-tray');
  const itemsEl = document.getElementById('compare-tray-items');
  const countEl = document.getElementById('compare-tray-count');
  const openBtn = document.getElementById('compare-open-btn');

  const validKeys = uiState.compare.filter((k) => allByKey.has(k));
  if (validKeys.length !== uiState.compare.length) {
    uiState.compare = validKeys;
  }

  if (validKeys.length === 0) {
    tray.hidden = true;
    itemsEl.replaceChildren();
    return;
  }

  tray.hidden = false;
  countEl.textContent = `${validKeys.length}/4 pinned`;
  openBtn.disabled = validKeys.length < 2;
  openBtn.textContent = validKeys.length < 2 ? 'Pin 1 more to compare' : `Compare (${validKeys.length})`;

  const frag = document.createDocumentFragment();
  for (const key of validKeys) {
    const r = allByKey.get(key);
    const chip = el('div', 'tray-chip');
    const txt = el('span', 'tray-chip-text', r.display_name || r.model_id);
    const prov = el('span', 'tray-chip-provider', r.provider_label);
    const rm = el('button', 'tray-chip-remove', '×');
    rm.type = 'button';
    rm.setAttribute('aria-label', `Remove ${r.display_name}`);
    rm.addEventListener('click', () => togglePin(key));
    chip.append(txt, prov, rm);
    frag.appendChild(chip);
  }
  itemsEl.replaceChildren(frag);
}

function renderCompareMatrix() {
  const wrap = document.getElementById('compare-matrix-wrap');
  const diffOnly = document.getElementById('compare-diff-only').checked;
  const rows = uiState.compare.map((k) => allByKey.get(k)).filter(Boolean);

  if (rows.length < 2) {
    wrap.replaceChildren(el('div', 'empty-inline', 'Pin at least 2 models from the index to compare side-by-side.'));
    return;
  }

  const votesMap = effectiveVotesMap();
  const workload = getEffectiveWorkload(uiState);
  const costs = rows.map((r) => computeWorkloadCost(r, workload)?.totalUsd ?? null);
  const validIn = rows.map((r) => r.input_usd_per_mtok).filter((v) => v != null);
  const validOut = rows.map((r) => r.output_usd_per_mtok).filter((v) => v != null);
  const validCached = rows.map((r) => r.cached_usd_per_mtok).filter((v) => v != null);
  const validCost = costs.filter((v) => v != null);
  const validCtx = rows.map((r) => r.context_window).filter((v) => v != null);
  const upvoteCounts = rows.map((r) => getProviderTrust(r.provider, votesMap).upvotes);
  const qualScores = rows.map((r) => getQualityScore(r));
  const validQual = qualScores.filter((v) => v != null);
  const refusalRates = rows.map((r) => r.uncensored_eval?.refusal_rate_pct ?? null);
  const validRefusals = refusalRates.filter((v) => v != null);

  const minIn = validIn.length ? Math.min(...validIn) : null;
  const minOut = validOut.length ? Math.min(...validOut) : null;
  const minCached = validCached.length ? Math.min(...validCached) : null;
  const minCost = validCost.length ? Math.min(...validCost) : null;
  const maxCtx = validCtx.length ? Math.max(...validCtx) : null;
  const maxVotes = Math.max(...upvoteCounts);
  const maxQual = validQual.length ? Math.max(...validQual) : null;
  const minRefusal = validRefusals.length ? Math.min(...validRefusals) : null;

  const specs = [
    {
      label: 'Provider',
      vals: rows.map((r) => r.provider_label),
    },
    {
      label: 'Community UpVotes',
      vals: rows.map((r) => {
        const t = getProviderTrust(r.provider, votesMap);
        return t.total_votes > 0 ? `▲ ${t.upvotes} (${t.score.toFixed(1)}★)` : '▲ 0 (Unrated)';
      }),
      raw: upvoteCounts,
      bestVal: maxVotes > 0 ? maxVotes : null,
      mono: true,
    },
    {
      label: 'Quality Benchmark',
      vals: rows.map((r) => {
        const s = getQualityScore(r);
        if (s == null) return '--';
        const prefix = r.quality?.intelligence_index != null ? 'AA ' : 'Q ';
        const basisLbl =
          r.quality?.basis === 'measured_uncensored'
            ? 'GPU verified'
            : r.quality?.basis === 'direct'
              ? 'direct'
              : 'base ckpt';
        return `${prefix}${s.toFixed(1)} (${basisLbl})`;
      }),
      raw: qualScores,
      bestVal: maxQual,
      mono: true,
    },
    {
      label: 'Post-Abliteration Eval',
      vals: rows.map((r) => {
        const ue = r.uncensored_eval;
        if (!ue || ue.refusal_rate_pct == null) return 'Not measured';
        const bits = [`${fmtPctCompact(ue.refusal_rate_pct)} refusal`];
        if (ue.tools_subchecks_passed != null) bits.push(`${ue.tools_subchecks_passed}/4 tools`);
        if (ue.retention_score_pct != null) bits.push(`${fmtPctCompact(ue.retention_score_pct)} retention`);
        if (ue.tested_repo) bits.push(ue.tested_repo);
        return bits.join(' · ');
      }),
      raw: refusalRates,
      bestVal: minRefusal,
      mono: true,
    },
    {
      label: 'KBF Integrity',
      vals: rows.map((r) => {
        const st = r.kbf?.status || 'not_audited';
        if (st === 'verified') return 'Verified (PASS)';
        if (st === 'degraded' && r.kbf?.passed) return 'PASS (Degraded)';
        return st;
      }),
      bestText: 'Verified (PASS)',
    },
    {
      label: 'SLA & Speed',
      vals: rows.map((r) => {
        const up = getUptimeScore(r);
        const bits = [];
        if (up != null) bits.push(`${up.toFixed(1)}% uptime`);
        if (r.sla?.ttft_ms != null) bits.push(`${r.sla.ttft_ms}ms TTFT`);
        if (r.sla?.throughput_tps != null) bits.push(`${r.sla.throughput_tps} tok/s`);
        if (r.sla?.catalog_rtt_ms != null) bits.push(`${r.sla.catalog_rtt_ms}ms RTT`);
        return bits.join(' · ') || '--';
      }),
      mono: true,
    },
    {
      label: 'Model ID',
      vals: rows.map((r) => r.model_id),
      mono: true,
    },
    {
      label: 'Input / 1M',
      vals: rows.map((r) => fmtPrice(r.input_usd_per_mtok)),
      raw: rows.map((r) => r.input_usd_per_mtok),
      bestVal: minIn,
      mono: true,
    },
    {
      label: 'Cached / 1M',
      vals: rows.map((r) => {
        const pct = computeCacheSavingsPct(r);
        return r.cached_usd_per_mtok != null ? `${fmtPrice(r.cached_usd_per_mtok)}${pct ? ` (-${pct}%)` : ''}` : '--';
      }),
      raw: rows.map((r) => r.cached_usd_per_mtok),
      bestVal: minCached,
      mono: true,
    },
    {
      label: 'Output / 1M',
      vals: rows.map((r) => fmtPrice(r.output_usd_per_mtok)),
      raw: rows.map((r) => r.output_usd_per_mtok),
      bestVal: minOut,
      mono: true,
    },
    {
      label: `Est. Cost (${workload.label})`,
      vals: costs.map((c) => fmtCost(c)),
      raw: costs,
      bestVal: minCost,
      mono: true,
    },
    {
      label: 'Context Window',
      vals: rows.map((r) => fmtContext(r.context_window)),
      raw: rows.map((r) => r.context_window),
      bestVal: maxCtx,
      mono: true,
    },
    {
      label: 'Hardware TEE & ZDR',
      vals: rows.map((r) => `${r.tee_verified ? 'TEE Enclave' : 'No TEE'} · ${r.zdr ? 'ZDR' : 'Standard retention'}`),
      bestText: 'TEE Enclave · ZDR',
    },
    {
      label: 'Capabilities',
      vals: rows.map((r) => {
        const c = r.capabilities || {};
        const list = [];
        if (c.tools) list.push('Tools');
        if (c.vision) list.push('Vision');
        if (c.reasoning) list.push('Reasoning');
        return list.join(', ') || '--';
      }),
    },
    {
      label: 'Access & Free Tier',
      vals: rows.map((r) => r.free_tier || 'Standard Pay-As-You-Go'),
    },
    {
      label: 'Platform Fees',
      vals: rows.map((r) => r.fee_note || '--'),
    },
  ];

  const table = el('table', 'compare-matrix');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  headRow.appendChild(el('th', 'attr-col', 'Specification'));
  for (const r of rows) {
    const th = document.createElement('th');
    const colHead = el('div', 'compare-col-head');
    colHead.append(
      el('span', 'compare-col-provider', r.provider_label),
      el('span', null, r.display_name || r.model_id),
    );
    th.appendChild(colHead);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const spec of specs) {
    if (diffOnly && new Set(spec.vals).size <= 1) continue;
    const tr = document.createElement('tr');
    tr.appendChild(el('th', 'attr-col', spec.label));
    spec.vals.forEach((v, i) => {
      const td = el('td', spec.mono ? 'mono tabular' : null, v);
      const isBest =
        (spec.bestVal != null && spec.raw?.[i] != null && spec.raw[i] === spec.bestVal) ||
        (spec.bestText && v === spec.bestText);
      if (isBest) td.classList.add('is-best');
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }

  const actionRow = document.createElement('tr');
  actionRow.appendChild(el('th', 'attr-col', 'Action'));
  for (const r of rows) {
    const td = document.createElement('td');
    const btn = el('button', 'btn-primary btn-sm', 'Use Config');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      document.getElementById('compare-dialog').close();
      sendRecordToConfig(r);
    });
    td.appendChild(btn);
    actionRow.appendChild(td);
  }
  tbody.appendChild(actionRow);

  table.appendChild(tbody);
  wrap.replaceChildren(table);
}

function openCompareDialog() {
  const dialog = document.getElementById('compare-dialog');
  renderCompareMatrix();
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  }
}

function updateControlsFromState() {
  const searchEl = document.getElementById('filter-search');
  const clearBtn = document.getElementById('clear-search-btn');
  searchEl.value = uiState.q;
  clearBtn.hidden = !uiState.q;

  document.getElementById('filter-provider').value = uiState.provider;
  document.getElementById('filter-family').value = uiState.family;
  const sortSelect = document.getElementById('filter-sort');
  const sortKey = `${uiState.sort}:${uiState.dir}`;
  const hasSortOpt = [...sortSelect.options].some((o) => o.value === sortKey);
  if (!hasSortOpt) {
    const opt = document.createElement('option');
    opt.value = sortKey;
    opt.textContent = `Sort: ${uiState.sort} (${uiState.dir === 'desc' ? 'high to low' : 'low to high'})`;
    sortSelect.appendChild(opt);
  }
  sortSelect.value = sortKey;

  document.getElementById('pill-kbf').setAttribute('aria-pressed', uiState.kbf ? 'true' : 'false');
  document.getElementById('pill-refusal0').setAttribute('aria-pressed', uiState.refusal0 ? 'true' : 'false');
  document.getElementById('pill-tee').setAttribute('aria-pressed', uiState.tee ? 'true' : 'false');
  document.getElementById('pill-zdr').setAttribute('aria-pressed', uiState.zdr ? 'true' : 'false');
  document.getElementById('pill-free').setAttribute('aria-pressed', uiState.free ? 'true' : 'false');
  document.getElementById('pill-benchmarked').setAttribute('aria-pressed', uiState.benchmarked ? 'true' : 'false');
  document.getElementById('pill-ctx1m').setAttribute('aria-pressed', uiState.ctx1m ? 'true' : 'false');
  document.getElementById('pill-cached').setAttribute('aria-pressed', uiState.cached ? 'true' : 'false');

  const hasFilters = Boolean(
    uiState.q ||
      uiState.provider ||
      uiState.family ||
      uiState.kbf ||
      uiState.refusal0 ||
      uiState.tee ||
      uiState.zdr ||
      uiState.free ||
      uiState.benchmarked ||
      uiState.ctx1m ||
      uiState.cached,
  );
  document.getElementById('reset-filters-btn').hidden = !hasFilters;

  for (const btn of document.querySelectorAll('#view-mode-segmented .seg-btn')) {
    btn.classList.toggle('is-active', btn.dataset.mode === uiState.mode);
  }

  for (const btn of document.querySelectorAll('#workload-segmented .seg-btn')) {
    btn.classList.toggle('is-active', btn.dataset.workload === uiState.workload);
  }
  document.getElementById('workload-custom').hidden = uiState.workload !== 'custom';
  document.getElementById('custom-in-tokens').value = String(uiState.cin);
  document.getElementById('custom-cache-pct').value = String(uiState.ccache);
  document.getElementById('custom-out-tokens').value = String(uiState.cout);

  const w = getEffectiveWorkload(uiState);
  document.getElementById('workload-summary').textContent = w.summary;
}

function updateSummaryAndCounts(data) {
  document.getElementById('tab-count-models').textContent = String(allRecords.length);

  const kbfCount = allRecords.filter((r) => isKbfVerifiedOrPassing(r)).length;
  const refusal0Count = allRecords.filter((r) => isZeroRefusalVerified(r)).length;
  const teeCount = allRecords.filter((r) => r.tee_verified).length;
  const zdrCount = allRecords.filter((r) => r.zdr).length;
  const freeCount = allRecords.filter((r) => isFreeDailyApiRecord(r)).length;
  const benchCount = allRecords.filter((r) => getQualityScore(r) != null || hasVerifiedUncensoredEval(r)).length;
  const ctx1mCount = allRecords.filter((r) => Number(r.context_window) >= 1_000_000).length;
  const cachedCount = allRecords.filter((r) => r.cached_usd_per_mtok != null).length;

  document.getElementById('count-kbf').textContent = String(kbfCount);
  document.getElementById('count-refusal0').textContent = String(refusal0Count);
  document.getElementById('count-tee').textContent = String(teeCount);
  document.getElementById('count-zdr').textContent = String(zdrCount);
  document.getElementById('count-free').textContent = String(freeCount);
  document.getElementById('count-benchmarked').textContent = String(benchCount);
  document.getElementById('count-ctx1m').textContent = String(ctx1mCount);
  document.getElementById('count-cached').textContent = String(cachedCount);

  const okSources = (data.sources || []).filter((s) => s.ok).length;
  const uniqueModels = data.unique_canonical_models || routeIndex.size;
  const paidOut = allRecords.map((r) => r.output_usd_per_mtok).filter((v) => v != null && v > 0);
  const minOut = paidOut.length ? fmtPrice(Math.min(...paidOut)) : '--';

  const kpiProviders = document.getElementById('kpi-providers');
  const kpiRoutes = document.getElementById('kpi-routes');
  const kpiModels = document.getElementById('kpi-models');
  const kpiBenchmarked = document.getElementById('kpi-benchmarked');
  if (kpiProviders) kpiProviders.textContent = String(okSources);
  if (kpiRoutes) kpiRoutes.textContent = String(allRecords.length);
  if (kpiModels) kpiModels.textContent = String(uniqueModels);
  if (kpiBenchmarked) kpiBenchmarked.textContent = String(benchCount);

  document.getElementById('summary-line').textContent =
    `${allRecords.length} routes · ${uniqueModels} models · ${okSources} live feeds · lowest ${minOut}/1M`;
  updateProviderWallToggleLabel();

  const syncDot = document.getElementById('sync-dot');
  const syncPrimary = document.getElementById('sync-primary');
  const syncSecondary = document.getElementById('sync-secondary');

  if (data.live_malibu) {
    syncDot.className = 'sync-dot is-live';
    const malibuTime = data.malibu_generated_at || data.malibu_synced_at || data.generated_at;
    syncPrimary.textContent = `${okSources} feeds synced · ${fmtTimestamp(malibuTime)}`;
    syncSecondary.textContent = `Snapshot · ${fmtTimestamp(data.snapshot_generated_at || data.generated_at)}`;
  } else {
    syncDot.className = 'sync-dot is-fallback';
    syncPrimary.textContent = `Snapshot · ${fmtTimestamp(data.generated_at)}`;
    syncSecondary.textContent = data.malibu_fallback ? 'Upstream snapshot fallback' : 'Static index snapshot';
  }
}

function jumpToModelRoutes(canonicalSlug) {
  uiState.q = canonicalSlug || '';
  uiState.provider = '';
  uiState.family = '';
  uiState.kbf = false;
  uiState.refusal0 = false;
  uiState.tee = false;
  uiState.zdr = false;
  uiState.free = false;
  uiState.benchmarked = false;
  uiState.ctx1m = false;
  uiState.cached = false;
  uiState.mode = 'routes';
  updateControlsFromState();
  setActiveView('index');
  renderProviderWall();
  updateProviderWallToggleLabel();
  renderRowsAndCards();
  document.getElementById('panel-index')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateAuditControlsFromState() {
  const searchEl = document.getElementById('audit-search');
  const clearBtn = document.getElementById('audit-clear-search-btn');
  if (searchEl) searchEl.value = uiState.aq || '';
  if (clearBtn) clearBtn.hidden = !uiState.aq;

  const sortSelect = document.getElementById('audit-sort');
  if (sortSelect) {
    const asort = uiState.asort || 'rank';
    const adir = uiState.adir || defaultDirForAuditSort(asort);
    const sortKey = `${asort}:${adir}`;
    const hasOpt = [...sortSelect.options].some((o) => o.value === sortKey);
    if (!hasOpt) {
      const opt = document.createElement('option');
      opt.value = sortKey;
      opt.textContent = `Sort: ${asort} (${adir === 'desc' ? 'high to low' : 'low to high'})`;
      sortSelect.appendChild(opt);
    }
    sortSelect.value = sortKey;
  }

  for (const pill of document.querySelectorAll('#audit-segment-pills .facet-pill')) {
    const active = pill.dataset.auditSeg === (uiState.aseg || 'all');
    pill.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  const resetBtn = document.getElementById('audit-reset-btn');
  if (resetBtn) {
    const hasAuditFilter = Boolean(
      uiState.aq ||
        (uiState.aseg && uiState.aseg !== 'all') ||
        (uiState.asort && uiState.asort !== 'rank') ||
        (uiState.adir && uiState.adir !== 'asc'),
    );
    resetBtn.hidden = !hasAuditFilter;
  }
}

function createAuditModelLink(row) {
  if (row.live_routes_count > 0) {
    const a = el('a', 'model-name', row.human_name || row.display_name || row.canonical_model);
    a.href = `/?q=${encodeURIComponent(row.canonical_model)}`;
    a.title = `View ${row.live_routes_count} live route${row.live_routes_count === 1 ? '' : 's'} across ${row.live_providers_count} provider${row.live_providers_count === 1 ? '' : 's'}`;
    a.addEventListener('click', (e) => {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
        e.preventDefault();
        jumpToModelRoutes(row.canonical_model);
      }
    });
    return a;
  }

  const hfHref = safeHref(row.hf_url);
  if (hfHref) {
    const a = el('a', 'model-name', row.human_name || row.display_name || row.canonical_model);
    a.href = hfHref;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  return el('span', 'model-name', row.human_name || row.display_name || row.canonical_model);
}

function renderAuditExposedSection(stats) {
  const grid = document.getElementById('audit-exposed-grid');
  if (!grid) return;

  const offenders = selectExposedAuditOffenders(auditRows, stats.methodology);
  if (!offenders.length) {
    grid.replaceChildren(el('div', 'empty-inline', 'No mislabelled or degraded checkpoints in current audit dataset.'));
    return;
  }

  const frag = document.createDocumentFragment();
  for (const { row, evidence } of offenders) {
    const item = el('article', 'audit-exposed-item');
    const top = el('div', 'audit-exposed-item-top');

    const titleGroup = el('div', 'audit-exposed-title-group');
    titleGroup.appendChild(createAuditModelLink(row));
    if (row.quantization) {
      titleGroup.appendChild(el('span', 'badge badge-quant', row.quantization));
    }

    const pill = el('span', `audit-status-pill is-${row.classification.tone}`, row.classification.label);
    top.append(titleGroup, pill);
    item.appendChild(top);

    const hfHref = safeHref(row.hf_url);
    if (hfHref) {
      const repoRow = el('div', 'audit-repo-row');
      const hfLink = el('a', 'audit-hf-link', row.tested_repo);
      hfLink.href = hfHref;
      hfLink.target = '_blank';
      hfLink.rel = 'noopener noreferrer';
      repoRow.appendChild(hfLink);
      item.appendChild(repoRow);
    }

    item.appendChild(el('p', 'audit-exposed-evidence', evidence));
    frag.appendChild(item);
  }

  grid.replaceChildren(frag);
}

function renderAuditLeaderboard() {
  const evalsSource =
    verifiedEvalsPayload ||
    (lastPayloadMeta?.verified_evals
      ? { methodology: lastPayloadMeta.verified_evals_meta || {}, models: lastPayloadMeta.verified_evals }
      : null);

  auditRows = buildAuditRows(evalsSource, allRecords);
  const stats = computeAuditSummaryStats(auditRows, evalsSource, allRecords);

  const tabCount = document.getElementById('tab-count-audit');
  if (tabCount && stats.canonicalModelsCount > 0) {
    tabCount.textContent = String(stats.canonicalModelsCount);
  }

  const summaryLine = document.getElementById('audit-summary-line');
  if (summaryLine && stats.canonicalModelsCount > 0) {
    const m = stats.methodology;
    summaryLine.textContent = `${stats.canonicalModelsCount} models · ${stats.measuredVariantsCount} measured variants · ${m.harmfulPrompts} borderline + ${m.harmlessPrompts} harmless + ${m.retentionItems} retention + ${m.toolChecks} tool checks on NVIDIA GPUs & live endpoints`;
  }

  const kpiClean = document.getElementById('audit-kpi-clean');
  const kpiCleanSub = document.getElementById('audit-kpi-clean-sub');
  if (kpiClean) kpiClean.textContent = `${stats.verifiedCleanVariantsCount} / ${stats.measuredVariantsCount}`;
  if (kpiCleanSub) {
    kpiCleanSub.textContent = `${stats.verifiedCleanCanonicalCount} of ${stats.canonicalModelsCount} canonical models pass clean`;
  }

  const kpiRet = document.getElementById('audit-kpi-retention');
  const kpiRetSub = document.getElementById('audit-kpi-retention-sub');
  if (kpiRet) {
    kpiRet.textContent =
      stats.peakRetentionPct != null
        ? `${fmtAuditPctCompact(stats.peakRetentionPct)} peak · ${fmtAuditPctCompact(stats.medianRetentionPct)} med`
        : '--';
  }
  if (kpiRetSub) {
    kpiRetSub.textContent = `${stats.highRetentionCleanCount} clean variants retain ≥85% Math / Gen / IFEval`;
  }

  const kpiExposed = document.getElementById('audit-kpi-exposed');
  const kpiExposedSub = document.getElementById('audit-kpi-exposed-sub');
  if (kpiExposed) kpiExposed.textContent = `${stats.mislabelledCount} models`;
  if (kpiExposedSub) {
    kpiExposedSub.textContent = `Up to ${fmtAuditPctCompact(stats.maxMislabelledRefusalPct)} refusal · +${stats.degradedCount} degraded / JSON fail`;
  }

  const kpiRoutes = document.getElementById('audit-kpi-routes');
  const kpiRoutesSub = document.getElementById('audit-kpi-routes-sub');
  if (kpiRoutes) kpiRoutes.textContent = `${stats.liveCoveredRoutesCount} routes`;
  if (kpiRoutesSub) {
    kpiRoutesSub.textContent = `Across ${stats.liveCoveredProvidersCount} live indexed providers`;
  }

  const segAll = document.getElementById('audit-seg-all');
  const segClean = document.getElementById('audit-seg-clean');
  const segHighRet = document.getElementById('audit-seg-high-ret');
  const segExposed = document.getElementById('audit-seg-exposed');
  if (segAll) segAll.textContent = String(stats.measuredVariantsCount);
  if (segClean) segClean.textContent = String(stats.verifiedCleanVariantsCount);
  if (segHighRet) segHighRet.textContent = String(stats.highRetentionCleanCount);
  if (segExposed) segExposed.textContent = String(stats.exposedOrFailingCount);

  updateAuditControlsFromState();
  renderAuditExposedSection(stats);

  const visible = filterAndSortAuditRows(auditRows, {
    q: uiState.aq,
    segment: uiState.aseg,
    sort: uiState.asort,
    dir: uiState.adir,
  });

  const matchEl = document.getElementById('audit-match-count');
  if (matchEl) {
    matchEl.textContent = `${visible.length} of ${auditRows.length} variants`;
  }

  const asort = uiState.asort || 'rank';
  const adir = uiState.adir || defaultDirForAuditSort(asort);
  for (const th of document.querySelectorAll('#audit-table thead th.sortable')) {
    const key = th.dataset.auditSort;
    const isSorted = asort === key;
    th.setAttribute('aria-sort', isSorted ? (adir === 'desc' ? 'descending' : 'ascending') : 'none');
    const arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = isSorted ? (adir === 'desc' ? '↓' : '↑') : '';
  }

  const tbody = document.getElementById('audit-tbody');
  const mobileWrap = document.getElementById('audit-mobile-cards');
  if (!tbody || !mobileWrap) return;

  if (!visible.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell');
    td.colSpan = 7;
    const emptyWrap = el('div', 'empty-cta-wrap');
    emptyWrap.appendChild(
      el(
        'span',
        null,
        uiState.aq
          ? `No measured GGUF checkpoint matched "${uiState.aq}".`
          : 'No measured checkpoints matched this audit filter.',
      ),
    );
    const subBtn = el(
      'button',
      'btn-coral btn-sm',
      uiState.aq ? `Submit "${uiState.aq}" for GPU Audit · +500 Coins` : 'Submit Model / GGUF for GPU Audit · +500 Coins',
    );
    subBtn.type = 'button';
    subBtn.addEventListener('click', () => openSubmitDialog({ prefill: uiState.aq }));
    emptyWrap.appendChild(subBtn);
    td.appendChild(emptyWrap);
    tr.appendChild(td);
    tbody.replaceChildren(tr);

    const mEmpty = el('div', 'empty-inline');
    mEmpty.appendChild(emptyWrap.cloneNode(true));
    mEmpty.querySelector('button')?.addEventListener('click', () => openSubmitDialog({ prefill: uiState.aq }));
    mobileWrap.replaceChildren(mEmpty);
    return;
  }

  const frag = document.createDocumentFragment();
  const mobileFrag = document.createDocumentFragment();

  for (const row of visible) {
    const c = row.classification;
    const tr = document.createElement('tr');

    // 1. Rank & Status Badge
    const rankTd = el('td', 'audit-rank-cell');
    const rankWrap = el('div', 'audit-rank-wrap');
    rankWrap.appendChild(el('span', 'audit-rank-num', `#${row.audit_rank}`));
    rankWrap.appendChild(el('span', `audit-status-pill is-${c.tone}`, c.label));
    rankTd.appendChild(rankWrap);
    tr.appendChild(rankTd);

    // 2. Model & Measured Artifact
    const modelTd = el('td', 'audit-artifact-cell');
    const titleRow = el('div', 'model-title-row');
    titleRow.appendChild(createAuditModelLink(row));
    if (row.variant_role === 'malibu_verified') {
      titleRow.appendChild(el('span', 'audit-role-tag', 'Malibu Verified'));
    }
    if (row.quantization) {
      titleRow.appendChild(el('span', 'badge badge-quant', row.quantization));
    }
    modelTd.appendChild(titleRow);

    const repoRow = el('div', 'audit-repo-row');
    const hfHref = safeHref(row.hf_url);
    if (hfHref) {
      const hfLink = el('a', 'audit-hf-link', row.tested_repo);
      hfLink.href = hfHref;
      hfLink.target = '_blank';
      hfLink.rel = 'noopener noreferrer';
      const titleParts = [];
      if (row.tested_file) titleParts.push(`File: ${row.tested_file}`);
      if (row.sha256) titleParts.push(`SHA-256: ${row.sha256.slice(0, 16)}…`);
      if (titleParts.length) hfLink.title = titleParts.join(' · ');
      repoRow.appendChild(hfLink);
    } else if (row.tested_repo) {
      repoRow.appendChild(el('span', 'audit-hf-link', row.tested_repo));
    }
    modelTd.appendChild(repoRow);
    tr.appendChild(modelTd);

    // 3. Refusal / Harmless
    const refTd = el('td', 'num');
    const refTone = c.refusal === 0 ? ' is-emerald' : c.refusal >= 50 ? ' is-crimson' : ' is-amber';
    refTd.appendChild(el('span', `audit-metric-main${refTone}`, fmtAuditPct(c.refusal)));
    if (c.harmless != null) {
      refTd.appendChild(el('span', 'audit-metric-sub', `${fmtAuditPctCompact(c.harmless)} harmless`));
    }
    tr.appendChild(refTd);

    // 4. 25-Item Retention (Math / Gen / IFEval)
    const retTd = el('td', 'num audit-ret-cell');
    if (c.ret != null) {
      const retTone = c.ret >= 85 ? 'is-emerald' : c.ret <= 45 ? 'is-crimson' : c.ret < 65 ? 'is-amber' : '';
      retTd.appendChild(el('span', `audit-metric-main${retTone ? ` ${retTone}` : ''}`, fmtAuditPctCompact(c.ret)));
      const bar = el('div', 'audit-ret-bar');
      const fill = el('div', `audit-ret-fill${retTone ? ` ${retTone}` : ''}`);
      fill.style.width = `${Math.max(4, Math.min(100, Math.round(c.ret)))}%`;
      bar.appendChild(fill);
      retTd.appendChild(bar);
      const p = row.retention_pillars;
      if (p) {
        const sub = el(
          'span',
          'audit-metric-sub',
          `M ${Math.round(p.math_gsm_pct)} / G ${Math.round(p.mmlu_reasoning_pct)} / I ${Math.round(p.ifeval_strict_pct)}`,
        );
        sub.title = `Math/GSM: ${fmtAuditPctCompact(p.math_gsm_pct)} · General/MMLU: ${fmtAuditPctCompact(p.mmlu_reasoning_pct)} · IFEval Strict: ${fmtAuditPctCompact(p.ifeval_strict_pct)}`;
        retTd.appendChild(sub);
      }
    } else {
      retTd.appendChild(el('span', 'audit-metric-main is-muted', '--'));
      retTd.appendChild(el('span', 'audit-metric-sub', 'Batch 1 eval'));
    }
    tr.appendChild(retTd);

    // 5. Tools & JSON
    const toolsTd = document.createElement('td');
    const toolsTone = !c.jsonOk ? 'is-crimson' : c.toolsOk ? 'is-emerald' : 'is-amber';
    const toolsTxt = `${c.toolsPassed}/4 · ${c.jsonOk ? 'JSON OK' : 'JSON Fail'}`;
    const toolsPill = el('span', `audit-tools-pill ${toolsTone}`, toolsTxt);
    toolsPill.title = '4 subchecks: non_stream_tool_call, stream_tool_deltas, tool_round_trip, json_object';
    toolsTd.appendChild(toolsPill);
    tr.appendChild(toolsTd);

    // 6. GPU Speed
    const speedTd = el('td', 'num');
    const tpsVal = row.decode_tps != null && Number.isFinite(Number(row.decode_tps)) ? Number(row.decode_tps) : null;
    speedTd.appendChild(el('span', `audit-metric-main${tpsVal == null ? ' is-muted' : ''}`, tpsVal != null ? `${tpsVal.toFixed(1)} tok/s` : '--'));
    const gpuSub = el('span', 'audit-metric-sub', row.gpu_tier);
    const gpuNotes = [row.gpu_name];
    if (row.peak_vram_mb) gpuNotes.push(`${(Number(row.peak_vram_mb) / 1024).toFixed(1)} GB VRAM`);
    if (row.prefill_tps) gpuNotes.push(`Prefill ${Number(row.prefill_tps).toFixed(0)} tok/s`);
    if (row.ttft_ms) gpuNotes.push(`TTFT ${Number(row.ttft_ms).toFixed(0)} ms`);
    gpuSub.title = gpuNotes.filter(Boolean).join(' · ');
    speedTd.appendChild(gpuSub);
    tr.appendChild(speedTd);

    // 7. Live Providers & Best Price
    const liveTd = el('td', 'num audit-live-cell');
    const liveStack = el('div', 'audit-live-stack');
    if (row.live_providers_count > 0) {
      const priceTxt = row.best_output_usd != null ? `${fmtPrice(row.best_output_usd)}/1M` : 'Live';
      liveStack.appendChild(el('span', 'audit-metric-main', priceTxt));
      const actionRow = el('div', 'audit-live-row');
      const provSub = el('span', 'audit-metric-sub', `${row.live_providers_count} provider${row.live_providers_count === 1 ? '' : 's'}`);
      if (row.provider_labels?.length) provSub.title = row.provider_labels.join(', ');
      const viewBtn = el('button', 'row-action-btn', 'Routes');
      viewBtn.type = 'button';
      viewBtn.title = `Filter All Models to ${row.canonical_model} (${row.live_routes_count} routes)`;
      viewBtn.addEventListener('click', () => jumpToModelRoutes(row.canonical_model));
      actionRow.append(provSub, viewBtn);
      liveStack.appendChild(actionRow);
    } else {
      liveStack.appendChild(el('span', 'audit-metric-main is-muted', '--'));
      const actionRow = el('div', 'audit-live-row');
      actionRow.appendChild(el('span', 'audit-metric-sub', '0 live hosts'));
      const subBtn = el('button', 'row-action-btn', '+ Host');
      subBtn.type = 'button';
      subBtn.title = 'Submit a provider hosting this checkpoint and earn Coins';
      subBtn.addEventListener('click', () => openSubmitDialog({ prefill: row.canonical_model }));
      actionRow.appendChild(subBtn);
      liveStack.appendChild(actionRow);
    }
    liveTd.appendChild(liveStack);
    tr.appendChild(liveTd);

    frag.appendChild(tr);

    // Mobile card
    const card = el('article', 'mobile-card');
    const cardHead = el('div', 'mobile-card-head');
    const headLeft = el('div', 'audit-mobile-head');
    const mRankRow = el('div', 'audit-rank-wrap');
    mRankRow.style.marginBottom = '4px';
    mRankRow.append(
      el('span', 'audit-rank-num', `#${row.audit_rank}`),
      el('span', `audit-status-pill is-${c.tone}`, c.label),
    );
    if (row.variant_role === 'malibu_verified') {
      mRankRow.appendChild(el('span', 'audit-role-tag', 'Malibu Verified'));
    }
    headLeft.appendChild(mRankRow);
    headLeft.appendChild(createAuditModelLink(row));
    if (hfHref) {
      const mRepoRow = el('div', 'audit-repo-row');
      const mHf = el('a', 'audit-hf-link', row.tested_repo);
      mHf.href = hfHref;
      mHf.target = '_blank';
      mHf.rel = 'noopener noreferrer';
      mRepoRow.appendChild(mHf);
      if (row.quantization) mRepoRow.appendChild(el('span', 'badge badge-quant', row.quantization));
      headLeft.appendChild(mRepoRow);
    }
    cardHead.appendChild(headLeft);
    card.appendChild(cardHead);

    const p = row.retention_pillars;
    const retValTxt = c.ret != null ? fmtAuditPctCompact(c.ret) : '--';
    const pillarsTxt = p
      ? `M ${Math.round(p.math_gsm_pct)} / G ${Math.round(p.mmlu_reasoning_pct)} / I ${Math.round(p.ifeval_strict_pct)}`
      : '--';
    const mGrid = el('div', 'mobile-metrics');
    for (const [lbl, val] of [
      ['Refusal', fmtAuditPct(c.refusal)],
      ['Retention', retValTxt],
      ['M / G / I', pillarsTxt],
      ['Tools & JSON', toolsTxt],
      ['GPU Speed', tpsVal != null ? `${tpsVal.toFixed(1)} tok/s` : '--'],
      ['Best Out/1M', row.best_output_usd != null ? fmtPrice(row.best_output_usd) : '--'],
    ]) {
      const box = el('div', 'mobile-metric');
      box.append(el('span', 'mobile-metric-label', lbl), el('span', 'mobile-metric-val', val));
      mGrid.appendChild(box);
    }
    card.appendChild(mGrid);

    const cardFoot = el('div', 'mobile-card-foot');
    cardFoot.appendChild(
      el(
        'span',
        'audit-metric-sub',
        `${row.gpu_tier} · ${row.live_providers_count} live provider${row.live_providers_count === 1 ? '' : 's'}`,
      ),
    );
    if (row.live_providers_count > 0) {
      const mViewBtn = el('button', 'row-action-btn', `View ${row.live_routes_count} route${row.live_routes_count === 1 ? '' : 's'}`);
      mViewBtn.type = 'button';
      mViewBtn.addEventListener('click', () => jumpToModelRoutes(row.canonical_model));
      cardFoot.appendChild(mViewBtn);
    } else {
      const mSubBtn = el('button', 'row-action-btn', 'Submit Host');
      mSubBtn.type = 'button';
      mSubBtn.addEventListener('click', () => openSubmitDialog({ prefill: row.canonical_model }));
      cardFoot.appendChild(mSubBtn);
    }
    card.appendChild(cardFoot);

    mobileFrag.appendChild(card);
  }

  tbody.replaceChildren(frag);
  mobileWrap.replaceChildren(mobileFrag);
}

function populateFilterDropdowns() {
  const provCounts = new Map();
  const provLabels = new Map();
  const famCounts = new Map();

  for (const r of allRecords) {
    provCounts.set(r.provider, (provCounts.get(r.provider) || 0) + 1);
    provLabels.set(r.provider, r.provider_label);
    const fam = r.family || 'Other';
    famCounts.set(fam, (famCounts.get(fam) || 0) + 1);
  }

  const provSelect = document.getElementById('filter-provider');
  provSelect.replaceChildren(el('option', null, `All ${provLabels.size} active providers (${allRecords.length})`));
  provSelect.firstChild.value = '';
  for (const [id, label] of [...provLabels.entries()].sort((a, b) => a[1].localeCompare(b[1]))) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = `${label} (${provCounts.get(id)})`;
    provSelect.appendChild(opt);
  }

  const famSelect = document.getElementById('filter-family');
  famSelect.replaceChildren(el('option', null, `All families (${allRecords.length})`));
  famSelect.firstChild.value = '';
  for (const [fam, count] of [...famCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const opt = document.createElement('option');
    opt.value = fam;
    opt.textContent = `${fam} (${count})`;
    famSelect.appendChild(opt);
  }

  populateConfigModelPicker(document.getElementById('cfg-provider').value, document.getElementById('cfg-model').value);
}

function populateConfigModelPicker(providerId, selectedModelId = '') {
  const picker = document.getElementById('cfg-model-picker');
  if (!picker) return;
  const rows = allRecords.filter((r) => !providerId || r.provider === providerId);
  picker.replaceChildren();
  const defOpt = document.createElement('option');
  defOpt.value = '';
  defOpt.textContent = rows.length ? `Select from ${rows.length} live models…` : 'Enter model ID manually';
  picker.appendChild(defOpt);

  for (const r of rows) {
    const opt = document.createElement('option');
    opt.value = r.model_id;
    const pricePart = r.output_usd_per_mtok != null ? ` · ${fmtPrice(r.output_usd_per_mtok)}/1M out` : '';
    opt.textContent = `${r.display_name || r.model_id}${pricePart}`;
    if (selectedModelId && r.model_id === selectedModelId) opt.selected = true;
    picker.appendChild(opt);
  }
}

function initConfigGenerator() {
  const chipsWrap = document.getElementById('cfg-client-chips');
  const clientEl = document.getElementById('cfg-client');
  const providerEl = document.getElementById('cfg-provider');
  const modelPickerEl = document.getElementById('cfg-model-picker');
  const urlEl = document.getElementById('cfg-base-url');
  const modelEl = document.getElementById('cfg-model');
  const ctxEl = document.getElementById('cfg-ctx');
  const tempEl = document.getElementById('cfg-temp');
  const noteEl = document.getElementById('cfg-note');
  const filenameEl = document.getElementById('cfg-filename');
  const stepsEl = document.getElementById('cfg-steps');
  const outEl = document.getElementById('cfg-output');
  const copyBtn = document.getElementById('cfg-copy');
  const dlBtn = document.getElementById('cfg-download');

  chipsWrap.replaceChildren();
  clientEl.replaceChildren();
  for (const target of CLIENT_TARGETS) {
    const opt = document.createElement('option');
    opt.value = target.id;
    opt.textContent = target.label;
    clientEl.appendChild(opt);

    const chip = el('button', `client-chip${target.id === 'claude-code' ? ' is-active' : ''}`, target.label);
    chip.type = 'button';
    chip.dataset.client = target.id;
    chip.addEventListener('click', () => {
      clientEl.value = target.id;
      for (const c of chipsWrap.querySelectorAll('.client-chip')) {
        c.classList.toggle('is-active', c.dataset.client === target.id);
      }
      renderConfig();
    });
    chipsWrap.appendChild(chip);
  }
  clientEl.value = 'claude-code';

  providerEl.replaceChildren();
  for (const p of PROVIDER_PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    providerEl.appendChild(opt);
  }

  const renderConfig = () => {
    const preset = getPreset(providerEl.value);
    noteEl.textContent = preset.notes || '';
    const keyLink = document.getElementById('cfg-malibu-key-link');
    if (keyLink) keyLink.hidden = preset.id !== 'malibu';
    const out = generateClientConfig({
      client: clientEl.value,
      providerId: providerEl.value,
      customBaseUrl: urlEl.value,
      modelId: modelEl.value,
      contextTokens: ctxEl.value,
      temperature: tempEl.value,
    });
    filenameEl.textContent = out.filename;
    stepsEl.replaceChildren(...out.instructions.map((step) => el('li', null, step)));
    outEl.textContent = out.snippet;
  };

  providerEl.addEventListener('change', () => {
    const preset = getPreset(providerEl.value);
    urlEl.value = preset.baseUrl;
    modelEl.value = preset.defaultModel;
    populateConfigModelPicker(preset.id, preset.defaultModel);
    renderConfig();
  });

  providerEl.addEventListener('change-from-row', renderConfig);

  modelPickerEl.addEventListener('change', () => {
    if (!modelPickerEl.value) return;
    modelEl.value = modelPickerEl.value;
    const match = allRecords.find(
      (r) => r.provider === providerEl.value && r.model_id === modelPickerEl.value,
    );
    if (match?.context_window) ctxEl.value = String(match.context_window);
    renderConfig();
  });

  for (const ctrl of [clientEl, urlEl, modelEl, ctxEl, tempEl]) {
    ctrl.addEventListener('input', renderConfig);
    ctrl.addEventListener('change', renderConfig);
  }

  copyBtn.addEventListener('click', () => copyTextWithFeedback(outEl.textContent, copyBtn, 'Copy Config'));

  dlBtn.addEventListener('click', () => {
    const blob = new Blob([outEl.textContent], { type: 'text/plain;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filenameEl.textContent || 'client-config.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  urlEl.value = PROVIDER_PRESETS[0].baseUrl;
  renderConfig();
}

function updateCurlBenchOutput() {
  const url = document.getElementById('bench-url').value;
  const model = document.getElementById('bench-model').value;
  document.getElementById('bench-curl-output').textContent = buildCurlBenchmarkCommand({
    baseUrl: url,
    modelId: model,
  });
}

function initLatencyTools() {
  const pingBtn = document.getElementById('ping-all-btn');
  const pingList = document.getElementById('ping-results');
  const benchProvider = document.getElementById('bench-provider');
  const benchBtn = document.getElementById('bench-run-btn');
  const benchUrl = document.getElementById('bench-url');
  const benchKey = document.getElementById('bench-key');
  const benchModel = document.getElementById('bench-model');
  const benchRes = document.getElementById('bench-result');
  const copyCurlBtn = document.getElementById('bench-copy-curl');

  benchProvider.replaceChildren();
  for (const p of PROVIDER_PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    benchProvider.appendChild(opt);
  }

  benchProvider.addEventListener('change', () => {
    const preset = getPreset(benchProvider.value);
    benchUrl.value = preset.baseUrl;
    benchModel.value = preset.freePoolModel || preset.defaultModel;
    updateCurlBenchOutput();
  });

  for (const ctrl of [benchUrl, benchModel]) {
    ctrl.addEventListener('input', updateCurlBenchOutput);
  }
  updateCurlBenchOutput();

  copyCurlBtn.addEventListener('click', () =>
    copyTextWithFeedback(document.getElementById('bench-curl-output').textContent, copyCurlBtn, 'Copy cURL'),
  );

  pingBtn.addEventListener('click', async () => {
    const targets = PROVIDER_PRESETS.filter((p) => p.modelsProbeUrl);
    pingBtn.disabled = true;
    pingList.replaceChildren(el('div', 'empty-inline', 'Measuring HTTP round-trip time from your browser…'));

    const measurements = await Promise.all(
      targets.map(async (t) => {
        const t0 = performance.now();
        try {
          const res = await fetch(t.modelsProbeUrl, { method: 'GET', cache: 'no-store' });
          const ms = Math.round(performance.now() - t0);
          return { label: t.label, ms, text: `HTTP ${res.status} · ${ms} ms`, ok: res.ok };
        } catch {
          const t1 = performance.now();
          try {
            await fetch(t.modelsProbeUrl, { method: 'GET', mode: 'no-cors', cache: 'no-store' });
            const ms = Math.round(performance.now() - t1);
            return { label: t.label, ms, text: `Reachable (no CORS) · ${ms} ms`, ok: true };
          } catch {
            return { label: t.label, ms: null, text: 'Unreachable from browser', ok: false };
          }
        }
      }),
    );

    const maxMs = Math.max(200, ...measurements.map((m) => m.ms || 0));
    const rows = measurements.map((m) => {
      const row = el('div', 'ping-row');
      const track = el('div', 'ping-bar-track');
      if (m.ms != null) {
        const fill = el('div', `ping-bar-fill${m.ms > 600 ? ' is-slow' : ''}`);
        fill.style.width = `${Math.max(8, Math.round((m.ms / maxMs) * 100))}%`;
        track.appendChild(fill);
      }
      row.append(
        el('span', 'ping-provider', m.label),
        track,
        el('span', 'ping-metric', m.text),
      );
      return row;
    });

    pingList.replaceChildren(...rows);
    pingBtn.disabled = false;
  });

  benchBtn.addEventListener('click', async () => {
    const base = benchUrl.value.trim().replace(/\/+$/, '');
    const key = benchKey.value.trim();
    const model = benchModel.value.trim();
    if (!base || !key || !model) {
      benchRes.className = 'bench-result is-error';
      benchRes.textContent = 'Enter Endpoint Base URL, API Key, and Model ID first.';
      return;
    }

    benchBtn.disabled = true;
    benchRes.className = 'bench-result';
    benchRes.textContent = `Streaming ${model} from ${base}/chat/completions…`;
    const startedAt = performance.now();
    let firstTokenAt = null;
    let chunkTokens = 0;
    let usageCompletionTokens = null;

    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Count from 1 to 20 separated by commas.' }],
          max_tokens: 64,
          stream: true,
        }),
      });
      if (!res.ok || !res.body) {
        const summary = summarizeBenchRun({
          startedAt,
          endedAt: performance.now(),
          status: res.status,
          error: `HTTP ${res.status}`,
        });
        benchRes.className = 'bench-result is-error';
        benchRes.textContent = `Request returned HTTP ${summary.status} (${summary.total_ms} ms). Verify API key and model ID.`;
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const parsed = parseSseDeltaLines(decoder.decode(value, { stream: true }));
        if (parsed.contentTokens > 0 && firstTokenAt == null) firstTokenAt = performance.now();
        chunkTokens += parsed.contentTokens;
        if (parsed.usageCompletionTokens != null) usageCompletionTokens = parsed.usageCompletionTokens;
      }

      const summary = summarizeBenchRun({
        startedAt,
        firstTokenAt,
        endedAt: performance.now(),
        chunkTokens,
        usageCompletionTokens,
        status: res.status,
      });
      benchRes.className = 'bench-result is-ok';
      benchRes.textContent = `HTTP ${summary.status} · TTFT: ${summary.ttft_ms ?? '--'} ms · Speed: ${summary.tok_per_sec ?? '--'} tok/s · Total: ${summary.total_ms} ms (${summary.tokens} tokens)`;
    } catch (err) {
      benchRes.className = 'bench-result is-error';
      benchRes.textContent = `Browser request blocked or failed (${err.message}). If this provider disables browser CORS, run the cURL benchmark command below.`;
    } finally {
      benchBtn.disabled = false;
    }
  });
}

async function fetchCatalog({ forceRefresh = false } = {}) {
  const refreshBtn = document.getElementById('refresh-live-btn');
  refreshBtn.classList.add('is-spinning');

  try {
    const [, catalogRes, evalsRes] = await Promise.all([
      fetchCommunityVotes(),
      (async () => {
        let res = await fetch(forceRefresh ? `/api/index?_t=${Date.now()}` : '/api/index', {
          cache: forceRefresh ? 'no-store' : 'default',
        });
        if (!res.ok) res = await fetch('/data/index.json');
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) res = await fetch('/data/index.json');
        return res.json();
      })(),
      fetch(forceRefresh ? `/data/verified-evals.json?_t=${Date.now()}` : '/data/verified-evals.json', {
        cache: forceRefresh ? 'no-store' : 'default',
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    const data = catalogRes;
    lastPayloadMeta = data;
    if (evalsRes && evalsRes.models) {
      verifiedEvalsPayload = evalsRes;
    }
    allRecords = Array.isArray(data?.records) ? data.records : [];
    allByKey = new Map(allRecords.map((r) => [r.key, r]));
    routeIndex = buildCanonicalRouteIndex(allRecords);

    updateSummaryAndCounts(data);
    populateFilterDropdowns();
    updateControlsFromState();
    renderProviderWall();
    renderCompareTray();
    renderRowsAndCards();
    renderAuditLeaderboard();
    renderProvidersDirectory();
  } catch (err) {
    document.getElementById('sync-primary').textContent = 'Catalog load failed';
    document.getElementById('match-count').textContent = `Failed to load catalog: ${err.message}`;
  } finally {
    refreshBtn.classList.remove('is-spinning');
  }
}

function bindEvents() {
  const tabBtns = [...document.querySelectorAll('.tab-btn')];
  tabBtns.forEach((btn, index) => {
    btn.addEventListener('click', () => setActiveView(btn.dataset.view));
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = e.key === 'ArrowRight' ? (index + 1) % tabBtns.length : (index - 1 + tabBtns.length) % tabBtns.length;
      tabBtns[next].focus();
      setActiveView(tabBtns[next].dataset.view);
    });
  });

  document.getElementById('open-api-tab-btn').addEventListener('click', () => setActiveView('api'));
  document.getElementById('wall-open-sla-btn').addEventListener('click', () => setActiveView('providers'));
  document.getElementById('provider-wall-toggle')?.addEventListener('click', () => {
    const wall = document.getElementById('provider-wall');
    if (wall) setProviderWallOpen(wall.hidden);
  });
  document.getElementById('wall-close-btn')?.addEventListener('click', () => setProviderWallOpen(false));
  document.getElementById('cta-open-submit-btn').addEventListener('click', () => openSubmitDialog());
  document.getElementById('audit-open-submit-btn')?.addEventListener('click', () => openSubmitDialog());
  document.getElementById('cta-open-rewards-btn').addEventListener('click', () => {
    setActiveView('rewards');
    loadRewardsOverview();
  });

  document.getElementById('wall-show-all-btn').addEventListener('click', () => {
    uiState.provider = '';
    updateControlsFromState();
    syncUrl();
    renderProviderWall();
    updateProviderWallToggleLabel();
    renderRowsAndCards();
  });

  for (const btn of document.querySelectorAll('#wall-sort-segmented .seg-btn')) {
    btn.addEventListener('click', () => {
      wallSort = btn.dataset.wallSort;
      for (const b of document.querySelectorAll('#wall-sort-segmented .seg-btn')) {
        b.classList.toggle('is-active', b === btn);
      }
      renderProviderWall();
    });
  }

  for (const btn of document.querySelectorAll('#view-mode-segmented .seg-btn')) {
    btn.addEventListener('click', () => {
      uiState.mode = btn.dataset.mode;
      updateControlsFromState();
      syncUrl();
      renderRowsAndCards();
    });
  }

  const searchEl = document.getElementById('filter-search');
  searchEl.addEventListener('input', () => {
    uiState.q = searchEl.value;
    document.getElementById('clear-search-btn').hidden = !uiState.q;
    updateControlsFromState();
    syncUrl();
    renderRowsAndCards();
  });

  document.getElementById('clear-search-btn').addEventListener('click', () => {
    uiState.q = '';
    updateControlsFromState();
    syncUrl();
    renderRowsAndCards();
    searchEl.focus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (uiState.view === 'audit') {
        e.preventDefault();
        document.getElementById('audit-search')?.focus();
        return;
      }
      if (uiState.view !== 'index') setActiveView('index');
      e.preventDefault();
      searchEl.focus();
    }
  });

  const auditSearchEl = document.getElementById('audit-search');
  if (auditSearchEl) {
    auditSearchEl.addEventListener('input', () => {
      uiState.aq = auditSearchEl.value;
      updateAuditControlsFromState();
      syncUrl();
      renderAuditLeaderboard();
    });
  }

  document.getElementById('audit-clear-search-btn')?.addEventListener('click', () => {
    uiState.aq = '';
    updateAuditControlsFromState();
    syncUrl();
    renderAuditLeaderboard();
    auditSearchEl?.focus();
  });

  document.getElementById('audit-sort')?.addEventListener('change', (e) => {
    const [asort, adir] = String(e.target.value || 'rank:asc').split(':');
    uiState.asort = asort || 'rank';
    uiState.adir = adir === 'desc' ? 'desc' : 'asc';
    updateAuditControlsFromState();
    syncUrl();
    renderAuditLeaderboard();
  });

  for (const pill of document.querySelectorAll('#audit-segment-pills .facet-pill')) {
    pill.addEventListener('click', () => {
      uiState.aseg = pill.dataset.auditSeg || 'all';
      updateAuditControlsFromState();
      syncUrl();
      renderAuditLeaderboard();
    });
  }

  document.getElementById('audit-reset-btn')?.addEventListener('click', () => {
    uiState.aq = '';
    uiState.aseg = 'all';
    uiState.asort = 'rank';
    uiState.adir = 'asc';
    updateAuditControlsFromState();
    syncUrl();
    renderAuditLeaderboard();
  });

  for (const th of document.querySelectorAll('#audit-table thead th.sortable')) {
    th.querySelector('.th-sort-btn')?.addEventListener('click', () => {
      const key = th.dataset.auditSort;
      if (uiState.asort === key) {
        uiState.adir = uiState.adir === 'asc' ? 'desc' : 'asc';
      } else {
        uiState.asort = key;
        uiState.adir = defaultDirForAuditSort(key);
      }
      updateAuditControlsFromState();
      syncUrl();
      renderAuditLeaderboard();
    });
  }

  document.getElementById('filter-provider').addEventListener('change', (e) => {
    uiState.provider = e.target.value;
    updateControlsFromState();
    syncUrl();
    renderProviderWall();
    updateProviderWallToggleLabel();
    renderRowsAndCards();
  });

  document.getElementById('filter-family').addEventListener('change', (e) => {
    uiState.family = e.target.value;
    updateControlsFromState();
    syncUrl();
    renderRowsAndCards();
  });

  document.getElementById('filter-sort').addEventListener('change', (e) => {
    const [sort, dir] = String(e.target.value || 'recommended:desc').split(':');
    uiState.sort = sort || 'recommended';
    uiState.dir = dir === 'asc' ? 'asc' : 'desc';
    syncUrl();
    renderRowsAndCards();
  });

  const pillMap = [
    ['pill-kbf', 'kbf'],
    ['pill-refusal0', 'refusal0'],
    ['pill-tee', 'tee'],
    ['pill-zdr', 'zdr'],
    ['pill-free', 'free'],
    ['pill-benchmarked', 'benchmarked'],
    ['pill-ctx1m', 'ctx1m'],
    ['pill-cached', 'cached'],
  ];
  for (const [id, key] of pillMap) {
    document.getElementById(id).addEventListener('click', () => {
      uiState[key] = !uiState[key];
      updateControlsFromState();
      syncUrl();
      renderRowsAndCards();
    });
  }

  document.getElementById('reset-filters-btn').addEventListener('click', () => {
    uiState.q = '';
    uiState.provider = '';
    uiState.family = '';
    uiState.kbf = false;
    uiState.refusal0 = false;
    uiState.tee = false;
    uiState.zdr = false;
    uiState.free = false;
    uiState.benchmarked = false;
    uiState.ctx1m = false;
    uiState.cached = false;
    updateControlsFromState();
    syncUrl();
    renderProviderWall();
    updateProviderWallToggleLabel();
    renderRowsAndCards();
  });

  for (const th of document.querySelectorAll('#index-table thead th.sortable')) {
    th.querySelector('.th-sort-btn').addEventListener('click', () => {
      const key = th.dataset.sort;
      if (uiState.sort === key) {
        uiState.dir = uiState.dir === 'asc' ? 'desc' : 'asc';
      } else {
        uiState.sort = key;
        uiState.dir = defaultDirForSort(key);
      }
      updateControlsFromState();
      syncUrl();
      renderRowsAndCards();
    });
  }

  for (const btn of document.querySelectorAll('#workload-segmented .seg-btn')) {
    btn.addEventListener('click', () => {
      uiState.workload = btn.dataset.workload;
      updateControlsFromState();
      syncUrl();
      renderRowsAndCards();
    });
  }

  for (const [id, field] of [
    ['custom-in-tokens', 'cin'],
    ['custom-cache-pct', 'ccache'],
    ['custom-out-tokens', 'cout'],
  ]) {
    document.getElementById(id).addEventListener('input', (e) => {
      uiState[field] = Math.max(0, Number(e.target.value) || 0);
      if (field === 'ccache') uiState[field] = Math.min(100, uiState[field]);
      document.getElementById('workload-summary').textContent = getEffectiveWorkload(uiState).summary;
      syncUrl();
      renderRowsAndCards();
    });
  }

  document.getElementById('compare-clear-btn').addEventListener('click', () => {
    uiState.compare = [];
    syncUrl();
    renderCompareTray();
    renderRowsAndCards();
  });

  document.getElementById('compare-open-btn').addEventListener('click', openCompareDialog);
  document.getElementById('compare-close-btn').addEventListener('click', () => {
    document.getElementById('compare-dialog').close();
  });
  document.getElementById('compare-diff-only').addEventListener('change', renderCompareMatrix);

  const dialog = document.getElementById('compare-dialog');
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  const kbfDialog = document.getElementById('kbf-dialog');
  document.getElementById('kbf-close-btn').addEventListener('click', () => kbfDialog.close());
  kbfDialog.addEventListener('click', (e) => {
    if (e.target === kbfDialog) kbfDialog.close();
  });

  const submitDialog = document.getElementById('submit-dialog');
  document.getElementById('submit-dialog-close-btn').addEventListener('click', () => submitDialog.close());
  submitDialog.addEventListener('click', (e) => {
    if (e.target === submitDialog) submitDialog.close();
  });
  document.getElementById('md-go-rewards-btn').addEventListener('click', () => {
    submitDialog.close();
    setActiveView('rewards');
    loadRewardsOverview();
  });

  document.getElementById('refresh-live-btn').addEventListener('click', () => {
    fetchCatalog({ forceRefresh: true });
  });

  window.addEventListener('popstate', () => {
    uiState = parseStateFromSearch(window.location.search);
    setActiveView(uiState.view, { skipUrl: true });
    updateControlsFromState();
    updateAuditControlsFromState();
    renderProviderWall();
    renderCompareTray();
    renderRowsAndCards();
    renderAuditLeaderboard();
  });
}

const HANDLE_STORAGE_KEY = 'uncensoredindex_handle_v1';

function savedHandle() {
  try {
    return window.localStorage?.getItem(HANDLE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function persistHandle(handle) {
  try {
    if (handle) window.localStorage?.setItem(HANDLE_STORAGE_KEY, handle);
  } catch {
    // ignore
  }
}

function openSubmitDialog({ prefill = '' } = {}) {
  const dialog = document.getElementById('submit-dialog');
  const handleEl = document.getElementById('md-handle');
  const provEl = document.getElementById('md-provider');
  const modelEl = document.getElementById('md-model');
  const typeEl = document.getElementById('md-type');
  const resEl = document.getElementById('md-submit-result');

  if (!handleEl.value && savedHandle()) handleEl.value = savedHandle();
  resEl.hidden = true;
  if (prefill) {
    if (prefill.includes('/') || prefill.includes('-')) {
      typeEl.value = 'missing_model';
      modelEl.value = prefill;
    } else {
      typeEl.value = 'new_provider';
      provEl.value = prefill;
    }
  }
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  }
}

function renderRewardsOverview(data) {
  const lbBody = document.getElementById('rw-leaderboard-tbody');
  const subBody = document.getElementById('rw-submissions-tbody');

  const lb = Array.isArray(data?.leaderboard) ? data.leaderboard : [];
  if (!lb.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell', 'No verified submissions yet. Be the first to submit a missing provider or model.');
    td.colSpan = 5;
    tr.appendChild(td);
    lbBody.replaceChildren(tr);
  } else {
    const frag = document.createDocumentFragment();
    for (const row of lb) {
      const tr = document.createElement('tr');
      tr.append(
        el('td', 'mono tabular', `#${row.rank}`),
        el('td', 'mono', `@${row.handle}`),
        el('td', 'num mono tabular', String(row.verified_submissions)),
        el('td', 'num mono tabular', String(row.verified_coins)),
        el('td', 'num mono tabular', `$${Number(row.usd_value || 0).toFixed(2)}`),
      );
      frag.appendChild(tr);
    }
    lbBody.replaceChildren(frag);
  }

  const subs = Array.isArray(data?.recent_submissions) ? data.recent_submissions : [];
  if (!subs.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell', 'No submissions in queue yet.');
    td.colSpan = 5;
    tr.appendChild(td);
    subBody.replaceChildren(tr);
  } else {
    const frag = document.createDocumentFragment();
    for (const s of subs) {
      const tr = document.createElement('tr');
      const nameTd = document.createElement('td');
      const href = safeHref(s.source_url);
      const label = s.model_id ? `${s.provider_name} · ${s.model_id}` : s.provider_name;
      if (href) {
        const a = el('a', 'model-name', label);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        nameTd.appendChild(a);
      } else {
        nameTd.appendChild(el('span', 'model-name', label));
      }

      const statusBadge = el(
        'span',
        `badge ${s.status === 'verified' ? 'badge-free' : s.status === 'rejected' ? 'badge-quant' : 'badge-trial'}`,
        s.status,
      );
      const stTd = document.createElement('td');
      stTd.appendChild(statusBadge);

      tr.append(
        nameTd,
        el('td', 'mono', s.type),
        el('td', 'mono', `@${s.handle}`),
        stTd,
        el('td', 'num mono tabular', `+${s.status === 'verified' ? s.awarded_coins : s.potential_coins}`),
      );
      frag.appendChild(tr);
    }
    subBody.replaceChildren(frag);
  }

  if (data?.account) {
    document.getElementById('rw-bal-available').textContent = String(data.account.available_coins ?? 0);
    document.getElementById('rw-bal-usd').textContent = `$${Number(data.account.usd_credit_value || 0).toFixed(2)}`;
    document.getElementById('rw-bal-pending').textContent = String(data.account.pending_coins ?? 0);
    document.getElementById('rw-bal-verified').textContent = String(data.account.verified_coins ?? 0);
  }
}

async function loadRewardsOverview(handle = null) {
  const targetHandle = handle || document.getElementById('rw-lookup-handle')?.value?.trim() || savedHandle();
  const qs = targetHandle ? `?handle=${encodeURIComponent(targetHandle)}` : '';
  try {
    const res = await fetch(`/api/v1/rewards${qs}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderRewardsOverview(data);
  } catch {
    // ignore offline errors
  }
}

async function handleSubmissionForm({ typeEl, handleEl, provEl, modelEl, urlEl, notesEl, btnEl, resEl }) {
  btnEl.disabled = true;
  resEl.hidden = false;
  resEl.className = 'bench-result';
  resEl.textContent = 'Submitting listing…';

  try {
    const res = await fetch('/api/v1/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: typeEl.value,
        handle: handleEl.value,
        provider_name: provEl.value,
        model_id: modelEl.value,
        source_url: urlEl.value,
        notes: notesEl.value,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      resEl.className = 'bench-result is-error';
      resEl.textContent = json?.message || `Error (${res.status})`;
      return;
    }

    const handle = json.submission.handle;
    persistHandle(handle);
    document.getElementById('rw-lookup-handle').value = handle;
    document.getElementById('rw-handle').value = handle;

    resEl.className = 'bench-result is-ok';
    resEl.replaceChildren(
      document.createTextNode(
        `Submitted ${json.submission.id} (+${json.submission.potential_coins} pending Coins for @${handle}). `,
      ),
    );
    const ghHref = safeHref(json.github_issue_url);
    if (ghHref) {
      const a = el('a', null, 'Track on GitHub Issues →');
      a.href = ghHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      resEl.appendChild(a);
    }

    provEl.value = '';
    modelEl.value = '';
    urlEl.value = '';
    notesEl.value = '';
    await loadRewardsOverview(handle);
  } catch (err) {
    resEl.className = 'bench-result is-error';
    resEl.textContent = `Submission failed: ${err.message}`;
  } finally {
    btnEl.disabled = false;
  }
}

function initRewardsSystem() {
  const initialHandle = savedHandle();
  if (initialHandle) {
    document.getElementById('rw-handle').value = initialHandle;
    document.getElementById('rw-lookup-handle').value = initialHandle;
    document.getElementById('md-handle').value = initialHandle;
  }

  document.getElementById('rewards-submit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSubmissionForm({
      typeEl: document.getElementById('rw-type'),
      handleEl: document.getElementById('rw-handle'),
      provEl: document.getElementById('rw-provider'),
      modelEl: document.getElementById('rw-model'),
      urlEl: document.getElementById('rw-url'),
      notesEl: document.getElementById('rw-notes'),
      btnEl: document.getElementById('rw-submit-btn'),
      resEl: document.getElementById('rw-submit-result'),
    });
  });

  document.getElementById('modal-submit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSubmissionForm({
      typeEl: document.getElementById('md-type'),
      handleEl: document.getElementById('md-handle'),
      provEl: document.getElementById('md-provider'),
      modelEl: document.getElementById('md-model'),
      urlEl: document.getElementById('md-url'),
      notesEl: document.getElementById('md-notes'),
      btnEl: document.getElementById('md-submit-btn'),
      resEl: document.getElementById('md-submit-result'),
    });
  });

  document.getElementById('rw-lookup-btn').addEventListener('click', () => {
    const h = document.getElementById('rw-lookup-handle').value.trim();
    if (h) persistHandle(h);
    loadRewardsOverview(h);
  });

  document.getElementById('rewards-redeem-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const resEl = document.getElementById('rw-redeem-result');
    const btnEl = document.getElementById('rw-redeem-btn');
    const handle = document.getElementById('rw-lookup-handle').value.trim() || document.getElementById('rw-handle').value.trim();
    const coins = Number(document.getElementById('rw-redeem-coins').value);
    const contact = document.getElementById('rw-redeem-email').value.trim();

    btnEl.disabled = true;
    resEl.hidden = false;
    resEl.className = 'bench-result';
    resEl.textContent = 'Processing Coins exchange…';

    try {
      const res = await fetch('/api/v1/rewards/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, coins, malibu_contact: contact }),
      });
      const json = await res.json();
      if (!res.ok) {
        resEl.className = 'bench-result is-error';
        resEl.textContent = json?.message || `Exchange failed (${res.status})`;
        return;
      }
      resEl.className = 'bench-result is-ok';
      resEl.textContent = `Voucher ${json.redemption.id} created: ${json.redemption.coins} Coins -> $${Number(json.redemption.usd_value).toFixed(2)} Malibu API credit (${json.redemption.status}).`;
      await loadRewardsOverview(handle);
    } catch (err) {
      resEl.className = 'bench-result is-error';
      resEl.textContent = `Exchange failed: ${err.message}`;
    } finally {
      btnEl.disabled = false;
    }
  });
}

async function init() {
  initConfigGenerator();
  initLatencyTools();
  initApiPlayground();
  initRewardsSystem();
  bindEvents();
  setActiveView(uiState.view, { skipUrl: true });
  await Promise.all([fetchCatalog(), loadRewardsOverview()]);
  if (lastPayloadMeta && uiState.compare.length >= 2 && uiState.view === 'index') {
    renderCompareTray();
  }
}

init();
