import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { BackgroundCommand } from '../shared/types.ts'
import { type SessionUpdate, type ToolCallInfo, toolTitle } from './acp.ts'

interface Job extends BackgroundCommand { isRunning(): boolean }

/** Claude Code tells no process id, but writes the end of the command into its output file. */
function isOpen(path: string): boolean {
  let file: number | undefined
  try {
    file = openSync(path, 'r')
    const { size } = fstatSync(file), tail = Buffer.alloc(Math.min(size, 100))
    readSync(file, tail, 0, tail.length, size - tail.length)
    return !/\[(exited with code -?\d+|killed)\]\s*$/.test(tail.toString())
  } catch {
    return false
  } finally {
    if (file !== undefined) closeSync(file)
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Commands that an agent left running when it went on or ended its turn. */
export class Background {
  private titles = new Map<string, string>()
  private jobs = new Map<string, Job>()

  /** Returns true when the update starts a command in the background. */
  seen(update: SessionUpdate): boolean {
    if (!update.sessionUpdate.startsWith('tool_call')) return false
    const call = update as unknown as ToolCallInfo
    const title = toolTitle(call)
    if (title) this.titles.set(call.toolCallId, title)
    const isRunning = this.started(update, call)
    if (!isRunning || this.jobs.has(call.toolCallId)) return false
    this.jobs.set(call.toolCallId, { title: this.titles.get(call.toolCallId) ?? 'A command', startedAt: new Date().toISOString(), isRunning })
    return true
  }

  private started(update: SessionUpdate, call: ToolCallInfo): (() => boolean) | null {
    const output = (update._meta as any)?.claudeCode?.toolResponse?.backgroundOutputPath
    if (typeof output === 'string') return () => isOpen(output)
    const text = call.status === 'completed' ? (call.content as { content?: { text?: string } }[] | undefined)?.[0]?.content?.text : undefined
    // OpenCode and Command Code.
    const pid = /^(?:Command moved to the background|Started shell command in the background)[^]*?^PID: (\d+)$/m.exec(text ?? '')?.[1]
    return pid ? () => isAlive(Number(pid)) : null
  }

  /** Forgets commands that ended. Returns true when there was one. */
  sweep(): boolean {
    const before = this.jobs.size
    for (const [id, job] of this.jobs) if (!job.isRunning()) this.jobs.delete(id)
    return this.jobs.size !== before
  }

  list(): BackgroundCommand[] {
    return [...this.jobs.values()].map(({ title, startedAt }) => ({ title, startedAt }))
  }

  clear(): void {
    this.titles.clear()
    this.jobs.clear()
  }
}
