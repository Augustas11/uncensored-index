# UncensoredIndex (`uncensoredindex.ai`)

Open-source live model index, OpenAI-compatible client config generator, and browser latency tester for open-weight uncensored and abliterated AI models across hosted inference providers.

**Disclosure:** This project is open-source (MIT) and sponsored by [Malibu](https://malibu.tech) (`https://malibu.tech/pricing-index.json`). Every provider entry is pulled unmodified from public upstream APIs via [`scripts/sync-index.mjs`](./scripts/sync-index.mjs). See [`METHODOLOGY.md`](./METHODOLOGY.md) for exact normalization rules.

## What Is Included

1. **Live Model & Price Index (`public/data/index.json` + `.csv`):**
   - Pulls public catalogs from Malibu, OpenRouter, Venice AI, NanoGPT, NEAR AI Cloud, and Unrestrictable, plus documented plan metadata for Featherless AI.
   - Filters to uncensored/abliterated open-weight entries and normalizes USD per 1M input/output tokens, cached prompt rates, context window, reported quantization, free tier limits, and hardware TEE attestation availability.
2. **Client Config Generator (`public/lib/config-generator.mjs`):**
   - Generates ready-to-paste configs for SillyTavern, Janitor AI, LibreChat (`librechat.yaml`), OpenWebUI, Claude Code (`ANTHROPIC_BASE_URL`), and OpenAI SDK / Cline / OpenCode.
   - Preloaded presets for Malibu (`https://api.malibu.tech/v1`), OpenRouter, Venice AI, Featherless AI, NanoGPT, NEAR AI Cloud, Unrestrictable, and custom URLs.
3. **Browser Endpoint Latency & TTFT Tester (`public/lib/latency-tester.mjs`):**
   - **Zero-key catalog ping:** Measures browser RTT to public `/v1/models` or `/pricing-index.json` feeds.
   - **BYOK streaming benchmark:** Accepts a temporary key strictly in browser memory (never saved or sent to any backend of ours), streams `max_tokens: 64`, and measures TTFT (ms) and decode speed (tok/s).

## Local Development

```bash
# Refresh live index data from public upstream feeds
npm run sync

# Run unit tests (normalizers, CSV escaping, config generator, SSE latency parser)
npm test

# Serve public/ locally on http://127.0.0.1:4173
npm run dev
```

## License

MIT — see [`LICENSE`](./LICENSE).
