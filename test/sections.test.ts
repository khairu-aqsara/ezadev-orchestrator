import { expect, test } from 'vitest'
import { sectionsToHeadings } from '../src/renderer/src/sections.ts'

const tidy = (text: string): string => sectionsToHeadings(text).replace(/\n{2,}/g, '\n\n').trim()

test('a pair of tags on their own lines becomes a heading', () => {
  expect(tidy('<goal>\nFix it.\n</goal>\n<known_traps>\n1. One\n2. Two\n</known_traps>\nDo not commit.'))
    .toBe('## Goal\n\nFix it.\n\n## Known traps\n\n1. One\n2. Two\n\nDo not commit.')
})

test('other tags stay as they are', () => {
  for (const text of ['Write to <path> and <video>.', '<goal>\nno end', 'text\n</goal>', '```xml\n<goal>\nx\n</goal>\n```', '    <goal>\n    x\n    </goal>'])
    expect(sectionsToHeadings(text)).toBe(text)
})
