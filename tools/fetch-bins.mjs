#!/usr/bin/env node
// Download the pinned runtime binaries onto a stick (versions, URLs and SHA-256 in tools/bins.lock.json).
//
//   node tools/fetch-bins.mjs --stick <dir> [--targets mac-arm64,win-x64,...|--all] [--cache <dir>] [--keep-cache]
//
// Writes <stick>/bin/<os-arch>/opencode(.exe) per target and <stick>/bin/fonts/JetBrainsMono/ once.
// Every archive is checked against its pinned SHA-256 before anything is extracted; a mismatch aborts.
// Re-runs skip what a marker file (.fetch-bins.json) says is already installed at the pinned version.
// Archives are read in memory with Node built-ins (zlib); nothing outside the stick and the cache is written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { platformKey } from '../src/stickroot.mjs';

const LOCK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bins.lock.json');
const MARKER = '.fetch-bins.json';

function parseArgs(argv) {
  const a = { cache: path.join(os.tmpdir(), 'fieldstick-fetch-bins'), keepCache: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--stick') a.stick = argv[++i];
    else if (k === '--targets') a.targets = argv[++i]?.split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--all') a.all = true;
    else if (k === '--cache') a.cache = argv[++i];
    else if (k === '--keep-cache') a.keepCache = true;
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!a.stick) throw new Error('usage: fetch-bins.mjs --stick <dir> [--targets a,b|--all] [--cache <dir>] [--keep-cache]');
  return a;
}

const sha256File = async (file) => {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
};

// Download `pin.url` into the cache and return its path, only if size and SHA-256 match the pin.
async function fetchPinned(pin, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, path.basename(new URL(pin.url).pathname));
  if (fs.existsSync(file) && (await sha256File(file)) === pin.sha256) {
    console.log(`  cached   ${path.basename(file)}`);
    return file;
  }
  console.log(`  download ${pin.url} (${(pin.size / 1e6).toFixed(1)} MB)`);
  const res = await fetch(pin.url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${pin.url}`);
  const tmp = `${file}.part`;
  const h = crypto.createHash('sha256');
  let size = 0;
  await pipeline(Readable.fromWeb(res.body), async function* (src) {
    for await (const chunk of src) { h.update(chunk); size += chunk.length; yield chunk; }
  }, fs.createWriteStream(tmp));
  const got = h.digest('hex');
  if (got !== pin.sha256 || size !== pin.size) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`checksum mismatch for ${pin.url}\n  expected ${pin.sha256} (${pin.size} bytes)\n  got      ${got} (${size} bytes)\nRefusing to install.`);
  }
  fs.renameSync(tmp, file);
  return file;
}

// Return Map<memberPath, Buffer> of the regular files in a zip whose path passes `want`.
function readZip(buf, want) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error('zip: zip64 archives are not supported');
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/') || !want(name)) continue;
    if ([csize, usize, local].includes(0xffffffff)) throw new Error(`zip: zip64 entry ${name} not supported`);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip: bad local header for ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: usize || undefined });
    else throw new Error(`zip: compression method ${method} for ${name} not supported`);
    if (data.length !== usize) throw new Error(`zip: size mismatch for ${name}`);
    out.set(name, data);
  }
  return out;
}

// Same for a .tar.gz (ustar, GNU long names, pax `path`). Only regular files are returned.
function readTarGz(gz, want) {
  const buf = zlib.gunzipSync(gz);
  const out = new Map();
  const cstr = (b) => { const z = b.indexOf(0); return b.toString('utf8', 0, z < 0 ? b.length : z); };
  let p = 0;
  let longName = null;
  while (p + 512 <= buf.length) {
    const h = buf.subarray(p, p + 512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(cstr(h.subarray(124, 136)).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    let name = cstr(h.subarray(0, 100));
    const prefix = h.toString('latin1', 257, 262) === 'ustar' ? cstr(h.subarray(345, 500)) : '';
    if (prefix) name = `${prefix}/${name}`;
    const body = buf.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = cstr(body); continue; }
    if (type === 'x') {
      const m = body.toString('utf8').match(/^\d+ path=(.*)$/m);
      if (m) longName = m[1];
      continue;
    }
    if (longName) { name = longName; longName = null; }
    if ((type === '0' || type === '7') && want(name)) out.set(name, Buffer.from(body));
  }
  return out;
}

function readArchive(file, want) {
  const buf = fs.readFileSync(file);
  if (file.endsWith('.zip')) return readZip(buf, want);
  if (file.endsWith('.tar.gz') || file.endsWith('.tgz')) return readTarGz(buf, want);
  throw new Error(`unsupported archive type: ${file}`);
}

// Write atomically: temp file in the same directory, then rename.
function writeFile(dest, data, mode) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, dest);
}

const readMarker = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch { return {}; }
};
const writeMarker = (dir, m) => writeFile(path.join(dir, MARKER), `${JSON.stringify(m, null, 2)}\n`, 0o644);

// True when the marker says this exact archive was installed and every recorded file is still there at its size.
const isInstalled = (dir, rec, pin) =>
  rec?.sha256 === pin.sha256 &&
  Object.entries(rec.files ?? {}).every(([f, size]) => fs.statSync(path.join(dir, f), { throwIfNoEntry: false })?.size === size);

async function installOpencode(lock, target, stick, args) {
  const pin = lock.opencode.targets[target];
  const dir = path.join(stick, 'bin', target);
  const exe = target.startsWith('win-') ? 'opencode.exe' : 'opencode';
  const marker = readMarker(dir);
  if (isInstalled(dir, marker.opencode, pin)) return console.log(`  skip     opencode ${lock.opencode.version} (installed)`);
  const archive = await fetchPinned(pin, args.cache);
  const files = readArchive(archive, (n) => path.posix.basename(n) === exe);
  if (files.size !== 1) throw new Error(`${path.basename(archive)}: expected exactly one ${exe}, found ${files.size}`);
  const data = [...files.values()][0];
  writeFile(path.join(dir, exe), data, target.startsWith('win-') ? 0o644 : 0o755);
  marker.opencode = { version: lock.opencode.version, url: pin.url, sha256: pin.sha256, files: { [exe]: data.length } };
  writeMarker(dir, marker);
  if (!args.keepCache) fs.rmSync(archive, { force: true });
  console.log(`  ok       ${path.join(dir, exe)}`);
}

async function installFont(lock, stick, args) {
  const pin = lock.font;
  const dir = path.join(stick, 'bin', pin.dest);
  const marker = readMarker(dir);
  if (isInstalled(dir, marker.font, pin)) return console.log(`  skip     ${pin.name} ${pin.version} (installed)`);
  const archive = await fetchPinned(pin, args.cache);
  const files = readArchive(archive, (n) => pin.members.includes(n));
  const missing = pin.members.filter((m) => !files.has(m));
  if (missing.length) throw new Error(`${path.basename(archive)}: missing ${missing.join(', ')}`);
  const sizes = {};
  for (const [member, data] of files) {
    const name = path.posix.basename(member);
    writeFile(path.join(dir, name), data, 0o644);
    sizes[name] = data.length;
  }
  marker.font = { version: pin.version, url: pin.url, sha256: pin.sha256, files: sizes };
  writeMarker(dir, marker);
  if (!args.keepCache) fs.rmSync(archive, { force: true });
  console.log(`  ok       ${dir}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  const known = Object.keys(lock.opencode.targets);
  const targets = args.all ? known : args.targets ?? [platformKey()];
  const bad = targets.filter((t) => !known.includes(t));
  if (bad.length) throw new Error(`unknown target(s): ${bad.join(', ')} (known: ${known.join(', ')})`);
  const stick = path.resolve(args.stick);
  for (const t of targets) {
    console.log(`[${t}]`);
    await installOpencode(lock, t, stick, args);
  }
  console.log('[fonts]');
  await installFont(lock, stick, args);
}

main().catch((err) => {
  console.error(`fetch-bins: ${err.message}`);
  process.exit(1);
});
