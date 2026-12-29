import { existsSync } from 'node:fs'
import { type IPty, spawn } from 'node-pty'
import type { TerminalOutput, TerminalStart } from '../shared/types.ts'
import { onWindows } from './processes.ts'

/** How much output a window gets back when it shows a terminal again. */
const KEPT = 200_000
/** A command that floods the terminal waits after this much, until the window got it. */
const FLOOD = 128_000

interface Terminal {
  pty: IPty
  /** The latest output, for a window that opens later. */
  kept: string
  /** Output that the window has not received yet. */
  pending: string
  /** Number of characters since the start, without the pending ones. */
  end: number
}

/** One login shell per project. It goes on while the window does not show it. */
export class Terminals {
  private open = new Map<number, Terminal>()
  private env: Record<string, string | undefined>
  private send: (output: TerminalOutput) => void

  constructor(env: Record<string, string | undefined>, send: (output: TerminalOutput) => void) {
    // An app that Finder starts has no language, and then the shell breaks characters outside of ASCII.
    this.env = { LANG: 'en_US.UTF-8', ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
    this.send = send
  }

  /** Starts the shell of a project, or returns the one that runs. */
  start(projectId: number, cwd: string, cols: number, rows: number): TerminalStart {
    const running = this.open.get(projectId)
    if (running) {
      this.flush(projectId, running)
      running.pty.resize(cols, rows)
      return { output: running.kept, end: running.end }
    }
    if (!existsSync(cwd)) throw new Error(`The project folder is missing: ${cwd}`)
    const [shell, args] = onWindows() ? ['powershell.exe', []] : [this.env.SHELL ?? '/bin/zsh', ['-l']]
    const pty = spawn(shell, args, { name: 'xterm-256color', cwd, cols, rows, env: this.env })
    const terminal: Terminal = { pty, kept: '', pending: '', end: 0 }
    this.open.set(projectId, terminal)
    pty.onData((data) => {
      // Many small pieces would each cost a message to the window.
      if (!terminal.pending) setTimeout(() => this.flush(projectId, terminal), 16)
      terminal.pending += data
      if (terminal.pending.length > FLOOD) pty.pause()
    })
    pty.onExit(() => {
      this.flush(projectId, terminal)
      // After a close, a new shell can already have the place.
      if (this.open.get(projectId) !== terminal) return
      this.open.delete(projectId)
      this.send({ projectId, data: '', end: terminal.end, ended: true })
    })
    return { output: '', end: 0 }
  }

  write(projectId: number, data: string): void {
    this.open.get(projectId)?.pty.write(data)
  }

  resize(projectId: number, cols: number, rows: number): void {
    this.open.get(projectId)?.pty.resize(cols, rows)
  }

  close(projectId: number): void {
    const terminal = this.open.get(projectId)
    this.open.delete(projectId)
    terminal?.pty.kill()
  }

  closeAll(): void {
    for (const id of [...this.open.keys()]) this.close(id)
  }

  private flush(projectId: number, terminal: Terminal): void {
    const data = terminal.pending
    if (!data) return
    terminal.pending = ''
    terminal.end += data.length
    terminal.kept += data
    // A cut inside a line could leave half of a control sequence.
    if (terminal.kept.length > KEPT * 2) terminal.kept = terminal.kept.slice(terminal.kept.indexOf('\n', terminal.kept.length - KEPT) + 1)
    if (this.open.get(projectId) === terminal) this.send({ projectId, data, end: terminal.end, ended: false })
    terminal.pty.resume()
  }
}
