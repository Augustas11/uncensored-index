/**
 * Pure SSE latency & streaming speed measurement helpers for endpoint testing.
 */

export function parseSseDeltaLines(chunkText) {
  let contentTokens = 0;
  let usageCompletionTokens = null;
  let sawDone = false;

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
      if (delta?.content || delta?.reasoning_content) {
        contentTokens += 1;
      }
      const usageOut = parsed?.usage?.completion_tokens;
      if (Number.isFinite(usageOut) && usageOut > 0) {
        usageCompletionTokens = Number(usageOut);
      }
    } catch {
      // ignore partial JSON chunks spanning read boundaries
    }
  }

  return { contentTokens, usageCompletionTokens, sawDone };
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
