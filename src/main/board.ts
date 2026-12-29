import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { isStarted } from '../shared/scope.ts'
import type { CodeIndex, Conversation, DocumentKind, Role, Task } from '../shared/types.ts'
import type { CheckResult } from './checks.ts'
import type { Store } from './db.ts'
import type { Instructions } from './instructions.ts'
import { searchesCode, type ToolUse, usesCodeGraph } from './guard.ts'
import { isRiskyCommand } from './policy.ts'
import { onWindows } from './processes.ts'

export interface Actor {
  conversationId: number
  roleId: string
  kind: Role['kind']
  /** The task that a worker or a gate is on. */
  taskId: number | null
  usedCodeGraph?: boolean
  /** The orchestrator gave a new instruction, and the member has not read it yet. */
  interrupted?: boolean
}

export interface BoardTool {
  name: string
  description: string
  schema: z.ZodRawShape
  kinds: Role['kind'][]
  handle(actor: Actor, args: any): string
}

export const REJECTION_LIMIT = 3
/** From this rejection on, the stronger agent of the role has the task. It gets one try before the limit. */
const ESCALATE_AT = REJECTION_LIMIT - 1
/** Every member reads all lessons in every task. */
const MAX_LESSONS = 15
const REQUESTS = join('docs', 'orchestrator')
const FILES: Record<DocumentKind, string> = { prd: 'prd.md', tech_spec: 'tech-spec.md', decisions: 'decisions.md' }

/** An error whose text goes back to the agent, so that it can correct the call. */
class BoardError extends Error {}

const label = (t: Task): string => `T${t.seq}`
const CHECKS = 'Project checks'

/** The rules of the board. Agents reach it through MCP tools, the user through the app. */
export class Board {
  private store: Store
  readonly texts: Instructions
  /** Stops the member that works on a task. The engine sets it. */
  interrupt: (taskId: number) => void = () => {}

  constructor(store: Store, texts: Instructions) {
    this.store = store
    this.texts = texts
  }

  /** The user answers after the orchestrator showed the criteria. A text alone does not make an agent ask. */
  private requireAgreement(conversationId: number, criteria: string[]): void {
    const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
    const messages = this.store.messages(conversationId)
    const answer = messages.findLastIndex((m) => m.author === 'user')
    const seen = plain(messages.slice(0, answer + 1).filter((m) => m.author !== 'system').map((m) => m.text).join('\n'))
    const unseen = criteria.filter((c) => !seen.includes(plain(c)))
    if (unseen.length)
      throw new BoardError(`The user has not agreed to these acceptance criteria:\n${unseen.map((c) => `- ${c}`).join('\n')}\nShow the criteria of each task in the chat word for word, ask whether the user agrees, and end your turn. Repeat this call after the answer.`)
  }

  codeIndex(conversationId: number): CodeIndex {
    if (!this.store.settings().codegraph) return 'off'
    const { path, skipIndex } = this.store.projectOf(conversationId)
    if (existsSync(join(path, '.codegraph'))) return 'ready'
    return skipIndex ? 'off' : 'missing'
  }

  /** Judges a tool call before it runs. Returns the reason when the agent must do something else first. */
  guard(actor: Actor, use: ToolUse): string | null {
    if (usesCodeGraph(use)) actor.usedCodeGraph = true
    if (actor.usedCodeGraph || !searchesCode(use) || this.codeIndex(actor.conversationId) !== 'ready') return null
    return 'The user requires CodeGraph in this project. First call codegraph_explore on the MCP server "codegraph" with symbol or file names. If you do not have that server, run: codegraph explore "<names>". After that call, this tool works too.'
  }

  /** The last check, because not every agent lets the app stop a tool call. */
  private requireCodeGraph(actor: Actor): void {
    if (!actor.usedCodeGraph && this.codeIndex(actor.conversationId) === 'ready')
      throw new BoardError('The user requires CodeGraph in this project, and you have not used it in this run. Call codegraph_explore on the MCP server "codegraph" (or run: codegraph explore "<names>") for the code that this is about, and check what else depends on it. Then repeat this call.')
  }

  documentPath(conversationId: number, kind: DocumentKind): string | null {
    const { docsDir } = this.store.conversation(conversationId)!
    if (!docsDir) return null
    const path = join(this.store.projectOf(conversationId).path, docsDir, FILES[kind])
    return existsSync(path) ? path : null
  }

  documents(conversationId: number): { kind: DocumentKind; path: string }[] {
    return (Object.keys(FILES) as DocumentKind[]).flatMap((kind) => {
      const path = this.documentPath(conversationId, kind)
      return path ? [{ kind, path }] : []
    })
  }

  /** The decision logs of the other requests in this project, newest first. The folder also has those of deleted conversations and of other clones. */
  earlierDecisions(conversationId: number): string[] {
    const root = join(this.store.projectOf(conversationId).path, REQUESTS)
    if (!existsSync(root)) return []
    const own = this.documentPath(conversationId, 'decisions')
    return readdirSync(root).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((name) => join(root, name, FILES.decisions)).filter((path) => path !== own && existsSync(path))
  }

  private writeDocument(conversation: Conversation, kind: DocumentKind, content: string, append = false): string {
    let dir = conversation.docsDir
    if (!dir) {
      const slug = conversation.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '')
      dir = join(REQUESTS, `${conversation.createdAt.slice(0, 10)}-${conversation.id}-${slug || 'request'}`)
      this.store.updateConversation(conversation.id, { docsDir: dir })
    }
    const folder = join(this.store.projectOf(conversation.id).path, dir)
    mkdirSync(folder, { recursive: true })
    const path = join(folder, FILES[kind])
    const before = append && existsSync(path) ? readFileSync(path, 'utf8') : ''
    writeFileSync(path, before + content.trimEnd() + '\n')
    return path
  }

  find(actor: Actor, ref: string): Task {
    const seq = Number(/^T?(\d+)$/i.exec(ref.trim())?.[1])
    const task = this.store.tasks(actor.conversationId).find((t) => t.seq === seq)
    if (!task) throw new BoardError(`There is no task ${ref}. Call get_board to see the task ids.`)
    return task
  }

  private own(actor: Actor, status: Task['status']): Task {
    const task = this.store.task(actor.taskId!)!
    if (task.status !== status) throw new BoardError(`${label(task)} is "${task.status}" now, so this call is not possible. End your turn.`)
    return task
  }

  private checkFiles(paths: string[]): string[] {
    const files = onWindows() ? paths.map((f) => f.replaceAll('\\', '/')) : paths
    for (const f of files)
      if (f.startsWith('/') || (onWindows() && /^[a-z]:/i.test(f)) || f.startsWith('~') || f.split('/').includes('..')) throw new BoardError(`"${f}" must be a path relative to the project folder.`)
    return files
  }

  private checkRoles(assignee: string, gates: string[]): void {
    const roles = this.store.roles()
    if (!roles.some((r) => r.id === assignee && r.kind !== 'orchestrator'))
      throw new BoardError(`Unknown role "${assignee}". Available: ${roles.filter((r) => r.kind !== 'orchestrator').map((r) => r.id).join(', ')}.`)
    for (const g of gates)
      if (!roles.some((r) => r.id === g && r.kind === 'gate'))
        throw new BoardError(`"${g}" cannot be a gate. Available gates: ${roles.filter((r) => r.kind === 'gate').map((r) => r.id).join(', ')}.`)
  }

  startWork(conversationId: number): void {
    const open = this.store.tasks(conversationId).some((t) => t.status !== 'done' && t.status !== 'cancelled')
    if (!open) throw new BoardError('The board has no open tasks.')
    // During the pause another request may have taken the files, so started tasks have to line up again.
    for (const t of this.store.tasks(conversationId)) if (isStarted(t)) this.store.updateTask(t.id, { parked: true })
    this.store.updateConversation(conversationId, { phase: 'running' })
  }

  /** Whether a paused task waits for its gate or for its assignee. The last handover or rejection tells. */
  private resumeStatus(task: Task): 'in_review' | 'in_progress' {
    const last = this.store.events(task.id).findLast((e) => e.type === 'handover' || e.type === 'rejected')
    return last?.type === 'handover' && (task.gates.length || task.unchecked) ? 'in_review' : 'in_progress'
  }

  /** Records a rejection and decides who acts next. */
  private reject(task: Task, actorName: string, reasons: string): string {
    const rejections = task.rejections + 1
    this.store.addEvent(task.id, actorName, 'rejected', reasons)
    const stuck = rejections % REJECTION_LIMIT === 0
    const role = this.store.role(task.roleId)
    const escalates = !task.escalated && rejections >= ESCALATE_AT && !!role?.stronger
    this.store.updateTask(task.id, {
      status: stuck ? 'blocked' : 'rejected', rejections, gateIndex: 0, exclusive: false, unchecked: false,
      // The stronger agent starts without the session that led to the rejected work.
      ...(escalates && { escalated: true, sessionId: null }),
      pendingNote: escalates ? this.texts.message('take-over-rejected', { task: label(task), count: rejections, who: actorName, reasons })
        : this.texts.message('rejected', { who: actorName, task: label(task), reasons })
    })
    if (stuck)
      this.store.pushInbox(task.conversationId, 'board',
        this.texts.message('rejected-too-often', { task: label(task), title: task.title, count: rejections, reasons }))
    this.store.addMessage(task.conversationId, 'system',
      stuck ? `${label(task)} was rejected ${rejections} times and is on hold. The orchestrator looks for the cause.`
        : escalates ? `${actorName} rejected ${label(task)}. After ${rejections} rejections, the stronger agent of ${role!.name} takes over.`
          : `${actorName} rejected ${label(task)}. It goes back to the assignee.`)
    return this.texts.message(stuck ? 'rejection-to-orchestrator' : 'rejection-recorded')
  }

  /** The task is at fault and not the work, so another try or a stronger agent does not help. The orchestrator corrects the task. */
  private returnUnclear(task: Task, actorName: string, reasons: string): string {
    this.store.addEvent(task.id, actorName, 'rejected', `The task is unclear:\n${reasons}`)
    this.store.updateTask(task.id, {
      status: 'blocked', gateIndex: 0, exclusive: false, unchecked: false,
      pendingNote: this.texts.message('rejected', { who: actorName, task: label(task), reasons })
    })
    this.store.pushInbox(task.conversationId, 'board', this.texts.message('task-unclear', { who: actorName, task: label(task), title: task.title, reasons }))
    this.store.addMessage(task.conversationId, 'system', `${actorName} rejected ${label(task)}, because the task is unclear. The orchestrator corrects it.`)
    return this.texts.message('rejection-to-orchestrator')
  }

  /** Records the result of the project's checks after a handover. A failure goes back to the assignee, and no gate has to run. */
  finishChecks(task: Task, results: (CheckResult & { command: string })[]): void {
    const failed = results.filter((r) => !r.ok)
    if (failed.length) {
      this.reject(task, CHECKS, `${failed.map((r) => `\`${r.command}\` failed:\n\`\`\`\n${r.output || 'No output.'}\n\`\`\``).join('\n')}\n${this.texts.message('check-failed')}`)
      return
    }
    if (results.length) this.store.addEvent(task.id, CHECKS, 'system', `Passed after the handover:\n${results.map((r) => `- \`${r.command}\` (${r.seconds} s)`).join('\n')}`)
    this.store.updateTask(task.id, { unchecked: false, exclusive: false, status: task.gates.length ? 'in_review' : 'signoff' })
  }

  /**
   * Takes back an approval, because the files of the task are not the ones that the member handed over any more.
   * The checks and all gates judge the new state.
   */
  repeatReview(task: Task, gateName: string, files: string[], again: boolean): void {
    const what = `${files.join(', ')} changed while ${gateName} reviewed ${label(task)}, so the approval does not count.`
    this.store.updateTask(task.id, {
      status: 'in_review', gateIndex: 0, exclusive: false, unchecked: task.runChecks && !!this.store.projectOf(task.conversationId).checks?.length
    })
    if (again) this.block(task, `${what} ${this.texts.message('review-disturbed-again')}`)
    else this.store.addEvent(task.id, 'system', 'system', `${what} The review starts again.`)
  }

  /** The user accepts the result. No agent can do this. */
  signOff(task: Task): void {
    if (task.status !== 'signoff') throw new BoardError(`${label(task)} does not wait for your sign-off.`)
    this.store.updateTask(task.id, { status: 'done' })
    this.store.addEvent(task.id, 'User', 'approved', 'Signed off.')
    this.store.addMessage(task.conversationId, 'system', `You signed off ${label(task)}.`)
  }

  /** The user looked at the result and wants something else. It does not count toward the rejection limit. */
  sendBack(conversationId: number, comments: { taskId: number; text: string }[]): void {
    const tasks = comments.map(({ taskId, text }) => ({ task: this.store.task(taskId)!, text }))
    for (const { task } of tasks)
      if (task?.conversationId !== conversationId || (task.status !== 'done' && task.status !== 'signoff')) throw new BoardError('Only a finished task can go back.')
    for (const { task, text } of tasks) {
      this.store.addEvent(task.id, 'User', 'rejected', text)
      this.store.updateTask(task.id, {
        status: 'rejected', gateIndex: 0, exclusive: false, parked: true,
        pendingNote: this.texts.message('sent-back-by-user', { task: label(task), comment: text })
      })
      this.store.addMessage(conversationId, 'system', `You rejected ${label(task)}. It goes back to the assignee.`)
    }
    if (this.store.conversation(conversationId)!.phase === 'finished') this.store.updateConversation(conversationId, { phase: 'running' })
  }

  /** The user doubts a result that waits for the sign-off. The task stays there until the orchestrator has checked the objection. */
  object(conversationId: number, comments: { taskId: number; text: string }[]): void {
    const tasks = comments.map(({ taskId, text }) => ({ task: this.store.task(taskId)!, text }))
    for (const { task } of tasks)
      if (task?.conversationId !== conversationId || task.status !== 'signoff') throw new BoardError('Only a task that waits for your sign-off can get an objection.')
    for (const { task, text } of tasks) this.store.addEvent(task.id, 'User', 'comment', `Objection:\n${text}`)
    const objections = tasks.map(({ task, text }) => `${label(task)} ${task.title}\n${text}`).join('\n\n')
    this.store.addMessage(conversationId, 'user', `I object to these changes:\n\n${objections}`)
    this.store.pushInbox(conversationId, 'user', this.texts.message('user-objects', { objections }))
  }

  /** Stops a task that its agent could not finish and tells the orchestrator. */
  block(task: Task, reason: string): void {
    this.store.addEvent(task.id, 'system', 'system', reason)
    this.store.updateTask(task.id, { status: 'blocked' })
    this.store.pushInbox(task.conversationId, 'board',
      this.texts.message('blocked', { task: label(task), title: task.title, reason }))
    this.store.addMessage(task.conversationId, 'system', `${label(task)} is blocked: ${reason}`)
  }

  describe(task: Task, withThread: boolean): string {
    const { checks } = this.store.projectOf(task.conversationId)
    const roles = this.store.roles()
    const name = (id: string): string => roles.find((r) => r.id === id)?.name ?? id
    const lines = [
      `${label(task)}: ${task.title}`,
      `status: ${task.status}, assignee: ${name(task.roleId)}, gates: ${task.gates.map(name).join(' then ') || 'none'}`,
      `files: ${task.files.join(', ') || 'not declared'}`,
      `depends on: ${task.dependsOn.map((n) => `T${n}`).join(', ') || 'nothing'}`,
      ...(checks?.length && task.runChecks ? [`checks that the app runs after submit_work: ${checks.join('; ')}`] : []),
      '', task.description, '', 'Acceptance criteria:', ...task.criteria.map((c, i) => `${i + 1}. ${c}`)
    ]
    if (withThread) {
      const events = this.store.events(task.id)
      if (events.length) lines.push('', 'Thread:', ...events.map((e) => `[${e.type}] ${e.actor}: ${e.body}`))
    }
    return lines.join('\n')
  }

  overview(conversationId: number): string {
    const tasks = this.store.tasks(conversationId)
    if (!tasks.length) return 'The board is empty.'
    return tasks.map((t) => `T${t.seq} [${t.status}${t.held ? `, stopped by the ${this.stoppedBy(t)}` : ''}] ${t.title} (${t.roleId}${t.files.length ? `, files: ${t.files.join(' ')}` : ''}${t.dependsOn.length ? `, after ${t.dependsOn.map((n) => `T${n}`).join(' ')}` : ''})`).join('\n')
  }

  private stoppedBy(task: Task): string {
    return this.store.events(task.id).findLast((e) => e.type === 'system' && e.body.startsWith('Stopped this task'))?.actor.toLowerCase() ?? 'user'
  }

  lessons(conversationId: number): string {
    const { lessons } = this.store.projectOf(conversationId)
    return lessons.length ? `<lessons>\n${lessons.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n</lessons>` : ''
  }

  /** Everything that a member with an empty memory needs for a task. */
  brief(task: Task): string {
    const docs = this.documents(task.conversationId)
    const before = this.store.tasks(task.conversationId).filter((t) => task.dependsOn.includes(t.seq))
    const handovers = before.map((t) => {
      const last = this.store.events(t.id).findLast((e) => e.type === 'handover')
      return `<handover task="${label(t)}" title="${t.title}">\n${last?.body ?? 'None.'}\n</handover>`
    })
    return [
      `<documents>\n${docs.map((d) => `${d.kind}: ${d.path}`).join('\n') || 'None.'}\n</documents>`,
      this.lessons(task.conversationId),
      ...handovers,
      `<board>\n${this.overview(task.conversationId)}\n</board>`,
      `<task>\n${this.describe(task, true)}\n</task>`
    ].filter(Boolean).join('\n\n')
  }

  call(actor: Actor, name: string, args: unknown): { text: string; isError: boolean } {
    const tool = this.toolsFor(actor.kind).find((t) => t.name === name)
    if (actor.interrupted) return { text: 'The orchestrator interrupted you with a new instruction. End your turn. You get it in the next message.', isError: true }
    if (!tool) return { text: `Your role has no tool "${name}".`, isError: true }
    try {
      const input = z.object(tool.schema).parse(args)
      return { text: this.store.transaction(() => tool.handle(actor, input)), isError: false }
    } catch (e) {
      if (e instanceof BoardError || e instanceof z.ZodError) return { text: e.message, isError: true }
      throw e
    }
  }

  toolsFor(kind: Role['kind']): BoardTool[] {
    return this.tools.filter((t) => t.kinds.includes(kind))
  }

  private actorName(actor: Actor): string {
    return this.store.role(actor.roleId)?.name ?? actor.roleId
  }

  private tools: BoardTool[] = [
    {
      name: 'get_board', kinds: ['orchestrator', 'worker', 'gate'], schema: {},
      description: 'List all tasks of this request with status, assignee, and dependencies.',
      handle: (a) => this.overview(a.conversationId)
    },
    {
      name: 'read_task', kinds: ['orchestrator', 'worker', 'gate'],
      description: 'Read one task with its full thread: handovers, reviews, questions, and comments. Use it to see what another member did.',
      schema: { task: z.string().describe('Task id, for example T3') },
      handle: (a, { task }) => this.describe(this.find(a, task), true)
    },
    {
      name: 'add_comment', kinds: ['orchestrator', 'worker', 'gate'],
      description: 'Leave a note on any task for the member who works on it. It does not change the status, and a member who works now can miss it.',
      schema: { task: z.string(), text: z.string().min(1) },
      handle: (a, { task, text }) => {
        this.store.addEvent(this.find(a, task).id, this.actorName(a), 'comment', text)
        return 'Comment saved.'
      }
    },
    {
      name: 'save_document', kinds: ['orchestrator'],
      description: 'Save the PRD or the tech spec as Markdown in the project. It replaces the previous version.',
      schema: { kind: z.enum(['prd', 'tech_spec']), content: z.string().min(1) },
      handle: (a, { kind, content }) => `Saved to ${this.writeDocument(this.store.conversation(a.conversationId)!, kind, content)}`
    },
    {
      name: 'record_decision', kinds: ['orchestrator'],
      description: 'Append a decision and its reason to the decision log that every member reads.',
      schema: { decision: z.string().min(1), reason: z.string().min(1) },
      handle: (a, { decision, reason }) =>
        `Saved to ${this.writeDocument(this.store.conversation(a.conversationId)!, 'decisions', `- ${decision} Reason: ${reason}`, true)}`
    },
    {
      name: 'set_checks', kinds: ['orchestrator'],
      description: 'Set the commands that the app runs after each submit_work in this project, now and in later requests. It works only while the project has none. Run each command first, and give only commands that pass now.',
      schema: { commands: z.array(z.string().trim().min(1)).min(1).describe('Commands for the project folder that end by themselves and change no files, for example ["pnpm typecheck", "pnpm test"]') },
      handle: (a, { commands }) => {
        const { id, checks } = this.store.projectOf(a.conversationId)
        if (checks) throw new BoardError(`The checks are already set, and only the user changes them: ${checks.join('; ') || 'none'}.`)
        // These commands later run without a question.
        const refused = commands.find((c: string) => c.includes('\n') || isRiskyCommand(c))
        if (refused) throw new BoardError(`"${refused}" cannot be a check. Use one line for each command, and nothing that publishes or destroys.`)
        this.store.saveChecks(id, commands)
        this.store.addMessage(a.conversationId, 'system', `The orchestrator set the project checks: ${commands.map((c: string) => `\`${c}\``).join(', ')}. You can change them in the settings of the project, next to its name in the sidebar.`)
        return 'Saved.'
      }
    },
    {
      name: 'add_lesson', kinds: ['orchestrator'],
      description: `Remember one fact about this project for all later requests. Every member reads it in every task, so keep it short and general. The list holds at most ${MAX_LESSONS}.`,
      schema: { lesson: z.string().trim().min(1).max(300).regex(/^[^\n]*$/, 'Use one line.').describe('What to do, and why. For example: Run pnpm db:generate after a change of the schema, because the tests use the generated client.') },
      handle: (a, { lesson }) => {
        const { id, lessons } = this.store.projectOf(a.conversationId)
        if (lessons.includes(lesson)) throw new BoardError('The list has this lesson already.')
        if (lessons.length >= MAX_LESSONS) throw new BoardError(`The list is full. First call remove_lesson for the one that helps least.\n${this.lessons(a.conversationId)}`)
        this.store.saveLessons(id, [...lessons, lesson])
        this.store.addMessage(a.conversationId, 'system', `New lesson for this project: ${lesson} You can change the lessons in the settings of the project, next to its name in the sidebar.`)
        return 'Saved.'
      }
    },
    {
      name: 'remove_lesson', kinds: ['orchestrator'],
      description: 'Remove a lesson that is no longer true or that another one covers.',
      schema: { lesson: z.string().trim().min(1).describe('The exact text of the lesson') },
      handle: (a, { lesson }) => {
        const { id, lessons } = this.store.projectOf(a.conversationId)
        if (!lessons.includes(lesson)) throw new BoardError(`There is no such lesson.\n${this.lessons(a.conversationId) || 'The list is empty.'}`)
        this.store.saveLessons(id, lessons.filter((l) => l !== lesson))
        this.store.addMessage(a.conversationId, 'system', `Removed a lesson of this project: ${lesson}`)
        return 'Removed.'
      }
    },
    {
      name: 'skip_index', kinds: ['orchestrator'],
      description: 'Record that the user does not want a CodeGraph index for this project. Call it only after the user said so.',
      schema: {},
      handle: (a) => {
        if (this.codeIndex(a.conversationId) !== 'missing') throw new BoardError('There is nothing to skip.')
        this.store.skipIndex(this.store.projectOf(a.conversationId).id)
        this.store.addMessage(a.conversationId, 'system', 'This project works without CodeGraph. To change that, run codegraph init in its folder.')
        return 'Saved.'
      }
    },
    {
      name: 'create_tasks', kinds: ['orchestrator'],
      description: 'Add tasks to the board in SDLC order. depends_on can point to existing tasks and to earlier tasks in the same call.',
      schema: {
        tasks: z.array(z.object({
          title: z.string().min(1).describe('Short and specific, at most 8 words'),
          role: z.string().describe('Role id of the assignee, for example implementor'),
          description: z.string().min(1).describe('Complete instructions. The assignee does not see the chat.'),
          acceptance_criteria: z.array(z.string().min(1)).min(1).describe('One to three testable statements that the user agreed to in the chat, word for word'),
          gates: z.array(z.string()).describe('Role ids that must approve, in order. Empty for none.'),
          depends_on: z.array(z.string()).describe('Task ids, for example ["T1"]'),
          files: z.array(z.string()).describe('Every file or folder, relative to the project, that the task creates or changes. Empty when unknown, and then the task runs alone.'),
          run_checks: z.boolean().default(true).describe('Whether the app runs the check commands of the project after submit_work. False for documents, and when the checks can only pass after a later task.')
        })).min(1)
      },
      handle: (a, { tasks }) => {
        if (this.codeIndex(a.conversationId) === 'missing')
          throw new BoardError('This project has no CodeGraph index, and the user requires CodeGraph. Ask the user whether to create it, and end your turn. After a yes, run: codegraph init -y --local-only. After a no, call skip_index.')
        this.requireCodeGraph(a)
        this.requireAgreement(a.conversationId, tasks.flatMap((t: { acceptance_criteria: string[] }) => t.acceptance_criteria))
        const created: Task[] = []
        for (const t of tasks) {
          this.checkRoles(t.role, t.gates)
          created.push(this.store.addTask({
            conversationId: a.conversationId, title: t.title, description: t.description, roleId: t.role,
            files: this.checkFiles(t.files), criteria: t.acceptance_criteria, gates: t.gates, dependsOn: t.depends_on.map((d: string) => this.find(a, d).seq),
            runChecks: t.run_checks
          }))
        }
        const { phase } = this.store.conversation(a.conversationId)!
        const list = created.map((t) => `${label(t)} ${t.title}`).join('\n')
        if (phase === 'running') return `Created and queued:\n${list}`
        if (phase === 'finished') this.store.updateConversation(a.conversationId, { phase: 'planning' })
        return this.texts.message('plan-created', { tasks: list })
      }
    },
    {
      name: 'update_task', kinds: ['orchestrator'],
      description: 'Change a task that is not running and not finished. Omitted fields stay as they are.',
      schema: {
        task: z.string(), title: z.string().optional(), description: z.string().optional(), role: z.string().optional(),
        acceptance_criteria: z.array(z.string()).min(1).optional(), gates: z.array(z.string()).optional(),
        files: z.array(z.string()).optional(), run_checks: z.boolean().optional()
      },
      handle: (a, args) => {
        const task = this.find(a, args.task)
        if (!['todo', 'blocked', 'needs_discussion', 'rejected'].includes(task.status) && !task.held)
          throw new BoardError(`${label(task)} is "${task.status}" and cannot change now. If it runs, call stop_task first.`)
        this.requireAgreement(a.conversationId, (args.acceptance_criteria ?? []).filter((c: string) => !task.criteria.includes(c)))
        const roleId = args.role ?? task.roleId
        const gates = args.gates ?? task.gates
        this.checkRoles(roleId, gates)
        this.store.updateTask(task.id, {
          title: args.title ?? task.title, description: args.description ?? task.description, roleId, gates,
          gateIndex: 0, criteria: args.acceptance_criteria ?? task.criteria,
          files: this.checkFiles(args.files ?? task.files), runChecks: args.run_checks ?? task.runChecks, parked: isStarted(task),
          // A fresh session, so that the assignee reads the new text.
          sessionId: null, escalated: task.escalated && roleId === task.roleId
        })
        return `${label(task)} updated.`
      }
    },
    {
      name: 'cancel_task', kinds: ['orchestrator'],
      description: 'Cancel a task that is not running. Tasks that depend on it can then start.',
      schema: { task: z.string(), reason: z.string().min(1) },
      handle: (a, { task: ref, reason }) => {
        const task = this.find(a, ref)
        if (['in_progress', 'in_review', 'signoff', 'done'].includes(task.status) && !task.held) throw new BoardError(`${label(task)} is "${task.status}" and cannot be cancelled. If it runs, call stop_task first.`)
        this.store.addEvent(task.id, this.actorName(a), 'system', `Cancelled: ${reason}`)
        this.store.updateTask(task.id, { status: 'cancelled', held: false })
        return `${label(task)} cancelled.`
      }
    },
    {
      name: 'instruct_member', kinds: ['orchestrator'],
      description: 'Interrupt the member who works on a task and give it a new instruction. It continues at once in the same session. Commands that it runs in the background end.',
      schema: { task: z.string(), instruction: z.string().min(1).describe('Complete, because the member does not see the chat. Say what to leave out, too.') },
      handle: (a, { task: ref, instruction }) => {
        const task = this.find(a, ref)
        if (!['in_progress', 'in_review', 'rejected'].includes(task.status))
          throw new BoardError(`Nobody works on ${label(task)}, because it is "${task.status}". Use update_task, answer_question, unblock_task, or reopen_task.`)
        this.store.addEvent(task.id, this.actorName(a), 'answer', instruction)
        this.store.updateTask(task.id, {
          pendingNote: [task.pendingNote, this.texts.message('new-instruction', { instruction })].filter(Boolean).join('\n\n')
        })
        if (!task.held) this.interrupt(task.id)
        return `The member of ${label(task)} gets this as its next message${task.held ? ' after resume_task' : ''}.`
      }
    },
    {
      name: 'stop_task', kinds: ['orchestrator'],
      description: 'Stop a task that has started, while the others go on. It stays stopped until resume_task. A stopped task can be changed or cancelled.',
      schema: { task: z.string(), reason: z.string().min(1) },
      handle: (a, { task: ref, reason }) => {
        const task = this.find(a, ref)
        if (!isStarted(task) || task.held) throw new BoardError(`${label(task)} is "${task.status}"${task.held ? ' and already stopped' : ' and does not run'}.`)
        this.store.addEvent(task.id, this.actorName(a), 'system', `Stopped this task: ${reason}`)
        this.store.updateTask(task.id, { held: true })
        this.interrupt(task.id)
        return `${label(task)} stopped.`
      }
    },
    {
      name: 'resume_task', kinds: ['orchestrator'],
      description: 'Let a stopped task go on.',
      schema: { task: z.string() },
      handle: (a, { task: ref }) => {
        const task = this.find(a, ref)
        if (!task.held) throw new BoardError(`${label(task)} is not stopped.`)
        this.store.addEvent(task.id, this.actorName(a), 'system', 'Resumed this task.')
        this.store.updateTask(task.id, { held: false })
        return `${label(task)} continues.`
      }
    },
    {
      name: 'start_work', kinds: ['orchestrator'],
      description: 'Let the team start on the board. Call it only after the user approved the plan.',
      schema: {},
      handle: (a) => {
        this.startWork(a.conversationId)
        return this.texts.message('work-started')
      }
    },
    {
      name: 'answer_question', kinds: ['orchestrator'],
      description: 'Answer a member who waits on a task with status needs_discussion. The member then continues.',
      schema: { task: z.string(), answer: z.string().min(1) },
      handle: (a, { task: ref, answer }) => {
        const task = this.find(a, ref)
        if (task.status !== 'needs_discussion') throw new BoardError(`${label(task)} has no open question.`)
        this.store.addEvent(task.id, this.actorName(a), 'answer', answer)
        this.store.updateTask(task.id, {
          status: this.resumeStatus(task), pendingNote: this.texts.message('question-answered', { answer })
        })
        return `${label(task)} continues.`
      }
    },
    {
      name: 'unblock_task', kinds: ['orchestrator'],
      description: 'Put a blocked task back to work with guidance for the assignee.',
      schema: { task: z.string(), guidance: z.string().min(1) },
      handle: (a, { task: ref, guidance }) => {
        const task = this.find(a, ref)
        if (task.status !== 'blocked') throw new BoardError(`${label(task)} is not blocked.`)
        this.store.addEvent(task.id, this.actorName(a), 'answer', guidance)
        this.store.updateTask(task.id, {
          status: this.resumeStatus(task),
          pendingNote: [task.pendingNote, this.texts.message('guidance', { guidance })].filter(Boolean).join('\n\n')
        })
        return `${label(task)} continues.`
      }
    },
    {
      name: 'reopen_task', kinds: ['orchestrator'],
      description: 'Send a finished task back to its assignee, for example when a later task shows that it is wrong.',
      schema: { task: z.string(), reason: z.string().min(1) },
      handle: (a, { task: ref, reason }) => {
        const task = this.find(a, ref)
        if (task.status !== 'done' && task.status !== 'signoff') throw new BoardError(`${label(task)} is not finished.`)
        if (this.store.conversation(a.conversationId)!.phase === 'finished') this.store.updateConversation(a.conversationId, { phase: 'running' })
        this.reject(task, this.actorName(a), reason)
        this.store.updateTask(task.id, { parked: true })
        return `${label(task)} goes back to the assignee.`
      }
    },
    {
      name: 'submit_work', kinds: ['worker', 'gate'],
      description: 'Hand over your finished task. This is the only way to finish it.',
      schema: {
        summary: z.string().min(1).describe('What you did and which decisions you made'),
        files: z.array(z.string()).describe('Files that you created or changed'),
        verification: z.string().min(1).describe('What you tried and its result, and what you did not test'),
        open_points: z.string().describe('Known gaps and hints for the next member. Empty if none.')
      },
      handle: (a, args) => {
        const task = this.own(a, 'in_progress')
        this.requireCodeGraph(a)
        const body = [
          args.summary, args.files.length ? `Files: ${args.files.join(', ')}` : '',
          `Verification: ${args.verification}`, args.open_points ? `Open: ${args.open_points}` : ''
        ].filter(Boolean).join('\n\n')
        this.store.addEvent(task.id, this.actorName(a), 'handover', body)
        const unchecked = task.runChecks && !!this.store.projectOf(a.conversationId).checks?.length
        this.store.updateTask(task.id, {
          status: task.gates.length || unchecked ? 'in_review' : 'signoff', unchecked, gateIndex: 0, exclusive: false, pendingNote: null
        })
        return this.texts.message('recorded')
      }
    },
    {
      name: 'ask_orchestrator', kinds: ['worker', 'gate'],
      description: 'Ask about something that you cannot settle from the documents, the board, or the code. End your turn after it.',
      schema: { question: z.string().min(1).describe('The question, the options, and your recommendation') },
      handle: (a, { question }) => {
        const task = this.store.task(a.taskId!)!
        if (task.status !== 'in_progress' && task.status !== 'in_review') throw new BoardError(`${label(task)} is "${task.status}" now. End your turn.`)
        this.store.addEvent(task.id, this.actorName(a), 'question', question)
        this.store.updateTask(task.id, { status: 'needs_discussion' })
        this.store.pushInbox(a.conversationId, 'board', this.texts.message('member-asks', { who: this.actorName(a), task: label(task), title: task.title, question }))
        return this.texts.message('question-sent')
      }
    },
    {
      name: 'approve_task', kinds: ['gate'],
      description: 'Approve the task. Give evidence for every acceptance criterion.',
      schema: {
        evidence: z.array(z.object({
          criterion: z.number().int().min(1).describe('Number of the criterion'),
          proof: z.string().min(1).describe('File and line, or command and result')
        }))
      },
      handle: (a, { evidence }) => {
        const task = this.own(a, 'in_review')
        this.requireCodeGraph(a)
        const proven = new Set(evidence.map((e: { criterion: number }) => e.criterion))
        const missing = task.criteria.map((_, i) => i + 1).filter((n) => !proven.has(n))
        if (missing.length) throw new BoardError(`Evidence is missing for criterion ${missing.join(', ')}. Verify it, or reject the task.`)
        this.store.addEvent(task.id, this.actorName(a), 'approved',
          evidence.map((e: { criterion: number; proof: string }) => `${e.criterion}. ${e.proof}`).join('\n'))
        const next = task.gateIndex + 1
        this.store.updateTask(task.id, { gateIndex: next, exclusive: false, status: next < task.gates.length ? 'in_review' : 'signoff', pendingNote: null })
        return this.texts.message('recorded')
      }
    },
    {
      name: 'retry_alone', kinds: ['gate'],
      description: 'Postpone your check until no other task runs in the project. Use it when a check fails because of the unfinished work of another task.',
      schema: { reason: z.string().min(1).describe('The failure and the task that causes it') },
      handle: (a, { reason }) => {
        const task = this.own(a, 'in_review')
        if (task.exclusive) throw new BoardError('No other task runs now. Approve or reject.')
        this.store.addEvent(task.id, this.actorName(a), 'comment', `Checks again when no other task runs: ${reason}`)
        this.store.updateTask(task.id, { exclusive: true })
        return this.texts.message('recorded')
      }
    },
    {
      name: 'reject_task', kinds: ['gate'],
      description: 'Reject the task. Wrong work goes back to the assignee, and an unclear task goes to the orchestrator.',
      schema: {
        cause: z.enum(['wrong_work', 'unclear_task']).describe('wrong_work: the assignee can fix every point with the task as it is written. unclear_task: a criterion or the description contradicts something or has two meanings, so the task itself must change first'),
        reasons: z.array(z.string().min(1)).min(1).describe('One problem per item: file, what is wrong, what is expected. For an unclear task: the text that is unclear and what has to be decided')
      },
      handle: (a, { cause, reasons }) => {
        this.requireCodeGraph(a)
        const task = this.own(a, 'in_review')
        const list = reasons.map((r: string) => `- ${r}`).join('\n')
        return cause === 'unclear_task' ? this.returnUnclear(task, this.actorName(a), list) : this.reject(task, this.actorName(a), list)
      }
    }
  ]
}
