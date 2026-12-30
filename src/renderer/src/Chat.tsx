import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp, Bug, Check, CheckCheck, DraftingCompass, FileText, GitBranch, Info, ChevronDown, ListChecks, type LucideIcon, OctagonAlert, Paperclip, Rocket, Scale, ShieldAlert, Square, Undo2, Wrench, X
} from 'lucide-react'
import type { Agent, Approval, DocumentKind, Project, Role, Snapshot, Upload } from '../../shared/types.ts'
import { AgentFields, useAgentOptions } from './AgentFields.tsx'
import { TokensButton } from './BoardPane.tsx'
import { api } from './api.ts'
import { prepare, Sent, Uploads } from './Attachments.tsx'
import type { Panel } from './App.tsx'
import { Markdown } from './Markdown.tsx'
import { Picker } from './Picker.tsx'
import { branchName, type Git } from './Tools.tsx'
import { AgentMark, BackgroundCommands, Elapsed, lastLine, PHASES, RoleAvatar } from './visuals.tsx'
import { shortcut } from './platform.ts'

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
  /** The board is hidden, so its header is too. */
  solo: boolean
  roles: Role[]
  agents: Agent[]
  attempt(action: () => Promise<unknown>): Promise<void>
  onPanel(panel: Panel): void
  onTeam(): void
  git: Git
  onTools(): void
}

export function Chat({ snapshot, project, solo, roles, agents, attempt, git: { info: git, refresh }, onPanel, onTeam, onTools }: Props) {
  const { conversation, messages, documents, approvals, activeRuns, tasks, background } = snapshot
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<Upload[]>([])
  const [dropping, setDropping] = useState(false)
  const { options, load } = useAgentOptions()
  const list = useRef<HTMLDivElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const atEnd = useRef(true)
  const thinking = activeRuns.find((r) => r.purpose === 'plan')
  const orchestrator = roles.find((r) => r.kind === 'orchestrator')
  const agent = agents.find((a) => a.id === orchestrator?.agentId)
  const backup = agents.find((a) => a.id === snapshot.backup?.agentId)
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
    if (!text && !files.length) return
    atEnd.current = true
    void attempt(async () => {
      await api.sendMessage(conversation.id, text, files)
      setDraft('')
      setFiles([])
    })
  }
  const attach = (chosen: FileList): void => {
    const list = [...chosen] // The input empties its own list when it is reset.
    void attempt(async () => {
      for (const file of list) {
        const upload = await prepare(file)
        setFiles((f) => [...f, upload])
      }
    })
    input.current?.focus()
  }

  return (
    <main className={`chat ${dropping ? 'dropping' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={(e) => { e.preventDefault(); setDropping(false); attach(e.dataTransfer.files) }}>
      <header className="bar drag">
        <div className="titles">
          <h1 className="ellipsis" title={project.path}>{conversation.title || 'New conversation'}</h1>
          <span className={`phase ${conversation.phase}`}><Phase.icon size={13} />{Phase.name}</span>
        </div>
        {documents.map(({ kind }) => {
          const { name, icon: Icon } = DOCUMENTS[kind]
          return <button key={kind} className="soft" onClick={() => onPanel({ type: 'document', kind })}><Icon size={14} />{name}</button>
        })}
        {solo && <TokensButton usage={snapshot.usage} onPanel={onPanel} />}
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
          if (m.author === 'user') return <article key={m.id} className="user"><Sent message={m} attempt={attempt} />{m.text && <p>{m.text}</p>}</article>
          return (
            <article key={m.id} className="orchestrator">
              {messages[i - 1]?.author === 'orchestrator' ? <span className="gutter" /> : <RoleAvatar role={orchestrator} size={28} />}
              {m.attachments.length ? <Sent message={m} attempt={attempt} /> : <Markdown text={m.text} />}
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
        <BackgroundCommands commands={background}>
          {!thinking && <button className="soft" onClick={() => attempt(() => api.stopBackground(conversation.id))}><Square size={11} fill="currentColor" />Stop</button>}
        </BackgroundCommands>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          <Uploads files={files} onRemove={(file) => setFiles((f) => f.filter((x) => x !== file))} />
          <textarea ref={input} rows={1} value={draft} aria-label="Message to the orchestrator" placeholder="Message the orchestrator"
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => { if (e.clipboardData.files.length && !e.clipboardData.types.includes('text/plain')) { e.preventDefault(); attach(e.clipboardData.files) } }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          <div className="row">
            <input ref={chooser} type="file" hidden multiple onChange={(e) => { attach(e.target.files!); e.target.value = '' }} />
            <button type="button" className="icon" aria-label="Attach files" title="Attach files" onClick={() => chooser.current?.click()}><Paperclip size={16} /></button>
            <button type="button" className="agent-chip" title="Change the model" popoverTarget="orchestrator-model">
              <AgentMark agent={backup ?? agent} /><span className="ellipsis">{backup ? `${backup.label} · backup` : <>{agent?.label ?? 'No agent chosen'}{orchestrator?.model && ` · ${orchestrator.model}`}</>}</span><ChevronDown size={13} />
            </button>
            {git && (
              <button type="button" className="agent-chip branch-chip" title={`Branch ${branchName(git)}${git.files.length ? `, ${git.files.length} uncommitted` : ''}. Create a branch`} popoverTarget="branch-menu">
                <GitBranch size={13} /><span className="ellipsis">{branchName(git)}</span>{git.files.length > 0 && <i aria-label="Uncommitted files" />}
              </button>
            )}
            <button className="send" disabled={!draft.trim() && !files.length} aria-label="Send" title="Send"><ArrowUp size={18} strokeWidth={2.4} /></button>
          </div>
        </form>
        {git && <BranchMenu from={branchName(git)} title={conversation.title} onTools={onTools}
          onOpen={() => api.branches(conversation.projectId)}
          onGo={(method, name) => attempt(async () => { await api[method](conversation.id, name); document.getElementById('branch-menu')?.hidePopover(); refresh() })} />}
        {/* Outside the form, because Enter in the model filter would send the message. */}
        {orchestrator && (
          <section id="orchestrator-model" className="model-menu" popover="auto" aria-label="Model for this conversation"
            onToggle={(e) => { if (e.newState === 'open') load(orchestrator.agentId) }}>
            <h2>Model for this conversation</h2>
            <AgentFields value={orchestrator} agents={agents} known={options[orchestrator.agentId]} onRetry={() => load(orchestrator.agentId, true)}
              onPick={(choice) => { load(choice.agentId); void attempt(() => api.setOrchestrator(conversation.id, choice)) }} />
            <p className="muted">Applies from your next message.</p>
            {backup && (
              <div className="row">
                <p className="muted">{backup.label} continues now, because {agent?.label ?? 'the chosen agent'} failed.</p>
                <button type="button" className="soft" onClick={() => attempt(() => api.setOrchestrator(conversation.id, conversation.orchestrator))}>Go back to {agent?.label ?? 'it'}</button>
              </div>
            )}
            <div className="row">
              <button type="button" className="soft" onClick={onTeam}>Team settings</button>
              {conversation.orchestrator && <button type="button" className="soft" onClick={() => attempt(() => api.setOrchestrator(conversation.id, null))}>Use the team's choice</button>}
            </div>
          </section>
        )}
      </div>
    </main>
  )
}

/** The title as a branch name, in letters that each git host accepts. */
const branchFrom = (title: string): string =>
  title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-+|-+$/g, '')

interface BranchMenuProps {
  from: string
  title: string
  onOpen(): Promise<string[]>
  onGo(method: 'createBranch' | 'switchBranch', name: string): Promise<void>
  onTools(): void
}

function BranchMenu({ from, title, onOpen, onGo, onTools }: BranchMenuProps) {
  const [branches, setBranches] = useState<string[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const go = async (method: 'createBranch' | 'switchBranch', name: string): Promise<void> => {
    setBusy(true)
    await onGo(method, name)
    setBusy(false)
  }
  return (
    <section id="branch-menu" className="model-menu branch-menu" popover="auto" aria-label="Branch"
      onToggle={(e) => { if (e.newState === 'open') { setName(branchFrom(title)); field.current?.focus(); void onOpen().then(setBranches, () => setBranches([])) } }}>
      {branches.some((b) => b !== from) && <>
        <h2>Switch branch</h2>
        <Picker value={from} choices={busy ? null : branches.map((b) => ({ value: b, name: b }))} onPick={(b) => void go('switchBranch', b)} />
      </>}
      <h2>New branch</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void go('createBranch', name.trim()) }}>
        <input ref={field} value={name} aria-label="Branch name" placeholder="Branch name" spellCheck={false} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={busy || !name.trim()}><GitBranch size={14} />Create</button>
      </form>
      <p className="muted">Starts from {from} and switches to it. Uncommitted changes stay in your files.</p>
      <div className="row"><button type="button" className="soft" popoverTarget="branch-menu" popoverTargetAction="hide" onClick={onTools}>Show or hide git and terminal ({shortcut('J')})</button></div>
    </section>
  )
}

function Notice({ text }: { text: string }) {
  const [tone, Icon] = /\brejected\b/.test(text) ? ['rejected', Undo2] as const
    : /blocked|error|on hold/.test(text) ? ['blocked', OctagonAlert] as const : ['', Info] as const
  return <p className={`notice ${tone}`}><Icon size={14} /><span>{text}</span></p>
}

function ApprovalCard({ approval, snapshot, attempt }: { approval: Approval; snapshot: Snapshot } & Pick<Props, 'attempt'>) {
  const task = snapshot.tasks.find((t) => t.id === approval.taskId)
  const { rule } = approval
  const answer = (value: 'deny' | 'once' | 'always') => attempt(() => api.resolveApproval(approval.id, value))
  return (
    <section className="approval" role="alert">
      <header><span className="badge-icon"><ShieldAlert size={18} /></span>
        <p><strong>{approval.roleName} needs your permission</strong><span>{task ? `T${task.seq} ${task.title}` : 'For the plan'}</span></p></header>
      <pre>{approval.detail === '{}' ? approval.title : approval.detail}</pre>
      {rule && <p className="scope">“Always allow” covers {rule.kind === 'command' ? 'this exact command'
        : <>{rule.kind === 'tool' ? 'every use of' : 'every edit in'} <code>{rule.value}</code></>}, for all members in this project.</p>}
      <div className="row">
        <button onClick={() => answer('deny')}><X size={14} />Deny</button>
        {rule && <button onClick={() => answer('always')}><CheckCheck size={14} />Always allow</button>}
        <button className="primary" onClick={() => answer('once')}><Check size={14} />Allow once</button>
      </div>
    </section>
  )
}
