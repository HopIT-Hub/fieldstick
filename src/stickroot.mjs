// Resolve the stick root and redirect every path Electron would write on the host.
// Must run before app.ready.
import path from 'node:path';
import fs from 'node:fs';

export function resolveStickRoot(app) {
  // Launchers set FIELDSTICK_ROOT. Fallback for a packaged build: the stick root above app/<os-arch>/
  // (mac: .../app/<os-arch>/FieldStick.app/Contents/MacOS/FieldStick), else dev-stick next to the source.
  if (process.env.FIELDSTICK_ROOT) return path.resolve(process.env.FIELDSTICK_ROOT);
  if (app.isPackaged) {
    const up = process.platform === 'darwin' ? ['..', '..', '..', '..', '..'] : ['..', '..'];
    return path.resolve(path.dirname(process.execPath), ...up);
  }
  return path.resolve(app.getAppPath(), 'dev-stick');
}

export function platformKey() {
  const p = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] ?? process.platform;
  return `${p}-${process.arch}`;
}

export function stickPaths(root) {
  const home = path.join(root, 'home');
  return {
    root,
    home,
    electron: path.join(home, 'electron'),
    tmp: path.join(home, 'tmp'),
    run: path.join(home, 'run'),
    logs: path.join(home, 'logs'),
    xdgConfig: path.join(home, 'xdg', 'config'),
    xdgData: path.join(home, 'xdg', 'data'),
    xdgState: path.join(home, 'xdg', 'state'),
    xdgCache: path.join(home, 'xdg', 'cache'),
    bin: path.join(root, 'bin', platformKey()),
    config: path.join(root, 'config'),
    secrets: path.join(root, 'secrets', 'keys.age'),
    chatKey: path.join(root, 'secrets', 'chats.age'),
    chats: path.join(home, 'chats'),
    models: path.join(root, 'models'),
  };
}

export function redirectElectronPaths(app, p) {
  for (const dir of [p.electron, p.tmp, p.run, p.logs, p.xdgConfig, p.xdgData, p.xdgState, p.xdgCache]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  app.setPath('userData', p.electron);
  app.setPath('sessionData', path.join(p.electron, 'session'));
  app.setPath('temp', p.tmp);
  app.setPath('logs', p.logs);
  app.setPath('crashDumps', path.join(p.logs, 'crash'));
  app.commandLine.appendSwitch('disk-cache-dir', path.join(p.electron, 'cache'));
  // Our own process temp goes to the stick too.
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = p.tmp;
  if (process.platform === 'linux') {
    // Chromium, GTK, fontconfig and GPU drivers write config/caches under these.
    // launch.sh exports these before Chromium starts; fill in any that are unset (dev, direct launches).
    const want = {
      XDG_CONFIG_HOME: p.xdgConfig, XDG_DATA_HOME: p.xdgData, XDG_STATE_HOME: p.xdgState, XDG_CACHE_HOME: p.xdgCache,
      MESA_SHADER_CACHE_DIR: path.join(p.xdgCache, 'mesa'), __GL_SHADER_DISK_CACHE_PATH: path.join(p.xdgCache, 'nv'),
    };
    for (const [k, v] of Object.entries(want)) process.env[k] ??= v;
    // Don't store a "Safe Storage" key in the host's GNOME keyring / KWallet.
    app.commandLine.appendSwitch('password-store', 'basic');
  }
}

