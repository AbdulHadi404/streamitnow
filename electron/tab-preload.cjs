// Bridge between a tab's page (served by its own engine) and the desktop app.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('streamitnow', {
  /** 'darwin', 'win32' or 'linux' (for wording such as "Show in Finder"). */
  platform: process.platform,
  /** Open a magnet link / .torrent bytes in a new tab. */
  newTab: input => ipcRenderer.send('tab:new', input),
  /** Close this tab: stops its engine and wipes everything it downloaded. */
  closeTab: () => ipcRenderer.send('tab:close'),
  /** Input handed to this tab when it was opened (magnet string, .torrent bytes or null). */
  takeInput: () => ipcRenderer.invoke('tab:take-input'),
  /** For a pinned tab reopened after a restart: { route, storage } of the page before the app quit. */
  takeRestore: () => ipcRenderer.invoke('tab:take-restore'),
  /** Save a copy of a stream/zip URL from this tab's engine to a place the user picks. */
  save: (path, name) => ipcRenderer.send('tab:save', { path, name }),
  reveal: id => ipcRenderer.send('tab:reveal', id),
  onSaveProgress: cb => ipcRenderer.on('save-progress', (_e, p) => cb(p)),
  onOpenInput: cb => ipcRenderer.on('open-input', (_e, input) => cb(input)),
})
