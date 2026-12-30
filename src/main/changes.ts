import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isCovered } from '../shared/scope.ts'
import type { ChangeSet, FileChange, GitInfo } from '../shared/types.ts'
import type { RunChanges, Store } from './db.ts'

/** Folders that a project without a .gitignore would otherwise add to each snapshot. */
const EXCLUDED = 'node_modules/\n.venv/\n__pycache__/\n.DS_Store\n'
/** A snapshot copies each new file. A log or a database dump of some gigabytes would hold up the agent for minutes. */
const MAX_FILE = 50 * 1024 * 1024
const isLarge = (path: string): boolean => (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE
const MAX_PATCH = 400_000
/** Agents cut off or refuse longer tool results. */
const MAX_REPORT = 40_000

/** The changes as text for an agent. A diff that does not fit is named, so that the agent can ask for that file. */
export function changesText(files: FileChange[], wanted: string[] = []): string {
  const shown = wanted.length ? files.filter((f) => isCovered(f.path, wanted)) : files
  if (!shown.length) return wanted.length ? 'The task did not change these files.' : 'The app recorded no changed files for this task.'
  let room = MAX_REPORT
  const parts = shown.map((f) => {
    const title = `${f.path} (${f.status}, +${f.added} -${f.removed})`
    if (f.binary) return `${title}\nBinary file.`
    if (f.patch === null) return `${title}\nThe diff is too large to show. Read the file.`
    if (f.patch.length > room) {
      if (shown.length > 1) return `${title}\nLeft out to save room. Call get_changes with this file only.`
      return `${title}\n${f.patch.slice(0, room)}\nThe rest is cut off. Read the file.`
    }
    room -= f.patch.length
    return `${title}\n${f.patch}`
  })
  return `${shown.length} changed ${shown.length === 1 ? 'file' : 'files'}\n\n${parts.join('\n\n')}`
}

/**
 * Shows what agents changed. Each run gets a snapshot of the project before and after it. The snapshots are git trees in a
 * store of the app, so the user's own repository, index, and stash stay as they are, and a project needs no repository.
 */
export class Changes {
  private dir: string
  private store: Store
  private env: NodeJS.ProcessEnv
  /** Snapshots of a project share one index, so they run one after another. */
  private queues = new Map<number, Promise<unknown>>()
  /** Runs that ended before their first snapshot was ready. */
  private skipped = new Set<number>()

  constructor(dir: string, store: Store, env: NodeJS.ProcessEnv) {
    this.dir = dir
    this.store = store
    this.env = { ...Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_'))), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  }

  private git(cwd: string, args: string[], input?: string): Promise<string> {
    return this.run(cwd, ['--literal-pathspecs', ...args], input)
  }

  private run(cwd: string, args: string[], input?: string, env = this.env): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile('git', args, { cwd, env, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) =>
        error ? reject(new Error((stderr || stdout).trim() || error.message)) : resolve(stdout))
      child.stdin?.on('error', () => {}) // Git can stop before it reads everything.
      child.stdin?.end(input)
    })
  }

  private storeDir(projectId: number): string {
    return join(this.dir, `${projectId}.git`)
  }

  private snapshots(project: { id: number; path: string }, args: string[], input?: string): Promise<string> {
    return this.git(project.path, [`--git-dir=${this.storeDir(project.id)}`, '--work-tree=.', ...args], input)
  }

  private queue<T>(projectId: number, job: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(projectId) ?? Promise.resolve()).catch(() => {}).then(job)
    this.queues.set(projectId, next)
    return next
  }

  private snapshot(project: { id: number; path: string }): Promise<string> {
    return this.queue(project.id, () => this.takeSnapshot(project))
  }

  private async takeSnapshot(project: { id: number; path: string }): Promise<string> {
    const dir = this.storeDir(project.id)
    if (!existsSync(join(dir, 'HEAD'))) {
      mkdirSync(this.dir, { recursive: true })
      await this.git(project.path, ['init', '-q', '--bare', dir])
      // No commit points to the snapshots, so a cleanup would delete them.
      await this.git(project.path, [`--git-dir=${dir}`, 'config', 'gc.auto', '0'])
      mkdirSync(join(dir, 'info'), { recursive: true })
      writeFileSync(join(dir, 'info/exclude'), EXCLUDED)
      await this.reuseRepository(project.path, dir).catch(() => {})
    }
    await this.addAll(project)
    // A repository can track files that its .gitignore names.
    const forced = await this.git(project.path, ['ls-files', '-z', '-ci', '--exclude-standard']).catch(() => '')
    const present = forced.split('\0').filter((f) => f && existsSync(join(project.path, f)) && !isLarge(join(project.path, f)))
    if (present.length) await this.snapshots(project, ['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], present.join('\0'))
    const tree = await this.snapshots(project, ['write-tree']).catch(async () => {
      // A cleanup of the user's repository can delete objects that the index names. A new index stores the files again.
      rmSync(join(dir, 'index'), { force: true })
      await this.addAll(project)
      return this.snapshots(project, ['write-tree'])
    })
    return tree.trim()
  }

  private async addAll(project: { id: number; path: string }): Promise<void> {
    const open = await this.snapshots(project, ['ls-files', '-z', '-o', '-m', '--exclude-standard']).catch(() => '')
    const large = [...new Set(open.split('\0'))].filter((f) => f && isLarge(join(project.path, f)))
    // One unreadable file must not hide all other changes.
    await this.run(project.path, [
      `--git-dir=${this.storeDir(project.id)}`, '--work-tree=.', '-c', 'advice.addEmbeddedRepo=false', 'add', '-A', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'
    ], ['.', ...large.map((f) => `:(exclude,literal)${f}`)].join('\0')).catch(() => {})
  }

  /** Starts from the files that the user's repository already has. Without it, the first snapshot of a large project takes minutes. */
  private async reuseRepository(path: string, dir: string): Promise<void> {
    const [prefix, format, objects, index] = (await this.git(path, [
      'rev-parse', '--show-prefix', '--show-object-format', '--git-path', 'objects', '--git-path', 'index'
    ])).split('\n')
    // The index of a parent folder has other paths.
    if (prefix || format !== 'sha1') return
    writeFileSync(join(dir, 'objects/info/alternates'), resolve(path, objects) + '\n')
    copyFileSync(resolve(path, index), join(dir, 'index'))
  }

  /** Call it before the agent can change something. A failure must not stop the work, only the record of it. */
  async begin(runId: number, conversationId: number): Promise<void> {
    try {
      const project = this.store.projectOf(conversationId)
      const [base, head] = await Promise.all([
        this.snapshot(project), this.git(project.path, ['rev-parse', '--verify', '-q', 'HEAD']).then((s) => s.trim(), () => null)
      ])
      if (!this.skipped.delete(runId)) this.store.beginChanges(runId, base, head)
    } catch (e) {
      console.error('No snapshot before the run:', (e as Error).message)
    }
  }

  /** Returns the files that changed during the run. */
  async end(runId: number): Promise<string[]> {
    const row = this.store.openChanges().find((r) => r.runId === runId)
    if (!row) {
      this.skipped.add(runId)
      return []
    }
    try {
      const project = this.store.projectOf(row.conversationId)
      const end = await this.snapshot(project)
      const paths = await this.changedPaths(project, runId, row.base, end)
      this.store.endChanges(runId, end, paths)
      return paths
    } catch (e) {
      console.error('No snapshot after the run:', (e as Error).message)
      return []
    }
  }

  /** Runs that a quit cut off. */
  async recover(): Promise<void> {
    for (const row of this.store.openChanges()) await this.end(row.runId)
  }

  removeProject(projectId: number): void {
    rmSync(this.storeDir(projectId), { recursive: true, force: true })
  }

  /** What changed during a run, without the files of tasks that ran next to it. */
  private async changedPaths(project: { id: number; path: string }, runId: number, base: string, end: string): Promise<string[]> {
    const all = (await this.snapshots(project, ['diff', '--name-only', '--no-renames', '-z', base, end])).split('\0').filter(Boolean)
    const { own, others } = this.store.filesAround(runId)
    return all.filter((p) => isCovered(p, own) || !isCovered(p, others))
  }

  /** The changes of one task, or of the whole request when there is no task id. */
  async list(conversationId: number, taskId: number | null): Promise<ChangeSet> {
    const project = this.store.projectOf(conversationId)
    const branch = await this.git(project.path, ['symbolic-ref', '--short', '-q', 'HEAD'])
      .catch(() => this.git(project.path, ['rev-parse', '--short', 'HEAD'])).then((s) => s.trim(), () => null)
    const rows = this.store.changes(conversationId).filter((r) => taskId === null || r.taskId === taskId)
    if (!rows.length) return { branch, files: [] }

    // A finished task keeps its own result. The request shows the files as they are now, because the user commits those.
    const live = taskId === null || rows.some((r) => !r.end)
    const end = live ? await this.snapshot(project) : rows.at(-1)!.end!
    const first = new Map<string, { base: string; head: string | null; taskId: number | null }>()
    for (const r of rows)
      for (const path of r.end ? r.paths : await this.changedPaths(project, r.runId, r.base, end)) {
        const known = first.get(path)
        if (known) known.taskId = r.taskId ?? known.taskId
        else first.set(path, { base: r.base, head: r.head, taskId: r.taskId })
      }
    const paths = [...first.keys()]
    if (!paths.length) return { branch, files: [] }

    const files: FileChange[] = []
    for (const base of new Set([...first.values()].map((f) => f.base))) {
      const group = paths.filter((p) => first.get(p)!.base === base)
      files.push(...(await this.diff(project, base, end, group)).map((f) => ({ ...f, taskId: first.get(f.path)!.taskId, committed: false, mixed: false })))
    }

    const mine = await this.blobs(['--git-dir=' + this.storeDir(project.id)], project.path, end, paths)
    const now = branch ? await this.blobs([], project.path, 'HEAD', paths) : null
    for (const f of now ? files : []) {
      f.committed = now!.get(f.path) === mine.get(f.path)
      const { base, head } = first.get(f.path)!
      const [before, inHead] = await Promise.all([
        this.blobs(['--git-dir=' + this.storeDir(project.id)], project.path, base, [f.path]),
        head ? this.blobs([], project.path, head, [f.path]) : new Map<string, string>()
      ])
      f.mixed = !f.committed && before.get(f.path) !== inHead.get(f.path) && now!.get(f.path) === inHead.get(f.path)
    }
    return { branch, files: files.sort((a, b) => a.path.localeCompare(b.path)) }
  }

  private async diff(project: { id: number; path: string }, base: string, end: string, paths: string[]) {
    const options = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
    const [stat, patch] = await Promise.all([
      this.snapshots(project, ['diff', ...options, '--numstat', '-z', base, end, '--', ...paths]),
      this.snapshots(project, ['diff', ...options, '-p', base, end, '--', ...paths])
    ])
    // Both lists have the same order. A content line never starts with "diff", because it has a marker in front.
    const patches = patch.split(/^(?=diff --git )/m).filter(Boolean)
    return stat.split('\0').filter(Boolean).map((line, i) => {
      const [added, removed, ...name] = line.split('\t')
      const text = patches[i] ?? ''
      const at = text.search(/^@@ /m)
      const header = at < 0 ? text : text.slice(0, at)
      const status = /^new file mode/m.test(header) ? 'added' : /^deleted file mode/m.test(header) ? 'deleted' : 'modified'
      return {
        path: name.join('\t'), status: status as FileChange['status'], binary: added === '-', added: Number(added) || 0, removed: Number(removed) || 0,
        patch: at < 0 ? '' : text.length > MAX_PATCH ? null : text.slice(at)
      }
    })
  }

  private async blobs(options: string[], cwd: string, tree: string, paths: string[]): Promise<Map<string, string>> {
    return this.entries(options, cwd, tree, paths).catch(() => new Map())
  }

  private async entries(options: string[], cwd: string, tree: string, paths: string[]): Promise<Map<string, string>> {
    const out = await this.git(cwd, [...options, 'ls-tree', '-z', tree, '--', ...paths])
    return new Map(out.split('\0').filter(Boolean).map((line) => {
      const [info, path] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)]
      return [path, info] // Mode, type, and hash. A change of the mode is a change too.
    }))
  }

  /**
   * Puts the files of a task back as they were before it, and returns them. It refuses when a file holds later work,
   * because that work would be lost.
   */
  async undo(taskId: number): Promise<string[]> {
    const { conversationId } = this.store.task(taskId)!
    const project = this.store.projectOf(conversationId)
    const rows = this.store.changes(conversationId).filter((r) => r.taskId === taskId)
    if (rows.some((r) => !r.end)) throw new Error('The record of this task is not complete, so the app cannot undo it.')
    const paths = [...new Set(rows.flatMap((r) => r.paths))]
    if (!paths.length) throw new Error('This task has not changed any files.')

    return this.queue(project.id, async () => {
      const now = await this.takeSnapshot(project)
      const trees = new Map<string, Map<string, string>>()
      // A tree that cannot be read must stop the undo. Without its entries, each file would look new and be deleted.
      for (const tree of new Set([now, ...rows.flatMap((r) => [r.base, r.end!])]))
        trees.set(tree, await this.entries(['--git-dir=' + this.storeDir(project.id)], project.path, tree, paths))
      const at = (tree: string, path: string): string | undefined => trees.get(tree)!.get(path)

      const first = new Map<string, RunChanges>()
      const changedLater = paths.filter((path) => {
        const own = rows.filter((r) => r.paths.includes(path))
        first.set(path, own[0])
        // Nobody else touched the file between the runs of the task, and nobody did since.
        return own.some((r, i) => at(r.end!, path) !== at(own[i + 1]?.base ?? now, path))
      })
      if (changedLater.length) {
        const list = changedLater.map((path) => `${path} (${this.store.laterTasks(first.get(path)!.runId, path).join(', ') || 'edited by hand or by a command'})`)
        throw new Error(`Nothing was undone, because these files changed again after this task: ${list.join(', ')}. Undo the later task first, or change the files by hand.`)
      }

      const before = (path: string): string | undefined => at(first.get(path)!.base, path)
      const present = paths.filter((path) => / blob /.test(before(path) ?? ''))
      const added = paths.filter((path) => !present.includes(path))
      if (added.some((path) => / commit /.test(before(path) ?? at(now, path) ?? ''))) throw new Error('This task changed a nested repository, so the app cannot undo it.')
      if (present.length) {
        const found = await this.snapshots(project, ['cat-file', '--batch-check'], present.map((path) => before(path)!.split(' ')[2]).join('\n') + '\n')
        if (/ missing$/m.test(found)) throw new Error('A cleanup of the repository removed the old content, so the app cannot undo this task.')
      }
      try {
        for (const path of added) this.remove(project.path, path)
        for (const base of new Set(present.map((path) => first.get(path)!.base)))
          await this.checkout(project, base, present.filter((path) => first.get(path)!.base === base))
      } catch (e) {
        await this.checkout(project, now, paths.filter((path) => / blob /.test(at(now, path) ?? ''))).catch(() => {})
        throw e
      }
      return paths
    })
  }

  private async checkout(project: { id: number; path: string }, tree: string, paths: string[]): Promise<void> {
    // A global hook of the user must not run for a store of the app.
    if (paths.length) await this.snapshots(project, ['-c', 'core.hooksPath=/dev/null', 'checkout', '-q', tree, '--pathspec-from-file=-', '--pathspec-file-nul'], paths.join('\0'))
  }

  /** Deletes a file and the folders that are empty without it. */
  private remove(root: string, path: string): void {
    rmSync(join(root, path), { force: true })
    try {
      for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) rmdirSync(join(root, folder))
    } catch {
      // The folder still has other files.
    }
  }

  /** What the user would see with git status and git log. Null when the folder is not in a repository. */
  async info(path: string): Promise<GitInfo | null> {
    const status = await this.git(path, ['status', '--porcelain=v2', '--branch', '--no-renames', '-z'])
      .catch((e: Error) => { if (/not a git repository/i.test(e.message)) return null; throw e })
    if (status === null) return null
    const lines = status.split('\0').filter(Boolean)
    const header = (name: string): string | undefined => lines.find((l) => l.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length)
    const [branch, oid, upstream, counts] = ['head', 'oid', 'upstream', 'ab'].map(header)
    const [ahead, behind] = (counts ?? '').split(' ').map((n) => Math.abs(Number(n)))
    const born = oid !== undefined && oid !== '(initial)'
    const log = born ? await this.git(path, ['log', '-5', '-z', '--no-show-signature', '--format=%h%x09%cI%x09%s']) : ''
    const named = branch === '(detached)' ? null : branch ?? null
    const remote = named && born ? await this.pushRemote(path, named) : null
    return {
      branch: named, head: born ? oid.slice(0, 7) : null,
      // The counts are missing when the remote branch is gone.
      upstream: upstream && counts ? { name: upstream, ahead, behind } : null,
      // Not the counts above, because a new branch follows no remote branch yet.
      push: remote ? { remote, commits: Number(await this.git(path, ['rev-list', '--count', 'HEAD', '--not', `--remotes=${remote}`])) } : null,
      files: lines.filter((l) => !l.startsWith('#')).map((l) => {
        if (l[0] === '?') return { path: l.slice(2), status: 'added' }
        const fields = l.split(' ')
        const [staged, unstaged] = fields[1]
        return {
          path: fields.slice(l[0] === 'u' ? 10 : 8).join(' '),
          status: l[0] === 'u' ? 'conflict' : unstaged === 'D' || (staged === 'D' && unstaged === '.') ? 'deleted' : staged === 'A' ? 'added' : 'modified'
        }
      }),
      commits: log.split('\0').filter(Boolean).map((l) => {
        const [hash, date, ...subject] = l.split('\t')
        return { hash, date, subject: subject.join('\t') }
      })
    }
  }

  /** The remote that git itself would push the branch to. Null when git would not know one either. */
  private async pushRemote(path: string, branch: string): Promise<string | null> {
    const chosen = (await this.git(path, ['for-each-ref', '--format=%(push:remotename)', `refs/heads/${branch}`])).trim()
    const all = (await this.git(path, ['remote'])).split('\n').filter(Boolean)
    return all.find((r) => r === chosen) ?? all.find((r) => r === 'origin') ?? (all.length === 1 ? all[0] : null)
  }

  /** Pushes to the branch with the same name, never by force. Returns the name of the remote branch. */
  async push(conversationId: number): Promise<string> {
    const { path } = this.store.projectOf(conversationId)
    const info = await this.info(path)
    if (!info?.branch) throw new Error('No branch is checked out, so there is nothing to push.')
    if (!info.push) throw new Error('This repository has no remote to push to. Add one with "git remote add origin" and the address.')
    // The branch keeps the remote branch that it follows already.
    await this.git(path, ['push', '-q', ...(info.upstream ? [] : ['-u']), info.push.remote, `HEAD:refs/heads/${info.branch}`])
    return `${info.push.remote}/${info.branch}`
  }

  /** Starts a branch at the current commit and switches to it. Uncommitted changes stay in the files. */
  async createBranch(conversationId: number, name: string): Promise<void> {
    await this.git(this.store.projectOf(conversationId).path, ['switch', '-q', '--no-track', '-c', name])
  }

  /** The branches on this computer, the one with the latest commit first. */
  async branches(projectId: number): Promise<string[]> {
    const { path } = this.store.projects().find((p) => p.id === projectId)!
    return (await this.git(path, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:lstrip=2)', 'refs/heads'])).split('\n').filter(Boolean)
  }

  /** Git refuses when the other branch would overwrite an uncommitted change. */
  async switchBranch(conversationId: number, name: string): Promise<void> {
    const { id, path } = this.store.projectOf(conversationId)
    // In the queue, so that no snapshot sees half of the files.
    await this.queue(id, async () => {
      const busy = this.store.projects().find((p) => p.id === id)!.conversations.some((c) => this.store.activeRuns(c.id).length > 0)
      if (busy) throw new Error('Agents work in this project now, and a switch would change the files under them. Pause the work or wait until they finish.')
      await this.git(path, ['switch', '-q', '--no-guess', '--no-overwrite-ignore', name])
    })
  }

  private async committable(path: string, paths: string[]): Promise<string[]> {
    const tracked = new Set((await this.git(path, ['ls-files', '-z', '--', ...paths])).split('\0'))
    const known = paths.filter((p) => tracked.has(p) || existsSync(join(path, p)))
    if (!known.length) throw new Error('These files have nothing to commit.')
    return known
  }

  /** What a commit of these files would hold, and the subjects of the latest commits. The index of the user stays as it is. */
  async commitPreview(conversationId: number, paths: string[]): Promise<{ diff: string; subjects: string }> {
    const { path } = this.store.projectOf(conversationId)
    const known = await this.committable(path, paths)
    mkdirSync(this.dir, { recursive: true })
    const index = join(this.dir, `${randomUUID()}.index`)
    const git = (...args: string[]) => this.run(path, ['--literal-pathspecs', ...args], undefined, { ...this.env, GIT_INDEX_FILE: index })
    try {
      const born = await this.git(path, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false)
      if (born) await git('read-tree', 'HEAD')
      await git('add', '-A', '--', ...known)
      const options = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--relative']
      const stat = await git(...options, '--stat', '--', ...known), patch = await git(...options, '-p', '--', ...known)
      return {
        diff: `${stat}\n${patch.length > MAX_REPORT ? `${patch.slice(0, MAX_REPORT)}\nThe rest is cut off.` : patch}`,
        subjects: born ? (await this.git(path, ['log', '-10', '--no-show-signature', '--format=%s'])).trim() : ''
      }
    } finally {
      rmSync(index, { force: true })
    }
  }

  /** Commits only the given files. Other changes, also staged ones, stay as they are. */
  async commit(conversationId: number, paths: string[], message: string): Promise<string> {
    const { path } = this.store.projectOf(conversationId)
    const known = await this.committable(path, paths)
    await this.git(path, ['add', '-A', '--', ...known])
    await this.git(path, ['commit', '-q', `--message=${message}`, '--', ...known])
    return (await this.git(path, ['rev-parse', '--short', 'HEAD'])).trim()
  }
}
