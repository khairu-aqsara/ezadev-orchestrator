import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity, Ban, Check, ChevronRight, CircleCheck, CircleX, ClipboardList, FileDiff, Gauge, Info, LoaderCircle, type LucideIcon, MessageCircleQuestion, MessageSquare,
  PackageCheck, Reply, ThumbsUp, Undo2, X
} from 'lucide-react'
import type { Agent, DocumentKind, Role, Run, RunItem, Snapshot, Task, TaskDetail, TaskEvent, UsageRow } from '../../shared/types.ts'
import { api } from './api.ts'
import { Changes } from './Changes.tsx'
import { Track } from './BoardPane.tsx'
import { DOCUMENTS } from './Chat.tsx'
import { Markdown } from './Markdown.tsx'
import { Elapsed, money, newTokens, RoleAvatar, RunAgent, short, ToolIcon } from './visuals.tsx'

const EVENTS: Record<TaskEvent['type'], { verb: string; icon: LucideIcon }> = {
  comment: { verb: 'commented', icon: MessageSquare }, handover: { verb: 'handed over', icon: PackageCheck },
  approved: { verb: 'approved', icon: ThumbsUp }, rejected: { verb: 'rejected', icon: Undo2 },
  question: { verb: 'asked', icon: MessageCircleQuestion }, answer: { verb: 'answered', icon: Reply }, system: { verb: 'noted', icon: Info }
}
const PURPOSES: Record<Run['purpose'], string> = { plan: 'planning', work: 'working', check: 'by the app', review: 'reviewing' }
const RUN_STATES: Record<Run['status'], { name: string; icon: LucideIcon }> = {
  running: { name: 'In progress', icon: LoaderCircle }, finished: { name: 'Finished', icon: CircleCheck },
  failed: { name: 'Failed', icon: CircleX }, cancelled: { name: 'Stopped', icon: Ban }
}
const time = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

function Shell({ icon: Icon, title, onClose, children }: { icon: LucideIcon; title: string; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const close = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])
  return (
    <div className="panel" role="dialog" aria-label={title}>
      <header className="bar drag">
        <Icon size={16} className="muted-icon" /><h1 className="ellipsis">{title}</h1>
        <button className="icon" onClick={onClose} aria-label="Close" title="Close (Esc)"><X size={17} /></button>
      </header>
      <div className="panel-body">{children}</div>
    </div>
  )
}

export function DocumentPanel({ conversationId, kind, onClose }: { conversationId: number; kind: DocumentKind; onClose(): void }) {
  const [text, setText] = useState('')
  useEffect(() => void api.readDocument(conversationId, kind).then(setText), [conversationId, kind])
  return <Shell icon={DOCUMENTS[kind].icon} title={DOCUMENTS[kind].name} onClose={onClose}><Markdown text={text} /></Shell>
}

type Attempt = (action: () => Promise<unknown>) => Promise<void>

export function ChangesPanel({ snapshot, attempt, onClose }: { snapshot: Snapshot; attempt: Attempt; onClose(): void }) {
  return <Shell icon={FileDiff} title="Changes" onClose={onClose}><Changes snapshot={snapshot} attempt={attempt} /></Shell>
}

const percent = (part: number, whole: number): string => `${whole ? Math.round((part / whole) * 100) : 0}%`

export function UsagePanel({ usage, roles, agents, onClose }: { usage: UsageRow[]; roles: Role[]; agents: Agent[]; onClose(): void }) {
  const sum = (pick: (u: UsageRow) => number): number => usage.reduce((n, u) => n + pick(u), 0)
  const cost = sum((u) => u.cost), tokens = sum((u) => u.tokens), cached = sum((u) => u.cachedTokens)
  const mostCost = Math.max(...usage.map((u) => u.cost)), mostTokens = Math.max(...usage.map((u) => u.tokens))
  const rows = usage.toSorted((a, b) => b.cost - a.cost || newTokens(b) - newTokens(a))
  return (
    <Shell icon={Gauge} title="Cost and tokens" onClose={onClose}>
      <div className="usage">
        <dl className="totals">
          <div className="main"><dt>Estimated cost</dt><dd>{money(cost)}</dd><dd>at API prices</dd></div>
          <div><dt>New tokens</dt><dd>{short(sum(newTokens))}</dd><dd>{short(sum((u) => u.outputTokens))} written</dd></div>
          <div><dt>From cache</dt><dd>{short(cached)}</dd><dd>{percent(cached, tokens)} of all tokens</dd></div>
          <div><dt>Runs</dt><dd>{sum((u) => u.runs)}</dd><dd>by {new Set(usage.map((u) => u.roleId)).size} members</dd></div>
        </dl>
        <div className="legend"><h3>By member and model</h3><span><i />New tokens</span><span><i className="cached" />From cache</span></div>
        <ul>
          {rows.map((u) => {
            const role = roles.find((r) => r.id === u.roleId)
            return (
              <li key={`${u.roleId} ${u.agentLabel} ${u.model}`}>
                <RoleAvatar role={role} size={38} />
                <div className="who"><p><strong>{role?.name ?? u.roleId}</strong> <span>{u.runs} {u.runs === 1 ? 'run' : 'runs'}</span></p><RunAgent run={u} agents={agents} /></div>
                <div className="measure">
                  {/* Runs from before the app stored costs have none. */}
                  <p>{u.cost > 0 ? <><strong>{money(u.cost)}</strong> <span>{percent(u.cost, cost)} of the cost</span></> : <span>Cost not reported</span>}</p>
                  <div className="bar-track">{u.cost > 0 && <i style={{ width: `${(u.cost / mostCost) * 100}%` }} />}</div>
                </div>
                <div className="measure">
                  <p><strong>{short(newTokens(u))}</strong> <span>new, {short(u.cachedTokens)} from cache, {short(u.outputTokens)} written</span></p>
                  <div className="bar-track">
                    <i style={{ width: `${(newTokens(u) / mostTokens) * 100}%` }} title={`${short(newTokens(u))} new tokens`} />
                    {u.cachedTokens > 0 && <i className="cached" style={{ width: `${(u.cachedTokens / mostTokens) * 100}%` }} title={`${short(u.cachedTokens)} tokens from the cache`} />}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
        <p className="muted">New tokens are what the model read for the first time and what it wrote. Text from the cache costs only a small part. The tokens of a turn that was stopped or failed are missing. The cost is an estimate of the agents, and a subscription does not bill it.</p>
      </div>
    </Shell>
  )
}

export function TaskPanel({ taskId, snapshot, roles, agents, attempt, onSignOff, onReject, onClose }: { taskId: number; snapshot: Snapshot; roles: Role[]; agents: Agent[]; attempt: Attempt; onSignOff(task: Task): void; onReject(task: Task): void; onClose(): void }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null)
  const [tab, setTab] = useState<'activity' | 'changes' | 'task'>('activity')
  // The snapshot changes whenever an agent does something.
  useEffect(() => void api.taskDetail(taskId).then(setDetail), [taskId, snapshot])
  if (!detail) return null
  const { task, events, runs } = detail
  return (
    <Shell icon={ClipboardList} title={`T${task.seq} ${task.title}`} onClose={onClose}>
      <Track task={task} roles={roles} running={runs.at(-1)?.status === 'running'} named />
      {task.status === 'signoff' && (
        <div className="signoff-bar">
          <p><strong>Waits for your sign-off</strong></p>
          <button onClick={() => onReject(task)}><Undo2 size={14} />Reject</button>
          <button className="primary" onClick={() => onSignOff(task)}><Check size={14} />Accept</button>
        </div>
      )}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'activity'} onClick={() => setTab('activity')}><Activity size={14} />Activity</button>
        <button role="tab" aria-selected={tab === 'changes'} onClick={() => setTab('changes')}><FileDiff size={14} />Changes</button>
        <button role="tab" aria-selected={tab === 'task'} onClick={() => setTab('task')}><ClipboardList size={14} />Task and history</button>
      </div>
      {tab === 'activity' ? (
        runs.length ? runs.toReversed().map((r, i) => <RunView key={r.id} run={r} roles={roles} agents={agents} open={i === 0} />)
          : <p className="muted">Nobody has worked on this task yet.</p>
      ) : tab === 'changes' ? <Changes snapshot={snapshot} task={task} attempt={attempt} /> : (
        <>
          <Markdown text={task.description} />
          <h3>Acceptance criteria</h3>
          <ol className="criteria">
            {task.criteria.map((c, i) => <li key={i} className={task.status === 'signoff' || task.status === 'done' ? 'met' : ''}><CircleCheck size={16} /><Markdown text={c} /></li>)}
          </ol>
          <h3>Files</h3>
          {task.files.length ? <p className="files">{task.files.map((f) => <code key={f}>{f}</code>)}</p>
            : <p className="muted">Not declared, so this task runs alone.</p>}
          {events.length > 0 && <h3>History</h3>}
          <div className="timeline">
            {events.map((e) => {
              const { verb, icon: Icon } = EVENTS[e.type]
              return (
                <section key={e.id} className={`event ${e.type}`}>
                  <span className="event-icon"><Icon size={14} /></span>
                  <p><strong>{e.actor}</strong> {verb} <time>{time(e.createdAt)}</time></p>
                  <Markdown text={e.body} />
                </section>
              )
            })}
          </div>
        </>
      )}
    </Shell>
  )
}

function RunView({ run, roles, agents, open }: { run: Run & { items: RunItem[] }; roles: Role[]; agents: Agent[]; open: boolean }) {
  const role = roles.find((r) => r.id === run.roleId)
  const State = RUN_STATES[run.status]
  return (
    <details className="run" open={open}>
      <summary>
        <ChevronRight size={14} className="chevron" />
        <RoleAvatar role={role} size={30} busy={run.status === 'running'} />
        <span className="run-who">
          <span><strong>{role?.name ?? (run.purpose === 'check' ? 'Checks' : run.roleId)}</strong> {PURPOSES[run.purpose]}</span>
          <RunAgent run={run} agents={agents} />
        </span>
        <span className={`run-state ${run.status}`}><State.icon size={14} />{State.name}{run.status === 'running' ? <Elapsed since={run.startedAt} /> : <time>{time(run.startedAt)}</time>}</span>
        {run.tokens > 0 && <span className="run-tokens" title={`${short(run.cachedTokens)} more from the cache, ${short(run.outputTokens)} written`}>{short(newTokens(run))} tokens</span>}
      </summary>
      {run.error && <p className="run-error"><CircleX size={14} /><span>{run.error}</span></p>}
      {run.items.toReversed().map((i) => i.kind === 'tool'
        ? <p key={i.id} className={`tool ${i.status}`}><ToolIcon text={i.text} size={14} /><code>{i.text}</code></p>
        : <div key={i.id} className={i.kind}><Markdown text={i.text} /></div>)}
    </details>
  )
}
