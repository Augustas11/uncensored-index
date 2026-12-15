import { toCsv } from '../public/lib/normalize.mjs';
import { buildLiveMergedIndex, setStandardApiHeaders } from './_live-malibu.mjs';

function parseRequestedFormat(req) {
  const url = new URL(req.url || '/api/index', 'https://uncensoredindex.ai');
  const raw = req.query?.format ?? url.searchParams.get('format') ?? 'json';
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  return String(candidate || 'json').trim().toLowerCase() === 'csv' ? 'csv' : 'json';
}

export function createIndexHandler(deps = {}) {
  return async function handler(req, res) {
    if (req.method === 'OPTIONS') {
      setStandardApiHeaders(res, 'application/json; charset=utf-8');
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }

    try {
      const format = parseRequestedFormat(req);
      const payload = await buildLiveMergedIndex(deps);

      res.statusCode = 200;
      if (format === 'csv') {
        setStandardApiHeaders(res, 'text/csv; charset=utf-8');
        res.end(req.method === 'HEAD' ? '' : toCsv(payload.records || []));
        return;
      }

      setStandardApiHeaders(res, 'application/json; charset=utf-8');
      res.end(req.method === 'HEAD' ? '' : JSON.stringify(payload));
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'index_unavailable', message: err?.message || 'Unknown error' }));
    }
  };
}

export default createIndexHandler();
