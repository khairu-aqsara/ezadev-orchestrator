import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { endTree, launchable, onWindows } from './processes.ts'
import { type Attachment, type PlanLimit, SHOWN_IMAGES, type Upload, type Usage } from '../shared/types.ts'

export interface LaunchSpec {
  command: string
  args: string[]
  env: Record<string, string | undefined>
}

export interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface ToolCallInfo {
  toolCallId: string
  /** Only Claude Code and OpenCode send it. */
  name?: string
  title?: string
  kind?: string
  status?: string
  rawInput?: unknown
  locations?: { path: string }[]
  content?: unknown[]
}

/** The command when there is one, because agents give their shell calls vague titles. */
/** What a tool call does, in one line. Paths in the project are relative to it. */
export function toolTitle(call: ToolCallInfo, cwd?: string): string | undefined {
  const input = (call.rawInput ?? {}) as Record<string, unknown>
  if (typeof input.command === 'string' && input.command) return input.command
  let title = call.title
  const path = input.file_path ?? input.filePath ?? input.path
  // Command Code cuts off long paths, and OpenCode names only the tool.
  if (title && typeof path === 'string' && (call.kind === 'read' || call.kind === 'edit') && !title.includes(basename(path)))
    title = `${title[0].toUpperCase()}${title.slice(1).split(/[:\s]/)[0]} ${path}`
  return (cwd ? title?.replaceAll(`${cwd}/`, '') : title) || undefined
}

const IMAGE_FILES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

/** The image file that a tool call reads. */
export function imagePath(call: ToolCallInfo, cwd: string): string | undefined {
  const input = (call.rawInput ?? {}) as Record<string, unknown>
  const path = input.file_path ?? input.filePath ?? input.path ?? call.locations?.[0]?.path
  return call.kind === 'read' && typeof path === 'string' && extname(path).toLowerCase() in IMAGE_FILES ? resolve(cwd, path) : undefined
}

/** The images of a finished tool call. Command Code sends only the path, and a browser tool sends only the data. */
export function toolImages(call: ToolCallInfo, path?: string): Upload[] {
  const sent = ((call.content ?? []) as { content?: { type: string; mimeType: string; data: string } }[])
    .flatMap(({ content: c }) => (c?.type === 'image' && SHOWN_IMAGES.includes(c.mimeType) ? [{ mime: c.mimeType, data: new Uint8Array(Buffer.from(c.data, 'base64')) }] : []))
  if (path && existsSync(path)) return [{ name: basename(path), mime: IMAGE_FILES[extname(path).toLowerCase()], path }]
  return sent.map((image) => ({ name: path ? basename(path) : `image.${image.mime.slice(6)}`, path: '', ...image }))
}

export interface SessionUpdate {
  sessionUpdate: string
  content?: { type: string; text?: string }
  [key: string]: unknown
}

export interface ConfigOption {
  id: string
  name: string
  category?: string
  currentValue?: string
  options?: { value?: string; name: string; description?: string; options?: { value: string; name: string; description?: string }[] }[]
}

export interface SessionInfo {
  sessionId: string
  configOptions?: ConfigOption[]
  modes?: { currentModeId: string; availableModes: { id: string; name: string }[] }
}

export interface SessionParams {
  cwd: string
  mcpServers: ({ type: 'http'; name: string; url: string; headers: [] } | { name: string; command: string; args: string[]; env: [] })[]
  [key: string]: unknown
}

export interface AcpHandlers {
  onUpdate(update: SessionUpdate): void
  /** Returns true to allow the tool call once, false to reject it. */
  onPermission(toolCall: ToolCallInfo): Promise<boolean>
}

interface RpcMessage {
  id?: number | string
  method?: string
  params?: any
  result?: any
  error?: { code: number; message: string; data?: unknown }
}

/** Agents count the cache apart from the input or inside it. Only the total means the same for all. */
export function toUsage(raw: { totalTokens?: number; cachedReadTokens?: number; outputTokens?: number } | null | undefined): Usage | null {
  return raw?.totalTokens ? { tokens: raw.totalTokens, cachedTokens: raw.cachedReadTokens ?? 0, outputTokens: raw.outputTokens ?? 0 } : null
}

const WINDOWS = { five_hour: '5 hours', seven_day: 'Week' }

/** The plan limits in an update of Claude Code. Null when the update has none. */
export function toLimits(update: SessionUpdate): PlanLimit['windows'] | null {
  const known = (update._meta as any)?.['_claude/rateLimit']?.unifiedWindows
  const windows = Object.entries(WINDOWS).flatMap(([key, name]) => {
    const w = known?.[key]
    return typeof w?.utilization === 'number' && typeof w.resetsAt === 'number' ? [{ name, used: w.utilization, resetsAt: w.resetsAt * 1000 }] : []
  })
  return windows.length ? windows : null
}

const STARTUP_TIMEOUT_MS = 90_000

/** One agent process that speaks ACP v1 (newline-delimited JSON-RPC) over stdio. */
export class AcpConnection {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  private nextId = 1
  private stderrTail = ''
  private muted = false
  private capabilities: any = {}
  private exitError: Error | null = null
  private handlers: AcpHandlers

  constructor(spec: LaunchSpec, cwd: string, handlers: AcpHandlers) {
    this.handlers = handlers
    // A process group of its own, so close() also stops the servers the agent started.
    const { command, args, shell } = launchable(spec.command, spec.args)
    this.child = spawn(command, args, { cwd, env: spec.env as NodeJS.ProcessEnv, shell, detached: !onWindows(), windowsHide: true })
    this.child.stderr.on('data', (d) => (this.stderrTail = (this.stderrTail + d).slice(-2000)))
    this.child.stdin.on('error', () => {})
    this.child.on('error', (e) => this.fail(e))
    this.child.on('exit', (code, signal) =>
      this.fail(new Error(`Agent process stopped (${signal ?? code}). ${this.stderrTail.trim().slice(-600)}`))
    )
    createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line))
  }

  async initialize(): Promise<void> {
    const res = await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'ezadev-orchestrator', version: '0.1.0' }
      },
      STARTUP_TIMEOUT_MS
    )
    this.capabilities = res.agentCapabilities ?? {}
  }

  newSession(params: SessionParams): Promise<SessionInfo> {
    return this.request('session/new', params, STARTUP_TIMEOUT_MS)
  }

  async resumeSession(sessionId: string, params: SessionParams): Promise<SessionInfo> {
    const method = this.capabilities.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
    // session/load replays the old transcript as updates. The app already has it.
    this.muted = true
    try {
      const res = await this.request(method, { ...params, sessionId }, STARTUP_TIMEOUT_MS)
      return { ...res, sessionId }
    } finally {
      this.muted = false
    }
  }

  setConfigOption(sessionId: string, configId: string, value: string): Promise<{ configOptions?: ConfigOption[] }> {
    return this.request('session/set_config_option', { sessionId, configId, value }, STARTUP_TIMEOUT_MS)
  }

  setMode(sessionId: string, modeId: string): Promise<void> {
    return this.request('session/set_mode', { sessionId, modeId }, STARTUP_TIMEOUT_MS)
  }

  /** Runs one turn. The usage is null when the agent does not tell it. */
  async prompt(sessionId: string, text: string, files: Attachment[] = []): Promise<{ usage: Usage | null; cancelled: boolean }> {
    const shown = files.flatMap((f): object[] => {
      if (!SHOWN_IMAGES.includes(f.mime)) return [{ type: 'resource_link', uri: pathToFileURL(f.path).href, name: f.name, mimeType: f.mime }]
      const shown = f.smaller ?? f.path
      // The user can move the file before the turn starts.
      if (!this.capabilities.promptCapabilities?.image || !existsSync(shown)) return []
      return [{ type: 'image', mimeType: f.smaller ? 'image/jpeg' : f.mime, data: readFileSync(shown, 'base64') }]
    })
    const res = await this.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }, ...shown] })
    return { usage: toUsage(res.usage), cancelled: res.stopReason === 'cancelled' }
  }

  cancel(sessionId: string): void {
    this.send({ method: 'session/cancel', params: { sessionId } })
  }

  async discardSession(sessionId: string): Promise<void> {
    const caps = this.capabilities.sessionCapabilities ?? {}
    if (caps.delete) await this.request('session/delete', { sessionId }, 5000).catch(() => {})
    else if (caps.close) await this.request('session/close', { sessionId }, 5000).catch(() => {})
  }

  close(): void {
    this.fail(new Error('The connection was closed.'))
    if (onWindows()) return endTree(this.child)
    const { pid } = this.child
    if (!pid) return
    const groups = [pid, ...this.otherGroups(pid)]
    const signal = (sig: NodeJS.Signals): void => {
      for (const group of groups) try { process.kill(-group, sig) } catch { /* The group is already gone. */ }
    }
    signal('SIGTERM')
    setTimeout(() => signal('SIGKILL'), 3000).unref()
  }

  /** Agents start shell commands in process groups of their own, and Command Code leaves them running when it ends. */
  private otherGroups(root: number): number[] {
    try {
      const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
      const family = new Set([root])
      for (let size = 0; size !== family.size;) {
        size = family.size
        for (const [pid, parent] of rows) if (family.has(parent)) family.add(pid)
      }
      // Only groups that a member of the family leads.
      return rows.filter(([pid, , group]) => pid === group && pid !== root && family.has(pid)).map(([pid]) => pid)
    } catch {
      return []
    }
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (this.exitError) return Promise.reject(this.exitError)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            this.pending.delete(id)
            reject(new Error(`${method} did not answer in ${timeoutMs / 1000}s. ${this.stderrTail.trim().slice(-400)}`))
          }, timeoutMs)
        : undefined
      const done = <T>(fn: (v: T) => void) => (v: T) => {
        clearTimeout(timer)
        fn(v)
      }
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) })
      this.send({ id, method, params })
    })
  }

  private send(msg: RpcMessage): void {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }

  private receive(line: string): void {
    let msg: RpcMessage
    try {
      msg = JSON.parse(line)
    } catch {
      return // Some agents print plain log lines on stdout.
    }
    if (msg.method === undefined) {
      const waiter = this.pending.get(msg.id as number)
      if (!waiter) return
      this.pending.delete(msg.id as number)
      if (msg.error) {
        const detail = msg.error.data ? ` ${JSON.stringify(msg.error.data)}` : ''
        waiter.reject(new Error(`${msg.error.message}${detail}`.slice(0, 1000)))
      } else waiter.resolve(msg.result ?? {})
      return
    }
    if (msg.method === 'session/update') {
      if (!this.muted) this.handlers.onUpdate(msg.params.update)
    } else if (msg.method === 'session/request_permission') {
      void this.answerPermission(msg)
    } else if (msg.id !== undefined) {
      this.send({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
    }
  }

  private async answerPermission(msg: RpcMessage): Promise<void> {
    const options: PermissionOption[] = msg.params.options
    const allow = await this.handlers.onPermission(msg.params.toolCall).catch(() => false)
    const wanted = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
    const option = wanted.map((k) => options.find((o) => o.kind === k)).find(Boolean)
    this.send({
      id: msg.id,
      result: { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
    })
  }

  private fail(error: Error): void {
    if (this.exitError) return
    this.exitError = error
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
  }
}
