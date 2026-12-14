import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './shared'
const bridge: Bridge = {
  request: (name, arg) => ipcRenderer.invoke('vela:request', name, arg),
  listen(fn) {
    const listener = (_: Electron.IpcRendererEvent, name: string, value: unknown) => fn(name, value)
    ipcRenderer.on('vela:event', listener)
    return () => {
      ipcRenderer.removeListener('vela:event', listener)
    }
  },
}
contextBridge.exposeInMainWorld('vela', bridge)
