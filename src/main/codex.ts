import type { ToolCallInfo } from './acp.ts'

/** The mode in which Codex asks before each command and edit. In the others it edits the project and runs "git push" without a question. */
export const CODEX_MODE = 'external-sandbox'

/** Codex wraps each command in a call of the shell, and the rules look at the command itself. */
export function unwrapShell(command: string): string {
  const [, body] = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+([^]+)$/.exec(command) ?? []
  if (!body) return command
  if (/^'[^']*'$/.test(body)) return body.slice(1, -1)
  if (/^"(?:[^"\\]|\\[^])*"$/.test(body)) return body.slice(1, -1).replace(/\\([$`"\\])/g, '$1')
  return body
}

/** Tells the tool calls of Codex in the way of the other agents. */
export class CodexCalls {
  private seen = new Map<string, ToolCallInfo>()

  /** A question can leave out what the call before it told, such as the name of an MCP tool. */
  read<T extends ToolCallInfo>(call: T): T {
    const known = { ...this.seen.get(call.toolCallId), ...call }
    this.seen.set(call.toolCallId, known)
    const input = (known.rawInput ?? {}) as Record<string, unknown>
    if (typeof input.server === 'string' && typeof input.tool === 'string')
      return { ...known, kind: 'other', name: `mcp__${input.server}__${input.tool}`, title: `${input.server}: ${input.tool}`, rawInput: input.arguments }
    // Without a command there is nothing to judge, so the user decides.
    if (known.kind === 'execute') return typeof input.command === 'string' ? { ...known, rawInput: { ...input, command: unwrapShell(input.command) } } : { ...known, kind: 'other' }
    if (known.kind === 'edit') {
      const deletes = (known.content as { _meta?: { kind?: string } }[] | undefined)?.some((c) => c._meta?.kind === 'delete')
      const paths = known.locations?.map((l) => l.path).join(', ')
      return { ...known, kind: deletes ? 'delete' : 'edit', title: paths ? `${deletes ? 'Delete' : 'Edit'} ${paths}` : known.title }
    }
    return known
  }
}
