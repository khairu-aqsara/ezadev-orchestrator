import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { toolTitle, toUsage } from '../src/main/acp.ts'
import { clean, findAgents, modelName } from '../src/main/agents.ts'

afterEach(() => vi.unstubAllGlobals())

test('on Windows, agents are found through "Path" and by the endings of programs', () => {
  const home = mkdtempSync(join(tmpdir(), 'ezadev-')), bin = join(home, 'bin')
  mkdirSync(bin); mkdirSync(join(home, '.claude'))
  // npm adds a file without an ending next to the .cmd file.
  for (const name of ['claude.exe', 'opencode', 'opencode.cmd', 'commandcode']) writeFileSync(join(bin, name), '')
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  expect(findAgents(clean({ Path: bin }), home).map((a) => a.command)).toEqual([join(bin, 'claude.exe'), join(bin, 'opencode.cmd')])
  rmSync(home, { recursive: true })
})

test('the model name comes from what each agent reports', () => {
  const option = (currentValue: string, options: object[]) => ({ id: 'model', name: 'Model', currentValue, options }) as Parameters<typeof modelName>[0]
  const claude = [{ value: 'default', name: 'Default (recommended)', description: 'Opus 5.6' }, { value: 'sonnet', name: 'Sonnet 5.6', description: 'Fast' }]
  expect(modelName(option('default', claude))).toBe('Opus 5.6')
  expect(modelName(option('sonnet', claude))).toBe('Sonnet 5.6')
  expect(modelName(option('a/b', [{ name: 'Group', options: [{ value: 'a/b', name: 'A / B' }] }]))).toBe('A / B')
  expect(modelName(option('unlisted', []))).toBe('unlisted')
  expect(modelName(undefined)).toBe('')
})

test('usage has one meaning, with the cache inside or outside of the input', () => {
  // Real answers of Claude Code, Command Code, and OpenCode.
  expect(toUsage({ inputTokens: 2, outputTokens: 43, cachedReadTokens: 34619, cachedWriteTokens: 8297, totalTokens: 42961 } as object)).toEqual({ tokens: 42961, cachedTokens: 34619, outputTokens: 43 })
  expect(toUsage({ inputTokens: 292881, outputTokens: 3, cachedReadTokens: 292736, totalTokens: 292884 } as object)).toEqual({ tokens: 292884, cachedTokens: 292736, outputTokens: 3 })
  expect(toUsage({ inputTokens: 4, outputTokens: 3, cachedWriteTokens: 34497, totalTokens: 34504 } as object)).toEqual({ tokens: 34504, cachedTokens: 0, outputTokens: 3 })
  expect(toUsage(undefined)).toBeNull()
})

test('a tool title shows the whole path, relative to the project', () => {
  const title = (title: string, rawInput: object, kind = 'read') => toolTitle({ toolCallId: '1', title, kind, rawInput }, '/work/app')
  expect(title('Read: /work/app/docs/a-very-lo...', { file_path: '/work/app/docs/a-very-long-name.md' })).toBe('Read docs/a-very-long-name.md')
  expect(title('read', { path: 'docs/a.md' })).toBe('Read docs/a.md')
  expect(title('Read docs/a.md (1 - 20)', { file_path: '/work/app/docs/a.md' })).toBe('Read docs/a.md (1 - 20)')
  expect(title('Read: /other/b...', { file_path: '/other/b.md' })).toBe('Read /other/b.md')
  expect(title('Find `x`', { path: '/work/app/src', pattern: 'x' }, 'search')).toBe('Find `x`')
  expect(title('Terminal', { command: 'cat /work/app/a' }, 'execute')).toBe('cat /work/app/a')
  expect(toolTitle({ toolCallId: '1', title: 'Read /work/app/a.md' })).toBe('Read /work/app/a.md')
})
