import { Instructions } from '../src/main/instructions.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Board } from '../src/main/board.ts'
import { Changes, changesText } from '../src/main/changes.ts'
import { Store } from '../src/main/db.ts'
import { BoardServer } from '../src/main/mcp.ts'

// Each test starts git dozens of times, and a slow Windows computer on GitHub needs more than the usual 5 seconds for that.
vi.setConfig({ testTimeout: 30_000 })

let root: string, dir: string, store: Store, changes: Changes, conversation: number
const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
const write = (path: string, text: string): void => writeFileSync(join(dir, path), text)
const addTask = (...files: string[]): number =>
  store.addTask({ conversationId: conversation, title: 't', description: '', roleId: 'implementor', criteria: [], gates: [], dependsOn: [], files }).id
async function begin(taskId: number | null): Promise<number> {
  const run = store.startRun({ conversationId: conversation, taskId, roleId: 'r', agentLabel: 'a', model: '', purpose: 'work' })
  await changes.begin(run, conversation)
  return run
}
async function end(run: number): Promise<void> {
  await changes.end(run)
  store.endRun(run, 'finished')
}
const paths = async (taskId: number | null) => (await changes.list(conversation, taskId)).files.map((f) => f.path)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ezadev-')))
  dir = join(root, 'project')
  mkdirSync(dir)
  store = new Store(':memory:')
  conversation = store.createConversation(store.addProject('p', dir).id)
  changes = new Changes(join(root, 'snapshots'), store, process.env)
})
afterEach(() => rmSync(root, { recursive: true }))

const repo = (): void => {
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'T'); git('config', 'user.email', 't@example.com')
  write('.gitignore', 'secret.txt\nkept.log\n'); write('old.txt', 'one\ntwo\n'); write('mine.txt', 'mine\n'); write('kept.log', 'a\n')
  git('add', '.'); git('add', '-f', 'kept.log'); git('commit', '-qm', 'first')
}

test('a run shows its own changes and leaves the repository of the user alone', async () => {
  repo()
  write('mine.txt', 'my edit\n'); write('staged.txt', 's\n'); git('add', 'staged.txt')
  const before = git('status', '--porcelain')
  const task = addTask()
  const run = await begin(task)
  write('old.txt', 'one\n2\n'); write('new file.txt', 'x\n'); write('secret.txt', 'k\n'); write('kept.log', 'b\n'); rmSync(join(dir, 'staged.txt'))
  await end(run)
  const { branch, files } = await changes.list(conversation, null)
  expect(branch).toBe('main')
  expect(files.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([
    ['kept.log', 'modified', 1, 1], ['new file.txt', 'added', 1, 0], ['old.txt', 'modified', 1, 1], ['staged.txt', 'deleted', 0, 1]
  ])
  expect(files[2].patch).toBe('@@ -1,2 +1,2 @@\n one\n-two\n+2\n')
  expect(before).toContain('A  staged.txt')
  expect(git('diff', '--cached', '--name-only')).toBe('staged.txt')
})

test('a very large file is not copied, and the other changes still show', async () => {
  const large = process.platform === 'win32' ? 'dump [1].json' : 'dump [1]*.json', size = 60 * 1024 * 1024
  write(large, ''); truncateSync(join(dir, large), size); write('log.txt', 'a\n'); write('dump 1.json', 'a\n')
  const run = await begin(null)
  write('dump 1.json', 'b\n'); write('new.txt', 'x\n'); truncateSync(join(dir, 'log.txt'), size)
  await end(run)
  expect(await paths(null)).toEqual(['dump 1.json', 'new.txt'])
  const stored = execFileSync('git', ['--git-dir', join(root, 'snapshots', `${store.projectOf(conversation).id}.git`), 'cat-file', '--batch-all-objects', '--batch-check=%(objectsize)'], { encoding: 'utf8' })
  expect(Math.max(...stored.trim().split('\n').map(Number))).toBeLessThan(size)
})

test('tasks that run together get only their own files', async () => {
  const one = addTask('a.txt'), two = addTask('b.txt')
  const r1 = await begin(one), r2 = await begin(two)
  write('a.txt', '1\n'); write('b.txt', '2\n')
  expect(await paths(one)).toEqual(['a.txt'])
  await end(r1); await end(r2)
  expect(await paths(one)).toEqual(['a.txt'])
  expect(await paths(two)).toEqual(['b.txt'])
  expect(await paths(null)).toEqual(['a.txt', 'b.txt'])
})

test('a finished task keeps its result when a later task changes the same file', async () => {
  const one = addTask('a.txt'), two = addTask('a.txt')
  const r1 = await begin(one); write('a.txt', '1\n'); await end(r1)
  write('user.txt', 'by hand\n')
  const r2 = await begin(two); write('a.txt', '1\n2\n'); await end(r2)
  expect((await changes.list(conversation, one)).files[0].patch).toContain('+1\n')
  expect((await changes.list(conversation, one)).files[0].added).toBe(1)
  const all = (await changes.list(conversation, null)).files
  expect(all.map((f) => [f.path, f.added, f.taskId])).toEqual([['a.txt', 2, two]])
})

test('a commit takes only the chosen files', async () => {
  repo()
  write('old.txt', 'edited before\n'); write('mine.txt', 'staged edit\n'); git('add', 'mine.txt')
  const run = await begin(addTask())
  write('old.txt', 'edited before\nand by the agent\n'); write('[new].txt', 'x\n'); write('later.txt', 'x\n')
  await end(run)
  let { files } = await changes.list(conversation, null)
  expect(files.filter((f) => f.mixed).map((f) => f.path)).toEqual(['old.txt'])
  await changes.commit(conversation, ['[new].txt', 'old.txt'], '-- add it')
  expect(git('log', '-1', '--format=%s')).toBe('-- add it')
  expect(git('show', '--name-only', '--format=').split('\n').sort()).toEqual(['[new].txt', 'old.txt'])
  expect(git('diff', '--cached', '--name-only')).toBe('mine.txt')
  ;({ files } = await changes.list(conversation, null))
  expect(files.filter((f) => f.committed).map((f) => f.path).sort()).toEqual(['[new].txt', 'old.txt'])
  expect(files.some((f) => f.mixed)).toBe(false)
})

test('the text for a commit message holds only the chosen files, and leaves the index alone', async () => {
  write('[new].txt', 'born\n'); git('init', '-q', '-b', 'main')
  expect((await changes.commitPreview(conversation, ['[new].txt'])).diff).toContain('+born')
  rmSync(join(dir, '[new].txt')); repo()
  write('mine.txt', 'staged edit\n'); git('add', 'mine.txt'); write('old.txt', 'one\n2\n'); write('[new].txt', 'x\n'); rmSync(join(dir, 'kept.log'))
  const before = git('status', '--porcelain')
  const { diff, subjects } = await changes.commitPreview(conversation, ['[new].txt', 'old.txt', 'kept.log'])
  expect(diff).toContain('-two\n+2'); expect(diff).toContain('+x'); expect(diff).toContain('deleted file')
  expect(diff).not.toContain('mine.txt')
  expect(subjects).toBe('first')
  expect(git('status', '--porcelain')).toBe(before)
})

test('a new branch keeps the open changes, and a push sends it to the remote branch of the same name', async () => {
  repo()
  await expect(changes.push(conversation)).rejects.toThrow('no remote')
  execFileSync('git', ['init', '-q', '--bare', join(root, 'remote.git')])
  git('remote', 'add', 'origin', join(root, 'remote.git'))
  // With this setting, a plain push of git would send the new branch to main.
  git('config', 'push.default', 'upstream'); git('config', 'branch.autoSetupMerge', 'always')
  expect((await changes.info(dir))!.push).toEqual({ remote: 'origin', commits: 1 })
  expect(await changes.push(conversation)).toBe('origin/main')
  const main = git('rev-parse', 'main')

  write('old.txt', 'open edit\n')
  await changes.createBranch(conversation, 'fix/login')
  expect(readFileSync(join(dir, 'old.txt'), 'utf8')).toBe('open edit\n')
  expect(await changes.info(dir)).toMatchObject({ branch: 'fix/login', push: { remote: 'origin', commits: 0 } })
  await expect(changes.createBranch(conversation, 'main')).rejects.toThrow('already exists')
  await expect(changes.createBranch(conversation, 'a b')).rejects.toThrow('not a valid branch name')

  await changes.commit(conversation, ['old.txt'], 'edit')
  expect((await changes.info(dir))!.push).toEqual({ remote: 'origin', commits: 1 })
  expect(await changes.push(conversation)).toBe('origin/fix/login')
  expect(git('ls-remote', 'origin', 'refs/heads/main')).toContain(main)
  expect(await changes.info(dir)).toMatchObject({ upstream: { name: 'origin/fix/login', ahead: 0 }, push: { commits: 0 } })

  git('commit', '-q', '--amend', '-m', 'other')
  await expect(changes.push(conversation)).rejects.toThrow('rejected')
})

test('a switch of the branch loses no change and waits for the agents', async () => {
  repo(); git('branch', 'fix/login'); git('switch', '-qc', 'other'); write('old.txt', 'other\n'); write('secret.txt', 'theirs\n')
  git('add', '-f', '.'); git('commit', '-qm', 'second', '--date=2030-01-01T00:00:00Z'); git('switch', '-q', 'main')
  const project = store.projectOf(conversation).id
  expect((await changes.branches(project)).sort()).toEqual(['fix/login', 'main', 'other'])

  write('old.txt', 'open edit\n')
  await expect(changes.switchBranch(conversation, 'other')).rejects.toThrow('would be overwritten')
  await changes.switchBranch(conversation, 'fix/login')
  expect(git('branch', '--show-current')).toBe('fix/login')
  expect(readFileSync(join(dir, 'old.txt'), 'utf8')).toBe('open edit\n')

  git('checkout', '-q', 'old.txt'); write('secret.txt', 'mine\n')
  await expect(changes.switchBranch(conversation, 'other')).rejects.toThrow('would be overwritten')
  expect(readFileSync(join(dir, 'secret.txt'), 'utf8')).toBe('mine\n')
  rmSync(join(dir, 'secret.txt'))

  // Also an agent of another conversation, because all share the folder.
  const run = store.startRun({ conversationId: store.createConversation(project), taskId: null, roleId: 'r', agentLabel: 'a', model: '', purpose: 'plan' })
  await expect(changes.switchBranch(conversation, 'other')).rejects.toThrow('Agents work in this project')
  store.endRun(run, 'finished')
  await changes.switchBranch(conversation, 'other')
  expect(git('branch', '--show-current')).toBe('other')
})

test('a run that a quit cut off still shows its changes', async () => {
  const task = addTask('a.txt')
  await begin(task)
  write('a.txt', '1\n')
  store.recoverInterrupted()
  await changes.recover()
  expect(store.openChanges()).toEqual([])
  expect(await paths(task)).toEqual(['a.txt'])
  expect((await changes.list(conversation, null)).branch).toBeNull()
})

test('snapshots continue after the repository of the user lost objects', async () => {
  repo()
  write('old.txt', 'staged once\n'); git('add', 'old.txt')
  const one = await begin(addTask()); await end(one)
  git('reset', '-q', '--hard'); git('prune', '--expire=now')
  const two = await begin(addTask())
  write('old.txt', 'by the agent\n')
  await end(two)
  expect(store.openChanges()).toEqual([])
  expect(await paths(null)).toEqual(['old.txt'])
})

test('a gate gets the recorded changes of a task over MCP', async () => {
  repo()
  const id = addTask('old.txt', 'new.txt')
  const work = await begin(id)
  write('old.txt', 'one\n2\n'); write('new.txt', 'x\n')
  await end(work)
  await begin(id) // The run of the gate itself.
  const server = new BoardServer(new Board(store, new Instructions('resources/instructions', join(dir, 'instructions'))), changes, () => {})
  await server.listen()
  const { url } = server.register({ conversationId: conversation, roleId: 'reviewer', kind: 'gate', taskId: id }, async () => true)
  const call = async (args: object) => {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_changes', arguments: args } })
    })
    return ((await response.json()) as any).result
  }
  try {
    expect((await call({ task: 'T1' })).content[0].text).toBe(
      '2 changed files\n\nnew.txt (added, +1 -0)\n@@ -0,0 +1 @@\n+x\n\n\nold.txt (modified, +1 -1)\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n')
    expect((await call({ task: 'T1', files: ['new.txt'] })).content[0].text).not.toContain('old.txt')
    expect(await call({ task: 'T9' })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('There is no task T9') }] })
  } finally {
    server.close()
  }
})

test('a diff that does not fit is named and can be asked for alone', () => {
  const file = (path: string, size: number) => ({ path, status: 'modified' as const, added: 1, removed: 0, binary: false, patch: 'x'.repeat(size), taskId: 1, committed: false, mixed: false })
  const files = [file('a.ts', 30_000), file('b.ts', 30_000)]
  expect(changesText(files)).toContain('b.ts (modified, +1 -0)\nLeft out')
  expect(changesText(files, ['b.ts'])).toContain('x'.repeat(30_000))
})

const read = (path: string): string => readFileSync(join(dir, path), 'utf8')

test('undo restores changed, new, and deleted files, and keeps earlier edits and the index of the user', async () => {
  repo()
  write('old.txt', 'my edit\n'); write('staged.txt', 's\n'); git('add', 'staged.txt')
  const id = addTask()
  const run = await begin(id)
  write('old.txt', 'agent\n'); rmSync(join(dir, 'mine.txt')); mkdirSync(join(dir, 'new/deep'), { recursive: true }); write('new/deep/[a].txt', 'x\n')
  await end(run)
  write('other.txt', 'mine, later\n')
  expect((await changes.undo(id)).sort()).toEqual(['mine.txt', 'new/deep/[a].txt', 'old.txt'])
  expect([read('old.txt'), read('mine.txt'), read('other.txt'), existsSync(join(dir, 'new'))]).toEqual(['my edit\n', 'mine\n', 'mine, later\n', false])
  expect(git('diff', '--cached', '--name-only')).toBe('staged.txt')
})

test('undo refuses to drop later work, and works in reverse order', async () => {
  write('a.txt', '0\n')
  const one = addTask('a.txt'), two = addTask('a.txt')
  const r1 = await begin(one); write('a.txt', '1\n'); write('b.txt', '1\n'); await end(r1)
  const r2 = await begin(two); write('a.txt', '2\n'); await end(r2)
  await expect(changes.undo(one)).rejects.toThrow('a.txt (T2)')
  expect([read('a.txt'), read('b.txt')]).toEqual(['2\n', '1\n'])
  await changes.undo(two)
  store.updateTask(two, { undone: true })
  await changes.undo(one)
  expect([read('a.txt'), existsSync(join(dir, 'b.txt'))]).toEqual(['0\n', false])
})

test('undo refuses when the user edited a file between two runs of the task', async () => {
  const id = addTask('a.txt')
  const r1 = await begin(id); write('a.txt', '1\n'); await end(r1)
  write('a.txt', '1\nby hand\n')
  const r2 = await begin(id); write('a.txt', '1\nby hand\n2\n'); await end(r2)
  await expect(changes.undo(id)).rejects.toThrow('edited by hand')
  expect(read('a.txt')).toContain('by hand')
})

test('undo changes nothing when the old content is gone', async () => {
  repo()
  write('old.txt', 'staged once\n'); git('add', 'old.txt')
  const id = addTask()
  const run = await begin(id); write('old.txt', 'agent\n'); write('new.txt', 'x\n'); await end(run)
  git('reset', '-q'); git('prune', '--expire=now')
  await expect(changes.undo(id)).rejects.toThrow()
  expect([read('old.txt'), read('new.txt')]).toEqual(['agent\n', 'x\n'])
})

test('git info shows the branch, its distance to the remote, the uncommitted files, and the latest commits', async () => {
  expect(await changes.info(dir)).toBeNull()
  git('init', '-q', '-b', 'main')
  expect(await changes.info(dir)).toEqual({ branch: 'main', head: null, upstream: null, push: null, files: [], commits: [] })
  repo()
  git('clone', '-q', '--bare', '.', join(root, 'remote.git')); git('remote', 'add', 'origin', join(root, 'remote.git'))
  git('fetch', '-q'); git('branch', '-q', '-u', 'origin/main')
  write('second.txt', 's\n'); git('add', 'second.txt'); git('commit', '-qm', 'second')
  write('a new file.txt', 'x\n'); write('staged.txt', 's\n'); git('add', 'staged.txt'); write('old.txt', 'other\n'); rmSync(join(dir, 'mine.txt'))
  const info = (await changes.info(dir))!
  expect(info).toMatchObject({ branch: 'main', head: git('rev-parse', 'HEAD').slice(0, 7), upstream: { name: 'origin/main', ahead: 1, behind: 0 } })
  expect(Object.fromEntries(info.files.map((f) => [f.path, f.status])))
    .toEqual({ 'a new file.txt': 'added', 'staged.txt': 'added', 'old.txt': 'modified', 'mine.txt': 'deleted' })
  expect(info.commits.map((c) => c.subject)).toEqual(['second', 'first'])
  git('checkout', '-q', '--detach')
  expect((await changes.info(dir))!.branch).toBeNull()
})
