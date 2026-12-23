import { useEffect, useRef, useState } from 'react'
import { FitAddon, init, type ITheme, Terminal as Ghostty } from 'ghostty-web'
import { RotateCcw } from 'lucide-react'
import type { TerminalOutput } from '../../shared/types.ts'
import { api, errorText } from './api.ts'

/** The terminal draws its own colors, so it needs the values behind the variables of the app. */
function theme(host: HTMLElement): ITheme {
  const probe = host.appendChild(document.createElement('i'))
  const color = (name: string): string => {
    probe.style.color = `var(--${name})`
    return getComputedStyle(probe).color
  }
  const [background, foreground, accent, black, red, green, yellow, blue, magenta, cyan, white] =
    ['well', 'ink', 'accent', 'muted', 'red', 'green', 'amber', 'blue', 'violet', 'teal', 'ink'].map(color)
  probe.remove()
  return {
    background, foreground, cursor: accent, cursorAccent: background, selectionBackground: accent.replace(/^rgb\((.*)\)$/, 'rgba($1, 0.3)'),
    black, red, green, yellow, blue, magenta, cyan, white, brightBlack: black, brightRed: red, brightGreen: green, brightYellow: yellow,
    brightBlue: blue, brightMagenta: magenta, brightCyan: cyan, brightWhite: white
  }
}

/** Loads the terminal core of Ghostty once. */
await init()

/** Shows the shell of a project. The shell itself lives in the main process and goes on without this view. */
export function Terminal({ projectId, onQuiet }: { projectId: number; onQuiet(): void }) {
  const host = useRef<HTMLDivElement>(null)
  const [shell, setShell] = useState(0)
  const [ended, setEnded] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const box = host.current!
    const term = new Ghostty({
      // Ghostty rounds the width of a letter up to whole pixels. At 13 the common fonts lose almost nothing.
      fontFamily: getComputedStyle(box).fontFamily, fontSize: 13, cursorBlink: true, scrollback: 5000,
      theme: theme(box)
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(box)
    fit.fit()
    let gone = false
    let quiet: ReturnType<typeof setTimeout> | undefined
    /** Output that came before the answer to the start. */
    let early: TerminalOutput[] | null = []
    let end = 0
    const show = (o: TerminalOutput): void => {
      if (o.end > end) term.write(o.data)
      end = Math.max(end, o.end)
      if (o.ended) setEnded(true)
      clearTimeout(quiet)
      quiet = setTimeout(onQuiet, 400)
    }
    const off = window.bridge.on('terminal', (o: TerminalOutput) => {
      if (o.projectId === projectId) early ? early.push(o) : show(o)
    })
    api.startTerminal(projectId, term.cols, term.rows).then((start) => {
      if (gone) return
      end = start.end
      term.write(start.output, () => {
        if (gone) return
        // Only now, because old output can hold questions of programs, and the terminal would answer them again.
        term.onData((data) => void api.writeTerminal(projectId, data))
        term.onResize(({ cols, rows }) => void api.resizeTerminal(projectId, cols, rows))
        fit.fit()
      })
      early?.forEach(show)
      early = null
      // The message field keeps the cursor when the user is there.
      if (document.activeElement === document.body) term.focus()
    }, (e) => setError(errorText(e)))

    const resized = new ResizeObserver(() => fit.fit())
    resized.observe(box)
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const recolor = (): void => { term.options.theme = theme(box) }
    dark.addEventListener('change', recolor)
    const offSettings = window.bridge.on('settings', () => setTimeout(() => { term.options.fontFamily = getComputedStyle(box).fontFamily; fit.fit() }, 300))
    return () => {
      gone = true
      clearTimeout(quiet)
      off()
      offSettings()
      resized.disconnect()
      dark.removeEventListener('change', recolor)
      term.dispose()
    }
  }, [projectId, shell, onQuiet])

  return (
    <div className="shell-view">
      {/* Escape belongs to the program in the terminal, and not to an open panel. */}
      <div className="shell-host" ref={host} onKeyDown={(e) => e.stopPropagation()} />
      {(ended || error) && (
        <p className="shell-end">
          <span>{error ?? 'The shell ended.'}</span>
          <button className="soft" onClick={() => { setEnded(false); setError(null); setShell(shell + 1) }}><RotateCcw size={12} />Start again</button>
        </p>
      )}
    </div>
  )
}
