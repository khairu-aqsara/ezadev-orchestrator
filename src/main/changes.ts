import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isCovered } from '../shared/scope.ts'
import type { ChangeSet, FileChange } from '../shared/types.ts'
import type { Store } from './db.ts'

/** Folders that a project without a .gitignore would otherwise add to each snapshot. */
const EXCLUDED = 'node_modules/\n.venv/\n__pycache__/\n.DS_Store\n'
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

  constructor(dir: string, store: Store, env: NodeJS.ProcessEnv) {
    this.dir = dir
    this.store = store
    this.env = { ...Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_'))), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  }

  private git(cwd: string, args: string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['--literal-pathspecs', ...args], { cwd, env: this.env, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) =>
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

  private snapshot(project: { id: number; path: string }): Promise<string> {
    const next = (this.queues.get(project.id) ?? Promise.resolve()).catch(() => {}).then(() => this.takeSnapshot(project))
    this.queues.set(project.id, next)
    return next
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
    const present = forced.split('\0').filter((f) => f && existsSync(join(project.path, f)))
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
    // One unreadable file must not hide all other changes.
    await this.snapshots(project, ['-c', 'advice.addEmbeddedRepo=false', 'add', '-A', '--ignore-errors']).catch(() => {})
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
      this.store.beginChanges(runId, base, head)
    } catch (e) {
      console.error('No snapshot before the run:', (e as Error).message)
    }
  }

  async end(runId: number): Promise<void> {
    const row = this.store.openChanges().find((r) => r.runId === runId)
    if (!row) return
    try {
      const project = this.store.projectOf(row.conversationId)
      const end = await this.snapshot(project)
      this.store.endChanges(runId, end, await this.changedPaths(project, runId, row.base, end))
    } catch (e) {
      console.error('No snapshot after the run:', (e as Error).message)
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
    const out = await this.git(cwd, [...options, 'ls-tree', '-z', tree, '--', ...paths]).catch(() => '')
    return new Map(out.split('\0').filter(Boolean).map((line) => {
      const [info, path] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)]
      return [path, info] // Mode, type, and hash. A change of the mode is a change too.
    }))
  }

  /** Commits only the given files. Other changes, also staged ones, stay as they are. */
  async commit(conversationId: number, paths: string[], message: string): Promise<string> {
    const { path } = this.store.projectOf(conversationId)
    const tracked = new Set((await this.git(path, ['ls-files', '-z', '--', ...paths])).split('\0'))
    const known = paths.filter((p) => tracked.has(p) || existsSync(join(path, p)))
    if (!known.length) throw new Error('These files have nothing to commit.')
    await this.git(path, ['add', '-A', '--', ...known])
    await this.git(path, ['commit', '-q', `--message=${message}`, '--', ...known])
    return (await this.git(path, ['rev-parse', '--short', 'HEAD'])).trim()
  }
}
