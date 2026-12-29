import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { FolderPlus, PanelLeft, PanelRight, TriangleAlert, UsersRound, X } from 'lucide-react'
import type { Agent, DocumentKind, Project, Role, Snapshot } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { BoardPane } from './BoardPane.tsx'
import { Chat } from './Chat.tsx'
import { ProjectSettings } from './ProjectSettings.tsx'
import { Sidebar } from './Sidebar.tsx'
import { Tools, useGit } from './Tools.tsx'
import { UsagePage } from './Usage.tsx'
import { Mark } from './visuals.tsx'
import { shortcut } from './platform.ts'

export type Panel = { type: 'task'; id: number } | { type: 'document'; kind: DocumentKind } | { type: 'changes' } | { type: 'usage' } | null

const positions = (s: Snapshot): string => s.tasks.map((t) => `${t.id}${t.status}`).join()

const stored = (key: string, fallback: number): number => Number(localStorage.getItem(key)) || fallback

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [selected, setSelected] = useState<number | null>(stored('conversation', 0) || null)
  /** The project whose settings lie over the conversation. */
  const [configured, setConfigured] = useState<number | null>(null)
  /** The cost and usage page lies over the conversation too. */
  const [usage, setUsage] = useState(false)
  const [sidebar, setSidebar] = useState(localStorage.getItem('sidebar') !== 'hidden')
  const [sidebarWidth, setSidebarWidth] = useState(stored('sidebarWidth', 240))
  const [tools, setTools] = useState(localStorage.getItem('tools') === 'shown')
  const [toolsWidth, setToolsWidth] = useState(stored('toolsWidth', 400))
  const [live, setLive] = useState(localStorage.getItem('boardView') === 'live')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [error, setError] = useState<string | null>(null)
  const [chatWidth, setChatWidth] = useState(stored('chatWidth', 430))
  const current = useRef(selected)
  current.current = selected
  const shown = useRef({ snapshot, panel, live })
  shown.current = { snapshot, panel, live }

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
    // Cards glide to their new column. Under an open panel nobody would see it, and the live view has its own moves.
    if (before.snapshot && next && !before.panel && !before.live && positions(before.snapshot) !== positions(next))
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
  const open = useCallback((id: number) => { setConfigured(null); setUsage(false); setSelected(id) }, [])
  useEffect(() => window.bridge.on('open', open), [open])
  // The app sends no notification about the conversation that the user sees.
  useEffect(() => void api.view(configured === null && !usage ? selected : null), [configured, selected, usage])
  useEffect(() => window.bridge.on('sidebar', () => setSidebar((s) => !s)), [])
  // Without the focus on a field, the terminal takes it when it opens.
  const toggleTools = useCallback(() => { (document.activeElement as HTMLElement | null)?.blur(); setTools((t) => !t) }, [])
  useEffect(() => window.bridge.on('tools', toggleTools), [toggleTools])
  useEffect(() => localStorage.setItem('tools', tools ? 'shown' : 'hidden'), [tools])
  useEffect(() => localStorage.setItem('boardView', live ? 'live' : 'board'), [live])
  useEffect(() => localStorage.setItem('toolsWidth', String(toolsWidth)), [toolsWidth])
  useEffect(() => localStorage.setItem('sidebarWidth', String(sidebarWidth)), [sidebarWidth])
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
    open(id)
  })
  const addProject = () => attempt(async () => {
    const project = await api.addProject()
    if (!project) return
    await loadProjects()
    open(project.conversations[0]?.id ?? (await api.createConversation(project.id)))
    await loadProjects()
  })

  const drag = (e: React.PointerEvent<HTMLDivElement>, onMove: (distance: number) => void): void => {
    const start = e.clientX, handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent): void => onMove(m.clientX - start)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), { once: true })
  }
  const resizeChat = (e: React.PointerEvent<HTMLDivElement>): void => {
    const limit = e.currentTarget.parentElement!.clientWidth - 340, width = Math.min(chatWidth, limit)
    drag(e, (distance) => setChatWidth(Math.max(360, Math.min(limit, width + distance))))
  }
  const resizeSidebar = (e: React.PointerEvent<HTMLDivElement>): void => {
    const width = e.currentTarget.parentElement!.offsetWidth
    drag(e, (distance) => setSidebarWidth(Math.max(240, Math.min(480, width + distance))))
  }
  const resizeTools = (e: React.PointerEvent<HTMLDivElement>): void => {
    const width = e.currentTarget.parentElement!.clientWidth
    drag(e, (distance) => setToolsWidth(Math.max(300, Math.min(900, width - distance))))
  }
  useEffect(() => localStorage.setItem('chatWidth', String(chatWidth)), [chatWidth])

  const project = projects?.find((p) => p.conversations.some((c) => c.id === selected))
  const page = projects?.find((p) => p.id === configured)
  const shownProject = page ?? project
  const git = useGit(shownProject?.id)
  if (!projects) return null
  const showTools = tools && shownProject !== undefined
  // A conversation can have its own agent and model for the orchestrator.
  const members = roles.map((r) => (r.kind === 'orchestrator' ? { ...r, ...snapshot?.conversation.orchestrator } : r))

  // An empty board says nothing. A document still opens beside the chat.
  const solo = snapshot?.tasks.length === 0 && !panel

  return (
    <div className={`app ${sidebar ? '' : 'no-sidebar'} ${showTools ? 'with-tools' : ''}`} style={{ '--side-width': `${sidebarWidth}px`, '--chat': `${chatWidth}px`, '--tools': `${toolsWidth}px` } as React.CSSProperties}>
      <Sidebar
        projects={projects} roles={roles} selected={page || usage ? null : selected} configured={page?.id} hidden={!sidebar}
        onOpen={open} onNew={newConversation} usage={usage} onUsage={() => { setConfigured(null); setUsage(true) }}
        onConfigure={(id) => { setUsage(false); setConfigured(id) }} onResize={resizeSidebar} onAddProject={addProject} onTeam={team}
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
      <div className={`stage ${snapshot && project ? (solo ? 'solo' : 'split') : ''}`} inert={!!page || usage}>
      {snapshot && project ? (
        <>
          <Chat key={snapshot.conversation.id} snapshot={snapshot} project={project} solo={solo} roles={members} agents={agents} attempt={attempt} git={git.info} onPanel={setPanel} onTeam={team} onTools={toggleTools} />
          {!solo && <div className="splitter" onPointerDown={resizeChat} />}
          {!solo && <BoardPane snapshot={snapshot} checks={!!project.checks?.length} live={live} onLive={setLive} roles={members} agents={agents} panel={panel} onPanel={setPanel} attempt={attempt} />}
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
      {page && <div className="stage"><ProjectSettings key={page.id} project={page} onChange={loadProjects} onClose={() => setConfigured(null)} attempt={attempt} /></div>}
      {usage && <div className="stage"><UsagePage projects={projects} roles={roles} agents={agents} onOpen={open} onClose={() => setUsage(false)} /></div>}
      {showTools && (
        <div className="tools-pane">
          <div className="splitter" onPointerDown={resizeTools} />
          <Tools project={shownProject} git={git} />
        </div>
      )}
      {/* Last, because a window drag area that comes later would cover it. */}
      <button className="icon sidebar-toggle" aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'} title={`${sidebar ? 'Hide' : 'Show'} sidebar (${shortcut('B')})`}
        aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={17} /></button>
      {shownProject && (
        <button className="icon tools-toggle" aria-label={tools ? 'Hide git and terminal' : 'Show git and terminal'} title={`${tools ? 'Hide' : 'Show'} git and terminal (${shortcut('J')})`}
          aria-expanded={tools} onClick={toggleTools}><PanelRight size={17} /></button>
      )}
    </div>
  )
}
