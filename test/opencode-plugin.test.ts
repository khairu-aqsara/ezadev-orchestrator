import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ToolCallInfo } from '../src/main/acp.ts'
import { BoardServer } from '../src/main/mcp.ts'
// @ts-expect-error The plugin is plain JavaScript, because OpenCode loads it as it is.
import plugin from '../resources/opencode-plugin/index.js'

let server: BoardServer, seat: ReturnType<BoardServer['register']>, asked: ToolCallInfo[], allow: boolean
let hooks: Record<string, (event: any) => Promise<void>>

/** What OpenCode 2.6 sends for a tool: first the call, then the question about its permission. */
const use = async (effect: string, info: object, action = 'pinger_send_ping') => {
  await hooks['execute.before']({ tool: action, info, input: { word: 'one' } })
  const event = { action, metadata: { input: { word: 'one' } }, effect }
  await hooks.evaluate(event)
  return event.effect
}
const ping = { name: 'send_ping', options: { namespace: 'pinger', codemode: true } }

beforeEach(async () => {
  asked = []; hooks = {}
  server = new BoardServer({ codeIndex: () => 'off' } as any, {} as any, () => {})
  await server.listen()
  seat = server.register({ conversationId: 1, roleId: 'r', kind: 'worker', taskId: 1 }, async (call) => { asked.push(call); return allow })
  vi.stubEnv('EZADEV_PERMISSION_URL', `${seat.url}/permission`)
  const hook = async (name: string, run: (event: any) => Promise<void>) => void (hooks[name] = run)
  expect(seat.asks()).toBe(false)
  await plugin.setup({ tool: { hook }, permission: { hook } })
})
afterEach(() => { server.close(); vi.unstubAllEnvs() })

test('OpenCode asks the app before an MCP tool, with the name that the other agents use', async () => {
  expect(seat.asks()).toBe(true)
  expect(asked).toEqual([])
  allow = true
  expect(await use('allow', ping)).toBe('allow')
  expect(asked[0]).toMatchObject({ kind: 'other', name: 'mcp__pinger__send_ping', title: 'pinger: send_ping', rawInput: { word: 'one' } })
  allow = false
  expect(await use('allow', ping)).toBe('deny')
})

test('the app is not asked about other tools, and not about a tool that the user denied in OpenCode', async () => {
  expect(await use('ask', { name: 'shell', options: { codemode: false } }, 'shell')).toBe('ask')
  expect(await use('deny', ping)).toBe('deny')
  expect(asked).toEqual([])
})

test('without the app, OpenCode asks by itself', async () => {
  server.close()
  expect(await use('allow', ping)).toBe('ask')
})
