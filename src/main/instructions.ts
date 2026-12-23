import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CodeIndex, InstructionFile, Role } from '../shared/types.ts'

/** Tool calls without which a task never moves on. */
const REQUIRED: Record<string, string[]> = {
  orchestrator: ['create_tasks', 'start_work', 'answer_question'], worker: ['submit_work'], gate: ['approve_task', 'reject_task']
}

/** The parts of a file with "## name" lines. Text before the first one is for the reader. */
function parts(text: string): Map<string, string> {
  const [, ...found] = `\n${text}`.split(/\n## +(?=[\w-]+ *(?:\n|$))/)
  return new Map(found.map((p) => { const [name, ...lines] = p.split('\n'); return [name.trim(), lines.join('\n').trim()] }))
}

const placeholders = (text: string): string[] => [...new Set(text.match(/\{\w+\}/g))]

/** What agents are told. The defaults come with the app, and a file of the user with the same name replaces one. */
export class Instructions {
  private defaults: string
  private own: string

  constructor(defaults: string, own: string) {
    this.defaults = defaults
    this.own = own
    // An unchanged copy would hide the next version of the default.
    for (const { name, own } of this.files()) if (own && this.at(this.own, name) === this.at(this.defaults, name)) this.reset(name)
  }

  private path(folder: string, name: string): string {
    if (!/^(roles\/)?[\w-]+$/.test(name)) throw new Error(`"${name}" is not a file with instructions.`)
    return join(folder, `${name}.md`)
  }

  private at(folder: string, name: string): string | null {
    const path = this.path(folder, name)
    return existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim() : null
  }

  /** Why the app cannot use a file of the user. */
  private problem(name: string, text: string): string | null {
    const standard = this.at(this.defaults, name) ?? ''
    const [now, before] = [parts(text), parts(standard)]
    for (const [part, original] of before) {
      if (!now.has(part)) return `The part "## ${part}" is missing.`
      const lost = placeholders(original).filter((p) => !now.get(part)!.includes(p))
      if (lost.length) return `${lost.join(', ')} is missing in "## ${part}".`
    }
    const lost = (REQUIRED[name] ?? []).filter((call) => !text.includes(call))
    return lost.length ? `${lost.join(', ')} is missing, so tasks would not move on.` : null
  }

  /** Reads the file each time, so that a change counts from the next start of an agent. */
  read(name: string): string {
    const own = this.at(this.own, name)
    return own !== null && !this.problem(name, own) ? own : this.at(this.defaults, name) ?? ''
  }

  /** One pass, so that braces in a value stay as they are. */
  message(name: string, values: Record<string, string | number> = {}, file = 'messages'): string {
    const text = parts(this.read(file)).get(name)
    if (text === undefined) throw new Error(`The instructions have no part "${name}".`)
    return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all))
  }

  private tools(kind: Role['kind'], index: CodeIndex, rtk: boolean): string {
    const names = ['reading', ...(rtk ? ['rtk'] : []), ...(index === 'ready' ? ['codegraph'] : []), ...(index === 'missing' && kind === 'orchestrator' ? ['codegraph-missing'] : [])]
    return names.map((n) => this.message(n, {}, 'tools')).join('\n')
  }

  system(role: Pick<Role, 'id' | 'name' | 'kind'>, index: CodeIndex, rtk: boolean): string {
    const kind = role.kind === 'orchestrator' ? this.read('orchestrator') : `${this.read('members')}\n${this.read(role.kind)}`
    return `${this.read('shared')}\n${this.tools(role.kind, index, rtk)}\n\n${kind}\n\n<role name="${role.name}">\n${this.read(`roles/${role.id}`)}\n</role>`
  }

  saveRole(id: string, text: string): void {
    if (text.trim() === (this.at(this.defaults, `roles/${id}`) ?? '')) this.reset(`roles/${id}`)
    else this.write(`roles/${id}`, text)
  }

  /** The path of the user's file. It starts as a copy of the default. */
  edit(name: string): string {
    if (this.at(this.own, name) === null) this.write(name, this.at(this.defaults, name) ?? '')
    return this.path(this.own, name)
  }

  reset(name: string): void {
    rmSync(this.path(this.own, name), { force: true })
  }

  /** All files except those of roles, which the user edits with the role. */
  files(): InstructionFile[] {
    return readdirSync(this.defaults).filter((f) => f.endsWith('.md')).map((f) => {
      const name = f.slice(0, -3)
      const own = this.at(this.own, name)
      return { name, own: own !== null, problem: own === null ? null : this.problem(name, own) }
    })
  }

  private write(name: string, text: string): void {
    const path = this.path(this.own, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text.trim() + '\n')
  }
}
