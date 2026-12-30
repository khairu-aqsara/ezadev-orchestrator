import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { type ToolCallInfo, toolTitle } from '../src/main/acp.ts'
import { LocalAgents } from '../src/main/agents.ts'
import type { BoardServer } from '../src/main/mcp.ts'
import { CodexCalls, unwrapShell } from '../src/main/codex.ts'
import { Instructions } from '../src/main/instructions.ts'
import { decide, ruleFor } from '../src/main/policy.ts'
import type { Role } from '../src/shared/types.ts'

// The calls are real ones of Codex 0.180 through its adapter 2.18.
const cwd = '/work/app'
const ask = (question: object, before?: object): ToolCallInfo => {
  const calls = new CodexCalls()
  if (before) calls.read({ toolCallId: '1', ...before })
  return calls.read({ toolCallId: '1', status: 'pending', ...question })
}
const command = (text: string) => ask({ kind: 'execute', title: 'Run command', rawInput: { command: text, cwd } })

test('the rules see the command inside the shell call of Codex', () => {
  expect(unwrapShell(`/bin/zsh -lc 'git status'`)).toBe('git status')
  expect(unwrapShell(`bash -c "echo 'a' \\"\\$HOME\\""`)).toBe(`echo 'a' "$HOME"`)
  expect(unwrapShell('sh script.sh')).toBe('sh script.sh')
  // The quote after the dot hides this one from the rules.
  expect(decide(command(`/bin/zsh -lc 'git checkout .'`), 'worker', cwd)).toBe('ask')
  expect(decide(command(`/bin/zsh -lc 'pnpm test'`), 'worker', cwd)).toBe('allow')
  expect(ruleFor(command(`/bin/zsh -lc 'git push'`), cwd)).toEqual({ kind: 'command', value: 'git push' })
})

test('a question about an MCP tool gets the name from the call before it', () => {
  const question = { kind: 'execute' }
  const call = (server: string) => ask(question, { kind: 'execute', title: `${server}: send`, rawInput: { server, tool: 'send', arguments: { to: 'x' } } })
  expect(decide(call('ezadev_board'), 'worker', cwd)).toBe('allow')
  expect(decide(call('mail'), 'worker', cwd)).toBe('ask')
  expect(ruleFor(call('mail'), cwd)).toEqual({ kind: 'tool', value: 'mcp__mail__send' })
  expect(decide(ask({ ...question, title: 'MCP tool call approval' }), 'worker', cwd)).toBe('ask')
})

test('an edit shows its files, and a deleted file counts as a delete', () => {
  const edit = (kind: string) => ask({ kind: 'edit', title: 'Edit files', locations: [{ path: `${cwd}/a.txt` }] },
    { kind: 'edit', title: 'Editing files', content: [{ type: 'diff', path: `${cwd}/a.txt`, _meta: { kind } }] })
  expect(toolTitle(edit('update'), cwd)).toBe('Edit a.txt')
  expect(decide(edit('update'), 'worker', cwd)).toBe('allow')
  expect(decide(edit('update'), 'gate', cwd)).toBe('deny')
  expect(toolTitle(edit('delete'), cwd)).toBe('Delete a.txt')
  expect(decide(edit('delete'), 'worker', cwd)).toBe('ask')
})

/** Asks before a command in the first turn, and ends the turn when the app refuses, as Codex does. */
const ADAPTER = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
let turn
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (method) appendFileSync(process.env.LOG, JSON.stringify({ method, params }) + '\\n')
  const usage = { totalTokens: 10, cachedReadTokens: 4, outputTokens: 1 }
  if (!method) send({ id: turn, result: { stopReason: result.outcome.optionId === 'no' ? 'cancelled' : 'end_turn', usage } })
  else if (method === 'initialize') send({ id, result: { agentCapabilities: {} } })
  else if (method === 'session/new') send({ id, result: { sessionId: 's', modes: { currentModeId: 'agent', availableModes: JSON.parse(process.env.MODES).map((id) => ({ id, name: id })) } } })
  else if (method === 'session/prompt' && !turn) {
    turn = id
    send({ id: 'q', method: 'session/request_permission', params: { toolCall: { toolCallId: '1', kind: 'execute', rawInput: { command: 'git push' } }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
  } else send({ id, result: method === 'session/prompt' ? { stopReason: 'end_turn', usage } : {} })
})`

async function withCodex(modes: string[], run: (open: () => ReturnType<LocalAgents['open']>, log: () => { method: string; params: any }[]) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ezadev-')), bin = join(dir, 'bin'), log = join(dir, 'log')
  mkdirSync(bin); writeFileSync(join(dir, 'adapter.mjs'), ADAPTER)
  for (const name of ['codex', 'codex.cmd']) writeFileSync(join(bin, name), '')
  const PATH = [bin, process.env.PATH ?? process.env.Path].join(process.platform === 'win32' ? ';' : ':')
  const agents = new LocalAgents({
    env: { ...process.env, PATH, LOG: log, MODES: JSON.stringify(modes) }, adapters: { claude: '', codex: join(dir, 'adapter.mjs') }, probeDir: dir, pluginPath: '',
    boardServer: { register: () => ({ url: 'http://127.0.0.1:1', codeIndex: 'off', asks: () => true, release() {} }) } as unknown as BoardServer,
    instructions: new Instructions('resources/instructions', join(dir, 'own')), settings: () => ({ codegraph: false, rtk: false })
  })
  const role = { id: 'implementor', name: 'Implementor', kind: 'worker', agentId: 'codex', model: '', effort: '' } as Role
  try {
    await run(() => agents.open({ role, actor: { conversationId: 1, roleId: role.id, kind: 'worker', taskId: 1 }, cwd: dir, sessionId: null, onUpdate() {}, onPermission: async () => false }),
      () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
  } finally {
    // On Windows, the ended process can hold its files for a moment.
    rmSync(dir, { recursive: true, maxRetries: 10, retryDelay: 200 })
  }
}

test('Codex runs in the mode that asks, and goes on after a refusal', () => withCodex(['agent', 'external-sandbox'], async (open, log) => {
  const handle = await open()
  expect(await handle.prompt('Do it.')).toEqual({ tokens: 20, cachedTokens: 8, outputTokens: 2 })
  handle.close()
  const sent = (method: string) => log().filter((m) => m.method === method).map((m) => m.params)
  expect(sent('session/set_mode')).toEqual([{ sessionId: 's', modeId: 'external-sandbox' }])
  expect(sent('session/new')[0].systemPrompt.content[0].text).toContain('<role name="Implementor">')
  expect(sent('session/prompt').map((p) => p.prompt[0].text)).toEqual(['Do it.', expect.stringContaining('did not allow your last action')])
}))

test('Codex does not start without the mode that asks', () => withCodex(['agent'], async (open) => {
  await expect(open()).rejects.toThrow('does not offer the mode')
}))
