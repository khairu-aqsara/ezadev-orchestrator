import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, CircleX, GitBranch, type LucideIcon, SquareTerminal } from 'lucide-react'
import type { GitInfo, Project } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { Terminal } from './Terminal.tsx'

export interface Git {
  /** Undefined until the first answer, null for a folder without a repository. */
  info: GitInfo | null | undefined
  error: string | null
  refresh(): void
}

/** Agents, the terminal, and other apps all change the repository, so the app looks again every few seconds. */
export function useGit(projectId: number | undefined): Git {
  const [state, setState] = useState<Pick<Git, 'info' | 'error'> & { of?: number }>({ info: undefined, error: null })
  const refresh = useCallback(async () => {
    if (projectId === undefined) return
    const next = await api.gitInfo(projectId).then((info) => ({ info, error: null }), (e) => ({ info: undefined, error: errorText(e) }))
    setState({ ...next, of: projectId })
  }, [projectId])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, gone = false
    const look = async (): Promise<void> => {
      if (!document.hidden) await refresh()
      if (!gone) timer = setTimeout(look, 5000)
    }
    void look()
    window.addEventListener('focus', refresh)
    return () => { gone = true; clearTimeout(timer); window.removeEventListener('focus', refresh) }
  }, [refresh])
  // The answer for the last project says nothing about this one.
  return { ...(state.of === projectId ? state : { info: undefined, error: null }), refresh }
}

export const branchName = (info: GitInfo): string => info.branch ?? `${info.head} (no branch)`

const LETTERS = { added: 'A', modified: 'M', deleted: 'D', conflict: '!' }
const MOST_FILES = 100
const day = (iso: string): string => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function Section({ id, icon: Icon, title, note, className, children }: { id: string; icon: LucideIcon; title: string; note?: ReactNode; className: string; children: ReactNode }) {
  const [open, setOpen] = useState(localStorage.getItem(`tools.${id}`) !== 'closed')
  useEffect(() => localStorage.setItem(`tools.${id}`, open ? 'open' : 'closed'), [id, open])
  return (
    <section className={`${className} ${open ? 'open' : ''}`}>
      <h2><button aria-expanded={open} onClick={(e) => { e.currentTarget.blur(); setOpen(!open) }}>
        <ChevronRight size={14} className={`chevron ${open ? 'turned' : ''}`} /><Icon size={15} /><span>{title}</span>{note}
      </button></h2>
      {open && children}
    </section>
  )
}

export function Tools({ project, git }: { project: Project; git: Git }) {
  const { info, error, refresh } = git
  return (
    <aside className="tools" aria-label="Git and terminal">
      <header className="bar drag"><h1 className="ellipsis" title={project.path}>{project.name}</h1></header>
      <Section id="git" icon={GitBranch} title="Git" className="git" note={info && info.files.length > 0 && <span className="count">{info.files.length}</span>}>
        <div className="git-body">
          {error ? <p className="run-error"><CircleX size={14} /><span>Could not read the repository: {error}</span></p>
            : info === null ? <p className="muted">This project is not a git repository.</p>
              : info && <GitDetails info={info} />}
        </div>
      </Section>
      <Section id="terminal" icon={SquareTerminal} title="Terminal" className="shell">
        <Terminal key={project.id} projectId={project.id} onQuiet={refresh} />
      </Section>
    </aside>
  )
}

function GitDetails({ info }: { info: GitInfo }) {
  const { upstream, files, commits } = info
  return (
    <>
      <p className="branch"><strong>{branchName(info)}</strong></p>
      <p className="muted upstream">
        {!upstream ? 'No remote branch' : <>
          <span className="ellipsis">{upstream.name}</span>
          {upstream.ahead > 0 && <span title={`${upstream.ahead} not pushed`}><ArrowUp size={12} />{upstream.ahead}</span>}
          {upstream.behind > 0 && <span title={`${upstream.behind} not pulled`}><ArrowDown size={12} />{upstream.behind}</span>}
          {!upstream.ahead && !upstream.behind && <span>Up to date with the last fetch</span>}
        </>}
      </p>
      <h3>Uncommitted files</h3>
      {files.length === 0 && <p className="muted">None</p>}
      <ul>
        {files.slice(0, MOST_FILES).map((f) => {
          const slash = f.path.lastIndexOf('/', f.path.length - 2) + 1
          return (
            <li key={f.path} title={`${f.path} (${f.status})`}>
              <b className={f.status}>{LETTERS[f.status]}</b><span className="ellipsis">{f.path.slice(slash)}{slash > 0 && <small>{f.path.slice(0, slash - 1)}</small>}</span>
            </li>
          )
        })}
      </ul>
      {files.length > MOST_FILES && <p className="muted">And {files.length - MOST_FILES} more</p>}
      {commits.length > 0 && <h3>Latest commits</h3>}
      <ul>
        {commits.map((c) => <li key={c.hash} title={`${c.subject}\n${c.hash}, ${day(c.date)}`}><code>{c.hash}</code><span className="ellipsis">{c.subject}</span></li>)}
      </ul>
    </>
  )
}
