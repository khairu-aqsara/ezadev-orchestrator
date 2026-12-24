import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity, Ban, Check, ChevronRight, CircleCheck, CircleX, ClipboardList, FileDiff, Gauge, Hourglass, Info, LoaderCircle, type LucideIcon, MessageCircleQuestion, MessageSquare,
  PackageCheck, Reply, ThumbsUp, Undo2, X
} from 'lucide-react'
import type { Agent, DocumentKind, Role, Run, RunItem, Snapshot, Task, TaskDetail, TaskEvent, UsageRow } from '../../shared/types.ts'
import { api } from './api.ts'
import { Picture } from './Attachments.tsx'
import { Changes } from './Changes.tsx'
import { TaskSwitch, Track } from './BoardPane.tsx'
import { DOCUMENTS } from './Chat.tsx'
import { Markdown } from './Markdown.tsx'
import { BackgroundCommands, Elapsed, money, newTokens, RoleAvatar, RunAgent, short, ToolIcon } from './visuals.tsx'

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
/** With seconds, because an agent writes several responses in a minute, and with the day when that was not today. */
const moment = (iso: string): string => {
  const date = new Date(iso)
  const day = date.toDateString() === new Date().toDateString() ? '' : `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, `
  return day + date.toLocaleTimeString('en-GB')
}

/** The head stays in place while the body scrolls. */
function Shell({ icon: Icon, title, head, onClose, children }: { icon: LucideIcon; title: string; head?: ReactNode; onClose(): void; children: ReactNode }) {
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
      {head && <div className="panel-head">{head}</div>}
      {children}
    </div>
  )
}

export function DocumentPanel({ conversationId, kind, onClose }: { conversationId: number; kind: DocumentKind; onClose(): void }) {
  const [text, setText] = useState('')
  useEffect(() => void api.readDocument(conversationId, kind).then(setText), [conversationId, kind])
  return <Shell icon={DOCUMENTS[kind].icon} title={DOCUMENTS[kind].name} onClose={onClose}><div className="panel-body"><Markdown text={text} /></div></Shell>
}

type Attempt = (action: () => Promise<unknown>) => Promise<void>

export function ChangesPanel({ snapshot, attempt, onClose }: { snapshot: Snapshot; attempt: Attempt; onClose(): void }) {
  return <Shell icon={FileDiff} title="Changes" onClose={onClose}><div className="panel-body"><Changes snapshot={snapshot} attempt={attempt} /></div></Shell>
}

const percent = (part: number, whole: number): string => `${whole ? Math.round((part / whole) * 100) : 0}%`

export function UsagePanel({ usage, roles, agents, onClose }: { usage: UsageRow[]; roles: Role[]; agents: Agent[]; onClose(): void }) {
  const sum = (pick: (u: UsageRow) => number): number => usage.reduce((n, u) => n + pick(u), 0)
  const cost = sum((u) => u.cost), tokens = sum((u) => u.tokens), cached = sum((u) => u.cachedTokens)
  const mostCost = Math.max(...usage.map((u) => u.cost)), mostTokens = Math.max(...usage.map((u) => u.tokens))
  const rows = usage.toSorted((a, b) => b.cost - a.cost || newTokens(b) - newTokens(a))
  return (
    <Shell icon={Gauge} title="Cost and tokens" onClose={onClose}>
      <div className="panel-body"><div className="usage">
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
      </div></div>
    </Shell>
  )
}

export function TaskPanel({ taskId, snapshot, roles, agents, attempt, onSignOff, onReject, onClose }: { taskId: number; snapshot: Snapshot; roles: Role[]; agents: Agent[]; attempt: Attempt; onSignOff(task: Task): void; onReject(task: Task): void; onClose(): void }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null)
  const [tab, setTab] = useState<'activity' | 'changes' | 'task'>('activity')
  // The snapshot changes whenever an agent does something.
  useEffect(() => void api.taskDetail(taskId).then(setDetail), [taskId, snapshot])
  const body = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const measure = (): void => { const el = body.current; if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }
  // The latest response is at the bottom, so the view follows it until the user scrolls up.
  useLayoutEffect(() => {
    if (tab === 'activity' && atEnd.current && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [detail, tab])
  // Another width wraps the text again and moves the end.
  const loaded = detail !== null
  useEffect(() => {
    const el = body.current
    if (!el || tab !== 'activity') return
    const resized = new ResizeObserver(() => { if (atEnd.current) el.scrollTop = el.scrollHeight })
    resized.observe(el)
    return () => resized.disconnect()
  }, [loaded, tab])
  if (!detail) return null
  const { task, events, runs } = detail
  const show = (next: typeof tab): void => { atEnd.current = true; setTab(next) }
  const active = snapshot.activeRuns.find((r) => r.taskId === task.id)
  const head = (
    <>
      <div className="track-row">
        <Track task={task} roles={roles} running={runs.at(-1)?.status === 'running' && !active?.waiting} named />
        {task.held && !active && <span className="muted">This task is stopped.</span>}
        <TaskSwitch task={task} run={active} attempt={attempt} named />
      </div>
      <BackgroundCommands commands={active?.background ?? []} note={active?.waiting ? 'The agent waits until the end.' : 'The agent works on something else.'} />
      {task.status === 'signoff' && (
        <div className="signoff-bar">
          <p><strong>Waits for your sign-off</strong></p>
          <button onClick={() => onReject(task)}><Undo2 size={14} />Reject</button>
          <button className="primary" onClick={() => onSignOff(task)}><Check size={14} />Accept</button>
        </div>
      )}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'activity'} onClick={() => show('activity')}><Activity size={14} />Activity</button>
        <button role="tab" aria-selected={tab === 'changes'} onClick={() => show('changes')}><FileDiff size={14} />Changes</button>
        <button role="tab" aria-selected={tab === 'task'} onClick={() => show('task')}><ClipboardList size={14} />Task and history</button>
      </div>
    </>
  )
  return (
    <Shell icon={ClipboardList} title={`T${task.seq} ${task.title}`} head={head} onClose={onClose}>
      {/* A run that the user opens or closes changes the height without a scroll. */}
      <div key={tab} className="panel-body" ref={body} onScroll={measure} onClick={() => requestAnimationFrame(measure)}>
      {tab === 'activity' ? (
        runs.length ? runs.map((r, i) => <RunView key={r.id} run={r} roles={roles} agents={agents} waiting={active?.id === r.id && active.waiting} open={i === runs.length - 1} />)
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
      </div>
    </Shell>
  )
}

function RunView({ run, roles, agents, waiting, open }: { run: Run & { items: RunItem[] }; roles: Role[]; agents: Agent[]; waiting: boolean; open: boolean }) {
  const role = roles.find((r) => r.id === run.roleId)
  const State = waiting ? { name: 'Waiting', icon: Hourglass } : RUN_STATES[run.status]
  return (
    <details className="run" open={open}>
      <summary>
        <ChevronRight size={14} className="chevron" />
        <RoleAvatar role={role} size={30} busy={run.status === 'running' && !waiting} />
        <span className="run-who">
          <span><strong>{role?.name ?? (run.purpose === 'check' ? 'Checks' : run.roleId)}</strong> {PURPOSES[run.purpose]}</span>
          <RunAgent run={run} agents={agents} />
        </span>
        <span className={`run-state ${waiting ? 'waiting' : run.status}`}><State.icon size={14} />{State.name}{run.status === 'running' ? <Elapsed since={run.startedAt} /> : <time>{time(run.startedAt)}</time>}</span>
        {run.tokens > 0 && <span className="run-tokens" title={`${short(run.cachedTokens)} more from the cache, ${short(run.outputTokens)} written`}>{short(newTokens(run))} tokens</span>}
      </summary>
      {run.items.map((item, i) => (
        <Fragment key={item.id}>
          {/* Tool calls belong to the response above them, and a thought to the response after it. */}
          {(i === 0 || (item.kind !== 'tool' && run.items[i - 1].kind !== 'thought')) && <p className="response-time"><time dateTime={item.createdAt}>{moment(item.createdAt)}</time></p>}
          {item.kind === 'tool'
            ? <p className={`tool ${item.status}`}><ToolIcon text={item.text} size={14} /><code>{item.text}</code></p>
            : <div className={item.kind}><Markdown text={item.text} /></div>}
          {item.images.length > 0 && (
            <div className="attachments">
              {item.images.map((a, n) => <Picture key={a.path} name={a.name} mime={a.mime} read={() => api.readRunImage(item.id, n)} />)}
            </div>
          )}
        </Fragment>
      ))}
      {run.error && <p className="run-error"><CircleX size={14} /><span>{run.error}</span></p>}
    </details>
  )
}
