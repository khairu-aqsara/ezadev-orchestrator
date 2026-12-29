import { expect, test, vi } from 'vitest'
import { Board } from '../src/main/board.ts'
import { decide, editedProjectFiles } from '../src/main/policy.ts'
import { launchable } from '../src/main/processes.ts'
import { isCovered } from '../src/shared/scope.ts'

vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>()
  return { ...win32, default: win32 }
})
vi.mock('../src/main/processes.ts', async (original) => ({ ...(await original<object>()), onWindows: () => true }))

const edit = (path: string) => ({ toolCallId: '1', kind: 'edit', rawInput: { file_path: path } })

test('an edited file matches the files of a task', () => {
  const files = editedProjectFiles(edit('C:\\work\\app\\src\\main\\a.ts'), 'C:\\work\\app')
  expect(files).toEqual(['src/main/a.ts'])
  expect(isCovered(files[0], ['src/main'])).toBe(true)
  expect(decide(edit('C:\\work\\app\\src\\a.ts'), 'worker', 'C:\\work\\app')).toBe('allow')
  expect(decide(edit('C:\\work\\other\\a.ts'), 'worker', 'C:\\work\\app')).toBe('ask')
})

test('the files of a task get one form, and stay inside the project', () => {
  const check = (file: string): string[] => Board.prototype['checkFiles']([file])
  expect(check('src\\main\\a.ts')).toEqual(['src/main/a.ts'])
  for (const outside of ['C:\\x', 'c:/x', '..\\x', '\\\\server\\x']) expect(() => check(outside)).toThrow('relative to the project folder')
})

test('a .cmd file starts in a shell, also from a folder with a space', () => {
  expect(launchable('C:\\My Tools\\opencode.cmd', ['acp'])).toEqual({ command: '"C:\\My Tools\\opencode.cmd" acp', args: [], shell: true })
  expect(launchable('C:\\claude.exe', ['a b'])).toEqual({ command: 'C:\\claude.exe', args: ['a b'], shell: false })
})
