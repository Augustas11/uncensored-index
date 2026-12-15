import { buildLiveMalibuPayload, setStandardApiHeaders } from './_live-malibu.mjs';

export function createMalibuPricesHandler(deps = {}) {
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
      const payload = await buildLiveMalibuPayload(deps);
      res.statusCode = 200;
      setStandardApiHeaders(res, 'application/json; charset=utf-8');
      res.end(req.method === 'HEAD' ? '' : JSON.stringify(payload));
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'malibu_prices_unavailable', message: err?.message || 'Unknown error' }));
    }
  };
}

export default createMalibuPricesHandler();
