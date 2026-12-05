// The hidden reader window: receives screen pictures and your profile, sends back what it read.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tsaEngine', {
  onJob: fn => ipcRenderer.on('engine:job', (e, job) => fn(job)),
  onProfile: fn => ipcRenderer.on('engine:profile', (e, p) => fn(p)),
  reply: msg => ipcRenderer.send('engine:reply', msg),
  ready: () => ipcRenderer.send('engine:ready'),
});
