import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Instructions } from '../src/main/instructions.ts'

const DEFAULTS = 'resources/instructions'
const standard = (name: string) => readFileSync(join(DEFAULTS, `${name}.md`), 'utf8').trim()
const role = { id: 'implementor', name: 'Implementor', kind: 'worker' as const }
let own: string, texts: Instructions
beforeEach(() => { own = mkdtempSync(join(tmpdir(), 'ezadev-')); mkdirSync(join(own, 'roles')); texts = new Instructions(DEFAULTS, own) })
afterEach(() => rmSync(own, { recursive: true }))
const write = (name: string, text: string) => writeFileSync(join(own, `${name}.md`), text)
const file = (name: string) => texts.files().find((f) => f.name === name)!

test('a file of the user replaces the default at once, and a reset brings the default back', () => {
  write('worker', 'Be quick, then call submit_work.')
  expect(texts.system(role, 'off', false)).toContain('Be quick, then call submit_work.')
  expect(file('worker')).toEqual({ name: 'worker', own: true, problem: null })
  texts.reset('worker')
  expect(texts.read('worker')).toBe(standard('worker'))
})

test('a broken file does not reach an agent, and the app says what is missing', () => {
  write('worker', 'Be quick.')
  expect(texts.read('worker')).toBe(standard('worker'))
  expect(file('worker').problem).toContain('submit_work is missing')
  write('messages', standard('messages').replace('{reasons}', 'the reasons'))
  expect(file('messages').problem).toBe('{reasons} is missing in "## rejected".')
  expect(texts.message('rejected', { who: 'Reviewer', task: 'T1', reasons: 'a {task} b' })).toMatch(/^Reviewer rejected your work on T1\.[^]*a \{task\} b$/)
  write('messages', standard('messages').replace('## no-call', '## nocall'))
  expect(file('messages').problem).toContain('"## no-call" is missing')
})

test('an unchanged copy goes away at the next start, so that it does not hide a new default', () => {
  const path = texts.edit('gate')
  expect(readFileSync(path, 'utf8').trim()).toBe(standard('gate'))
  write('shared', 'Mine.')
  new Instructions(DEFAULTS, own)
  expect(existsSync(path)).toBe(false)
  expect(existsSync(join(own, 'shared.md'))).toBe(true)
})

test('a role keeps a file only when its text differs from the default', () => {
  texts.saveRole('implementor', standard('roles/implementor'))
  expect(existsSync(join(own, 'roles/implementor.md'))).toBe(false)
  texts.saveRole('implementor', 'Use tabs.')
  expect(texts.system(role, 'off', false)).toContain('<role name="Implementor">\nUse tabs.\n</role>')
  texts.saveRole('role_x', 'New.')
  expect(texts.read('roles/role_x')).toBe('New.')
  expect(() => texts.edit('../../x')).toThrow('is not a file')
})
