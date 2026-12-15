# UncensoredIndex (`uncensoredindex.ai`)

All providers and uncensored open-weight AI models in one place. Live pricing, quality benchmarks, Knowledge Boundary as Fingerprint (KBF) integrity receipts, service SLA telemetry, REST API v1, client config generator, and browser latency tester.

**Disclosure:** This project is open-source (MIT) and sponsored by [Malibu](https://malibu.tech) (`https://malibu.tech/pricing-index.json`). Every provider entry is pulled from public upstream APIs via [`scripts/sync-index.mjs`](./scripts/sync-index.mjs), [`api/v1.mjs`](./api/v1.mjs), and [`api/index.mjs`](./api/index.mjs). See [`METHODOLOGY.md`](./METHODOLOGY.md) for normalization rules.

## Public REST API v1 (`/api/v1/*`)

Zero-auth JSON and CSV endpoints with CORS (`*`) and 5-minute edge caching (`s-maxage=300`):

- `GET /api/v1` — API discovery and live index summary
- `GET /api/v1/openapi.json` — OpenAPI 3.1.0 specification
- `GET /api/v1/models` — Filter by `q`, `model`, `provider`, `family`, `max_output_price`, `max_workload_cost`, `min_context`, `min_quality`, `min_trust`, `min_uptime`, `tee`, `kbf`, `zdr`, `free`, `cached`, `tools`, `vision`, `reasoning`, `sort`, `limit`, `offset`, `format=csv`
- `GET /api/v1/models/{canonical_slug}` — All provider offerings and price spread for a canonical model
- `GET /api/v1/providers` — All 17 providers with community ratings, SLA profile, KBF coverage, and catalog RTT
- `GET /api/v1/providers/{id}` — Provider profile and indexed uncensored models
- `GET /api/v1/compare?model={slug}` or `?keys=provider:model,...` — Side-by-side comparison with automatic winner detection
- `GET /api/v1/recommend?priority=balanced|cheapest|quality|privacy|sla|kbf` — Primary route, multi-provider failovers, and generated client config
- `GET /api/v1/kbf?include_receipts=true` — Knowledge Boundary as Fingerprint status and signed canary receipts
- `GET /api/v1/sla` — Measured 24h uptime, TTFT, throughput, catalog RTT, and published SLA terms
- `GET /api/v1/quality` — Artificial Analysis quality benchmarks and quality-per-dollar rankings
- `GET / POST /api/v1/votes` — Read and submit community upvotes/downvotes per provider (provider scores default to `null` until voted)
- `GET /api/v1/rewards` — Reward rates (`100 Coins = $1.00` Malibu API credit), verified submitter leaderboard, and handle balance
- `POST /api/v1/submissions` — Submit a missing provider (`+500 Coins`), missing model (`+100 Coins`), or price/SLA fix (`+50 Coins`)
- `POST /api/v1/rewards/redeem` — Exchange verified Coins (`500` minimum) for Malibu API credits

Legacy compatibility endpoints remain active at `/api/index`, `/api/malibu-prices`, `/data/index.json`, and `/data/index.csv`.

## Local Development

```bash
# Refresh static snapshot data across all 17 provider feeds
npm run sync

# Run unit tests (normalizers, API v1 routes, KBF, quality, workload estimator, config generator)
npm test

# Serve public/ plus live /api/v1/* and /api/index locally on http://127.0.0.1:4173
npm run dev
```

## License

MIT. See [`LICENSE`](./LICENSE).
