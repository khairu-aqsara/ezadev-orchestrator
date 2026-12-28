import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { type Actor, Board } from '../src/main/board.ts'
import { Store } from '../src/main/db.ts'
import { searchesCode, usesCodeGraph } from '../src/main/guard.ts'
import { Instructions } from '../src/main/instructions.ts'
import { DEFAULT_ROLES } from '../src/main/team.ts'

const shell = (command: string) => ({ tool: 'Bash', input: { command } })

test.each(['cat src/a.ts', 'cd src && grep -rn foo .', 'rtk grep foo src', "sed -n '1,20p' a.py", 'find . -name "*.ts"', 'ls; rg foo'])('%s is a code search', (c) =>
  expect(searchesCode(shell(c))).toBe(true))
test.each(['git log | grep fix', 'npm test 2>&1 | tail -5', 'cat docs/prd.md', "cat > a.ts <<'EOF'\ncat b.ts\nEOF", "sed -i '' s/a/b/ a.ts", 'git status'])('%s is not a code search', (c) =>
  expect(searchesCode(shell(c))).toBe(false))
test('read tools count for code only', () => {
  expect(searchesCode({ tool: 'Read', input: { file_path: '/p/a.ts' } })).toBe(true)
  expect(searchesCode({ tool: 'read', input: { filePath: '/p/docs/prd.md' } })).toBe(false)
  expect(searchesCode({ tool: 'Grep', input: { pattern: 'x' } })).toBe(true)
})

test('a script counts as CodeGraph only when it calls a CodeGraph tool', () => {
  const script = (code: string) => usesCodeGraph({ tool: 'execute', input: { code } })
  expect(script('return await tools.codegraph.codegraph_explore({ query: "Board" })')).toBe(true)
  expect(script('return await search({ query: "codegraph explore" })')).toBe(false)
})

test('only a CodeGraph tool or a query on the command line counts as use', () => {
  for (const tool of ['mcp__codegraph__codegraph_explore', 'codegraph: codegraph_explore', 'codegraph_codegraph_explore']) expect(usesCodeGraph({ tool, input: {} })).toBe(true)
  for (const command of ['rtk codegraph init -y', 'grep -rn codegraph src']) expect(usesCodeGraph({ tool: command, input: { command } })).toBe(false)
})

let dir: string, store: Store, board: Board, conversation: number
const actor = (kind: Actor['kind'], taskId: number | null = null): Actor => ({ conversationId: conversation, roleId: 'r', kind, taskId })
const plan = { tasks: [{ title: 't', role: 'implementor', description: 'd', acceptance_criteria: ['c'], gates: [], depends_on: [], files: [] }] }
const work = { summary: 's', files: [], verification: 'v', open_points: '' }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ezadev-'))
  store = new Store(':memory:')
  for (const r of DEFAULT_ROLES) store.saveRole({ ...r, instructions: '', agentId: 'fake', model: '', effort: '', builtin: true, extra: [], backup: null, stronger: null })
  board = new Board(store, new Instructions('resources/instructions', join(dir, 'instructions')))
  conversation = store.createConversation(store.addProject('p', dir).id)
  store.addMessage(conversation, 'user', 'criterion: c')
  store.saveSettings({ ...store.settings(), codegraph: true })
})
afterEach(() => rmSync(dir, { recursive: true }))

test('a project without an index gets no tasks until the user decided', () => {
  const lead = actor('orchestrator')
  expect(board.call(lead, 'create_tasks', plan).text).toContain('Ask the user whether to create it')
  expect(board.guard(lead, shell('cat a.ts'))).toBeNull()
  expect(board.call(lead, 'skip_index', {}).isError).toBe(false)
  expect(board.call(lead, 'create_tasks', plan).isError).toBe(false)
})

test('with an index, a search, a plan, and a handover wait for CodeGraph', () => {
  mkdirSync(join(dir, '.codegraph'))
  const lead = actor('orchestrator')
  expect(board.call(lead, 'create_tasks', plan).text).toContain('requires CodeGraph')
  expect(board.guard(lead, shell('cat a.ts'))).toContain('codegraph_explore')
  expect(board.guard(lead, shell('codegraph explore "Board"'))).toBeNull()
  expect(board.guard(lead, shell('cat a.ts'))).toBeNull()
  expect(board.call(lead, 'create_tasks', plan).isError).toBe(false)

  const [task] = store.tasks(conversation)
  store.updateTask(task.id, { status: 'in_progress' })
  const worker = actor('worker', task.id)
  expect(board.call(worker, 'submit_work', work).text).toContain('requires CodeGraph')
  board.guard(worker, { tool: 'mcp__codegraph__codegraph_explore', input: {} })
  expect(board.call(worker, 'submit_work', work).isError).toBe(false)
})

test('nothing is refused when CodeGraph is off', () => {
  mkdirSync(join(dir, '.codegraph'))
  store.saveSettings({ ...store.settings(), codegraph: false })
  expect(board.guard(actor('worker'), shell('cat a.ts'))).toBeNull()
  expect(board.call(actor('orchestrator'), 'create_tasks', plan).isError).toBe(false)
})
