import type { Task } from './types.ts'

/** The part of a path before a wildcard, in lower case because the macOS file system ignores case. */
function base(path: string): string {
  const literal = path.split(/[*?[{]/)[0]
  const folder = literal === path ? literal : literal.slice(0, literal.lastIndexOf('/') + 1)
  return folder.replace(/^(\.\/)+/, '').replace(/^\.$/, '').replace(/\/+$/, '').toLowerCase()
}

const covers = (outer: string, inner: string): boolean => outer === '' || inner === outer || inner.startsWith(outer + '/')

/** Whether two lists of project paths share a file. A folder covers everything in it. */
export const overlaps = (a: string[], b: string[]): boolean =>
  a.some((x) => b.some((y) => covers(base(x), base(y)) || covers(base(y), base(x))))

export const isCovered = (file: string, files: string[]): boolean => files.some((f) => covers(base(f), base(file)))

/** The team has nothing left to do on the task. Tasks that depend on it can start, also before the user signs it off. */
export const isSettled = (t: Task): boolean => ['signoff', 'done', 'cancelled'].includes(t.status)

/** Work on the task has begun and is not finished, so its files are in an unfinished state. */
export const isStarted = (t: Task): boolean => t.status !== 'todo' && !isSettled(t)
