// home/logs/fieldstick.log on the stick: starts, crashes and errors shown to the user. Never keys, passphrases or chat text.
import fs from 'node:fs';
import path from 'node:path';

const MAX = 512 * 1024;
let file = null;

export function openLog(dir) {
  file = path.join(dir, 'fieldstick.log');
  try { if (fs.statSync(file).size > MAX) fs.renameSync(file, `${file}.old`); } catch { /* no log yet */ }
}

export function log(event, detail = '') {
  if (!file) return;
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  try { fs.appendFileSync(file, `${new Date().toISOString()} ${event} ${text.replace(/\s*\n\s*/g, ' | ').slice(0, 2000)}\n`); } catch { /* read-only stick */ }
}

export function logCrashes(app) {
  process.on('uncaughtExceptionMonitor', (err) => log('main-crash', err?.stack ?? String(err)));
  app.on('child-process-gone', (_e, d) => log('process-gone', { type: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name }));
  app.on('render-process-gone', (_e, _w, d) => log('window-gone', { reason: d.reason, exitCode: d.exitCode }));
}
