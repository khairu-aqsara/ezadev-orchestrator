import { useState } from 'react'
import { ChevronRight, Folder, FolderOpen, FolderPlus, Settings2, SquarePen, Trash2, UsersRound, X } from 'lucide-react'
import type { Project, Role } from '../../shared/types.ts'
import { api } from './api.ts'
import { Mark, PHASES, RoleAvatar } from './visuals.tsx'

interface Props {
  projects: Project[]
  roles: Role[]
  selected: number | null
  hidden: boolean
  onOpen(id: number): void
  onNew(projectId: number): void
  onAddProject(): void
  onTeam(): void
  onSettings(): void
  onRemove(action: () => Promise<void>): void
}

function age(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

export function Sidebar({ projects, roles, selected, hidden, onOpen, onNew, onAddProject, onTeam, onSettings, onRemove }: Props) {
  const [closed, setClosed] = useState<Set<number>>(new Set())
  const toggle = (id: number): void => setClosed((old) => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    return next
  })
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
          const isClosed = closed.has(p.id)
          return (
            <section key={p.id}>
              <header className="project" title={p.path}>
                <button className="project-name" aria-expanded={!isClosed} onClick={() => toggle(p.id)}>
                  <ChevronRight size={13} className={isClosed ? '' : 'turned'} />
                  {isClosed ? <Folder size={16} /> : <FolderOpen size={16} />}
                  <span className="ellipsis">{p.name}</span>
                </button>
                <button className="icon hover-only" title="Remove project from the list" aria-label={`Remove ${p.name} from the list`}
                  onClick={() => confirm(`Remove "${p.name}" and all its conversations from the app?\nThe files in the project folder stay as they are.`) && onRemove(() => api.removeProject(p.id))}><X size={14} /></button>
                <button className="icon" title="New conversation" aria-label={`New conversation in ${p.name}`} onClick={() => onNew(p.id)}><SquarePen size={15} /></button>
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
                      onClick={() => confirm('Delete this conversation and its tasks?\nDocuments and code in the project folder stay as they are.') && onRemove(() => api.removeConversation(c.id))}><Trash2 size={14} /></button>
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      <div className="row side-foot">
        <button className="team-link" onClick={onTeam}>
          <UsersRound size={17} /><span>Team</span>
          <span className="stack">{roles.slice(0, 4).map((r) => <RoleAvatar key={r.id} role={r} size={22} />)}</span>
        </button>
        <button className="icon" title="Settings (⌘,)" aria-label="Settings" onClick={onSettings}><Settings2 size={17} /></button>
      </div>
    </nav>
  )
}
