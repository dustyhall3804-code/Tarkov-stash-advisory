const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('settings', {
  get: () => ipcRenderer.invoke('settings:get'),
  save: cfg => ipcRenderer.invoke('settings:save', cfg),
  openSite: () => ipcRenderer.invoke('settings:open-site'),
});
