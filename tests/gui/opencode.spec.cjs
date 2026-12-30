// End-to-end GUI test: real Electron app + real opencode server + an OpenAI-compatible stub.
// Run: node tests/gui/opencode.spec.cjs [screenshot.png]
// Needs: opencode in dev-stick/bin/<os-arch>/ (or FIELDSTICK_OPENCODE), playwright (PLAYWRIGHT_PATH or resolvable).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const stub = require('./stub-openai.cjs');

const ROOT = path.resolve(__dirname, '../..');
const { _electron } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const PLATFORM = `${{ win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]}-${process.arch}`;
const OPENCODE = process.env.FIELDSTICK_OPENCODE
  ?? path.join(ROOT, 'dev-stick', 'bin', PLATFORM, process.platform === 'win32' ? 'opencode.exe' : 'opencode');
const SHOT = process.argv[2] ?? path.join(os.tmpdir(), 'fieldstick-gui.png');

function listening(pid) {
  // Every TCP listener of the opencode process (lsof on mac/linux).
  const out = execFileSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
  return out.split('\n').slice(1).filter(Boolean).map((l) => l.match(/TCP (\S+) \(LISTEN\)/)?.[1]);
}

function childOpencode(parentPid) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' }).split('\n')
    .map((l) => l.trim().split(/\s+/)).filter((r) => r.length >= 3);
  const kids = new Map();
  for (const [pid, ppid, ...comm] of rows) (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push({ pid, comm: comm.join(' ') });
  const found = [];
  const walk = (p) => { for (const k of kids.get(p) ?? []) { if (/opencode$/.test(k.comm)) found.push(Number(k.pid)); walk(k.pid); } };
  walk(String(parentPid));
  return found;
}

const step = (m) => console.log(`· ${m}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath ?? d.path, d.name));
}

(async () => {
  assert.ok(fs.existsSync(OPENCODE), `opencode binary missing at ${OPENCODE}`);
  const baseUrl = await stub.start(0);

  // Throwaway stick: test profile, dummy key age-encrypted with a random passphrase.
  const stick = fs.mkdtempSync(path.join(os.tmpdir(), 'fieldstick-gui-'));
  const key = `dummy-key-for-tests-${crypto.randomBytes(8).toString('hex')}`;
  const passphrase = crypto.randomBytes(18).toString('base64url');
  fs.mkdirSync(path.join(stick, 'config'));
  fs.mkdirSync(path.join(stick, 'secrets'));
  fs.mkdirSync(path.join(stick, 'bin', PLATFORM), { recursive: true });
  fs.symlinkSync(OPENCODE, path.join(stick, 'bin', PLATFORM, path.basename(OPENCODE)));
  fs.writeFileSync(path.join(stick, 'config', 'providers.json'), JSON.stringify({
    providers: [{ id: 'stub', name: 'Stub', format: 'openai', baseUrl, keyRef: 'stub', models: ['stub-model'] }],
  }));
  const { Encrypter } = await import(path.join(ROOT, 'node_modules', 'age-encryption', 'dist', 'index.js'));
  const enc = new Encrypter();
  enc.setPassphrase(passphrase);
  fs.writeFileSync(path.join(stick, 'secrets', 'keys.age'), await enc.encrypt(JSON.stringify({ stub: key })));
  // A plugin in the stick's global opencode config dir must not run (each server gets an empty config dir).
  const pluginMark = path.join(stick, 'PLUGIN_RAN');
  const pluginDir = path.join(stick, 'home', 'xdg', 'config', 'opencode', 'plugin');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'mark.js'),
    `require('fs').writeFileSync(${JSON.stringify(pluginMark)}, 'x'); export const Mark = async () => ({});`);

  const env = { ...process.env, FIELDSTICK_ROOT: stick };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: require(path.join(ROOT, 'node_modules', 'electron')), args: [ROOT], cwd: ROOT, env });
  const w = await app.firstWindow();
  const work = path.join(stick, 'home', 'workspace');
  const card = (file) => w.locator('.tool-card', { has: w.locator('.tool-args', { hasText: `${file}.txt` }) });
  try {
    step('unlock');
    await w.fill('#pass', passphrase);
    await w.click('#unlock-form button[type=submit]');
    await w.waitForSelector('#main:not(.hidden)');
    await w.selectOption('#provider', 'stub');
    await w.click('#refresh');
    await w.waitForFunction(() => /1 models from/.test(document.getElementById('status').textContent));
    await w.fill('#model', 'stub-model');
    await w.click('#new-chat');
    await w.waitForSelector('.session.active[data-state="new"]', { timeout: 30000 });

    step('chat session started');
    // opencode: loopback only, and the API refuses requests without the per-launch password.
    const [ocPid] = childOpencode(app.process().pid);
    assert.ok(ocPid, 'opencode child process not found');
    const addrs = listening(ocPid);
    assert.ok(addrs.length > 0, 'opencode is not listening');
    for (const a of addrs) assert.match(a, /^127\.0\.0\.1:\d+$/, `opencode listens on ${a}`);
    const unauth = await fetch(`http://${addrs[0]}/api/info`);
    assert.equal(unauth.status, 401, 'opencode API answered without auth');

    step('loopback + auth checked');
    // The generated config references the key by env var name only.
    const run = path.join(stick, 'home', 'run');
    const [sessDir] = fs.readdirSync(run).filter((f) => /^opencode-/.test(f)).map((f) => path.join(run, f));
    assert.ok(sessDir, 'no per-session dir in run/');
    const [cfgName] = fs.readdirSync(sessDir).filter((f) => /^opencode-.*\.json$/.test(f));
    const cfgText = fs.readFileSync(path.join(sessDir, cfgName), 'utf8');
    assert.ok(!cfgText.includes(key), 'config file contains the key');
    assert.deepEqual(JSON.parse(cfgText).providers.stub.env, ['FIELDSTICK_API_KEY'], 'config does not reference FIELDSTICK_API_KEY');

    step('config checked');
    // Round 1: Approve -> the tool runs and the final message renders.
    await w.fill('#prompt', 'please run:approved');
    await w.click('#send');
    await card('approved').and(w.locator('[data-status="asking"]')).waitFor({ timeout: 30000 });
    assert.equal(await w.textContent('.session.active .state'), 'waiting on you');
    assert.ok(!fs.existsSync(path.join(work, 'approved.txt')), 'tool ran before approval');
    await w.screenshot({ path: SHOT.replace(/(\.png)?$/, '-asking.png') });
    step('approve card shown');
    await card('approved').locator('.approve').click();
    await card('approved').and(w.locator('[data-status="done"]')).waitFor({ state: 'attached', timeout: 30000 });
    await w.locator('.msg.assistant', { hasText: 'FINAL: tool said' }).waitFor({ timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]');
    assert.equal(fs.readFileSync(path.join(work, 'approved.txt'), 'utf8').trim(), 'FIELDSTICK_OK');
    assert.ok(stub.log.some((r) => r.auth === `Bearer ${key}`), 'key did not reach the provider via env');
    // Only tools that ask on every call are offered: no Code Mode `execute` (its tools never ask) and no
    // other tool without a per-call check. A new opencode tool fails here until it is reviewed.
    const offered = [...new Set(stub.log.flatMap((r) => (r.body.tools ?? []).map((t) => t.function?.name)))].sort();
    assert.deepEqual(offered, ['edit', 'glob', 'grep', 'opencode_worktree_remove', 'read', 'shell', 'skill',
      'subagent', 'webfetch', 'websearch', 'write'], `unexpected tool set: ${offered}`);
    // opencode's database and shell output live in the session's own dir, not in the stick's persistent home.
    assert.ok(fs.existsSync(path.join(sessDir, 'data', 'opencode', 'opencode.db')), 'opencode.db not in the session dir');
    assert.ok(!fs.existsSync(path.join(stick, 'home', 'xdg', 'data', 'opencode')), 'opencode wrote to the persistent data dir');
    assert.ok(!fs.existsSync(pluginMark), 'plugin from the global opencode config dir ran');

    step('approved: tool ran, final message shown');
    // Round 2: Deny -> the tool does not run and the turn ends.
    await w.fill('#prompt', 'please run:denied');
    await w.click('#send');
    await card('denied').and(w.locator('[data-status="asking"]')).waitFor({ timeout: 30000 });
    step('deny card shown');
    await card('denied').locator('.deny').click();
    await card('denied').and(w.locator('[data-status="denied"]')).waitFor({ state: 'attached', timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    assert.ok(!fs.existsSync(path.join(work, 'denied.txt')), 'denied tool ran');

    step('denied: tool did not run');
    // Auto still asks for commands. Switching to Bypass answers the waiting card and stops later ones.
    assert.equal(await w.inputValue('#perm'), 'ask', 'a new stick must start on Ask');
    const settings = path.join(stick, 'home', 'settings.json');
    await w.selectOption('#perm', 'auto');
    await w.waitForSelector('#perm-bar[data-level=auto]');
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).permissionLevel, 'auto');
    await w.fill('#prompt', 'please run:switched');
    await w.click('#send');
    await card('switched').and(w.locator('[data-status="asking"]')).waitFor({ timeout: 30000 });
    w.once('dialog', (d) => d.dismiss());
    await w.selectOption('#perm', 'bypass');
    await w.waitForFunction(() => document.getElementById('perm').value === 'auto');
    assert.equal(await card('switched').getAttribute('data-status'), 'asking', 'cancelled Bypass still ran the tool');
    w.once('dialog', (d) => d.accept());
    await w.selectOption('#perm', 'bypass');
    await card('switched').and(w.locator('[data-status="done"]')).waitFor({ state: 'attached', timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    await w.fill('#prompt', 'please run:bypassed');
    await w.click('#send');
    await card('bypassed').and(w.locator('[data-status="done"]')).waitFor({ state: 'attached', timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    await w.screenshot({ path: SHOT.replace(/(\.png)?$/, '-bypass.png') });
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).permissionLevel, 'auto', 'Bypass must not be remembered');
    await w.selectOption('#perm', 'ask');
    await w.waitForSelector('#perm-bar[data-level=ask]');

    // "Always allow": asks once, then not again; listed and removable; stored encrypted.
    await w.fill('#prompt', 'please run:ruled');
    await w.click('#send');
    await card('ruled').and(w.locator('[data-status="asking"]')).waitFor({ timeout: 30000 });
    assert.match(await card('ruled').locator('.tool-grant').textContent(), /run exactly this command: echo FIELDSTICK_OK > ruled\.txt/);
    await w.screenshot({ path: SHOT.replace(/(\.png)?$/, '-grant.png') });
    await card('ruled').locator('.approve-always').click();
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    fs.rmSync(path.join(work, 'ruled.txt'));
    await w.fill('#prompt', 'again please run:ruled');
    await w.click('#send');
    for (let i = 0; i < 100 && !fs.existsSync(path.join(work, 'ruled.txt')); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(path.join(work, 'ruled.txt')), 'the always-allowed command did not run by itself');
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    assert.ok(!fs.readFileSync(path.join(stick, 'home', 'chats', 'rules.age'), 'latin1').includes('ruled'), 'rules are readable on the stick');
    await w.click('#rules-btn');
    assert.equal(await w.locator('.rule-row').count(), 1);
    await w.screenshot({ path: SHOT.replace(/(\.png)?$/, '-rules.png') });
    await w.click('.rule-row button');
    await w.waitForSelector('.rule-row', { state: 'detached' });
    await w.click('#rules-close');

    step('always allow: asked once, listed, removed');
    step('permission levels: auto asks, cancel keeps auto, bypass runs, bypass not saved');
    // A provider error is shown once, not once per step and again for the run.
    await w.fill('#prompt', 'please fail:auth');
    await w.click('#send');
    await w.locator('.pane:not(.hidden) .msg.error', { hasText: 'stub: the API key is invalid' }).first().waitFor({ timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1500)); // let any duplicate event arrive
    assert.equal(await w.locator('.pane:not(.hidden) .msg.error').count(), 1, 'provider error shown more than once');

    step('provider error shown once');
    // Changing the key tells open chats that they still use the old one.
    await w.click('#keys-btn');
    await w.fill('.key-row[data-ref=stub] input', `${key}-replaced`);
    await w.click('.key-row[data-ref=stub] button[type=submit]');
    await w.waitForSelector('.key-row[data-ref=stub][data-set=true]');
    await w.click('#keys-close');
    await w.locator('.pane:not(.hidden) .msg.notice', { hasText: 'still uses the old key' }).waitFor({ timeout: 5000 });

    step('key change notice shown');
    // Closing a chat stops its opencode and deletes its files.
    w.once('dialog', (d) => d.accept());
    await w.click('.session.active .close');
    await w.waitForSelector('.session', { state: 'detached', timeout: 10000 });
    for (let i = 0; i < 50 && alive(ocPid); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!alive(ocPid), 'opencode still running after the chat was closed');
    assert.ok(!fs.existsSync(sessDir), 'session dir left behind after the chat was closed');
    assert.ok(await w.$eval('#empty', (e) => !e.classList.contains('hidden')), 'empty state not shown');

    step('chat closed: process stopped, files deleted');
    // Terminal drawer still hosts a real shell.
    await w.click('#term-toggle');
    await w.waitForSelector('#drawer:not(.hidden) .term .xterm', { timeout: 10000 });
    await w.screenshot({ path: SHOT });

    for (const f of filesUnder(path.join(stick, 'home'))) {
      if (fs.statSync(f).size < 64 * 1024 * 1024) assert.ok(!fs.readFileSync(f).includes(key), `key written to ${f}`);
    }

    step('drawer + key scan done');
    await app.close();
    for (let i = 0; i < 50 && alive(ocPid); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!alive(ocPid), 'opencode still running after the app closed');
    assert.ok(!fs.existsSync(sessDir), 'session dir (config, opencode.db, shell output) left behind');
    for (const f of filesUnder(path.join(stick, 'home'))) {
      if (fs.statSync(f).size < 64 * 1024 * 1024) assert.ok(!fs.readFileSync(f).includes(key), `key left in ${f} after close`);
    }
    console.log(JSON.stringify({ ok: true, opencodeListen: addrs, unauthStatus: unauth.status, stubCalls: stub.log.length, screenshot: SHOT }, null, 2));
  } finally {
    await app.close().catch(() => {});
    stub.close();
    fs.rmSync(stick, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
