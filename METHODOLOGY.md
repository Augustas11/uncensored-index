# Normalization & Benchmark Methodology

1. **Source Transparency:** Every row carries `source_type` (`live_api` or `documented_plan`), `source_url`, and `fetched_at`.
2. **Uncensored Matching:** Models are included when the upstream provider explicitly flags `uncensored: true` / `kind: "Uncensored"` / `most_uncensored`, or when the canonical ID, name, or description contains `uncensored`, `abliterat*`, `heretic`, `dolphin`, `lorablated`, `urial`, or `dealign`.
3. **Price Normalization:** Upstream per-token decimals (such as OpenRouter `pricing.prompt`) are multiplied by `1,000,000` and rounded to 6 decimals in USD (`input_usd_per_mtok`, `output_usd_per_mtok`). Upstream per-million prices (Malibu, Venice, Unrestrictable) are stored directly. Platform deposit surcharges (e.g. OpenRouter 5.5% card fee) are surfaced in `fee_note`.
4. **Hardware TEE Labeling:** `tee_verified: true` is assigned only when a route explicitly executes inside verifiable confidential compute enclaves (Intel TDX / NVIDIA TEE) and links an inspection/verification endpoint (`verify_url`). Policy Zero Data Retention (`ZDR`) is noted separately from hardware attestation.
5. **Latency Testing:** Catalog pings measure HTTP `GET` RTT in the visitor's own browser. Streaming TTFT and `tok/s` benchmarks run directly from the visitor's browser to the selected API endpoint using only an ephemeral in-memory API key.
