// Standing approvals (ADR 0023): what a grant covers, and what it must never cover.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { grantFor, covers } from '../src/grants.mjs';
import { openChatStore } from '../src/chats.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-grants-')));
const stickRoot = path.join(tmp, 'stick'), workDir = path.join(stickRoot, 'home', 'workspace'), data = path.join(tmp, 'data');
for (const d of [workDir, path.join(data, 'sub'), path.join(tmp, 'data-other')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(data, 'a.txt'), 'x');
const call = (toolName, input, action = toolName, resources = []) => grantFor({ toolName, input, action, resources }, { workDir, protectedDirs: [stickRoot, path.join(tmp, 'program')] });

test('a folder grant covers the folder and below, nothing beside or above', () => {
  const { grant } = call('read', { path: path.join(data, 'a.txt') });
  assert.deepEqual(grant, { kind: 'read', dir: data });
  assert.ok(covers(grant, call('read', { path: path.join(data, 'sub', 'b.txt') })));
  assert.ok(covers(grant, call('grep', { path: data, pattern: 'x' })));
  assert.ok(!covers(grant, call('read', { path: path.join(tmp, 'data-other', 'x') })));
  assert.ok(!covers(grant, call('read', { path: tmp })));
  assert.ok(!covers(grant, call('read', { path: `${data}/../x` })));
  assert.ok(!covers(grant, call('write', { path: path.join(data, 'a.txt') })), 'read must not allow changes');
  // opencode reports a path outside the folder although the input looks fine
  assert.ok(!covers(grant, call('read', { path: path.join(data, 'a.txt') }, 'external_directory', [`${tmp}/*`])));
  const edit = call('write', { path: path.join(data, 'n.txt') }).grant;
  assert.ok(covers(edit, call('edit', { path: path.join(data, 'sub', 'z') })) && covers(edit, call('read', { path: path.join(data, 'a.txt') })));
});

test('a link inside an allowed folder does not lead out', { skip: process.platform === 'win32' }, () => {
  fs.symlinkSync(path.join(tmp, 'data-other'), path.join(data, 'link'));
  assert.ok(!covers({ kind: 'edit', dir: data }, call('write', { path: path.join(data, 'link', 'new.txt') })));
});

test('FieldStick\'s own files never match, the workspace does', () => {
  for (const p of ['home/settings.json', 'config/providers.json', 'app/x', 'secrets/keys.age', 'home/chats/rules.age']) {
    assert.equal(call('write', { path: path.join(stickRoot, p) }), null, p);
    assert.equal(call('read', { path: path.join(stickRoot, p) }), null, p);
  }
  assert.equal(call('write', { path: path.join(tmp, 'program', 'resources', 'app.asar') }), null);
  assert.deepEqual(call('write', { path: 'notes/a.txt' }).grant, { kind: 'edit', dir: workDir });
  assert.equal(call('write', { path: '../settings.json' }), null);
});

test('commands match exactly, pages by site, unclear calls not at all', () => {
  const sh = call('shell', { command: 'git status' }).grant;
  assert.ok(covers(sh, call('shell', { command: 'git status', timeout: 5 })));
  for (const input of [{ command: 'git status; rm -rf x' }, { command: 'git status', workdir: '/etc' }]) assert.ok(!covers(sh, call('shell', input)));
  const web = call('webfetch', { url: 'https://example.com/a' }).grant;
  assert.ok(covers(web, call('webfetch', { url: 'https://example.com/b' })));
  for (const url of ['https://example.com.evil.test/', 'http://example.com/', 'https://example.com@evil.test/']) assert.ok(!covers(web, call('webfetch', { url })), url);
  for (const c of [call('read'), call('glob', { pattern: '../**' }), call('glob', { pattern: '/etc/*' }), call('webfetch', { url: 'file:///etc' }), call('skill', { name: 'x' }), call('new_tool', {})]) assert.equal(c, null);
});

test('Windows paths: drive letters, case and slashes', () => {
  const P = path.win32, where = { workDir: 'D:\\home\\workspace', protectedDirs: ['D:\\', '\\\\JRX\\FieldStick\\'], P };
  const c = (toolName, p) => grantFor({ toolName, input: { path: p }, action: 'external_directory', resources: [] }, where);
  const rule = { kind: 'read', dir: 'C:\\RBSQL' };
  assert.ok(covers(rule, c('read', 'c:/rbsql/Logs/a.log'), P));
  for (const p of ['C:/RBSQL2/a', 'C:/', 'E:/RBSQL/a', '\\\\srv\\RBSQL\\a']) assert.ok(!covers(rule, c('read', p), P), p);
  assert.equal(c('write', 'd:/home/settings.json'), null);
  assert.equal(c('write', '\\\\jrx\\fieldstick\\home\\settings.json'), null);
});

test('always rules are kept per computer', async () => {
  const opts = { dir: path.join(tmp, 'chats'), keyFile: path.join(tmp, 'k.age'), passphrase: 'test-passphrase' };
  const rules = [{ id: '1', kind: 'read', dir: '/x' }];
  await (await openChatStore(opts)).saveRules(rules);
  assert.deepEqual(await (await openChatStore(opts)).rules(), rules);
  const real = os.hostname;
  os.hostname = () => 'another-computer';
  try { assert.deepEqual(await (await openChatStore(opts)).rules(), []); } finally { os.hostname = real; }
});
