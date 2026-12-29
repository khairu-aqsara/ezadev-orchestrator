import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Fonts } from '../shared/types.ts'
import { onWindows } from './processes.ts'

// 1024 is the trait mask for fonts whose letters all have the same width.
const SCRIPT = `ObjC.import('AppKit')
const m = $.NSFontManager.sharedFontManager
const fixed = ObjC.deepUnwrap(m.availableFontNamesWithTraits(1024)).map((n) => ObjC.unwrap($.NSFont.fontWithNameSize(n, 12).familyName))
JSON.stringify({ all: ObjC.deepUnwrap(m.availableFontFamilies), fixed })`

// Windows does not tell which fonts have a fixed width, so this compares a narrow with a wide letter.
const WINDOWS_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
$canvas = [Drawing.Graphics]::FromImage((New-Object Drawing.Bitmap 1, 1))
$format = [Drawing.StringFormat]::GenericTypographic
$all = @(); $fixed = @()
foreach ($family in (New-Object Drawing.Text.InstalledFontCollection).Families) {
  $all += $family.Name
  if (-not $family.IsStyleAvailable('Regular')) { continue }
  $font = New-Object Drawing.Font $family, 40
  $narrow, $wide = 'iiiiiiii', 'WWWWWWWW' | ForEach-Object { $canvas.MeasureString($_, $font, 10000, $format).Width }
  if ([Math]::Abs($narrow - $wide) -lt 1) { $fixed += $family.Name }
  $font.Dispose()
}
ConvertTo-Json -Compress @{ all = $all; fixed = $fixed }`

/** Font families that are installed on this computer. */
export async function installedFonts(): Promise<Fonts> {
  const [command, args] = onWindows() ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]] : ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT]]
  const { stdout } = await promisify(execFile)(command, args, { windowsHide: true })
  const { all, fixed } = JSON.parse(stdout.trim()) as Fonts
  const visible = (names: string[]): string[] => [...new Set(names)].filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b))
  return { all: visible(all), fixed: visible(fixed) }
}
