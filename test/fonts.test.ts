import { expect, test } from 'vitest'
import { installedFonts } from '../src/main/fonts.ts'

test.skipIf(process.platform === 'linux')('the fonts of the computer are found, and those with a fixed width are known', async () => {
  const { all, fixed } = await installedFonts()
  expect(all).toEqual(expect.arrayContaining(['Arial', 'Courier New']))
  expect(fixed).toContain('Courier New')
  expect(fixed).not.toContain('Arial')
}, 60_000)
