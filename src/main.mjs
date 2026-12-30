import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveStickRoot, stickPaths, redirectElectronPaths } from './stickroot.mjs';
import { recordHostState, cleanupHostTraces } from './hosttrace.mjs';
import { unlock, save } from './secrets.mjs';
import { loadProviders, fetchModels } from './providers.mjs';
import { openLog, log, logCrashes } from './log.mjs';
import { openChatStore } from './chats.mjs';
import { loadLevel, saveLevel } from './permissions.mjs';
import { createOpencodeAdapter } from './harness/opencode.mjs';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const here = path.dirname(fileURLToPath(import.meta.url));

// --- Everything below this line must keep host writes at zero. ---
const hostState = recordHostState(app); // before redirectElectronPaths changes this process's XDG vars (dev and direct launches; launch.sh already points them at the stick)
const paths = stickPaths(resolveStickRoot(app));
redirectElectronPaths(app, paths);
openLog(paths.logs);
logCrashes(app);
log('start', { version: app.getVersion(), os: `${process.platform} ${process.getSystemVersion()}`, root: paths.root, exe: process.execPath });
app.on('quit', (_e, code) => { log('quit', String(code)); cleanupHostTraces(); }); // 'quit' also fires after app.exit()
const SMOKE = process.argv.includes('--smoke');

let keys = null;          // decrypted keys, main process memory only
let passphrase = null;    // kept while unlocked so the app can re-encrypt keys.age when a key changes
const sessions = new Map(); // shell PTYs in the terminal drawer
const settingsFile = path.join(paths.home, 'settings.json');
let chats = null;          // saved-chat store, open while unlocked
let chatsProblem = null;   // why saved chats are unavailable, shown once after unlock
const archive = async (meta, dir) => { if (!chats) throw new Error('saved chats are locked'); await chats.save(meta, dir); };
// FieldStick's own files: the stick, its network name when launch.cmd mapped it to a drive letter, and the running program.
const protectedDirs = [paths.root, process.env.FIELDSTICK_SHARE, path.dirname(process.execPath)].filter(Boolean);
const saveRules = async (rules) => { if (!chats) throw new Error('could not save: saved chats are not available'); await chats.saveRules(rules); };
const harness = createOpencodeAdapter({ archive, saveRules, protectedDirs, level: loadLevel(settingsFile), binLookup, sessionEnv, runDir: paths.run, workDir: path.join(paths.home, 'workspace') });

function binLookup(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const onStick = path.join(paths.bin, exe);
  if (fs.existsSync(onStick)) return onStick;
  // PATH fallback is for dev only: a packaged stick must never run the host's copy with the stick's key.
  if (app.isPackaged) throw new Error(`${exe} is missing from ${paths.bin}`);
  return name;
}

// Host variables that could redirect a harness to the customer's own keys or endpoints.
const HOST_PROVIDER_VARS = /^(ANTHROPIC_|OPENAI_|CLAUDE_|CLAUDECODE|OPENCODE_|OPENROUTER_|MOONSHOT_|GEMINI_|GOOGLE_API_KEY|AZURE_OPENAI_|AWS_BEARER_TOKEN_BEDROCK|FIELDSTICK_API_KEY)/;

export function sessionEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !HOST_PROVIDER_VARS.test(k)));
  Object.assign(env, extra);
  env.HOME = paths.home;
  env.XDG_CONFIG_HOME = paths.xdgConfig;
  env.XDG_DATA_HOME = paths.xdgData;
  env.XDG_STATE_HOME = paths.xdgState;
  env.XDG_CACHE_HOME = paths.xdgCache;
  env.TMPDIR = env.TEMP = env.TMP = paths.tmp;
  env.HISTFILE = path.join(paths.home, '.shell_history');
  env.FIELDSTICK_ROOT = paths.root;
  env.TERM = 'xterm-256color';
  return env;
}

function shell() {
  // PSReadLine would save every typed command to the host's %APPDATA%; turn its history file off.
  if (process.platform === 'win32') {
    return ['powershell.exe', ['-NoLogo', '-NoExit', '-Command', 'try { Set-PSReadLineOption -HistorySaveStyle SaveNothing } catch {}']];
  }
  return [process.env.SHELL || '/bin/bash', []];
}

function spawn(win, { cols = 100, rows = 30 }) {
  const id = randomUUID();
  const [file, args] = shell();
  const p = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: paths.home, env: sessionEnv({}) });
  const send = (...a) => { if (win && !win.isDestroyed()) win.webContents.send(...a); };
  p.onData((d) => send('pty:data', id, d));
  p.onExit(({ exitCode }) => { sessions.delete(id); send('pty:exit', id, exitCode); });
  sessions.set(id, p);
  return id;
}

function registerIpc(win) {
  // Errors come back to the renderer as { ok: false, error }.
  const call = (fn) => async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) { log('error', String(err.message ?? err)); return { ok: false, error: String(err.message ?? err) }; }
  };
  ipcMain.handle('app:info', () => ({
    root: paths.root, platform: process.platform, arch: process.arch,
    unlocked: keys !== null, hasSecrets: fs.existsSync(paths.secrets),
  }));
  ipcMain.handle('secrets:unlock', async (_e, pass) => {
    if (!fs.existsSync(paths.secrets)) return { ok: false, error: 'no keys file on this stick yet' };
    try { keys = await unlock(paths.secrets, pass); passphrase = pass; await openChats(); return { ok: true }; }
    catch (err) { const m = String(err.message ?? err); return { ok: false, error: /no identity matched/.test(m) ? 'wrong passphrase' : m }; }
  });
  // First run: set the passphrase and write an empty keys.age. Never replaces an existing file.
  ipcMain.handle('secrets:create', call(async (pass) => {
    if (fs.existsSync(paths.secrets)) throw new Error('this stick already has a keys file; unlock it instead');
    if (typeof pass !== 'string' || pass.length < 8) throw new Error('use at least 8 characters');
    await save(paths.secrets, {}, pass);
    keys = {}; passphrase = pass;
    await openChats();
  }));
  // Key values only travel renderer -> main. Main reports which keyRefs are set, never the values.
  ipcMain.handle('secrets:list', call(() => {
    const refs = new Map();
    for (const p of loadProviders(paths.config)) if (p.keyRef) (refs.get(p.keyRef) ?? refs.set(p.keyRef, []).get(p.keyRef)).push(p.name);
    return [...refs].map(([keyRef, names]) => ({ keyRef, providers: names, set: Boolean(keys?.[keyRef]) }));
  }));
  ipcMain.handle('secrets:set', call((keyRef, value) => {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!v || v.length > 4096 || /\s/.test(v)) throw new Error('paste the key on its own, without spaces or line breaks');
    return writeKey(keyRef, v);
  }));
  ipcMain.handle('secrets:remove', call((keyRef) => writeKey(keyRef, undefined)));
  ipcMain.handle('providers:list', () => loadProviders(paths.config).map((p) => ({
    id: p.id, name: p.name, format: p.format, baseUrl: p.baseUrl, models: p.models,
    defaultModel: p.defaultModel ?? p.models[0], keyRef: p.keyRef ?? null, listModels: p.listModels !== false, hasKey: p.keyRef ? Boolean(keys?.[p.keyRef]) : true,
  })));
  ipcMain.handle('providers:fetchModels', async (_e, id) => {
    const p = loadProviders(paths.config).find((x) => x.id === id);
    try { return { ok: true, models: await fetchModels(p, keys?.[p.keyRef] ?? '') }; }
    catch (err) { return { ok: false, error: String(err.message ?? err) }; }
  });
  ipcMain.handle('pty:start', (_e, { cols, rows }) => ({ ok: true, id: spawn(win, { cols, rows }) }));
  // Chat sessions go through the harness adapter (ADR 0008).
  const start = ({ providerId, model, saved }) => {
    const provider = loadProviders(paths.config).find((x) => x.id === providerId);
    if (!provider) throw new Error(`unknown provider ${providerId}`);
    if (!model) throw new Error('pick a model');
    const key = keys?.[provider.keyRef];
    if (!key && provider.keyRef) throw new Error(`no API key for ${provider.name}; add it under Keys`);
    return harness.startSession({ provider, model, key: key ?? 'none', saved });
  };
  ipcMain.handle('chat:start', call(({ providerId, model }) => start({ providerId, model })));
  ipcMain.handle('chat:saved', call(async () => ({ chats: chats ? await chats.list() : [], problem: chatsProblem })));
  ipcMain.handle('chat:open', call(async (id) => {
    if (!chats) throw new Error('saved chats are not available');
    const m = await chats.meta(id);
    return start({ ...m, saved: { ...m, restore: (dir) => chats.restore(id, dir) } });
  }));
  ipcMain.handle('chat:prompt', call((id, text) => harness.sendPrompt(id, text)));
  ipcMain.handle('chat:approve', call((id, permissionId, scope) => harness.approve(id, permissionId, scope)));
  ipcMain.handle('chat:deny', call((id, permissionId) => harness.deny(id, permissionId)));
  ipcMain.handle('permissions:rules', call(() => harness.listRules()));
  ipcMain.handle('permissions:removeRule', call((id) => harness.removeRule(id)));
  ipcMain.handle('permissions:get', call(() => harness.getLevel()));
  ipcMain.handle('permissions:set', call((level) => { harness.setLevel(level); saveLevel(settingsFile, level); }));
  ipcMain.handle('chat:abort', call((id) => harness.abort(id)));
  ipcMain.handle('chat:close', call(async (id) => { await harness.closeSession(id, { keep: false }); chats?.remove(id); })); // deletes the chat, saved copy included
  harness.onEvent((ev) => { if (!win.isDestroyed()) win.webContents.send('chat:event', ev); });
  ipcMain.on('pty:write', (_e, id, data) => sessions.get(id)?.write(data));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => sessions.get(id)?.resize(cols, rows));
  ipcMain.on('pty:kill', (_e, id) => sessions.get(id)?.kill());
}

async function openChats() {
  try {
    chats = await openChatStore({ dir: paths.chats, keyFile: paths.chatKey, passphrase });
    harness.setRules(await chats.rules());
    const live = new Set(harness.listSessions().map((s) => s.id));
    const failed = await chats.recover(paths.run, (id) => live.has(id));
    chatsProblem = failed.length ? `Some chats could not be recovered: ${failed.join('; ')}` : null;
  } catch (err) { chatsProblem = `Saved chats are not available: ${err.message ?? err}`; }
  if (chatsProblem) log('saved-chats', chatsProblem);
}

// Only keyRefs named in providers.json, and only after this launch unlocked or created keys.age with its passphrase.
let keyWrites = Promise.resolve(); // one save at a time, so two quick edits can't drop each other
function writeKey(keyRef, value) {
  const run = keyWrites.then(() => writeKeyNow(keyRef, value));
  keyWrites = run.catch(() => {});
  return run;
}
async function writeKeyNow(keyRef, value) {
  if (passphrase === null || keys === null) throw new Error('unlock first');
  if (!loadProviders(paths.config).some((p) => p.keyRef === keyRef)) throw new Error(`no provider uses the key name ${keyRef}`);
  const next = { ...keys };
  if (value === undefined) delete next[keyRef]; else next[keyRef] = value;
  await save(paths.secrets, next, passphrase);
  keys = next; // a changed key reaches new chats; running chats keep the key they started with
}

async function smoke() {
  // Headless check: paths land on the stick, a PTY spawns, env is redirected.
  const report = { root: paths.root, electronPaths: {}, pty: null, hostState };
  for (const k of ['userData', 'sessionData', 'temp', 'logs', 'crashDumps']) report.electronPaths[k] = app.getPath(k);
  report.allOnStick = Object.values(report.electronPaths).every((v) => path.resolve(v).startsWith(paths.root));
  const out = await new Promise((resolve) => {
    let buf = '';
    const cmd = process.platform === 'win32' ? ['powershell.exe', ['-Command', 'echo "FS_OK $env:HOME $env:TEMP"']] : ['/bin/sh', ['-c', 'echo "FS_OK $HOME $TMPDIR"']];
    const p = pty.spawn(cmd[0], cmd[1], { cols: 200, rows: 5, cwd: paths.home, env: sessionEnv({}) });
    p.onData((d) => { buf += d; });
    p.onExit(() => resolve(buf.trim()));
  });
  report.pty = out;
  report.ptyEnvOnStick = out.includes('FS_OK') && out.includes(paths.home);
  report.hostKeyStripped = !('ANTHROPIC_API_KEY' in sessionEnv({})) && !('OPENAI_API_KEY' in sessionEnv({}));
  report.providers = loadProviders(paths.config).map((p) => `${p.id} (${p.format})`);
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.allOnStick && report.ptyEnvOnStick && report.hostKeyStripped ? 0 : 1);
}

app.whenReady().then(() => {
  if (SMOKE) return smoke();
  const win = new BrowserWindow({
    width: 1200, height: 780, backgroundColor: '#14161a', title: 'FieldStick',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  registerIpc(win);
  win.webContents.once('did-finish-load', () => log('window-ready'));
  win.webContents.on('did-fail-load', (_e, code, text) => log('window-load-failed', `${code} ${text}`));
  win.loadFile(path.join(here, 'renderer', 'index.html'));
});

// Every quit path (Cmd+Q, app.quit(), last window closed) passes before-quit: stop sessions there first.
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  for (const p of sessions.values()) p.kill();
  keys = null;
  passphrase = null;
  harness.dispose().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
