import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { buildApi, type Transport } from '../shared/bridge'

const ipcTransport: Transport = {
  invoke: (channel, args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, args) => ipcRenderer.send(channel, ...args),
  listen: (channel, cb) => {
    const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...args)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.off(channel, handler)
  }
}

contextBridge.exposeInMainWorld('sandtable', buildApi(ipcTransport))
