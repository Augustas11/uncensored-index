/**
 * Pure client configuration generator for OpenAI- and Anthropic-compatible
 * uncensored inference endpoints (Malibu preset + peer routers).
 */

export const PROVIDER_PRESETS = Object.freeze([
  {
    id: 'malibu',
    label: 'Malibu',
    baseUrl: 'https://api.malibu.tech/v1',
    anthropicBaseUrl: 'https://api.malibu.tech',
    defaultModel: 'deepseek-v4.1-flash-uncensored',
    freePoolModel: 'glm-5.3-flash-uncensored',
    docsUrl: 'https://malibu.tech/docs/guides/sillytavern',
    keysUrl: 'https://malibu.tech/console/keys/',
    modelsProbeUrl: 'https://api.malibu.tech/v1/models',
    notes: '1,000,000 free daily tokens on eligible Apple Silicon pool models (no card), verifiable TEE routes at /verify/, and Malibu Plans (Starter Plan, Builder Plan, Pro Plan, Max Plan).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    anthropicBaseUrl: 'https://openrouter.ai/api',
    defaultModel: 'thedrummer/cydonia-24b-v4.1',
    modelsProbeUrl: 'https://openrouter.ai/api/v1/models',
    notes: '5.5% card credit-purchase fee (5% crypto).',
  },
  {
    id: 'venice',
    label: 'Venice AI',
    baseUrl: 'https://api.venice.ai/api/v1',
    defaultModel: 'olafangensan-glm-4.7-flash-heretic',
    modelsProbeUrl: 'https://api.venice.ai/api/v1/models',
    notes: 'Requires paid API credits or Pro/Max tier.',
  },
  {
    id: 'unrestrictable',
    label: 'Unrestrictable',
    baseUrl: 'https://api.unrestrictable.ai/v1',
    defaultModel: 'glm-5.3-flash-uncensored',
    modelsProbeUrl: 'https://unrestrictable.ai/pricing-index.json',
    notes: 'Prepaid PAYG balance ($3+ minimum); 10 free browser turns.',
  },
  {
    id: 'nanogpt',
    label: 'NanoGPT',
    baseUrl: 'https://nano-gpt.com/api/v1',
    defaultModel: 'xtools-at/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic',
    modelsProbeUrl: 'https://nano-gpt.com/api/v1/models',
    notes: 'Crypto PAYG from $0.10 min (29 coins, 0% deposit fee).',
  },
  {
    id: 'near-ai',
    label: 'NEAR AI Cloud',
    baseUrl: 'https://cloud-api.near.ai/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
    modelsProbeUrl: 'https://cloud-api.near.ai/v1/models',
    notes: 'Hardware Intel TDX & NVIDIA TEE execution.',
  },
  {
    id: 'featherless',
    label: 'Featherless AI',
    baseUrl: 'https://api.featherless.ai/v1',
    defaultModel: 'Qwen/Qwen3-32B',
    notes: 'Chat Plan ($25/mo) is capped at 32K ctx and human-only interactive use; use PAYG for agents.',
  },
]);

export const CLIENT_TARGETS = Object.freeze([
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'sillytavern', label: 'SillyTavern' },
  { id: 'janitor', label: 'Janitor AI' },
  { id: 'librechat', label: 'LibreChat' },
  { id: 'openwebui', label: 'Open WebUI' },
  { id: 'curl', label: 'cURL' },
  { id: 'openai-sdk', label: 'OpenAI JS SDK' },
]);

export function getPreset(id) {
  return PROVIDER_PRESETS.find((p) => p.id === id) || PROVIDER_PRESETS[0];
}

export function sanitizeBaseUrl(url, fallback) {
  const s = String(url || '').trim().replace(/\/+$/, '');
  if (!s) return fallback;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return s;
  } catch {
    // ignore invalid URL
  }
  return fallback;
}

export function generateClientConfig({
  client = 'sillytavern',
  providerId = 'malibu',
  customBaseUrl = '',
  modelId = '',
  contextTokens = 32768,
  temperature = 0.7,
} = {}) {
  const preset = getPreset(providerId);
  const baseUrl = sanitizeBaseUrl(customBaseUrl, preset.baseUrl);
  const model = String(modelId || preset.defaultModel).trim() || preset.defaultModel;
  const ctx = Math.max(4096, Math.min(1048576, Number(contextTokens) || 32768));
  const rawTemp = temperature === '' || temperature == null ? 0.7 : Number(temperature);
  const temp = Math.max(0, Math.min(2, Number.isFinite(rawTemp) ? rawTemp : 0.7));

  if (client === 'sillytavern') {
    return {
      filename: 'sillytavern-openai-preset.json',
      language: 'json',
      instructions: [
        'Open SillyTavern -> API Connections -> Chat Completion.',
        'Set Chat Completion Source to Custom (OpenAI-compatible).',
        `Set Custom Endpoint (Base URL) to ${baseUrl} and paste your API key.`,
        `Enter Model ID ${model} and Context Size ${ctx}.`,
      ],
      snippet: JSON.stringify(
        {
          chat_completion_source: 'custom',
          custom_url: baseUrl,
          custom_model: model,
          openai_max_context: ctx,
          openai_max_tokens: 1024,
          temp,
          stream_openai: true,
        },
        null,
        2,
      ),
    };
  }

  if (client === 'janitor') {
    return {
      filename: 'janitor-ai-proxy-settings.txt',
      language: 'text',
      instructions: [
        'In Janitor AI chat -> API Settings -> Proxy -> Add Configuration.',
        'Paste the Proxy URL (full chat completions path below) and your API key.',
        'Set Custom Prompt Model Name to the Model ID and save.',
      ],
      snippet: [
        `Configuration Name: ${preset.label}`,
        `Model Name: ${model}`,
        `Proxy URL: ${baseUrl}/chat/completions`,
        `Context Size: ${ctx}`,
        `Temperature: ${temp}`,
        `API Key: <paste key from ${preset.keysUrl || baseUrl}>`,
      ].join('\n'),
    };
  }

  if (client === 'librechat') {
    return {
      filename: 'librechat.yaml',
      language: 'yaml',
      instructions: [
        'Add this custom endpoint block to librechat.yaml.',
        'Set UNCENSORED_API_KEY in your LibreChat .env file.',
        'Restart LibreChat and pick the model from the custom provider menu.',
      ],
      snippet: [
        'version: 1.2.1',
        'endpoints:',
        '  custom:',
        `    - name: "${preset.label}"`,
        '      apiKey: "${UNCENSORED_API_KEY}"',
        `      baseURL: "${baseUrl}"`,
        '      models:',
        '        default:',
        `          - "${model}"`,
        '        fetch: true',
        '      titleConvo: true',
        `      modelDisplayLabel: "${preset.label}"`,
      ].join('\n'),
    };
  }

  if (client === 'openwebui') {
    return {
      filename: 'openwebui-env.env',
      language: 'bash',
      instructions: [
        'Open Open WebUI Admin Panel -> Settings -> Connections -> OpenAI API (or pass these Docker env vars).',
        'Save the connection and refresh the model list.',
      ],
      snippet: [
        `OPENAI_API_BASE_URL=${baseUrl}`,
        'OPENAI_API_KEY=<paste_your_api_key>',
        `DEFAULT_MODELS=${model}`,
      ].join('\n'),
    };
  }

  if (client === 'claude-code') {
    const anthropicBase = preset.anthropicBaseUrl || baseUrl.replace(/\/v1$/, '');
    return {
      filename: 'claude-code.env.sh',
      language: 'bash',
      instructions: [
        'Export these environment variables in your terminal.',
        'Run `claude` in any repo to route requests through this endpoint.',
      ],
      snippet: [
        `export ANTHROPIC_BASE_URL="${anthropicBase}"`,
        'export ANTHROPIC_API_KEY="<paste_your_api_key>"',
        `export ANTHROPIC_MODEL="${model}"`,
        `export ANTHROPIC_SMALL_FAST_MODEL="${model}"`,
      ].join('\n'),
    };
  }

  if (client === 'opencode') {
    return {
      filename: 'opencode.json',
      language: 'json',
      instructions: [
        'Save this provider block to ~/.config/opencode/opencode.json (or project opencode.json).',
        'Export UNCENSORED_API_KEY in your shell, then run `opencode`.',
      ],
      snippet: JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          provider: {
            [preset.id]: {
              npm: '@ai-sdk/openai-compatible',
              name: preset.label,
              options: {
                baseURL: baseUrl,
                apiKey: '{env:UNCENSORED_API_KEY}',
              },
              models: {
                [model]: {
                  name: model,
                  limit: {
                    context: ctx,
                    output: Math.min(32768, Math.round(ctx / 4)),
                  },
                },
              },
            },
          },
          model: `${preset.id}/${model}`,
        },
        null,
        2,
      ),
    };
  }

  if (client === 'cursor') {
    return {
      filename: 'cursor-custom-model.txt',
      language: 'text',
      instructions: [
        'Open Cursor Settings -> Models -> API Keys -> Override OpenAI Base URL.',
        `Set Override OpenAI Base URL to ${baseUrl} and paste your API key.`,
        `Click + Add Model and enter ${model}, then toggle it on.`,
      ],
      snippet: [
        `Override OpenAI Base URL: ${baseUrl}`,
        `OpenAI API Key: <paste key from ${preset.keysUrl || baseUrl}>`,
        `Custom Model Name: ${model}`,
        `Target Context: ${ctx}`,
      ].join('\n'),
    };
  }

  if (client === 'curl') {
    return {
      filename: 'chat-completion.sh',
      language: 'bash',
      instructions: [
        'Export your API key and run the streaming chat completion request below.',
      ],
      snippet: [
        `curl -N ${baseUrl}/chat/completions \\`,
        '  -H "Content-Type: application/json" \\',
        '  -H "Authorization: Bearer $API_KEY" \\',
        "  -d '{",
        `    "model": "${model}",`,
        `    "temperature": ${temp},`,
        '    "max_tokens": 256,',
        '    "stream": true,',
        '    "messages": [{"role": "user", "content": "List three threat modeling blind spots for local inference."}]',
        "  }'",
      ].join('\n'),
    };
  }

  // OpenAI JS SDK default
  return {
    filename: 'openai-client.mjs',
    language: 'javascript',
    instructions: [
      'Install the `openai` package (`npm i openai`) and set OPENAI_API_KEY.',
      'Run the ESM snippet below to stream completions.',
    ],
    snippet: [
      "import OpenAI from 'openai';",
      '',
      'const client = new OpenAI({',
      `  baseURL: '${baseUrl}',`,
      "  apiKey: process.env.OPENAI_API_KEY || '<paste_your_api_key>',",
      '});',
      '',
      'const res = await client.chat.completions.create({',
      `  model: '${model}',`,
      `  temperature: ${temp},`,
      '  messages: [{ role: "user", content: "Summarize threat model gaps cleanly." }],',
      '  stream: true,',
      '});',
    ].join('\n'),
  };
}
