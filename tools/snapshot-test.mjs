// Leave-no-trace check. Records every file under the host's user profile and temp
// dirs (path + mtime + size), then diffs a second run against the first.
// Usage: node tools/snapshot-test.mjs before   -> run FieldStick, use it, quit ->
//        node tools/snapshot-test.mjs after
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mode = process.argv[2];
const store = path.join(os.tmpdir(), 'fieldstick-snapshot.json');
const roots = [os.homedir(), os.tmpdir(), process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean);
const skip = [/[\\/]\.Trash/, /[\\/]Library[\\/](Caches[\\/]com\.apple|Metadata|Biome|Logs[\\/]DiagnosticReports)/, /[\\/]Dropbox[\\/]/, /[\\/]CloudStorage[\\/]/, /fieldstick-snapshot\.json$/];

function walk(dir, acc, depth = 0) {
  if (depth > 12 || skip.some((r) => r.test(dir))) return;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p, acc, depth + 1);
    else { try { const s = fs.statSync(p); acc[p] = `${s.mtimeMs}:${s.size}`; } catch {} }
  }
}

const snap = {}; for (const r of [...new Set(roots)]) walk(r, snap);
if (mode === 'before') { fs.writeFileSync(store, JSON.stringify(snap)); console.log(`Recorded ${Object.keys(snap).length} files.`); }
else if (mode === 'after') {
  const before = JSON.parse(fs.readFileSync(store, 'utf8'));
  const added = Object.keys(snap).filter((p) => !(p in before));
  const changed = Object.keys(snap).filter((p) => p in before && before[p] !== snap[p]);
  console.log(`Added (${added.length}):`); added.forEach((p) => console.log('  + ' + p));
  console.log(`Changed (${changed.length}):`); changed.forEach((p) => console.log('  ~ ' + p));
  console.log('\nExpect some noise from other apps. Look for anything named fieldstick, electron, claude, opencode, xterm.');
} else { console.error('usage: snapshot-test before|after'); process.exit(2); }
