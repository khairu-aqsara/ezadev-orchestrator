import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { AcpConnection } from '../src/main/acp.ts'
import { Background } from '../src/main/background.ts'

const SLEEP = ['-e', 'setTimeout(() => {}, 30000)']
const update = (over: object) => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', ...over })

test('a command of Claude Code runs until its output file names the end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ezadev-')), file = join(dir, 'x.output'), jobs = new Background()
  writeFileSync(file, 'exited with code 1\n')
  expect(jobs.seen(update({ rawInput: { command: 'pnpm test' } }))).toBe(false)
  expect(jobs.seen(update({ _meta: { claudeCode: { toolResponse: { backgroundTaskId: 'x', backgroundOutputPath: file } } } }))).toBe(true)
  expect(jobs.sweep()).toBe(false)
  expect(jobs.list()).toMatchObject([{ title: 'pnpm test' }])
  appendFileSync(file, '\n[exited with code 0]\n')
  expect(jobs.sweep()).toBe(true)
  expect(jobs.list()).toEqual([])
  rmSync(dir, { recursive: true })
})

test('a command with a process id runs until the process ends', async () => {
  const child = spawn(process.execPath, SLEEP), jobs = new Background()
  const text = `Started shell command in the background.\nTask: a\nStatus: running\nPID: ${child.pid}\nCWD: /x`
  expect(jobs.seen(update({ status: 'completed', title: 'Shell: sleep 30', content: [{ type: 'content', content: { type: 'text', text } }] }))).toBe(true)
  expect(jobs.sweep()).toBe(false)
  child.kill()
  await vi.waitFor(() => expect(jobs.sweep()).toBe(true))
})

test('closing an agent also ends commands in process groups of their own', async () => {
  const code = `const c = require('child_process').spawn(process.execPath, ${JSON.stringify(SLEEP)}, { detached: true }); console.log(JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'pid', pid: c.pid } } })); setInterval(() => {}, 1000)`
  let pid = 0
  const agent = new AcpConnection({ command: process.execPath, args: ['-e', code], env: process.env }, tmpdir(), { onUpdate: (u) => { pid = u.pid as number }, onPermission: async () => false })
  await vi.waitFor(() => expect(pid).toBeGreaterThan(0), { timeout: 5000 })
  agent.close()
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
})

test.runIf(process.platform === 'win32')('a .cmd file starts as an agent on Windows, and a close ends the program behind it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ezadev-')), folder = join(dir, 'my tools')
  mkdirSync(folder)
  writeFileSync(join(folder, 'agent.cjs'), `console.log(JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: process.argv[2], pid: process.pid } } })); setInterval(() => {}, 1000)`)
  writeFileSync(join(folder, 'agent.cmd'), '@node "%~dp0agent.cjs" %*\r\n')
  const seen: { sessionUpdate: string; pid?: unknown }[] = []
  const agent = new AcpConnection({ command: join(folder, 'agent.cmd'), args: ['acp'], env: process.env }, tmpdir(), { onUpdate: (u) => void seen.push(u), onPermission: async () => false })
  await vi.waitFor(() => expect(seen[0]?.sessionUpdate).toBe('acp'), { timeout: 10_000 })
  agent.close()
  await vi.waitFor(() => expect(() => process.kill(seen[0].pid as number, 0)).toThrow())
  rmSync(dir, { recursive: true })
}, 20_000)
