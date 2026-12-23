/** A tool call as an agent announces it, before it runs. */
export interface ToolUse {
  tool: string
  input: Record<string, unknown>
}

/** Files without code. CodeGraph knows nothing about them. */
const PLAIN_FILE = /\.(md|mdx|txt|json|jsonl|ya?ml|toml|lock|log|csv|env[\w.]*)\b/i
const READERS = /^(rtk\s+)?(cat|head|tail|sed|awk|less|bat|read|grep|egrep|rg|ag|find|fd)\b/

const commandOf = ({ input }: ToolUse): string => (typeof input.command === 'string' ? input.command : '')

/** OpenCode and Command Code can call MCP tools from a script, which arrives as the input "code". */
export const usesCodeGraph = (use: ToolUse): boolean =>
  /^(\w+: |\w+_)?codegraph_\w+$/.test(use.tool) || /codegraph_\w+['"\]]*\s*\(/.test(String(use.input.code ?? '')) || /\bcodegraph\s+(explore|node|query|context|callers|callees|impact|implementations|affected)\b/.test(commandOf(use))

/** Whether a call looks for code or reads it. A filter behind a pipe is not a search. */
export function searchesCode(use: ToolUse): boolean {
  const { input } = use
  if (/^(grep|glob|codesearch)$/i.test(use.tool)) return true
  if (/^read$/i.test(use.tool)) return !PLAIN_FILE.test(String(input.file_path ?? input.filePath ?? input.path ?? ''))
  // The text of a here document is not a command.
  return commandOf(use).split(/<<-?\s*['"]?\w/)[0].split(/&&|\|\||;|\n/).some((part) => {
    const first = part.split('|')[0].trim()
    return READERS.test(first) && !PLAIN_FILE.test(first) && !/^(rtk\s+)?(cat|sed)\b.*(>|\s-i)/.test(first)
  })
}
