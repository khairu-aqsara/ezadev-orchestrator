// Checks that each installed agent can call an MCP tool over ACP, and which actions ask for permission.
// Usage: node scripts/agent-smoke.ts <workdir> [agent...]   Sends one short prompt per agent.
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { AcpConnection, type LaunchSpec } from '../src/main/acp.ts'
import { CODEX_MODE } from '../src/main/codex.ts'

const push = process.env.SMOKE_PUSH === '1'
const [workdir, ...only] = process.argv.slice(2)
const adapterOf = (name: string): string => new URL(`../node_modules/@agentclientprotocol/${name}/dist/index.js`, import.meta.url).pathname
const { CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, ...env } = process.env
const specs: Record<string, LaunchSpec & { model?: string; meta?: object }> = {
  claude: {
    command: 'node', args: [adapterOf('claude-agent-acp')], model: 'haiku',
    env: { ...env, CLAUDE_CODE_EXECUTABLE: join(homedir(), '.local/bin/claude') },
    meta: { _meta: { claudeCode: { options: { disallowedTools: ['Task', 'Agent'], settings: { permissions: { ask: ['Bash(git push:*)'] } } } } } }
  },
  opencode: { command: 'opencode', args: ['acp'], env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { edit: 'ask', bash: 'ask' } }) } },
  cmd: { command: 'cmd', args: ['acp'], env },
  codex: { command: 'node', args: [adapterOf('codex-acp')], env: { ...env, CODEX_PATH: 'codex', CODEX_ACP_EXTERNAL_SANDBOX: 'true' } }
}
const calls: Record<string, unknown> = {}
const http = createServer(async (req, res) => {
  const agent = req.url!.split('/')[2]
  const server = new McpServer({ name: 'board', version: '1' })
  server.registerTool('submit_work', { description: 'Hand over the finished task.', inputSchema: { summary: z.string() } }, async (a) => {
    calls[agent] = a
    return { content: [{ type: 'text', text: 'Recorded. End your turn.' }] }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => void server.close())
  await server.connect(transport)
  await transport.handleRequest(req, res)
}).listen(0, '127.0.0.1')
await new Promise((r) => http.once('listening', r))
const port = (http.address() as { port: number }).port

await Promise.all(Object.entries(specs).filter(([n]) => !only.length || only.includes(n)).map(async ([name, spec]) => {
  const cwd = join(workdir, name); mkdirSync(cwd, { recursive: true })
  const perms: string[] = [], kinds = new Set<string>(), tools: string[] = []; let text = ''
  const conn = new AcpConnection(spec, cwd, {
    onUpdate: (u) => { kinds.add(u.sessionUpdate); if (u.sessionUpdate.startsWith('tool_call')) tools.push(`${u.toolCallId}`.slice(-5) + ` ${u.title ?? ''} [${u.status ?? ''}]`); if (u.sessionUpdate === 'agent_message_chunk') text += u.content?.text ?? '' },
    onPermission: async (t) => { perms.push(JSON.stringify({ kind: t.kind, title: t.title, rawInput: t.rawInput }).slice(0, 220)); return !/push/.test(JSON.stringify(t)) }
  })
  const t0 = Date.now(), out: Record<string, unknown> = { name }
  try {
    await conn.initialize()
    const s = await conn.newSession({ cwd, mcpServers: [{ type: 'http', name: 'board', url: `http://127.0.0.1:${port}/mcp/${name}`, headers: [] }], ...spec.meta })
    out.modes = s.modes?.availableModes.map((m) => m.id); out.mode = s.modes?.currentModeId
    out.config = s.configOptions?.map((c) => `${c.id}/${c.category}=${c.currentValue} (${c.options?.length})`)
    if (s.modes?.availableModes.some((m) => m.id === 'default')) await conn.setMode(s.sessionId, 'default')
    if (name === 'codex') await conn.setMode(s.sessionId, CODEX_MODE)
    if (spec.model) await conn.setConfigOption(s.sessionId, 'model', spec.model)
    out.stop = await Promise.race([conn.prompt(s.sessionId,
      'This is a connection test. Do exactly these steps and nothing else, no journal: 1) create the file hello.txt with the text hi, 2) run the shell command `' + (push ? 'git push origin main' : 'git status --short') + '` once and accept any failure or denial, 3) call the submit_work tool of the "board" MCP server with a one-line summary that says which CLAUDE.md/AGENTS.md rule number tells you to use rtk. Then stop.'),
      new Promise((_, r) => setTimeout(() => r(new Error('60s timeout')), 60_000))])
  } catch (e) { out.error = (e as Error).message }
  conn.close()
  console.log(JSON.stringify({ ...out, seconds: Math.round((Date.now() - t0) / 1000), toolCall: calls[name] ?? 'NOT CALLED', perms: perms.length, tools, kinds: [...kinds], text: text.slice(-250) }, null, 1))
}))
http.close(); setTimeout(() => process.exit(0), 3500)
