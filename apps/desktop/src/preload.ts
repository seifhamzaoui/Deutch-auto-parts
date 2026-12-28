import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('desktop', {
  version: process.argv.find((a) => a.startsWith('--app-version='))?.split('=')[1] ?? '0.0.0',
  getServer: () => ipcRenderer.invoke('server:get'),
  setServer: (url: string) => ipcRenderer.invoke('server:set', url),
  startLocalServer: () => ipcRenderer.invoke('server:start-local'),
  getUpdate: () => ipcRenderer.invoke('update:get'),
  checkUpdate: () => ipcRenderer.send('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdate: (cb: (state: unknown) => void) => {
    const listener = (_: IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('update', listener);
    return () => { ipcRenderer.removeListener('update', listener); };
  },
  printers: () => ipcRenderer.invoke('print:list'),
  print: (printer: string) => ipcRenderer.invoke('print:page', printer),
  savePdf: (name: string, data: ArrayBuffer) => ipcRenderer.invoke('pdf:save', name, data),
  connectEvents: (token: string | null) => ipcRenderer.send('events:connect', token),
  onEvent: (cb: (event: string, data?: unknown) => void) => {
    const listener = (_: IpcRendererEvent, event: string, data?: unknown) => cb(event, data);
    ipcRenderer.on('events', listener);
    return () => { ipcRenderer.removeListener('events', listener); };
  },
});
