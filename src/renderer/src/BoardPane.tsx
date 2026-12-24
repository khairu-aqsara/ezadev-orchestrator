import { type DragEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { Check, CornerDownRight, FileDiff, FileLock2, Gauge, ListChecks, MessageCircleQuestion, OctagonAlert, Pause, Play, Square, Undo2 } from 'lucide-react'
import { isSettled, isStarted, overlaps } from '../../shared/scope.ts'
import type { ActiveRun, Agent, Role, Snapshot, Task, TaskStatus, UsageRow } from '../../shared/types.ts'
import { api } from './api.ts'
import type { Panel } from './App.tsx'
import { Live } from './Live.tsx'
import { ChangesPanel, DocumentPanel, TaskPanel, UsagePanel } from './Panels.tsx'
import { CardCommands, COLUMN_ICONS, Elapsed, hueOf, lastLine, RoleAvatar, RunAgent, ToolIcon, newTokens, short } from './visuals.tsx'

const COLUMNS: { name: string; tone: string; statuses: TaskStatus[]; optional?: boolean }[] = [
  { name: 'Todo', tone: 'todo', statuses: ['todo'] },
  { name: 'In Progress', tone: 'progress', statuses: ['in_progress'] },
  { name: 'Waiting', tone: 'waiting', statuses: ['needs_discussion', 'blocked'], optional: true },
  { name: 'On Review', tone: 'review', statuses: ['in_review'] },
  { name: 'Sign-off', tone: 'signoff', statuses: ['signoff'] },
  { name: 'Rejected', tone: 'rejected', statuses: ['rejected'] },
  { name: 'Done', tone: 'done', statuses: ['done', 'cancelled'] }
]

interface Props {
  snapshot: Snapshot
  roles: Role[]
  agents: Agent[]
  /** The project has check commands. */
  checks: boolean
  /** Shows the moves of the tasks in place of the columns. */
  live: boolean
  onLive(live: boolean): void
  panel: Panel
  onPanel(panel: Panel): void
  attempt(action: () => Promise<unknown>): Promise<void>
}

export function TokensButton({ usage, onPanel }: { usage: UsageRow[]; onPanel(panel: Panel): void }) {
  const tokens = usage.reduce((n, u) => n + newTokens(u), 0)
  return tokens > 0 && <button title="Tokens of this request, by member and model" onClick={() => onPanel({ type: 'usage' })}><Gauge size={14} />{short(tokens)} tokens</button>
}

export function BoardPane({ snapshot, checks, live, onLive, roles, agents, panel, onPanel, attempt }: Props) {
  const { tasks, conversation } = snapshot
  const counted = tasks.filter((t) => t.status !== 'cancelled')
  const done = counted.filter((t) => t.status === 'done').length
  const open = done < counted.length
  const [dragged, setDragged] = useState<Task | null>(null)
  const [rejecting, setRejecting] = useState<Task | null>(null)
  const signOff = (task: Task) => attempt(() => api.signOff(task.id))
  /** What a drop on a column does with the dragged task. Other columns take nothing. */
  const drops: Record<string, (task: Task) => unknown> = { done: signOff, rejected: setRejecting }

  return (
    <aside className="board-pane">
      <header className="bar drag">
        {tasks.length > 0 && (
          <div className="segments" role="radiogroup" aria-label="View of the tasks">
            <button role="radio" aria-checked={!live} title="Tasks by status" onClick={() => onLive(false)}>Board</button>
            <button role="radio" aria-checked={live} title="Who works on what, and how tasks move" onClick={() => onLive(true)}>Live</button>
          </div>
        )}
        <div className="titles">
          {!tasks.length && <h1>Board</h1>}
          {counted.length > 0 && (
            <span className="board-progress" title={`${done} of ${counted.length} done`}>
              <span className="meter"><span style={{ width: `${(done / counted.length) * 100}%` }} /></span>{done} of {counted.length} done
            </span>
          )}
        </div>
        <TokensButton usage={snapshot.usage} onPanel={onPanel} />
        {tasks.length > 0 && <button title="Changes of this request" onClick={() => onPanel({ type: 'changes' })}><FileDiff size={14} />Changes</button>}
        {conversation.phase === 'running' && open && <button title="Pause the team" onClick={() => attempt(() => api.pauseWork(conversation.id))}><Pause size={14} />Pause</button>}
        {conversation.phase === 'paused' && open && <button className="primary" title="Resume the team" onClick={() => attempt(() => api.startWork(conversation.id))}><Play size={14} />Resume</button>}
      </header>
      {tasks.length > 0 && live && <Live snapshot={snapshot} roles={roles} agents={agents} checks={checks} onPanel={onPanel} />}
      {tasks.length > 0 && !live && (
        <>
          <TeamStrip snapshot={snapshot} roles={roles} onPanel={onPanel} />
          <div className="board">
            {COLUMNS.map((column) => {
              const items = tasks.filter((t) => column.statuses.includes(t.status))
              if (column.optional && !items.length) return null
              const Icon = COLUMN_ICONS[column.tone]
              return (
                <section key={column.name} className={`column ${column.tone} ${items.length ? '' : 'vacant'} ${dragged && drops[column.tone] ? 'target' : ''}`}
                  {...(dragged && drops[column.tone] && {
                    onDragOver: (e: DragEvent) => { e.preventDefault(); e.currentTarget.classList.add('over') },
                    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.classList.remove('over') },
                    onDrop: (e: DragEvent) => { e.preventDefault(); e.currentTarget.classList.remove('over'); setDragged(null); drops[column.tone](dragged) }
                  })}>
                  <h2><Icon size={15} /><span>{column.name}</span>{items.length > 0 && <span className="count">{items.length}</span>}</h2>
                  <div className="cards">
                    {items.map((t) => <Card key={t.id} attempt={attempt} task={t} snapshot={snapshot} roles={roles} agents={agents} onOpen={() => onPanel({ type: 'task', id: t.id })} onDrag={setDragged} />)}
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}
      {panel?.type === 'task' && <TaskPanel key={panel.id} taskId={panel.id} snapshot={snapshot} roles={roles} agents={agents} attempt={attempt} onSignOff={signOff} onReject={setRejecting} onClose={() => onPanel(null)} />}
      {panel?.type === 'changes' && <ChangesPanel snapshot={snapshot} attempt={attempt} onClose={() => onPanel(null)} />}
      {panel?.type === 'usage' && <UsagePanel usage={snapshot.usage} roles={roles} agents={agents} onClose={() => onPanel(null)} />}
      {panel?.type === 'document' && <DocumentPanel conversationId={conversation.id} kind={panel.kind} onClose={() => onPanel(null)} />}
      {rejecting && <RejectDialog task={rejecting} onClose={() => setRejecting(null)}
        onReject={(text) => attempt(() => api.sendBack(conversation.id, [{ taskId: rejecting.id, text }]))} />}
    </aside>
  )
}

/** The assignee gets the reason, so a rejection needs one. */
function RejectDialog({ task, onReject, onClose }: { task: Task; onReject(text: string): Promise<void>; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState('')
  useEffect(() => dialog.current?.showModal(), [])
  const submit = (e: FormEvent) => { e.preventDefault(); void onReject(text.trim()); onClose() }
  return (
    <dialog ref={dialog} className="reject" onClose={onClose} aria-label={`Reject T${task.seq}`}>
      <form onSubmit={submit}>
        <h2>Reject T{task.seq} {task.title}</h2>
        <textarea autoFocus rows={4} value={text} aria-label="What must change" placeholder="What must change?" onChange={(e) => setText(e.target.value)} />
        <p className="muted">The assignee gets this text and fixes the task. Then the checks and the gates run again.</p>
        <div className="row"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!text.trim()}><Undo2 size={14} />Reject</button></div>
      </form>
    </dialog>
  )
}

/** Who is on this request, and what each member does right now. */
function TeamStrip({ snapshot, roles, onPanel }: Pick<Props, 'snapshot' | 'roles' | 'onPanel'>) {
  const { tasks, activeRuns } = snapshot
  const members = roles.filter((r) => r.kind === 'orchestrator' || tasks.some((t) => t.roleId === r.id || t.gates.includes(r.id)))
  return (
    <div className="team-strip" aria-label="Team activity">
      {members.flatMap((role) => {
        const runs = activeRuns.filter((r) => r.roleId === role.id)
        return (runs.length ? runs : [undefined]).map((run) => ({ role, run }))
      }).map(({ role, run }) => {
        const task = tasks.find((t) => t.id === run?.taskId)
        const state = task && run ? `${run.waiting ? 'Waiting,' : run.purpose === 'review' ? 'Reviewing' : 'Working on'} T${task.seq}` : 'Planning'
        return (
          <button key={run?.id ?? role.id} className={`member ${hueOf(role)} ${run ? 'active' : ''}`} aria-label={`${role.name}: ${run ? state : 'idle'}`} disabled={!task}
            title={run ? `${run.agentLabel}${run.model && `, ${run.model}`}` : `${role.name} is idle`} onClick={() => task && onPanel({ type: 'task', id: task.id })}>
            <RoleAvatar role={role} size={28} busy={!!run && !run.waiting} />
            {run && <span><strong>{role.name}</strong><small>{state}</small></span>}
          </button>
        )
      })}
    </div>
  )
}

/** Stops the task that runs, or resumes the one that the user stopped. */
export function TaskSwitch({ task, run, attempt, named = false }: { task: Task; run: ActiveRun | undefined; attempt: Props['attempt']; named?: boolean }) {
  const stop = (): void => {
    const lost = run!.background.map((c) => c.title).join('\n')
    if (!lost || confirm(`Stop T${task.seq}? What it runs in the background ends too:\n\n${lost}`)) void attempt(() => api.stopTask(task.id))
  }
  const look = named ? '' : 'icon task-switch'
  if (task.held)
    return run ? <span className={named ? 'muted' : 'task-switch muted'}>Stopping</span>
      : <button className={named ? 'primary' : look} aria-label={`Resume T${task.seq}`} title="Resume this task" onClick={() => attempt(() => api.resumeTask(task.id))}><Play size={13} />{named && 'Resume task'}</button>
  if (!run || isSettled(task)) return null
  return <button className={look} aria-label={`Stop T${task.seq}`} title="Stop this task. The others go on." onClick={stop}><Square size={11} fill="currentColor" />{named && 'Stop task'}</button>
}

function Card({ task, snapshot, roles, agents, attempt, onOpen, onDrag }: { attempt: Props['attempt']; task: Task; snapshot: Snapshot; roles: Role[]; agents: Agent[]; onOpen(): void; onDrag(task: Task | null): void }) {
  const run = snapshot.activeRuns.find((r) => r.taskId === task.id)
  const waitsFor = task.status === 'todo'
    ? snapshot.tasks.filter((t) => task.dependsOn.includes(t.seq) && !isSettled(t)) : []
  // Work that could go on, but another task has its files.
  const holders = snapshot.conversation.phase === 'running' && !run && !waitsFor.length && (task.status === 'todo' || task.parked)
    ? snapshot.tasks.filter((t) => t.id !== task.id && isStarted(t) && !t.parked && (!t.files.length || !task.files.length || overlaps(t.files, task.files))) : []
  const line = lastLine(run?.latest ?? null)
  return (
    <div className="card-slot" style={{ viewTransitionName: `card-${task.id}` }}>
    <button className={`card ${task.status} ${run ? 'live-card' : ''}`} onClick={onOpen} draggable={task.status === 'signoff' && !run}
      title={task.status === 'signoff' ? 'Drag to Done to accept it, or to Rejected to send it back' : undefined}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDrag(task) }} onDragEnd={() => onDrag(null)}>
      <span className="card-top">
        <span className="seq">T{task.seq}</span>
        {task.rejections > 0 && <span className="tag rejected" title={`Rejected ${task.rejections} times`}><Undo2 size={11} />{task.rejections}</span>}
        {task.held && !run && <span className="tag">Stopped</span>}
        {task.status === 'cancelled' && <span className="tag">{task.undone ? 'Undone' : 'Cancelled'}</span>}
        {task.status === 'in_review' && task.unchecked && <span className="tag" title="The app runs the checks of the project">Checks</span>}
        {task.status === 'needs_discussion' && <span className="tag waiting"><MessageCircleQuestion size={11} />Question</span>}
        {task.status === 'blocked' && <span className="tag rejected"><OctagonAlert size={11} />Blocked</span>}
      </span>
      <span className="card-title">{task.title}</span>
      {run && run.purpose !== 'check' && <RunAgent run={run} agents={agents} />}
      <span className="card-foot">
        <Track task={task} roles={roles} running={!!run && !run.waiting} />
        {waitsFor.length > 0
          ? <span className="meta" title="Starts after these tasks"><CornerDownRight size={12} />{waitsFor.map((t) => `T${t.seq}`).join(', ')}</span>
          : holders.length > 0
            ? <span className="meta" title="Waits for files that these tasks have"><FileLock2 size={12} />{holders.map((t) => `T${t.seq}`).join(', ')}</span>
            : <span className="meta" title="Acceptance criteria"><ListChecks size={13} />{task.criteria.length}</span>}
      </span>
      {run && <CardCommands run={run} />}
      {run && !run.waiting && (
        <span className="live">
          <ToolIcon text={line ?? ''} /><span className="shimmer ellipsis">{line ?? `${run.agentLabel} is starting`}</span><Elapsed since={run.startedAt} />
        </span>
      )}
    </button>
    {/* Next to the card, because a button cannot hold another one. */}
    <TaskSwitch task={task} run={run} attempt={attempt} />
    </div>
  )
}

/** The people a task passes through: its assignee, then each gate. */
export function Track({ task, roles, running, named = false }: { task: Task; roles: Role[]; running: boolean; named?: boolean }) {
  const stops = [task.roleId, ...task.gates]
  const handedOver = ['in_review', 'signoff', 'done'].includes(task.status)
  const at = task.status === 'signoff' || task.status === 'done' ? stops.length : handedOver ? task.gateIndex + 1 : 0
  return (
    <span className={`track ${named ? 'named' : ''}`}>
      {stops.map((id, i) => {
        const role = roles.find((r) => r.id === id)
        const state = i < at ? 'passed' : i === at && !['todo', 'cancelled'].includes(task.status) ? 'here' : 'ahead'
        return (
          <span key={i} className={`stop ${state}`}>
            <span className="face"><RoleAvatar role={role} size={named ? 30 : 24} busy={i === at && running && !task.unchecked} />{state === 'passed' && <i className="tick"><Check size={8} strokeWidth={4} /></i>}</span>
            {named && <small>{role?.name ?? id}</small>}
          </span>
        )
      })}
    </span>
  )
}

