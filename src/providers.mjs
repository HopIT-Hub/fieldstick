// Provider registry: any Anthropic- or OpenAI-compatible endpoint (ADR 0004).
// opencode is the only harness (ADR 0008); it speaks both formats through its generated config.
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

export const KEY_ENV = 'FIELDSTICK_API_KEY';

// Write the opencode config for one session (opencode v2 native provider shape).
// The key is referenced by env var name only, so no secret lands on disk.
export function writeOpencodeConfig({ provider, model, runDir, sessionId }) {
  const anthropic = provider.format === 'anthropic';
  const base = provider.baseUrl.replace(/\/+$/, '');
  const cfg = {
    $schema: 'https://opencode.ai/config.json',
    // Only this profile: no fallback to opencode's built-in hosted providers.
    enabled_providers: [provider.id],
    providers: {
      [provider.id]: {
        name: provider.name,
        package: anthropic ? '@opencode/ai/providers/anthropic-compatible' : '@opencode/ai/providers/openai-compatible',
        // Credential by env var name. Not settings.apiKey "{env:...}": GET /api/config echoes that resolved.
        env: [KEY_ENV],
        // anthropic-compatible appends /messages (key as x-api-key); openai-compatible appends /chat/completions (Bearer).
        settings: { baseURL: anthropic ? `${base}/v1` : base },
        models: Object.fromEntries([...new Set([model, ...(provider.models ?? [])])].map((m) => [m, { name: m }])),
      },
    },
    model: `${provider.id}/${model}`,
    // Every tool call waits for Approve/Deny in the GUI.
    permissions: [{ action: '*', resource: '*', effect: 'ask' }],
  };
  const file = path.join(runDir, `opencode-${sessionId}.json`);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return file;
}
