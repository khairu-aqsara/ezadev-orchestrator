import { isCovered, isSettled, isStarted, overlaps } from '../shared/scope.ts'
import { imagePath, type SessionUpdate, toLimits, type ToolCallInfo, toolImages, toolTitle } from './acp.ts'
import type { Actor, Board } from './board.ts'
import type { CheckResult } from './checks.ts'
import type { InboxItem, Store } from './db.ts'
import { editedProjectFiles } from './policy.ts'
import { Background } from './background.ts'
import { LIMITS, type Limits, Watchdog } from './watchdog.ts'
import { MemberCommands } from './member-commands.ts'
import type { AgentChoice, Attachment, BackgroundCommand, Role, Run, Task, Upload, Usage } from '../shared/types.ts'

export interface AgentHandle {
  sessionId: string
  /** False when the agent could not continue the old session and started an empty one. */
  resumed: boolean
  /** Name of the model in use. Empty when the agent does not tell. */
  model: string
  /** Runs one turn. Null when the agent does not tell its usage. */
  prompt(text: string, files?: Attachment[]): Promise<Usage | null>
  cancel(): void
  close(): void
}

export interface OpenOptions {
  role: Role
  actor: Actor
  cwd: string
  sessionId: string | null
  onUpdate(update: SessionUpdate): void
  onPermission(call: ToolCallInfo): Promise<boolean>
}

export interface AgentRunner {
  label(agentId: string): string
  open(options: OpenOptions): Promise<AgentHandle>
}

export interface EngineHooks {
  /** A stopped member no longer waits for an answer of the user. */
  stopped(taskId: number): void
  changed(conversationId: number): void
  permission(role: Role, actor: Actor, cwd: string, call: ToolCallInfo): Promise<boolean>
  attention(conversationId: number, attention: Attention): void
  /** Copies an image that has no lasting place on the disk. */
  keepImages(conversationId: number, images: Upload[]): Attachment[]
  check(command: string, cwd: string, signal: AbortSignal): Promise<CheckResult>
}

/** Records what a run changes in the project. The end returns the changed files. */
export interface ChangeRecorder {
  begin(runId: number, conversationId: number): Promise<void>
  end(runId: number): Promise<string[]>
  undo(taskId: number): Promise<string[]>
}

/** A moment at which the app needs the user. */
export interface Attention { title: string; body: string }

const MAX_NUDGES = 2
/** Some agents ignore a cancel while a command runs. */
const CANCEL_MS = 5000
/** Late updates of a turn that just ended do not start a new one. */
const AFTERMATH_MS = 2000
const SWEEP_MS = 2000
const ORCHESTRATOR_IDLE_MS = 10 * 60_000
const HISTORY_MESSAGES = 40
/** Documents that the checks of a project do not cover. A README or content of the app can be part of a test. */
const DOCUMENT = /^docs\/.+\.md$/i
/** Rejections that the orchestrator reads at the end of a request, to learn from them. */
const SHOWN_REJECTIONS = 10
const SHOWN_REASON = 400
/** Files that a gate reads in its first message. get_changes has them all. */
const SHOWN_FILES = 40
/** A usage limit lasts for hours, but a crash does not, so an agent that failed gets another chance after this time. */
const REST_MS = 10 * 60_000

interface ActiveTask {
  projectId: number
  conversationId: number
  /** Files that the app refused because another task has them. */
  refused: string[]
  handle: Pick<AgentHandle, 'cancel' | 'close'> | null
  /** Absent for a step without an agent. */
  commands?: MemberCommands
  actor?: Actor
  stopped: boolean
  /** Ends the wait for the first snapshot. */
  release?(): void
  /** An approval can still turn out not to count. */
  review: boolean
  check?: boolean
  /** The agent and role that do the step. Null for a check run, which needs no agent. */
  member: string | null
}

/** A command can have backticks and line breaks. */
const inCode = (command: string): string => `\`\` ${command.replace(/\s+/g, ' ').slice(0, 300)} \`\``

const keyOf = ({ agentId, model, effort }: AgentChoice): string => JSON.stringify([agentId, model, effort])
const memberOf = (role: Role, choice: AgentChoice): string => `${role.id}:${keyOf(choice)}`
const teamOf = ({ agentId, model, effort, extra }: Role): AgentChoice[] => [{ agentId, model, effort }, ...extra]
const settingsOf = (role: Role): string => JSON.stringify([teamOf(role), role.backup, role.stronger])

interface OrchestratorSession {
  handle: AgentHandle | null
  settings: string
  busy: boolean
  stopped: boolean
  /** Ends the wait for something that is not the agent, such as the first snapshot. */
  release(): void
  watchdog: Watchdog
  background: Background
  /** Commands that ended with the process of the agent. It resumes without knowing that. */
  lost: string[]
  /** The agent works by itself, because a command in the background ended. */
  awake: boolean
  endedAt: number
  /** Why the last turn failed, while the app tries it again. */
  failure: string | null
  runId: number
  messageId: number | null
  text: string
  idle?: NodeJS.Timeout
  sweep?: NodeJS.Timeout
}

/** Turns the state of the board into agent runs. Each tick starts what is ready. */
export class Engine {
  private store: Store
  private board: Board
  private runner: AgentRunner
  private hooks: EngineHooks
  private changes: ChangeRecorder
  /** By task id. All members share the working tree, so tasks run together only on separate files. */
  private activeTasks = new Map<number, ActiveTask>()
  private orchestrators = new Map<number, OrchestratorSession>()
  /** Tasks whose last run failed and that the app tries once more, with the error. */
  private retries = new Map<number, string>()
  /** Steps that stay with one agent, with the settings of the role at that moment. Other settings end it. */
  private bound = new Map<string, { choice: AgentChoice; settings: string }>()
  /** When each agent of a role last got a task, as a counter. */
  private lastUse = new Map<string, number>()
  private uses = 0
  /** Until when an agent that failed gets new tasks only if no other agent of the role can take them. */
  private resting = new Map<string, number>()
  /** Files of a task that changed during its reviews since the last handover, and whether an approval was already taken back. */
  private touched = new Map<number, { files: Set<string>; repeated: boolean }>()
  private limits: Limits
  private closed = false

  constructor(store: Store, board: Board, runner: AgentRunner, changes: ChangeRecorder, hooks: EngineHooks, limits = LIMITS) {
    this.limits = limits
    this.store = store
    this.board = board
    this.runner = runner
    this.changes = changes
    this.hooks = hooks
    // After the transaction of the call, because a stop writes to the board too.
    board.interrupt = (id) => queueMicrotask(() => this.interrupt(id))
  }

  tick(): void {
    if (this.closed) return
    const running = this.store.conversationsIn('running')
    for (const projectId of new Set(running.map((c) => c.projectId))) {
      const limit = this.store.settings().parallel
      while ([...this.activeTasks.values()].filter((a) => a.projectId === projectId).length < limit) {
        const task = this.nextTask(projectId)
        if (!task) break
        void this.runTask(projectId, task)
      }
    }
    for (const { id } of running)
      if (![...this.activeTasks.values()].some((a) => a.conversationId === id)) this.finishIfDone(id)
    for (const id of this.store.inboxConversations()) {
      if (this.orchestrators.get(id)?.busy) continue
      const paused = this.store.conversation(id)!.phase === 'paused'
      if (!paused || this.store.inbox(id).some((m) => m.source === 'user')) void this.runOrchestrator(id)
    }
  }

  /** The agent that the step is bound to, as long as the user keeps the settings of the role. */
  private withAgent(step: string, role: Role): Role {
    const bound = this.bound.get(step)
    return bound?.settings === settingsOf(role) ? { ...role, ...bound.choice } : role
  }

  private bind(step: string, role: Role, choice: AgentChoice): void {
    this.bound.set(step, { choice, settings: settingsOf(role) })
  }

  private isResting(choice: AgentChoice): boolean {
    return (this.resting.get(keyOf(choice)) ?? 0) > Date.now()
  }

  /**
   * The agent for a task that starts now: the one with the fewest running tasks of this role, then the one that waited longest.
   * An agent that just failed comes last. It is free again at once, so it would take each new task and fail again.
   */
  private assign(step: string, role: Role, task: Task, review: boolean): Role {
    const known = this.withAgent(step, role)
    if (known !== role) return known
    if (!review && task.escalated && role.stronger) {
      this.bind(step, role, role.stronger)
      return { ...role, ...role.stronger }
    }
    const team = teamOf(role)
    // The session of a worker knows the task. The app can have restarted since.
    const own = review ? [] : team.filter((c) => c.agentId === task.sessionAgent && !this.isResting(c))
    const load = (c: AgentChoice): number => [...this.activeTasks.values()].filter((a) => a.member === memberOf(role, c)).length
    const used = (c: AgentChoice): number => this.lastUse.get(memberOf(role, c)) ?? 0
    const [choice] = (own.length ? own : team)
      .sort((a, b) => Number(this.isResting(a)) - Number(this.isResting(b)) || load(a) - load(b) || used(a) - used(b))
    // A gate starts empty each time, so any agent can do its next review.
    if (!review) this.bind(step, role, choice)
    return { ...role, ...choice }
  }

  /** Who can take over from an agent of the role: first the backup, then the others. */
  private othersThan(failed: AgentChoice, role: Role): AgentChoice[] {
    return [...(role.backup ? [role.backup] : []), ...teamOf(role)].filter((c) => keyOf(c) !== keyOf(failed))
      .sort((a, b) => Number(this.isResting(a)) - Number(this.isResting(b)))
  }

  /** After a failure, another agent of the role takes over. Returns its name, or null when the role has only one. */
  private switchAgent(step: string, role: Role, failed: AgentChoice): string | null {
    this.resting.set(keyOf(failed), Date.now() + REST_MS)
    const next = this.othersThan(failed, role).at(0)
    if (!next) return null
    this.bind(step, role, next)
    return `${next === role.backup ? 'the backup ' : ''}${this.runner.label(next.agentId)}`
  }

  /** Tasks of a project that run or are allowed to run. */
  private projectTasks(projectId: number): Task[] {
    const ids = new Set(this.store.conversationsIn('running').filter((c) => c.projectId === projectId).map((c) => c.id))
    // A paused request can still have an agent that is stopping.
    for (const a of this.activeTasks.values()) if (a.projectId === projectId) ids.add(a.conversationId)
    return [...ids].sort((a, b) => a - b).flatMap((id) => this.store.tasks(id))
  }

  private nextTask(projectId: number): Task | undefined {
    const all = this.projectTasks(projectId)
    const settled = new Set(all.filter((t) => isSettled(t) && !this.activeTasks.get(t.id)?.review).map((t) => `${t.conversationId}:${t.seq}`))
    const idle = all.filter((t) => !this.activeTasks.has(t.id) && !t.held && this.store.conversation(t.conversationId)!.phase === 'running')
    // Finish what is on the way before anything new starts.
    const ready = [
      ...idle.filter((t) => t.status === 'in_progress'),
      ...idle.filter((t) => t.status === 'rejected'),
      ...idle.filter((t) => t.status === 'in_review'),
      ...idle.filter((t) => t.status === 'todo' && t.dependsOn.every((d) => settled.has(`${t.conversationId}:${d}`)))
    ]
    const alone = ready.find((t) => t.exclusive)
    // Start nothing else, so that the project becomes quiet.
    if (alone) return this.hasRoom(alone, all) ? alone : undefined
    // Two test runs at the same moment can use the same files or database.
    const checking = [...this.activeTasks.values()].some((a) => a.projectId === projectId && a.check)
    return ready.find((t) => !(checking && t.status === 'in_review' && t.unchecked) && this.hasRoom(t, all))
  }

  /**
   * Whether a task can run next to the others. Started tasks that are not parked never share a file with each other,
   * and a parked task gives way to them. That order prevents two tasks from waiting for each other.
   */
  private hasRoom(task: Task, all: Task[]): boolean {
    return all.every((other) => {
      if (other.id === task.id) return true
      const known = task.files.length > 0 && other.files.length > 0
      if (this.activeTasks.has(other.id)) return known && !task.exclusive && !other.exclusive && !overlaps(task.files, other.files)
      return !isStarted(other) || other.parked || !known || !overlaps(task.files, other.files)
    })
  }

  /** Reserves files that a worker edits outside its declared list. Returns false when another task has them. */
  private claim(taskId: number, active: ActiveTask, call: ToolCallInfo, cwd: string): boolean {
    const task = this.store.task(taskId)!
    if (task.files.length === 0) return true
    const extra = editedProjectFiles(call, cwd).filter((f) => !isCovered(f, task.files))
    if (extra.length === 0) return true
    const holder = this.projectTasks(active.projectId)
      .find((t) => t.id !== taskId && (this.activeTasks.has(t.id) || (isStarted(t) && !t.parked)) && overlaps(t.files, extra))
    if (holder) {
      active.refused.push(...extra)
      return false
    }
    this.store.updateTask(taskId, { files: [...task.files, ...extra] })
    return true
  }

  private neighbours(taskId: number, projectId: number): string {
    const others = this.projectTasks(projectId).filter((t) => t.id !== taskId && this.activeTasks.has(t.id))
    if (!others.length) return ''
    return `<running_now>\n${this.board.texts.message('others-work-now', { tasks: others.map((t) => `${t.title}: ${t.files.join(', ')}`).join('\n') })}\n</running_now>`
  }

  private finishIfDone(conversationId: number): void {
    const tasks = this.store.tasks(conversationId)
    if (!tasks.every((t) => t.status === 'done' || t.status === 'cancelled')) return
    this.store.updateConversation(conversationId, { phase: 'finished' })
    // The orchestrator was not awake when the user sent tasks back.
    const reported = this.store.messages(conversationId).findLast((m) => m.author === 'orchestrator' && m.text)?.createdAt ?? ''
    const asked = tasks.flatMap((t) => this.store.events(t.id)
      .filter((e) => e.actor === 'User' && e.type === 'rejected' && e.createdAt > reported).map((e) => `T${t.seq}:\n${e.body}`))
    const rejections = tasks.flatMap((t) => this.store.events(t.id).filter((e) => e.type === 'rejected' && e.actor !== 'User' && e.createdAt > reported)
      .map((e) => `T${t.seq}, ${e.actor}: ${e.body.length > SHOWN_REASON ? `${e.body.slice(0, SHOWN_REASON)}…` : e.body}`)).slice(-SHOWN_REJECTIONS)
    const { texts } = this.board
    this.store.pushInbox(conversationId, 'board', [
      asked.length && texts.message('work-sent-back', { comments: asked.join('\n') }),
      texts.message('all-finished'),
      rejections.length && texts.message('learn-from-rejections', { rejections: rejections.join('\n') })
    ].filter(Boolean).join('\n\n'))
    this.hooks.changed(conversationId)
  }

  private async runTask(projectId: number, task: Task): Promise<void> {
    const purpose = task.status !== 'in_review' ? 'work' : task.unchecked ? 'check' : 'review'
    const review = purpose === 'review'
    const chosen = this.store.role(review ? task.gates[task.gateIndex] : task.roleId)
    if (!chosen) {
      this.board.block(task, `The role "${review ? task.gates[task.gateIndex] : task.roleId}" no longer exists.`)
      this.hooks.changed(task.conversationId)
      return this.tick()
    }
    // Its own step after an escalation, so that the agent whose work was rejected is not bound to it.
    const step = `${task.id}:${chosen.id}${!review && task.escalated ? ':stronger' : ''}`
    const role = purpose === 'check' ? chosen : this.assign(step, chosen, task, review)
    const member = purpose === 'check' ? null : memberOf(role, role)
    if (member) this.lastUse.set(member, ++this.uses)
    const active: ActiveTask = { projectId, conversationId: task.conversationId, refused: [], handle: null, stopped: false, review, check: purpose === 'check', member }
    if (purpose === 'work') this.touched.delete(task.id)
    this.activeTasks.set(task.id, active)
    this.store.updateTask(task.id, { parked: false, ...(purpose === 'work' && { status: 'in_progress' as const }) })
    const runId = this.store.startRun({
      conversationId: task.conversationId, taskId: task.id, purpose,
      ...(purpose === 'check' ? { roleId: 'checks', agentLabel: 'Ezadev Orchestrator', model: '' }
        : { roleId: role.id, agentLabel: this.runner.label(role.agentId), model: role.model })
    })
    this.hooks.changed(task.conversationId)

    let status: Run['status'] = 'finished'
    let error: string | null = null
    try {
      if (purpose === 'check') await this.check(task, active, runId)
      else await this.work(task, role, review, active, runId, this.othersThan(role, chosen).length > 0)
    } catch (e) {
      status = 'failed'
      error = (e as Error).message
    }
    const left = active.commands?.close() ?? []
    if (left.length) this.store.addEvent(task.id, 'system', 'system', `Still ran in the background at the end of the run, so the app stopped it:\n${left.map((c) => `- ${inCode(c)}`).join('\n')}`)
    active.handle?.close()
    // Before other tasks start, so that their changes do not mix in.
    const changed = await this.changes.end(runId)
    if (active.stopped) status = 'cancelled'
    this.store.endRun(runId, status, status === 'failed' ? error : null)
    const after = this.store.task(task.id)!
    // An agent that fails after it handed over has done its part.
    if (status === 'failed' && !this.hasMoved(task, after, purpose === 'work' ? 'in_progress' : 'in_review')) {
      const who = purpose === 'check' ? 'The check run' : `${role.name} (${this.runner.label(role.agentId)})`
      if (this.retries.delete(task.id)) {
        if (purpose !== 'check') this.resting.set(keyOf(role), Date.now() + REST_MS)
        this.bound.delete(step)
        this.board.block(after, `${who} stopped with an error, also on the second try: ${error}`)
      } else {
        this.retries.set(task.id, error!)
        const next = purpose === 'check' ? null : this.switchAgent(step, chosen, role)
        this.store.addEvent(task.id, 'system', 'system', `${who} stopped with an error, so ${next ? `${next} takes over` : 'the app tries once more'}: ${error}`)
      }
    } else {
      this.retries.delete(task.id)
      if (member && status === 'finished') this.resting.delete(keyOf(role))
      // The next review goes to whoever is free then.
      if (review && chosen.extra.length) this.bound.delete(step)
    }
    if (review) this.afterReview(task, after, role.name, changed)
    this.recorders.delete(runId)
    this.activeTasks.delete(task.id)
    // The agent finished the task at the moment of the stop.
    if (this.store.task(task.id)?.held && isSettled(this.store.task(task.id)!)) this.store.updateTask(task.id, { held: false })
    if (!this.closed && this.store.task(task.id)?.status === 'signoff')
      this.hooks.attention(task.conversationId, { title: `T${task.seq} waits for your sign-off`, body: task.title })
    this.hooks.changed(task.conversationId)
    this.tick()
  }

  /** An approval counts only for the files that the member handed over, no matter who changed them since. */
  private afterReview(before: Task, after: Task, gateName: string, changed: string[]): void {
    const work = new Set(this.store.taskRuns(after.id).filter((r) => r.purpose === 'work').map((r) => r.id))
    const own = new Set(this.store.changes(after.conversationId).filter((c) => work.has(c.runId)).flatMap((c) => c.paths))
    const judged = changed.filter((f) => own.has(f) || isCovered(f, after.files))
    const state = this.touched.get(after.id) ?? { files: new Set(), repeated: false }
    for (const f of judged) state.files.add(f)
    this.touched.set(after.id, state)
    const approved = after.status === 'signoff' || (after.status === 'in_review' && after.gateIndex > before.gateIndex)
    if (approved && state.files.size) {
      this.board.repeatReview(after, gateName, [...state.files], state.repeated)
      this.touched.set(after.id, { files: new Set(), repeated: true })
    } else if (changed.length)
      this.store.addEvent(after.id, 'system', 'system', `Changed while ${gateName} reviewed: ${changed.slice(0, 10).join(', ')}${changed.length > 10 ? `, and ${changed.length - 10} more` : ''}`)
  }

  /** Whether a call to the board ended the step that the task was on. */
  private hasMoved(before: Task, after: Task, waiting: Task['status']): boolean {
    return after.status !== waiting || after.gateIndex !== before.gateIndex || after.exclusive !== before.exclusive
  }

  /** Whether all recorded work on a task changed documents only. */
  private onlyDocuments(task: Task): boolean {
    const changes = new Map(this.store.changes(task.conversationId).map((c) => [c.runId, c]))
    const work = this.store.taskRuns(task.id).filter((r) => r.purpose === 'work').map((r) => changes.get(r.id))
    // Without a full record nobody knows what changed.
    return work.every((c) => c?.end) && work.some((c) => c!.paths.length) && work.every((c) => c!.paths.every((p) => DOCUMENT.test(p)))
  }

  /** Runs the check commands of the project on a handed over task. */
  private async check(task: Task, active: ActiveTask, runId: number): Promise<void> {
    if (this.onlyDocuments(task)) {
      this.store.addEvent(task.id, 'Project checks', 'system', 'Not run, because the task changed only Markdown files in docs/.')
      return this.board.finishChecks(task, [])
    }
    const { path, checks } = this.store.projectOf(task.conversationId)
    const abort = new AbortController()
    const stop = (): void => abort.abort()
    active.handle = { cancel: stop, close: stop }
    // A check can change files too, for example a formatter.
    await this.changes.begin(runId, task.conversationId)
    const results: (CheckResult & { command: string })[] = []
    const run = async (command: string): Promise<CheckResult> => {
      const item = this.store.addRunItem(runId, 'tool', command, null, 'in_progress')
      this.hooks.changed(task.conversationId)
      const result = await this.hooks.check(command, path, abort.signal)
      this.store.updateRunItem(item, command, result.ok ? 'completed' : 'failed')
      return result
    }
    for (const command of task.runChecks ? checks ?? [] : []) {
      if (active.stopped) return
      results.push({ command, ...(await run(command)) })
    }
    // Another task that ran at the same moment can be the cause, so the assignee gets no blame yet.
    const disturbed = (): boolean => !active.stopped && !task.exclusive && results.some((r) => !r.ok) && this.store.filesAround(runId).others.length > 0
    // Often a member ran the same tests at that moment. A second try costs less than a wait for all other tasks.
    if (disturbed())
      for (const r of results.filter((r) => !r.ok)) {
        if (active.stopped) return
        Object.assign(r, await run(r.command))
      }
    if (active.stopped) return
    if (disturbed()) {
      this.store.addEvent(task.id, 'Project checks', 'system', `Run again when no other task runs, because this failed twice next to other tasks: ${results.filter((r) => !r.ok).map((r) => `\`${r.command}\``).join(', ')}`)
      this.store.updateTask(task.id, { exclusive: true })
    } else this.board.finishChecks(task, results)
  }

  private async work(task: Task, role: Role, review: boolean, active: ActiveTask, runId: number, replaceable: boolean): Promise<void> {
    const cwd = this.store.projectOf(task.conversationId).path
    const actor: Actor = { conversationId: task.conversationId, roleId: role.id, kind: review ? 'gate' : 'worker', taskId: task.id }
    active.actor = actor
    // A gate starts empty each time, so that it judges the files and not its memory.
    const oldSession = !review && task.sessionAgent === role.agentId ? task.sessionId : null
    const recorded = this.changes.begin(runId, task.conversationId)
    const watchdog = new Watchdog(this.limits)
    const record = this.recorder(runId, task.conversationId)
    const commands = active.commands = new MemberCommands(watchdog, this.limits, () => this.hooks.changed(task.conversationId))
    const handle = await this.runner.open({
      // A tester who is the assignee may write files. The same role as a gate may not.
      role: { ...role, kind: actor.kind }, actor, cwd, sessionId: oldSession,
      onUpdate: (u) => { watchdog.seen(u); commands.seen(u); record(u); this.recordSpending(runId, role.agentId, active.handle as AgentHandle | null, u) },
      onPermission: async (call) => (review || this.claim(task.id, active, call, cwd)) && watchdog.question(this.hooks.permission(role, actor, cwd, call))
    })
    active.handle = handle
    if (handle.model) this.store.setRunModel(runId, handle.model)
    this.hooks.changed(task.conversationId)
    await Promise.race([recorded, new Promise<void>((r) => { active.release = r; if (active.stopped) r() })])
    if (active.stopped) return
    if (!review) this.store.updateTask(task.id, { sessionId: handle.sessionId, sessionAgent: role.agentId })

    const note = task.pendingNote
    const { texts } = this.board
    const name = `T${task.seq}`
    let prompt: string
    if (handle.resumed) prompt = [this.newComments(task, role, runId), note ?? texts.message('interrupted')].filter(Boolean).join('\n\n')
    else {
      // Next to the criteria, because a rule that stands far from them gets lost.
      const goal = review ? this.judgement(task, role, runId) : texts.message(task.gates.includes('tester') ? 'do-task-with-tester' : 'do-task', { task: name })
      prompt = [this.board.brief(this.store.task(task.id)!), note, goal].filter(Boolean).join('\n\n')
    }
    const failure = this.retries.get(task.id)
    const partly = !review && !handle.resumed ? ` ${texts.message('partly-done', { task: name })}` : ''
    const warning = failure && `<last_run>\n${texts.message('last-run-failed', { reason: failure, partly })}\n</last_run>`
    prompt = [warning, this.neighbours(task.id, active.projectId), prompt].filter(Boolean).join('\n\n')
    const waiting = review ? 'in_review' : 'in_progress'
    const closing = review ? 'approve_task or reject_task' : 'submit_work'
    const isSettledNow = (): boolean => active.stopped || active.refused.length > 0 || this.hasMoved(task, this.store.task(task.id)!, waiting)
    for (let nudges = 0; ;) {
      this.addUsage(runId, await watchdog.watch(() => handle.prompt(prompt)))
      let outcome: Awaited<ReturnType<MemberCommands['wait']>> = 'worked'
      let awaited = ''
      while (outcome === 'worked' && !isSettledNow() && commands.list().length) {
        awaited = commands.list().map((c) => c.title).join('\n')
        outcome = await commands.wait()
      }
      if (active.stopped) return
      const after = this.store.task(task.id)!
      if (this.hasMoved(task, after, waiting)) return
      if (active.refused.length) {
        const files = [...new Set(active.refused)]
        this.store.addEvent(task.id, 'system', 'system', `Waits until ${files.join(', ')} is free. Another task has it.`)
        this.store.updateTask(task.id, {
          parked: true, files: [...after.files, ...files],
          pendingNote: [note, texts.message('edit-refused', { files: files.join(', ') })].filter(Boolean).join('\n\n')
        })
        return
      }
      if (outcome === 'ended') {
        prompt = texts.message('commands-ended', { commands: awaited, call: closing })
        continue
      }
      if (nudges === MAX_NUDGES) {
        const reason = `${role.name} ended ${nudges + 1} turns without calling ${closing}.`
        // Some agents answer with a text when their limit is reached.
        if (replaceable && !this.retries.has(task.id)) throw new Error(reason)
        this.board.block(after, reason)
        return
      }
      nudges++
      prompt = [
        outcome === 'overdue' && texts.message('commands-still-run', { commands: awaited, minutes: Math.round(this.limits.wait / 60_000) }),
        texts.message('no-call', { task: name, call: closing })
      ].filter(Boolean).join('\n\n')
    }
  }

  /** Tells a gate what to look at: the change of the task, or only the last fix when it judged the task before. */
  private judgement(task: Task, role: Role, runId: number): string {
    const runs = this.store.taskRuns(task.id)
    const before = runs.findLast((r) => r.id < runId && r.purpose === 'review' && r.roleId === role.id && r.status === 'finished')
    const paths = new Map(this.store.changes(task.conversationId).map((c) => [c.runId, c.paths]))
    const changed = (since: number): string[] => [...new Set(runs.filter((r) => r.purpose === 'work' && r.id > since).flatMap((r) => paths.get(r.id) ?? []))]
    const fix = before ? changed(before.id) : []
    const files = fix.length ? fix : changed(0)
    const list = files.slice(0, SHOWN_FILES).join('\n') + (files.length > SHOWN_FILES ? `\n+${files.length - SHOWN_FILES}` : '')
    return this.board.texts.message(fix.length ? 'judge-task-again' : 'judge-task', { task: `T${task.seq}`, files: list || task.files.join('\n') || '?' })
  }

  /** What others wrote on the task since the assignee last started. Its session does not have that. */
  private newComments(task: Task, role: Role, runId: number): string {
    const since = this.store.taskRuns(task.id).findLast((r) => r.id < runId && r.purpose === 'work')?.startedAt ?? ''
    const comments = this.store.events(task.id).filter((e) => e.type === 'comment' && e.actor !== role.name && e.createdAt > since)
    return comments.length ? `<comments>\n${comments.map((c) => `${c.actor}: ${c.body}`).join('\n\n')}\n</comments>` : ''
  }

  private async runOrchestrator(conversationId: number): Promise<void> {
    const conversation = this.store.conversation(conversationId)!
    const chosen: Role = { ...this.store.role('orchestrator')!, ...conversation.orchestrator }
    const step = `chat:${conversationId}`
    const role = this.withAgent(step, chosen)
    const cwd = this.store.projectOf(conversationId).path
    const inbox = this.store.inbox(conversationId)
    const settings = JSON.stringify([role.agentId, role.model, role.effort, this.board.texts.system(role, 'ready', true)])
    const session: OrchestratorSession = this.orchestrators.get(conversationId) ??
      { handle: null, settings, busy: false, stopped: false, release() {}, watchdog: new Watchdog(this.limits), background: new Background(), lost: [], awake: false, endedAt: 0, failure: null, runId: 0, messageId: null, text: '' }
    this.orchestrators.set(conversationId, session)
    clearTimeout(session.idle)
    session.busy = true
    session.stopped = false
    const stopped = new Promise<null>((r) => { session.release = () => r(null) })
    session.messageId = null
    if (session.settings !== settings) {
      this.closeSession(session)
      session.settings = settings
    }
    const lastId = inbox.at(-1)!.id
    session.runId = this.store.startRun({
      conversationId, taskId: null, roleId: role.id, agentLabel: this.runner.label(role.agentId), model: role.model, purpose: 'plan'
    })
    this.hooks.changed(conversationId)

    let failure: string | null = null
    try {
      const recorded = this.changes.begin(session.runId, conversationId)
      const news = inbox.map((m) => (m.source === 'user' ? this.withFiles(m) : `<board_event>\n${m.text}\n</board_event>`)).join('\n\n')
      let prompt = news
      if (!session.handle) {
        const actor: Actor = { conversationId, roleId: role.id, kind: 'orchestrator', taskId: null }
        const opening = this.runner.open({
          role, actor, cwd, sessionId: conversation.sessionAgent === role.agentId ? conversation.sessionId : null,
          onUpdate: (u) => this.fromOrchestrator(conversationId, session, role, u),
          onPermission: (call) => session.watchdog.question(this.hooks.permission(role, actor, cwd, call))
        })
        session.handle = await Promise.race([opening, stopped])
        if (!session.handle) {
          void opening.then((late) => late.close(), () => {})
          throw new Error('Stopped by the user.')
        }
        this.store.updateConversation(conversationId, { sessionId: session.handle.sessionId, sessionAgent: role.agentId })
        if (!session.handle.resumed) prompt = this.introduction(conversationId, inbox) + news
      }
      if (session.handle.model) this.store.setRunModel(session.runId, session.handle.model)
      await Promise.race([recorded, stopped])
      if (session.failure !== null)
        prompt = `<last_turn>\n${this.board.texts.message('last-turn-failed', { reason: session.failure })}\n</last_turn>\n\n${prompt}`
      if (session.lost.length)
        prompt = `<background>\n${this.board.texts.message('commands-stopped', { commands: session.lost.join('\n') })}\n</background>\n\n${prompt}`
      if (!session.stopped) {
        session.lost = []
        const { handle } = session
        this.addUsage(session.runId, await session.watchdog.watch(() => handle.prompt(prompt, inbox.flatMap((m) => m.attachments))))
      }
      session.failure = null
      this.store.clearInbox(conversationId, lastId)
      this.store.endRun(session.runId, session.stopped ? 'cancelled' : 'finished')
    } catch (e) {
      this.closeSession(session)
      const again = !session.stopped && session.failure === null
      session.failure = again ? (e as Error).message : null
      // The message stays in the chat. Dropping it here prevents an endless retry.
      if (!again) this.store.clearInbox(conversationId, lastId)
      this.store.endRun(session.runId, session.stopped ? 'cancelled' : 'failed', (e as Error).message)
      if (again) {
        const next = this.switchAgent(step, chosen, role)
        this.store.addMessage(conversationId, 'system', next
          ? `The orchestrator stopped with an error: ${session.failure}\nNow ${next} continues this conversation. To go back, open the model menu below the message field.`
          : `The orchestrator stopped with an error, so the app tries once more: ${session.failure}`)
      } else if (!session.stopped) {
        this.bound.delete(step)
        failure = (e as Error).message
        this.store.addMessage(conversationId, 'system', `The orchestrator stopped with an error: ${failure}\nSend another message to continue.`)
      }
    }
    await this.endTurn(conversationId, session, inbox.some((m) => m.source === 'user'), failure)
  }

  private async endTurn(conversationId: number, session: OrchestratorSession, asked: boolean, failure: string | null): Promise<void> {
    await this.changes.end(session.runId)
    if (!session.stopped && !this.closed) this.callUser(conversationId, asked, session.messageId === null ? '' : session.text, failure)
    this.recorders.delete(session.runId)
    session.busy = false
    session.endedAt = Date.now()
    this.closeWhenIdle(session)
    this.hooks.changed(conversationId)
    this.tick()
  }

  private closeWhenIdle(session: OrchestratorSession): void {
    session.idle = setTimeout(() => {
      // The commands would end with the agent.
      if (session.background.list().length) this.closeWhenIdle(session)
      else this.closeSession(session)
    }, ORCHESTRATOR_IDLE_MS)
    session.idle.unref()
  }

  private closeSession(session: OrchestratorSession): void {
    session.handle?.close()
    session.handle = null
    session.lost.push(...session.background.list().map((c) => c.title))
    session.background.clear()
    clearInterval(session.sweep)
  }

  private fromOrchestrator(conversationId: number, session: OrchestratorSession, role: Role, update: SessionUpdate): void {
    const works = update.sessionUpdate === 'tool_call' || (/^agent_(message|thought)_chunk$/.test(update.sessionUpdate) && !!update.content?.text?.trim())
    if (works && !this.closed && !session.busy && session.handle && Date.now() - session.endedAt > AFTERMATH_MS) void this.wake(conversationId, session, role)
    session.watchdog.seen(update)
    if (session.background.seen(update)) this.followBackground(conversationId, session)
    this.orchestratorUpdate(conversationId, session, update)
    this.recordSpending(session.runId, role.agentId, session.handle, update)
    // Claude Code tells the cost at the end of each turn.
    if (session.awake && (update.cost as { amount?: number } | undefined)?.amount !== undefined) session.release()
  }

  /** Claude Code and OpenCode go on by themselves when a command in the background ends. Nobody sent a prompt, so no answer marks the end. */
  private async wake(conversationId: number, session: OrchestratorSession, role: Role): Promise<void> {
    clearTimeout(session.idle)
    session.busy = session.awake = true
    session.stopped = false
    session.messageId = null
    const over = new Promise<void>((r) => { session.release = r })
    session.runId = this.store.startRun({
      conversationId, taskId: null, roleId: role.id, agentLabel: this.runner.label(role.agentId), model: session.handle?.model || role.model, purpose: 'plan'
    })
    void this.changes.begin(session.runId, conversationId)
    this.hooks.changed(conversationId)
    let failure: string | null = null
    try {
      await session.watchdog.watch(() => over, () => session.release())
    } catch (e) {
      failure = (e as Error).message
      this.closeSession(session)
      this.store.addMessage(conversationId, 'system', `The orchestrator stopped with an error: ${failure}\nSend another message to continue.`)
    }
    session.awake = false
    this.store.endRun(session.runId, session.stopped ? 'cancelled' : failure ? 'failed' : 'finished', failure)
    await this.endTurn(conversationId, session, false, failure)
  }

  private followBackground(conversationId: number, session: OrchestratorSession): void {
    this.hooks.changed(conversationId)
    clearInterval(session.sweep)
    session.sweep = setInterval(() => {
      if (session.background.sweep()) this.hooks.changed(conversationId)
      if (!session.background.list().length) clearInterval(session.sweep)
    }, SWEEP_MS)
    session.sweep.unref()
  }

  backgroundOf(conversationId: number): BackgroundCommand[] {
    return this.orchestrators.get(conversationId)?.background.list() ?? []
  }

  /** What a member left running, and whether it does nothing but wait for that. */
  commandsOf(taskId: number | null): { background: BackgroundCommand[]; waiting: boolean } {
    const commands = taskId === null ? undefined : this.activeTasks.get(taskId)?.commands
    return { background: commands?.list() ?? [], waiting: commands?.waiting ?? false }
  }

  /** The agents have no common way to stop one command. The next message resumes the session. */
  stopBackground(conversationId: number): void {
    const session = this.orchestrators.get(conversationId)
    if (!session) return
    if (session.busy) throw new Error('The orchestrator works now. Stop it first.')
    this.closeSession(session)
    this.hooks.changed(conversationId)
  }

  /** After a turn of the orchestrator, the user may have to answer, approve, or look at the result. */
  private callUser(conversationId: number, answersUser: boolean, reply: string, failure: string | null): void {
    const conversation = this.store.conversation(conversationId)
    if (!conversation || this.store.inbox(conversationId).length) return
    const tasks = this.store.tasks(conversationId)
    const stuck = tasks.find((t) => t.status === 'blocked')
    const title = failure !== null ? 'The orchestrator stopped'
      : conversation.phase === 'planning' && tasks.some((t) => t.status === 'todo') ? 'The plan is ready'
        : answersUser ? 'The orchestrator replied'
          : conversation.phase === 'finished' ? 'The work is finished'
            : stuck ? `T${stuck.seq} is blocked` : null
    if (title) this.hooks.attention(conversationId, { title, body: failure ?? reply })
  }

  /** The path also serves a member that gets it in a task, and an agent that ignores a PDF inside the message. */
  private withFiles({ text, attachments }: { text: string; attachments: Attachment[] }): string {
    if (!attachments.length) return text
    return `${text}\n\n<attachments>\n${this.board.texts.message('attachments', { files: attachments.map((a) => a.path).join('\n') })}\n</attachments>`.trim()
  }

  /** Context for an orchestrator session that knows nothing: a new request, or a switch to another agent. */
  private introduction(conversationId: number, inbox: InboxItem[]): string {
    const team = this.store.roles().filter((r) => r.kind !== 'orchestrator').map((r) => `${r.id} (${r.kind}): ${r.name}`).join('\n')
    const pending = new Set(inbox.map((m) => this.withFiles(m)))
    const history = this.store.messages(conversationId).map((m) => ({ author: m.author, text: m.author === 'user' ? this.withFiles(m) : m.text }))
      .filter((m) => m.text && !pending.has(m.text)).slice(-HISTORY_MESSAGES)
    const { checks } = this.store.projectOf(conversationId)
    const parts = [`<team>\n${team}\n</team>`, `<project_checks>\n${checks ? checks.join('\n') || 'The user wants none.' : 'Not set yet.'}\n</project_checks>`]
    const lessons = this.board.lessons(conversationId)
    if (lessons) parts.push(lessons)
    const docs = this.board.documents(conversationId)
    if (docs.length) parts.push(`<documents>\n${docs.map((d) => `${d.kind}: ${d.path}`).join('\n')}\n</documents>`)
    const earlier = this.board.earlierDecisions(conversationId)
    if (earlier.length) parts.push(`<earlier_decisions>\n${earlier.join('\n')}\n</earlier_decisions>`)
    if (this.store.tasks(conversationId).length) parts.push(`<board>\n${this.board.overview(conversationId)}\n</board>`)
    if (history.length) parts.push(`<earlier_chat>\n${history.map((m) => `${m.author}: ${m.text}`).join('\n\n')}\n</earlier_chat>`)
    return parts.join('\n\n') + '\n\n'
  }

  private orchestratorUpdate(conversationId: number, session: OrchestratorSession, update: SessionUpdate): void {
    // The chat does not list the steps of the orchestrator, so its images are messages.
    this.recorder(session.runId, conversationId, (_, images) => this.store.addMessage(conversationId, 'orchestrator', '', images))(update)
    if (update.sessionUpdate === 'tool_call') {
      session.messageId = null // Text after a tool call becomes a new message.
    } else if (update.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
      if (session.messageId === null) {
        if (!update.content.text.trim()) return
        session.messageId = this.store.addMessage(conversationId, 'orchestrator', '')
        session.text = ''
      }
      session.text += update.content.text
      this.store.setMessageText(session.messageId, session.text)
    }
  }

  private recordSpending(runId: number, agentId: string, handle: AgentHandle | null, update: SessionUpdate): void {
    if (update.sessionUpdate !== 'usage_update') return
    const limits = toLimits(update)
    if (limits) this.store.setCached(`limits:${agentId}`, limits)
    const total = (update.cost as { amount?: number } | undefined)?.amount
    if (handle && typeof total === 'number') this.store.addCost(runId, handle.sessionId, total, handle.resumed)
  }

  private addUsage(runId: number, usage: Usage | null): void {
    if (usage) this.store.addUsage(runId, usage)
  }

  private recorders = new Map<number, (u: SessionUpdate) => void>()

  /** Stores what an agent does, so that the user can follow it. */
  private recorder(
    runId: number, conversationId: number, onImages = (itemId: number, images: Attachment[]): unknown => this.store.setRunImages(itemId, images)
  ): (update: SessionUpdate) => void {
    const existing = this.recorders.get(runId)
    if (existing) return existing
    let open: { id: number; kind: 'text' | 'thought'; text: string } | null = null
    const { path } = this.store.projectOf(conversationId)
    const calls = new Map<string, { id: number; title: string; status: string | null; kind?: string; image?: string }>()
    const record = (update: SessionUpdate): void => {
      if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
        const text = update.content?.text
        if (!text) return
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought'
        if (open?.kind === kind) {
          open.text += text
          this.store.updateRunItem(open.id, open.text, null)
        } else if (text.trim()) open = { id: this.store.addRunItem(runId, kind, text, null, null), kind, text }
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        open = null
        const call = update as unknown as ToolCallInfo
        const known = calls.get(call.toolCallId)
        const title = toolTitle(call, path) ?? known?.title ?? 'Tool'
        const status = call.status ?? known?.status ?? 'pending'
        if (known) this.store.updateRunItem(known.id, title, status)
        const id = known?.id ?? this.store.addRunItem(runId, 'tool', title, call.toolCallId, status)
        // Claude Code sends the kind, the path, and the image in different updates.
        const kind = call.kind ?? known?.kind
        const image = imagePath({ ...call, kind }, path) ?? known?.image
        calls.set(call.toolCallId, { id, title, status, kind, image })
        const images = status === 'completed' && known?.status !== 'completed' ? toolImages(call, image) : []
        if (images.length) onImages(id, this.hooks.keepImages(conversationId, images))
      } else return
      this.hooks.changed(conversationId)
    }
    this.recorders.set(runId, record)
    return record
  }

  // User actions

  userMessage(conversationId: number, text: string, attachments: Attachment[] = []): void {
    const { title } = this.store.conversation(conversationId)!
    if (!title) this.store.updateConversation(conversationId, { title: (text || attachments[0].name).replace(/\s+/g, ' ').trim().slice(0, 60) })
    this.store.addMessage(conversationId, 'user', text, attachments)
    this.store.pushInbox(conversationId, 'user', text, attachments)
    this.hooks.changed(conversationId)
    this.tick()
  }

  stopOrchestrator(conversationId: number): void {
    const session = this.orchestrators.get(conversationId)
    if (!session?.busy) return
    session.stopped = true
    session.release()
    session.handle?.cancel()
    const { handle, runId } = session
    setTimeout(() => {
      if (!handle || !session.busy || session.runId !== runId) return
      if (session.handle === handle) this.closeSession(session)
      else handle.close()
    }, CANCEL_MS).unref()
  }

  startWork(conversationId: number): void {
    this.board.startWork(conversationId)
    this.hooks.changed(conversationId)
    this.tick()
  }

  /** The agent of the last step can still run after its call, and its approval can still turn out not to count. */
  private requireQuiet(taskId: number): void {
    if (this.activeTasks.has(taskId)) throw new Error('The last run on this task is about to end. Try again in a moment.')
  }

  signOff(taskId: number): void {
    this.requireQuiet(taskId)
    const task = this.store.task(taskId)!
    this.board.signOff(task)
    // The last sign-off closes the request, also when it is paused.
    this.finishIfDone(task.conversationId)
    this.hooks.changed(task.conversationId)
    this.tick()
  }

  sendBack(conversationId: number, comments: { taskId: number; text: string }[]): void {
    for (const { taskId } of comments) if (isSettled(this.store.task(taskId)!)) this.requireQuiet(taskId)
    this.board.sendBack(conversationId, comments)
    this.hooks.changed(conversationId)
    this.tick()
  }

  /** Counts as a message of the user, so that the orchestrator also answers during a pause and the user hears about the answer. */
  object(conversationId: number, comments: { taskId: number; text: string }[]): void {
    for (const { taskId } of comments) this.requireQuiet(taskId)
    this.board.object(conversationId, comments)
    this.hooks.changed(conversationId)
    this.tick()
  }

  /** The backup that continues a conversation now. */
  backupIn(conversationId: number): AgentChoice | null {
    const chosen: Role = { ...this.store.role('orchestrator')!, ...this.store.conversation(conversationId)!.orchestrator }
    return keyOf(this.withAgent(`chat:${conversationId}`, chosen)) === keyOf(chosen) ? null : chosen.backup
  }

  /** The user chose an agent for the conversation, so the backup does not go on. */
  forgetBackup(conversationId: number): void {
    this.bound.delete(`chat:${conversationId}`)
  }

  /** Takes the changes of a task out of the project. */
  async undoTask(taskId: number): Promise<void> {
    const task = this.store.task(taskId)
    if (!task || task.undone || !['signoff', 'done', 'cancelled', 'blocked'].includes(task.status) || this.activeTasks.has(taskId))
      throw new Error('Only a task that is done, blocked, or cancelled can be undone.')
    const { conversationId, seq } = task
    const waiting = this.store.tasks(conversationId).filter((t) => t.dependsOn.includes(seq) && !isSettled(t))
    if (waiting.length) throw new Error(`${waiting.map((t) => `T${t.seq}`).join(', ')} needs T${seq} and is not finished. Ask the orchestrator to cancel it first.`)
    const projectId = this.store.projectOf(conversationId).id
    const paths = this.store.changes(conversationId).filter((c) => c.taskId === taskId).flatMap((c) => c.paths)
    const busy = this.projectTasks(projectId).filter((t) => this.activeTasks.has(t.id) && (!t.files.length || overlaps(t.files, paths)))
    if (busy.length) throw new Error(`${busy.map((t) => `T${t.seq}`).join(', ')} works on these files now. Try again when it is done.`)
    // Holds the files, so that no other task starts on them.
    this.activeTasks.set(taskId, { projectId, conversationId, refused: [], handle: null, stopped: false, review: false, member: null })
    let files: string[]
    try {
      files = await this.changes.undo(taskId)
      this.store.updateTask(taskId, { status: 'cancelled', undone: true, parked: false, exclusive: false, unchecked: false, pendingNote: null })
    } finally {
      this.activeTasks.delete(taskId)
    }
    this.store.addEvent(taskId, 'User', 'system', `Undid this task. These files are as they were before it: ${files.join(', ')}`)
    this.store.addMessage(conversationId, 'system', `You undid T${seq}. ${files.length} ${files.length === 1 ? 'file is' : 'files are'} as before the task.`)
    this.store.pushInbox(conversationId, 'board', this.board.texts.message('task-undone', { task: `T${seq}`, title: task.title, files: files.join(', ') }))
    this.hooks.changed(conversationId)
    this.tick()
  }

  pauseWork(conversationId: number): void {
    this.store.updateConversation(conversationId, { phase: 'paused' })
    this.stopTasks((t) => t.conversationId === conversationId)
    this.hooks.changed(conversationId)
  }

  /** Stops one task until the user resumes it. The rest of the team goes on. */
  stopTask(taskId: number): void {
    const active = this.activeTasks.get(taskId)
    if (!active || active.stopped || isSettled(this.store.task(taskId)!)) throw new Error('This task does not run now.')
    this.store.updateTask(taskId, { held: true })
    this.store.addEvent(taskId, 'User', 'system', 'Stopped this task.')
    this.stopTasks((t) => t === active)
    this.hooks.changed(active.conversationId)
  }

  resumeTask(taskId: number): void {
    const task = this.store.task(taskId)!
    if (!task.held) return
    this.store.updateTask(taskId, { held: false })
    this.store.addEvent(taskId, 'User', 'system', 'Resumed this task.')
    this.hooks.changed(task.conversationId)
    this.tick()
  }

  /** The orchestrator stopped the task, or has a new instruction for the member who works on it. */
  private interrupt(taskId: number): void {
    const active = this.activeTasks.get(taskId)
    const { held } = this.store.task(taskId)!
    // A check run has no member. The next one reads the instruction.
    if (!active || active.stopped || (active.check && !held)) return
    // A late handover would hide the instruction.
    if (active.actor && !held) active.actor.interrupted = true
    this.stopTasks((t) => t === active)
  }

  private stopTasks(match: (t: ActiveTask) => boolean): void {
    for (const [taskId, active] of this.activeTasks) {
      if (!match(active)) continue
      active.stopped = true
      active.release?.()
      active.commands?.stop()
      active.handle?.cancel()
      this.hooks.stopped(taskId)
      setTimeout(() => active.handle?.close(), CANCEL_MS).unref()
    }
  }

  /** Stops all agents of a conversation before its data is removed. */
  async release(conversationId: number): Promise<void> {
    this.pauseWork(conversationId)
    this.stopOrchestrator(conversationId)
    const session = this.orchestrators.get(conversationId)
    if (session) this.closeSession(session)
    for (let i = 0; i < 100; i++) {
      const busy = session?.busy || [...this.activeTasks.values()].some((t) => t.conversationId === conversationId)
      if (!busy) break
      await new Promise((r) => setTimeout(r, 100))
    }
    clearTimeout(session?.idle)
    this.orchestrators.delete(conversationId)
  }

  shutdown(): void {
    this.closed = true
    for (const active of this.activeTasks.values()) {
      active.stopped = true
      active.handle?.close()
    }
    for (const session of this.orchestrators.values()) {
      session.stopped = true
      session.handle?.close()
    }
  }
}
