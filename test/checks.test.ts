import { tmpdir } from 'node:os'
import { expect, test } from 'vitest'
import { runCheck } from '../src/main/checks.ts'

const run = (command: string, signal = new AbortController().signal, timeout?: number) => runCheck(command, tmpdir(), process.env, signal, timeout)
/** Runs in the shell of each system. The code must not have double quotes. */
const node = (code: string): string => `node -e "${code}"`
const SLEEP = 'setTimeout(() => {}, 30000)'

test('the exit code decides, and both streams are in the output', async () => {
  expect(await run('echo good')).toMatchObject({ ok: true, output: 'good' })
  expect(await run(node("console.log('out'); setTimeout(() => { console.error('err'); process.exitCode = 3 }, 100)"))).toMatchObject({ ok: false, output: 'out\nerr' })
})

test('long output keeps its end', async () => {
  const { output } = await run(node("for (let i = 1; i <= 20000; i++) console.log(i); console.log('summary')"))
  expect(output.length).toBeLessThanOrEqual(6000)
  expect(output.endsWith('20000\nsummary')).toBe(true)
})

test('a stop, a timeout, and a process left behind do not keep the check open', async () => {
  const abort = new AbortController()
  const stopped = run(node(SLEEP), abort.signal)
  abort.abort()
  expect((await stopped).ok).toBe(false)
  expect(await run(node(SLEEP), undefined, 100)).toMatchObject({ ok: false, output: expect.stringContaining('stopped this command') })
  const leaves = `require('child_process').spawn(process.execPath, ['-e', '${SLEEP}'], { stdio: 'inherit' }).unref(); console.log('done')`
  expect(await run(node(leaves))).toMatchObject({ ok: true, output: 'done' })
})
