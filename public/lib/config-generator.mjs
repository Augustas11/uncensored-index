/**
 * Pure client configuration generator for OpenAI- and Anthropic-compatible
 * uncensored inference endpoints (Malibu preset + peer routers).
 */

export const PROVIDER_PRESETS = Object.freeze([
  {
    id: 'malibu',
    label: 'Malibu (Recommended)',
    baseUrl: 'https://api.malibu.tech/v1',
    anthropicBaseUrl: 'https://api.malibu.tech',
    defaultModel: 'deepseek-v4.1-flash-uncensored',
    freePoolModel: 'glm-5.3-flash-uncensored',
    docsUrl: 'https://malibu.tech/docs/guides/sillytavern',
    keysUrl: 'https://malibu.tech/console/keys/',
    modelsProbeUrl: 'https://api.malibu.tech/v1/models',
    notes: '1,000,000 free daily tokens on eligible Apple Silicon pool models (no card), plus TEE routes at /verify/.',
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
    id: 'featherless',
    label: 'Featherless AI',
    baseUrl: 'https://api.featherless.ai/v1',
    defaultModel: 'Qwen/Qwen3-32B',
    notes: 'Chat Plan ($25/mo) is capped at 32K ctx and human-only interactive use; use PAYG for agents.',
  },
  {
    id: 'nanogpt',
    label: 'NanoGPT',
    baseUrl: 'https://nano-gpt.com/api/v1',
    defaultModel: 'xtools-at/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic',
    modelsProbeUrl: 'https://nano-gpt.com/api/v1/models',
    notes: 'Crypto PAYG from $0.10 min.',
  },
  {
    id: 'near-ai',
    label: 'NEAR AI Cloud',
    baseUrl: 'https://cloud-api.near.ai/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated',
    modelsProbeUrl: 'https://cloud-api.near.ai/v1/models',
    notes: 'Hardware Intel TDX & NVIDIA TEE execution.',
  },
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
  const temp = Math.max(0, Math.min(2, Number(temperature) || 0.7));

  if (client === 'sillytavern') {
    return {
      filename: 'sillytavern-openai-preset.json',
      language: 'json',
      instructions: [
        '1. Open SillyTavern -> API Connections -> Chat Completion.',
        '2. Set Chat Completion Source to Custom (OpenAI-compatible).',
        `3. Set Custom Endpoint (Base URL) to ${baseUrl} and paste your API key.`,
        `4. Enter Model ID ${model} and Context Size ${ctx}.`,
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
        '1. In Janitor AI chat -> API Settings -> Proxy -> Add Configuration.',
        '2. Paste Proxy URL (full chat completions path shown below) and your API key.',
        '3. Set Custom Prompt Model Name to the Model ID and save.',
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
        '1. Add the custom endpoint block below to librechat.yaml.',
        '2. Set UNCESORED_API_KEY in your LibreChat .env file.',
        '3. Restart LibreChat to select the models in the chat picker.',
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
        '1. Set these variables in OpenWebUI Admin Panel -> Connections -> OpenAI API (or Docker env).',
        '2. Save and refresh the model dropdown.',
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
        '1. Export the Anthropic-compatible variables below in your shell.',
        '2. Run `claude` in any repository to route over the chosen endpoint.',
      ],
      snippet: [
        `export ANTHROPIC_BASE_URL="${anthropicBase}"`,
        'export ANTHROPIC_API_KEY="<paste_your_api_key>"',
        `export ANTHROPIC_MODEL="${model}"`,
      ].join('\n'),
    };
  }

  // OpenAI SDK / Cline / OpenCode default
  return {
    filename: 'openai-client.mjs',
    language: 'javascript',
    instructions: [
      '1. Set baseURL and apiKey in any OpenAI SDK app, Cline, Cursor, or OpenCode.',
      '2. Stream or invoke chat completions with your chosen uncensored model.',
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
      '  messages: [{ role: "user", content: "Summarize threat model gaps cleanly." }],',
      '  stream: true,',
      '});',
    ].join('\n'),
  };
}
