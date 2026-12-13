// Bridge for the tab strip.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('shell', {
  platform: process.platform,
  onState: cb => ipcRenderer.on('state', (_e, s) => cb(s)),
  ready: () => ipcRenderer.send('strip:ready'),
  newTab: () => ipcRenderer.send('tab:new', null),
  closeTab: id => ipcRenderer.send('strip:close', id),
  activate: id => ipcRenderer.send('strip:activate', id),
  menu: id => ipcRenderer.send('strip:menu', id),
})
