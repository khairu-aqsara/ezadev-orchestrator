import type { Settings } from '../../shared/types.ts'

export const fontFamily = (name: string, fallback = 'system-ui'): string =>
  `${name === 'system-ui' ? name : JSON.stringify(name)}, ${fallback}`

export function applySettings(s: Settings): void {
  const root = document.documentElement.style
  root.setProperty('--ui-font', fontFamily(s.uiFont))
  root.setProperty('--user-font', fontFamily(s.userFont))
  root.setProperty('--agent-font', fontFamily(s.agentFont))
  root.setProperty('--code-font', fontFamily(s.codeFont, 'monospace'))
  root.setProperty('--chat-size', `${s.chatSize}px`)
}
