// GUI test for replies: following the bottom, and Markdown (ADR 0024).
// Run: node tests/gui/messages.spec.cjs [screenshot.png]   (needs opencode and playwright, like opencode.spec.cjs)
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
const SHOT = process.argv[2];

(async () => {
  const baseUrl = await stub.start(0);
  const passphrase = crypto.randomBytes(18).toString('base64url');
  const stick = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fieldstick-messages-')));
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
  const send = async (text) => { await w.fill('#prompt', text); await w.click('#send'); };
  const idle = () => w.waitForSelector('.session.active[data-state="done"]', { timeout: 30000 });
  const gap = () => w.evaluate(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.scrollTop - m.clientHeight; });
  const top = () => w.evaluate(() => document.getElementById('messages').scrollTop);
  const streaming = (n) => w.locator('.pane:not(.hidden) .msg.assistant', { hasText: `Line ${n} of` }).last().waitFor({ timeout: 30000 });
  try {
    await launch(true);
    await w.click('#new-chat');
    await w.waitForSelector('.session.active[data-state="new"]', { timeout: 30000 });

    await send('stream:long one');
    await streaming(40);
    assert.ok(await gap() < 40, 'must follow while the reply streams');
    await idle();
    await w.locator('.msg.assistant', { hasText: 'END OF REPLY' }).waitFor();
    assert.ok(await gap() < 40, 'must end at the bottom');
    step('at the bottom: follows the reply');

    const replies = w.locator('.pane:not(.hidden) .msg.assistant');
    await send('stream:long two');
    await w.waitForFunction(() => document.querySelectorAll('.pane:not(.hidden) .msg.assistant').length === 2);
    await w.hover('#messages');
    await w.mouse.wheel(0, -500);
    await w.waitForTimeout(300);
    const held = await top();
    await replies.nth(1).filter({ hasText: 'END OF REPLY' }).waitFor({ timeout: 30000 });
    await idle();
    assert.equal(await top(), held, 'must not move after the user scrolled up');
    assert.ok(await gap() > 300);
    step('scrolled up: stays put');

    await w.mouse.wheel(0, 100000);
    await w.waitForFunction(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 40; });
    await send('stream:long three');
    await replies.nth(2).filter({ hasText: 'END OF REPLY' }).waitFor({ timeout: 30000 });
    await idle();
    assert.ok(await gap() < 40, 'must follow again after returning to the bottom');
    step('back at the bottom: follows again');

    await send('stream:markdown');
    const md = replies.nth(3);
    await md.locator('table').waitFor({ timeout: 30000 });
    await idle();
    await md.filter({ hasText: 'onerror' }).waitFor();
    for (const [sel, n] of [['h2', 1], ['strong', 1], ['em', 1], ['ol > li', 2], ['ul > li', 2], ['td', 4], ['pre code', 1], ['blockquote', 1]]) {
      assert.equal(await md.locator(sel).count(), n, sel);
    }
    const shown = await md.innerText();
    assert.ok(shown.includes('\\\\JRX\\FieldStick'), 'a network path must keep both backslashes');
    assert.ok(shown.includes('Click here (https://evil.test/steal)') && shown.includes('<script>'));
    assert.equal(await w.locator('#messages :is(a, img, script, iframe)').count(), 0);
    assert.equal(await w.evaluate(() => window.pwned), undefined);
    if (SHOT) await w.screenshot({ path: SHOT });
    step('markdown: formatted; HTML, links and images stay text');
    console.log(JSON.stringify({ ok: true }));
  } finally {
    await app?.close().catch(() => {});
    stub.close();
    fs.rmSync(stick, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
