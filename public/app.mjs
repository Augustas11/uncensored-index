import { generateClientConfig, getPreset, PROVIDER_PRESETS } from '/lib/config-generator.mjs';
import { parseSseDeltaLines, summarizeBenchRun } from '/lib/latency-tester.mjs';

let allRecords = [];

function safeHref(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function fmtPrice(val) {
  if (val == null || !Number.isFinite(Number(val))) return '--';
  const n = Number(val);
  if (n === 0) return '$0';
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3).replace(/0$/, '')}`;
}

function fmtContext(val) {
  if (!val) return '--';
  const n = Number(val);
  if (n >= 1000000) return `${(n / 1048576).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1024)}K`;
  return String(n);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function populateSelect(selectEl, values, defaultLabel) {
  selectEl.replaceChildren();
  const first = document.createElement('option');
  first.value = '';
  first.textContent = defaultLabel;
  selectEl.appendChild(first);
  for (const [val, label] of values) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    selectEl.appendChild(opt);
  }
}

function renderRows(records) {
  const tbody = document.getElementById('index-tbody');
  const countEl = document.getElementById('match-count');
  countEl.textContent = `${records.length} matching records`;

  if (!records.length) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty-cell', 'No matching models for current filters.');
    td.colSpan = 8;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const r of records) {
    const tr = document.createElement('tr');

    const modelTd = document.createElement('td');
    const href = safeHref(r.model_url);
    if (href) {
      const link = el('a', 'model-name', r.display_name || r.model_id);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      modelTd.appendChild(link);
    } else {
      modelTd.appendChild(el('span', 'model-name', r.display_name || r.model_id));
    }
    modelTd.appendChild(el('span', 'model-id', r.model_id));
    tr.appendChild(modelTd);

    tr.appendChild(el('td', null, r.provider_label));
    tr.appendChild(el('td', null, r.family || 'Other'));

    const inTd = el('td', 'num', fmtPrice(r.input_usd_per_mtok));
    const outTd = el('td', 'num', fmtPrice(r.output_usd_per_mtok));
    const ctxTd = el('td', 'num', fmtContext(r.context_window));
    tr.append(inTd, outTd, ctxTd);

    tr.appendChild(el('td', null, r.quantization || (r.source_type === 'documented_plan' ? 'Plan tier' : 'Hosted')));

    const privTd = document.createElement('td');
    if (r.tee_verified) {
      const badge = el('span', 'pill pill-tee', 'Hardware TEE');
      privTd.appendChild(badge);
    }
    if (r.free_tier) {
      const freeBadge = el('span', 'pill pill-free', r.provider === 'malibu' ? '1M/day free' : 'Free trial');
      freeBadge.title = r.free_tier;
      privTd.appendChild(freeBadge);
    }
    if (!r.tee_verified && !r.free_tier) {
      privTd.appendChild(el('span', 'model-id', r.fee_note || 'Standard PAYG'));
    }
    tr.appendChild(privTd);

    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);
}

function applyIndexFilters() {
  const q = document.getElementById('filter-search').value.trim().toLowerCase();
  const provider = document.getElementById('filter-provider').value;
  const family = document.getElementById('filter-family').value;
  const sortMode = document.getElementById('filter-sort').value;
  const onlyTee = document.getElementById('filter-tee').checked;
  const onlyFree = document.getElementById('filter-free').checked;

  const filtered = allRecords.filter((r) => {
    if (provider && r.provider !== provider) return false;
    if (family && r.family !== family) return false;
    if (onlyTee && !r.tee_verified) return false;
    if (onlyFree && !r.free_tier) return false;
    if (q) {
      const hay = `${r.model_id} ${r.display_name} ${r.provider_label} ${r.family}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sortMode === 'input_asc') {
      return (a.input_usd_per_mtok ?? 1e9) - (b.input_usd_per_mtok ?? 1e9);
    }
    if (sortMode === 'ctx_desc') {
      return (b.context_window ?? 0) - (a.context_window ?? 0);
    }
    if (sortMode === 'name_asc') {
      return String(a.display_name || a.model_id).localeCompare(String(b.display_name || b.model_id));
    }
    return (a.output_usd_per_mtok ?? 1e9) - (b.output_usd_per_mtok ?? 1e9);
  });

  renderRows(filtered);
}

function initConfigGenerator() {
  const clientEl = document.getElementById('cfg-client');
  const providerEl = document.getElementById('cfg-provider');
  const urlEl = document.getElementById('cfg-base-url');
  const modelEl = document.getElementById('cfg-model');
  const ctxEl = document.getElementById('cfg-ctx');
  const tempEl = document.getElementById('cfg-temp');
  const noteEl = document.getElementById('cfg-note');
  const filenameEl = document.getElementById('cfg-filename');
  const stepsEl = document.getElementById('cfg-steps');
  const outEl = document.getElementById('cfg-output');
  const copyBtn = document.getElementById('cfg-copy');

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
    renderConfig();
  });

  for (const ctrl of [clientEl, urlEl, modelEl, ctxEl, tempEl]) {
    ctrl.addEventListener('input', renderConfig);
    ctrl.addEventListener('change', renderConfig);
  }

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(outEl.textContent);
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy Config'; }, 1500);
    } catch {
      copyBtn.textContent = 'Select & copy manually';
    }
  });

  urlEl.value = PROVIDER_PRESETS[0].baseUrl;
  renderConfig();
}

function initLatencyTools() {
  const pingBtn = document.getElementById('ping-all-btn');
  const pingList = document.getElementById('ping-results');
  const benchBtn = document.getElementById('bench-run-btn');
  const benchUrl = document.getElementById('bench-url');
  const benchKey = document.getElementById('bench-key');
  const benchModel = document.getElementById('bench-model');
  const benchRes = document.getElementById('bench-result');

  pingBtn.addEventListener('click', async () => {
    const targets = PROVIDER_PRESETS.filter((p) => p.modelsProbeUrl);
    pingList.replaceChildren(el('div', 'ping-row', 'Pinging public model endpoints from browser...'));
    const rows = [];
    for (const t of targets) {
      const t0 = performance.now();
      let label = 'ERR';
      try {
        const res = await fetch(t.modelsProbeUrl, { method: 'GET' });
        const ms = Math.round(performance.now() - t0);
        label = `${res.status} · ${ms} ms`;
      } catch {
        label = 'CORS / network blocked';
      }
      const row = el('div', 'ping-row');
      row.append(el('span', null, t.label), el('span', null, label));
      rows.push(row);
    }
    pingList.replaceChildren(...rows);
  });

  benchBtn.addEventListener('click', async () => {
    const base = benchUrl.value.trim().replace(/\/+$/, '');
    const key = benchKey.value.trim();
    const model = benchModel.value.trim();
    if (!base || !key || !model) {
      benchRes.textContent = 'Enter Endpoint Base URL, API Key, and Model ID first.';
      return;
    }
    benchBtn.disabled = true;
    benchRes.textContent = `Streaming ${model} from ${base}/chat/completions...`;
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
        const summary = summarizeBenchRun({ startedAt, endedAt: performance.now(), status: res.status, error: `HTTP ${res.status}` });
        benchRes.textContent = `Failed: HTTP ${summary.status} (${summary.total_ms} ms)`;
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
      benchRes.textContent = `OK (HTTP ${summary.status}) · TTFT: ${summary.ttft_ms ?? '--'} ms · Speed: ${summary.tok_per_sec ?? '--'} tok/s · Total: ${summary.total_ms} ms (${summary.tokens} tokens)`;
    } catch (err) {
      benchRes.textContent = `Request error (check CORS / key): ${err.message}`;
    } finally {
      benchBtn.disabled = false;
    }
  });
}

async function init() {
  initConfigGenerator();
  initLatencyTools();

  try {
    const res = await fetch('/data/index.json');
    const data = await res.json();
    allRecords = Array.isArray(data?.records) ? data.records : [];

    document.getElementById('stat-generated').textContent = `synced ${data.generated_at?.slice(0, 10) || 'today'}`;
    document.getElementById('stat-total').textContent = String(allRecords.length);
    document.getElementById('stat-sources').textContent = String((data.sources || []).filter((s) => s.ok).length);
    document.getElementById('stat-tee').textContent = String(allRecords.filter((r) => r.tee_verified).length);
    const paidOut = allRecords.map((r) => r.output_usd_per_mtok).filter((v) => v != null && v > 0);
    document.getElementById('stat-min-out').textContent = paidOut.length ? fmtPrice(Math.min(...paidOut)) : '--';

    const providers = [...new Map(allRecords.map((r) => [r.provider, r.provider_label])).entries()];
    const families = [...new Set(allRecords.map((r) => r.family).filter(Boolean))].sort().map((f) => [f, f]);
    populateSelect(document.getElementById('filter-provider'), providers, 'All providers');
    populateSelect(document.getElementById('filter-family'), families, 'All families');

    for (const id of ['filter-search', 'filter-provider', 'filter-family', 'filter-sort', 'filter-tee', 'filter-free']) {
      document.getElementById(id).addEventListener('input', applyIndexFilters);
      document.getElementById(id).addEventListener('change', applyIndexFilters);
    }

    applyIndexFilters();
  } catch (err) {
    document.getElementById('index-tbody').replaceChildren(
      el('tr', null, ''),
    );
    document.getElementById('match-count').textContent = `Failed to load index: ${err.message}`;
  }
}

init();
