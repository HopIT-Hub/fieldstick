// Permission levels against the real opencode server and a stub model. Skipped when the binary is not staged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOpencodeAdapter } from '../src/harness/opencode.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plat = `${{ win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]}-${process.arch}`;
const bin = process.env.FIELDSTICK_OPENCODE ?? path.join(root, 'dev-stick', 'bin', plat, process.platform === 'win32' ? 'opencode.exe' : 'opencode');

test('levels decide which calls ask', { skip: !fs.existsSync(bin) && 'no opencode binary', timeout: 120000 }, async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-perm-oc-')));
  const work = path.join(tmp, 'ws'), out = path.join(tmp, 'outside');
  fs.mkdirSync(work); fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'a.txt'), 'hello\n');
  const CALLS = {
    readOut: ['read', { path: path.join(out, 'a.txt') }],
    grepOut: ['grep', { pattern: 'hello', path: out }],
    writeIn: ['write', { path: path.join(work, 'n.txt'), content: 'x' }],
    writeOut: ['write', { path: path.join(out, 'n.txt'), content: 'x' }],
    shell: ['shell', { command: 'echo hi' }],
    shell2: ['shell', { command: 'echo hi; echo more' }],
  };
  const text = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(''));
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const { messages = [], tools = [] } = JSON.parse(raw || '{}');
      const name = text(messages.findLast((m) => m.role === 'user')?.content).match(/call:(\w+)/)?.[1];
      const chunk = (delta, finish_reason = null) => ({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason }] });
      // The same call ID every time, like models that number their calls: an approval must not carry over.
      const chunks = !tools.length || !name || messages.at(-1).role === 'tool'
        ? [chunk({ role: 'assistant', content: 'ok' }), chunk({}, 'stop')]
        : [chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: CALLS[name][0], arguments: JSON.stringify(CALLS[name][1]) } }] }), chunk({}, 'tool_calls')];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let saved = [];
  const h = createOpencodeAdapter({ binLookup: () => bin, sessionEnv: (e) => ({ ...process.env, ...e }), runDir: path.join(tmp, 'run'), workDir: work, protectedDirs: [path.join(tmp, 'run')], saveRules: async (r) => { saved = r; } });
  t.after(async () => { await h.dispose(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const { id } = await h.startSession({ provider: { id: 'stub', name: 'Stub', format: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: ['m'] }, model: 'm', key: 'none' });
  // Runs one call; onAsk answers each card. Returns how many cards the user saw and the call's last status.
  async function run(name, onAsk = (ev) => h.approve(id, ev.permissionId)) {
    let asked = 0, status;
    await new Promise((resolve, reject) => {
      const off = h.onEvent((ev) => {
        if (ev.kind === 'tool') { status = ev.status; if (ev.status === 'asking') { asked++; Promise.resolve(onAsk(ev)).catch(reject); } }
        if (ev.kind === 'error') reject(new Error(ev.message));
        if (ev.kind === 'state' && ev.state === 'done') { off(); resolve(); }
      });
      h.sendPrompt(id, `call:${name}`).catch(reject);
    });
    return { asked, status };
  }
  const expect = async (level, counts) => {
    h.setLevel(level);
    for (const [name, asked] of Object.entries(counts)) assert.deepEqual(await run(name), { asked, status: 'done' }, `${level} ${name}`);
  };

  await expect('ask', { readOut: 1, grepOut: 1, writeIn: 1, writeOut: 1, shell: 1 }); // one card per call, also outside the workspace
  await expect('auto', { readOut: 0, grepOut: 0, writeIn: 0, writeOut: 1, shell: 1 });
  await expect('bypass', { readOut: 0, writeOut: 0, shell: 0 });

  h.setLevel('ask');
  fs.rmSync(path.join(out, 'n.txt'));
  assert.deepEqual(await run('writeOut', (ev) => h.deny(id, ev.permissionId)), { asked: 1, status: 'denied' });
  assert.ok(!fs.existsSync(path.join(out, 'n.txt')), 'denied write ran');
  // Raising the level answers a waiting card; stopping a turn leaves nothing for a later level change to answer.
  assert.deepEqual(await run('shell', () => h.setLevel('bypass')), { asked: 1, status: 'done' });
  h.setLevel('ask');
  assert.deepEqual(await run('shell', () => h.abort(id)), { asked: 1, status: 'denied' });
  h.setLevel('bypass');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.listSessions()[0].state, 'done');

  // Standing approvals: a folder for this chat, a command always; removing one brings the card back.
  h.setLevel('ask');
  const as = (scope) => (ev) => h.approve(id, ev.permissionId, scope);
  assert.deepEqual(await run('readOut', as('chat')), { asked: 1, status: 'done' });
  assert.equal((await run('readOut')).asked, 0);
  assert.equal((await run('grepOut')).asked, 0, 'searching the same folder');
  assert.equal((await run('writeOut')).asked, 1, 'a read approval must not allow changes');
  assert.equal((await run('shell', as('always'))).asked, 1);
  assert.equal((await run('shell')).asked, 0);
  assert.equal((await run('shell2')).asked, 1, 'only the exact command');
  assert.equal(saved.length, 1);
  for (const r of h.listRules()) await h.removeRule(r.id);
  assert.deepEqual(saved, []);
  assert.equal((await run('shell')).asked, 1);
  assert.equal((await run('readOut')).asked, 1);
});
