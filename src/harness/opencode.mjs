// HarnessAdapter (see adapter.mjs) over `opencode serve` (opencode v2 HTTP API + SSE event stream).
// One opencode server per FieldStick session: each holds only its own provider's key in its env,
// listens on 127.0.0.1 on a random port, and requires a random per-launch Basic-auth password.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeOpencodeConfig, KEY_ENV } from '../providers.mjs';

const START_TIMEOUT_MS = 30000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} o
 * @param {(name: string) => string} o.binLookup   resolves <stick>/bin/<os-arch>/<name>(.exe); PATH only in dev, throws otherwise
 * @param {(extra: object) => object} o.sessionEnv  main.mjs's env builder (stick HOME/XDG/TMP, host provider vars stripped)
 * @param {string} o.runDir    where per-session configs are written (deleted on close)
 * @param {string} o.workDir   the agent's working directory
 * @returns {import('./adapter.mjs').HarnessAdapter}
 */
export function createOpencodeAdapter({ binLookup, sessionEnv, runDir, workDir }) {
  const sessions = new Map();
  const listeners = new Set();
  // Backstop if the app dies without dispose(): opencode exits on its own when its stdin closes,
  // but only this process can remove the configs.
  process.on('exit', () => { for (const s of sessions.values()) fs.rmSync(s.cfgFile, { force: true }); });
  const emit = (ev) => { for (const cb of listeners) cb(ev); };

  function setState(s, state) {
    if (s.info.state === state) return;
    s.info.state = state;
    emit({ kind: 'state', sessionId: s.info.id, state });
  }

  function tool(s, toolId, patch) {
    const t = { ...(s.tools.get(toolId) ?? {}), ...patch };
    if (s.tools.get(toolId)?.status === 'denied' && patch.status !== 'asking') t.status = 'denied'; // keep the user's verdict visible
    s.tools.set(toolId, t);
    emit({ kind: 'tool', sessionId: s.info.id, toolId, ...t });
  }

  async function api(s, method, route, body) {
    const res = await fetch(s.url + route, {
      method,
      headers: { authorization: s.auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`opencode ${method} ${route} -> HTTP ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  function handle(s, e) {
    const d = e.data ?? {};
    const root = d.sessionID === s.ocSession;
    const id = s.info.id;
    switch (e.type) {
      case 'server.connected': s.connected(); break;
      case 'session.execution.started': if (root) setState(s, 'working'); break;
      case 'session.execution.failed': if (root) emit({ kind: 'error', sessionId: id, message: d.error?.message ?? 'execution failed' }); // falls through
      case 'session.execution.succeeded':
      case 'session.execution.interrupted': if (root) setState(s, 'done'); break;
      case 'session.renamed': if (root) { s.info.title = d.title; emit({ kind: 'title', sessionId: id, title: d.title }); } break;
      case 'session.text.delta': if (root) emit({ kind: 'text', sessionId: id, messageId: `${d.assistantMessageID}:${d.ordinal}`, delta: d.delta }); break;
      case 'session.text.ended': if (root) emit({ kind: 'text-end', sessionId: id, messageId: `${d.assistantMessageID}:${d.ordinal}`, text: d.text }); break;
      case 'session.step.failed': if (d.error && d.error.type !== 'aborted') emit({ kind: 'error', sessionId: id, message: d.error.message }); break;
      case 'session.tool.input.started': tool(s, d.id, { name: d.name, status: 'pending' }); break;
      case 'session.tool.called': tool(s, d.id, { input: d.input, status: 'called' }); break;
      case 'session.tool.success':
        tool(s, d.id, { status: 'done', output: (d.content ?? []).map((c) => c.text ?? c.uri ?? '').join('\n') }); break;
      case 'session.tool.failed': tool(s, d.id, { status: 'failed', error: d.error?.message }); break;
      case 'permission.asked': {
        // Not every request comes from a tool call (e.g. external_directory); those get a card of their own.
        const toolId = d.source?.id ?? d.id;
        s.permissions.set(d.id, { ocSession: d.sessionID, toolId });
        tool(s, toolId, { name: s.tools.get(toolId)?.name ?? d.action, action: d.action, resources: d.resources, permissionId: d.id, status: 'asking' });
        setState(s, 'waiting');
        break;
      }
      case 'permission.replied': {
        const p = s.permissions.get(d.requestID);
        s.permissions.delete(d.requestID);
        if (p) tool(s, p.toolId, { status: d.reply === 'reject' ? 'denied' : 'running', permissionId: undefined });
        // Only the execution.* events end a turn (a reject ends it with execution.interrupted).
        if (s.info.state === 'waiting' && s.permissions.size === 0) setState(s, 'working');
        break;
      }
      default: break;
    }
  }

  async function stream(s) {
    while (!s.closed) {
      try {
        const res = await fetch(`${s.url}/api/event`, { headers: { authorization: s.auth, accept: 'text/event-stream' }, signal: s.abort.signal });
        if (!res.ok) throw new Error(`event stream HTTP ${res.status}`);
        const dec = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
            buf = buf.slice(i + 2);
            if (data) { try { handle(s, JSON.parse(data)); } catch { /* skip malformed event */ } }
          }
        }
      } catch { /* reconnect below unless closed */ }
      if (!s.closed) await sleep(500);
    }
  }

  function launch(bin, env) {
    const proc = spawn(bin, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'],
      { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const url = new Promise((resolve, reject) => {
      let out = '';
      const fail = (msg) => { clearTimeout(timer); reject(new Error(`${msg}${stderr ? `: ${stderr.trim()}` : ''}`)); };
      const timer = setTimeout(() => fail('opencode did not start in time'), START_TIMEOUT_MS);
      proc.on('error', (err) => fail(`cannot run opencode (${err.message})`));
      proc.on('exit', (code) => fail(`opencode exited with code ${code}`));
      proc.stdout.on('data', (d) => {
        out += d;
        const m = out.match(/\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}/); // --stdio prints {"url": ...} once listening
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
    });
    return { proc, url, stderrTail: () => stderr };
  }

  return {
    async startSession({ provider, model, key }) {
      const id = randomUUID();
      const bin = binLookup('opencode'); // may throw (no binary on a packaged stick): before any file is written
      fs.mkdirSync(workDir, { recursive: true });
      const cfgFile = writeOpencodeConfig({ provider, model, runDir, sessionId: id });
      const password = randomBytes(32).toString('base64url');
      const env = sessionEnv({
        OPENCODE_CONFIG: cfgFile,
        OPENCODE_PASSWORD: password, // --stdio removes it from the env that tools inherit
        [KEY_ENV]: key,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1', // a repo's opencode.json must not override the ask-for-everything rule
        OPENCODE_DISABLE_MODELS_FETCH: '1', // no call to models.dev; our profile lists its models
        OPENCODE_DISABLE_AUTOUPDATE: '1', // never replace the binary on the stick
      });
      const { proc, url, stderrTail } = launch(bin, env);
      const s = {
        info: { id, providerId: provider.id, model, title: `${provider.name} · ${model}`, state: 'new' },
        proc, cfgFile, closed: false, abort: new AbortController(), tools: new Map(), permissions: new Map(),
        auth: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
      };
      const cleanup = () => fs.rmSync(cfgFile, { force: true });
      proc.on('exit', (code) => {
        cleanup();
        if (!s.closed) {
          s.closed = true;
          s.abort.abort();
          setState(s, 'done');
          emit({ kind: 'exit', sessionId: id, message: `opencode exited (code ${code}) ${stderrTail().trim()}`.trim() });
        }
      });
      try {
        s.url = await url;
        const connected = new Promise((r) => { s.connected = r; });
        stream(s);
        await Promise.race([connected, sleep(5000)]); // subscribe before the session exists so no event is missed
        const created = await api(s, 'POST', '/api/session', { location: { directory: workDir } });
        s.ocSession = created.data.id;
      } catch (err) {
        s.closed = true; s.abort.abort(); proc.kill(); cleanup();
        throw err;
      }
      sessions.set(id, s);
      return { ...s.info };
    },

    async sendPrompt(sessionId, text) {
      const s = sessions.get(sessionId);
      if (!s || s.closed) throw new Error('session is not running');
      setState(s, 'working');
      await api(s, 'POST', `/api/session/${s.ocSession}/prompt`, { text });
    },

    onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },

    async approve(sessionId, permissionId) { await reply(sessionId, permissionId, 'once'); },
    async deny(sessionId, permissionId) { await reply(sessionId, permissionId, 'reject'); },

    async abort(sessionId) {
      const s = sessions.get(sessionId);
      if (s && !s.closed) await api(s, 'POST', `/api/session/${s.ocSession}/interrupt`);
    },

    listSessions() { return [...sessions.values()].map((s) => ({ ...s.info })); },

    async closeSession(sessionId) {
      const s = sessions.get(sessionId);
      if (!s) return;
      sessions.delete(sessionId);
      s.closed = true;
      s.abort.abort();
      if (s.proc.exitCode !== null || s.proc.signalCode !== null) return;
      const exited = new Promise((r) => s.proc.once('exit', r));
      s.proc.stdin.end(); // --stdio: the server shuts down when stdin closes
      const t = setTimeout(() => s.proc.kill(), 3000);
      await exited;
      clearTimeout(t);
    },

    async dispose() { await Promise.all([...sessions.keys()].map((id) => this.closeSession(id))); },
  };

  async function reply(sessionId, permissionId, decision) {
    const s = sessions.get(sessionId);
    const p = s?.permissions.get(permissionId);
    if (!p) throw new Error('no such pending permission');
    await api(s, 'POST', `/api/session/${p.ocSession}/permission/${permissionId}/reply`, { decision });
  }
}
