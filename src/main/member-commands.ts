import type { SessionUpdate } from './acp.ts'
import { Background } from './background.ts'
import type { BackgroundCommand } from '../shared/types.ts'
import type { Limits, Watchdog } from './watchdog.ts'

/** A member that only passes the time until its command ends. */
const POLLS = /^(\w+: )?sleep \d/

/** The background commands of one run of a member, and the wait for them after its turn. */
export class MemberCommands {
  private background = new Background()
  private watchdog: Watchdog
  private limits: Limits
  private changed: () => void
  /** The turn is over, and the app waits for a command. */
  private between = false
  /** The agent went on by itself, because a command ended. */
  private awake = false
  private endedAt = 0
  /** Claude Code tells the cost at the end of each turn. For the others, silence is the only sign of the end. */
  private tellsEnd = false
  private finish = (): void => {}
  private interrupt = (): void => {}
  private sweeper?: NodeJS.Timeout

  constructor(watchdog: Watchdog, limits: Limits, changed: () => void) {
    this.watchdog = watchdog
    this.limits = limits
    this.changed = changed
  }

  seen(update: SessionUpdate): void {
    if ((update._meta as { claudeCode?: object } | undefined)?.claudeCode) this.tellsEnd = true
    const works = update.sessionUpdate === 'tool_call' || (/^agent_(message|thought)_chunk$/.test(update.sessionUpdate) && !!update.content?.text?.trim())
    // Late updates of the turn that just ended do not count.
    if (works && this.between && !this.awake && Date.now() - this.endedAt > this.limits.sweep) {
      this.awake = true
      this.interrupt()
      this.changed()
    }
    if (this.background.seen(update)) {
      clearInterval(this.sweeper)
      this.sweeper = setInterval(() => {
        if (this.background.sweep()) this.changed()
        if (!this.list().length) clearInterval(this.sweeper)
      }, this.limits.sweep)
      this.sweeper.unref()
      this.changed()
    }
    if (this.awake && (update.cost as { amount?: number } | undefined)?.amount !== undefined) this.finish()
  }

  list(): BackgroundCommand[] {
    return this.background.list()
  }

  get waiting(): boolean {
    return (this.between && !this.awake) || (this.list().length > 0 && POLLS.test(this.watchdog.tool ?? ''))
  }

  /**
   * Waits after a turn. "worked" means that the agent went on by itself and is done with that, "ended" that all commands ended and
   * the agent does not know it, and "overdue" that a command still runs after the longest wait.
   */
  async wait(): Promise<'worked' | 'ended' | 'overdue'> {
    const over = new Promise<void>((r) => { this.finish = r })
    this.between = true
    this.endedAt = Date.now()
    this.changed()
    try {
      // Counts steps and not the clock, so that the sleep of the computer is not a wait.
      for (let waited = 0, idle = 0; ;) {
        await new Promise<void>((r) => { this.interrupt = r; setTimeout(r, this.limits.sweep).unref() })
        if (this.awake) {
          await this.watchdog.watch(() => over, () => { if (!this.tellsEnd) this.finish() })
          return 'worked'
        }
        if (this.background.sweep()) this.changed()
        if (this.list().length) idle = 0
        // Claude Code and OpenCode need a moment before they go on.
        else if ((idle += this.limits.sweep) >= this.limits.wake) return 'ended'
        if ((waited += this.limits.sweep) >= this.limits.wait && this.list().length) return 'overdue'
      }
    } finally {
      this.between = this.awake = false
      this.changed()
    }
  }

  /** Ends a wait early, because the user stopped the work. */
  stop(): void {
    this.awake = this.between
    this.finish()
    this.interrupt()
  }

  /** Returns the commands that end with the agent. */
  close(): string[] {
    clearInterval(this.sweeper)
    this.background.sweep()
    const left = this.list().map((c) => c.title)
    this.background.clear()
    return left
  }
}
