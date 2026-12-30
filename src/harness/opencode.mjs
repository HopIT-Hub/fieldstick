// HarnessAdapter (see adapter.mjs) over `opencode serve` (opencode v2 HTTP API + SSE event stream).
// One opencode server per FieldStick session: each holds only its own provider's key in its env,
// listens on 127.0.0.1 on a random port, and requires a random per-launch Basic-auth password.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeOpencodeConfig, KEY_ENV } from '../providers.mjs';
import { allows, LEVELS, DEFAULT_LEVEL } from '../permissions.mjs';

const START_TIMEOUT_MS = 30000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} o
 * @param {(name: string) => string} o.binLookup   resolves <stick>/bin/<os-arch>/<name>(.exe); PATH only in dev, throws otherwise
 * @param {(extra: object) => object} o.sessionEnv  main.mjs's env builder (stick HOME/XDG/TMP, host provider vars stripped)
 * @param {string} o.runDir    each session gets its own dir here (config, opencode data/state; deleted on close)
 * @param {string} o.workDir   the agent's working directory
 * @param {string} [o.level]   starting permission level (permissions.mjs)
 * @returns {import('./adapter.mjs').HarnessAdapter}
 */
export function createOpencodeAdapter({ binLookup, sessionEnv, runDir, workDir, level = DEFAULT_LEVEL }) {
  const sessions = new Map();
  const listeners = new Set();
  const dirs = new Map(); // session id -> { dir, proc }; from before the first write until the dir is removed
  const removeDir = (id) => {
    const d = dirs.get(id);
    if (!d) return;
    dirs.delete(id);
    try { fs.rmSync(d.dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ }
  };
  // Backstop if the app dies without dispose() (also covers a chat still starting): stop each opencode
  // and remove its dir, which holds the session database and shell output (they can contain secrets).
  process.on('exit', () => {
    for (const [id, d] of dirs) { d.proc?.kill(); removeDir(id); }
  });
  const emit = (ev) => { for (const cb of listeners) cb(ev); };

  function setState(s, state) {
    if (s.info.state === state) return;
    s.info.state = state;
    emit({ kind: 'state', sessionId: s.info.id, state });
  }

  function tool(s, toolId, patch) {
    const old = patch.status === 'pending' ? undefined : s.tools.get(toolId); // pending = a new call, even if the model reused an ID
    const t = { ...(old ?? {}), ...patch };
    if (old?.status === 'denied' && patch.status !== 'asking') t.status = 'denied'; // keep the user's verdict visible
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

  function error(s, message) {
    if (message === s.lastError) return;
    s.lastError = message;
    emit({ kind: 'error', sessionId: s.info.id, message });
  }

  // Show an Approve/Deny card and wait for the user.
  function ask(s, p) {
    tool(s, p.toolId, { name: p.toolName, action: p.action, resources: p.resources, permissionId: p.id, status: 'asking' });
    setState(s, 'waiting');
  }

  // Answer without the user. If opencode does not take the answer, fall back to a card.
  function allow(s, p) {
    tool(s, p.toolId, { name: p.toolName, status: 'running', permissionId: undefined });
    send(s, p, 'once').catch(() => { if (!s.closed && s.permissions.has(p.id)) ask(s, p); });
  }

  function handle(s, e) {
    const d = e.data ?? {};
    // Models can reuse a call ID (Kimi numbers them), and a subagent has its own numbering.
    const call = (id) => `${d.sessionID}:${id}`;
    const root = d.sessionID === s.ocSession;
    // The turn is over (Stop, or an error): requests it left open can no longer be answered.
    if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type)) {
      for (const p of [...s.permissions.values()]) {
        if (p.ocSession !== d.sessionID) continue;
        s.permissions.delete(p.id);
        tool(s, p.toolId, { status: 'denied', permissionId: undefined });
      }
    }
    const id = s.info.id;
    switch (e.type) {
      case 'server.connected': s.connected(); break;
      case 'session.execution.started': if (root) { s.lastError = null; setState(s, 'working'); } break;
      // A failed step also fails the run with the same error: show it once.
      case 'session.execution.failed': if (root) error(s, d.error?.message ?? 'execution failed'); // falls through
      case 'session.execution.succeeded':
      case 'session.execution.interrupted': if (root) setState(s, 'done'); break;
      case 'session.renamed': if (root) { s.info.title = d.title; emit({ kind: 'title', sessionId: id, title: d.title }); } break;
      case 'session.text.delta': if (root) emit({ kind: 'text', sessionId: id, messageId: `${d.assistantMessageID}:${d.ordinal}`, delta: d.delta }); break;
      case 'session.text.ended': if (root) emit({ kind: 'text-end', sessionId: id, messageId: `${d.assistantMessageID}:${d.ordinal}`, text: d.text }); break;
      case 'session.step.failed': if (d.error && d.error.type !== 'aborted') error(s, d.error.message); break;
      case 'session.tool.input.started': s.approved.delete(call(d.id)); tool(s, call(d.id), { name: d.name, status: 'pending' }); break;
      case 'session.tool.called': tool(s, call(d.id), { input: d.input, status: 'called' }); break;
      case 'session.tool.success':
        s.approved.delete(call(d.id));
        tool(s, call(d.id), { status: 'done', output: (d.content ?? []).map((c) => c.text ?? c.uri ?? '').join('\n') }); break;
      case 'session.tool.failed': s.approved.delete(call(d.id)); tool(s, call(d.id), { status: 'failed', error: d.error?.message }); break;
      case 'permission.asked': {
        // Not every request comes from a tool call (e.g. external_directory); those get a card of their own.
        const toolId = call(d.source?.id ?? d.id);
        const p = { id: d.id, ocSession: d.sessionID, toolId, action: d.action, resources: d.resources, toolName: s.tools.get(toolId)?.name ?? d.action };
        // One tool call can raise several requests (outside the workspace: external_directory, then the
        // action itself). The card shows the whole call, so one Approve covers all of them.
        s.permissions.set(p.id, p);
        if (s.approved.has(toolId) || allows(level, p)) allow(s, p); else ask(s, p);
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
      const dir = path.join(runDir, `opencode-${id}`);
      dirs.set(id, { dir });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const cfgFile = writeOpencodeConfig({ provider, model, runDir: dir, sessionId: id });
      const password = randomBytes(32).toString('base64url');
      const env = sessionEnv({
        OPENCODE_CONFIG: cfgFile,
        OPENCODE_PASSWORD: password, // --stdio removes it from the env that tools inherit
        [KEY_ENV]: key,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1', // a repo's opencode.json must not override the permission rules
        OPENCODE_DISABLE_MODELS_FETCH: '1', // no call to models.dev; our profile lists its models
        OPENCODE_DISABLE_AUTOUPDATE: '1', // never replace the binary on the stick
      });
      // Set after sessionEnv, which forces the stick's XDG dirs. Per session, removed on close:
      // data holds opencode.db and shell output; state holds pty state; the config dir is empty, so
      // no plugin or opencode.json from the stick's global config dir loads. Cache (binaries) stays shared.
      env.XDG_DATA_HOME = path.join(dir, 'data');
      env.XDG_STATE_HOME = path.join(dir, 'state');
      env.OPENCODE_CONFIG_DIR = path.join(dir, 'config');
      const { proc, url, stderrTail } = launch(bin, env);
      dirs.get(id).proc = proc;
      const s = {
        info: { id, providerId: provider.id, model, title: `${provider.name} · ${model}`, state: 'new' },
        proc, closed: false, abort: new AbortController(), tools: new Map(), permissions: new Map(), approved: new Set(),
        auth: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
      };
      const cleanup = () => removeDir(id);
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
        s.closed = true; s.abort.abort(); proc.kill();
        if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) cleanup(); // else the exit handler does it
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

    async approve(sessionId, permissionId) {
      const { s, p } = pending(sessionId, permissionId);
      // Only when the card showed the call's input; otherwise the user approved just this one request.
      const whole = Boolean(s.tools.get(p.toolId)?.input);
      if (whole) s.approved.add(p.toolId);
      try { await send(s, p, 'once'); } catch (err) { s.approved.delete(p.toolId); throw err; }
    },
    async deny(sessionId, permissionId) { const { s, p } = pending(sessionId, permissionId); await send(s, p, 'reject'); },

    getLevel() { return level; },
    // Applies to every open chat at once, including cards that are waiting now.
    setLevel(next) {
      if (!LEVELS.includes(next)) throw new Error(`unknown permission level ${next}`);
      level = next;
      for (const s of sessions.values()) {
        for (const p of [...s.permissions.values()]) if (!s.closed && allows(level, p)) allow(s, p);
      }
    },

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

  function pending(sessionId, permissionId) {
    const s = sessions.get(sessionId);
    const p = s?.permissions.get(permissionId);
    if (!p) throw new Error('no such pending permission');
    return { s, p };
  }

  async function send(s, p, decision) {
    await api(s, 'POST', `/api/session/${p.ocSession}/permission/${p.id}/reply`, { decision });
  }
}
