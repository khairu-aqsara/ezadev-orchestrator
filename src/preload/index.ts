import { contextBridge, ipcRenderer, webUtils } from 'electron'

const CHANNELS = ['changed', 'open', 'settings', 'sidebar', 'tab', 'terminal', 'tools']

contextBridge.exposeInMainWorld('bridge', {
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
  pathOf: (file: File) => webUtils.getPathForFile(file),
  on(channel: string, listener: (value: unknown) => void) {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`)
    const handler = (_: unknown, value: unknown): void => listener(value)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.off(channel, handler)
  }
})
