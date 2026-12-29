import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, test, vi } from 'vitest'
import { Terminals } from '../src/main/terminals.ts'
import type { TerminalOutput } from '../src/shared/types.ts'

const windows = process.platform === 'win32'
/** PowerShell needs some seconds to start. */
const PATIENCE = windows ? 25_000 : 5000
const cwd = realpathSync.native(tmpdir())
let sent: TerminalOutput[] = []
const terminals = new Terminals({ ...process.env, SHELL: '/bin/sh', PS1: '$ ' }, (output) => sent.push(output))
const text = (): string => sent.map((o) => o.data).join('')
afterEach(() => { terminals.closeAll(); sent = [] })

test('a shell runs in the project folder and keeps its output for a window that opens later', async () => {
  expect(terminals.start(1, cwd, 80, 24)).toEqual({ output: '', end: 0 })
  terminals.write(1, windows ? '"$(40 + 2)-é"\r' : 'pwd; echo $((40 + 2))-é\r')
  await vi.waitFor(() => expect(text()).toContain('42-é'), PATIENCE)
  expect(text()).toContain(cwd)
  const again = terminals.start(1, cwd, 100, 30)
  expect(again).toEqual({ output: text(), end: text().length })
  terminals.write(1, windows ? '$s = $Host.UI.RawUI.WindowSize; "$($s.Height) $($s.Width)"\r' : 'stty size\r')
  await vi.waitFor(() => expect(text()).toContain('30 100'), PATIENCE)
}, 60_000)

test('a shell that ends reports it, and the next start gets a new one', async () => {
  terminals.start(1, cwd, 80, 24)
  terminals.write(1, 'exit\r')
  await vi.waitFor(() => expect(sent.at(-1)?.ended).toBe(true), PATIENCE)
  expect(terminals.start(1, cwd, 80, 24)).toEqual({ output: '', end: 0 })
}, 60_000)

// The console of Windows draws a screen, and leaves out lines that nobody could read.
test.skipIf(windows)('a flood of output arrives complete', async () => {
  terminals.start(1, cwd, 80, 24)
  terminals.write(1, 'seq 1 200000; echo do""ne\r')
  await vi.waitFor(() => expect(text()).toContain('done'), 15_000)
  expect(text()).toContain('\n200000\r')
  // On Linux, the prompt can stand in front of the first number.
  expect(text().match(/\d+\r$/gm)).toHaveLength(200_000)
}, 20_000)
