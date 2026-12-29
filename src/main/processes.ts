import { type ChildProcess, execFileSync } from 'node:child_process'

export const onWindows = (): boolean => process.platform === 'win32'

/** npm installs a command on Windows as a .cmd file, and Node.js starts such a file only in a shell. */
export function launchable(command: string, args: string[]): { command: string; args: string[]; shell: boolean } {
  if (!/\.(cmd|bat)$/i.test(command)) return { command, args, shell: false }
  return { command: [`"${command}"`, ...args.map((a) => (a.includes(' ') ? `"${a}"` : a))].join(' '), args: [], shell: true }
}

/** Ends a process on Windows and everything that it started. Windows has no process groups that a signal reaches. */
export function endTree(child: ChildProcess): void {
  // Windows gives the id of an ended process to a new one.
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
  } catch {
    // The process ended in the meantime.
  }
}
