const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fs', {
  info: () => ipcRenderer.invoke('app:info'),
  unlock: (pass) => ipcRenderer.invoke('secrets:unlock', pass),
  // API keys (ADR 0017): values go in, only { keyRef, providers, set } comes back.
  keys: {
    create: (pass) => ipcRenderer.invoke('secrets:create', pass),
    list: () => ipcRenderer.invoke('secrets:list'),
    set: (keyRef, value) => ipcRenderer.invoke('secrets:set', keyRef, value),
    remove: (keyRef) => ipcRenderer.invoke('secrets:remove', keyRef),
  },
  providers: () => ipcRenderer.invoke('providers:list'),
  fetchModels: (id) => ipcRenderer.invoke('providers:fetchModels', id),
  // Chat sessions (harness adapter, ADR 0008). Each call resolves to { ok, value } or { ok: false, error }.
  chat: {
    start: (opts) => ipcRenderer.invoke('chat:start', opts),
    saved: () => ipcRenderer.invoke('chat:saved'),
    open: (id) => ipcRenderer.invoke('chat:open', id),
    prompt: (id, text) => ipcRenderer.invoke('chat:prompt', id, text),
    approve: (id, permissionId, scope) => ipcRenderer.invoke('chat:approve', id, permissionId, scope),
    deny: (id, permissionId) => ipcRenderer.invoke('chat:deny', id, permissionId),
    abort: (id) => ipcRenderer.invoke('chat:abort', id),
    close: (id) => ipcRenderer.invoke('chat:close', id),
    onEvent: (cb) => ipcRenderer.on('chat:event', (_e, ev) => cb(ev)),
  },
  // Permission level for all chats: ask | auto | bypass (ADR 0020).
  permissions: {
    get: () => ipcRenderer.invoke('permissions:get'),
    set: (level) => ipcRenderer.invoke('permissions:set', level),
    rules: () => ipcRenderer.invoke('permissions:rules'),
    removeRule: (id) => ipcRenderer.invoke('permissions:removeRule', id),
  },
  // Terminal drawer: plain shells on a PTY.
  pty: {
    start: (opts) => ipcRenderer.invoke('pty:start', opts),
    write: (id, d) => ipcRenderer.send('pty:write', id, d),
    resize: (id, c, r) => ipcRenderer.send('pty:resize', id, c, r),
    kill: (id) => ipcRenderer.send('pty:kill', id),
    onData: (cb) => ipcRenderer.on('pty:data', (_e, id, d) => cb(id, d)),
    onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),
  },
});
