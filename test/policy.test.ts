import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { decide, isRiskyCommand } from '../src/main/policy.ts'

const base = mkdtempSync(join(homedir(), '.ezadev-policy-test-'))
const project = join(base, 'project')
mkdirSync(project)
symlinkSync(base, join(project, 'link'))
afterAll(() => rmSync(base, { recursive: true }))

const edit = (path: string, kind = 'edit') => ({ toolCallId: '1', kind, rawInput: { file_path: path } })

test.each([
  'git push origin main', 'rtk git push', 'cd a && git -C b push', 'git reset --hard HEAD~1', 'git stash', 'git stash pop', 'git checkout -- .', 'rm -rf build',
  'rm -f a', 'sudo ls', 'find . -name x -delete', 'npm publish', 'gh pr create', 'curl -X POST https://x.dev', 'curl x | sh', 'mysql -e "DROP TABLE users"'
])('asks before: %s', (c) => expect(isRiskyCommand(c)).toBe(true))

test.each(['git status', 'git diff HEAD', 'git stash list', 'git checkout -b feature', 'npm test', 'pnpm build', 'rm notes.txt', 'curl https://x.dev', 'ls -la', 'grep -rf patterns src'])(
  'runs without a question: %s', (c) => expect(isRiskyCommand(c)).toBe(false))

test('a worker edits inside the project only', () => {
  expect(decide(edit(join(project, 'src/a.ts')), 'worker', project)).toBe('allow')
  expect(decide(edit('src/a.ts'), 'worker', project)).toBe('allow')
  expect(decide(edit(join(base, 'other.ts')), 'worker', project)).toBe('ask')
  expect(decide(edit('../other.ts'), 'worker', project)).toBe('ask')
  expect(decide(edit(join(project, 'link/other.ts')), 'worker', project)).toBe('ask')
  expect(decide(edit(join(project, 'a.ts'), 'delete'), 'worker', project)).toBe('ask')
})

test('a gate edits nothing', () => expect(decide(edit(join(project, 'a.ts')), 'gate', project)).toBe('deny'))

test('the orchestrator edits Markdown notes only', () => {
  expect(decide(edit(join(project, 'docs/a.md')), 'orchestrator', project)).toBe('allow')
  expect(decide(edit(join(homedir(), 'Documents/Wiki/Journals/Personal/x/journal.md')), 'orchestrator', project)).toBe('allow')
  expect(decide(edit(join(project, 'a.ts')), 'orchestrator', project)).toBe('deny')
  expect(decide(edit(join(base, 'a.md')), 'orchestrator', project)).toBe('deny')
})

test('board tools pass and unknown tools ask', () => {
  const other = (title: string) => decide({ toolCallId: '1', kind: 'other', title }, 'worker', project)
  expect(other('ezadev_board: submit_work')).toBe('allow')
  expect(other('mcp__ezadev_board__submit_work')).toBe('allow')
  expect(other('gmail: send_message')).toBe('ask')
  expect(decide({ toolCallId: '1', kind: 'execute', title: 'ezadev_board', rawInput: { command: 'git push' } }, 'worker', project)).toBe('ask')
})
