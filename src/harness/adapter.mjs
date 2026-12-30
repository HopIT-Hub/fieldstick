// The one interface the GUI uses to drive an agent harness (ADR 0008).
// opencode.mjs is the only implementation today; Pi or Sidecar would each add one module with this shape.
// Types only: nothing here runs.

/**
 * @typedef {'new' | 'working' | 'waiting' | 'done'} SessionState
 *   working = the agent is running; waiting = a tool call needs Approve/Deny; done = the turn ended.
 */

/**
 * @typedef {object} SessionInfo
 * @property {string} id           FieldStick session id (stable for the life of the session)
 * @property {string} providerId
 * @property {string} model
 * @property {string} title
 * @property {SessionState} state
 */

/**
 * @typedef {'pending' | 'called' | 'asking' | 'running' | 'done' | 'failed' | 'denied'} ToolStatus
 */

/**
 * Normalized events from adapter to GUI. Every event carries `sessionId`.
 * @typedef {(
 *   { kind: 'state', sessionId: string, state: SessionState } |
 *   { kind: 'title', sessionId: string, title: string } |
 *   { kind: 'user', sessionId: string, text: string } |   (only in the history of a reopened chat)
 *   { kind: 'text', sessionId: string, messageId: string, delta: string } |
 *   { kind: 'text-end', sessionId: string, messageId: string, text: string } |
 *   { kind: 'tool', sessionId: string, toolId: string, name?: string, input?: object,
 *     status: ToolStatus, permissionId?: string, action?: string, resources?: string[], grant?: string, output?: string, error?: string } |
 *   { kind: 'error', sessionId: string, message: string } |
 *   { kind: 'exit', sessionId: string, message: string }
 * )} HarnessEvent
 */

/**
 * @typedef {object} StartOptions
 * @property {object} provider   one entry from providers.json (see providers.mjs)
 * @property {string} model
 * @property {string} key        the decrypted API key; must only ever travel by env
 * @property {{ id: string, title: string, ocSession?: string, restore: (dir: string) => Promise<void> }} [saved]   reopen this saved chat
 */

/**
 * @typedef {object} HarnessAdapter
 * @property {(opts: StartOptions) => Promise<SessionInfo & { history?: HarnessEvent[] }>} startSession
 * @property {(sessionId: string, text: string) => Promise<void>} sendPrompt
 * @property {(cb: (ev: HarnessEvent) => void) => () => void} onEvent   returns an unsubscribe function
 * @property {(sessionId: string, permissionId: string, scope?: 'once' | 'chat' | 'always') => Promise<void>} approve
 *   once = this one tool call (all its requests); chat/always = also store what the event's `grant` text says (grants.mjs)
 * @property {(rules: object[]) => void} setRules   load this computer's "always allow" rules
 * @property {() => { id: string, text: string, scope: string, chat?: string }[]} listRules
 * @property {(id: string) => Promise<void>} removeRule
 * @property {(sessionId: string, permissionId: string) => Promise<void>} deny      reject it (the turn ends)
 * @property {() => string} getLevel   permission level: ask | auto | bypass (permissions.mjs)
 * @property {(level: string) => void} setLevel   applies to every open chat at once
 * @property {(sessionId: string) => Promise<void>} abort   interrupt the running turn
 * @property {() => SessionInfo[]} listSessions
 * @property {(sessionId: string, o: { keep: boolean }) => Promise<void>} closeSession   stop the session; save it encrypted, or delete it
 * @property {() => Promise<void>} dispose   stop and save every session (app quit)
 */

export {};
