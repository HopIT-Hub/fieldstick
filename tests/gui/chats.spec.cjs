// GUI test for saved chats (ADR 0021): quit, reopen from another path, crash recovery, delete.
// Run: node tests/gui/chats.spec.cjs   (needs opencode and playwright, like opencode.spec.cjs)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const stub = require('./stub-openai.cjs');

const ROOT = path.resolve(__dirname, '../..');
const { _electron } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const PLATFORM = `${{ win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]}-${process.arch}`;
const EXE = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
const OPENCODE = process.env.FIELDSTICK_OPENCODE ?? path.join(ROOT, 'dev-stick', 'bin', PLATFORM, EXE);
const step = (m) => console.log(`· ${m}`);
const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));

(async () => {
  const baseUrl = await stub.start(0);
  const passphrase = crypto.randomBytes(18).toString('base64url');
  let stick = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fieldstick-chats-')));
  fs.mkdirSync(path.join(stick, 'config'));
  fs.mkdirSync(path.join(stick, 'bin', PLATFORM), { recursive: true });
  fs.symlinkSync(OPENCODE, path.join(stick, 'bin', PLATFORM, EXE));
  fs.writeFileSync(path.join(stick, 'config', 'providers.json'), JSON.stringify({
    providers: [{ id: 'stub', name: 'Stub', format: 'openai', baseUrl, models: ['stub-model'] }], // keyless
  }));
  let app, w;
  const launch = async (first) => {
    const env = { ...process.env, FIELDSTICK_ROOT: stick };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: require(path.join(ROOT, 'node_modules', 'electron')), args: [ROOT], cwd: ROOT, env });
    w = await app.firstWindow();
    await w.waitForFunction(() => document.getElementById('root').textContent);
    await w.fill('#pass', passphrase);
    if (first) await w.fill('#pass2', passphrase);
    await w.click('#unlock-btn');
    await w.waitForSelector('#main:not(.hidden)');
  };
  const run = async (name) => {
    await w.fill('#prompt', `please run:${name}`);
    await w.click('#send');
    const card = w.locator('.pane:not(.hidden) .tool-card', { has: w.locator('.tool-args', { hasText: `${name}.txt` }) });
    await card.and(w.locator('[data-status="asking"]')).waitFor({ timeout: 30000 });
    await card.locator('.approve').click();
    await card.and(w.locator('[data-status="done"]')).waitFor({ state: 'attached', timeout: 30000 });
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
    assert.ok(fs.existsSync(path.join(stick, 'home', 'workspace', `${name}.txt`)), `${name} did not run in this stick's workspace`);
  };
  const open = async () => {
    await w.click('.session[data-state="saved"]');
    await w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
  };
  const runDirs = () => fs.readdirSync(path.join(stick, 'home', 'run')).filter((f) => f.startsWith('opencode-'));
  const noPlaintext = () => {
    for (const f of filesUnder(path.join(stick, 'home'))) assert.ok(!fs.readFileSync(f).includes('please run:'), `chat readable in ${f}`);
  };
  try {
    await launch(true);
    await w.click('#new-chat');
    await w.waitForSelector('.session.active[data-state="new"]', { timeout: 30000 });
    await run('first');
    await app.close();
    assert.deepEqual(runDirs(), []);
    noPlaintext();
    step('quit: chat encrypted, plaintext gone');

    const moved = `${stick}-moved`; // another drive letter or mount point
    fs.renameSync(stick, moved);
    stick = moved;
    await launch();
    assert.equal(await w.locator('.session[data-state="saved"]').count(), 1);
    await open();
    assert.equal(await w.locator('.pane:not(.hidden) .msg.user').textContent(), 'please run:first');
    assert.equal(await w.locator('.pane:not(.hidden) .tool-card[data-status="done"]').count(), 1);
    assert.equal(await w.locator('.pane:not(.hidden) .msg.assistant', { hasText: 'FINAL' }).count(), 1);
    const card = w.locator('.pane:not(.hidden) .tool-card');
    assert.equal(await card.isVisible(), false, 'a finished tool call must start collapsed');
    assert.match(await w.textContent('.pane:not(.hidden) .group-text'), /^Run command echo FIELDSTICK_OK/);
    await w.click('.pane:not(.hidden) .group-line');
    assert.ok(await card.locator('.tool-args').isVisible(), 'click must show the details');
    await run('second');
    const last = JSON.stringify(stub.log.filter((r) => r.body.tools?.length).at(-1).body.messages);
    assert.ok(last.includes('run:first') && last.includes('run:second'), 'the model did not get the earlier conversation');
    step('reopened from another path: history shown, continues, runs in the new workspace');

    const gone = new Promise((r) => app.process().once('exit', r));
    app.process().kill('SIGKILL');
    await gone;
    await new Promise((r) => setTimeout(r, 1500)); // opencode stops when its stdin closes
    assert.equal(runDirs().length, 1);
    await launch();
    assert.deepEqual(runDirs(), []);
    noPlaintext();
    await open();
    assert.equal(await w.locator('.pane:not(.hidden) .msg.user').count(), 2);
    step('killed app: chat recovered with both turns');

    w.once('dialog', (d) => d.dismiss());
    await w.click('.session.active .close');
    assert.equal(await w.locator('.session').count(), 1);
    w.once('dialog', (d) => d.accept());
    await w.click('.session.active .close');
    await w.waitForSelector('.session', { state: 'detached', timeout: 10000 });
    assert.deepEqual(fs.readdirSync(path.join(stick, 'home', 'chats')), []);
    await app.close();
    step('delete asks first, then removes the saved copy');
    const logText = fs.readFileSync(path.join(stick, 'home', 'logs', 'fieldstick.log'), 'utf8');
    assert.equal(logText.match(/ window-ready /g).length, 3);
    assert.ok(!logText.includes(passphrase) && !logText.includes('please run:'), 'the log holds chat text or the passphrase');
    step('log: starts recorded, no chat text');
    console.log(JSON.stringify({ ok: true }));
  } finally {
    await app?.close().catch(() => {});
    stub.close();
    fs.rmSync(stick, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
