import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { FolderPlus, PanelLeft, TriangleAlert, UsersRound, X } from 'lucide-react'
import type { Agent, DocumentKind, Project, Role, Snapshot } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { BoardPane } from './BoardPane.tsx'
import { Chat } from './Chat.tsx'
import { Sidebar } from './Sidebar.tsx'
import { Mark } from './visuals.tsx'

export type Panel = { type: 'task'; id: number } | { type: 'document'; kind: DocumentKind } | { type: 'changes' } | { type: 'usage' } | null

const positions = (s: Snapshot): string => s.tasks.map((t) => `${t.id}${t.status}`).join()

const stored = (key: string, fallback: number): number => Number(localStorage.getItem(key)) || fallback

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [selected, setSelected] = useState<number | null>(stored('conversation', 0) || null)
  const [sidebar, setSidebar] = useState(localStorage.getItem('sidebar') !== 'hidden')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [error, setError] = useState<string | null>(null)
  const [chatWidth, setChatWidth] = useState(stored('chatWidth', 430))
  const current = useRef(selected)
  current.current = selected
  const shown = useRef({ snapshot, panel })
  shown.current = { snapshot, panel }

  const attempt = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError(null)
      await action()
    } catch (e) {
      setError(errorText(e))
    }
  }, [])

  const loadProjects = useCallback(async () => setProjects(await api.projects()), [])
  const loadSnapshot = useCallback(async (id: number) => {
    const next = await api.snapshot(id).catch(() => null)
    if (current.current !== id) return
    const before = shown.current
    // Cards glide to their new column. Under an open panel nobody would see it.
    if (before.snapshot && next && !before.panel && positions(before.snapshot) !== positions(next))
      document.startViewTransition(() => flushSync(() => setSnapshot(next)))
    else setSnapshot(next)
  }, [])

  useEffect(() => void loadProjects(), [loadProjects])
  useEffect(() => void api.agents().then(setAgents), [])
  useEffect(() => {
    const load = (): void => void api.roles().then(setRoles)
    load()
    return window.bridge.on('settings', load)
  }, [])
  useEffect(() => window.bridge.on('open', setSelected), [])
  useEffect(() => window.bridge.on('sidebar', () => setSidebar((s) => !s)), [])
  useEffect(() => localStorage.setItem('sidebar', sidebar ? 'shown' : 'hidden'), [sidebar])
  useEffect(() => {
    setPanel(null)
    setSnapshot(null)
    localStorage.setItem('conversation', String(selected ?? 0))
    if (selected !== null) void loadSnapshot(selected)
  }, [selected, loadSnapshot])
  useEffect(
    () => window.bridge.on('changed', (id: number) => {
      if (id === current.current) void loadSnapshot(id)
      void loadProjects()
    }),
    [loadSnapshot, loadProjects]
  )

  const team = () => attempt(() => api.openSettings('team'))
  const newConversation = (projectId: number) => attempt(async () => {
    // An unused conversation is as good as a new one.
    const empty = projects?.find((p) => p.id === projectId)?.conversations.find((c) => !c.title)
    const id = empty?.id ?? (await api.createConversation(projectId))
    await loadProjects()
    setSelected(id)
  })
  const addProject = () => attempt(async () => {
    const project = await api.addProject()
    if (!project) return
    await loadProjects()
    setSelected(project.conversations[0]?.id ?? (await api.createConversation(project.id)))
    await loadProjects()
  })

  const resize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const start = e.clientX, width = chatWidth, handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const limit = window.innerWidth - (sidebar ? 240 : 0) - 340
    const move = (m: PointerEvent): void => setChatWidth(Math.max(360, Math.min(limit, width + m.clientX - start)))
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), { once: true })
  }
  useEffect(() => localStorage.setItem('chatWidth', String(chatWidth)), [chatWidth])

  if (!projects) return null
  const project = projects.find((p) => p.conversations.some((c) => c.id === selected))
  // A conversation can have its own agent and model for the orchestrator.
  const members = roles.map((r) => (r.kind === 'orchestrator' ? { ...r, ...snapshot?.conversation.orchestrator } : r))

  // An empty board says nothing. A document still opens beside the chat.
  const solo = snapshot?.tasks.length === 0 && !panel

  return (
    <div className={`app ${sidebar ? '' : 'no-sidebar'}`} style={{ '--chat': `${chatWidth}px` } as React.CSSProperties}>
      <Sidebar
        projects={projects} roles={roles} selected={selected} hidden={!sidebar}
        onOpen={setSelected} onNew={newConversation} onAddProject={addProject} onTeam={team}
        onSettings={() => attempt(() => api.openSettings('appearance'))}
        onRemove={(action) => attempt(async () => {
          await action()
          const next = await api.projects()
          setProjects(next)
          if (!next.some((p) => p.conversations.some((c) => c.id === selected))) setSelected(null)
        })}
      />
      {error && (
        <div className="toast" role="alert">
          <TriangleAlert size={16} /><span>{error}</span>
          <button className="icon" aria-label="Close" onClick={() => setError(null)}><X size={15} /></button>
        </div>
      )}
      <div className={`stage ${snapshot && project ? (solo ? 'solo' : 'split') : ''}`}>
      {snapshot && project ? (
        <>
          <Chat key={snapshot.conversation.id} snapshot={snapshot} project={project} solo={solo} roles={members} agents={agents} attempt={attempt} onPanel={setPanel} onTeam={team} />
          {!solo && <div className="splitter" onPointerDown={resize} />}
          {!solo && <BoardPane snapshot={snapshot} roles={members} agents={agents} panel={panel} onPanel={setPanel} attempt={attempt} />}
        </>
      ) : (
        <main className="welcome">
          <div className="drag titlebar" />
          <Mark size={64} />
          <h1>{projects.length ? 'Open a conversation, or start a new one.' : 'Start with a project folder.'}</h1>
          <p>You talk to the orchestrator. It makes the plan and delegates tasks to the team. The board shows who is working on what.</p>
          <div className="row">
            <button className="primary" onClick={addProject}><FolderPlus size={15} />Add project</button>
            <button onClick={team}><UsersRound size={15} />Set up the team</button>
          </div>
        </main>
      )}
      </div>
      {/* Last, because a window drag area that comes later would cover it. */}
      <button className="icon sidebar-toggle" aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'} title={`${sidebar ? 'Hide' : 'Show'} sidebar (⌘B)`}
        aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={17} /></button>
    </div>
  )
}
