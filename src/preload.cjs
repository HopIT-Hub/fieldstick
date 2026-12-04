const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fs', {
  info: () => ipcRenderer.invoke('app:info'),
  unlock: (pass) => ipcRenderer.invoke('secrets:unlock', pass),
  providers: () => ipcRenderer.invoke('providers:list'),
  fetchModels: (id) => ipcRenderer.invoke('providers:fetchModels', id),
  start: (opts) => ipcRenderer.invoke('session:start', opts),
  write: (id, d) => ipcRenderer.send('pty:write', id, d),
  resize: (id, c, r) => ipcRenderer.send('pty:resize', id, c, r),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  onData: (cb) => ipcRenderer.on('pty:data', (_e, id, d) => cb(id, d)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),
});
