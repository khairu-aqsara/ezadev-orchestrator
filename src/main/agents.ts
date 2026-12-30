import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AcpConnection, type ConfigOption, type LaunchSpec, type SessionInfo, type SessionParams, type SessionUpdate, toolTitle, type ToolCallInfo } from './acp.ts'
import { CODEX_MODE, CodexCalls } from './codex.ts'
import type { AgentHandle, AgentRunner, OpenOptions } from './engine.ts'
import type { BoardServer } from './mcp.ts'
import { usesCodeGraph } from './guard.ts'
import { launchable, onWindows } from './processes.ts'
import { BOARD_SERVER } from './policy.ts'
import type { Instructions } from './instructions.ts'
import type { Agent, AgentChoice, AgentOptions, Choice, Settings, Tools, Usage } from '../shared/types.ts'

type Env = Record<string, string | undefined>

/** An app that Finder starts gets a bare PATH. The login shell knows where the agents are. */
export function loginShellEnv(): Promise<Env> {
  // On Windows, each app gets the full PATH.
  if (onWindows()) return Promise.resolve(process.env)
  return new Promise((resolve) => {
    const mark = '__EZADEV_ENV__'
    execFile(process.env.SHELL ?? '/bin/zsh', ['-ilc', `printf ${mark}; /usr/bin/env -0; printf ${mark}`],
      { timeout: 15_000, maxBuffer: 4_000_000 }, (error, stdout) => {
        const body = stdout?.split(mark)[1]
        if (!body) {
          console.error('Could not read the login shell environment', error?.message)
          return resolve(process.env)
        }
        resolve(Object.fromEntries(body.split('\0').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])))
      })
  })
}

/** Variables of a Claude Code session that started this app would leak into the agents. */
export function clean(env: Env): Env {
  return Object.fromEntries(Object.entries(env)
    .filter(([k]) => !/^(CLAUDECODE$|CLAUDE_|ELECTRON_|VITE_)/.test(k))
    // Windows writes it as "Path", and a copy of the environment no longer ignores the case.
    .map(([k, v]) => [onWindows() && /^path$/i.test(k) ? 'PATH' : k, v]))
}

function which(name: string, env: Env): string | null {
  // On Windows, npm also adds a file without an ending, which only a Unix shell can run.
  const files = onWindows() ? ['.exe', '.cmd', '.bat'].map((ending) => name + ending) : [name]
  for (const dir of (env.PATH ?? '').split(delimiter)) for (const file of files) if (dir && existsSync(join(dir, file))) return join(dir, file)
  return null
}

export function findAgents(env: Env, home = homedir()): Agent[] {
  const found: Agent[] = []
  const claude = which('claude', env)
  if (claude) {
    if (existsSync(join(home, '.claude'))) found.push({ id: 'claude', kind: 'claude', label: 'Claude Code', command: claude })
    for (const dir of readdirSync(home).filter((d) => d.startsWith('.claude-') && existsSync(join(home, d, '.claude.json'))))
      found.push({
        id: `claude:${dir}`, kind: 'claude', label: `Claude Code (${dir.slice('.claude-'.length)})`, command: claude, configDir: join(home, dir)
      })
  }
  const opencode = which('opencode', env)
  if (opencode) found.push({ id: 'opencode', kind: 'opencode', label: 'OpenCode', command: opencode })
  // "cmd" alone is a common name, so look for the full one.
  const cmd = which('commandcode', env)
  if (cmd) found.push({ id: 'cmd', kind: 'cmd', label: 'Command Code', command: cmd })
  const codex = which('codex', env)
  if (codex) found.push({ id: 'codex', kind: 'codex', label: 'Codex', command: codex })
  return found
}

const firstLine = (path: string, options: string[], env: Env): Promise<string | null> => new Promise((resolve) => {
  const { command, args, shell } = launchable(path, options)
  execFile(command, args, { env: env as NodeJS.ProcessEnv, timeout: 10_000, shell, windowsHide: true }, (_, stdout) => resolve(stdout?.trim().split('\n')[0].trim() || null))
})

/** Looks for the optional tools. Another program is also called "rtk", and only the right one can rewrite a command. */
export async function findTools(env: Env): Promise<Tools> {
  const codegraph = which('codegraph', env), rtk = which('rtk', env)
  const version = async (path: string | null) => path && firstLine(path, ['--version'], env)
  const isRtk = rtk && (await firstLine(rtk, ['rewrite', 'git status'], env)) === 'rtk git status'
  const [graph, killer] = await Promise.all([version(codegraph), version(isRtk ? rtk : null)])
  return { codegraph: graph || null, rtk: killer?.replace(/^rtk /, '') || null }
}

const listed = (option: ConfigOption | undefined): (Choice & { description?: string })[] =>
  (option?.options ?? []).flatMap((o) => (o.options ? o.options : o.value !== undefined ? [{ value: o.value, name: o.name, description: o.description }] : []))
const offers = (option: ConfigOption | undefined, value: string): boolean => listed(option).some((c) => c.value === value)

const flatten = (option: ConfigOption | undefined): Choice[] =>
  listed(option)
    .filter((c) => c.value !== 'default') // The app has its own entry for the default.
    .map(({ value, name }) => ({ value, name }))

const byCategory = (info: SessionInfo, category: string): ConfigOption | undefined =>
  info.configOptions?.find((o) => o.category === category)

/** The name of the model that a session really uses, also when the user left the choice to the agent. */
export function modelName(option: ConfigOption | undefined): string {
  const current = listed(option).find((c) => c.value === option?.currentValue)
  // Claude calls its own choice "Default" and names the model in the description.
  return (current?.value === 'default' && current.description) || current?.name || option?.currentValue || ''
}

/** For one answer without tools. */
const ASK_MS = 3 * 60_000

/** Models often put a code block around a text that the user will copy. */
const withoutFence = (text: string): string => /^```\w*\n([\s\S]*?)\n?```$/.exec(text.trim())?.[1].trim() ?? text.trim()

/** So that an agent cannot repeat a refused call forever. */
const MAX_REFUSALS = 10

const addUsage = (a: Usage | null, b: Usage | null): Usage | null =>
  a && b ? { tokens: a.tokens + b.tokens, cachedTokens: a.cachedTokens + b.cachedTokens, outputTokens: a.outputTokens + b.outputTokens } : a ?? b

export class LocalAgents implements AgentRunner {
  readonly agents: Agent[]
  private env: Env
  private boardServer: BoardServer
  private adapters: Record<'claude' | 'codex', string>
  private probeDir: string
  private pluginPath: string
  private instructions: Instructions
  private settings: () => Pick<Settings, 'codegraph' | 'rtk'>
  /** The model that each agent uses when the user chose none. */
  private defaultModels = new Map<string, string | undefined>()

  constructor(options: { env: Env; boardServer: BoardServer; adapters: Record<'claude' | 'codex', string>; probeDir: string; pluginPath: string; instructions: Instructions; settings(): Pick<Settings, 'codegraph' | 'rtk'> }) {
    this.pluginPath = options.pluginPath
    this.instructions = options.instructions
    this.settings = options.settings
    this.env = clean(options.env)
    this.boardServer = options.boardServer
    this.adapters = options.adapters
    this.probeDir = options.probeDir
    this.agents = findAgents(this.env)
  }

  /** An installation can add a folder to the PATH, so this reads the shell again. */
  async tools(): Promise<Tools> {
    this.env = clean(await loginShellEnv())
    return findTools(this.env)
  }

  private required(name: 'codegraph' | 'rtk', label: string): string | null {
    if (!this.settings()[name]) return null
    const path = which(name, this.env)
    if (!path) throw new Error(`${label} is switched on, and it is not installed. Install it or switch it off in Settings, Tools.`)
    return path
  }

  /** The profile of the user can have the hook of RTK already. */
  private hasRtkHook(agent: Agent): boolean {
    try {
      return readFileSync(join(agent.configDir ?? join(homedir(), '.claude'), 'settings.json'), 'utf8').includes('rtk hook')
    } catch {
      return false
    }
  }

  label(agentId: string): string {
    return this.agents.find((a) => a.id === agentId)?.label ?? agentId
  }

  private agent(id: string): Agent {
    const agent = this.agents.find((a) => a.id === id)
    if (!agent) throw new Error(`Agent "${id}" is not installed on this computer. Choose another one.`)
    return agent
  }

  private launch(agent: Agent, extra: Env = {}): LaunchSpec {
    if (agent.kind === 'claude' || agent.kind === 'codex') {
      const node = which('node', this.env)
      if (!node) throw new Error(`Node.js is required to run ${agent.label} here, and it is not in the PATH of your shell.`)
      const args = [this.adapters[agent.kind]]
      // The team does the work of subagents. The mode has this name because Codex expects a sandbox around it, and this app has none.
      if (agent.kind === 'codex') return {
        command: node, args,
        env: { ...this.env, ...extra, CODEX_PATH: agent.command, CODEX_ACP_EXTERNAL_SANDBOX: 'true', CODEX_CONFIG: JSON.stringify({ agents: { enabled: false } }) }
      }
      return {
        command: node, args,
        env: { ...this.env, ...extra, CLAUDE_CODE_EXECUTABLE: agent.command, ...(agent.configDir ? { CLAUDE_CONFIG_DIR: agent.configDir } : {}) }
      }
    }
    if (agent.kind === 'opencode') {
      const permission = { edit: 'ask', bash: 'ask', task: 'deny' }
      return { command: agent.command, args: ['acp'], env: { ...this.env, ...extra, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission, plugin: [pathToFileURL(this.pluginPath).href] }) } }
    }
    return { command: agent.command, args: ['acp'], env: this.env }
  }

  /** Models and efforts that the agent offers. */
  async options(agentId: string): Promise<AgentOptions> {
    const info = await this.probe(agentId)
    return { models: flatten(byCategory(info, 'model')), efforts: flatten(byCategory(info, 'thought_level')) }
  }

  /** Opens one empty session, because only a session lists the options. */
  private async probe(agentId: string): Promise<SessionInfo> {
    mkdirSync(this.probeDir, { recursive: true })
    const connection = new AcpConnection(this.launch(this.agent(agentId)), this.probeDir, { onUpdate() {}, onPermission: async () => false })
    try {
      await connection.initialize()
      const info = await this.newSession(connection, this.agent(agentId), { cwd: this.probeDir, mcpServers: [] })
      await connection.discardSession(info.sessionId)
      this.defaultModels.set(agentId, byCategory(info, 'model')?.currentValue)
      return info
    } finally {
      connection.close()
    }
  }

  private newSession(connection: AcpConnection, agent: Agent, params: SessionParams): Promise<SessionInfo> {
    return connection.newSession(params).catch((e) => {
      throw agent.kind === 'codex' && /^Authentication required/.test(e.message) ? new Error('Codex is not signed in. Run "codex login" in a terminal, then try again.') : e
    })
  }

  /** One question in an empty session outside the project. The agent gets no tools, or the app refuses them. */
  async ask(choice: AgentChoice, text: string): Promise<{ text: string; sessionId: string; model: string; usage: Usage | null; cost: number | null }> {
    const agent = this.agent(choice.agentId)
    mkdirSync(this.probeDir, { recursive: true })
    const spec = this.launch(agent)
    // OpenCode allows MCP tools of the user by default.
    if (agent.kind === 'opencode') spec.env = { ...spec.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { '*': 'deny' } }) }
    let answer = '', cost: number | null = null
    const connection = new AcpConnection(spec, this.probeDir, {
      onPermission: async () => false,
      onUpdate: (update) => {
        // Text before a tool call is not the answer.
        if (update.sessionUpdate === 'tool_call') answer = ''
        if (update.sessionUpdate === 'agent_message_chunk') answer += update.content?.text ?? ''
        if (update.sessionUpdate === 'usage_update') cost = (update.cost as { amount?: number } | undefined)?.amount ?? cost
      }
    })
    let late = false
    const timer = setTimeout(() => { late = true; connection.close() }, ASK_MS)
    try {
      await connection.initialize()
      const info = await this.newSession(connection, agent, {
        cwd: this.probeDir, mcpServers: [],
        ...(agent.kind === 'claude' && { _meta: { claudeCode: { options: { tools: [], strictMcpConfig: true } } } })
      })
      await this.setAskingMode(connection, agent, info)
      await this.choose(connection, info, 'model', choice.model)
      if (offers(byCategory(info, 'thought_level'), choice.effort)) await this.choose(connection, info, 'thought_level', choice.effort)
      const { usage } = await connection.prompt(info.sessionId, text)
      await connection.discardSession(info.sessionId)
      if (!answer.trim()) throw new Error(`${agent.label} gave no answer. Try again.`)
      return { text: withoutFence(answer), sessionId: info.sessionId, model: modelName(byCategory(info, 'model')), usage, cost }
    } catch (e) {
      throw late ? new Error(`${agent.label} did not answer in ${ASK_MS / 60_000} minutes. Try again.`) : e
    } finally {
      clearTimeout(timer)
      connection.close()
    }
  }

  /** The mode that asks. Without it a profile in "auto" pushes to a remote with no question. */
  private async setAskingMode(connection: AcpConnection, agent: Agent, info: SessionInfo): Promise<void> {
    const has = (mode: string): boolean => !!info.modes?.availableModes.some((m) => m.id === mode)
    if (has('default')) await connection.setMode(info.sessionId, 'default')
    if (agent.kind !== 'codex') return
    if (!has(CODEX_MODE)) throw new Error('Codex does not offer the mode in which it asks before each command and edit, so this app cannot use it. A rule of your organization or an update of Codex can cause this.')
    await connection.setMode(info.sessionId, CODEX_MODE)
  }

  async open(options: OpenOptions): Promise<AgentHandle> {
    const agent = this.agent(options.role.agentId)
    const codegraph = this.required('codegraph', 'CodeGraph'), rtk = this.required('rtk', 'RTK')
    const seat = this.boardServer.register(options.actor, options.onPermission)
    const guardUrl = `${seat.url}/guard`
    const calls = agent.kind === 'codex' ? new CodexCalls() : null
    let refused = false
    const connection = new AcpConnection(this.launch(agent, { EZADEV_PERMISSION_URL: `${seat.url}/permission`, ...(codegraph && { EZADEV_GUARD_URL: guardUrl }), ...(rtk && { EZADEV_RTK: rtk }) }), options.cwd, {
      onPermission: async (call) => {
        const allowed = await options.onPermission(calls?.read(call) ?? call)
        refused ||= !allowed
        return allowed
      },
      onUpdate: (sent) => {
        const update = calls && sent.sessionUpdate.startsWith('tool_call') ? calls.read(sent as SessionUpdate & ToolCallInfo) : sent
        // Command Code has no hook for one run, and the app sets none for Codex, so it learns it from here.
        const call = update as unknown as ToolCallInfo
        if (update.sessionUpdate.startsWith('tool_call') && usesCodeGraph({ tool: toolTitle(call) ?? '', input: (call.rawInput ?? {}) as Record<string, unknown> })) options.actor.usedCodeGraph = true
        options.onUpdate(update)
      }
    })
    const close = (): void => {
      seat.release()
      connection.close()
    }
    try {
      await connection.initialize()
      const role = this.instructions.system(options.role, seat.codeIndex, rtk !== null)
      const hook = (matcher: string, command: string) => ({ matcher, hooks: [{ type: 'command', command, timeout: 10 }] })
      const hooks = [
        ...(codegraph ? [hook('', `curl -s -m 8 --data-binary @- ${guardUrl}`)] : []),
        ...(rtk && !this.hasRtkHook(agent) ? [hook('Bash', 'rtk hook claude')] : [])
      ]
      const params: SessionParams = {
        cwd: options.cwd, mcpServers: [
          { type: 'http', name: BOARD_SERVER, url: seat.url, headers: [] },
          ...(codegraph && seat.codeIndex === 'ready' ? [{ name: 'codegraph', command: codegraph, args: ['serve', '--mcp', '--path', options.cwd], env: [] as [] }] : [])
        ],
        ...(agent.kind === 'claude' && {
          // "append" keeps the default prompt of Claude Code and its CLAUDE.md.
          _meta: { systemPrompt: { append: role }, claudeCode: { options: { disallowedTools: ['Task', 'Agent', 'Workflow'], settings: { hooks: { PreToolUse: hooks } } } } }
        }),
        ...(agent.kind === 'codex' && { systemPrompt: { mode: 'append', content: [{ type: 'text', text: role }] } })
      }
      let info: SessionInfo | null = null
      let resumed = false
      if (options.sessionId) {
        info = await connection.resumeSession(options.sessionId, params).catch((e) => {
          console.error(`Could not resume session ${options.sessionId}`, e.message)
          return null
        })
        resumed = info !== null
      }
      if (!info) {
        info = await this.newSession(connection, agent, params)
        this.defaultModels.set(agent.id, byCategory(info, 'model')?.currentValue)
      }
      const { sessionId } = info
      if (agent.kind === 'opencode' && !seat.asks()) throw new Error('OpenCode did not load the plugin of this app, so it would use MCP tools without asking you. An update of OpenCode can cause this.')
      await this.setAskingMode(connection, agent, info)
      let { model, effort } = options.role
      if (resumed) {
        // An old session keeps its last choice, also after the user went back to the default.
        if (!model && !this.defaultModels.has(agent.id)) await this.probe(agent.id)
        model ||= this.defaultModels.get(agent.id) ?? ''
        effort ||= 'default'
      }
      await this.choose(connection, info, 'model', model)
      // Another model can offer other efforts.
      if (offers(byCategory(info, 'thought_level'), effort)) await this.choose(connection, info, 'thought_level', effort)

      let preamble = agent.kind === 'claude' || agent.kind === 'codex' || resumed ? '' : `<role_instructions>\n${role}\n</role_instructions>\n\n`
      return {
        sessionId, resumed, close, model: modelName(byCategory(info, 'model')),
        prompt: async (text, files) => {
          const full = preamble + text
          preamble = ''
          refused = false
          let { usage, cancelled } = await connection.prompt(sessionId, full, files)
          // Codex ends its turn when a command or an edit is refused, and the other agents go on without it.
          for (let again = 0; calls && cancelled && refused && again < MAX_REFUSALS; again++) {
            refused = false
            const next = await connection.prompt(sessionId, this.instructions.message('refused'))
            usage = addUsage(usage, next.usage)
            cancelled = next.cancelled
          }
          return usage
        },
        cancel: () => {
          refused = false
          connection.cancel(sessionId)
        }
      }
    } catch (e) {
      close()
      throw e
    }
  }

  private async choose(connection: AcpConnection, info: SessionInfo, category: string, value: string): Promise<void> {
    const option = byCategory(info, category)
    if (!value || !option || option.currentValue === value) return
    const { configOptions } = await connection.setConfigOption(info.sessionId, option.id, value)
    // The list of efforts depends on the model.
    if (configOptions) info.configOptions = configOptions
    else option.currentValue = value
  }
}
