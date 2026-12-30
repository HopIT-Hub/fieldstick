// Saved chats (ADR 0021): home/chats/<id>.meta.age (title, provider, model) and <id>.data.age (opencode's
// session database), encrypted to a key that itself sits passphrase-encrypted in secrets/chats.age.
// Rule for every caller: plaintext in home/run/ is deleted only after its encrypted copy is on the stick.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { unlock, save } from './secrets.mjs';

const ID = /^[0-9a-f-]{36}$/;
const SKIP = new Set(['log', 'repos', 'opencode.db-shm']); // rebuilt by opencode
const RUN_PREFIX = 'opencode-';

function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

const dataDir = (runDir) => path.join(runDir, 'data', 'opencode');

export function writeRunMeta(runDir, meta) {
  writeAtomic(path.join(runDir, 'chat.json'), JSON.stringify({ ...meta, pid: process.pid, host: os.hostname() }));
}

// What a leftover run dir says about its chat. Dirs from before ADR 0021 only have the opencode config.
function readRunMeta(runDir, id) {
  try { return JSON.parse(fs.readFileSync(path.join(runDir, 'chat.json'), 'utf8')); } catch { /* older dir */ }
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(runDir, `${RUN_PREFIX}${id}.json`), 'utf8'));
    const [providerId, ...model] = cfg.model.split('/');
    return { providerId, model: model.join('/'), title: 'Recovered chat', used: true };
  } catch { return null; }
}

function inUse({ pid, host }) {
  if (!pid || host !== os.hostname() || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

export async function openChatStore({ dir, keyFile, passphrase }) {
  const { Encrypter, Decrypter, generateIdentity, identityToRecipient } = await import('age-encryption');
  let identity;
  if (fs.existsSync(keyFile)) ({ identity } = await unlock(keyFile, passphrase));
  else { identity = await generateIdentity(); await save(keyFile, { identity }, passphrase); }
  const recipient = await identityToRecipient(identity);
  fs.mkdirSync(dir, { recursive: true });
  const file = (id, kind) => { if (!ID.test(id)) throw new Error('bad chat id'); return path.join(dir, `${id}.${kind}.age`); };
  const encrypt = async (data) => { const e = new Encrypter(); e.addRecipient(recipient); return e.encrypt(data); };
  const decrypt = async (f, format) => { const d = new Decrypter(); d.addIdentity(identity); return d.decrypt(fs.readFileSync(f), format); };

  const rulesFile = path.join(dir, 'rules.age');
  const allRules = async () => (fs.existsSync(rulesFile) ? JSON.parse(await decrypt(rulesFile, 'text')) : {});

  const store = {
    // Encrypts a stopped chat's files. Data first: a meta file always has its data.
    async save(meta, runDir) {
      const base = dataDir(runDir);
      const files = {};
      for (const top of fs.readdirSync(base)) {
        if (SKIP.has(top) || top.startsWith('._')) continue;
        const p = path.join(base, top);
        const all = fs.statSync(p).isDirectory()
          ? fs.readdirSync(p, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [p];
        for (const f of all) files[path.relative(base, f).split(path.sep).join('/')] = fs.readFileSync(f).toString('base64');
      }
      if (!files['opencode.db']) throw new Error('no session database to save');
      const { id, providerId, model, title, ocSession } = meta;
      writeAtomic(file(id, 'data'), await encrypt(gzipSync(JSON.stringify({ files }))));
      writeAtomic(file(id, 'meta'), await encrypt(JSON.stringify({ id, providerId, model, title, ocSession, updated: meta.updated ?? Date.now() })));
    },

    // "Always allow" rules, per computer: a path or command on one customer's machine says nothing about the next.
    // Encrypted like the chats, because commands can hold secrets.
    async rules() { return (await allRules())[os.hostname()] ?? []; },
    async saveRules(rules) {
      const all = { ...(await allRules()), [os.hostname()]: rules };
      writeAtomic(rulesFile, await encrypt(JSON.stringify(all)));
    },

    async meta(id) { return JSON.parse(await decrypt(file(id, 'meta'), 'text')); },

    async list() { // oldest first
      const out = [];
      for (const f of fs.readdirSync(dir)) {
        const id = f.match(/^([0-9a-f-]{36})\.meta\.age$/)?.[1];
        if (!id) continue;
        try { out.push(await store.meta(id)); } catch { out.push({ id, title: 'Unreadable chat', broken: true, updated: 0 }); }
      }
      return out.sort((a, b) => a.updated - b.updated);
    },

    // Puts the files back for opencode; the encrypted copy stays until the next save replaces it.
    async restore(id, runDir) {
      const { files } = JSON.parse(gunzipSync(await decrypt(file(id, 'data'))).toString('utf8'));
      const base = path.resolve(dataDir(runDir));
      for (const [rel, b64] of Object.entries(files)) {
        const p = path.resolve(base, rel);
        if (!p.startsWith(base + path.sep)) throw new Error('bad path in saved chat');
        fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
        fs.writeFileSync(p, Buffer.from(b64, 'base64'), { mode: 0o600 });
      }
    },

    remove(id) { for (const k of ['meta', 'data']) fs.rmSync(file(id, k), { force: true }); },

    // After a crash or a pulled stick, chats are still in run/. Encrypt them, then delete the plaintext.
    async recover(runRoot, isLive = () => false) {
      const failed = [];
      for (const name of fs.readdirSync(runRoot)) {
        const id = name.startsWith(RUN_PREFIX) ? name.slice(RUN_PREFIX.length) : '';
        const runDir = path.join(runRoot, name);
        if (!ID.test(id) || isLive(id) || !fs.statSync(runDir).isDirectory()) continue;
        const db = path.join(dataDir(runDir), 'opencode.db');
        const meta = readRunMeta(runDir, id);
        if (meta && inUse(meta)) continue; // another FieldStick window has it open
        // No chat.json but a saved copy: the app died while reopening it. The files here may be half restored.
        const halfOpened = !fs.existsSync(path.join(runDir, 'chat.json')) && fs.existsSync(file(id, 'meta'));
        try {
          if (!halfOpened && fs.existsSync(db) && meta?.used !== false) {
            if (!meta) throw new Error('no chat details');
            await store.save({ ...meta, id, updated: fs.statSync(db).mtimeMs }, runDir);
          }
          fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 5 });
        } catch (err) { failed.push(`${id}: ${err.message}`); }
      }
      return failed;
    },
  };
  return store;
}
