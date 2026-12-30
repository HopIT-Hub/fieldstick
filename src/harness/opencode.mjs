// HarnessAdapter (see adapter.mjs) over `opencode serve` (opencode v2 HTTP API + SSE event stream).
// One opencode server per FieldStick session: each holds only its own provider's key in its env,
// listens on 127.0.0.1 on a random port, and requires a random per-launch Basic-auth password.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeOpencodeConfig, KEY_ENV } from '../providers.mjs';
import { writeRunMeta } from '../chats.mjs';
import { grantFor, covers, describeGrant } from '../grants.mjs';
import { allows, LEVELS, DEFAULT_LEVEL } from '../permissions.mjs';

const START_TIMEOUT_MS = 30000;
const ENTRYPOINT_NOT_FOUND = 0xC0000139; // Windows: the binary needs a system function this version lacks
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} o
 * @param {(name: string) => string} o.binLookup   resolves <stick>/bin/<os-arch>/<name>(.exe); PATH only in dev, throws otherwise
 * @param {(extra: object) => object} o.sessionEnv  main.mjs's env builder (stick HOME/XDG/TMP, host provider vars stripped)
 * @param {string} o.runDir    each session gets its own dir here (config, opencode data/state; deleted on close)
 * @param {string} o.workDir   the agent's working directory
 * @param {(meta: object, dir: string) => Promise<void>} o.archive   save a stopped chat; its dir is deleted only if this resolves
 * @param {string[]} o.protectedDirs   FieldStick's own files, which standing approvals never cover
 * @param {(rules: object[]) => Promise<void>} o.saveRules   store this computer's "always allow" rules
 * @param {string} [o.level]   starting permission level (permissions.mjs)
 * @returns {import('./adapter.mjs').HarnessAdapter}
 */
export function createOpencodeAdapter({ binLookup, sessionEnv, runDir, workDir, protectedDirs, archive, saveRules, level = DEFAULT_LEVEL }) {
  const sessions = new Map();
  let always = []; // "always allow" rules for this computer: { id, ...grant }
  let ruleWrites = Promise.resolve();
  const listeners = new Set();
  const dirs = new Map(); // session id -> { dir, proc }; from before the first write until the dir is removed
  const removeDir = (id) => {
    const d = dirs.get(id);
    if (!d) return;
    dirs.delete(id);
    try { fs.rmSync(d.dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ }
  };
  // Backstop if the app dies without dispose(): stop each opencode. Its dir stays, and the next unlock
  // encrypts the chat and deletes the plaintext (chats.mjs recover).
  process.on('exit', () => { for (const d of dirs.values()) d.proc?.kill(); });

  const meta = (s) => ({ id: s.info.id, providerId: s.info.providerId, model: s.info.model, title: s.info.title, ocSession: s.ocSession, used: s.used });
  const noteMeta = (s) => { try { writeRunMeta(dirs.get(s.info.id).dir, meta(s)); } catch { /* only recovery uses it */ } };

  // After opencode has exited: keep the chat (encrypted) or drop it. Returns an error message if it could not be saved.
  async function settle(s, keep) {
    const id = s.info.id;
    if (keep && s.used && dirs.has(id)) {
      try { await archive(meta(s), dirs.get(id).dir); } catch (err) { dirs.delete(id); return `Chat not saved yet, FieldStick will retry at the next start: ${err.message}`; }
    }
    removeDir(id);
    return null;
  }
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
    tool(s, p.toolId, { name: p.toolName, action: p.action, resources: p.resources, permissionId: p.id, status: 'asking', grant: p.call ? describeGrant(p.call.grant) : undefined });
    setState(s, 'waiting');
  }

  const permitted = (s, p) => s.approved.has(p.toolId) || allows(level, p)
    || s.grants.some((g) => covers(g, p.call)) || always.some((g) => covers(g, p.call));

  // After a level or rule change: answer every waiting card that no longer needs the user.
  function recheck() {
    for (const s of sessions.values()) {
      for (const p of [...s.permissions.values()]) if (!s.closed && permitted(s, p)) allow(s, p);
    }
  }

  // One write at a time; the list changes only once it is stored.
  function changeRules(fn) {
    const run = ruleWrites.then(async () => { const next = fn(always); await saveRules(next); always = next; });
    ruleWrites = run.catch(() => {});
    return run;
  }

  // Answer without the user. If opencode does not take the answer, fall back to a card.
  function allow(s, p) {
    tool(s, p.toolId, { name: p.toolName, status: 'running', permissionId: undefined });
    send(s, p, 'once').catch(() => { if (!s.closed && s.permissions.has(p.id)) ask(s, p); });
  }

  function handle(s, e) {
    const d = e.data ?? {};
    // Models can reuse a call ID (Kimi numbers them), and a subagent has its own numbering.
    const call = (id) => { const k = `${d.sessionID}:${id}`; return s.cards.get(k) ?? k; };
    if (e.type === 'session.tool.input.started') s.cards.set(`${d.sessionID}:${d.id}`, `${d.sessionID}:${d.id}#${++s.seq}`); // a new card per call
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
      case 'session.renamed': if (root) { s.info.title = d.title; noteMeta(s); emit({ kind: 'title', sessionId: id, title: d.title }); } break;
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
        p.call = grantFor({ ...p, input: s.tools.get(toolId)?.input }, { workDir, protectedDirs });
        s.permissions.set(p.id, p);
        if (permitted(s, p)) allow(s, p); else ask(s, p);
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
      proc.on('exit', (code) => fail(code === ENTRYPOINT_NOT_FOUND
        ? 'this Windows version is too old to run chats; use Windows 10 version 1809, Windows Server 2019 or later'
        : `opencode exited with code ${code}`));
      proc.stdout.on('data', (d) => {
        out += d;
        const m = out.match(/\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}/); // --stdio prints {"url": ...} once listening
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
    });
    return { proc, url, stderrTail: () => stderr };
  }

  return {
    // `saved` = { id, title, ocSession, restore(dir) } reopens a saved chat; the result then carries its history.
    async startSession({ provider, model, key, saved }) {
      if (saved && dirs.has(saved.id)) throw new Error('this chat is already open');
      const id = saved?.id ?? randomUUID();
      const bin = binLookup('opencode'); // may throw (no binary on a packaged stick): before any file is written
      fs.mkdirSync(workDir, { recursive: true });
      const dir = path.join(runDir, `opencode-${id}`);
      dirs.set(id, { dir });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (saved) try { await saved.restore(dir); writeRunMeta(dir, { ...saved, used: true }); } catch (err) { removeDir(id); throw err; }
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
        info: { id, providerId: provider.id, model, title: saved?.title ?? `${provider.name} · ${model}`, state: 'new' },
        proc, closed: false, abort: new AbortController(), tools: new Map(), permissions: new Map(), approved: new Set(), grants: [], cards: new Map(), seq: 0, used: Boolean(saved),
        auth: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
      };
      const cleanup = () => removeDir(id); // a failed start: nothing new to keep
      proc.on('exit', (code) => {
        if (!sessions.has(id)) { if (s.failed) cleanup(); return; } // closeSession settles the rest
        if (s.closed) return;
        s.closed = true;
        s.abort.abort();
        setState(s, 'done');
        s.settled = settle(s, true).then((problem) => {
          const note = problem ?? (s.used ? 'The chat is saved: restart FieldStick to reopen it.' : '');
          emit({ kind: 'exit', sessionId: id, message: `opencode exited (code ${code}) ${stderrTail().trim()} ${note}`.trim() });
        });
      });
      let history;
      try {
        s.url = await url;
        const connected = new Promise((r) => { s.connected = r; });
        stream(s);
        await Promise.race([connected, sleep(5000)]); // subscribe before the session exists so no event is missed
        if (saved) history = await reopen(s, saved);
        else s.ocSession = (await api(s, 'POST', '/api/session', { location: { directory: workDir } })).data.id;
        noteMeta(s);
      } catch (err) {
        s.failed = s.closed = true; s.abort.abort(); proc.kill();
        if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) cleanup(); // else the exit handler does it
        throw err;
      }
      sessions.set(id, s);
      return { ...s.info, ...(history ? { history } : {}) };
    },

    async sendPrompt(sessionId, text) {
      const s = sessions.get(sessionId);
      if (!s || s.closed) throw new Error('session is not running');
      setState(s, 'working');
      if (!s.used) { s.used = true; noteMeta(s); }
      await api(s, 'POST', `/api/session/${s.ocSession}/prompt`, { text });
    },

    onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },

    async approve(sessionId, permissionId, scope = 'once') {
      const { s, p } = pending(sessionId, permissionId);
      if (scope !== 'once') {
        if (!['chat', 'always'].includes(scope) || !p.call) throw new Error('this can only be approved once');
        const rule = { id: randomUUID(), ...p.call.grant };
        if (scope === 'always') await changeRules((list) => [...list, rule]);
        else s.grants.push(rule);
        return recheck(); // answers this card and any other the rule covers
      }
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
      recheck();
    },

    setRules(rules) { always = rules; },
    listRules() {
      const show = (g, extra) => ({ id: g.id, text: describeGrant(g), ...extra });
      return [...always.map((g) => show(g, { scope: 'always' })),
        ...[...sessions.values()].flatMap((s) => s.grants.map((g) => show(g, { scope: 'chat', chat: s.info.title })))];
    },
    async removeRule(id) {
      for (const s of sessions.values()) s.grants = s.grants.filter((g) => g.id !== id);
      if (always.some((g) => g.id === id)) await changeRules((list) => list.filter((g) => g.id !== id));
    },

    async abort(sessionId) {
      const s = sessions.get(sessionId);
      if (s && !s.closed) await api(s, 'POST', `/api/session/${s.ocSession}/interrupt`);
    },

    listSessions() { return [...sessions.values()].map((s) => ({ ...s.info })); },

    async closeSession(sessionId, { keep }) {
      const s = sessions.get(sessionId);
      if (!s) return;
      sessions.delete(sessionId);
      if (s.settled) return void await s.settled; // opencode died earlier and the chat was settled then
      s.closed = true;
      s.abort.abort();
      if (s.proc.exitCode === null && s.proc.signalCode === null) {
        const exited = new Promise((r) => s.proc.once('exit', r));
        s.proc.stdin.end(); // --stdio: the server shuts down when stdin closes
        const t = setTimeout(() => s.proc.kill(), 3000);
        await exited;
        clearTimeout(t);
      }
      await settle(s, keep);
    },

    async dispose() { await Promise.all([...sessions.keys()].map((id) => this.closeSession(id, { keep: true }))); },
  };

  async function reopen(s, saved) {
    if (saved.ocSession) s.ocSession = saved.ocSession;
    else { // recovered from before chats were saved: the database holds one root session
      const { data } = await api(s, 'GET', '/api/session');
      s.ocSession = data.find((x) => !x.parentID)?.id;
      if (!s.ocSession) throw new Error('no session in this saved chat');
    }
    const { data: info } = await api(s, 'GET', `/api/session/${s.ocSession}`);
    if (info.title) s.info.title = info.title;
    // The stick can have another path on this machine (D:\\ or /Volumes/...).
    if (!samePath(info.location?.directory, workDir)) await api(s, 'POST', `/api/session/${s.ocSession}/move`, { directory: workDir });
    const messages = [];
    for (let q = 'limit=100&order=asc'; q;) {
      const page = await api(s, 'GET', `/api/session/${s.ocSession}/message?${q}`);
      messages.push(...page.data);
      q = page.data.length && page.cursor?.next ? `limit=100&cursor=${encodeURIComponent(page.cursor.next)}` : '';
    }
    s.info.state = 'done';
    return messages.flatMap((m) => replay(s.info.id, m));
  }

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

// opencode stores Windows paths with forward slashes.
const samePath = (a, b) => typeof a === 'string' && a.replaceAll('\\', '/') === b.replaceAll('\\', '/');

// A stored message as the events the GUI would have received live.
function replay(sessionId, m) {
  if (m.type === 'user') return [{ kind: 'user', sessionId, text: m.text ?? '' }];
  if (m.type !== 'assistant') return [];
  const out = (m.content ?? []).flatMap((c, i) => {
    if (c.type === 'text') return [{ kind: 'text-end', sessionId, messageId: `saved:${m.id}:${i}`, text: c.text ?? '' }];
    if (c.type !== 'tool') return [];
    const st = c.state ?? {};
    const done = st.status === 'completed';
    return [{ kind: 'tool', sessionId, toolId: `saved:${m.id}:${i}`, name: c.name, input: typeof st.input === 'object' ? st.input : undefined,
      status: done ? 'done' : 'failed', output: done ? (st.content ?? []).map((x) => x.text ?? x.uri ?? '').join('\n') : undefined,
      error: done ? undefined : st.error?.message ?? 'did not finish' }];
  });
  if (m.error?.message) out.push({ kind: 'error', sessionId, message: m.error.message });
  return out;
}
