import { Check, CornerDownRight, FileDiff, FileLock2, ListChecks, MessageCircleQuestion, OctagonAlert, Pause, Play, Undo2 } from 'lucide-react'
import { isStarted, overlaps } from '../../shared/scope.ts'
import type { Agent, Role, Snapshot, Task, TaskStatus } from '../../shared/types.ts'
import { api } from './api.ts'
import type { Panel } from './App.tsx'
import { ChangesPanel, DocumentPanel, TaskPanel } from './Panels.tsx'
import { COLUMN_ICONS, Elapsed, hueOf, lastLine, RoleAvatar, RunAgent, ToolIcon } from './visuals.tsx'

const COLUMNS: { name: string; tone: string; statuses: TaskStatus[]; optional?: boolean }[] = [
  { name: 'Todo', tone: 'todo', statuses: ['todo'] },
  { name: 'In Progress', tone: 'progress', statuses: ['in_progress'] },
  { name: 'Waiting', tone: 'waiting', statuses: ['needs_discussion', 'blocked'], optional: true },
  { name: 'On Review', tone: 'review', statuses: ['in_review'] },
  { name: 'Rejected', tone: 'rejected', statuses: ['rejected'] },
  { name: 'Done', tone: 'done', statuses: ['done', 'cancelled'] }
]

interface Props {
  snapshot: Snapshot
  roles: Role[]
  agents: Agent[]
  panel: Panel
  onPanel(panel: Panel): void
  attempt(action: () => Promise<unknown>): Promise<void>
}

export function BoardPane({ snapshot, roles, agents, panel, onPanel, attempt }: Props) {
  const { tasks, conversation } = snapshot
  const counted = tasks.filter((t) => t.status !== 'cancelled')
  const done = counted.filter((t) => t.status === 'done').length
  const open = done < counted.length

  return (
    <aside className="board-pane">
      <header className="bar drag">
        <div className="titles">
          <h1>Board</h1>
          {counted.length > 0 && (
            <span className="board-progress" title={`${done} of ${counted.length} done`}>
              <span className="meter"><span style={{ width: `${(done / counted.length) * 100}%` }} /></span>{done} of {counted.length} done
            </span>
          )}
        </div>
        {tasks.length > 0 && <button onClick={() => onPanel({ type: 'changes' })}><FileDiff size={14} />Changes</button>}
        {conversation.phase === 'running' && open && <button onClick={() => attempt(() => api.pauseWork(conversation.id))}><Pause size={14} />Pause</button>}
        {conversation.phase === 'paused' && open && <button className="primary" onClick={() => attempt(() => api.startWork(conversation.id))}><Play size={14} />Resume</button>}
      </header>
      {tasks.length === 0 ? (
        <div className="board-hint">
          <span className="ghost-columns" aria-hidden><i /><i /><i /></span>
          <h2>No tasks yet</h2>
          <p>Tasks appear here when the orchestrator has a plan.</p>
        </div>
      ) : (
        <>
          <TeamStrip snapshot={snapshot} roles={roles} onPanel={onPanel} />
          <div className="board">
            {COLUMNS.map((column) => {
              const items = tasks.filter((t) => column.statuses.includes(t.status))
              if (column.optional && !items.length) return null
              const Icon = COLUMN_ICONS[column.tone]
              return (
                <section key={column.name} className={`column ${column.tone} ${items.length ? '' : 'vacant'}`}>
                  <h2><Icon size={15} /><span>{column.name}</span>{items.length > 0 && <span className="count">{items.length}</span>}</h2>
                  <div className="cards">
                    {items.map((t) => <Card key={t.id} task={t} snapshot={snapshot} roles={roles} agents={agents} onOpen={() => onPanel({ type: 'task', id: t.id })} />)}
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}
      {panel?.type === 'task' && <TaskPanel key={panel.id} taskId={panel.id} snapshot={snapshot} roles={roles} agents={agents} attempt={attempt} onClose={() => onPanel(null)} />}
      {panel?.type === 'changes' && <ChangesPanel snapshot={snapshot} attempt={attempt} onClose={() => onPanel(null)} />}
      {panel?.type === 'document' && <DocumentPanel conversationId={conversation.id} kind={panel.kind} onClose={() => onPanel(null)} />}
    </aside>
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
        const state = task && run ? `${run.purpose === 'review' ? 'Reviewing' : 'Working on'} T${task.seq}` : 'Planning'
        return (
          <button key={run?.id ?? role.id} className={`member ${hueOf(role)} ${run ? 'active' : ''}`} aria-label={`${role.name}: ${run ? state : 'idle'}`} disabled={!task}
            title={run ? `${run.agentLabel}${run.model && `, ${run.model}`}` : `${role.name} is idle`} onClick={() => task && onPanel({ type: 'task', id: task.id })}>
            <RoleAvatar role={role} size={28} busy={!!run} />
            {run && <span><strong>{role.name}</strong><small>{state}</small></span>}
          </button>
        )
      })}
    </div>
  )
}

function Card({ task, snapshot, roles, agents, onOpen }: { task: Task; snapshot: Snapshot; roles: Role[]; agents: Agent[]; onOpen(): void }) {
  const run = snapshot.activeRuns.find((r) => r.taskId === task.id)
  const waitsFor = task.status === 'todo'
    ? snapshot.tasks.filter((t) => task.dependsOn.includes(t.seq) && t.status !== 'done' && t.status !== 'cancelled') : []
  // Work that could go on, but another task has its files.
  const holders = snapshot.conversation.phase === 'running' && !run && !waitsFor.length && (task.status === 'todo' || task.parked)
    ? snapshot.tasks.filter((t) => t.id !== task.id && isStarted(t) && !t.parked && (!t.files.length || !task.files.length || overlaps(t.files, task.files))) : []
  const line = lastLine(run?.latest ?? null)
  return (
    <button className={`card ${task.status} ${run ? 'live-card' : ''}`} onClick={onOpen} style={{ viewTransitionName: `card-${task.id}` }}>
      <span className="card-top">
        <span className="seq">T{task.seq}</span>
        {task.rejections > 0 && <span className="tag rejected" title={`Rejected ${task.rejections} times`}><Undo2 size={11} />{task.rejections}</span>}
        {task.status === 'cancelled' && <span className="tag">Cancelled</span>}
        {task.status === 'in_review' && task.unchecked && <span className="tag" title="The app runs the checks of the project">Checks</span>}
        {task.status === 'needs_discussion' && <span className="tag waiting"><MessageCircleQuestion size={11} />Question</span>}
        {task.status === 'blocked' && <span className="tag rejected"><OctagonAlert size={11} />Blocked</span>}
      </span>
      <span className="card-title">{task.title}</span>
      {run && run.purpose !== 'check' && <RunAgent run={run} agents={agents} />}
      <span className="card-foot">
        <Track task={task} roles={roles} running={!!run} />
        {waitsFor.length > 0
          ? <span className="meta" title="Starts after these tasks"><CornerDownRight size={12} />{waitsFor.map((t) => `T${t.seq}`).join(', ')}</span>
          : holders.length > 0
            ? <span className="meta" title="Waits for files that these tasks have"><FileLock2 size={12} />{holders.map((t) => `T${t.seq}`).join(', ')}</span>
            : <span className="meta" title="Acceptance criteria"><ListChecks size={13} />{task.criteria.length}</span>}
      </span>
      {run && (
        <span className="live">
          <ToolIcon text={line ?? ''} /><span className="shimmer ellipsis">{line ?? `${run.agentLabel} is starting`}</span><Elapsed since={run.startedAt} />
        </span>
      )}
    </button>
  )
}

/** The people a task passes through: its assignee, then each gate. */
export function Track({ task, roles, running, named = false }: { task: Task; roles: Role[]; running: boolean; named?: boolean }) {
  const stops = [task.roleId, ...task.gates]
  const handedOver = task.status === 'in_review' || task.status === 'done'
  const at = task.status === 'done' ? stops.length : handedOver ? task.gateIndex + 1 : 0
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

