import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ToolCallInfo } from './acp.ts'
import type { Role } from '../shared/types.ts'

export const BOARD_SERVER = 'ezadev_board'

export type Decision = 'allow' | 'ask' | 'deny'

/**
 * Commands that change something outside the working tree, or that destroy work.
 * This is a text match, not a sandbox: a script that an agent writes and runs can still do these things.
 */
const RISKY_COMMANDS = [
  /\bgit\b[^|;&]*\b(push|clean|rebase|filter-branch|filter-repo)\b/,
  /\bgit\b[^|;&]*\breset\b[^|;&]*--hard/,
  /\bgit\b[^|;&]*\b(checkout|restore)\b[^|;&]*(\s--\s|\s\.(\s|$))/,
  /\bgit\b[^|;&]*\bbranch\b[^|;&]*\s-D\b/,
  // A stash takes the unfinished work of every member out of the shared folder.
  /\bgit\b[^|;&]*\bstash\b(?!\s+(list|show))/,
  /\brm\s+(-\S+\s+)*-\S*[rRf]/,
  /\brm\b[^|;&]*--(recursive|force)/,
  /\bfind\b.*(-delete|-exec\s+rm)/,
  /\bxargs\b[^|;&]*\brm\b/,
  /\b(sudo|doas|dd|mkfs\S*|launchctl|killall|pkill|kill|chown|crontab)\b/,
  /\bdefaults\s+(write|delete)\b/,
  /\b(npm|pnpm|yarn|bun|cargo|gem|twine)\b[^|;&]*\bpublish\b/,
  /\b(gh|glab|kubectl|helm|terraform|ssh|scp|rsync|vercel|netlify|wrangler|flyctl|aws|gcloud|az)\s/,
  /\bdocker\b[^|;&]*\b(push|prune|rm|rmi|down)\b/,
  /\bcurl\b[^|;&]*\s(-X|--request|-d|--data\S*|-F|--form\S*|-T|--upload-file)/,
  /\b(curl|wget)\b.*\|\s*(ba|z)?sh\b/,
  /\b(dropdb|drop\s+(database|schema|table)|truncate\s+table)\b/i,
  /\b(migrate:fresh|migrate:reset|db:drop|db:reset|migrate\s+reset)\b/
]

export const isRiskyCommand = (command: string): boolean => RISKY_COMMANDS.some((r) => r.test(command))

/** Resolves symlinks of the deepest folder that exists, so a link cannot lead a write outside. */
function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(canonical(parent), basename(path))
  }
}

const inside = (path: string, folder: string): boolean => {
  const root = canonical(folder)
  return path === root || path.startsWith(root + sep)
}

function editedPaths(call: ToolCallInfo, cwd: string): string[] {
  const input = (call.rawInput ?? {}) as Record<string, unknown>
  const raw = [input.file_path, input.filePath, input.path, input.notebook_path, ...(call.locations ?? []).map((l) => l.path)]
  return raw
    .filter((p): p is string => typeof p === 'string' && p !== '')
    .map((p) => canonical(isAbsolute(p) ? p : resolve(cwd, p)))
}

/** Files inside the project that an edit changes, as project paths. */
export function editedProjectFiles(call: ToolCallInfo, cwd: string): string[] {
  if (call.kind !== 'edit' && call.kind !== 'move' && call.kind !== 'delete') return []
  return [...new Set(editedPaths(call, cwd).filter((p) => inside(p, cwd)).map((p) => relative(canonical(cwd), p)))]
}

function commandText(call: ToolCallInfo): string {
  const command = (call.rawInput as { command?: unknown } | undefined)?.command
  if (Array.isArray(command)) return command.join(' ')
  return typeof command === 'string' ? command : (call.title ?? '')
}

export function decide(call: ToolCallInfo, roleKind: Role['kind'], cwd: string): Decision {
  switch (call.kind) {
    case 'read':
    case 'search':
    case 'think':
    case 'fetch':
      return 'allow'
    case 'edit':
    case 'move':
    case 'delete': {
      if (roleKind === 'gate') return 'deny'
      const paths = editedPaths(call, cwd)
      if (paths.length === 0) return roleKind === 'orchestrator' ? 'deny' : 'ask'
      if (roleKind === 'orchestrator') {
        const journals = join(homedir(), 'Documents/Wiki/Journals')
        const notes = paths.every((p) => p.endsWith('.md') && (inside(p, cwd) || inside(p, journals)))
        return notes && call.kind === 'edit' ? 'allow' : 'deny'
      }
      if (call.kind === 'delete') return 'ask'
      return paths.every((p) => inside(p, cwd) || inside(p, tmpdir())) ? 'allow' : 'ask'
    }
    case 'execute':
      return isRiskyCommand(commandText(call)) ? 'ask' : 'allow'
    default:
      // MCP tools arrive without a useful kind. Only the board and the code index are known to be safe.
      return new RegExp(`^(mcp__)?(${BOARD_SERVER}|codegraph)`).test(call.title ?? '') ? 'allow' : 'ask'
  }
}
