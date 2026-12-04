import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveStickRoot, stickPaths, redirectElectronPaths } from './stickroot.mjs';
import { recordHostState, cleanupHostTraces } from './hosttrace.mjs';
import { unlock } from './secrets.mjs';
import { loadProviders, harnessesFor, fetchModels, buildSession } from './providers.mjs';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const here = path.dirname(fileURLToPath(import.meta.url));

// --- Everything below this line must keep host writes at zero. ---
const hostState = recordHostState(app); // before redirectElectronPaths: it reads the host's XDG vars
const paths = stickPaths(resolveStickRoot(app));
redirectElectronPaths(app, paths);
app.on('quit', () => cleanupHostTraces()); // 'quit' also fires after app.exit()
const SMOKE = process.argv.includes('--smoke');

let keys = null;          // decrypted keys, main process memory only
const sessions = new Map();

function binLookup(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const onStick = path.join(paths.bin, exe);
  return fs.existsSync(onStick) ? onStick : name; // PATH fallback is for dev only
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

function shellFor(command) {
  if (process.platform === 'win32') {
    const sh = 'powershell.exe';
    return command ? [sh, ['-NoLogo', '-NoExit', '-Command', `& '${command}'`]] : [sh, ['-NoLogo']];
  }
  const sh = process.env.SHELL || '/bin/bash';
  // Run the agent, then drop into a shell when it exits.
  return command ? [sh, ['-c', `'${command.replace(/'/g, `'\\''`)}'; exec '${sh}'`]] : [sh, []];
}

function spawn(win, { command, env, cols = 100, rows = 30, cleanup }) {
  const id = randomUUID();
  const [file, args] = shellFor(command);
  const p = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: paths.home, env: sessionEnv(env) });
  p.onData((d) => win?.webContents.send('pty:data', id, d));
  p.onExit(({ exitCode }) => { sessions.delete(id); if (cleanup) fs.rmSync(cleanup, { force: true }); win?.webContents.send('pty:exit', id, exitCode); });
  sessions.set(id, p);
  return id;
}

function registerIpc(win) {
  ipcMain.handle('app:info', () => ({
    root: paths.root, platform: process.platform, arch: process.arch,
    unlocked: keys !== null, hasSecrets: fs.existsSync(paths.secrets),
  }));
  ipcMain.handle('secrets:unlock', async (_e, passphrase) => {
    try { const r = await unlock(paths.secrets, passphrase); keys = r.keys; return { ok: true, names: Object.keys(keys), missing: r.missing }; }
    catch (err) { const m = String(err.message ?? err); return { ok: false, error: /no identity matched/.test(m) ? 'wrong passphrase' : m }; }
  });
  ipcMain.handle('providers:list', () => loadProviders(paths.config).map((p) => ({
    id: p.id, name: p.name, format: p.format, baseUrl: p.baseUrl, models: p.models,
    defaultModel: p.defaultModel ?? p.models[0], harnesses: harnessesFor(p), hasKey: p.keyRef ? Boolean(keys?.[p.keyRef]) : true,
  })));
  ipcMain.handle('providers:fetchModels', async (_e, id) => {
    const p = loadProviders(paths.config).find((x) => x.id === id);
    try { return { ok: true, models: await fetchModels(p, keys?.[p.keyRef] ?? '') }; }
    catch (err) { return { ok: false, error: String(err.message ?? err) }; }
  });
  ipcMain.handle('session:start', (_e, { providerId, model, harness, cols, rows }) => {
    if (harness === 'shell') return { ok: true, id: spawn(win, { command: null, env: {}, cols, rows }) };
    const provider = loadProviders(paths.config).find((x) => x.id === providerId);
    if (!provider) return { ok: false, error: `unknown provider ${providerId}` };
    const key = keys?.[provider.keyRef];
    if (!key && provider.keyRef) return { ok: false, error: `no key "${provider.keyRef}" in keys.age` };
    const sessionId = randomUUID();
    const s = buildSession({ provider, model, harness, key: key ?? 'none', paths, sessionId, binLookup });
    return { ok: true, id: spawn(win, { command: s.command, env: s.env, cols, rows, cleanup: s.env.OPENCODE_CONFIG }) };
  });
  ipcMain.on('pty:write', (_e, id, data) => sessions.get(id)?.write(data));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => sessions.get(id)?.resize(cols, rows));
  ipcMain.on('pty:kill', (_e, id) => sessions.get(id)?.kill());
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
  win.loadFile(path.join(here, 'renderer', 'index.html'));
});

app.on('window-all-closed', () => { for (const p of sessions.values()) p.kill(); keys = null; app.quit(); });
