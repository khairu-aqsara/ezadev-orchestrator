import { spawn } from 'node:child_process'
import { endTree, onWindows } from './processes.ts'

export interface CheckResult {
  ok: boolean
  /** The end of the output, where tools print their summary. */
  output: string
  seconds: number
}

const MAX_OUTPUT = 6000
const TIMEOUT_MS = 10 * 60_000

/** Runs one check command that the user set for a project. */
export function runCheck(command: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<CheckResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let output = '', timedOut = false
    // A process group of its own, so that a stop also reaches what the command started.
    const child = spawn(command, { shell: true, cwd, env: { ...env, NO_COLOR: '1' }, detached: !onWindows(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const kill = (): void => {
      if (onWindows()) return endTree(child)
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // The group is already gone.
      }
    }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
    const settle = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', kill)
    }
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding('utf8').on('data', (d: string) => (output = (output + d).slice(-MAX_OUTPUT)))
    child.on('error', (e) => { settle(); reject(e) })
    // A server that the command left behind would keep the output open.
    child.on('exit', () => {
      if (!onWindows()) return kill()
      // Windows cannot find what an ended command left behind, so the app only stops listening to it.
      setTimeout(() => { child.stdout.destroy(); child.stderr.destroy() }, 500)
    })
    child.on('close', (code) => {
      settle()
      if (timedOut) output += `\nThe app stopped this command after ${timeoutMs / 1000} seconds.`
      resolve({ ok: code === 0 && !timedOut, output: output.trim(), seconds: Math.round((Date.now() - started) / 1000) })
    })
    if (signal.aborted) kill()
    else signal.addEventListener('abort', kill)
  })
}
