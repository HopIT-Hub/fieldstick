// Provider registry: any Anthropic- or OpenAI-compatible endpoint (ADR 0004),
// routed to a harness by API format (ADR 0007).
import fs from 'node:fs';
import path from 'node:path';

const FORMATS = new Set(['anthropic', 'openai']);

export function loadProviders(configDir) {
  const file = path.join(configDir, 'providers.json');
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return (raw.providers ?? []).map((p) => {
    if (!p.id || !p.baseUrl || !FORMATS.has(p.format)) {
      throw new Error(`providers.json: provider ${p.id ?? '?'} needs id, baseUrl and format (anthropic|openai)`);
    }
    return { name: p.id, models: [], ...p };
  });
}

export function harnessesFor(provider) {
  // Claude Code speaks only the Anthropic Messages API.
  return provider.format === 'anthropic' ? ['claude', 'opencode'] : ['opencode'];
}

// List models live from the endpoint (both formats expose GET /v1/models).
export async function fetchModels(provider, key) {
  const base = provider.baseUrl.replace(/\/+$/, '');
  const url = provider.format === 'anthropic' ? `${base}/v1/models` : `${base}/models`;
  const headers = provider.format === 'anthropic'
    ? { 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${key}` };
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const body = await res.json();
  return (body.data ?? []).map((m) => m.id).filter(Boolean);
}

// Build the env + command for one session. Keys only travel via env.
export function buildSession({ provider, model, harness, key, paths, sessionId, binLookup }) {
  const env = {};
  if (harness === 'claude') {
    env.ANTHROPIC_BASE_URL = provider.baseUrl;
    // Most compatible endpoints (Moonshot, proxies) take a Bearer token; Anthropic's own API wants x-api-key.
    if (provider.claudeAuth === 'api-key') env.ANTHROPIC_API_KEY = key; else env.ANTHROPIC_AUTH_TOKEN = key;
    env.ANTHROPIC_MODEL = model;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = provider.smallModel ?? model;
    env.CLAUDE_CONFIG_DIR = paths.claude;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    return { env, command: binLookup('claude') };
  }
  if (harness === 'opencode') {
    // Generated config references the key by env var name, so no secret lands on disk.
    const pkg = provider.format === 'anthropic' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible';
    const cfg = {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        [provider.id]: {
          npm: pkg,
          name: provider.name,
          options: { baseURL: provider.format === 'anthropic' ? `${provider.baseUrl.replace(/\/+$/, '')}/v1` : provider.baseUrl, apiKey: '{env:FIELDSTICK_API_KEY}' },
          models: Object.fromEntries([model, ...(provider.models ?? [])].map((m) => [m, { name: m }])),
        },
      },
      model: `${provider.id}/${model}`,
    };
    const cfgPath = path.join(paths.run, `opencode-${sessionId}.json`);
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    env.OPENCODE_CONFIG = cfgPath;
    env.FIELDSTICK_API_KEY = key;
    return { env, command: binLookup('opencode') };
  }
  return { env, command: null }; // plain shell
}
