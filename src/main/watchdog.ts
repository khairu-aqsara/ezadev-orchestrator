import { type SessionUpdate, type ToolCallInfo, toolTitle } from './acp.ts'

export interface Limits {
  /** Longest silence of an agent that thinks or writes. */
  silence: number
  /** Longest silence while a tool call runs, because a build or a test suite reports nothing until its end. */
  tool: number
  tick: number
  /** Longest wait for a background command of a member after its turn. */
  wait: number
  /** How long an agent has to go on by itself after its command ended. */
  wake: number
  /** Time between two looks at the background commands. */
  sweep: number
}

const MINUTE = 60_000
export const LIMITS: Limits = { silence: 10 * MINUTE, tool: 30 * MINUTE, tick: 5000, wait: 60 * MINUTE, wake: 14_000, sweep: 2000 }

/** Notices an agent that is alive but no longer does anything. */
export class Watchdog {
  private limits: Limits
  private silent = 0
  private questions = 0
  private tools = new Map<string, string>()

  constructor(limits: Limits) {
    this.limits = limits
  }

  seen(update: SessionUpdate): void {
    this.silent = 0
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    const call = update as unknown as ToolCallInfo
    if (call.status === 'completed' || call.status === 'failed') this.tools.delete(call.toolCallId)
    else this.tools.set(call.toolCallId, toolTitle(call) ?? this.tools.get(call.toolCallId) ?? 'A tool')
  }

  /** The tool call that runs now. */
  get tool(): string | undefined {
    return [...this.tools.values()].at(-1)
  }

  /** The user can take any time to answer. */
  async question<T>(answer: Promise<T>): Promise<T> {
    this.questions++
    try {
      return await answer
    } finally {
      this.questions--
      this.silent = 0
    }
  }

  /** Rejects when the agent stays silent for too long. Reports each moment at which it seems to do nothing. */
  async watch<T>(turn: () => Promise<T>, onQuiet?: () => void): Promise<T> {
    this.silent = 0
    this.tools.clear()
    let timer: NodeJS.Timeout | undefined
    const stuck = new Promise<never>((_, reject) => {
      // Counts ticks and not the clock, so that the sleep of the computer is not a silence.
      timer = setInterval(() => {
        if (this.questions) return
        this.silent += this.limits.tick
        const { tool } = this
        if (tool === undefined && this.silent >= 2 * this.limits.tick) onQuiet?.()
        const limit = tool === undefined ? this.limits.silence : this.limits.tool
        if (this.silent < limit) return
        const time = `${Math.round(limit / MINUTE)} minutes`
        reject(new Error(tool === undefined ? `The agent gave no sign of life for ${time}.` : `The agent got no result for ${time} from: ${tool}`))
      }, this.limits.tick)
    })
    try {
      return await Promise.race([turn(), stuck])
    } finally {
      clearInterval(timer)
    }
  }
}
