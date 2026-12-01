import { contextBridge, ipcRenderer } from 'electron';

// The only thing the small "where is your data?" window can do. It has no other access to the app.
contextBridge.exposeInMainWorld('sweeperMode', {
  test: (url: string) => ipcRenderer.invoke('mode:test', url),
  choose: (mode: 'local' | 'server', url: string) => ipcRenderer.invoke('mode:choose', mode, url),
});
