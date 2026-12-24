import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { Attachments } from '../src/main/attachments.ts'

const home = mkdtempSync(join(homedir(), '.ezadev-attachments-test-')), temporary = mkdtempSync(join(tmpdir(), 'ezadev-'))
afterAll(() => [home, temporary].forEach((f) => rmSync(f, { recursive: true })))
const attachments = new Attachments(join(home, 'copies'))
const file = (folder: string): string => {
  writeFileSync(join(folder, 'a.csv'), 'one')
  return join(folder, 'a.csv')
}

test('a file keeps its own path, and stays when the conversation is removed', () => {
  const path = file(home)
  expect(attachments.save(1, [{ name: 'a.csv', mime: 'text/csv', path }])).toEqual([{ name: 'a.csv', mime: 'text/csv', path }])
  const [image] = attachments.save(1, [{ name: 'b.png', mime: 'image/png', path, data: new Uint8Array([1]), smaller: true }])
  expect(image.path).toBe(path)
  expect([...readFileSync(image.smaller!)]).toEqual([1])
  attachments.remove(1)
  expect(existsSync(image.smaller!)).toBe(false)
  expect(readFileSync(path, 'utf8')).toBe('one')
})

test('a pasted or temporary file is copied', () => {
  const path = file(temporary)
  const [pasted, dragged] = attachments.save(2, [{ name: 'p.png', mime: 'image/png', path: '', data: new Uint8Array([2]) }, { name: 'a.csv', mime: 'text/csv', path }])
  rmSync(path)
  expect([...readFileSync(pasted.path)]).toEqual([2])
  expect(readFileSync(dragged.path, 'utf8')).toBe('one')
})
