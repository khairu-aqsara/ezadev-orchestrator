import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { AcpConnection, type ConfigOption, type LaunchSpec, type SessionInfo, type SessionParams } from './acp.ts'
import type { AgentHandle, AgentRunner, OpenOptions } from './engine.ts'
import type { BoardServer } from './mcp.ts'
import { BOARD_SERVER } from './policy.ts'
import { systemPrompt } from './team.ts'
import type { Agent, AgentOptions, Choice } from '../shared/types.ts'

type Env = Record<string, string | undefined>

/** An app that Finder starts gets a bare PATH. The login shell knows where the agents are. */
export function loginShellEnv(): Promise<Env> {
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
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_|ELECTRON_|VITE_)/.test(k)))
}

function which(name: string, env: Env): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) if (dir && existsSync(join(dir, name))) return join(dir, name)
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
  return found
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

export class LocalAgents implements AgentRunner {
  readonly agents: Agent[]
  private env: Env
  private boardServer: BoardServer
  private adapterPath: string
  private probeDir: string
  /** The model that each agent uses when the user chose none. */
  private defaultModels = new Map<string, string | undefined>()

  constructor(options: { env: Env; boardServer: BoardServer; adapterPath: string; probeDir: string }) {
    this.env = clean(options.env)
    this.boardServer = options.boardServer
    this.adapterPath = options.adapterPath
    this.probeDir = options.probeDir
    this.agents = findAgents(this.env)
  }

  label(agentId: string): string {
    return this.agents.find((a) => a.id === agentId)?.label ?? agentId
  }

  private agent(id: string): Agent {
    const agent = this.agents.find((a) => a.id === id)
    if (!agent) throw new Error(`Agent "${id}" is not installed on this computer. Choose another one.`)
    return agent
  }

  private launch(agent: Agent): LaunchSpec {
    if (agent.kind === 'claude') {
      const node = which('node', this.env)
      if (!node) throw new Error('Node.js is required to run Claude Code here, and it is not in the PATH of your shell.')
      return {
        command: node, args: [this.adapterPath],
        env: { ...this.env, CLAUDE_CODE_EXECUTABLE: agent.command, ...(agent.configDir ? { CLAUDE_CONFIG_DIR: agent.configDir } : {}) }
      }
    }
    if (agent.kind === 'opencode') {
      const permission = { edit: 'ask', bash: 'ask', task: 'deny' }
      return { command: agent.command, args: ['acp'], env: { ...this.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission }) } }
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
      const info = await connection.newSession({ cwd: this.probeDir, mcpServers: [] })
      await connection.discardSession(info.sessionId)
      this.defaultModels.set(agentId, byCategory(info, 'model')?.currentValue)
      return info
    } finally {
      connection.close()
    }
  }

  async open(options: OpenOptions): Promise<AgentHandle> {
    const agent = this.agent(options.role.agentId)
    const seat = this.boardServer.register(options.actor)
    const connection = new AcpConnection(this.launch(agent), options.cwd, options)
    const close = (): void => {
      seat.release()
      connection.close()
    }
    try {
      await connection.initialize()
      const role = systemPrompt(options.role)
      const params: SessionParams = {
        cwd: options.cwd, mcpServers: [{ type: 'http', name: BOARD_SERVER, url: seat.url, headers: [] }],
        ...(agent.kind === 'claude' && {
          // "append" keeps the default prompt of Claude Code and its CLAUDE.md.
          _meta: { systemPrompt: { append: role }, claudeCode: { options: { disallowedTools: ['Task', 'Agent', 'Workflow'] } } }
        })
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
        info = await connection.newSession(params)
        this.defaultModels.set(agent.id, byCategory(info, 'model')?.currentValue)
      }
      const { sessionId } = info
      // The mode that asks. Without it a profile in "auto" pushes to a remote with no question.
      if (info.modes?.availableModes.some((m) => m.id === 'default')) await connection.setMode(sessionId, 'default')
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

      let preamble = agent.kind === 'claude' || resumed ? '' : `<role_instructions>\n${role}\n</role_instructions>\n\n`
      return {
        sessionId, resumed, close, model: modelName(byCategory(info, 'model')),
        prompt: (text, files) => {
          const full = preamble + text
          preamble = ''
          return connection.prompt(sessionId, full, files)
        },
        cancel: () => connection.cancel(sessionId)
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
