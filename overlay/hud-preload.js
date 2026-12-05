// The see-through layer over the game only receives what to draw.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hud', { on: fn => ipcRenderer.on('hud', (e, msg) => fn(msg)) });
