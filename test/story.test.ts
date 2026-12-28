import { expect, test } from 'vitest'
import type { Role, Snapshot, Task, TaskEvent } from '../src/shared/types.ts'
import { activityOf, ambient, arrange, begin, CHECKS, DONE, ORCHESTRATOR, type Story, tell, USER, wire } from '../src/renderer/src/story.ts'

const role = (id: string, name: string, kind: Role['kind']): Role => ({ id, name, kind, agentId: 'claude', model: '', effort: '', instructions: '', builtin: true, extra: [], backup: null, stronger: null })
const roles = [role('orchestrator', 'Orchestrator', 'orchestrator'), role('implementor', 'Implementor', 'worker'), role('reviewer', 'Reviewer', 'gate'), role('tester', 'Tester', 'gate')]
const task = (fields: Partial<Task>): Task => ({
  id: 1, conversationId: 1, seq: 1, title: 'Fix the login', description: '', roleId: 'implementor', status: 'todo', criteria: [], gates: ['reviewer', 'tester'], gateIndex: 0,
  dependsOn: [], files: [], parked: false, exclusive: false, runChecks: true, unchecked: false, held: false, escalated: false, undone: false, rejections: 0, sessionId: null, sessionAgent: null, pendingNote: null, updatedAt: '', ...fields
})
const event = (id: number, actor: string, type: TaskEvent['type'], body = ''): TaskEvent => ({ id, taskId: 1, actor, type, body, createdAt: '' })
const snapshot = (tasks: Task[], events: TaskEvent[] = [], more: Partial<Snapshot> = {}): Snapshot =>
  ({ conversation: { phase: 'running' }, tasks, events, activeRuns: [], approvals: [], ...more }) as unknown as Snapshot
const see = (story: Story, s: Snapshot, hidden = false): Story => tell(story, { type: 'snapshot', snapshot: s, roles, hidden })
const land = (story: Story): Story => tell(story, { type: 'landed', beat: story.queues[1][0] })

test('each step of a task is a move with its own sentence', () => {
  const steps: [Partial<Task>, TaskEvent | null, string, string][] = [
    [{ status: 'in_progress' }, null, 'implementor', 'The orchestrator gives T1 to Implementor: Fix the login'],
    [{ status: 'in_review', unchecked: true }, event(1, 'Implementor', 'handover'), CHECKS, 'Implementor hands over T1. The project checks are next.'],
    [{ status: 'in_review' }, event(2, 'Project checks', 'system'), 'reviewer', 'The project checks are done for T1. Reviewer is next.'],
    [{ status: 'rejected' }, event(3, 'Reviewer', 'rejected', '- `a.ts`: a test\n is missing'), 'implementor', 'Reviewer sends T1 back to Implementor: - a.ts: a test is missing'],
    [{ status: 'needs_discussion' }, event(4, 'Implementor', 'question', 'Which one?'), ORCHESTRATOR, 'Implementor asks the orchestrator about T1: Which one?'],
    [{ status: 'in_progress' }, event(5, 'Orchestrator', 'answer', 'The first.'), 'implementor', 'The orchestrator answers, and Implementor continues with T1.'],
    [{ status: 'in_review', gateIndex: 1 }, event(6, 'Implementor', 'handover'), 'tester', 'Implementor hands over T1. Tester is next.'],
    [{ status: 'signoff', gateIndex: 2 }, event(7, 'Tester', 'approved'), USER, 'Tester approves T1. It waits for your sign-off.'],
    [{ status: 'done', gateIndex: 2 }, event(8, 'User', 'approved'), DONE, 'You signed off T1.']
  ]
  const events: TaskEvent[] = []
  let story = begin(snapshot([task({})]))
  expect(story.places[1]).toBe(ORCHESTRATOR)
  for (const [fields, e, place, text] of steps) {
    if (e) events.push(e)
    story = see(story, snapshot([task(fields)], [...events]))
    expect(story.latest?.text).toBe(text)
    story = land(story)
    expect(story.places[1]).toBe(place)
    expect(story.queues).toEqual({})
  }
})

test('moves of one task play in order, and moves of two tasks play together', () => {
  const second = (fields: Partial<Task>) => task({ id: 2, seq: 2, ...fields })
  let story = begin(snapshot([task({}), second({})]))
  story = see(story, snapshot([task({ status: 'in_progress' }), second({ status: 'in_progress' })]))
  story = see(story, snapshot([task({ status: 'in_review' }), second({ status: 'in_progress' })], [event(1, 'Implementor', 'handover')]))
  expect(story.queues[1].map((b) => [b.from, b.to])).toEqual([[ORCHESTRATOR, 'implementor'], ['implementor', 'reviewer']])
  expect(story.queues[2]).toHaveLength(1)
  story = land(story)
  expect(story.latest?.text).toBe('Implementor hands over T1. Reviewer is next.')
  expect(land(story).places[1]).toBe('reviewer')
})

test('a story that is far behind, or that nobody sees, goes to its end', () => {
  const states: Partial<Task>[] = [{ status: 'in_progress' }, { status: 'in_review' }, { status: 'rejected' }, { status: 'in_review' }, { status: 'signoff' }]
  let story = begin(snapshot([task({})]))
  for (const s of states) story = see(story, snapshot([task(s)]))
  while (story.queues[1]) {
    const [first, next] = story.queues[1]
    if (next) expect(next.from).toBe(first.to)
    story = land(story)
  }
  expect(story.places[1]).toBe(USER)

  const hidden = see(begin(snapshot([task({})])), snapshot([task({ status: 'done' })]), true)
  expect([hidden.places[1], hidden.queues]).toEqual([DONE, {}])
})

test('an instruction travels as a note, a takeover is news, and old events are not told again', () => {
  const working = task({ status: 'in_progress' }), old = event(1, 'Orchestrator', 'answer', 'old')
  let story = begin(snapshot([working], [old]))
  story = see(story, snapshot([working], [old]))
  expect([story.queues, story.latest]).toEqual([{}, null])
  story = see(story, snapshot([working], [old, event(2, 'Orchestrator', 'answer', 'Leave the CSS out.')]))
  expect(story.queues[1][0]).toMatchObject({ kind: 'note', to: 'implementor', text: 'The orchestrator tells Implementor about T1: Leave the CSS out.' })
  story = land(story)
  story = see(story, snapshot([working], [old, event(3, 'system', 'system', 'Implementor (Claude) stopped with an error, so OpenCode takes over: limit')]))
  expect(story.latest?.text).toBe('T1: Implementor (Claude) stopped with an error, so OpenCode takes over: limit')
  expect(story.queues).toEqual({})
  expect(see(story, snapshot([task({ status: 'cancelled' })])).places).toEqual({})
})

test('one sentence tells who works on what', () => {
  const run = (taskId: number, roleId: string, purpose: string) => ({ taskId, roleId, purpose, waiting: false })
  const tasks = [task({ status: 'in_progress' }), task({ id: 2, seq: 2, status: 'in_review' }), task({ id: 3, seq: 3, status: 'signoff' })]
  expect(ambient(snapshot(tasks, [], { activeRuns: [run(1, 'implementor', 'work'), run(2, 'reviewer', 'review')] } as never), roles))
    .toBe('Implementor works on T1 and Reviewer reviews T2. T3 waits for your sign-off.')
  expect(ambient(snapshot(tasks, [], { activeRuns: [run(1, 'implementor', 'work'), run(2, 'implementor', 'work'), run(3, 'reviewer', 'review')] } as never), roles))
    .toBe('Implementor works on T1 and T2, and Reviewer reviews T3. T3 waits for your sign-off.')
})

test('the picture of an agent follows its latest output', () => {
  const of = (latest: string | null, latestKind: 'tool' | 'text' = 'tool') => activityOf({ latest, latestKind, waiting: false })
  expect([of('Read src/a.ts'), of('Edit src/a.ts'), of('npm test'), of('Read it', 'text'), of(null), of('mcp__ezadev_board__get_task')])
    .toEqual(['read', 'edit', 'run', 'think', 'think', 'think'])
  expect(activityOf({ latest: 'npm test', latestKind: 'tool', waiting: true })).toBe('wait')
})

test('cards stay inside the width and never cover each other', () => {
  for (const width of [340, 560, 1200]) {
    const { boxes } = arrange(width, 500, roles, true)
    const all = Object.values(boxes)
    expect(all).toHaveLength(7)
    for (const [i, a] of all.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(0)
      expect(a.x + a.w).toBeLessThanOrEqual(width)
      for (const b of all.slice(i + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
    }
    const [start, , , end] = wire(boxes[ORCHESTRATOR], boxes.implementor)
    expect([start.y, end.y]).toEqual([boxes[ORCHESTRATOR].y + boxes[ORCHESTRATOR].h, boxes.implementor.y])
  }
})
