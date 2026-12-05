// The pop-up only receives text to show.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('toast', { on: fn => ipcRenderer.on('toast', (e, msg) => fn(msg)) });
