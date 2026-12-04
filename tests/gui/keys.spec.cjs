// GUI test for in-app API key management (ADR 0017). No opencode or network needed.
// Run: node tests/gui/keys.spec.cjs [screenshot.png]   (needs playwright: PLAYWRIGHT_PATH or resolvable)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const { _electron } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const step = (m) => console.log(`· ${m}`);

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath ?? d.path, d.name));
}

(async () => {
  const { Decrypter } = await import(path.join(ROOT, 'node_modules', 'age-encryption', 'dist', 'index.js'));
  const decrypt = async (file, pass) => { const d = new Decrypter(); d.addPassphrase(pass); return JSON.parse(await d.decrypt(fs.readFileSync(file), 'text')); };

  // Throwaway stick, random passphrase, dummy key. Nothing here is a real secret.
  const stick = fs.mkdtempSync(path.join(os.tmpdir(), 'fieldstick-keys-'));
  const file = path.join(stick, 'secrets', 'keys.age');
  const passphrase = crypto.randomBytes(18).toString('base64url');
  const key = `dummy-key-for-tests-${crypto.randomBytes(8).toString('hex')}`;
  fs.mkdirSync(path.join(stick, 'config'));
  fs.writeFileSync(path.join(stick, 'config', 'providers.json'), JSON.stringify({ providers: [
    { id: 'a', name: 'Alpha', format: 'openai', baseUrl: 'http://127.0.0.1:9/v1', keyRef: 'alpha', models: ['m'] },
    { id: 'b', name: 'Beta', format: 'anthropic', baseUrl: 'http://127.0.0.1:9', keyRef: 'beta', models: ['m'] },
    { id: 'l', name: 'Local', format: 'anthropic', baseUrl: 'http://127.0.0.1:9', models: ['m'] },
  ] }));

  const env = { ...process.env, FIELDSTICK_ROOT: stick };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => _electron.launch({ executablePath: require(path.join(ROOT, 'node_modules', 'electron')), args: [ROOT], cwd: ROOT, env });
  const report = { ok: false };
  let app;
  try {
    // --- first run: create a passphrase ---
    app = await launch();
    let w = await app.firstWindow();
    step('first run shows the create screen');
    await w.waitForSelector('#pass2:not(.hidden)');
    assert.equal(await w.textContent('#unlock-btn'), 'Create');
    await w.fill('#pass', passphrase); await w.fill('#pass2', `${passphrase}x`);
    await w.click('#unlock-btn');
    assert.match(await w.textContent('#unlock-msg'), /differ/);
    await w.fill('#pass', 'short'); await w.fill('#pass2', 'short');
    await w.click('#unlock-btn');
    assert.match(await w.textContent('#unlock-msg'), /8 characters/);
    assert.ok(!fs.existsSync(file), 'no keys file before a valid passphrase');
    await w.fill('#pass', passphrase); await w.fill('#pass2', passphrase);
    await w.click('#unlock-btn');
    step('keys panel opens by itself when no provider has a key');
    await w.waitForSelector('#keys:not(.hidden)');
    assert.deepEqual(await decrypt(file, passphrase), {});
    assert.deepEqual(await w.$$eval('.key-row', (rs) => rs.map((r) => r.dataset.ref)), ['alpha', 'beta']);

    step('save a key in the panel');
    await w.fill('.key-row[data-ref=alpha] input', key);
    await w.click('.key-row[data-ref=alpha] button[type=submit]');
    await w.waitForSelector('.key-row[data-ref=alpha][data-set=true]');
    assert.deepEqual(await decrypt(file, passphrase), { alpha: key });
    assert.match(await w.textContent('#keys-msg'), /Saved/);
    if (process.argv[2]) await w.screenshot({ path: process.argv[2] });
    assert.equal(await w.$eval('.key-row[data-ref=alpha] input', (i) => i.value), '', 'input cleared');
    const labels = await w.$$eval('#provider option', (os) => os.map((o) => o.textContent));
    assert.deepEqual(labels, ['Alpha', 'Beta (no key)', 'Local']);

    step('main never hands a key value back to the page');
    const listed = await w.evaluate(() => window.fs.keys.list());
    assert.ok(!JSON.stringify(listed).includes(key));
    assert.ok(!(await w.content()).includes(key));

    step('guards: unknown key name, bad value, second create');
    assert.match((await w.evaluate(() => window.fs.keys.set('nope', 'x'))).error, /no provider uses/);
    assert.match((await w.evaluate(() => window.fs.keys.set('beta', 'two words'))).error, /without spaces/);
    assert.match((await w.evaluate(() => window.fs.keys.create('another-passphrase'))).error, /already has a keys file/);
    assert.deepEqual(await decrypt(file, passphrase), { alpha: key });
    await app.close();

    step('no plaintext key anywhere on the stick');
    const leaks = filesUnder(stick).filter((f) => fs.readFileSync(f).includes(key));
    assert.deepEqual(leaks, []);
    assert.ok(!filesUnder(path.join(stick, 'secrets')).some((f) => f.includes('.tmp-')), 'no temp file left');

    // --- second run: a wrong passphrase must not be able to write ---
    app = await launch();
    w = await app.firstWindow();
    await w.waitForSelector('#unlock-btn');
    assert.equal(await w.textContent('#unlock-btn'), 'Unlock');
    assert.ok(await w.$eval('#pass2', (e) => e.classList.contains('hidden')));
    const before = fs.readFileSync(file);
    step('wrong passphrase: unlock fails and writes are refused');
    await w.fill('#pass', 'wrong-passphrase');
    await w.click('#unlock-btn');
    assert.match(await w.textContent('#unlock-msg'), /wrong passphrase/);
    assert.match((await w.evaluate(() => window.fs.keys.set('alpha', 'replaced'))).error, /unlock first/);
    assert.match((await w.evaluate(() => window.fs.keys.remove('alpha'))).error, /unlock first/);
    assert.ok(fs.readFileSync(file).equals(before), 'keys file untouched');

    step('right passphrase: the saved key is there, then remove it');
    await w.fill('#pass', passphrase);
    await w.click('#unlock-btn');
    await w.waitForSelector('#main:not(.hidden)');
    assert.ok(await w.$eval('#keys', (e) => e.classList.contains('hidden')), 'panel stays closed when a key exists');
    await w.click('#keys-btn');
    await w.waitForSelector('.key-row[data-ref=alpha][data-set=true]');
    await w.click('.key-row[data-ref=alpha] button:has-text("Remove")');
    await w.waitForSelector('.key-row[data-ref=alpha][data-set=false]');
    assert.deepEqual(await decrypt(file, passphrase), {});
    await app.close();
    app = null;
    report.ok = true;
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(stick, { recursive: true, force: true });
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
