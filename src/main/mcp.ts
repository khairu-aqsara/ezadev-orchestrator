import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { json } from 'node:stream/consumers'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import type { ToolCallInfo } from './acp.ts'
import type { Actor, Board } from './board.ts'
import { type Changes, changesText } from './changes.ts'
import { BOARD_SERVER } from './policy.ts'
import type { CodeIndex } from '../shared/types.ts'

interface Seat {
  actor: Actor
  onPermission(call: ToolCallInfo): Promise<boolean>
  /** The agent told that it asks here before it uses an MCP tool. */
  asks: boolean
}

/** Local MCP endpoint. Each agent gets its own secret URL, and that URL is its identity on the board. */
export class BoardServer {
  private http: Server
  private seats = new Map<string, Seat>()
  private board: Board
  private changes: Changes
  private onCall: (conversationId: number) => void

  constructor(board: Board, changes: Changes, onCall: (conversationId: number) => void) {
    this.board = board
    this.changes = changes
    this.onCall = onCall
    this.http = createServer(async (req, res) => {
      const [, token, path] = req.url?.split('/') ?? []
      const seat = this.seats.get(token)
      if (!seat) return void res.writeHead(404).end()
      const { actor } = seat
      if (path === 'permission') return void this.permission(seat, req, res)
      if (path === 'guard') return void this.guard(actor, req, res)
      const server = this.serverFor(actor)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => void server.close())
      try {
        await server.connect(transport as Parameters<typeof server.connect>[0])
        await transport.handleRequest(req, res)
      } catch (e) {
        console.error('MCP request failed', e)
        if (!res.headersSent) res.writeHead(500).end()
      }
    })
  }

  /** Answers a hook of an agent, in the format of Claude Code. A broken question must not stop the agent. */
  private async guard(actor: Actor, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const call = (await json(req).catch(() => ({}))) as { tool_name?: string; tool_input?: Record<string, unknown> }
    const reason = this.board.guard(actor, { tool: call.tool_name ?? '', input: call.tool_input ?? {} })
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reason
      ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } : {}))
  }

  /** Answers the plugin of OpenCode before an MCP tool runs. A request without a tool only tells that the plugin works. */
  private async permission(seat: Seat, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { server, tool, input } = (await json(req).catch(() => ({}))) as { server?: string; tool?: string; input?: unknown }
    seat.asks = true
    const allow = !!server && !!tool && await seat.onPermission({
      toolCallId: randomBytes(8).toString('hex'), kind: 'other', name: `mcp__${server}__${tool}`, title: `${server}: ${tool}`, rawInput: input
    }).catch(() => false)
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ allow }))
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject)
      this.http.listen(0, '127.0.0.1', resolve)
    })
  }

  register(actor: Actor, onPermission: Seat['onPermission']): { url: string; codeIndex: CodeIndex; asks(): boolean; release(): void } {
    const token = randomBytes(24).toString('hex')
    const seat: Seat = { actor, onPermission, asks: false }
    this.seats.set(token, seat)
    const { port } = this.http.address() as AddressInfo
    return { url: `http://127.0.0.1:${port}/${token}`, codeIndex: this.board.codeIndex(actor.conversationId), asks: () => seat.asks, release: () => this.seats.delete(token) }
  }

  close(): void {
    this.http.close()
    this.http.closeAllConnections()
  }

  private serverFor(actor: Actor): McpServer {
    const server = new McpServer({ name: BOARD_SERVER, version: '1.0.0' })
    for (const tool of this.board.toolsFor(actor.kind)) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.schema }, (args: unknown) => {
        const { text, isError } = this.board.call(actor, tool.name, args)
        this.onCall(actor.conversationId)
        return { content: [{ type: 'text' as const, text }], isError }
      })
    }
    // Not a tool of the board, because it reads git and the board answers inside a database transaction.
    server.registerTool('get_changes', {
      description: 'Show the files that a task really changed, with their diffs. The app recorded them, so they do not depend on what a member reported.',
      inputSchema: {
        task: z.string().describe('Task id, for example T3'),
        files: z.array(z.string()).optional().describe('Only these files or folders')
      }
    }, async ({ task, files }) => {
      const { id } = this.board.find(actor, task)
      return { content: [{ type: 'text' as const, text: changesText((await this.changes.list(actor.conversationId, id)).files, files) }] }
    })
    return server
  }
}
