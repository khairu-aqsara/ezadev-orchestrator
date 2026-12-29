import { useEffect, useRef, useState } from 'react'
import { ChartColumn, ChevronRight, Folder, FolderOpen, FolderPlus, Settings, Settings2, SquarePen, Trash2, UsersRound, X } from 'lucide-react'
import type { Project, Role, Spending } from '../../shared/types.ts'
import { api } from './api.ts'
import { Mark, money, PHASES, RoleAvatar, short } from './visuals.tsx'
import { shortcut } from './platform.ts'

interface Props {
  projects: Project[]
  roles: Role[]
  selected: number | null
  /** The project whose settings are open. */
  configured: number | undefined
  hidden: boolean
  /** The cost and usage page is open. */
  usage: boolean
  onUsage(): void
  onOpen(id: number): void
  onNew(projectId: number): void
  onConfigure(projectId: number): void
  onAddProject(): void
  onTeam(): void
  onSettings(): void
  onRemove(action: () => Promise<void>): void
  onResize(e: React.PointerEvent<HTMLDivElement>): void
}

function age(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

export function Sidebar({ projects, roles, selected, configured, hidden, usage, onUsage, onOpen, onNew, onConfigure, onAddProject, onTeam, onSettings, onRemove, onResize }: Props) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const toggle = (id: number): void => setExpanded((old) => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const expand = (id: number): void => setExpanded((old) => new Set(old).add(id))
  // A new conversation, or one opened from a notification, must not stay hidden. The one from the last time does.
  const last = useRef(selected)
  useEffect(() => {
    if (selected === null || selected === last.current) return
    last.current = selected
    const project = projects.find((p) => p.conversations.some((c) => c.id === selected))
    if (project) expand(project.id)
  }, [selected])
  return (
    <nav className="sidebar" inert={hidden}>
      <div className="drag titlebar" />
      <div className="brand"><Mark /><strong>Ezadev</strong><span>Orchestrator</span></div>
      <div className="sidebar-list">
        <header className="list-head">
          <span>Projects</span>
          <button className="icon" title="Add project" aria-label="Add project" onClick={onAddProject}><FolderPlus size={16} /></button>
        </header>
        {projects.map((p) => {
          const isClosed = !expanded.has(p.id)
          return (
            <section key={p.id}>
              <header className="project" title={p.path}>
                <button className="project-name" aria-expanded={!isClosed} onClick={() => toggle(p.id)}>
                  <ChevronRight size={13} className={isClosed ? '' : 'turned'} />
                  {isClosed ? <Folder size={16} /> : <FolderOpen size={16} />}
                  <span className="ellipsis">{p.name}</span>
                </button>
                <button className="icon hover-only" title="Remove project from the list" aria-label={`Remove ${p.name} from the list`}
                  onClick={() => confirm(`Remove "${p.name}" and all its conversations from the app?\nThe files in the project folder and the costs on the usage page stay.`) && onRemove(() => api.removeProject(p.id))}><X size={14} /></button>
                <button className={`icon ${p.id === configured ? 'active' : ''}`} title="Project settings" aria-label={`Settings of ${p.name}`} onClick={() => onConfigure(p.id)}><Settings size={15} /></button>
                <button className="icon" title="New conversation" aria-label={`New conversation in ${p.name}`} onClick={() => { expand(p.id); onNew(p.id) }}><SquarePen size={15} /></button>
              </header>
              {!isClosed && p.conversations.map((c) => {
                const Icon = PHASES[c.phase].icon
                return (
                  <div key={c.id} className={`conversation ${c.id === selected ? 'active' : ''}`}>
                    <button onClick={() => onOpen(c.id)} title={c.title}>
                      <span className={`phase-icon ${c.phase}`} title={PHASES[c.phase].name}><Icon size={15} /></span>
                      <span className="ellipsis">{c.title || 'New conversation'}</span>
                    </button>
                    <span className="age">{age(c.createdAt)}</span>
                    <button className="icon hover-only" title="Delete conversation" aria-label={`Delete conversation ${c.title}`}
                      onClick={() => confirm('Delete this conversation and its tasks?\nDocuments and code in the project folder and the cost on the usage page stay.') && onRemove(() => api.removeConversation(c.id))}><Trash2 size={14} /></button>
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      <SpendingBox open={usage} onOpen={onUsage} />
      <div className="row side-foot">
        <button className="team-link" onClick={onTeam}>
          <UsersRound size={17} /><span>Team</span>
          <span className="stack">{roles.slice(0, 4).map((r) => <RoleAvatar key={r.id} role={r} size={22} />)}</span>
        </button>
        <button className="icon" title={`Settings (${shortcut(',')})`} aria-label="Settings" onClick={onSettings}><Settings2 size={17} /></button>
      </div>
      <div className="splitter" onPointerDown={onResize} />
    </nav>
  )
}

const resets = (time: number): string => {
  const date = new Date(time), clock = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? clock : `${date.toLocaleDateString('en-GB', { weekday: 'short' })} ${clock}`
}

/** What all projects cost, and how much of each plan is left. */
function SpendingBox({ open, onOpen }: { open: boolean; onOpen(): void }) {
  const [spending, setSpending] = useState<Spending | null>(null)
  useEffect(() => {
    const load = (): void => void api.spending().then(setSpending)
    load()
    // Midnight and the reset of a limit change the numbers without a run.
    const timer = setInterval(load, 60_000), off = window.bridge.on('changed', load)
    return () => { clearInterval(timer); off() }
  }, [])
  if (!spending) return null
  return (
    <section className="spending" aria-label="Cost and usage">
      <button className={`usage-link ${open ? 'active' : ''}`} onClick={onOpen}><ChartColumn size={14} />Cost and usage<ChevronRight size={14} /></button>
      <dl title="Estimate of the agents at API prices. A subscription does not bill it. Tokens from the cache are not counted.">
        {([['Today', spending.today], ['7 days', spending.week]] as const).map(([name, s]) => (
          <div key={name}><dt>{name}</dt><dd><strong>{money(s.cost)}</strong><span>{short(s.tokens)} tokens</span></dd></div>
        ))}
      </dl>
      {spending.limits.map((l) => (
        <div key={l.agentLabel} className="limits">
          <p className="ellipsis">{l.agentLabel}</p>
          {l.windows.map((w) => {
            const percent = Math.round(w.used * 100)
            return (
              <div key={w.name} className={`limit ${percent >= 95 ? 'full' : percent >= 80 ? 'high' : ''}`} title={`${percent}% used, resets ${resets(w.resetsAt)}`}>
                <span>{w.name}</span><span className="meter"><span style={{ width: `${Math.min(100, percent)}%` }} /></span><span>{percent}%</span>
              </div>
            )
          })}
        </div>
      ))}
    </section>
  )
}
