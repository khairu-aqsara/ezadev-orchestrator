import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from 'react'
import { Archive, Hourglass, ListChecks, MessageCircle, UserRound } from 'lucide-react'
import type { ActiveRun, Agent, Role, Snapshot, Task } from '../../shared/types.ts'
import type { Panel } from './App.tsx'
import {
  type Activity, activityOf, along, ambient, arrange, type Beat, begin, type Box, CARD_HEIGHT, CHECKS, DONE, keyframes, ORCHESTRATOR, pathOf, type Place,
  type Point, routeOf, tell, USER, wire
} from './story.ts'
import { AgentMark, Elapsed, hueOf, lastLine, RoleAvatar } from './visuals.tsx'

const TOKEN = 38
const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const TONES: Record<Beat['tone'], string> = { go: '', back: 'hue-red', ask: 'hue-violet', good: 'hue-green' }

interface Props { snapshot: Snapshot; roles: Role[]; agents: Agent[]; checks: boolean; onPanel(panel: Panel): void }

/** The team as a map. Tasks travel along the wires from one member to the next. */
export function Live({ snapshot, roles, agents, checks, onPanel }: Props) {
  const { tasks, activeRuns } = snapshot
  const [story, dispatch] = useReducer(tell, snapshot, begin)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => dispatch({ type: 'snapshot', snapshot, roles, hidden: document.hidden }), [snapshot, roles])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])

  const { boxes, height } = useMemo(() => arrange(size.width, size.height, roles, checks), [size, roles, checks])
  const orchestrator = roles.find((r) => r.kind === 'orchestrator')
  const hue = (place: Place): string => place === USER ? 'hue-teal' : place === DONE ? 'hue-green' : place === ORCHESTRATOR ? hueOf(orchestrator) : hueOf(roles.find((r) => r.id === place))
  const open = tasks.filter((t) => t.status !== 'cancelled')
  const wires = new Set(open.flatMap((t) => routeOf(t, checks).slice(1).map((to, i, rest) => `${i ? rest[i - 1] : ORCHESTRATOR}>${to}`)))
  const curve = (from: Place, to: Place) => (boxes[from] && boxes[to] && from !== to ? wire(boxes[from], boxes[to]) : null)
  const playing = Object.values(story.queues).map((q) => q[0])

  // In a small window the map scrolls, so it follows the story.
  const target = playing.at(-1)
  useEffect(() => {
    const el = stage.current!, box = target && boxes[target.to]
    if (box && (box.y < el.scrollTop || box.y + box.h + 14 > el.scrollTop + el.clientHeight))
      el.scrollTo({ top: box.y + box.h / 2 - el.clientHeight / 2, behavior: still() ? 'auto' : 'smooth' })
  }, [target?.key])

  // A task that travels already has its slot at the end of the way.
  const at = new Map<Place, Task[]>()
  for (const t of open) {
    const beat = story.queues[t.id]?.[0], place = beat?.kind === 'move' ? beat.to : story.places[t.id]
    if (place) at.set(place, [...(at.get(place) ?? []), t])
  }
  const fits = (box: Box): number => Math.floor((box.w - 16) / TOKEN)

  return (
    <section className="story" aria-label="Live view of the team">
      <div className="story-stage" ref={stage}>
        {size.width > 0 && (
          <div className="story-map" style={{ height: Math.max(height, size.height) }}>
            <svg aria-hidden>
              {[...wires].map((key) => { const [from, to] = key.split('>'), c = curve(from, to); return c && <path key={key} d={pathOf(c)} /> })}
              {playing.map((b) => { const c = curve(b.from, b.to); return c && <path key={b.key} className={`lit ${TONES[b.tone] || hue(b.from)}`} d={pathOf(c)} /> })}
            </svg>
            {activeRuns.map((run) => {
              const task = tasks.find((t) => t.id === run.taskId)
              if (!task || run.waiting) return null
              const place = run.purpose === 'check' ? CHECKS : run.roleId
              const route = routeOf(task, checks), from = run.purpose === 'work' ? ORCHESTRATOR : route[route.lastIndexOf(place) - 1]
              const c = from && curve(from, place)
              return c && <Flow key={run.id} points={along(c)} hue={hue(place)} />
            })}
            {Object.entries(boxes).map(([place, box]) => (
              <Member key={place} place={place} box={box} hue={hue(place)} held={at.get(place)?.length ?? 0} snapshot={snapshot} agents={agents} role={place === ORCHESTRATOR ? orchestrator : roles.find((r) => r.id === place)}
                arrivals={story.arrivals[place] ?? 0} more={Math.max(0, (at.get(place)?.length ?? 0) - fits(box))} onPanel={onPanel} />
            ))}
            {open.map((task) => {
              const beat = story.queues[task.id]?.[0], place = beat?.kind === 'move' ? beat.to : story.places[task.id]
              const box = place && boxes[place]
              if (!box) return beat && <Skip key={beat.key} beat={beat} onLanded={(b) => dispatch({ type: 'landed', beat: b })} />
              const index = at.get(place)!.indexOf(task), c = beat && curve(beat.from, beat.to)
              return <Token key={task.id} task={task} slot={{ x: box.x + 8 + Math.min(index, fits(box) - 1) * TOKEN, y: box.y + CARD_HEIGHT - 11 }} hidden={index >= fits(box)} way={c ? along(c) : []}
                beat={beat} hue={beat ? TONES[beat.tone] || hue(beat.from) : hue(place)} onLanded={(b) => dispatch({ type: 'landed', beat: b })} onOpen={() => onPanel({ type: 'task', id: task.id })} />
            })}
          </div>
        )}
      </div>
      <footer className="story-caption">
        <p key={story.latest?.key} className={`moment ${story.latest ? TONES[story.latest.tone] : ''}`} aria-live="polite">{story.latest?.text ?? 'The next move of a task appears here.'}</p>
        <p className="muted">{ambient(snapshot, roles)}</p>
      </footer>
    </section>
  )
}

/** A move between places that the map does not have, such as a deleted role. */
function Skip({ beat, onLanded }: { beat: Beat; onLanded(beat: Beat): void }) {
  useEffect(() => onLanded(beat), [beat.key])
  return null
}

function Token({ task, slot, hidden, way, beat, hue, onLanded, onOpen }: { task: Task; slot: Point; hidden: boolean; way: Point[]; beat: Beat | undefined; hue: string; onLanded(beat: Beat): void; onOpen(): void }) {
  const token = useRef<HTMLButtonElement>(null), glow = useRef<HTMLSpanElement>(null)
  const rest = useRef(slot)
  useLayoutEffect(() => {
    if (!beat) return
    if (still()) return onLanded(beat)
    const middle = (p: Point): Point => ({ x: p.x - 17, y: p.y - 11 })
    const points = [...(beat.kind === 'move' ? [rest.current] : []), ...way.map(middle), ...(beat.kind === 'move' ? [slot] : [])]
    if (points.length < 2) return onLanded(beat)
    const length = points.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0)
    const timing: KeyframeAnimationOptions = { duration: Math.min(1700, 750 + length * 1.6), easing: 'cubic-bezier(.45, .05, .3, 1)' }
    const lift = (n: number) => ({ scale: 1 + 0.28 * Math.sin(Math.PI * n) })
    const fade = (n: number) => ({ opacity: Math.min(1, 6 * n, 6 * (1 - n)) })
    const tail = [...glow.current!.children].map((el, i) =>
      el.animate(keyframes(points, fade), { ...timing, delay: i * 45, fill: 'backwards' }))
    // A note travels as the last part of the tail. The task stays where it is.
    const main = beat.kind === 'move' ? token.current!.animate(keyframes(points, lift), timing) : tail[0]
    main.onfinish = () => onLanded(beat)
    return () => { main.onfinish = null; for (const a of [main, ...tail]) a.cancel() }
  }, [beat?.key])
  // After the effect above, which needs the slot of before.
  useLayoutEffect(() => { rest.current = slot })
  return (
    <>
      <span ref={glow} className={`comet ${hue}`} aria-hidden>
        {beat && <>{beat.kind === 'note' && <b><MessageCircle size={14} /></b>}<i /><i /><i /><i /><i /></>}
      </span>
      <button ref={token} className={`token ${hue} ${beat?.kind === 'move' ? 'moving' : ''} ${task.held ? 'held' : ''}`} title={`T${task.seq} ${task.title}`} aria-label={`Open T${task.seq} ${task.title}`}
        style={{ transform: `translate(${slot.x}px, ${slot.y}px)`, visibility: hidden && !beat ? 'hidden' : undefined }} onClick={onOpen}>T{task.seq}</button>
    </>
  )
}

/** A slow, faint stream to a member at work. */
function Flow({ points, hue }: { points: Point[]; hue: string }) {
  const dots = useRef<HTMLSpanElement>(null)
  const way = JSON.stringify(points)
  useEffect(() => {
    if (still()) return
    const frames = keyframes(points, (n) => ({ opacity: 0.75 * Math.min(1, 5 * n, 5 * (1 - n)) }))
    const running = [...dots.current!.children].map((el, i) => el.animate(frames, { duration: 2700, delay: i * 900, iterations: Infinity }))
    return () => running.forEach((a) => a.cancel())
  }, [way])
  return <span ref={dots} className={`flow ${hue}`} aria-hidden><i /><i /><i /></span>
}

const DOING: Record<Activity, string> = { read: 'Reads', edit: 'Edits', run: 'Runs a command', think: 'Thinks', wait: 'Waits for a command' }

/** A small moving picture of what the agent does. */
function Scene({ activity }: { activity: Activity }) {
  return <span className={`scene does-${activity}`} title={DOING[activity]}>{activity === 'wait' ? <Hourglass size={12} /> : <><i /><i /><i /></>}</span>
}

function Member({ place, box, hue, held, role, snapshot, agents, arrivals, more, onPanel }: {
  place: Place; box: Box; hue: string; /** Tasks at this place. */ held: number; role: Role | undefined; snapshot: Snapshot; agents: Agent[]; arrivals: number; more: number; onPanel(panel: Panel): void
}) {
  const { activeRuns, tasks, approvals, backup } = snapshot
  const runs = activeRuns.filter((r) => (place === CHECKS ? r.purpose === 'check' : place === ORCHESTRATOR ? r.purpose === 'plan' : r.roleId === role?.id && r.purpose !== 'check' && r.purpose !== 'plan'))
  const signoff = tasks.filter((t) => t.status === 'signoff').length
  const calls = place === USER && signoff + approvals.length > 0
  const choice = (place === ORCHESTRATOR && backup) || role
  const agent = runs[0] ? agents.find((a) => a.label === runs[0].agentLabel) : agents.find((a) => a.id === choice?.agentId)
  const model = runs[0]?.model || choice?.model
  const first = tasks.find((t) => t.id === runs[0]?.taskId)
  const idle = place === USER ? (approvals.length ? 'Permission needed' : signoff ? `${signoff} to sign off` : 'Nothing to do')
    : place === DONE ? `${tasks.filter((t) => t.status === 'done').length} signed off` : held ? `${held} ${held > 1 ? 'tasks wait' : 'task waits'}` : 'Idle'
  const Icon = { [CHECKS]: ListChecks, [USER]: UserRound, [DONE]: Archive }[place]
  return (
    <button className={`story-card ${hue} ${runs.length ? 'busy' : ''} ${calls ? 'calls' : ''}`} disabled={!first} onClick={() => first && onPanel({ type: 'task', id: first.id })}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h } as CSSProperties}>
      <span className="halo" />
      {arrivals > 0 && <span key={arrivals} className="ripple" />}
      <span className="who">
        {Icon ? <span className="avatar" style={{ width: 30, height: 30 }}><Icon size={17} /></span> : <RoleAvatar role={role} size={30} busy={runs.some((r) => !r.waiting)} />}
        <span>
          <strong className="ellipsis">{role?.name ?? { [CHECKS]: 'Project checks', [USER]: 'You', [DONE]: 'Done' }[place]}</strong>
          {role && <small key={`${agent?.id}${model}`} className="by" title={`${runs[0]?.agentLabel ?? agent?.label ?? 'No agent chosen'}${model ? `, ${model}` : ''}`}><AgentMark agent={agent} /><span className="ellipsis">{model || agent?.label}</span></small>}
        </span>
      </span>
      {runs.length ? runs.slice(0, 2).map((r) => <Doing key={r.id} run={r} task={tasks.find((t) => t.id === r.taskId)} />) : <span className="doing">{idle}</span>}
      {more > 0 && <span className="more">+{more}</span>}
    </button>
  )
}

function Doing({ run, task }: { run: ActiveRun; task: Task | undefined }) {
  const activity = run.purpose === 'check' ? 'run' : activityOf(run)
  const line = activity === 'think' || activity === 'wait' ? DOING[activity] : lastLine(run.latest) ?? DOING[activity]
  return (
    <span className="doing" title={line}>
      <Scene activity={activity} />{task && <b>T{task.seq}</b>}<span className="ellipsis">{line}</span><Elapsed since={run.startedAt} />
    </span>
  )
}
