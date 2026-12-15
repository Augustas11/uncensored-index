# UncensoredIndex (`uncensoredindex.ai`)

Open-source live model index, client config generator, and browser latency tester for open-weight uncensored and abliterated AI models across hosted inference providers.

**Disclosure:** This project is open-source (MIT) and sponsored by [Malibu](https://malibu.tech) (`https://malibu.tech/pricing-index.json`). Every provider entry is pulled unmodified from public upstream APIs via [`api/index.mjs`](./api/index.mjs) and [`scripts/sync-index.mjs`](./scripts/sync-index.mjs). See [`METHODOLOGY.md`](./METHODOLOGY.md) for exact normalization rules.

## What Is Included

1. **Live Model & Price Index (`/api/index`, `/api/malibu-prices`, `public/data/index.json` + `.csv`):**
   - Pulls public catalogs from Malibu, OpenRouter, Venice AI, NanoGPT, NEAR AI Cloud, and Unrestrictable, plus documented plan metadata for Featherless AI.
   - `/api/index` merges fresh Malibu catalog rates (`https://malibu.tech/pricing-index.json`) on top of the static snapshot with a 5-minute edge cache (`s-maxage=300, stale-while-revalidate=600`) and automatic static fallback.
   - Normalizes USD per 1M input, cached input, and output tokens, context window, quantization/tier, PAYG vs. free daily API quotas, and hardware TEE attestation availability.
2. **Client Config Generator (`public/lib/config-generator.mjs`):**
   - Generates ready-to-paste configs for Claude Code, OpenCode, Cursor, SillyTavern, Janitor AI, LibreChat (`librechat.yaml`), Open WebUI, cURL, and the OpenAI JS SDK.
   - Preloaded presets for Malibu (`https://api.malibu.tech/v1`), OpenRouter, Venice AI, Unrestrictable, NanoGPT, NEAR AI Cloud, Featherless AI, and custom URLs.
3. **Browser Endpoint Latency & TTFT Tester (`public/lib/latency-tester.mjs`):**
   - **Zero-key catalog ping:** Measures browser RTT to public `/v1/models` or `/pricing-index.json` feeds.
   - **BYOK streaming benchmark:** Accepts a temporary key strictly in browser memory (never saved or sent to our backend), streams `max_tokens: 64`, and measures TTFT (ms) and decode speed (tok/s), paired with a copyable terminal `curl` fallback command.

## Local Development

```bash
# Refresh static snapshot data (public/data/index.{json,csv} and public/llms.txt)
npm run sync

# Run unit tests (normalizers, live merge API handlers, workload estimator, config generator, SSE parser)
npm test

# Serve public/ plus live /api/index and /api/malibu-prices locally on http://127.0.0.1:4173
npm run dev
```

## License

MIT. See [`LICENSE`](./LICENSE).
