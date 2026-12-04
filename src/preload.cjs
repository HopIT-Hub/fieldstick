const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fs', {
  info: () => ipcRenderer.invoke('app:info'),
  unlock: (pass) => ipcRenderer.invoke('secrets:unlock', pass),
  providers: () => ipcRenderer.invoke('providers:list'),
  fetchModels: (id) => ipcRenderer.invoke('providers:fetchModels', id),
  // Chat sessions (harness adapter, ADR 0008). Each call resolves to { ok, value } or { ok: false, error }.
  chat: {
    start: (opts) => ipcRenderer.invoke('chat:start', opts),
    prompt: (id, text) => ipcRenderer.invoke('chat:prompt', id, text),
    approve: (id, permissionId) => ipcRenderer.invoke('chat:approve', id, permissionId),
    deny: (id, permissionId) => ipcRenderer.invoke('chat:deny', id, permissionId),
    abort: (id) => ipcRenderer.invoke('chat:abort', id),
    close: (id) => ipcRenderer.invoke('chat:close', id),
    list: () => ipcRenderer.invoke('chat:list'),
    onEvent: (cb) => ipcRenderer.on('chat:event', (_e, ev) => cb(ev)),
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
