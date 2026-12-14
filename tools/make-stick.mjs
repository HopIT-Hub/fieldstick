#!/usr/bin/env node
// Assemble a FieldStick USB stick (ADR 0006 layout). Node 22 built-ins only.
//
//   node tools/make-stick.mjs --stick <mountpoint> --artifacts <dir> [--bins <dir>]
//
// --artifacts: CI artifacts or electron-builder output. Zips are extracted (recursively) and every
//   packaged build found is installed to app/<os-arch>/. The OS and arch come from the executable's
//   header (Mach-O / PE / ELF), not from file names. Recognised shapes: *.app (mac), a dir with
//   resources/ + *.exe (win-unpacked), a dir with resources/ + chrome-sandbox (linux-unpacked).
//   A universal mac build is installed to every arch it contains.
// --bins: a dir of <os-arch>/ subdirs; each replaces bin/<os-arch>/ on the stick.
//
// Re-runnable: only the app/<os-arch>/ and bin/<os-arch>/ being installed are replaced.
// config/providers.json, secrets/, home/ and models/ are never overwritten.
// Refuses any source that contains *.age, keys*.json or a secrets/ directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (...a) => console.log('[make-stick]', ...a);
const die = (m) => { console.error(`[make-stick] error: ${m}`); process.exit(1); };

const { values: opt } = parseArgs({ options: {
  stick: { type: 'string' }, artifacts: { type: 'string' }, bins: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} });
if (opt.help || !opt.stick) {
  console.log('usage: node tools/make-stick.mjs --stick <mountpoint> [--artifacts <dir>] [--bins <dir>]');
  process.exit(opt.help ? 0 : 1);
}
const stick = path.resolve(opt.stick);
if (!fs.statSync(stick, { throwIfNoEntry: false })?.isDirectory()) die(`--stick ${stick} is not an existing directory (is the stick mounted?)`);
if (fs.statSync(stick).dev === fs.statSync(path.dirname(stick)).dev) log(`warning: ${stick} is not a mount point; writing there anyway`);

// --- Secret guard ---------------------------------------------------------------------------
const FORBIDDEN_FILE = /(\.age$|^keys.*\.json$|^\.env)/i;
function assertNoSecrets(src) {
  const bad = [];
  const walk = (p) => {
    const st = fs.lstatSync(p);
    const base = path.basename(p);
    if (st.isDirectory()) {
      if (base.toLowerCase() === 'secrets') return bad.push(p);
      for (const e of fs.readdirSync(p)) walk(path.join(p, e));
    } else if (FORBIDDEN_FILE.test(base)) bad.push(p);
  };
  walk(src);
  if (bad.length) die(`refusing to copy secrets:\n  ${bad.join('\n  ')}`);
}

// Copy a tree, keeping symlinks as symlinks. Timestamps are not copied: Electron ships files
// dated exactly 1980-01-01T00:00Z, and macOS's exFAT driver rejects that time with EINVAL
// (so `ditto` or `cp -p` onto the stick report errors, although the contents arrive intact).
function copyTree(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
}

// --- Executable header -> os-arch keys -------------------------------------------------------
function readHead(file, n = 4096) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(n); const got = fs.readSync(fd, b, 0, n, 0); return b.subarray(0, got); }
  finally { fs.closeSync(fd); }
}
const MACHO_CPU = { 0x0100000c: 'arm64', 0x01000007: 'x64' };
function machoArchs(file) {
  const b = readHead(file);
  const magicBE = b.readUInt32BE(0);
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) { // fat (universal)
    const n = b.readUInt32BE(4), step = magicBE === 0xcafebabe ? 20 : 32;
    return [...Array(n).keys()].map((i) => MACHO_CPU[b.readUInt32BE(8 + i * step)]).filter(Boolean);
  }
  if (b.readUInt32LE(0) === 0xfeedfacf) return [MACHO_CPU[b.readUInt32LE(4)]].filter(Boolean);
  return [];
}
function peArch(file) {
  const b = readHead(file);
  if (b.toString('latin1', 0, 2) !== 'MZ') return null;
  const pe = b.readUInt32LE(0x3c);
  if (pe + 6 > b.length || b.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
  return { 0x8664: 'x64', 0xaa64: 'arm64' }[b.readUInt16LE(pe + 4)] ?? null;
}
function elfArch(file) {
  const b = readHead(file, 64);
  if (b.length < 20 || b.readUInt32BE(0) !== 0x7f454c46) return null;
  return { 62: 'x64', 183: 'arm64' }[b.readUInt16LE(18)] ?? null;
}

const EXPECTED = { mac: 'FieldStick.app', win: 'FieldStick.exe', linux: 'fieldstick' };

// --- Find packaged builds --------------------------------------------------------------------
// Returns [{ kind: 'mac'|'win'|'linux', src, keys: ['mac-arm64', ...] }]
function classify(dir) {
  const has = (n) => fs.existsSync(path.join(dir, n));
  if (dir.endsWith('.app') && has('Contents/Info.plist')) {
    const macos = path.join(dir, 'Contents', 'MacOS');
    const exe = fs.readdirSync(macos).map((f) => path.join(macos, f)).find((f) => fs.statSync(f).isFile());
    const archs = exe ? machoArchs(exe) : [];
    return { kind: 'mac', src: dir, keys: archs.map((a) => `mac-${a}`), exe };
  }
  if (!has('resources')) return null;
  const files = fs.readdirSync(dir);
  const exe = files.find((f) => /\.exe$/i.test(f) && !/^uninstall/i.test(f));
  if (exe) { const a = peArch(path.join(dir, exe)); return a && { kind: 'win', src: dir, keys: [`win-${a}`], exe }; }
  if (has('chrome-sandbox')) {
    // Prefer the launcher's entry name; other ELFs (chrome_crashpad_handler, ...) only give the arch.
    const elf = [EXPECTED.linux, ...files].map((f) => path.join(dir, f))
      .find((f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() && !/\.(so|bin|pak|dat)$|^chrome-sandbox$/.test(path.basename(f)) && elfArch(f));
    return elf && { kind: 'linux', src: dir, keys: [`linux-${elfArch(elf)}`], exe: path.basename(elf) };
  }
  return null;
}

function unzip(zip, out) {
  fs.mkdirSync(out, { recursive: true });
  // ditto keeps the symlinks inside a .app's frameworks; unzip (Info-ZIP) does too on Linux.
  if (process.platform === 'darwin') execFileSync('ditto', ['-x', '-k', zip, out], { stdio: 'inherit' });
  else if (process.platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', out], { stdio: 'inherit' });
  else execFileSync('unzip', ['-q', zip, '-d', out], { stdio: 'inherit' });
}

function findBuilds(root, staging) {
  const found = [];
  let n = 0;
  const walk = (p) => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) return;
    if (st.isFile() && /\.zip$/i.test(p)) { const out = path.join(staging, String(n++)); unzip(p, out); return walk(out); }
    if (st.isFile() && /\.(tar\.gz|tgz)$/i.test(p)) { // Linux CI artifact: tar keeps the exec bits
      const out = path.join(staging, String(n++));
      fs.mkdirSync(out, { recursive: true });
      execFileSync('tar', ['-xzf', p, '-C', out], { stdio: 'inherit' });
      return walk(out);
    }
    if (!st.isDirectory()) return;
    const c = classify(p);
    if (c) return found.push(c);
    for (const e of fs.readdirSync(p)) walk(path.join(p, e));
  };
  walk(root);
  return found;
}

// --- Assemble --------------------------------------------------------------------------------

// Collect every source first and check all of them for secrets before touching the stick.
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'make-stick-'));
process.on('exit', () => fs.rmSync(staging, { recursive: true, force: true }));
const byKey = new Map();
if (opt.artifacts) {
  for (const b of findBuilds(path.resolve(opt.artifacts), staging)) {
    if (!b.keys.length) { log(`warning: unknown arch, skipped ${b.src}`); continue; }
    // Only verified path for a mac build: assembled on macOS (symlinks onto exFAT via the macOS driver).
    if (b.kind === 'mac' && process.platform !== 'darwin') { log(`warning: mac builds must be assembled on macOS, skipped ${b.src}`); continue; }
    b.zipped = b.src.startsWith(staging);
    for (const k of b.keys) {
      const prev = byKey.get(k);
      if (prev && prev.zipped === b.zipped) die(`two builds for ${k}:\n  ${prev.src}\n  ${b.src}`);
      if (prev && !prev.zipped) { log(`${k}: using unpacked ${prev.src}, ignoring zipped copy`); continue; }
      if (prev) log(`${k}: using unpacked ${b.src}, ignoring zipped copy`);
      byKey.set(k, b);
    }
  }
  if (!byKey.size) log(`warning: no packaged builds found in ${opt.artifacts}`);
}
const bins = opt.bins ? fs.readdirSync(path.resolve(opt.bins)).map((k) => path.join(path.resolve(opt.bins), k)).filter((p) => fs.statSync(p).isDirectory()) : [];
for (const src of [...new Set([...byKey.values()].map((b) => b.src)), ...bins]) assertNoSecrets(src);

// 1. Launchers at the root.
for (const f of fs.readdirSync(path.join(repo, 'launchers'))) {
  const dst = path.join(stick, f);
  fs.copyFileSync(path.join(repo, 'launchers', f), dst);
  try { fs.chmodSync(dst, 0o755); } catch { /* exFAT/FAT: no mode bits */ }
}
log('launchers ->', stick);

// 2. Packaged builds: each replaces its whole app/<os-arch>/.
for (const [k, b] of byKey) {
  const dstDir = path.join(stick, 'app', k);
  fs.rmSync(dstDir, { recursive: true, force: true });
  copyTree(b.src, b.kind === 'mac' ? path.join(dstDir, path.basename(b.src)) : dstDir);
  const name = b.kind === 'mac' ? path.basename(b.src) : b.exe;
  if (name !== EXPECTED[b.kind]) log(`warning: ${k} entry is "${name}"; the launcher expects "${EXPECTED[b.kind]}"`);
  log(`${b.kind} build -> app/${k}/  (from ${b.src})`);
}

// 3. Agent binaries: each <os-arch>/ replaces bin/<os-arch>/.
for (const src of bins) {
  copyTree(src, path.join(stick, 'bin', path.basename(src)));
  log(`bin -> bin/${path.basename(src)}/`);
}

// 4. Config, empty state dirs. Never overwrite what the user already has.
for (const d of ['config', 'secrets', 'home', 'models']) fs.mkdirSync(path.join(stick, d), { recursive: true });
const providers = path.join(stick, 'config', 'providers.json');
if (!fs.existsSync(providers)) {
  fs.copyFileSync(path.join(repo, 'config', 'providers.example.json'), providers);
  log('config/providers.json written from providers.example.json');
} else log('config/providers.json exists; left as is');
// 5. macOS writes ._ AppleDouble sidecars onto exFAT; merge them back so the stick stays clean on Windows/Linux.
if (process.platform === 'darwin') { try { execFileSync('dot_clean', ['-m', stick], { stdio: 'ignore' }); } catch { log('warning: dot_clean failed; ._ files may remain'); } }
// dot_clean leaves the ._ files that hold macOS-added attributes (com.apple.provenance, com.apple.macl) on
// directories. They are not part of the code signature; remove them so Windows and Linux see a clean app/.
const appleDouble = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  const p = path.join(dir, e.name);
  if (e.name.startsWith('._') && e.isFile()) fs.rmSync(p); else if (e.isDirectory() && !e.isSymbolicLink()) appleDouble(p);
} };
for (const d of ['app', 'bin']) if (fs.existsSync(path.join(stick, d))) appleDouble(path.join(stick, d));
log('done. Launch FieldStick from the stick to set a passphrase and add API keys (Keys button).');
