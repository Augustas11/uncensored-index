#!/usr/bin/env node
/**
 * Zero-dependency local dev server that serves public/ static files AND
 * invokes Vercel-style /api/index, /api/malibu-prices, and /api/v1/* handlers locally.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import indexHandler from '../api/index.mjs';
import malibuPricesHandler from '../api/malibu-prices.mjs';
import v1Handler from '../api/v1.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/api/index') {
      await indexHandler(req, res);
      return;
    }
    if (url.pathname === '/api/malibu-prices') {
      await malibuPricesHandler(req, res);
      return;
    }
    if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) {
      await v1Handler(req, res);
      return;
    }

    let relPath = url.pathname === '/' ? '/index.html' : url.pathname;
    relPath = normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    let filePath = join(PUBLIC_DIR, relPath);

    try {
      const info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = join(filePath, 'index.html');
      }
    } catch {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
      return;
    }

    const content = await readFile(filePath);
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME[extname(filePath)] || 'application/octet-stream');
    res.end(content);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(err?.message || 'Internal error');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`uncensoredindex dev server running at http://127.0.0.1:${PORT}`);
});
