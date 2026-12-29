import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Board, type Actor } from '../src/main/board.ts'
import { Store } from '../src/main/db.ts'
import type { ToolCallInfo } from '../src/main/acp.ts'
import { overlaps } from '../src/shared/scope.ts'
import { Engine, type AgentRunner, type OpenOptions } from '../src/main/engine.ts'
import type { Limits } from '../src/main/watchdog.ts'
import { Instructions } from '../src/main/instructions.ts'
import { DEFAULT_ROLES } from '../src/main/team.ts'

type Turn = (call: (tool: string, args?: object) => string, prompt: string, edit: (file: string) => Promise<boolean>, update?: OpenOptions['onUpdate']) => void | Promise<void>

let dir: string, store: Store, board: Board, engine: Engine, conversation: number
let script: Record<string, Turn[]>
let opened: { role: string; sessionId: string | null; model: string; agent: string }[]
let closeAgent: () => void
let failOpen: string | null, failAgent: string | null
/** Files that change during each run, in the order of the runs that end. */
let touched: (roleId: string) => string[]
let undone: number[]
/** Holds up the snapshot before each run. */
let snapshot: Promise<void>
/** Plays the user who accepts everything at once. */
let accept: boolean
let calls: string[]
let files: string[]
let check: (command: string) => boolean | Promise<boolean>
let permission: () => Promise<boolean>

/** Plays an agent: each prompt of a role runs the next scripted turn of that role. */
const runner: AgentRunner = {
  label: (id) => id,
  async open(o: OpenOptions) {
    opened.push({ role: o.role.id, sessionId: o.sessionId, model: o.role.model, agent: o.role.agentId })
    if (failAgent === o.role.agentId) throw new Error('usage limit reached')
    if (failOpen === o.role.id) throw new Error('no login')
    const call = (tool: string, args: object = {}): string => board.call(o.actor as Actor, tool, args).text
    return {
      sessionId: o.sessionId ?? `s${opened.length}`, resumed: o.sessionId !== null, model: 'Real Model 1', cancel() {}, close: () => closeAgent(),
      async prompt(text, shown = []) {
        files.push(...shown.map((i) => i.path))
        const turn = script[o.role.id]?.shift()
        if (!turn) throw new Error(`unexpected turn of ${o.role.id}: ${text}`)
        const edit = (file: string) => o.onPermission({ toolCallId: '1', kind: 'edit', rawInput: { file_path: join(dir, file) } } as ToolCallInfo)
        await turn(call, text, edit, o.onUpdate)
        return { tokens: 1000, cachedTokens: 900, outputTokens: 10 }
      }
    }
  }
}

const task = (over: object = {}) => ({
  title: 'Build it', role: 'implementor', description: 'Do it', acceptance_criteria: ['works', 'tested'], gates: ['reviewer'], depends_on: [], files: [], ...over
})
const submit: Turn = (call) => void call('submit_work', { summary: 'made it', files: ['a.ts'], verification: 'npm test: ok', open_points: '' })
const approve: Turn = (call) => void call('approve_task', { evidence: [{ criterion: 1, proof: 'a.ts:1' }, { criterion: 2, proof: 'npm test' }] })
const reject: Turn = (call) => void call('reject_task', { cause: 'wrong_work', reasons: ['a.ts: wrong sum'] })
const statuses = () => store.tasks(conversation).map((t) => t.status)
const phase = () => store.conversation(conversation)!.phase
const plan = (...tasks: object[]): Turn[] => [(c) => void c('create_tasks', { tasks }), (c) => void c('start_work')]

async function runPlan(...tasks: object[]): Promise<void> {
  script.orchestrator = [...plan(...tasks), ...(script.orchestrator ?? [])]
  engine.userMessage(conversation, 'please build, so that it works and is tested')
  await vi.waitFor(() => expect(store.tasks(conversation)).toHaveLength(tasks.length))
  engine.userMessage(conversation, 'agreed')
}

const roleOf = (run: number): string => store.projects().flatMap((p) => p.conversations).flatMap((c) => store.tasks(c.id)).flatMap((t) => store.taskRuns(t.id)).find((r) => r.id === run)?.roleId ?? 'orchestrator'

function start(limits?: Limits): void {
  engine = new Engine(store, board, runner, {
    begin: async (id) => { await snapshot; store.beginChanges(id, 'base', null) },
    async end(id) {
      const paths = touched(roleOf(id))
      store.endChanges(id, 'end', paths)
      return paths
    },
    async undo(id) { undone.push(id); return ['a.ts'] }
  }, {
    changed(id) {
      if (!accept) return
      const task = store.tasks(id).find((t) => t.status === 'signoff' && !store.activeRuns(id).some((r) => r.taskId === t.id))
      if (task) try { engine.signOff(task.id) } catch { /* The run is about to end. */ }
    },
    keepImages: (_, images) => images.map(({ name, mime, path, data }) => ({ name, mime, path: path || `copy of ${data!.length} bytes` })),
    stopped() {}, permission: () => permission(), attention: (_, a) => void calls.push(a.title),
    check: async (command) => ({ ok: await check(command), output: `output of ${command}`, seconds: 1 })
  }, limits)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ezadev-'))
  store = new Store(':memory:')
  for (const r of DEFAULT_ROLES) store.saveRole({ ...r, instructions: '', agentId: 'fake', model: '', effort: '', builtin: true, extra: [], backup: null, stronger: null })
  board = new Board(store, new Instructions('resources/instructions', join(dir, 'instructions')))
  start()
  conversation = store.createConversation(store.addProject('p', dir).id)
  script = {}; opened = []; closeAgent = () => {}; failOpen = null; failAgent = null; touched = () => []; undone = []; snapshot = Promise.resolve(); accept = true; calls = []; files = []; check = () => true; permission = async () => true
})
afterEach(() => { engine.shutdown(); rmSync(dir, { recursive: true }) })

test('work goes through review to done, and the orchestrator closes the request', async () => {
  let closing = ''
  script = { orchestrator: [(_, p) => void (closing = p)], implementor: [submit], reviewer: [approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(closing).toContain('All tasks are finished'))
  expect(statuses()).toEqual(['done'])
  expect(phase()).toBe('finished')
  expect(store.taskRuns(store.tasks(conversation)[0].id).map((r) => r.model)).toEqual(['Real Model 1', 'Real Model 1'])
  await vi.waitFor(() => expect(calls).toEqual(['The plan is ready', 'The orchestrator replied', 'T1 waits for your sign-off', 'The work is finished']))
})

test('a rejection returns to the same implementor session with the reasons', async () => {
  let second = ''
  script = { orchestrator: [() => {}], implementor: [submit, (c, p, e) => { second = p; submit(c, p, e) }], reviewer: [reject, approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(second).toContain('a.ts: wrong sum')
  const impl = opened.filter((o) => o.role === 'implementor')
  expect(impl[0].sessionId).toBeNull()
  expect(impl[1].sessionId).not.toBeNull()
  expect(opened.filter((o) => o.role === 'reviewer').every((o) => o.sessionId === null)).toBe(true)
  expect(store.tasks(conversation)[0].rejections).toBe(1)
})

test('the third rejection stops the loop until the orchestrator gives guidance', async () => {
  let event = '', guided = ''
  script = {
    orchestrator: [(c, p, e) => { event = p; c('unblock_task', { task: 'T1', guidance: 'use integers' }) }, () => {}],
    implementor: [submit, submit, submit, (c, p, e) => { guided = p; submit(c, p, e) }], reviewer: [reject, reject, reject, approve]
  }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(event).toContain('rejected 3 times')
  expect(guided).toContain('use integers')
})

test('a claim without a tool call does not finish a task', async () => {
  let blocked = ''
  script = { orchestrator: [(_, p) => void (blocked = p)], implementor: [() => {}, () => {}, () => {}] }
  await runPlan(task())
  await vi.waitFor(() => expect(blocked).toContain('without calling submit_work'))
  expect(statuses()).toEqual(['blocked'])
})

test('both gates must approve, in order', async () => {
  script = { orchestrator: [() => {}], implementor: [submit], reviewer: [approve], tester: [approve] }
  await runPlan(task({ gates: ['reviewer', 'tester'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(opened.map((o) => o.role).filter((r) => r !== 'orchestrator')).toEqual(['implementor', 'reviewer', 'tester'])
})

test('approval needs evidence for each criterion', async () => {
  let answer = ''
  script = {
    orchestrator: [() => {}], implementor: [submit],
    reviewer: [(c, p, e) => { answer = c('approve_task', { evidence: [{ criterion: 1, proof: 'x' }] }); approve(c, p, e) }]
  }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(answer).toContain('missing for criterion 2')
})

test('a question of the implementor and of the reviewer comes back to the one who asked', async () => {
  const seen: string[] = []
  const ask: Turn = (c) => void c('ask_orchestrator', { question: 'which one?' })
  const answer: Turn = (c) => void c('answer_question', { task: 'T1', answer: 'the blue one' })
  script = {
    orchestrator: [answer, answer, () => {}],
    implementor: [ask, (c, p, e) => { seen.push(p); submit(c, p, e) }], reviewer: [ask, (c, p, e) => { seen.push(p); approve(c, p, e) }]
  }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(seen).toHaveLength(2)
  for (const p of seen) expect(p).toContain('the blue one')
})

test('dependencies order the work and pass the handover on', async () => {
  let brief = ''
  script = { orchestrator: [() => {}], database: [submit], implementor: [(c, p, e) => { brief = p; submit(c, p, e) }] }
  await runPlan(task({ title: 'Schema', role: 'database', gates: [] }), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(opened.map((o) => o.role).filter((r) => r !== 'orchestrator')).toEqual(['database', 'implementor'])
  expect(brief).toContain('<handover task="T1" title="Schema">\nmade it')
})

test('the board takes only criteria that the user has answered to', async () => {
  let early = '', late = '', rest = ''
  const plan = { tasks: [task({ gates: [], acceptance_criteria: ['A reset mail arrives.', 'The new password works.'] })] }
  script = { orchestrator: [
    (c, _p, _e, u) => { u!(says('T1:\n1. A **reset mail** arrives\n2. The new password works')); early = c('create_tasks', plan) },
    (c) => { late = c('create_tasks', plan); c('start_work'); rest = c('create_tasks', { tasks: [task({ acceptance_criteria: ['Registration works'] })] }) }
  ], implementor: [submit] }
  engine.userMessage(conversation, 'fix the password reset')
  await vi.waitFor(() => expect(early).toContain('has not agreed to these acceptance criteria:\n- A reset mail arrives.'))
  await vi.waitFor(() => expect(store.inbox(conversation)).toHaveLength(0))
  expect(store.tasks(conversation)).toHaveLength(0)
  engine.userMessage(conversation, 'yes')
  await vi.waitFor(() => expect(rest).toContain('- Registration works'))
  expect(late).toContain('Created:')
  expect(store.tasks(conversation)).toHaveLength(1)
})

test('a gate gets the files of the change, and after its rejection only those of the fix', async () => {
  const prompts: string[] = []
  const look = (turn: Turn): Turn => (c, p, e) => { prompts.push(p); turn(c, p, e) }
  script = { orchestrator: [() => {}], implementor: [submit, submit], reviewer: [look(reject), look(approve)], tester: [look(approve)] }
  const changes = vi.spyOn(store, 'changes').mockImplementation(() => store.tasks(conversation).flatMap((t) => store.taskRuns(t.id))
    .filter((r) => r.purpose === 'work').map((r, i) => ({ runId: r.id, taskId: r.taskId, base: '', end: '', head: null, paths: i ? ['reset.ts'] : ['reset.ts', 'mail.ts'] }) as never))
  await runPlan(task({ gates: ['reviewer', 'tester'] }))
  await vi.waitFor(() => expect(prompts).toHaveLength(3))
  changes.mockRestore()
  expect(prompts[0]).toContain('It changed these files:\nreset.ts\nmail.ts\n')
  expect(prompts[1]).toContain('the assignee changed these files:\nreset.ts\n\n')
  // The tester never saw the task, so it looks at the whole change.
  expect(prompts[2]).toContain('It changed these files:\nreset.ts\nmail.ts\n')
})

test('a failed agent blocks its task and wakes the orchestrator', async () => {
  let event = ''
  failOpen = 'implementor'
  script = { orchestrator: [(_, p) => void (event = p)] }
  await runPlan(task())
  await vi.waitFor(() => expect(event).toContain('also on the second try: no login'))
  expect(statuses()).toEqual(['blocked'])
  expect(opened.filter((o) => o.role === 'implementor')).toHaveLength(2)
})

test('pause keeps the task, and resume continues its session', async () => {
  let release = (): void => {}
  let resumed = ''
  script = {
    orchestrator: [() => {}],
    implementor: [() => new Promise<void>((r) => (release = r)), (c, p, e) => { resumed = p; submit(c, p, e) }]
  }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(statuses()).toEqual(['in_progress']))
  await vi.waitFor(() => expect(script.implementor).toHaveLength(1))
  engine.pauseWork(conversation)
  release()
  await vi.waitFor(() => expect(store.taskRuns(store.tasks(conversation)[0].id)[0].status).toBe('cancelled'))
  expect(statuses()).toEqual(['in_progress'])
  engine.startWork(conversation)
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(resumed).toContain('interrupted')
})

test('the user stops one task, the others go on, and resume continues its session', async () => {
  let release = (): void => {}, resumed = ''
  script = {
    orchestrator: [() => {}],
    implementor: [() => new Promise<void>((r) => (release = r)), (c, p, e) => { resumed = p; submit(c, p, e) }],
    analyst: [submit], architect: [submit]
  }
  await runPlan(task({ gates: [], files: ['a'] }), task({ role: 'analyst', gates: [], files: ['b'] }), task({ role: 'architect', gates: [], files: ['a/x'] }))
  await vi.waitFor(() => expect(statuses()).toEqual(['in_progress', 'done', 'todo']))
  const [first, second] = store.tasks(conversation)
  expect(() => engine.stopTask(second.id)).toThrow('does not run')
  engine.stopTask(first.id)
  release()
  await vi.waitFor(() => expect(store.taskRuns(first.id)[0].status).toBe('cancelled'))
  await settle()
  // It does not start again, and the task that shares its files still waits.
  expect(statuses()).toEqual(['in_progress', 'done', 'todo'])
  expect(phase()).toBe('running')
  expect(board.overview(conversation)).toContain('T1 [in_progress, stopped by the user]')
  board.call({ conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }, 'add_comment', { task: 'T1', text: 'Skip the crash test.' })
  engine.resumeTask(first.id)
  await vi.waitFor(() => expect(statuses()).toEqual(['done', 'done', 'done']))
  expect(resumed).toMatch(/Orchestrator: Skip the crash test\.[^]*interrupted/)
  expect(opened.filter((o) => o.role === 'implementor')[1].sessionId).not.toBeNull()
})

test('the orchestrator can cancel a task that the user stopped, but not one that runs', async () => {
  let release = (): void => {}
  script = { orchestrator: [], implementor: [() => new Promise<void>((r) => (release = r))] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(script.implementor).toHaveLength(0))
  const actor: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  const cancel = () => board.call(actor, 'cancel_task', { task: 'T1', reason: 'not needed' }).isError
  expect(cancel()).toBe(true)
  engine.stopTask(store.tasks(conversation)[0].id)
  release()
  await vi.waitFor(() => expect(store.taskRuns(store.tasks(conversation)[0].id)[0].status).toBe('cancelled'))
  expect(cancel()).toBe(false)
  expect(store.tasks(conversation)[0]).toMatchObject({ status: 'cancelled', held: false })
})

test('the orchestrator interrupts a member, who continues its session with the new instruction', async () => {
  let release = (): void => {}, next = '', late = ''
  script = {
    orchestrator: [() => {}],
    implementor: [async (c, p, e) => { await new Promise<void>((r) => (release = r)); submit((t, a) => (late = c(t, a)), p, e) }, (c, p, e) => { next = p; submit(c, p, e) }]
  }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(script.implementor).toHaveLength(1))
  await settle()
  const lead: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  expect(board.call(lead, 'instruct_member', { task: 'T1', instruction: 'Hand over now.' }).isError).toBe(false)
  await settle()
  release()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(late).toContain('interrupted you')
  expect(next).toMatch(/New instruction from the orchestrator[^]*Hand over now\./)
  expect(runs()).toEqual(['cancelled', 'finished'])
  expect(opened.filter((o) => o.role === 'implementor')[1].sessionId).not.toBeNull()
  expect(board.call(lead, 'instruct_member', { task: 'T1', instruction: 'x' }).text).toContain('Nobody works on T1')
})

test('the orchestrator stops a running task, changes it, and resumes it', async () => {
  let release = (): void => {}, next = ''
  script = { orchestrator: [() => {}], implementor: [() => new Promise<void>((r) => (release = r)), (c, p, e) => { next = p; submit(c, p, e) }] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(script.implementor).toHaveLength(1))
  await settle()
  const lead: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  store.addMessage(conversation, 'user', 'only check that cron works')
  const change = () => board.call(lead, 'update_task', { task: 'T1', acceptance_criteria: ['cron works'] })
  expect(change().text).toContain('stop_task first')
  board.call(lead, 'stop_task', { task: 'T1', reason: 'less scope' })
  await settle()
  release()
  await vi.waitFor(() => expect(runs()).toEqual(['cancelled']))
  expect(board.overview(conversation)).toContain('stopped by the orchestrator')
  expect(change().isError).toBe(false)
  await settle()
  expect(script.implementor).toHaveLength(1)
  board.call(lead, 'resume_task', { task: 'T1' })
  engine.tick()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(next).toContain('cron works')
})

test('a new orchestrator agent receives the chat and the board', async () => {
  let intro = ''
  script = { orchestrator: [(c) => void c('create_tasks', { tasks: [task()] }), (_, p) => void (intro = p)] }
  engine.userMessage(conversation, 'build a shop that works, tested')
  await vi.waitFor(() => expect(store.tasks(conversation)).toHaveLength(1))
  store.saveRole({ ...store.role('orchestrator')!, agentId: 'other' })
  engine.userMessage(conversation, 'continue')
  await vi.waitFor(() => expect(intro).toContain('build a shop'))
  expect(intro).toContain('T1 [todo] Build it')
})

test('documents go into the project folder', () => {
  store.updateConversation(conversation, { title: 'Toko Online!' })
  const actor: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  board.call(actor, 'save_document', { kind: 'prd', content: '# PRD' })
  board.call(actor, 'record_decision', { decision: 'A.', reason: 'x.' })
  board.call(actor, 'record_decision', { decision: 'B.', reason: 'y.' })
  const docs = board.documents(conversation)
  expect(docs[0].path).toMatch(/docs[\\/]orchestrator[\\/]\d{4}-\d\d-\d\d-1-toko-online[\\/]prd\.md$/)
  expect(readFileSync(docs[1].path, 'utf8')).toBe('- A. Reason: x.\n- B. Reason: y.\n')
})

test('a new request gets the decision logs of the other requests, newest first', async () => {
  const project = store.projectOf(conversation)
  const decide = (conversationId: number) => {
    board.call({ conversationId, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }, 'record_decision', { decision: 'A.', reason: 'x.' })
    return board.documents(conversationId)[0].path
  }
  const old = join(project.path, 'docs/orchestrator/2020-01-01-9-login/decisions.md')
  mkdirSync(join(old, '..'), { recursive: true })
  writeFileSync(old, '- Use sessions. Reason: x.')
  mkdirSync(join(project.path, 'docs/orchestrator/2020-01-02-10-no-decisions'))
  const first = decide(conversation), second = store.createConversation(project.id), own = decide(second)
  let intro = ''
  script = { orchestrator: [(_, p) => void (intro = p)] }
  engine.userMessage(second, 'next')
  await vi.waitFor(() => expect(intro).toContain('next'))
  expect(intro).toContain(`<earlier_decisions>\n${first}\n${old}\n</earlier_decisions>`)
  expect(intro).toContain(`decisions: ${own}`)
})

/** A turn that waits until the test lets it finish. */
function gated(then: Turn = submit) {
  let open = (): void => {}
  const wait = new Promise<void>((r) => (open = r))
  const state = { started: false, prompt: '', open: () => open(), turn: (async (c, p, e) => { state.started = true; state.prompt = p; await wait; await then(c, p, e) }) as Turn }
  return state
}
const settle = () => new Promise((r) => setTimeout(r, 30))

test('paths overlap by folder and wildcard, and not by a shared prefix', () => {
  expect(overlaps(['src/a.ts'], ['src/b.ts'])).toBe(false)
  expect(overlaps(['src'], ['src/b.ts'])).toBe(true)
  expect(overlaps(['src/api'], ['src/api-client'])).toBe(false)
  expect(overlaps(['src/**/*.ts'], ['src/x/y.ts'])).toBe(true)
  expect(overlaps(['./SRC/a.ts/'], ['src/a.ts'])).toBe(true)
  expect(overlaps(['.'], ['README.md'])).toBe(true)
})

test('tasks on separate files run at the same time, and an overlapping one waits', async () => {
  const a = gated(), b = gated(), c = gated()
  script = { orchestrator: [() => {}], implementor: [a.turn, b.turn, c.turn] }
  await runPlan(task({ gates: [], files: ['src/a'] }), task({ gates: [], files: ['src/a/x.ts'] }), task({ gates: [], files: ['src/c.ts'] }))
  await vi.waitFor(() => expect(b.started).toBe(true))
  await settle()
  expect(statuses()).toEqual(['in_progress', 'todo', 'in_progress'])
  expect(b.prompt).toContain('<running_now>')
  a.open()
  await vi.waitFor(() => expect(c.started).toBe(true))
  b.open(); c.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('the limit and an undeclared scope keep tasks apart', async () => {
  const a = gated(), b = gated()
  store.saveSettings({ ...store.settings(), parallel: 1 })
  script = { orchestrator: [() => {}], implementor: [a.turn, b.turn, submit] }
  await runPlan(task({ gates: [], files: ['a'] }), task({ gates: [], files: ['b'] }), task({ gates: [] }))
  await vi.waitFor(() => expect(a.started).toBe(true))
  await settle()
  expect(b.started).toBe(false)
  store.saveSettings({ ...store.settings(), parallel: 3 })
  a.open()
  await vi.waitFor(() => expect(b.started).toBe(true))
  await settle()
  expect(statuses()).toEqual(['done', 'in_progress', 'todo'])
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('an edit of a file that another task has is refused, and the task continues when it is free', async () => {
  const a = gated()
  const results: boolean[] = []
  let resumed = ''
  script = {
    orchestrator: [() => {}],
    implementor: [a.turn, async (_c, _p, edit) => { results.push(await edit('free.ts'), await edit('a.ts')) },
      async (c, p, edit) => { resumed = p; results.push(await edit('a.ts')); submit(c, p, edit) }]
  }
  await runPlan(task({ gates: [], files: ['a.ts'] }), task({ gates: [], files: ['b.ts'] }))
  await vi.waitFor(() => expect(store.tasks(conversation)[1].parked).toBe(true))
  await settle()
  expect(results).toEqual([true, false])
  expect(store.tasks(conversation)[1].files).toEqual(['b.ts', 'free.ts', 'a.ts'])
  a.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(results).toEqual([true, false, true])
  expect(resumed).toContain('It is free now')
})

test('two tasks that want each other\'s file do not wait forever', async () => {
  const wants = (file: string) => gated(async (_c, _p, edit) => void (await edit(file)))
  const a = wants('b.ts'), b = wants('a.ts')
  script = { orchestrator: [() => {}], implementor: [a.turn, b.turn, submit, submit] }
  await runPlan(task({ gates: [], files: ['a.ts'] }), task({ gates: [], files: ['b.ts'] }))
  await vi.waitFor(() => expect(a.started && b.started).toBe(true))
  a.open(); b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('a gate can check again when no other task runs', async () => {
  const b = gated()
  let again = false
  script = {
    orchestrator: [() => {}], implementor: [submit, b.turn],
    reviewer: [(c) => void c('retry_alone', { reason: 'T2 breaks the build' }), (c, p, e) => { again = true; approve(c, p, e) }]
  }
  await runPlan(task({ files: ['a.ts'] }), task({ gates: [], files: ['b.ts'] }))
  await vi.waitFor(() => expect(store.tasks(conversation)[0].exclusive).toBe(true))
  await settle()
  expect(again).toBe(false)
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(again).toBe(true)
})

test('the user sends a finished task back with comments', async () => {
  let note = '', closing = ''
  script = { orchestrator: [() => {}, (_, p) => void (closing = p)], implementor: [submit, (c, p, e) => { note = p; submit(c, p, e) }], reviewer: [approve, approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  const { id } = store.tasks(conversation)[0]
  engine.sendBack(conversation, [{ taskId: id, text: 'a.ts: use a constant' }])
  expect(() => engine.sendBack(conversation, [{ taskId: id, text: 'again' }])).toThrow('Only a finished task')
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(note).toContain('a.ts: use a constant')
  await vi.waitFor(() => expect(closing).toContain('sent tasks back with these comments'))
  expect(store.tasks(conversation)[0].rejections).toBe(0)
})

test('the orchestrator checks an objection of the user, and the task goes back only when it agrees', async () => {
  accept = false
  let first = '', note = ''
  script = {
    orchestrator: [(_, p) => void (first = p), (c) => void c('reopen_task', { task: 'T1', reason: 'a.ts:3 must be a constant' })],
    implementor: [submit, (c, p, e) => { note = p; submit(c, p, e) }], reviewer: [approve, approve]
  }
  await runPlan(task())
  const quiet = () => vi.waitFor(() => { expect(statuses()).toEqual(['signoff']); expect(store.activeRuns(conversation)).toHaveLength(0) })
  await quiet()
  await settle()
  const { id } = store.tasks(conversation)[0]
  // A pause does not hold up the answer.
  engine.pauseWork(conversation)
  calls = []
  engine.object(conversation, [{ taskId: id, text: '- a.ts, line 3: why not a constant?' }])
  await vi.waitFor(() => expect(calls).toEqual(['The orchestrator replied']))
  expect(first).toContain('- a.ts, line 3: why not a constant?')
  expect(first).toContain('reopen_task')
  expect(statuses()).toEqual(['signoff'])
  expect(store.events(id).at(-1)).toMatchObject({ actor: 'User', type: 'comment' })
  engine.startWork(conversation)
  engine.object(conversation, [{ taskId: id, text: '- a.ts, line 3: the spec says so' }])
  await vi.waitFor(() => expect(note).toContain('a.ts:3 must be a constant'))
  await quiet()
  await settle()
  engine.signOff(id)
  expect(() => engine.object(conversation, [{ taskId: id, text: 'too late' }])).toThrow('waits for your sign-off')
})

test('attached files reach the orchestrator by path, and as files', async () => {
  let first = '', later = ''
  script = { orchestrator: [(_, p) => void (first = p), (_, p) => void (later = p)] }
  const image = { name: 'a.png', mime: 'image/png', path: '/files/a.png' }, pdf = { name: 'b.pdf', mime: 'application/pdf', path: '/files/b.pdf' }
  engine.userMessage(conversation, '', [image, pdf])
  await vi.waitFor(() => expect(first).toContain('/files/b.pdf'))
  expect(first).toContain('/files/a.png')
  expect(first).not.toContain('<earlier_chat>')
  expect(files).toEqual(['/files/a.png', '/files/b.pdf'])
  expect(store.conversation(conversation)!.title).toBe('a.png')
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  // Another agent starts without memory, so it needs the old files too.
  store.updateConversation(conversation, { orchestrator: { agentId: 'other', model: '', effort: '' } })
  engine.userMessage(conversation, 'and now?')
  await vi.waitFor(() => expect(later).toContain('and now?'))
  expect(later).toMatch(/<earlier_chat>[^]*\/files\/b\.pdf/)
})

test('an image that an agent reads is kept with the step of a member, and in the chat for the orchestrator', async () => {
  const shot = join(dir, 'shot.png'), png = { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'AAEC' } }
  writeFileSync(shot, '')
  // The updates of Claude Code, of Command Code, and of a browser tool.
  const look: Turn = (_, __, ___, update) => {
    update!({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'read', title: 'Read File', status: 'pending', rawInput: {} })
    update!({ sessionUpdate: 'tool_call_update', toolCallId: 'a', title: 'Read shot.png', rawInput: { file_path: shot } })
    update!({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', content: [png] } as never)
    update!({ sessionUpdate: 'tool_call', toolCallId: 'b', kind: 'read', title: 'Read', status: 'pending', rawInput: { file_path: 'shot.png' } })
    update!({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed' })
    update!({ sessionUpdate: 'tool_call', toolCallId: 'c', kind: 'other', title: 'screenshot', status: 'pending' })
    update!({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed', content: [png] } as never)
    update!({ sessionUpdate: 'tool_call', toolCallId: 'd', kind: 'edit', title: 'Write', status: 'completed', rawInput: { file_path: shot } })
  }
  const file = { name: 'shot.png', mime: 'image/png', path: shot }, copy = { name: 'image.png', mime: 'image/png', path: 'copy of 3 bytes' }
  let later = ''
  script = { implementor: [(...a) => { look(...a); submit(...a) }], reviewer: [approve], orchestrator: [() => {}, () => {}] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  const [work] = store.taskRuns(store.tasks(conversation)[0].id)
  expect(store.runItems(work.id).map((i) => i.images)).toEqual([[file], [file], [copy], []])
  const second = store.createConversation(store.projectOf(conversation).id)
  script = { orchestrator: [look, (_, p) => void (later = p)] }
  engine.userMessage(second, 'look at it')
  await vi.waitFor(() => expect(store.messages(second).flatMap((m) => m.attachments)).toEqual([file, file, copy]))
  await vi.waitFor(() => expect(store.activeRuns(second)).toHaveLength(0))
  // Another agent must not take them for files of the user.
  store.updateConversation(second, { orchestrator: { agentId: 'other', model: '', effort: '' } })
  engine.userMessage(second, 'and now?')
  await vi.waitFor(() => expect(later).toContain('look at it'))
  expect(later).not.toContain('shot.png')
})

test('a model chosen in one conversation applies there only, and keeps the session', async () => {
  const second = store.createConversation(store.projectOf(conversation).id)
  script = { orchestrator: [() => {}, () => {}, () => {}] }
  const say = async (id: number, turns: number) => {
    engine.userMessage(id, 'hi')
    await vi.waitFor(() => { expect(script.orchestrator).toHaveLength(3 - turns); expect(store.activeRuns(id)).toHaveLength(0) })
  }
  await say(conversation, 1)
  store.updateConversation(conversation, { orchestrator: { agentId: 'fake', model: 'fast', effort: '' } })
  await say(conversation, 2)
  await say(second, 3)
  expect(opened.map((o) => o.model)).toEqual(['', 'fast', ''])
  expect(opened[1].sessionId).toBe('s1')
})

const setChecks = (...commands: string[]) => store.saveChecks(store.projectOf(conversation).id, commands)
const thread = (seq: number) => store.events(store.tasks(conversation)[seq - 1].id).map((e) => e.body).join('\n')

test('failed checks go back to the assignee with the output, and no gate runs before they pass', async () => {
  let second = '', review = ''
  setChecks('lint', 'unit')
  const results = [true, false, true, true]
  check = () => results.shift()!
  script = {
    orchestrator: [() => {}], implementor: [submit, (c, p, e) => { second = p; submit(c, p, e) }],
    reviewer: [(c, p, e) => { review = p; approve(c, p, e) }]
  }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(second).toContain('`unit` failed:\n```\noutput of unit')
  expect(second).not.toContain('`lint` failed')
  expect(opened.map((o) => o.role).filter((r) => r !== 'orchestrator')).toEqual(['implementor', 'implementor', 'reviewer'])
  expect(review).toContain('Passed after the handover:\n- `lint` (1 s)\n- `unit` (1 s)')
  expect(store.tasks(conversation)[0].rejections).toBe(1)
})

test('a dependent task waits for the checks of a task without gates', async () => {
  const order: string[] = []
  setChecks('unit')
  check = () => { order.push('check'); return true }
  const work: Turn = (c, p, e) => { order.push('work'); submit(c, p, e) }
  script = { orchestrator: [() => {}], implementor: [work, work] }
  await runPlan(task({ gates: [] }), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(order).toEqual(['work', 'check', 'work', 'check'])
})

test('checks that fail next to another task run again alone, without a rejection', async () => {
  const b = gated()
  setChecks('unit')
  check = () => !store.tasks(conversation).some((t) => t.status === 'in_progress')
  script = { orchestrator: [() => {}], implementor: [submit, b.turn] }
  await runPlan(task({ gates: [], files: ['a.ts'] }), task({ gates: [], files: ['b.ts'] }))
  await vi.waitFor(() => expect(store.tasks(conversation)[0].exclusive).toBe(true))
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(thread(1)).toContain('failed twice next to other tasks: `unit`')
  expect(store.tasks(conversation).map((t) => t.rejections)).toEqual([0, 0])
})

test('checks that fail next to another task and then pass do not wait for that task', async () => {
  const b = gated()
  setChecks('lint', 'unit')
  const ran: string[] = [], results = [true, false, true]
  check = (command) => { ran.push(command); return results.shift() ?? true }
  script = { orchestrator: [() => {}], implementor: [submit, b.turn] }
  await runPlan(task({ gates: [], files: ['a.ts'] }), task({ gates: [], files: ['b.ts'] }))
  await vi.waitFor(() => expect(statuses()).toEqual(['done', 'in_progress']))
  expect(ran).toEqual(['lint', 'unit', 'unit'])
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('two tasks of a project never run their checks at the same moment', async () => {
  setChecks('unit')
  let now = 0, most = 0, total = 0
  check = async () => {
    most = Math.max(most, ++now); total++
    await new Promise((r) => setTimeout(r, 20))
    now--
    return true
  }
  script = { orchestrator: [() => {}], implementor: [submit, submit, submit] }
  await runPlan(...['a.ts', 'b.ts', 'c.ts'].map((f) => task({ gates: [], files: [f] })))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect([most, total]).toEqual([1, 3])
})

test.each([
  [['docs/a.md', 'docs/decisions/b.md'], 0], [['docs/a.md', 'a.ts'], 1], [['README.md'], 1], [['docs/conf.py'], 1], [[], 1]
])('a task that changed %j runs the checks %i times', async (paths, runs) => {
  setChecks('unit')
  let count = 0
  check = () => { count++; return true }
  touched = (role) => (role === 'implementor' ? paths : [])
  script = { orchestrator: [() => {}], implementor: [submit], reviewer: [approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(count).toBe(runs)
  expect(thread(1).includes('Not run, because')).toBe(runs === 0)
})

test('the orchestrator can switch the checks off for a task', async () => {
  setChecks('unit')
  check = () => false
  script = { orchestrator: [() => {}], implementor: [submit] }
  await runPlan(task({ gates: [], run_checks: false }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(statuses()).toEqual(['done'])
})

test('a pause during the checks runs them again after resume', async () => {
  setChecks('unit')
  let runs = 0
  check = () => { if (++runs === 1) engine.pauseWork(conversation); return runs > 1 }
  script = { orchestrator: [() => {}], implementor: [submit] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(store.taskRuns(store.tasks(conversation)[0].id).at(-1)?.status).toBe('cancelled'))
  expect(store.tasks(conversation)[0]).toMatchObject({ status: 'in_review', unchecked: true, rejections: 0 })
  engine.startWork(conversation)
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(runs).toBe(2)
})

test('the orchestrator sets the checks once, and never over a choice of the user', () => {
  const actor: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  const set = (...commands: string[]) => board.call(actor, 'set_checks', { commands })
  const checks = () => store.projectOf(conversation).checks
  expect(checks()).toBeNull()
  expect(set('npm test', 'git push').isError).toBe(true)
  expect(set('npm test\nls').isError).toBe(true)
  expect(checks()).toBeNull()
  expect(set('npm test').isError).toBe(false)
  expect(store.messages(conversation).at(-1)!.text).toContain('`npm test`')
  expect(set('npm run lint').text).toContain('already set')
  expect(checks()).toEqual(['npm test'])
  setChecks() // The user empties the list.
  expect(set('npm test').isError).toBe(true)
  expect(checks()).toEqual([])
})

const SHORT: Limits = { silence: 150, tool: 450, tick: 10, wait: 300, wake: 60, sweep: 20 }
const hang = () => new Promise<void>(() => {})
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const runs = () => store.taskRuns(store.tasks(conversation)[0].id).map((r) => r.status)

test('a silent agent is stopped, and the second try continues its session with the reason', async () => {
  start(SHORT)
  let second = ''
  script = {
    orchestrator: [() => {}],
    implementor: [(_c, _p, _e, update) => { update!({ sessionUpdate: 'tool_call', toolCallId: 'x', status: 'in_progress', rawInput: { command: 'npm run dev' } }); return hang() },
      (c, p, e, u) => { second = p; submit(c, p, e, u) }]
  }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(second).toContain('from: npm run dev')
  expect(runs()).toEqual(['failed', 'finished'])
  expect(opened.filter((o) => o.role === 'implementor')[1].sessionId).not.toBeNull()
})

test('a long command, a working agent, and a question to the user are not stuck', async () => {
  start(SHORT)
  permission = () => wait(600).then(() => true)
  script = {
    orchestrator: [() => {}],
    implementor: [async (c, p, edit, update) => {
      update!({ sessionUpdate: 'tool_call', toolCallId: 'x', status: 'in_progress', title: 'build' })
      await wait(300)
      update!({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed' })
      for (let i = 0; i < 6; i++) { await wait(40); update!({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '.' } }) }
      await edit('a.ts')
      submit(c, p, edit, update)
    }]
  }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'), 3000)
  expect(runs()).toEqual(['finished'])
})

test('an agent that hangs after its handover does not hold up the task', async () => {
  start(SHORT)
  script = { orchestrator: [() => {}], implementor: [(c, p, e, u) => { submit(c, p, e, u); return hang() }], reviewer: [approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(runs()).toEqual(['failed', 'finished'])
})

test('each new failure gets its own second try', async () => {
  const crash: Turn = () => { throw new Error('crash') }
  script = { orchestrator: [() => {}], implementor: [crash, submit, crash, submit], reviewer: [reject, crash, approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(runs()).toEqual(['failed', 'finished', 'finished', 'failed', 'finished', 'failed', 'finished'])
})

test('the orchestrator gets a second try with the same message, and still needs an answer to its criteria', async () => {
  let second = '', answer = ''
  script = { orchestrator: [
    (c) => { c('create_tasks', { tasks: [task()] }); throw new Error('crash') },
    (c, p) => { second = p; answer = c('create_tasks', { tasks: [task({ acceptance_criteria: ['new'] })] }) }
  ] }
  engine.userMessage(conversation, 'build a shop that works, tested')
  await vi.waitFor(() => expect(answer).toContain('has not agreed'))
  expect(second).toContain('stopped your last turn: crash')
  expect(second).toContain('build a shop')
  await vi.waitFor(() => expect(store.inbox(conversation)).toHaveLength(0))
})

test('the orchestrator stops after the second failure', async () => {
  const crash: Turn = () => { throw new Error('crash') }
  script = { orchestrator: [crash, crash] }
  engine.userMessage(conversation, 'hi')
  await vi.waitFor(() => expect(calls).toEqual(['The orchestrator stopped']))
  expect(store.inbox(conversation)).toHaveLength(0)
})

const backup = (role: string) => store.saveRole({ ...store.role(role)!, backup: { agentId: 'spare', model: 'm2', effort: '' } })
const who = (role: string) => opened.filter((o) => o.role === role).map((o) => o.agent)

test('the backup takes over after a failure and keeps the task, and the next task starts with the first agent again', async () => {
  let first = ''
  backup('implementor')
  failAgent = 'fake'
  store.saveRole({ ...store.role('orchestrator')!, agentId: 'lead' })
  store.saveRole({ ...store.role('reviewer')!, agentId: 'judge' })
  script = { orchestrator: [() => {}], implementor: [(c, p, e) => { first = p; failAgent = null; submit(c, p, e) }, submit, submit], reviewer: [reject, approve] }
  await runPlan(task(), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'spare', 'spare', 'fake'])
  expect(first).toContain('usage limit reached')
  expect(first).toContain('get_changes for T1')
  expect(thread(1)).toContain('the backup spare takes over: usage limit reached')
})

test('a task is blocked when the backup fails too, and starts with the first agent after the guidance', async () => {
  backup('implementor')
  const crash: Turn = () => { throw new Error('crash') }
  script = { orchestrator: [(c) => void c('unblock_task', { task: 'T1', guidance: 'go' }), () => {}], implementor: [crash, crash, submit] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'spare', 'fake'])
})

test('an agent that only answers with text is replaced by the backup', async () => {
  backup('implementor')
  script = { orchestrator: [() => {}], implementor: [() => {}, () => {}, () => {}, submit] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'spare'])
})

test('another choice of the user ends the use of the backup', async () => {
  backup('implementor')
  const crash: Turn = () => { throw new Error('crash') }
  script = { orchestrator: [() => {}], implementor: [crash, (c, p, e) => { store.saveRole({ ...store.role('implementor')!, agentId: 'new' }); submit(c, p, e) }, submit], reviewer: [reject, approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'spare', 'new'])
})

const stronger = (role: string) => store.saveRole({ ...store.role(role)!, stronger: { agentId: 'fake', model: 'big', effort: 'high' } })
const models = (role: string) => opened.filter((o) => o.role === role).map((o) => o.model)

test('after the second rejection the stronger agent takes over in a new session and keeps the task, also after a restart', async () => {
  const seen: string[] = []
  stronger('implementor')
  const work: Turn = (c, p, e) => { seen.push(p); submit(c, p, e) }
  const last: Turn = (c, p, e) => { reject(c, p, e); (engine as any).bound.clear() }
  script = {
    orchestrator: [(c) => void c('unblock_task', { task: 'T1', guidance: 'use integers' }), () => {}],
    implementor: [work, work, work, work, work], reviewer: [reject, reject, last, approve]
  }
  await runPlan(task(), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(models('implementor')).toEqual(['', '', 'big', 'big', ''])
  const sessions = opened.filter((o) => o.role === 'implementor').map((o) => o.sessionId !== null)
  expect(sessions).toEqual([false, true, false, true, false])
  expect(seen[2]).toContain('You take over T1 from another agent. Its work was rejected 2 times')
  expect(seen[2]).toContain('a.ts: wrong sum')
  expect(seen[3]).toContain('use integers')
  expect(store.messages(conversation).map((m) => m.text)).toContain('Reviewer rejected T1. After 2 rejections, the stronger agent of Implementor takes over.')
})

test('failed checks count for the escalation, and the backup helps out when the stronger agent fails', async () => {
  setChecks('unit')
  store.saveRole({ ...store.role('implementor')!, stronger: { agentId: 'strong', model: 'big', effort: '' } })
  backup('implementor')
  failAgent = 'strong'
  let runs = 0
  check = () => ++runs > 2
  script = { orchestrator: [() => {}], implementor: [submit, submit, submit] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'fake', 'strong', 'spare'])
})

test('an unclear task goes to the orchestrator and does not count for the escalation', async () => {
  let event = '', fixed = ''
  stronger('implementor')
  const unclear: Turn = (c) => void c('reject_task', { cause: 'unclear_task', reasons: ['Criterion 1 has two meanings'] })
  script = {
    orchestrator: [(c, p) => { event = p; c('update_task', { task: 'T1', description: 'Sum in cents' }); c('unblock_task', { task: 'T1', guidance: 'cents it is' }) }, () => {}],
    implementor: [submit, submit, (c, p, e) => { fixed = p; submit(c, p, e) }], reviewer: [reject, unclear, approve]
  }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(event).toContain('because the task itself is unclear:\n- Criterion 1 has two meanings')
  expect(fixed).toContain('Sum in cents')
  expect(fixed).toContain('cents it is')
  expect(models('implementor')).toEqual(['', '', ''])
  expect(store.tasks(conversation)[0].rejections).toBe(1)
})

test('the backup continues a conversation with its history until the user goes back', async () => {
  backup('orchestrator')
  let taken = ''
  script = { orchestrator: [() => {}, () => { throw new Error('limit') }, (_, p) => void (taken = p), () => {}, () => {}] }
  const say = async (text: string, left: number) => {
    engine.userMessage(conversation, text)
    await vi.waitFor(() => { expect(script.orchestrator).toHaveLength(left); expect(store.activeRuns(conversation)).toHaveLength(0) })
  }
  await say('build a shop', 4)
  await say('in blue', 2)
  expect(taken).toMatch(/<earlier_chat>[^]*build a shop[^]*in blue/)
  expect(engine.backupIn(conversation)?.agentId).toBe('spare')
  await say('and green', 1)
  engine.forgetBackup(conversation)
  await say('done?', 0)
  expect(who('orchestrator')).toEqual(['fake', 'spare', 'fake'])
})

test('the user can stop the orchestrator while the app still records the project', async () => {
  let ready = (): void => {}, second = ''
  snapshot = new Promise((r) => (ready = r))
  script = { orchestrator: [(_, p) => void (second = p)] }
  engine.userMessage(conversation, 'first')
  await vi.waitFor(() => expect(opened).toHaveLength(1))
  engine.stopOrchestrator(conversation)
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  expect(script.orchestrator).toHaveLength(1)
  ready()
  engine.userMessage(conversation, 'do this instead')
  await vi.waitFor(() => expect(second).toContain('do this instead'))
})

const background = (pid: number) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed', kind: 'execute', rawInput: { command: 'count all' }, content: [{ type: 'content', content: { type: 'text', text: `Command moved to the background (shell ID: x).\nPID: ${pid}\n` } }] }) as never
const says = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

test('a command in the background stays visible after the turn, and stopping it is told to the agent', async () => {
  let closed = 0, next = ''
  closeAgent = () => void closed++
  script = { orchestrator: [(_c, _p, _e, update) => update!(background(process.pid)), (_, p) => void (next = p)] }
  engine.userMessage(conversation, 'count')
  await vi.waitFor(() => { expect(script.orchestrator).toHaveLength(1); expect(store.activeRuns(conversation)).toHaveLength(0) })
  await settle()
  expect(engine.backgroundOf(conversation)).toMatchObject([{ title: 'count all' }])
  engine.stopBackground(conversation)
  expect(closed).toBe(1)
  expect(engine.backgroundOf(conversation)).toEqual([])
  engine.userMessage(conversation, 'and now?')
  await vi.waitFor(() => expect(next).toMatch(/stopped before their end:\ncount all[^]*and now\?/))
})

const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'])
const working = () => store.activeRuns(conversation).find((r) => r.taskId !== null)!
const member = () => engine.commandsOf(store.tasks(conversation)[0].id)

test('a member that ends its turn waits for its command and then hears that it ended', async () => {
  start(SHORT)
  const child = sleeper()
  let next = ''
  script = { orchestrator: [() => {}], implementor: [(_c, _p, _e, u) => u!(background(child.pid!)), (c, p, e, u) => { next = p; submit(c, p, e, u) }] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(member()).toMatchObject({ waiting: true, background: [{ title: 'count all' }] }))
  await wait(100)
  expect(next).toBe('')
  child.kill()
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(next).toMatch(/These commands of yours ended:\ncount all/)
  expect(runs()).toEqual(['finished'])
  expect(member()).toEqual({ background: [], waiting: false })
})

test('a member that goes on by itself after its command gets no prompt', async () => {
  start(SHORT)
  const child = sleeper()
  script = { orchestrator: [() => {}], implementor: [(call, p, e, u) => {
    u!({ ...(background(child.pid!) as object), _meta: { claudeCode: {} } } as never)
    child.on('exit', () => {
      u!(says('It ended.'))
      setTimeout(() => { submit(call, p, e, u); u!({ sessionUpdate: 'usage_update', cost: { amount: 0.5 } }) }, 80)
    })
  }] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(member().waiting).toBe(true))
  await wait(50)
  child.kill()
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(runs()).toEqual(['finished'])
})

test('a command that never ends does not hold a task, and the history names what the app stopped', async () => {
  start(SHORT)
  const child = sleeper()
  let next = ''
  script = { orchestrator: [() => {}], implementor: [(_c, _p, _e, u) => u!(background(child.pid!)), (c, p, e, u) => { next = p; submit(c, p, e, u) }] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'), 2000)
  expect(next).toContain('still run after')
  expect(store.events(store.tasks(conversation)[0].id).map((e) => e.body).join()).toContain('so the app stopped it:\n- `` count all ``')
  child.kill()
})

test('a pause ends the wait, and a member that polls with sleep counts as waiting', async () => {
  start({ ...SHORT, wait: 60_000, tool: 60_000 })
  const child = sleeper()
  let go = () => {}
  script = { orchestrator: [() => {}], implementor: [(_c, _p, _e, u) => {
    u!(background(child.pid!))
    u!({ sessionUpdate: 'tool_call', toolCallId: 'p', status: 'in_progress', rawInput: { command: 'sleep 560; tail x.log' } })
    return new Promise<void>((r) => { go = r })
  }] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(member().waiting).toBe(true))
  go()
  await wait(60)
  expect(member().waiting).toBe(true)
  engine.pauseWork(conversation)
  await vi.waitFor(() => expect(working()).toBeUndefined())
  expect(runs()).toEqual(['cancelled'])
  child.kill()
})

test('a turn that the agent starts by itself is a run, and its text is a new message', async () => {
  let update: OpenOptions['onUpdate'] = () => {}
  script = { orchestrator: [(_c, _p, _e, u) => { update = u!; update(says('It runs.')) }] }
  engine.userMessage(conversation, 'count')
  await vi.waitFor(() => { expect(script.orchestrator).toHaveLength(0); expect(store.activeRuns(conversation)).toHaveLength(0) })
  update(says('late'))
  expect(store.activeRuns(conversation)).toHaveLength(0)
  await new Promise((r) => setTimeout(r, 2100))
  update(says('The count is 5.'))
  expect(store.activeRuns(conversation)).toHaveLength(1)
  update({ sessionUpdate: 'usage_update', cost: { amount: 0.5 } })
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  expect(store.messages(conversation).filter((m) => m.author === 'orchestrator').at(-1)!.text).toBe('The count is 5.')
})

test('an orchestrator that ignores the stop is closed, and the next message starts a new process', async () => {
  let fail = (_: Error): void => {}, second = ''
  closeAgent = () => fail(new Error('The connection was closed.'))
  script = { orchestrator: [() => new Promise<void>((_, reject) => (fail = reject)), (_, p) => void (second = p)] }
  engine.userMessage(conversation, 'first')
  await vi.waitFor(() => expect(script.orchestrator).toHaveLength(1))
  engine.stopOrchestrator(conversation)
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0), { timeout: 6500 })
  expect(store.messages(conversation).filter((m) => m.author === 'system')).toEqual([])
  engine.userMessage(conversation, 'do this instead')
  await vi.waitFor(() => expect(second).toContain('do this instead'))
  expect(opened).toHaveLength(2)
}, 9000)

const share = (role: string, ...agents: string[]) => store.saveRole({ ...store.role(role)!, extra: agents.map((agentId) => ({ agentId, model: '', effort: '' })) })
const files3 = ['a.ts', 'b.ts', 'c.ts']

test('two reviews at the same moment go to the two agents of the role', async () => {
  share('reviewer', 'second')
  const a = gated(approve), b = gated(approve)
  script = { orchestrator: [() => {}], implementor: [submit, submit], reviewer: [a.turn, b.turn] }
  await runPlan(task({ files: ['a.ts'] }), task({ files: ['b.ts'] }))
  await vi.waitFor(() => expect(who('reviewer')).toEqual(['fake', 'second']))
  expect(statuses()).toEqual(['in_review', 'in_review'])
  a.open(); b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('a new task goes to the agent that is free, not to the next one in turn', async () => {
  share('implementor', 'second')
  const long = gated(submit)
  script = { orchestrator: [() => {}], implementor: [long.turn, submit, submit] }
  await runPlan(...files3.map((f, i) => task({ files: [f], gates: [], depends_on: i === 2 ? ['T2'] : [] })))
  await vi.waitFor(() => expect(who('implementor')).toEqual(['fake', 'second', 'second']))
  long.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
})

test('agents that are all free take turns', async () => {
  share('implementor', 'second', 'third')
  script = { orchestrator: [() => {}], implementor: [submit, submit, submit, submit] }
  await runPlan(...[1, 2, 3, 4].map((n) => task({ gates: [], depends_on: n > 1 ? [`T${n - 1}`] : [] })))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'second', 'third', 'fake'])
})

test('a rejected task goes back to the worker that knows it, also after a restart of the app', async () => {
  share('implementor', 'second')
  script = { orchestrator: [() => {}], implementor: [submit, submit, submit], reviewer: [approve, (c, p, e) => { reject(c, p, e); (engine as any).bound.clear() }, approve] }
  await runPlan(task(), task({ depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'second', 'second'])
  expect(opened.filter((o) => o.role === 'implementor')[2].sessionId).not.toBeNull()
})

test('an agent that failed gets no new tasks while another one can work', async () => {
  share('implementor', 'second')
  failAgent = 'fake'
  for (const role of ['orchestrator', 'reviewer']) store.saveRole({ ...store.role(role)!, agentId: 'lead' })
  script = { orchestrator: [() => {}], implementor: [submit, submit, submit] }
  await runPlan(...[1, 2, 3].map((n) => task({ gates: [], depends_on: n > 1 ? [`T${n - 1}`] : [] })))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(who('implementor')).toEqual(['fake', 'second', 'second', 'second'])
  expect(thread(1)).toContain('so second takes over: usage limit reached')
})

test('an approval does not count when the files of the task changed during the review', async () => {
  let reviews = 0
  setChecks('unit')
  const b = gated(approve)
  touched = (role) => (role === 'implementor' ? ['a.ts'] : role === 'reviewer' && ++reviews === 1 ? ['a.ts', 'coverage.txt'] : [])
  script = { orchestrator: [() => {}], implementor: [submit, submit], reviewer: [approve, b.turn], tester: [approve] }
  await runPlan(task({ files: ['a.ts'], gates: ['reviewer', 'tester'] }), task({ files: ['b.ts'], gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(thread(1)).toContain('a.ts changed while Reviewer reviewed T1, so the approval does not count. The review starts again.'))
  await vi.waitFor(() => expect(script.reviewer).toHaveLength(0))
  expect(statuses()).toEqual(['in_review', 'todo'])
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(store.taskRuns(store.tasks(conversation)[0].id).map((r) => r.purpose)).toEqual(['work', 'check', 'review', 'check', 'review', 'review'])
})

test('a second change during the review blocks the task, and other files are only noted', async () => {
  let event = ''
  touched = (role) => (role === 'reviewer' ? ['a.ts'] : role === 'tester' ? ['report.txt'] : [])
  script = { orchestrator: [(_, p) => void (event = p)], implementor: [submit], reviewer: [approve, approve] }
  await runPlan(task({ files: ['a.ts'] }))
  await vi.waitFor(() => expect(event).toContain('happened for the second time'))
  expect(statuses()).toEqual(['blocked'])
  const other = store.createConversation(store.projectOf(conversation).id)
  store.addTask({ conversationId: other, title: 't', description: 'd', roleId: 'implementor', criteria: ['a', 'b'], gates: ['tester'], dependsOn: [], files: ['b.ts'] })
  script = { orchestrator: [() => {}], implementor: [submit], tester: [approve] }
  engine.startWork(other)
  await vi.waitFor(() => expect(store.conversation(other)!.phase).toBe('finished'))
  expect(store.events(store.tasks(other)[0].id).map((e) => e.body).join()).toContain('Changed while Tester reviewed: report.txt')
})

test('undo cancels the task and tells the orchestrator, but not while other work needs it', async () => {
  let event = ''
  const b = gated()
  script = { orchestrator: [() => {}, (_, p) => void (event = p)], implementor: [submit, b.turn] }
  await runPlan(task({ gates: [] }), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(b.started).toBe(true))
  const [one, two] = store.tasks(conversation)
  await expect(engine.undoTask(two.id)).rejects.toThrow('Only a task that is done')
  await expect(engine.undoTask(one.id)).rejects.toThrow('T2 needs T1')
  b.open()
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  await engine.undoTask(one.id)
  expect(undone).toEqual([one.id])
  expect(store.tasks(conversation)[0]).toMatchObject({ status: 'cancelled', undone: true })
  await vi.waitFor(() => expect(event).toContain('The user undid T1'))
  await expect(engine.undoTask(one.id)).rejects.toThrow('Only a task')
})

test('lessons reach every member of later requests, and rejections reach the orchestrator', async () => {
  let brief = '', closing = '', intro = ''
  const actor: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  const add = (lesson: string) => board.call(actor, 'add_lesson', { lesson })
  expect(add('Run the generator after a schema change.').isError).toBe(false)
  expect(add('two\nlines').isError).toBe(true)
  script = { orchestrator: [(_, p) => void (closing = p)], implementor: [(c, p, e) => { brief = p; submit(c, p, e) }, submit], reviewer: [reject, approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(closing).toContain('T1, Reviewer: - a.ts: wrong sum'))
  expect(brief).toContain('<lessons>\n1. Run the generator after a schema change.\n</lessons>')
  const second = store.createConversation(store.projectOf(conversation).id)
  script = { orchestrator: [(_, p) => void (intro = p)] }
  engine.userMessage(second, 'next')
  await vi.waitFor(() => expect(intro).toContain('1. Run the generator'))
  for (let i = 0; i < 14; i++) expect(add(`lesson ${i}`).isError).toBe(false)
  expect(add('one more').text).toContain('The list is full')
  expect(board.call(actor, 'remove_lesson', { lesson: 'lesson 3' }).isError).toBe(false)
  expect(add('one more').isError).toBe(false)
})

test('tokens add up by role, agent, and model', async () => {
  script = { orchestrator: [() => {}], implementor: [() => {}, submit], reviewer: [approve] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  expect(store.usage(conversation)).toContainEqual({ roleId: 'implementor', agentLabel: 'fake', model: 'Real Model 1', runs: 1, tokens: 2000, cachedTokens: 1800, outputTokens: 20, cost: 0 })
})

test('a task that passed its gates waits for the user, and only then the request ends', async () => {
  accept = false
  let note = ''
  script = { orchestrator: [() => {}], implementor: [submit, submit, (c, p, e) => { note = p; submit(c, p, e) }], reviewer: [approve, approve] }
  await runPlan(task(), task({ gates: [], depends_on: ['T1'] }))
  // The next task does not wait for the user.
  await vi.waitFor(() => expect(statuses()).toEqual(['signoff', 'signoff']))
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  await settle()
  expect(phase()).toBe('running')
  expect(calls.filter((c) => c.includes('sign-off'))).toEqual(['T1 waits for your sign-off', 'T2 waits for your sign-off'])
  const [one, two] = store.tasks(conversation)
  engine.signOff(two.id)
  expect(() => engine.signOff(two.id)).toThrow('does not wait')
  engine.sendBack(conversation, [{ taskId: one.id, text: 'use blue' }])
  await vi.waitFor(() => expect(statuses()).toEqual(['signoff', 'done']))
  expect(note).toContain('use blue')
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  await settle()
  engine.pauseWork(conversation)
  engine.signOff(one.id)
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(store.events(one.id).at(-1)).toMatchObject({ actor: 'User', type: 'approved' })
})

test('no agent can sign off, and a restart keeps a request open that only waits for the user', async () => {
  accept = false
  script = { orchestrator: [], implementor: [submit] }
  await runPlan(task({ gates: [] }))
  await vi.waitFor(() => expect(statuses()).toEqual(['signoff']))
  await vi.waitFor(() => expect(store.activeRuns(conversation)).toHaveLength(0))
  const lead: Actor = { conversationId: conversation, roleId: 'orchestrator', kind: 'orchestrator', taskId: null }
  expect(board.toolsFor('orchestrator').some((t) => /sign/.test(t.name))).toBe(false)
  expect(board.call(lead, 'cancel_task', { task: 'T1', reason: 'x' }).isError).toBe(true)
  store.recoverInterrupted()
  expect(phase()).toBe('running')
})

test('a run costs only what it added to its session, and the limits of the plan are kept', async () => {
  const report = (amount: number): Turn => (_c, _p, _e, update) => {
    update!({ sessionUpdate: 'usage_update', cost: { amount, currency: 'USD' }, _meta: { '_claude/rateLimit': { unifiedWindows: { five_hour: { utilization: 0.12, resetsAt: 1798005000 } } } } })
  }
  const paid = (amount: number, then: Turn): Turn => async (c, p, e, u) => { await report(amount)(c, p, e, u); await then(c, p, e, u) }
  script = { orchestrator: [() => {}], implementor: [paid(0.5, () => {}), paid(0.75, submit), paid(1, submit)], reviewer: [paid(0.25, reject), paid(0.25, approve)] }
  await runPlan(task())
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  const costs = store.taskRuns(store.tasks(conversation)[0].id).map((r) => r.cost)
  expect(costs).toEqual([0.75, 0.25, 0.25, 0.25])
  expect(store.spentSince(new Date(Date.now() - 60_000)).cost).toBe(1.5)
  expect(store.spentSince(new Date(Date.now() + 60_000))).toEqual({ tokens: 0, cost: 0 })
  expect(store.cached('limits:fake')).toEqual([{ name: '5 hours', used: 0.12, resetsAt: 1798005000000 }])
})

test('the cost of an old session starts at its next report, and a restarted counter is not negative', () => {
  const run = store.startRun({ conversationId: conversation, taskId: null, roleId: 'orchestrator', agentLabel: 'a', model: '', purpose: 'plan' })
  const cost = () => store.usage(conversation)[0]?.cost ?? 0
  store.addCost(run, 'old', 5, true)
  expect(cost()).toBe(0)
  store.addCost(run, 'old', 5.5, true)
  expect(cost()).toBe(0.5)
  store.addCost(run, 'old', 0.25, true)
  expect(cost()).toBe(0.75)
})

test('the assignee leaves the proof to the tester only when the task has one', async () => {
  const prompts: string[] = []
  const keep: Turn = (c, p, e) => { prompts.push(p); submit(c, p, e) }
  script = { orchestrator: [() => {}], implementor: [keep, keep], tester: [approve] }
  await runPlan(task({ gates: ['tester'] }), task({ gates: [], depends_on: ['T1'] }))
  await vi.waitFor(() => expect(phase()).toBe('finished'))
  expect(prompts.map((p) => p.includes('The tester proves'))).toEqual([true, false])
})
