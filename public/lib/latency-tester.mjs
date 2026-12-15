/**
 * Pure SSE latency & streaming speed measurement helpers for endpoint testing.
 */

export function parseSseDeltaLines(chunkText) {
  let contentTokens = 0;
  let usageCompletionTokens = null;
  let sawDone = false;
  let textPreview = '';

  for (const rawLine of String(chunkText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === '[DONE]') {
      sawDone = true;
      continue;
    }
    try {
      const parsed = JSON.parse(payload);
      const delta = parsed?.choices?.[0]?.delta;
      const chunk = delta?.content || delta?.reasoning_content || '';
      if (chunk) {
        contentTokens += 1;
        textPreview += chunk;
      }
      const usageOut = parsed?.usage?.completion_tokens;
      if (Number.isFinite(usageOut) && usageOut > 0) {
        usageCompletionTokens = Number(usageOut);
      }
    } catch {
      // ignore partial JSON chunks spanning read boundaries
    }
  }

  return { contentTokens, usageCompletionTokens, sawDone, textPreview };
}

export function summarizeBenchRun({
  startedAt,
  firstTokenAt = null,
  endedAt,
  chunkTokens = 0,
  usageCompletionTokens = null,
  status = 0,
  error = '',
}) {
  const totalMs = Math.max(0, Math.round((endedAt || startedAt) - startedAt));
  const ttftMs = firstTokenAt != null ? Math.max(0, Math.round(firstTokenAt - startedAt)) : null;
  const decodeSeconds =
    firstTokenAt != null && endedAt > firstTokenAt ? (endedAt - firstTokenAt) / 1000 : 0;
  const effectiveTokens = usageCompletionTokens ?? chunkTokens;
  const tokPerSec =
    decodeSeconds > 0 && effectiveTokens > 0
      ? Number((effectiveTokens / decodeSeconds).toFixed(1))
      : null;

  return {
    ok: !error && status >= 200 && status < 300,
    status,
    error: error || '',
    total_ms: totalMs,
    ttft_ms: ttftMs,
    tokens: effectiveTokens,
    tok_per_sec: tokPerSec,
  };
}

export function buildCurlBenchmarkCommand({ baseUrl, modelId }) {
  const cleanBase = String(baseUrl || 'https://api.malibu.tech/v1').trim().replace(/\/+$/, '');
  const cleanModel = String(modelId || 'glm-5.3-flash-uncensored').trim();
  return [
    `curl -sN -w "\\nTTFT_sec:%{time_starttransfer} Total_sec:%{time_total} HTTP:%{http_code}\\n" \\`,
    `  "${cleanBase}/chat/completions" \\`,
    '  -H "Content-Type: application/json" \\',
    '  -H "Authorization: Bearer $API_KEY" \\',
    `  -d '{"model":"${cleanModel}","messages":[{"role":"user","content":"Count from 1 to 20 separated by commas."}],"max_tokens":64,"stream":true}'`,
  ].join('\n');
}
