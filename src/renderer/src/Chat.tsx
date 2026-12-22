import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp, Bug, Check, DraftingCompass, FileText, Info, ListChecks, type LucideIcon, OctagonAlert, Rocket, Scale, ShieldAlert, Square, Undo2, Wrench, X
} from 'lucide-react'
import type { Agent, Approval, DocumentKind, Project, Role, Snapshot } from '../../shared/types.ts'
import { api } from './api.ts'
import type { Panel } from './App.tsx'
import { Markdown } from './Markdown.tsx'
import { AgentMark, Elapsed, lastLine, PHASES, RoleAvatar } from './visuals.tsx'

export const DOCUMENTS: Record<DocumentKind, { name: string; icon: LucideIcon }> = {
  prd: { name: 'PRD', icon: FileText }, tech_spec: { name: 'Tech spec', icon: DraftingCompass }, decisions: { name: 'Decisions', icon: Scale }
}

const STARTERS: { icon: LucideIcon; name: string; text: string }[] = [
  { icon: Rocket, name: 'Start something new', text: 'I want to build a new app: ' },
  { icon: Wrench, name: 'Change this project', text: 'In this project, I want to change ' },
  { icon: Bug, name: 'Fix a bug', text: 'There is a bug: ' }
]

interface Props {
  snapshot: Snapshot
  project: Project
  roles: Role[]
  agents: Agent[]
  attempt(action: () => Promise<unknown>): Promise<void>
  onPanel(panel: Panel): void
  onTeam(): void
}

export function Chat({ snapshot, project, roles, agents, attempt, onPanel, onTeam }: Props) {
  const { conversation, messages, documents, approvals, activeRuns, tasks } = snapshot
  const [draft, setDraft] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const atEnd = useRef(true)
  const thinking = activeRuns.find((r) => r.purpose === 'plan')
  const orchestrator = roles.find((r) => r.kind === 'orchestrator')
  const agent = agents.find((a) => a.id === orchestrator?.agentId)
  const Phase = PHASES[conversation.phase]
  const open = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled')
  const planReady = conversation.phase === 'planning' && open.length > 0 && !thinking

  useLayoutEffect(() => {
    if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [messages, thinking, approvals.length, planReady])
  useLayoutEffect(() => {
    const el = input.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [draft])
  useEffect(() => input.current?.focus(), [])

  const send = (): void => {
    const text = draft.trim()
    if (!text) return
    atEnd.current = true
    void attempt(async () => {
      await api.sendMessage(conversation.id, text)
      setDraft('')
    })
  }

  return (
    <main className="chat">
      <header className="bar drag">
        <div className="titles">
          <h1 className="ellipsis" title={project.path}>{conversation.title || 'New conversation'}</h1>
          <span className={`phase ${conversation.phase}`}><Phase.icon size={13} />{Phase.name}</span>
        </div>
        {documents.map(({ kind }) => {
          const { name, icon: Icon } = DOCUMENTS[kind]
          return <button key={kind} className="soft" onClick={() => onPanel({ type: 'document', kind })}><Icon size={14} />{name}</button>
        })}
      </header>

      <div className="messages" ref={list}
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {messages.length === 0 && (
          <div className="empty">
            <RoleAvatar role={orchestrator} size={52} />
            <h2>What do you want to build?</h2>
            <p>The orchestrator asks until your request is clear, then writes the plan. The team starts after you approve it.</p>
            <div className="starters">
              {STARTERS.map((s) => (
                <button key={s.name} onClick={() => { setDraft(s.text); input.current?.focus() }}><s.icon size={18} /><span>{s.name}</span></button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => {
          if (m.author === 'system') return <Notice key={m.id} text={m.text} />
          if (m.author === 'user') return <article key={m.id} className="user">{m.text}</article>
          return (
            <article key={m.id} className="orchestrator">
              {messages[i - 1]?.author === 'orchestrator' ? <span className="gutter" /> : <RoleAvatar role={orchestrator} size={28} />}
              <Markdown text={m.text} />
            </article>
          )
        })}
        {thinking && (
          <div className="activity">
            <RoleAvatar role={orchestrator} size={28} busy />
            <span className="shimmer ellipsis">{lastLine(thinking.latest) ?? 'Reading your message'}</span>
            <Elapsed since={thinking.startedAt} />
            <button className="soft" onClick={() => attempt(() => api.stopOrchestrator(conversation.id))}><Square size={11} fill="currentColor" />Stop</button>
          </div>
        )}
      </div>

      <div className="dock">
        {approvals.map((a) => <ApprovalCard key={a.id} approval={a} snapshot={snapshot} attempt={attempt} />)}
        {planReady && (
          <section className="plan-ready">
            <span className="badge-icon"><ListChecks size={18} /></span>
            <p><strong>The plan is ready</strong><span>{open.length} {open.length === 1 ? 'task' : 'tasks'} on the board. Reply below to change it.</span></p>
            <button className="primary" onClick={() => attempt(() => api.startWork(conversation.id))}><Check size={15} />Approve and start</button>
          </section>
        )}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          <textarea ref={input} rows={1} value={draft} aria-label="Message to the orchestrator" placeholder="Message the orchestrator"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          <div className="row">
            <button type="button" className="agent-chip" title="Change the orchestrator in Settings" onClick={onTeam}>
              <AgentMark agent={agent} /><span className="ellipsis">{agent?.label ?? 'No agent chosen'}{orchestrator?.model && ` · ${orchestrator.model}`}</span>
            </button>
            <button className="send" disabled={!draft.trim()} aria-label="Send" title="Send"><ArrowUp size={18} strokeWidth={2.4} /></button>
          </div>
        </form>
      </div>
    </main>
  )
}

function Notice({ text }: { text: string }) {
  const [tone, Icon] = /\brejected\b/.test(text) ? ['rejected', Undo2] as const
    : /blocked|error|on hold/.test(text) ? ['blocked', OctagonAlert] as const : ['', Info] as const
  return <p className={`notice ${tone}`}><Icon size={14} /><span>{text}</span></p>
}

function ApprovalCard({ approval, snapshot, attempt }: { approval: Approval; snapshot: Snapshot } & Pick<Props, 'attempt'>) {
  const task = snapshot.tasks.find((t) => t.id === approval.taskId)
  const answer = (allow: boolean) => attempt(() => api.resolveApproval(approval.id, allow))
  return (
    <section className="approval" role="alert">
      <header><span className="badge-icon"><ShieldAlert size={18} /></span>
        <p><strong>{approval.roleName} needs your permission</strong><span>{task ? `T${task.seq} ${task.title}` : 'For the plan'}</span></p></header>
      <pre>{approval.detail === '{}' ? approval.title : approval.detail}</pre>
      <div className="row">
        <button onClick={() => answer(false)}><X size={14} />Deny</button>
        <button className="primary" onClick={() => answer(true)}><Check size={14} />Allow once</button>
      </div>
    </section>
  )
}
