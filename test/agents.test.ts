import { expect, test } from 'vitest'
import { modelName } from '../src/main/agents.ts'

test('the model name comes from what each agent reports', () => {
  const option = (currentValue: string, options: object[]) => ({ id: 'model', name: 'Model', currentValue, options }) as Parameters<typeof modelName>[0]
  const claude = [{ value: 'default', name: 'Default (recommended)', description: 'Opus 5.6' }, { value: 'sonnet', name: 'Sonnet 5.6', description: 'Fast' }]
  expect(modelName(option('default', claude))).toBe('Opus 5.6')
  expect(modelName(option('sonnet', claude))).toBe('Sonnet 5.6')
  expect(modelName(option('a/b', [{ name: 'Group', options: [{ value: 'a/b', name: 'A / B' }] }]))).toBe('A / B')
  expect(modelName(option('unlisted', []))).toBe('unlisted')
  expect(modelName(undefined)).toBe('')
})
