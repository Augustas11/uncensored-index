import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PROVIDERS } from '../public/lib/providers.mjs';
import { buildSeoPages, isSafeSlug } from '../scripts/build-seo-pages.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function extractJsonLdBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1]),
  );
}

test('buildSeoPages generates valid directory, model, provider pages and sitemap from real snapshot', () => {
  const indexData = JSON.parse(readFileSync(join(ROOT, 'public', 'data', 'index.json'), 'utf8'));
  const tmpRoot = mkdtempSync(join(tmpdir(), 'uncensoredindex-seo-'));
  try {
    const result = buildSeoPages({
      rootDir: tmpRoot,
      indexData,
      providers: PROVIDERS,
      writeHtml: true,
      writeSitemap: true,
    });

    assert.ok(result.modelsCount >= 40, `expected >= 40 model pages, got ${result.modelsCount}`);
    assert.equal(result.providersCount, PROVIDERS.length);
    assert.ok(result.urlsCount >= 60, `expected >= 60 sitemap URLs, got ${result.urlsCount}`);

    const modelsIndexPath = join(tmpRoot, 'public', 'models', 'index.html');
    const providersIndexPath = join(tmpRoot, 'public', 'providers', 'index.html');
    const sitemapPath = join(tmpRoot, 'public', 'sitemap.xml');
    assert.ok(existsSync(modelsIndexPath), 'models/index.html missing');
    assert.ok(existsSync(providersIndexPath), 'providers/index.html missing');
    assert.ok(existsSync(sitemapPath), 'sitemap.xml missing');

    const modelsIndexHtml = readFileSync(modelsIndexPath, 'utf8');
    assert.ok(modelsIndexHtml.includes('href="https://uncensoredindex.ai/models/"'));
    assert.ok(!modelsIndexHtml.includes('undefined') && !modelsIndexHtml.includes('NaN'));
    const modelsIndexLd = extractJsonLdBlocks(modelsIndexHtml);
    assert.ok(modelsIndexLd.length >= 3);

    const providersIndexHtml = readFileSync(providersIndexPath, 'utf8');
    assert.ok(providersIndexHtml.includes('href="https://uncensoredindex.ai/providers/"'));
    assert.ok(!providersIndexHtml.includes('undefined') && !providersIndexHtml.includes('NaN'));
    const providersIndexLd = extractJsonLdBlocks(providersIndexHtml);
    assert.ok(providersIndexLd.length >= 3);

    const sitemapXml = readFileSync(sitemapPath, 'utf8');
    assert.match(sitemapXml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    const locs = [...sitemapXml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    assert.equal(locs.length, result.urlsCount);
    assert.ok(locs.includes('https://uncensoredindex.ai/'));
    assert.ok(locs.includes('https://uncensoredindex.ai/models/'));
    assert.ok(locs.includes('https://uncensoredindex.ai/providers/'));
    assert.ok(locs.includes('https://uncensoredindex.ai/best-uncensored-ai-apis-2027/'));
    assert.ok(locs.includes('https://uncensoredindex.ai/best-sillytavern-api-providers-2027/'));

    for (const guideSlug of ['best-uncensored-ai-apis-2027', 'best-sillytavern-api-providers-2027']) {
      const gPath = join(tmpRoot, 'public', guideSlug, 'index.html');
      assert.ok(existsSync(gPath), `guide page missing for ${guideSlug}`);
      const gHtml = readFileSync(gPath, 'utf8');
      assert.ok(gHtml.includes(`href="https://uncensoredindex.ai/${guideSlug}/"`), `${guideSlug}: missing canonical`);
      assert.ok(!gHtml.includes('undefined') && !gHtml.includes('NaN'), `${guideSlug}: contains undefined/NaN`);
      assert.doesNotMatch(gHtml, /[\u2014\u2013]/, `${guideSlug}: contains em/en dash`);
      const gLd = extractJsonLdBlocks(gHtml);
      assert.ok(gLd.length >= 3, `${guideSlug}: expected >=3 JSON-LD blocks`);
    }

    const rootIndexHtml = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(rootIndexHtml.includes('name="google-site-verification" content="K2_n-ECNi8Ct1YCEC14rPeVJR37lcGC01x8ya28x-fI"'));
    assert.ok(rootIndexHtml.includes('name="msvalidate.01" content="4E8BE4ED51DD04F34C54E1D1A68AFE7D"'));

    for (const p of PROVIDERS) {
      const pPath = join(tmpRoot, 'public', 'providers', p.id, 'index.html');
      assert.ok(existsSync(pPath), `provider page missing for ${p.id}`);
      const html = readFileSync(pPath, 'utf8');
      assert.ok(html.includes(`href="https://uncensoredindex.ai/providers/${p.id}/"`));
      assert.ok(locs.includes(`https://uncensoredindex.ai/providers/${p.id}/`));
      const ld = extractJsonLdBlocks(html);
      assert.ok(ld.length >= 2, `provider ${p.id} missing JSON-LD`);
      assert.ok(!html.includes('NaN'), `provider ${p.id} contains NaN`);
    }

    const modelDirs = readdirSync(join(tmpRoot, 'public', 'models'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    assert.equal(modelDirs.length, result.modelsCount);
    for (const slug of modelDirs) {
      const mPath = join(tmpRoot, 'public', 'models', slug, 'index.html');
      const html = readFileSync(mPath, 'utf8');
      assert.ok(html.includes(`href="https://uncensoredindex.ai/models/${slug}/"`), `${slug}: missing canonical`);
      assert.ok(locs.includes(`https://uncensoredindex.ai/models/${slug}/`), `${slug}: missing from sitemap`);
      const ld = extractJsonLdBlocks(html);
      assert.ok(ld.length >= 3, `${slug}: expected WebPage + BreadcrumbList + FAQPage JSON-LD`);
      assert.ok(!html.includes('NaN'), `${slug}: contains NaN`);
      assert.doesNotMatch(html, /[\u2014\u2013]/, `${slug}: contains em/en dash`);
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('buildSeoPages escapes XSS payloads and rejects path traversal slugs', () => {
  assert.equal(isSafeSlug('../evil'), false);
  assert.equal(isSafeSlug('valid-slug-1.2_a'), true);
  assert.equal(isSafeSlug('a/b'), false);

  const syntheticData = {
    generated_at: '2026-12-22T00:00:00.000Z',
    records: [
      {
        provider: 'malibu',
        provider_label: 'Malibu',
        canonical_model: 'xss-test-model',
        display_name: '<script>alert(1)</script> Safe Name',
        model_id: 'xss/<script>alert(2)</script>',
        input_usd_per_mtok: 0.1,
        output_usd_per_mtok: 0.3,
        cached_usd_per_mtok: 0.01,
        context_window: 131072,
        tee_verified: true,
        zdr: true,
        kbf: { status: 'pass', verdict: 'PASS' },
        model_url: 'https://malibu.tech/models/xss-test-model/',
      },
      {
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        canonical_model: '../evil',
        display_name: 'Traversal Attempt',
        model_id: 'bad/traversal',
        input_usd_per_mtok: 0.1,
        output_usd_per_mtok: 0.2,
      },
    ],
  };

  const tmpRoot = mkdtempSync(join(tmpdir(), 'uncensoredindex-xss-'));
  try {
    const result = buildSeoPages({
      rootDir: tmpRoot,
      indexData: syntheticData,
      providers: PROVIDERS.slice(0, 2),
      writeHtml: true,
      writeSitemap: true,
    });
    assert.equal(result.modelsCount, 1);
    assert.ok(!existsSync(join(tmpRoot, 'public', 'evil')));
    const html = readFileSync(join(tmpRoot, 'public', 'models', 'xss-test-model', 'index.html'), 'utf8');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag leaked into HTML');
    assert.ok(!html.includes('<script>alert(2)</script>'), 'raw model_id script tag leaked into HTML');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    const ld = extractJsonLdBlocks(html);
    assert.ok(ld.length >= 3);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
