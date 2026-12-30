// Permission levels (ADR 0020). opencode still asks FieldStick about every tool call; this decides which of
// those requests reach the user. Tools without a per-call check stay denied in the opencode config at every level.
import fs from 'node:fs';
import path from 'node:path';

export const LEVELS = ['ask', 'auto', 'bypass'];
export const DEFAULT_LEVEL = 'ask';

const LOOKUPS = new Set(['read', 'glob', 'grep']);
const inWorkspace = (r) => typeof r === 'string' && r !== '' && !path.posix.isAbsolute(r) && !path.win32.isAbsolute(r)
  && !/^[a-z]:/i.test(r) && !r.split(/[\\/]/).includes('..');

/**
 * @param {string} level
 * @param {{ action: string, resources?: string[], toolName?: string }} req   toolName: the tool call that raised it
 * @returns {boolean} true = run it without asking
 */
export function allows(level, { action, resources = [], toolName }) {
  if (level === 'bypass') return true;
  if (level !== 'auto') return false;
  if (LOOKUPS.has(action) || action === 'skill' || action === 'subagent') return true; // a subagent's own calls are checked too
  if (action === 'external_directory') return LOOKUPS.has(toolName); // looking outside the workspace, not changing it
  // opencode names files in the workspace by relative path and all others by absolute path.
  if (action === 'edit') return resources.length > 0 && resources.every(inWorkspace);
  return false; // shell, webfetch, websearch and anything new
}

// Ask and Auto are remembered on the stick. Bypass is not: it ends when the app closes.
export function loadLevel(file) {
  try {
    const level = JSON.parse(fs.readFileSync(file, 'utf8')).permissionLevel;
    return level === 'auto' ? 'auto' : DEFAULT_LEVEL;
  } catch { return DEFAULT_LEVEL; }
}

export function saveLevel(file, level) {
  if (level === 'bypass') return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ permissionLevel: level }));
}
