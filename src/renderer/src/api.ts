import type { Api, ApiMethod } from '../../shared/types.ts'

declare global {
  interface Window {
    bridge: {
      call(method: string, args: unknown[]): Promise<any>
      /** Empty for a file that is not on the disk. */
      pathOf(file: File): string
      on(channel: 'changed' | 'open' | 'settings' | 'sidebar' | 'tab' | 'terminal' | 'tools', listener: (value: any) => void): () => void
    }
  }
}

export const api = new Proxy({} as Api, {
  get: (_, method: ApiMethod) => (...args: unknown[]) => window.bridge.call(method, args)
})

/** Electron puts its own prefix in front of the message of an error in the main process. */
export const errorText = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method 'api': (\w*Error: )?/, '')
