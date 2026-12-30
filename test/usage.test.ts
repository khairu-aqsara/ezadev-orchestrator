import { expect, test } from 'vitest'
import { Store } from '../src/main/db.ts'
import { groupBy, perBucket, periodOf, sourceOf, ticks, within } from '../src/renderer/src/usage.ts'
import type { UsageRun } from '../src/shared/types.ts'

const NOW = new Date(2026, 11, 28, 12)
const run = (at: Date, fields: Partial<UsageRun> = {}): UsageRun => ({
  startedAt: at.toISOString(), cost: 1, tokens: 100, cachedTokens: 80, outputTokens: 5, roleId: 'implementor', agentLabel: 'Claude Code', model: 'Opus 5.6',
  projectId: 1, project: 'shop', conversationId: 1, conversation: 'Login', taskId: 1, seq: 1, task: 'Fix it', assignee: 'implementor', ...fields
})

test('a week starts on Monday, and the week before ends at the same moment as this one', () => {
  const week = periodOf('week', 0, new Date(2026, 11, 30, 12), null)
  expect(week.from).toEqual(new Date(2026, 11, 28))
  expect(week.to).toEqual(new Date(2027, 0, 4))
  expect(week.name).toBe('28 Dec – 3 Jan 2027')
  expect(week.before).toEqual({ from: new Date(2026, 11, 21), to: new Date(2026, 11, 23, 12) })
  // A Sunday belongs to the week that began six days before.
  expect(periodOf('week', 0, new Date(2027, 0, 3), null).from).toEqual(new Date(2026, 11, 28))
})

test('a month has a column per day, and a finished one is compared with the whole month before', () => {
  const february = periodOf('month', 10, NOW, null)
  expect([february.name, february.buckets.length]).toEqual(['February 2026', 28])
  expect(february.before).toEqual({ from: new Date(2026, 0, 1), to: new Date(2026, 1, 1) })
  // The part of a long month never reaches into the next one.
  expect(periodOf('month', 0, new Date(2026, 2, 31, 12), null).before!.to).toEqual(new Date(2026, 2, 1))
})

test('a year and a long history have a column per month, a short history has one per day', () => {
  expect(periodOf('year', 0, NOW, null).buckets.map((b) => b.short)).toHaveLength(12)
  expect(periodOf('all', 0, NOW, new Date(2026, 11, 22, 9)).buckets).toHaveLength(7)
  expect(periodOf('all', 0, NOW, new Date(2026, 5, 15)).buckets.map((b) => b.short)).toEqual(['Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'])
})

test('each run of a period is in exactly one column', () => {
  const month = periodOf('month', 0, NOW, null)
  const runs = [run(new Date(2026, 10, 30, 23, 59)), run(new Date(2026, 11, 1)), run(new Date(2026, 11, 31, 23, 59)), run(new Date(2027, 0, 1))]
  const columns = perBucket(within(runs, month), month)
  expect(columns.map((c) => c.length).filter(Boolean)).toEqual([1, 1])
  expect([columns[0].length, columns[30].length]).toEqual([1, 1])
})

test('groups have the sums of their runs, the most expensive first, then the one with more new tokens', () => {
  const groups = groupBy([
    run(NOW, { roleId: 'a', cost: 0, cachedTokens: 90 }), run(NOW, { roleId: 'b', cost: 0 }), run(NOW, { roleId: 'c' }), run(NOW, { roleId: 'c', cost: 2 })
  ], (r) => r.roleId)
  expect(groups.map((g) => [g.key, g.cost, g.tokens])).toEqual([['c', 3, 200], ['b', 0, 100], ['a', 0, 100]])
})

test('one model has one name in all agents', () => {
  expect(sourceOf({ agentLabel: 'Codex', model: '6.2 Sol' })).toEqual({ provider: 'OpenAI', model: '6.2 Sol' })
  expect(sourceOf({ agentLabel: 'OpenCode', model: 'Anthropic / Claude Sonnet 5.6' })).toEqual({ provider: 'Anthropic', model: 'Sonnet 5.6' })
  expect(sourceOf({ agentLabel: 'Claude Code (work)', model: 'Sonnet 5.6' })).toEqual({ provider: 'Anthropic', model: 'Sonnet 5.6' })
  expect(sourceOf({ agentLabel: 'Command Code', model: 'DeepSeek V4.1 Flash (latest)' })).toEqual({ provider: 'Command Code', model: 'DeepSeek V4.1 Flash (latest)' })
})

test('an axis has round steps and reaches the highest value', () => {
  expect(ticks(39.26)).toEqual([0, 10, 20, 30, 40])
  expect(ticks(0.09)[0]).toBe(0)
  for (const highest of [0.004, 0.09, 1, 7.3, 8_300_000]) expect(ticks(highest).at(-1)).toBeGreaterThanOrEqual(highest)
})

test('the store tells the task and project of each run with usage, and the orchestrator has no task', () => {
  const store = new Store(':memory:')
  const conversationId = store.createConversation(store.addProject('shop', '/shop').id)
  const { id: taskId } = store.addTask({ conversationId, title: 'Fix it', description: '', roleId: 'implementor', criteria: [], gates: ['reviewer'], dependsOn: [], files: [] })
  const start = (task: number | null, roleId: string): number => store.startRun({ conversationId, taskId: task, roleId, agentLabel: 'Claude Code', model: 'Opus 5.6', purpose: 'work' })
  store.addUsage(start(null, 'orchestrator'), { tokens: 10, cachedTokens: 0, outputTokens: 1 })
  store.addCost(start(taskId, 'reviewer'), 'session', 0.5, false)
  start(taskId, 'checks')
  expect(store.usageRuns()).toMatchObject([
    { project: 'shop', roleId: 'orchestrator', taskId: null, assignee: null, tokens: 10, cost: 0 },
    { project: 'shop', roleId: 'reviewer', taskId, task: 'Fix it', seq: 1, assignee: 'implementor', cost: 0.5 }
  ])
  store.close()
})

test('the cost stays after a delete, without the titles, and never moves to a new conversation or project', () => {
  const store = new Store(':memory:')
  let session = 0
  const work = (name: string): { projectId: number; conversationId: number } => {
    const projectId = store.addProject(name, `/${name}`).id, conversationId = store.createConversation(projectId)
    store.updateConversation(conversationId, { title: 'Secret plan' })
    const taskId = store.addTask({ conversationId, title: 'Secret task', description: '', roleId: 'implementor', criteria: [], gates: [], dependsOn: [], files: [] }).id
    for (const [task, roleId] of [[null, 'orchestrator'], [taskId, 'implementor'], [taskId, 'reviewer']] as const)
      store.addCost(store.startRun({ conversationId, taskId: task, roleId, agentLabel: 'Claude Code', model: 'Opus 5.6', purpose: 'work' }), `session ${++session}`, 1, false)
    return { projectId, conversationId }
  }
  const count = (key: 'projectId' | 'conversationId' | 'taskId'): number => new Set(store.usageRuns().map((r) => r[key]).filter((id) => id !== null)).size
  const first = work('shop')
  store.removeConversation(first.conversationId)
  expect(store.usageRuns()).toMatchObject([
    { project: 'shop', projectId: first.projectId, conversation: null, taskId: null, roleId: 'orchestrator', cost: 1 },
    { conversation: null, task: null, seq: 1, assignee: 'implementor', roleId: 'implementor' }, { task: null, roleId: 'reviewer' }
  ])
  expect(JSON.stringify(store.usageRuns())).not.toContain('Secret')
  // The new rows get the ids of the deleted ones.
  expect(work('shop')).toEqual(first)
  expect([count('projectId'), count('conversationId'), count('taskId')]).toEqual([1, 2, 2])
  store.removeProject(first.projectId)
  expect(work('blog')).toEqual(first)
  expect([count('projectId'), count('conversationId'), count('taskId')]).toEqual([2, 3, 3])
  store.removeProject(first.projectId)
  expect([count('projectId'), count('conversationId'), count('taskId')]).toEqual([2, 3, 3])
  expect(store.usageRuns()).toHaveLength(9)
  expect(store.spentSince(new Date(Date.now() - 60_000)).cost).toBe(9)
  store.close()
})
