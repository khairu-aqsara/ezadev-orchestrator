import { tmpdir } from 'node:os'
import { expect, test } from 'vitest'
import { runCheck } from '../src/main/checks.ts'

const run = (command: string, signal = new AbortController().signal, timeout?: number) => runCheck(command, tmpdir(), process.env, signal, timeout)

test('the exit code decides, and both streams are in the output', async () => {
  expect(await run('echo good')).toMatchObject({ ok: true, output: 'good' })
  expect(await run('echo out; echo err >&2; exit 3')).toMatchObject({ ok: false, output: 'out\nerr' })
})

test('long output keeps its end', async () => {
  const { output } = await run('seq 1 20000; echo summary')
  expect(output.length).toBeLessThanOrEqual(6000)
  expect(output.endsWith('20000\nsummary')).toBe(true)
})

test('a stop, a timeout, and a process left behind do not keep the check open', async () => {
  const abort = new AbortController()
  const stopped = run('sleep 30', abort.signal)
  abort.abort()
  expect((await stopped).ok).toBe(false)
  expect(await run('sleep 30', undefined, 100)).toMatchObject({ ok: false, output: expect.stringContaining('stopped this command') })
  expect((await run('sleep 30 & echo done')).ok).toBe(true)
})
