import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Fonts } from '../shared/types.ts'

// 1024 is the trait mask for fonts whose letters all have the same width.
const SCRIPT = `ObjC.import('AppKit')
const m = $.NSFontManager.sharedFontManager
const fixed = ObjC.deepUnwrap(m.availableFontNamesWithTraits(1024)).map((n) => ObjC.unwrap($.NSFont.fontWithNameSize(n, 12).familyName))
JSON.stringify({ all: ObjC.deepUnwrap(m.availableFontFamilies), fixed })`

/** Font families that are installed on this Mac. */
export async function installedFonts(): Promise<Fonts> {
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT])
  const { all, fixed } = JSON.parse(stdout) as Fonts
  const visible = (names: string[]): string[] => [...new Set(names)].filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b))
  return { all: visible(all), fixed: visible(fixed) }
}
