// Saved-chat store (ADR 0021): encryption, recovery after a crash, and what must never be lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openChatStore, writeRunMeta } from '../src/chats.mjs';

const passphrase = `test-${randomUUID()}`;
function stick() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-chats-'));
  const run = path.join(root, 'run');
  fs.mkdirSync(run);
  return { root, run, opts: { dir: path.join(root, 'chats'), keyFile: path.join(root, 'secrets', 'chats.age'), passphrase } };
}
function runDir(run, id, text = 'PLAINTEXT-MARK') {
  const dir = path.join(run, `opencode-${id}`);
  fs.mkdirSync(path.join(dir, 'data', 'opencode', 'shell'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'opencode', 'opencode.db'), text);
  fs.writeFileSync(path.join(dir, 'data', 'opencode', 'shell', 'out'), 'shell output');
  return dir;
}
const M = { providerId: 'p', model: 'a/b', title: 'SECRET-TITLE', ocSession: 'ses_1', used: true };
const db = (dir) => fs.readFileSync(path.join(dir, 'data', 'opencode', 'opencode.db'), 'utf8');

test('save, reopen the store, restore, remove; nothing readable on disk', async () => {
  const { root, run, opts } = stick();
  const id = randomUUID();
  await (await openChatStore(opts)).save({ ...M, id }, runDir(run, id));
  for (const f of fs.readdirSync(opts.dir)) assert.doesNotMatch(fs.readFileSync(path.join(opts.dir, f), 'latin1'), /PLAINTEXT-MARK|SECRET-TITLE/);
  const store = await openChatStore(opts);
  const [m] = await store.list();
  assert.deepEqual([m.id, m.providerId, m.model, m.title, m.ocSession], [id, 'p', 'a/b', 'SECRET-TITLE', 'ses_1']);
  const back = path.join(root, 'back');
  await store.restore(id, back);
  assert.equal(db(back), 'PLAINTEXT-MARK');
  assert.equal(fs.readFileSync(path.join(back, 'data', 'opencode', 'shell', 'out'), 'utf8'), 'shell output');
  await assert.rejects(openChatStore({ ...opts, passphrase: 'wrong-passphrase' }));
  store.remove(id);
  assert.deepEqual(fs.readdirSync(opts.dir), []);
  assert.throws(() => store.remove('../../x'), /bad chat id/);
});

test('recover: crashed and old-format chats are saved, then the plaintext goes', async () => {
  const { run, opts } = stick();
  const store = await openChatStore(opts);
  const [crashed, old, unused, live, half, broken] = Array.from({ length: 6 }, () => randomUUID());
  writeRunMeta(runDir(run, crashed), M);
  fs.writeFileSync(path.join(runDir(run, old), `opencode-${old}.json`), JSON.stringify({ model: 'kimi-code/k3/x' }));
  writeRunMeta(runDir(run, unused), { ...M, used: false });
  runDir(run, live);
  await store.save({ ...M, id: half }, runDir(run, half, 'GOOD'));
  runDir(run, half, 'TORN'); // no chat.json: died while reopening
  runDir(run, broken); // nothing says which provider: must be kept, not deleted
  const failed = await store.recover(run, (id) => id === live);
  assert.equal(failed.length, 1);
  assert.match(failed[0], new RegExp(broken));
  assert.deepEqual(fs.readdirSync(run).sort(), [`opencode-${live}`, `opencode-${broken}`].sort());
  const by = Object.fromEntries((await store.list()).map((m) => [m.id, m]));
  assert.deepEqual(Object.keys(by).sort(), [crashed, old, half].sort());
  assert.deepEqual([by[old].providerId, by[old].model], ['kimi-code', 'k3/x']);
  const back = path.join(run, 'back');
  await store.restore(half, back);
  assert.equal(db(back), 'GOOD', 'a half-restored copy replaced the saved chat');
});
