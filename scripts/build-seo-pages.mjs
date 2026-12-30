#!/usr/bin/env node
/**
 * Generates static crawlable HTML directories and detail pages plus sitemap.xml
 * for uncensoredindex.ai directly from public/data/index.json and public/lib/providers.mjs.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalModelSlug } from '../public/lib/normalize.mjs';
import { PROVIDERS } from '../public/lib/providers.mjs';
import { attachQualityToRecords } from '../public/lib/quality.mjs';

const SITE = 'https://uncensoredindex.ai';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/;

export function isSafeSlug(value) {
  return typeof value === 'string' && SAFE_SLUG_RE.test(value) && !value.includes('..');
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/<\//g, '<\\/');
}

function safeHref(url, fallback = '') {
  if (typeof url !== 'string' || !url.trim()) return fallback;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
    return fallback;
  } catch {
    return fallback;
  }
}

function formatUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n === 0) return 'Free';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3).replace(/0$/, '')}`;
  return `$${n.toFixed(2)}`;
}

function formatContext(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return '-';
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function finiteOrInfinity(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : Number.POSITIVE_INFINITY;
}

function sortByOutputPriceAsc(a, b) {
  const outDiff = finiteOrInfinity(a.output_usd_per_mtok) - finiteOrInfinity(b.output_usd_per_mtok);
  if (outDiff !== 0) return outDiff;
  const inDiff = finiteOrInfinity(a.input_usd_per_mtok) - finiteOrInfinity(b.input_usd_per_mtok);
  if (inDiff !== 0) return inDiff;
  return String(a.provider || '').localeCompare(String(b.provider || ''));
}

function formatModelUrl(record, slug) {
  if (record.provider === 'malibu') {
    const base = safeHref(record.model_url, `https://malibu.tech/models/${encodeURIComponent(slug)}/`);
    try {
      const u = new URL(base);
      if (!u.searchParams.has('utm_source')) {
        u.searchParams.set('utm_source', 'uncensoredindex');
        u.searchParams.set('utm_medium', 'model_page');
      }
      return u.toString();
    } catch {
      return base;
    }
  }
  return safeHref(record.model_url, '');
}

function formatPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '-';
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

function sanitizeNoDashes(text) {
  return String(text ?? '').replace(/[\u2013\u2014]/g, '-');
}

function formatEvalBadgeHtml(ue) {
  if (!ue || ue.refusal_rate_pct == null) return '';
  const ref = Number(ue.refusal_rate_pct);
  if (!Number.isFinite(ref)) return '';
  const cls =
    ref === 0
      ? 'seo-badge--eval-clean'
      : ref <= 25
        ? 'seo-badge--eval-warn'
        : 'seo-badge--eval-high';
  const toolsPart = ue.tools_subchecks_passed != null ? ` · ${ue.tools_subchecks_passed}/4 tools` : '';
  const label = `${formatPct(ref)} ref${toolsPart}`;
  const titleBits = [];
  if (ue.tested_repo) titleBits.push(`Tested HF repo: ${ue.tested_repo}${ue.quantization ? ` (${ue.quantization})` : ''}`);
  titleBits.push(`Refusal: ${formatPct(ref)}`);
  if (ue.tools_subchecks_passed != null) titleBits.push(`Tools: ${ue.tools_subchecks_passed}/4`);
  if (ue.retention_score_pct != null) titleBits.push(`Retention: ${formatPct(ue.retention_score_pct)}`);
  if (ue.gpu_name) titleBits.push(`GPU: ${ue.gpu_name}`);
  const titleAttr = escapeHtml(sanitizeNoDashes(titleBits.join(' · ')));
  return `<span class="seo-badge ${cls}" title="${titleAttr}">${escapeHtml(label)}</span>`;
}

function renderBadges(record) {
  const badges = [];
  if (record.provider === 'malibu') {
    badges.push('<span class="seo-badge seo-badge--malibu">Sponsor</span>');
  }
  const evalBadge = formatEvalBadgeHtml(record.uncensored_eval);
  if (evalBadge) {
    badges.push(evalBadge);
  }
  if (record.tee_verified) {
    badges.push('<span class="seo-badge seo-badge--tee">TEE</span>');
  }
  if (record.zdr) {
    badges.push('<span class="seo-badge seo-badge--zdr">ZDR</span>');
  }
  if (record.kbf?.status === 'pass' || record.kbf?.status === 'verified' || record.kbf?.verdict === 'PASS') {
    badges.push('<span class="seo-badge seo-badge--kbf">KBF PASS</span>');
  }
  if (record.free_quota_kind === 'daily_api' || (Number(record.input_usd_per_mtok) === 0 && Number(record.output_usd_per_mtok) === 0)) {
    badges.push('<span class="seo-badge seo-badge--free">Free Tier</span>');
  }
  return badges.length > 0 ? `<div class="seo-badges">${badges.join('')}</div>` : '<span class="seo-muted">-</span>';
}

function renderPageShell({ title, description, canonicalUrl, activeNav, jsonLdBlocks, bodyHtml }) {
  const navItems = [
    ['/', 'Live Index', 'index'],
    ['/?view=audit', 'GPU Audit', 'audit'],
    ['/models/', 'Models', 'models'],
    ['/providers/', 'Providers', 'providers'],
    ['/api/v1', 'REST API v1', 'api'],
  ];
  const navHtml = navItems
    .map(
      ([href, label, key]) =>
        `<a href="${href}" class="seo-nav-link${activeNav === key ? ' is-active' : ''}">${label}</a>`,
    )
    .join('');

  const ldHtml = jsonLdBlocks
    .map((block) => `  <script type="application/ld+json">${safeJsonLd(block)}</script>`)
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#f5f6f8" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="UncensoredIndex" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/styles.css" />
  <link rel="stylesheet" href="/seo.css" />
${ldHtml}
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to content</a>

  <div class="attribution-bar">
    <div class="wrap attribution-inner">
      <span class="attribution-brand">
        MIT open-source catalog · Sponsored by
        <a href="https://malibu.tech/uncensored/?utm_source=uncensoredindex&utm_medium=topbar" class="malibu-inline-link" target="_blank" rel="noopener noreferrer">
          <span class="malibu-mark-circle"><img src="/malibu-logo-mark.png" width="16" height="16" alt="" aria-hidden="true" /></span>
          <span class="malibu-wordmark" translate="no">Malibu<span class="malibu-period" aria-hidden="true"></span></span>
        </a>
        <span class="attr-extra"><span class="sep" aria-hidden="true">·</span><a href="https://malibu.tech/console/keys/?utm_source=uncensoredindex&utm_medium=topbar" target="_blank" rel="noopener noreferrer">Get Free API Key</a></span>
      </span>
      <span class="feed-links">
        <a href="/models/">Models Directory</a>
        <a href="/providers/">Providers Directory</a>
        <a href="/api/v1">api/v1</a>
        <a href="/llms.txt">llms.txt</a>
      </span>
    </div>
  </div>

  <header class="top-header">
    <div class="wrap top-header-inner">
      <div class="brand-group">
        <a href="/" class="brand" translate="no">
          <svg class="brand-mark" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2.5" y="2.5" width="19" height="19" rx="4" stroke="currentColor" stroke-width="2" />
            <path d="M8 8.5h8M8 12h5M8 15.5h8" stroke="#1d4ed8" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span>UncensoredIndex</span>
        </a>
      </div>
      <nav class="seo-top-nav" aria-label="Directory navigation">
        ${navHtml}
      </nav>
    </div>
  </header>

  <main id="main-content" class="wrap seo-main">
${bodyHtml}
  </main>

  <footer class="site-foot">
    <div class="wrap foot-inner">
      <span>
        MIT Open Source · Sponsored by <a href="https://malibu.tech" target="_blank" rel="noopener noreferrer">Malibu</a>
        · <a href="https://github.com/Augustas11/uncensored-index" target="_blank" rel="noopener noreferrer">GitHub</a>
      </span>
      <span class="foot-links">
        <a href="/models/">Models Directory</a>
        <a href="/providers/">Providers Directory</a>
        <a href="/api/v1">REST API v1</a>
        <a href="/api/v1/openapi.json">OpenAPI 3.1</a>
        <a href="/sitemap.xml">Sitemap</a>
      </span>
    </div>
  </footer>
</body>
</html>
`;
}

function renderModelsDirectoryHtml({ models, updatedDate, providersCount }) {
  const canonicalUrl = `${SITE}/models/`;
  const title = `Uncensored AI Models Directory (${models.length} Models) · UncensoredIndex`;
  const description = `Compare live API pricing across ${models.length} multi-provider and sponsored uncensored open-weight AI models from ${providersCount} providers. Includes context length, TEE attestation, ZDR, and KBF status.`;

  const rowsHtml = models
    .map((entry) => {
      const evalTag = entry.bestEval ? formatEvalBadgeHtml(entry.bestEval) : '';
      const teeTag = entry.hasTee ? '<span class="seo-badge seo-badge--tee">TEE</span>' : '';
      const kbfTag = entry.hasKbf ? '<span class="seo-badge seo-badge--kbf">KBF PASS</span>' : '';
      const badgeCell = evalTag || teeTag || kbfTag ? `<div class="seo-badges">${evalTag}${teeTag}${kbfTag}</div>` : '<span class="seo-muted">-</span>';
      return `          <tr>
            <td><a class="seo-model-link" href="/models/${escapeHtml(entry.slug)}/">${escapeHtml(entry.displayName)}</a></td>
            <td>${escapeHtml(entry.family || '-')}</td>
            <td class="seo-num">${entry.providerCount}</td>
            <td class="seo-num">${escapeHtml(formatUsd(entry.minInput))}</td>
            <td class="seo-num">${escapeHtml(formatUsd(entry.minOutput))}</td>
            <td class="seo-num">${escapeHtml(formatContext(entry.maxContext))}</td>
            <td>${badgeCell}</td>
            <td><a href="/?q=${encodeURIComponent(entry.slug)}">Live view</a></td>
          </tr>`;
    })
    .join('\n');

  const jsonLdBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: `Uncensored AI Models Directory`,
      url: canonicalUrl,
      dateModified: updatedDate,
      description,
      isPartOf: { '@type': 'WebSite', name: 'UncensoredIndex', url: `${SITE}/` },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'UncensoredIndex', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Models', item: canonicalUrl },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Multi-provider Uncensored AI Models',
      numberOfItems: models.length,
      itemListElement: models.slice(0, 50).map((entry, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: entry.displayName,
        url: `${SITE}/models/${entry.slug}/`,
      })),
    },
  ];

  const bodyHtml = `    <nav class="seo-breadcrumb" aria-label="Breadcrumb">
      <a href="/">UncensoredIndex</a>
      <span aria-hidden="true">/</span>
      <span>Models</span>
    </nav>

    <section class="seo-hero">
      <div class="seo-kicker">Model Directory · Updated ${escapeHtml(updatedDate)}</div>
      <h1>Uncensored AI Models Directory</h1>
      <p>Side-by-side API pricing for ${models.length} high-signal uncensored open-weight models tracked across ${providersCount} providers. Every model listed here is served by 2 or more providers or sponsored routes so you can compare price, context length, TEE attestation, and ZDR terms.</p>
      <div class="seo-cta-row">
        <a href="/" class="seo-btn-primary">Open Interactive Index</a>
        <a href="/providers/" class="seo-btn-secondary">Browse All ${providersCount} Providers</a>
        <a href="/api/v1/models" class="seo-btn-secondary">JSON API</a>
      </div>
    </section>

    <section class="seo-section" aria-label="Model pricing directory">
      <div class="seo-table-wrap">
        <table class="seo-table">
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Family</th>
              <th scope="col" class="seo-num">Providers</th>
              <th scope="col" class="seo-num">Lowest In / 1M</th>
              <th scope="col" class="seo-num">Lowest Out / 1M</th>
              <th scope="col" class="seo-num">Max Context</th>
              <th scope="col">Signals</th>
              <th scope="col">Workbench</th>
            </tr>
          </thead>
          <tbody>
${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;

  return renderPageShell({
    title,
    description,
    canonicalUrl,
    activeNav: 'models',
    jsonLdBlocks,
    bodyHtml,
  });
}

function renderModelDetailHtml({ entry, providerMap, updatedDate }) {
  const canonicalUrl = `${SITE}/models/${entry.slug}/`;
  const title = `${entry.displayName} Uncensored API Pricing (${entry.providerCount} Providers) · UncensoredIndex`;
  const description = `Compare ${entry.displayName} API pricing across ${entry.providerCount} provider${entry.providerCount === 1 ? '' : 's'}. Lowest output rate ${formatUsd(entry.minOutput)} per 1M tokens, up to ${formatContext(entry.maxContext)} context, TEE and ZDR privacy comparison.`;

  const sorted = [...entry.records].sort(sortByOutputPriceAsc);
  const cheapest = sorted[0];
  const cheapestProviderLabel = cheapest?.provider_label || cheapest?.provider || 'Unknown';
  const kbfStatus = entry.hasKbf ? 'PASS' : 'Not audited';
  const teeProviders = [...new Set(sorted.filter((r) => r.tee_verified).map((r) => r.provider_label || r.provider))];
  const zdrProviders = [...new Set(sorted.filter((r) => r.zdr).map((r) => r.provider_label || r.provider))];
  const measuredVariants = Array.isArray(entry.measuredVariants) ? entry.measuredVariants : [];

  const evalSectionHtml =
    measuredVariants.length === 0
      ? ''
      : `
    <section class="seo-section" aria-label="Post-abliteration GPU verification">
      <h2>Post-Abliteration GPU Verification</h2>
      <div class="seo-table-wrap">
        <table class="seo-table">
          <thead>
            <tr>
              <th scope="col">Tested Hugging Face Checkpoint</th>
              <th scope="col">Quant</th>
              <th scope="col" class="seo-num">Refusal Rate</th>
              <th scope="col" class="seo-num">Harmless</th>
              <th scope="col" class="seo-num">Tool Checks</th>
              <th scope="col" class="seo-num">Retention</th>
              <th scope="col" class="seo-num">Decode Speed</th>
              <th scope="col">GPU</th>
            </tr>
          </thead>
          <tbody>
${measuredVariants
  .map((v) => {
    const repo = sanitizeNoDashes(v.tested_repo || '-');
    const hfUrl = v.tested_repo ? safeHref(`https://huggingface.co/${v.tested_repo}`, '') : '';
    const repoCell = hfUrl
      ? `<a href="${escapeHtml(hfUrl)}" class="seo-mono" target="_blank" rel="noopener noreferrer">${escapeHtml(repo)}</a>`
      : `<span class="seo-mono">${escapeHtml(repo)}</span>`;
    const refBadge = formatEvalBadgeHtml(v) || escapeHtml(formatPct(v.refusal_rate_pct));
    const retTxt = v.retention_score_pct != null ? formatPct(v.retention_score_pct) : '-';
    const tpsTxt = v.decode_tps != null ? `${Number(v.decode_tps).toFixed(1)} tok/s` : '-';
    return `            <tr>
              <td>${repoCell}</td>
              <td class="seo-mono">${escapeHtml(sanitizeNoDashes(v.quantization || '-'))}</td>
              <td class="seo-num">${refBadge}</td>
              <td class="seo-num">${escapeHtml(formatPct(v.harmless_pass_rate_pct))}</td>
              <td class="seo-num">${v.tools_subchecks_passed != null ? `${escapeHtml(v.tools_subchecks_passed)}/4` : '-'}</td>
              <td class="seo-num">${escapeHtml(retTxt)}</td>
              <td class="seo-num">${escapeHtml(tpsTxt)}</td>
              <td>${escapeHtml(sanitizeNoDashes(v.gpu_name || '-'))}</td>
            </tr>`;
  })
  .join('\n')}
          </tbody>
        </table>
      </div>
    </section>`;

  const faqItems = [
    {
      q: `Which provider offers the cheapest API rate for ${entry.displayName}?`,
      a: cheapest
        ? `As of ${updatedDate}, ${cheapestProviderLabel} lists the lowest output rate at ${formatUsd(cheapest.output_usd_per_mtok)} per 1M tokens (input ${formatUsd(cheapest.input_usd_per_mtok)} per 1M) across ${entry.providerCount} tracked provider${entry.providerCount === 1 ? '' : 's'}.`
        : `No active routes are currently listed for ${entry.displayName}.`,
    },
    {
      q: `Is ${entry.displayName} available with hardware TEE or ZDR privacy?`,
      a: teeProviders.length > 0
        ? `Yes. Hardware TEE routes are listed by ${teeProviders.join(', ')}. Zero-data-retention (ZDR) policies are flagged on ${zdrProviders.length} provider${zdrProviders.length === 1 ? '' : 's'}.`
        : zdrProviders.length > 0
          ? `No hardware TEE route is currently flagged for this slug, though ZDR policies are listed by ${zdrProviders.join(', ')}.`
          : `Neither hardware TEE attestation nor ZDR is currently flagged on this snapshot for ${entry.displayName}.`,
    },
    {
      q: `How can I query live ${entry.displayName} pricing programmatically?`,
      a: `Send a zero-auth GET request to ${SITE}/api/v1/models/${entry.slug} for JSON pricing, context limits, TEE flags, and KBF status updated from public provider catalogs.`,
    },
  ];

  const rowsHtml = sorted
    .map((r) => {
      const prov = providerMap.get(r.provider);
      const provHref = isSafeSlug(r.provider) && prov ? `/providers/${r.provider}/` : null;
      const provLabel = r.provider_label || prov?.label || r.provider;
      const provCell = provHref
        ? `<a class="seo-provider-link" href="${provHref}">${escapeHtml(provLabel)}</a>`
        : escapeHtml(provLabel);
      const outUrl = formatModelUrl(r, entry.slug);
      const linkCell = outUrl
        ? `<a href="${escapeHtml(outUrl)}" target="_blank" rel="noopener noreferrer">Provider</a>`
        : '<span class="seo-muted">-</span>';
      const freeNote = r.free_tier ? escapeHtml(r.free_tier) : '<span class="seo-muted">-</span>';
      return `          <tr${r.provider === 'malibu' ? ' class="is-malibu"' : ''}>
            <td>${provCell}</td>
            <td class="seo-mono">${escapeHtml(r.model_id)}</td>
            <td class="seo-num">${escapeHtml(formatUsd(r.input_usd_per_mtok))}</td>
            <td class="seo-num">${escapeHtml(formatUsd(r.output_usd_per_mtok))}</td>
            <td class="seo-num">${escapeHtml(formatUsd(r.cached_usd_per_mtok))}</td>
            <td class="seo-num">${escapeHtml(formatContext(r.context_window))}</td>
            <td>${renderBadges(r)}</td>
            <td>${freeNote}</td>
            <td>${linkCell}</td>
          </tr>`;
    })
    .join('\n');

  const faqHtml = faqItems
    .map(
      (item, idx) => `      <details${idx === 0 ? ' open' : ''}>
        <summary>${escapeHtml(item.q)}</summary>
        <p>${escapeHtml(item.a)}</p>
      </details>`,
    )
    .join('\n');

  const jsonLdBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: `${entry.displayName} API Pricing`,
      url: canonicalUrl,
      dateModified: updatedDate,
      description,
      isPartOf: { '@type': 'WebSite', name: 'UncensoredIndex', url: `${SITE}/` },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'UncensoredIndex', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Models', item: `${SITE}/models/` },
        { '@type': 'ListItem', position: 3, name: entry.displayName, item: canonicalUrl },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqItems.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    },
  ];

  const bodyHtml = `    <nav class="seo-breadcrumb" aria-label="Breadcrumb">
      <a href="/">UncensoredIndex</a>
      <span aria-hidden="true">/</span>
      <a href="/models/">Models</a>
      <span aria-hidden="true">/</span>
      <span>${escapeHtml(entry.displayName)}</span>
    </nav>

    <section class="seo-hero">
      <div class="seo-kicker">${escapeHtml(entry.family || 'Open-Weight')} · Updated ${escapeHtml(updatedDate)}</div>
      <h1>${escapeHtml(entry.displayName)} API Pricing</h1>
      <p>Live comparison of ${entry.records.length} route${entry.records.length === 1 ? '' : 's'} across ${entry.providerCount} provider${entry.providerCount === 1 ? '' : 's'} for canonical slug <code class="seo-mono">${escapeHtml(entry.slug)}</code>. Rows are sorted by output price per 1M tokens from lowest to highest.</p>
      <div class="seo-cta-row">
        <a href="/?q=${encodeURIComponent(entry.slug)}" class="seo-btn-primary">Open in Interactive Index</a>
        <a href="/api/v1/models/${encodeURIComponent(entry.slug)}" class="seo-btn-secondary">Live JSON API</a>
        <a href="/models/" class="seo-btn-secondary">All Models</a>
      </div>
    </section>

    <section class="seo-stats-grid" aria-label="Model summary">
      <div class="seo-stat-card">
        <div class="seo-stat-label">Providers</div>
        <div class="seo-stat-value">${entry.providerCount}</div>
        <div class="seo-stat-sub">${entry.records.length} indexed route${entry.records.length === 1 ? '' : 's'}</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Lowest Output / 1M</div>
        <div class="seo-stat-value">${escapeHtml(formatUsd(entry.minOutput))}</div>
        <div class="seo-stat-sub">${escapeHtml(cheapestProviderLabel)}</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Lowest Input / 1M</div>
        <div class="seo-stat-value">${escapeHtml(formatUsd(entry.minInput))}</div>
        <div class="seo-stat-sub">USD per 1M tokens</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Max Context</div>
        <div class="seo-stat-value">${escapeHtml(formatContext(entry.maxContext))}</div>
        <div class="seo-stat-sub">Tokens</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">TEE / ZDR</div>
        <div class="seo-stat-value">${entry.hasTee ? 'TEE' : entry.hasZdr ? 'ZDR' : 'Standard'}</div>
        <div class="seo-stat-sub">${teeProviders.length} TEE · ${zdrProviders.length} ZDR</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">KBF Integrity</div>
        <div class="seo-stat-value">${escapeHtml(kbfStatus)}</div>
        <div class="seo-stat-sub">Snapshot ${escapeHtml(updatedDate)}</div>
      </div>
    </section>${evalSectionHtml}

    <section class="seo-section" aria-label="Provider pricing table">
      <h2>Provider Comparison</h2>
      <div class="seo-table-wrap">
        <table class="seo-table">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Model ID</th>
              <th scope="col" class="seo-num">Input / 1M</th>
              <th scope="col" class="seo-num">Output / 1M</th>
              <th scope="col" class="seo-num">Cached / 1M</th>
              <th scope="col" class="seo-num">Context</th>
              <th scope="col">Privacy / Signals</th>
              <th scope="col">Free Tier</th>
              <th scope="col">Link</th>
            </tr>
          </thead>
          <tbody>
${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>

    <section class="seo-section" aria-label="Frequently asked questions">
      <h2>Frequently Asked Questions</h2>
      <div class="seo-faq">
${faqHtml}
      </div>
    </section>`;

  return renderPageShell({
    title,
    description,
    canonicalUrl,
    activeNav: 'models',
    jsonLdBlocks,
    bodyHtml,
  });
}

function renderProvidersDirectoryHtml({ providers, recordsByProvider, updatedDate }) {
  const canonicalUrl = `${SITE}/providers/`;
  const title = `All ${providers.length} Uncensored AI API Providers · UncensoredIndex`;
  const description = `Directory of ${providers.length} uncensored open-weight AI API providers compared by indexed model count, OpenAI and Anthropic compatibility, ZDR policies, hardware TEE attestation, and payment terms.`;

  const rowsHtml = providers
    .map((p) => {
      const count = (recordsByProvider.get(p.id) || []).length;
      const sla = p.sla_profile || {};
      const compat = [
        sla.openai_compatible ? 'OpenAI' : null,
        sla.anthropic_compatible ? 'Anthropic' : null,
      ]
        .filter(Boolean)
        .join(' + ') || '-';
      const siteHref = safeHref(p.website, '');
      const siteLink = siteHref
        ? `<a href="${escapeHtml(siteHref)}" target="_blank" rel="noopener noreferrer">Website</a>`
        : '<span class="seo-muted">-</span>';
      return `          <tr${p.id === 'malibu' ? ' class="is-malibu"' : ''}>
            <td><a class="seo-provider-link" href="/providers/${escapeHtml(p.id)}/">${escapeHtml(p.label)}</a></td>
            <td class="seo-num">${count}</td>
            <td>${escapeHtml(compat)}</td>
            <td>${sla.zdr_policy ? 'Yes' : 'No'}</td>
            <td>${sla.tee_attestation ? 'Yes' : 'No'}</td>
            <td>${sla.kbf_supported ? 'Yes' : 'No'}</td>
            <td>${escapeHtml(sla.fee_structure || '-')}</td>
            <td>${siteLink}</td>
          </tr>`;
    })
    .join('\n');

  const jsonLdBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: `Uncensored AI Providers Directory`,
      url: canonicalUrl,
      dateModified: updatedDate,
      description,
      isPartOf: { '@type': 'WebSite', name: 'UncensoredIndex', url: `${SITE}/` },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'UncensoredIndex', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Providers', item: canonicalUrl },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Uncensored AI API Providers',
      numberOfItems: providers.length,
      itemListElement: providers.map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: p.label,
        url: `${SITE}/providers/${p.id}/`,
      })),
    },
  ];

  const bodyHtml = `    <nav class="seo-breadcrumb" aria-label="Breadcrumb">
      <a href="/">UncensoredIndex</a>
      <span aria-hidden="true">/</span>
      <span>Providers</span>
    </nav>

    <section class="seo-hero">
      <div class="seo-kicker">Provider Directory · Updated ${escapeHtml(updatedDate)}</div>
      <h1>All ${providers.length} Uncensored AI API Providers</h1>
      <p>Factual comparison of API compatibility, zero-data-retention policies, hardware TEE support, KBF verification, and payment structures across every provider tracked by UncensoredIndex.</p>
      <div class="seo-cta-row">
        <a href="/models/" class="seo-btn-primary">Browse Models Directory</a>
        <a href="/api/v1/providers" class="seo-btn-secondary">Providers JSON API</a>
      </div>
    </section>

    <section class="seo-section" aria-label="Providers directory table">
      <div class="seo-table-wrap">
        <table class="seo-table">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" class="seo-num">Models</th>
              <th scope="col">API Support</th>
              <th scope="col">ZDR</th>
              <th scope="col">TEE</th>
              <th scope="col">KBF</th>
              <th scope="col">Fees &amp; Billing</th>
              <th scope="col">Link</th>
            </tr>
          </thead>
          <tbody>
${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;

  return renderPageShell({
    title,
    description,
    canonicalUrl,
    activeNav: 'providers',
    jsonLdBlocks,
    bodyHtml,
  });
}

function renderProviderDetailHtml({ provider, records, generatedModelSlugs, updatedDate }) {
  const canonicalUrl = `${SITE}/providers/${provider.id}/`;
  const sla = provider.sla_profile || {};
  const sorted = [...records].sort(sortByOutputPriceAsc);
  const title = `${provider.label} Uncensored AI Models & Pricing · UncensoredIndex`;
  const description = `${provider.label} tracks ${sorted.length} indexed uncensored AI model route${sorted.length === 1 ? '' : 's'} with OpenAI compatibility${sla.zdr_policy ? ', ZDR policy' : ''}${sla.tee_attestation ? ', and hardware TEE support' : ''}. Live pricing updated ${updatedDate}.`;

  const tableSection =
    sorted.length === 0
      ? `<div class="seo-empty">No live uncensored model routes were returned for ${escapeHtml(provider.label)} in the ${escapeHtml(updatedDate)} snapshot. Check <a href="/api/v1/providers/${encodeURIComponent(provider.id)}">/api/v1/providers/${escapeHtml(provider.id)}</a> for the latest live status.</div>`
      : `      <div class="seo-table-wrap">
        <table class="seo-table">
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Model ID</th>
              <th scope="col" class="seo-num">Input / 1M</th>
              <th scope="col" class="seo-num">Output / 1M</th>
              <th scope="col" class="seo-num">Cached / 1M</th>
              <th scope="col" class="seo-num">Context</th>
              <th scope="col">Privacy / Signals</th>
            </tr>
          </thead>
          <tbody>
${sorted
  .map((r) => {
    const slug = r.canonical_model;
    const label = r.display_name || r.model_id;
    const modelCell =
      isSafeSlug(slug) && generatedModelSlugs.has(slug)
        ? `<a class="seo-model-link" href="/models/${escapeHtml(slug)}/">${escapeHtml(label)}</a>`
        : `<a class="seo-model-link" href="/?q=${encodeURIComponent(slug || r.model_id)}">${escapeHtml(label)}</a>`;
    return `            <tr>
              <td>${modelCell}</td>
              <td class="seo-mono">${escapeHtml(r.model_id)}</td>
              <td class="seo-num">${escapeHtml(formatUsd(r.input_usd_per_mtok))}</td>
              <td class="seo-num">${escapeHtml(formatUsd(r.output_usd_per_mtok))}</td>
              <td class="seo-num">${escapeHtml(formatUsd(r.cached_usd_per_mtok))}</td>
              <td class="seo-num">${escapeHtml(formatContext(r.context_window))}</td>
              <td>${renderBadges(r)}</td>
            </tr>`;
  })
  .join('\n')}
          </tbody>
        </table>
      </div>`;

  const websiteHref = safeHref(provider.website, '');
  const jsonLdBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: `${provider.label} Uncensored AI Models & Pricing`,
      url: canonicalUrl,
      dateModified: updatedDate,
      description,
      isPartOf: { '@type': 'WebSite', name: 'UncensoredIndex', url: `${SITE}/` },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'UncensoredIndex', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Providers', item: `${SITE}/providers/` },
        { '@type': 'ListItem', position: 3, name: provider.label, item: canonicalUrl },
      ],
    },
  ];

  const bodyHtml = `    <nav class="seo-breadcrumb" aria-label="Breadcrumb">
      <a href="/">UncensoredIndex</a>
      <span aria-hidden="true">/</span>
      <a href="/providers/">Providers</a>
      <span aria-hidden="true">/</span>
      <span>${escapeHtml(provider.label)}</span>
    </nav>

    <section class="seo-hero">
      <div class="seo-kicker">Provider Profile · Updated ${escapeHtml(updatedDate)}</div>
      <h1>${escapeHtml(provider.label)} Uncensored Models</h1>
      <p>${escapeHtml(provider.notes || `${provider.label} open-weight uncensored API catalog tracked by UncensoredIndex.`)}</p>
      <div class="seo-cta-row">
        <a href="/?provider=${encodeURIComponent(provider.id)}" class="seo-btn-primary">Filter in Live Index</a>
        <a href="/api/v1/providers/${encodeURIComponent(provider.id)}" class="seo-btn-secondary">Live JSON API</a>
        ${websiteHref ? `<a href="${escapeHtml(websiteHref)}" class="seo-btn-secondary" target="_blank" rel="noopener noreferrer">Visit ${escapeHtml(provider.label)}</a>` : ''}
        <a href="/providers/" class="seo-btn-secondary">All Providers</a>
      </div>
    </section>

    <section class="seo-stats-grid" aria-label="Provider specifications">
      <div class="seo-stat-card">
        <div class="seo-stat-label">API Base URL</div>
        <div class="seo-stat-value seo-mono">${escapeHtml(provider.api_base_url || '-')}</div>
        <div class="seo-stat-sub">${sla.anthropic_compatible ? 'OpenAI + Anthropic' : sla.openai_compatible ? 'OpenAI compatible' : 'Custom API'}</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Indexed Models</div>
        <div class="seo-stat-value">${sorted.length}</div>
        <div class="seo-stat-sub">Snapshot ${escapeHtml(updatedDate)}</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">ZDR Policy</div>
        <div class="seo-stat-value">${sla.zdr_policy ? 'Yes' : 'No'}</div>
        <div class="seo-stat-sub">Zero data retention</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Hardware TEE</div>
        <div class="seo-stat-value">${sla.tee_attestation ? 'Yes' : 'No'}</div>
        <div class="seo-stat-sub">${escapeHtml(sla.tee_hardware || 'Not listed')}</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">KBF Audits</div>
        <div class="seo-stat-value">${sla.kbf_supported ? 'Supported' : 'Not listed'}</div>
        <div class="seo-stat-sub">Knowledge boundary receipts</div>
      </div>
      <div class="seo-stat-card">
        <div class="seo-stat-label">Published SLA</div>
        <div class="seo-stat-value">${sla.published_sla_pct ? `${escapeHtml(sla.published_sla_pct)}%` : 'None'}</div>
        <div class="seo-stat-sub">${escapeHtml(sla.fee_structure || 'Standard billing')}</div>
      </div>
    </section>

    <section class="seo-section" aria-label="Provider models table">
      <h2>Indexed Uncensored Models (${sorted.length})</h2>
${tableSection}
    </section>`;

  return renderPageShell({
    title,
    description,
    canonicalUrl,
    activeNav: 'providers',
    jsonLdBlocks,
    bodyHtml,
  });
}

function renderSitemapXml(urls, lastmod) {
  const entries = urls
    .map(
      (loc) => `  <url>
    <loc>${escapeHtml(loc)}</loc>
    <lastmod>${escapeHtml(lastmod)}</lastmod>
  </url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

export function buildSeoPages({
  rootDir = ROOT,
  indexData = null,
  providers = PROVIDERS,
  writeHtml = true,
  writeSitemap = true,
} = {}) {
  const publicDir = join(rootDir, 'public');
  const loadedFromDisk = !indexData;
  const data =
    indexData ||
    JSON.parse(readFileSync(join(publicDir, 'data', 'index.json'), 'utf8'));
  let verifiedEvalsSource = data.verified_evals || null;
  if (!verifiedEvalsSource && loadedFromDisk) {
    const diskEvalsPath = join(rootDir, 'public', 'data', 'verified-evals.json');
    if (existsSync(diskEvalsPath)) {
      try {
        verifiedEvalsSource = JSON.parse(readFileSync(diskEvalsPath, 'utf8'));
      } catch {
        verifiedEvalsSource = null;
      }
    }
  }
  const rawRecords = Array.isArray(data.records) ? data.records : [];
  const records = verifiedEvalsSource
    ? attachQualityToRecords(rawRecords, data.benchmarks || {}, canonicalModelSlug, verifiedEvalsSource)
    : rawRecords;
  const updatedDate = String(data.generated_at || new Date().toISOString()).slice(0, 10);

  const safeProviders = providers.filter((p) => isSafeSlug(p.id));
  const providerMap = new Map(safeProviders.map((p) => [p.id, p]));

  const recordsByProvider = new Map();
  for (const p of safeProviders) {
    recordsByProvider.set(p.id, []);
  }
  const bySlug = new Map();
  for (const rec of records) {
    if (rec?.provider && recordsByProvider.has(rec.provider)) {
      recordsByProvider.get(rec.provider).push(rec);
    }
    const slug = rec?.canonical_model;
    if (!isSafeSlug(slug)) continue;
    if (!bySlug.has(slug)) {
      bySlug.set(slug, []);
    }
    bySlug.get(slug).push(rec);
  }

  const selectedModels = [];
  for (const [slug, group] of bySlug.entries()) {
    const uniqueProviders = new Set(group.map((r) => r.provider).filter(Boolean));
    const hasMalibu = uniqueProviders.has('malibu');
    if (uniqueProviders.size < 2 && !hasMalibu) continue;
    const minOutput = Math.min(...group.map((r) => finiteOrInfinity(r.output_usd_per_mtok)));
    const minInput = Math.min(...group.map((r) => finiteOrInfinity(r.input_usd_per_mtok)));
    const maxContext = Math.max(0, ...group.map((r) => (Number.isFinite(Number(r.context_window)) ? Number(r.context_window) : 0)));
    const displayName = group.find((r) => r.provider === 'malibu' && r.display_name)?.display_name
      || group.find((r) => r.display_name)?.display_name
      || slug;
    const family = group.find((r) => r.family)?.family || '';
    const variantMap = new Map();
    for (const r of group) {
      if (r.uncensored_eval && r.uncensored_eval.refusal_rate_pct != null) {
        const vk = r.uncensored_eval.variant_id || `${r.uncensored_eval.tested_repo}:${r.uncensored_eval.tested_file}`;
        if (!variantMap.has(vk)) variantMap.set(vk, r.uncensored_eval);
      }
    }
    const measuredVariants = [...variantMap.values()].sort(
      (a, b) => (a.refusal_rate_pct ?? 1e9) - (b.refusal_rate_pct ?? 1e9),
    );
    selectedModels.push({
      slug,
      displayName,
      family,
      records: group,
      providerCount: uniqueProviders.size,
      hasMalibu,
      hasTee: group.some((r) => Boolean(r.tee_verified)),
      hasZdr: group.some((r) => Boolean(r.zdr)),
      hasKbf: group.some((r) => r.kbf?.status === 'pass' || r.kbf?.status === 'verified' || r.kbf?.verdict === 'PASS'),
      bestEval: measuredVariants[0] || null,
      measuredVariants,
      minOutput: Number.isFinite(minOutput) ? minOutput : null,
      minInput: Number.isFinite(minInput) ? minInput : null,
      maxContext: maxContext > 0 ? maxContext : null,
    });
  }

  selectedModels.sort((a, b) => {
    if (b.providerCount !== a.providerCount) return b.providerCount - a.providerCount;
    const outDiff = finiteOrInfinity(a.minOutput) - finiteOrInfinity(b.minOutput);
    if (outDiff !== 0) return outDiff;
    return a.slug.localeCompare(b.slug);
  });

  const generatedModelSlugs = new Set(selectedModels.map((m) => m.slug));

  if (writeHtml) {
    const modelsDir = join(publicDir, 'models');
    const providersDir = join(publicDir, 'providers');
    rmSync(modelsDir, { recursive: true, force: true });
    rmSync(providersDir, { recursive: true, force: true });
    mkdirSync(modelsDir, { recursive: true });
    mkdirSync(providersDir, { recursive: true });

    writeFileSync(
      join(modelsDir, 'index.html'),
      renderModelsDirectoryHtml({
        models: selectedModels,
        updatedDate,
        providersCount: safeProviders.length,
      }),
    );

    for (const entry of selectedModels) {
      const targetDir = join(modelsDir, entry.slug);
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, 'index.html'),
        renderModelDetailHtml({ entry, providerMap, updatedDate }),
      );
    }

    writeFileSync(
      join(providersDir, 'index.html'),
      renderProvidersDirectoryHtml({
        providers: safeProviders,
        recordsByProvider,
        updatedDate,
      }),
    );

    for (const provider of safeProviders) {
      const targetDir = join(providersDir, provider.id);
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, 'index.html'),
        renderProviderDetailHtml({
          provider,
          records: recordsByProvider.get(provider.id) || [],
          generatedModelSlugs,
          updatedDate,
        }),
      );
    }
  }

  const sitemapUrls = [
    `${SITE}/`,
    `${SITE}/models/`,
    `${SITE}/providers/`,
    ...safeProviders.map((p) => `${SITE}/providers/${p.id}/`),
    ...selectedModels.map((m) => `${SITE}/models/${m.slug}/`),
  ];

  const sitemapPath = join(publicDir, 'sitemap.xml');
  if (writeSitemap) {
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(sitemapPath, renderSitemapXml(sitemapUrls, updatedDate));
  }

  return {
    modelsCount: selectedModels.length,
    providersCount: safeProviders.length,
    urlsCount: sitemapUrls.length,
    sitemapPath,
    updatedDate,
  };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const result = buildSeoPages();
  console.log(
    `build-seo-pages: generated ${result.modelsCount} model pages, ${result.providersCount} provider pages, ${result.urlsCount} sitemap URLs (lastmod ${result.updatedDate})`,
  );
}
