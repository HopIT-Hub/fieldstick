// Permission policy (ADR 0020).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allows, loadLevel, saveLevel } from '../src/permissions.mjs';

const ok = (level, action, resources, toolName = action) => allows(level, { action, resources, toolName });

test('ask and unknown levels never allow; bypass always does', () => {
  for (const a of ['read', 'edit', 'shell', 'external_directory']) {
    assert.equal(ok('ask', a, ['x']), false);
    assert.equal(ok('nonsense', a, ['x']), false);
    assert.equal(ok('bypass', a, ['x']), true);
  }
});

test('auto looks anywhere, edits only the workspace, asks for the rest', () => {
  assert.ok(ok('auto', 'read', ['/etc/hosts']));
  assert.ok(ok('auto', 'external_directory', ['/etc/*'], 'grep'));
  assert.ok(ok('auto', 'edit', ['src/a.txt'], 'write'));
  for (const p of ['/etc/hosts', '../x', 'a/../../x', 'a\\..\\..\\x', 'C:\\x', 'C:x', '\\\\srv\\x', '']) assert.equal(ok('auto', 'edit', [p]), false, p);
  assert.equal(ok('auto', 'edit', ['a.txt', '/etc/hosts']), false);
  assert.equal(ok('auto', 'edit', []), false);
  for (const t of ['write', 'edit', 'shell', 'external_directory']) assert.equal(ok('auto', 'external_directory', ['/etc/*'], t), false, t);
  for (const a of ['shell', 'webfetch', 'websearch', 'some_new_action']) assert.equal(ok('auto', a, ['x']), false, a);
});

test('bypass is never saved or loaded; bad settings fall back to ask', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-perm-')), 'home', 'settings.json');
  assert.equal(loadLevel(f), 'ask');
  saveLevel(f, 'auto'); assert.equal(loadLevel(f), 'auto');
  saveLevel(f, 'bypass'); assert.equal(loadLevel(f), 'auto');
  fs.writeFileSync(f, '{"permissionLevel":"bypass"}'); assert.equal(loadLevel(f), 'ask');
  fs.writeFileSync(f, 'broken'); assert.equal(loadLevel(f), 'ask');
});
