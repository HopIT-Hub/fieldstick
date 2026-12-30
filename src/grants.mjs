// Standing approvals: "allow in this chat" and "always allow" (ADR 0023). A grant is worked out here from the
// tool call itself, never taken from the GUI. Anything that cannot be worked out has no grant and keeps asking.
import fs from 'node:fs';
import nodePath from 'node:path';

const LOOKUP = new Set(['read', 'glob', 'grep']);
const CHANGE = new Set(['write', 'edit']);

// Real location of a path that may not exist yet, so a link inside an allowed folder cannot lead out of it.
function canonical(p, P) {
  const rest = [];
  for (let cur = p; ; cur = P.dirname(cur)) {
    try { return P.join(fs.realpathSync(cur), ...rest); } catch { /* does not exist: try its parent */ }
    if (P.dirname(cur) === cur) return p;
    rest.unshift(P.basename(cur));
  }
}

const fold = (p, P) => (P === nodePath.win32 || process.platform === 'win32' ? p.toLowerCase() : p);
function inside(p, dir, P) {
  const rel = P.relative(fold(dir, P), fold(p, P));
  return rel === '' || (!P.isAbsolute(rel) && rel.split(P.sep)[0] !== '..');
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * @param {{ toolName: string, input?: object, action: string, resources?: string[] }} req
 * @param {{ workDir: string, protectedDirs: string[], P?: typeof nodePath }} where
 * @returns {{ grant: object, paths?: string[] } | null}   grant: what to store; paths: every path this request touches
 */
export function grantFor({ toolName, input, action, resources = [] }, { workDir, protectedDirs, P = nodePath }) {
  if (!input || typeof input !== 'object') return null;
  if (LOOKUP.has(toolName) || CHANGE.has(toolName)) {
    if (input.path !== undefined && typeof input.path !== 'string') return null;
    if (CHANGE.has(toolName) && !input.path) return null;
    if (toolName === 'glob' && (typeof input.pattern !== 'string' || P.isAbsolute(input.pattern) || input.pattern.split(/[\\/]/).includes('..'))) return null;
    const full = (p) => canonical(P.resolve(workDir, p), P);
    const work = canonical(workDir, P), own = protectedDirs.map((d) => canonical(P.resolve(d), P));
    const main = full(input.path ?? workDir);
    // What opencode says it will touch must agree with the input. glob and grep report patterns there, not paths.
    const reported = action === 'external_directory' ? resources.map((r) => r.replace(/[\\/]\*$/, (m) => m[0]))
      : ['read', 'edit'].includes(action) ? resources : [];
    const paths = [main, ...reported.map(full)];
    // FieldStick's own files (settings, keys, app, other chats) always ask.
    if (paths.some((p) => !inside(p, work, P) && own.some((d) => inside(p, d, P)))) return null;
    const dir = inside(main, work, P) ? work : isDir(main) ? main : P.dirname(main);
    return { grant: { kind: CHANGE.has(toolName) ? 'edit' : 'read', dir }, paths };
  }
  if (toolName === 'shell') {
    if (typeof input.command !== 'string' || !input.command.trim()) return null;
    return { grant: { kind: 'shell', command: input.command, workdir: input.workdir ?? '' } };
  }
  if (toolName === 'webfetch') {
    try { const u = new URL(input.url); return /^https?:$/.test(u.protocol) ? { grant: { kind: 'web', origin: u.origin } } : null; } catch { return null; }
  }
  if (toolName === 'websearch') return { grant: { kind: 'websearch' } };
  return null;
}

export function covers(rule, call, P = nodePath) {
  if (!call) return false;
  const g = call.grant;
  if (g.kind === 'read' || g.kind === 'edit') {
    return (rule.kind === 'edit' || rule.kind === g.kind) && typeof rule.dir === 'string' && call.paths.every((p) => inside(p, rule.dir, P));
  }
  if (rule.kind !== g.kind) return false;
  if (g.kind === 'shell') return rule.command === g.command && rule.workdir === g.workdir;
  if (g.kind === 'web') return rule.origin === g.origin;
  return g.kind === 'websearch';
}

export function describeGrant(g) {
  switch (g.kind) {
    case 'read': return `read and search in ${g.dir} and its subfolders`;
    case 'edit': return `read and change files in ${g.dir} and its subfolders`;
    case 'shell': return `run exactly this command: ${g.command}${g.workdir ? ` (in ${g.workdir})` : ''}`;
    case 'web': return `open pages on ${g.origin}`;
    default: return 'search the web';
  }
}
