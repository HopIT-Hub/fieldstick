// Host traces that app.setPath can't redirect. recordHostState() notes which candidate
// paths already exist before launch; cleanupHostTraces() removes only the ones that
// did not, so we never delete state that belongs to the host or to another app.
// Call recordHostState(app) before app.ready and before redirectElectronPaths() changes this
// process's XDG_* vars, and cleanupHostTraces() on app 'quit'. On Linux, launch.sh already points
// HOME/XDG at the stick, so the Linux candidates only matter for dev and direct launches.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let recorded = null; // { domain, created: [paths absent at launch] }

// macOS bundle id from our own Info.plist: CFBundleIdentifier of the packaged app,
// com.github.Electron in dev. Both live at Contents/Info.plist next to MacOS/<exe>.
function bundleId() {
  try {
    const info = path.resolve(path.dirname(process.execPath), '..', 'Info.plist');
    const id = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', info], { encoding: 'utf8' }).trim();
    if (/^[\w.-]+$/.test(id)) return id;
  } catch {}
  return 'com.github.Electron';
}

function candidates(app) {
  const home = os.homedir();
  // Dev Electron defaults to the generic name too; a packaged build never does.
  const names = app.isPackaged ? [app.getName()] : [...new Set([app.getName(), 'Electron'])];
  if (process.platform === 'darwin') {
    const id = bundleId();
    const lib = path.join(home, 'Library');
    return {
      domain: id,
      paths: [
        path.join(lib, 'Preferences', `${id}.plist`),
        path.join(lib, 'Saved Application State', `${id}.savedState`),
        path.join(lib, 'Caches', id),
        path.join(lib, 'HTTPStorages', id),
        path.join(lib, 'HTTPStorages', `${id}.binarycookies`),
        path.join(lib, 'WebKit', id),
        ...names.map((n) => path.join(lib, 'Application Support', n)),
        ...names.map((n) => path.join(lib, 'Caches', n)),
        ...names.map((n) => path.join(lib, 'Logs', n)),
      ],
    };
  }
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA, local = process.env.LOCALAPPDATA;
    return { domain: null, paths: [roaming, local].filter(Boolean).flatMap((d) => names.map((n) => path.join(d, n))) };
  }
  // Linux and other XDG systems. Shared dirs (~/.pki, caches) are removed only if new.
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const cache = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
  return {
    domain: null,
    paths: [
      ...names.map((n) => path.join(config, n)),
      ...names.map((n) => path.join(cache, n)),
      path.join(home, '.pki'),
      path.join(cache, 'fontconfig'),
      path.join(cache, 'mesa_shader_cache'),
      path.join(home, '.nv'),
    ],
  };
}

// StoreKit writes this into the app's defaults domain ~40 ms after process start,
// before any JS runs, so a plain existsSync() would always say "existed".
const STARTUP_KEYS = new Set(['SKPurchaseIntentUpdatesLastChecked']);

// True unless the plist is provably ours: born after this process started and holding
// only keys the OS writes at startup. cfprefsd rewrites the file (new inode) on every
// change, so birthtime alone can't tell a pre-existing domain apart. Fails safe: any
// doubt counts as "existed" and the domain is kept.
function prefsExisted(file) {
  if (!fs.existsSync(file)) return false;
  try {
    const started = Date.now() - process.uptime() * 1000;
    if (fs.statSync(file).birthtimeMs < started) return true;
    const keys = Object.keys(JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })));
    return !keys.every((k) => STARTUP_KEYS.has(k));
  } catch { return true; }
}

export function recordHostState(app) {
  const c = candidates(app);
  const domainExisted = c.domain ? prefsExisted(c.paths[0]) : true;
  const created = c.paths.filter((p, i) => (c.domain && i === 0 ? !domainExisted : !fs.existsSync(p)));
  recorded = { domain: domainExisted ? null : c.domain, created };
  return { domain: c.domain, domainExisted, absent: created.length };
}

export function cleanupHostTraces() {
  if (!recorded) return [];
  const removed = [];
  if (recorded.domain) {
    // Through cfprefsd first, so it drops its cached copy and doesn't write it back.
    try { execFileSync('/usr/bin/defaults', ['delete', recorded.domain], { stdio: 'ignore' }); } catch {}
  }
  for (const p of recorded.created) {
    if (!fs.existsSync(p)) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); removed.push(p); } catch {}
  }
  return removed;
}
