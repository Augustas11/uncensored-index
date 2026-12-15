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
  isFreeDailyApiRecord,
  parseStateFromSearch,
  PROVIDER_TRUST_SCORES,
  serializeStateToSearch,
  TRUST_CRITERIA,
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
let uiState = parseStateFromSearch(window.location.search);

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
  const validView = ['index', 'config', 'latency'].includes(view) ? view : 'index';
  uiState.view = validView;

  for (const btn of document.querySelectorAll('.tab-btn')) {
    const active = btn.dataset.view === validView;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }

  for (const panelId of ['panel-index', 'panel-config', 'panel-latency']) {
    const panel = document.getElementById(panelId);
    const matches = panelId === `panel-${validView}`;
    panel.hidden = !matches;
    panel.classList.toggle('is-active', matches);
  }

  if (!skipUrl) syncUrl();
}

function createProviderLockup(record) {
  if (record.provider === 'malibu') {
    const wrap = el('span', 'provider-malibu-lockup');
    const img = document.createElement('img');
    img.src = '/malibu-logo-mark.png';
    img.width = 15;
    img.height = 15;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    const wordmark = el('span', 'malibu-wordmark');
    wordmark.setAttribute('translate', 'no');
    wordmark.appendChild(document.createTextNode('Malibu'));
    const dot = el('span', 'malibu-period');
    dot.setAttribute('aria-hidden', 'true');
    wordmark.appendChild(dot);
    wrap.append(img, wordmark);
    return wrap;
  }
  return el('span', 'provider-name', record.provider_label);
}

function createTrustPill(providerId) {
  const trust = getProviderTrust(providerId);
  const tierClass = trust.tier === 'high' ? 'trust-high' : trust.tier === 'mid' ? 'trust-mid' : 'trust-low';
  const btn = el('button', `trust-pill ${tierClass}`);
  btn.type = 'button';
  btn.title = `${trust.label} trust score: ${trust.score.toFixed(1)}/5.0 (${trust.badge}) — click for breakdown`;
  btn.setAttribute('aria-label', `${trust.label} trust score ${trust.score.toFixed(1)} out of 5, view breakdown`);
  const star = el('span', null, '★');
  star.setAttribute('aria-hidden', 'true');
  const val = el('span', null, trust.score.toFixed(1));
  btn.append(star, val);
  btn.addEventListener('click', () => openTrustDialog(providerId));
  return btn;
}

function openTrustDialog(providerId = 'malibu') {
  const dialog = document.getElementById('trust-dialog');
  const body = document.getElementById('trust-dialog-body');
  const trust = getProviderTrust(providerId);

  const hero = el('div', `trust-hero-card${providerId === 'malibu' ? ' is-malibu' : ''}`);
  const head = el('div', 'trust-hero-head');
  const titleWrap = el('div', 'trust-hero-title');
  if (providerId === 'malibu') {
    const img = document.createElement('img');
    img.src = '/malibu-logo-mark.png';
    img.width = 20;
    img.height = 20;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    titleWrap.appendChild(img);
  }
  titleWrap.appendChild(el('span', null, `${trust.label} · ${trust.badge}`));
  const scoreBadge = el('span', 'trust-hero-score', `${trust.score.toFixed(1)} / 5.0`);
  head.append(titleWrap, scoreBadge);
  hero.appendChild(head);
  hero.appendChild(el('p', 'trust-hero-notes', trust.notes));

  const barsGrid = el('div', 'trust-bars');
  for (const c of TRUST_CRITERIA) {
    const val = trust.criteria?.[c.key] ?? 0.5;
    const item = el('div', 'trust-bar-item');
    const row = el('div', 'trust-bar-label-row');
    row.append(el('span', null, c.label), el('span', 'mono tabular', `${val.toFixed(1)} / 1.0`));
    const track = el('div', 'trust-bar-track');
    const fill = el('div', `trust-bar-fill${val >= 0.9 ? ' is-high' : ''}`);
    fill.style.width = `${Math.round(val * 100)}%`;
    track.appendChild(fill);
    item.append(row, track);
    barsGrid.appendChild(item);
  }
  hero.appendChild(barsGrid);

  const allTable = el('table', 'trust-all-table');
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  hr.append(
    el('th', null, 'Provider'),
    el('th', null, 'Tier'),
    el('th', 'num', 'Pricing'),
    el('th', 'num', 'Privacy'),
    el('th', 'num', 'Provenance'),
    el('th', 'num', 'Free Access'),
    el('th', 'num', 'API'),
    el('th', 'num', 'Total'),
  );
  thead.appendChild(hr);
  allTable.appendChild(thead);

  const tbody = document.createElement('tbody');
  const sortedProviders = Object.values(PROVIDER_TRUST_SCORES).sort((a, b) => b.score - a.score);
  for (const p of sortedProviders) {
    const tr = document.createElement('tr');
    if (p.id === providerId) tr.classList.add('is-active-provider');
    tr.append(
      el('td', null, p.label),
      el('td', null, p.badge),
      el('td', 'num', p.criteria.pricing.toFixed(1)),
      el('td', 'num', p.criteria.privacy.toFixed(1)),
      el('td', 'num', p.criteria.provenance.toFixed(1)),
      el('td', 'num', p.criteria.onboarding.toFixed(1)),
      el('td', 'num', p.criteria.api.toFixed(1)),
      el('td', 'num', p.score.toFixed(1)),
    );
    tbody.appendChild(tr);
  }
  allTable.appendChild(tbody);

  const disclosure = el(
    'p',
    'trust-disclosure',
    'UncensoredIndex is MIT open-source and sponsored by Malibu. Scores reflect verifiable public pricing feeds, deposit fee clarity, hardware TEE attestation endpoints, open-weight provenance, and free API onboarding.',
  );

  body.replaceChildren(hero, allTable, disclosure);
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

function createAccessBadges(record) {
  const wrap = el('div', 'badges-wrap');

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
  // Pick cheapest record per provider first (up to 4)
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

function renderRowsAndCards() {
  const workload = getEffectiveWorkload(uiState);
  const enriched = filterAndSortRecords(allRecords, uiState, workload);

  const countEl = document.getElementById('match-count');
  countEl.textContent = `${enriched.length} of ${allRecords.length} models`;

  const tbody = document.getElementById('index-tbody');
  const mobileWrap = document.getElementById('mobile-cards');

  // Update sort indicators on headers & select
  for (const th of document.querySelectorAll('#index-table thead th.sortable')) {
    const key = th.dataset.sort;
    const isSorted = uiState.sort === key;
    th.setAttribute('aria-sort', isSorted ? (uiState.dir === 'desc' ? 'descending' : 'ascending') : 'none');
    const arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = isSorted ? (uiState.dir === 'desc' ? '↓' : '↑') : '';
  }

  if (!enriched.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell', 'No matching models for these filters. Try clearing one of the active pills or search text.');
    td.colSpan = 11;
    tr.appendChild(td);
    tbody.replaceChildren(tr);

    mobileWrap.replaceChildren(
      el('div', 'empty-inline', 'No matching models for these filters.'),
    );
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

    // Desktop row
    const tr = document.createElement('tr');
    if (r.provider === 'malibu') tr.classList.add('is-malibu');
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
    provTd.appendChild(createProviderLockup(r));
    tr.appendChild(provTd);

    const trustTd = document.createElement('td');
    trustTd.appendChild(createTrustPill(r.provider));
    tr.appendChild(trustTd);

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
        costTd.appendChild(el('span', 'cost-sub', '1M/day free pool'));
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
    const card = el('article', `mobile-card${r.provider === 'malibu' ? ' is-malibu' : ''}${isPinned ? ' is-pinned' : ''}`);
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
    mSub.appendChild(createProviderLockup(r));
    mSub.appendChild(createTrustPill(r.provider));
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

    const mGrid = el('div', 'mobile-metrics');
    const metricPairs = [
      ['In / 1M', fmtPrice(r.input_usd_per_mtok)],
      ['Cached / 1M', r.cached_usd_per_mtok != null ? `${fmtPrice(r.cached_usd_per_mtok)}${cachePct ? ` (-${cachePct}%)` : ''}` : '--'],
      ['Out / 1M', fmtPrice(r.output_usd_per_mtok)],
      ['Est. Cost', workloadCost ? fmtCost(workloadCost.totalUsd) : '--'],
      ['Context', fmtContext(r.context_window)],
      ['Family', r.family || 'Other'],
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

  const workload = getEffectiveWorkload(uiState);
  const costs = rows.map((r) => computeWorkloadCost(r, workload)?.totalUsd ?? null);
  const validIn = rows.map((r) => r.input_usd_per_mtok).filter((v) => v != null);
  const validOut = rows.map((r) => r.output_usd_per_mtok).filter((v) => v != null);
  const validCached = rows.map((r) => r.cached_usd_per_mtok).filter((v) => v != null);
  const validCost = costs.filter((v) => v != null);
  const validCtx = rows.map((r) => r.context_window).filter((v) => v != null);
  const trustScores = rows.map((r) => getProviderTrust(r.provider).score);

  const minIn = validIn.length ? Math.min(...validIn) : null;
  const minOut = validOut.length ? Math.min(...validOut) : null;
  const minCached = validCached.length ? Math.min(...validCached) : null;
  const minCost = validCost.length ? Math.min(...validCost) : null;
  const maxCtx = validCtx.length ? Math.max(...validCtx) : null;
  const maxTrust = trustScores.length ? Math.max(...trustScores) : null;

  const specs = [
    {
      label: 'Provider',
      vals: rows.map((r) => r.provider_label),
    },
    {
      label: 'Provider Trust Score',
      vals: rows.map((r) => `${getProviderTrust(r.provider).score.toFixed(1)} / 5.0 (${getProviderTrust(r.provider).badge})`),
      raw: trustScores,
      bestVal: maxTrust,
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
      label: 'Hardware TEE',
      vals: rows.map((r) => (r.tee_verified ? 'Verified Enclave' : 'No')),
      bestText: 'Verified Enclave',
    },
    {
      label: 'Access & Free Tier',
      vals: rows.map((r) => r.free_tier || 'Standard Pay-As-You-Go'),
    },
    {
      label: 'Quant / Tier',
      vals: rows.map((r) => r.quantization || r.tier || 'Hosted'),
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

  // Action row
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

  const isMalibuFiltered = uiState.provider === 'malibu';
  document.getElementById('pill-malibu').setAttribute('aria-pressed', isMalibuFiltered ? 'true' : 'false');
  document.getElementById('spotlight-filter-btn').setAttribute('aria-pressed', isMalibuFiltered ? 'true' : 'false');
  document.getElementById('pill-tee').setAttribute('aria-pressed', uiState.tee ? 'true' : 'false');
  document.getElementById('pill-free').setAttribute('aria-pressed', uiState.free ? 'true' : 'false');
  document.getElementById('pill-ctx1m').setAttribute('aria-pressed', uiState.ctx1m ? 'true' : 'false');
  document.getElementById('pill-cached').setAttribute('aria-pressed', uiState.cached ? 'true' : 'false');

  const hasFilters = Boolean(
    uiState.q || uiState.provider || uiState.family || uiState.tee || uiState.free || uiState.ctx1m || uiState.cached,
  );
  document.getElementById('reset-filters-btn').hidden = !hasFilters;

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

  const malibuCount = allRecords.filter((r) => r.provider === 'malibu').length;
  const teeCount = allRecords.filter((r) => r.tee_verified).length;
  const freeCount = allRecords.filter((r) => isFreeDailyApiRecord(r)).length;
  const ctx1mCount = allRecords.filter((r) => Number(r.context_window) >= 1_000_000).length;
  const cachedCount = allRecords.filter((r) => r.cached_usd_per_mtok != null).length;

  document.getElementById('count-malibu').textContent = String(malibuCount);
  document.getElementById('count-tee').textContent = String(teeCount);
  document.getElementById('count-free').textContent = String(freeCount);
  document.getElementById('count-ctx1m').textContent = String(ctx1mCount);
  document.getElementById('count-cached').textContent = String(cachedCount);

  const okSources = (data.sources || []).filter((s) => s.ok).length;
  const paidOut = allRecords.map((r) => r.output_usd_per_mtok).filter((v) => v != null && v > 0);
  const minOut = paidOut.length ? fmtPrice(Math.min(...paidOut)) : '--';

  document.getElementById('summary-line').textContent =
    `${allRecords.length} open-weight uncensored models across ${okSources} feeds · ${teeCount} hardware TEE verified · ${freeCount} free daily API routes · lowest output ${minOut}/1M.`;

  const syncDot = document.getElementById('sync-dot');
  const syncPrimary = document.getElementById('sync-primary');
  const syncSecondary = document.getElementById('sync-secondary');

  if (data.live_malibu) {
    syncDot.className = 'sync-dot is-live';
    const malibuTime = data.malibu_generated_at || data.malibu_synced_at || data.generated_at;
    syncPrimary.textContent = `Malibu live · ${fmtTimestamp(malibuTime)}`;
    syncSecondary.textContent = `Index snapshot · ${fmtTimestamp(data.snapshot_generated_at || data.generated_at)}`;
  } else {
    syncDot.className = 'sync-dot is-fallback';
    syncPrimary.textContent = `Snapshot · ${fmtTimestamp(data.generated_at)}`;
    syncSecondary.textContent = data.malibu_fallback ? 'Malibu upstream fallback' : 'Static index snapshot';
  }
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
  provSelect.replaceChildren(el('option', null, `All providers (${allRecords.length})`));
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
          // Fallback to no-cors timing when upstream omits CORS headers so RTT still measures network reachability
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
    let res = await fetch(forceRefresh ? `/api/index?_t=${Date.now()}` : '/api/index', {
      cache: forceRefresh ? 'no-store' : 'default',
    });
    if (!res.ok) {
      res = await fetch('/data/index.json');
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json')) {
      res = await fetch('/data/index.json');
    }
    const data = await res.json();
    lastPayloadMeta = data;
    allRecords = Array.isArray(data?.records) ? data.records : [];
    allByKey = new Map(allRecords.map((r) => [r.key, r]));
    routeIndex = buildCanonicalRouteIndex(allRecords);

    updateSummaryAndCounts(data);
    populateFilterDropdowns();
    updateControlsFromState();
    renderCompareTray();
    renderRowsAndCards();
  } catch (err) {
    document.getElementById('sync-primary').textContent = 'Catalog load failed';
    document.getElementById('match-count').textContent = `Failed to load catalog: ${err.message}`;
  } finally {
    refreshBtn.classList.remove('is-spinning');
  }
}

function bindEvents() {
  // Tab switching + arrow keyboard nav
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

  // Search
  const searchEl = document.getElementById('filter-search');
  searchEl.addEventListener('input', () => {
    uiState.q = searchEl.value;
    document.getElementById('clear-search-btn').hidden = !uiState.q;
    document.getElementById('reset-filters-btn').hidden = !(
      uiState.q || uiState.provider || uiState.family || uiState.tee || uiState.free || uiState.ctx1m || uiState.cached
    );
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

  // Keyboard "/" shortcut to focus search
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (uiState.view !== 'index') setActiveView('index');
      e.preventDefault();
      searchEl.focus();
    }
  });

  // Selects
  document.getElementById('filter-provider').addEventListener('change', (e) => {
    uiState.provider = e.target.value;
    updateControlsFromState();
    syncUrl();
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

  // Malibu spotlight & quick filter toggle
  const toggleMalibuFilter = () => {
    uiState.provider = uiState.provider === 'malibu' ? '' : 'malibu';
    updateControlsFromState();
    syncUrl();
    renderRowsAndCards();
  };
  document.getElementById('pill-malibu').addEventListener('click', toggleMalibuFilter);
  document.getElementById('spotlight-filter-btn').addEventListener('click', toggleMalibuFilter);
  document.getElementById('spotlight-trust-btn').addEventListener('click', () => openTrustDialog('malibu'));

  // Facet pills
  const pillMap = [
    ['pill-tee', 'tee'],
    ['pill-free', 'free'],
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
    uiState.tee = false;
    uiState.free = false;
    uiState.ctx1m = false;
    uiState.cached = false;
    updateControlsFromState();
    syncUrl();
    renderRowsAndCards();
  });

  // Table header sorting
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

  // Workload presets & custom inputs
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

  // Compare tray & dialog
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

  // Trust breakdown dialog
  const trustDialog = document.getElementById('trust-dialog');
  document.getElementById('trust-close-btn').addEventListener('click', () => trustDialog.close());
  trustDialog.addEventListener('click', (e) => {
    if (e.target === trustDialog) trustDialog.close();
  });

  // Live refresh
  document.getElementById('refresh-live-btn').addEventListener('click', () => {
    fetchCatalog({ forceRefresh: true });
  });

  // URL back/forward sync
  window.addEventListener('popstate', () => {
    uiState = parseStateFromSearch(window.location.search);
    setActiveView(uiState.view, { skipUrl: true });
    updateControlsFromState();
    renderCompareTray();
    renderRowsAndCards();
  });
}

async function init() {
  initConfigGenerator();
  initLatencyTools();
  bindEvents();
  setActiveView(uiState.view, { skipUrl: true });
  await fetchCatalog();
  if (lastPayloadMeta && uiState.compare.length >= 2 && uiState.view === 'index') {
    renderCompareTray();
  }
}

init();
