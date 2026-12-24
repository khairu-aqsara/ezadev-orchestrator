import type { ActiveRun, Role, Snapshot, Task, TaskEvent } from '../../shared/types.ts'

/** Where a task can be: with a role, by its id, or at one of these. */
export type Place = string
export const ORCHESTRATOR = '@orchestrator', CHECKS = '@checks', USER = '@user', DONE = '@done'

export interface Beat {
  key: string
  taskId: number
  /** A move takes the task along. A note goes to the member, and the task stays. News only has a text. */
  kind: 'move' | 'note' | 'news'
  from: Place
  to: Place
  tone: 'go' | 'back' | 'ask' | 'good'
  text: string
}

export interface Story {
  places: Record<number, Place>
  /** By task. The first beat plays now. Beats of different tasks play together. */
  queues: Record<number, Beat[]>
  /** The last event that the story knows. */
  seen: number
  /** How often something arrived at a place. */
  arrivals: Record<Place, number>
  latest: Beat | null
}

/** Who has the task now. Null for a cancelled one. */
export function placeOf(task: Task): Place | null {
  switch (task.status) {
    case 'cancelled': return null
    case 'todo': case 'needs_discussion': case 'blocked': return ORCHESTRATOR
    case 'in_progress': case 'rejected': return task.roleId
    case 'in_review': return task.unchecked ? CHECKS : task.gates[task.gateIndex] ?? USER
    case 'signoff': return USER
    case 'done': return DONE
  }
}

/** All places that a task passes on its way to done. */
export const routeOf = (task: Task, checks: boolean): Place[] =>
  [ORCHESTRATOR, task.roleId, ...(checks && task.runChecks ? [CHECKS] : []), ...task.gates, USER, DONE]

const plain = (text: string): string => {
  const line = text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim()
  return line.length > 150 ? `${line.slice(0, 149).trimEnd()}…` : line
}

export const nameOf = (place: Place, roles: Role[]): string =>
  place === ORCHESTRATOR ? 'The orchestrator' : place === CHECKS ? 'The project checks' : place === USER ? 'You'
    : place === DONE ? 'Done' : roles.find((r) => r.id === place)?.name ?? place

function move(task: Task, from: Place, to: Place, event: TaskEvent | undefined, roles: Role[]): Pick<Beat, 'tone' | 'text'> {
  const t = `T${task.seq}`, receiver = nameOf(to, roles)
  const next = to === USER ? 'It waits for your sign-off.' : `${receiver} ${to === CHECKS ? 'are' : 'is'} next.`
  if (to === ORCHESTRATOR)
    return { tone: 'ask', text: event?.type === 'question' ? `${event.actor} asks the orchestrator about ${t}: ${plain(event.body)}` : `${t} is blocked. The orchestrator looks into it.` }
  if (to === DONE) return { tone: 'good', text: `You signed off ${t}.` }
  if (event?.type === 'rejected')
    return { tone: 'back', text: `${event.actor === 'User' ? 'You send' : `${event.actor} ${from === CHECKS ? 'send' : 'sends'}`} ${t} back to ${receiver}: ${plain(event.body)}` }
  const tone = to === USER ? 'good' : 'go'
  if (from === ORCHESTRATOR)
    return { tone, text: event?.type === 'answer' ? `The orchestrator answers, and ${receiver} continues with ${t}.` : `The orchestrator gives ${t} to ${receiver}: ${task.title}` }
  if (from === CHECKS) return { tone, text: `The project checks are done for ${t}. ${next}` }
  if (event?.type === 'approved') return { tone, text: `${event.actor} approves ${t}. ${next}` }
  if (event?.type === 'handover') return { tone, text: `${event.actor} hands over ${t}. ${next}` }
  return { tone, text: `${t} goes to ${receiver}.` }
}

const lastEvent = (s: Snapshot): number => s.events.at(-1)?.id ?? 0

/** The state of now, without the moves before it. */
export function begin(s: Snapshot): Story {
  const places = Object.fromEntries(s.tasks.flatMap((t) => { const place = placeOf(t); return place ? [[t.id, place]] : [] }))
  return { places, queues: {}, seen: lastEvent(s), arrivals: {}, latest: null }
}

export type Action =
  /** Hidden: nobody sees the window, so the story jumps to its end. */
  | { type: 'snapshot'; snapshot: Snapshot; roles: Role[]; hidden: boolean }
  | { type: 'landed'; beat: Beat }

export function tell(story: Story, action: Action): Story {
  if (action.type === 'landed') {
    const { beat } = action
    const queue = story.queues[beat.taskId] ?? []
    if (queue[0]?.key !== beat.key) return story
    const queues = { ...story.queues }
    if (queue.length > 1) queues[beat.taskId] = queue.slice(1)
    else delete queues[beat.taskId]
    return {
      ...story, queues, latest: queue[1] ?? story.latest,
      places: beat.kind === 'move' ? { ...story.places, [beat.taskId]: beat.to } : story.places,
      arrivals: { ...story.arrivals, [beat.to]: (story.arrivals[beat.to] ?? 0) + 1 }
    }
  }

  const { snapshot, roles } = action
  const places: Story['places'] = {}, queues: Story['queues'] = {}
  let { latest } = story
  for (const task of snapshot.tasks) {
    const to = placeOf(task), queue = story.queues[task.id] ?? []
    const events = snapshot.events.filter((e) => e.taskId === task.id && e.id > story.seen)
    const said = events.findLast((e) => e.type !== 'system' && e.type !== 'comment'), news = events.findLast((e) => e.type === 'system')
    const from = queue.findLast((b) => b.kind === 'move')?.to ?? story.places[task.id]
    const base = { key: `${task.id}:${snapshot.events.at(-1)?.id ?? 0}:${task.status}:${to}:${queue.length}`, taskId: task.id }
    let beat: Beat | null = null
    if (to && from && from !== to) beat = { ...base, kind: 'move', from, to, ...move(task, from, to, said, roles) }
    else if (to && from && said?.type === 'answer') beat = { ...base, kind: 'note', from: ORCHESTRATOR, to, tone: 'ask', text: `The orchestrator tells ${nameOf(to, roles)} about T${task.seq}: ${plain(said.body)}` }
    else if (news) latest = { ...base, kind: 'news', from: ORCHESTRATOR, to: ORCHESTRATOR, tone: 'go', text: `T${task.seq}: ${plain(news.body)}` }
    if (!to) continue
    if (action.hidden) {
      places[task.id] = to
      if (beat) latest = beat
      continue
    }
    places[task.id] = story.places[task.id] ?? to
    let beats = beat ? [...queue, beat] : queue
    // Far behind: finish the move that plays, then go straight to the end.
    if (beats.length > 3) beats = beats[0].kind === 'move' && beats[0].to === to ? [beats[0]] : [beats[0], { ...beats.at(-1)!, kind: 'move', from: beats[0].kind === 'move' ? beats[0].to : places[task.id], to }]
    if (beats.length) queues[task.id] = beats
    if (beat && beats[0] === beat) latest = beat
  }
  return { ...story, places, queues, latest, seen: Math.max(story.seen, lastEvent(snapshot)) }
}

const join = (parts: string[]): string => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')}${parts.some((p) => p.includes(' and ')) ? ', and ' : ' and '}${parts.at(-1)}`

/** One sentence about what happens now. */
export function ambient({ activeRuns, tasks, conversation, approvals }: Snapshot, roles: Role[]): string {
  const work = new Map<string, string[]>()
  for (const r of activeRuns) {
    const what = r.purpose === 'plan' ? 'the orchestrator thinks' : r.purpose === 'check' ? 'the app checks'
      : `${nameOf(r.roleId, roles)} ${r.waiting ? 'waits for a command of' : r.purpose === 'review' ? 'reviews' : 'works on'}`
    const task = tasks.find((t) => t.id === r.taskId)
    work.set(what, [...(work.get(what) ?? []), ...(task ? [`T${task.seq}`] : [])])
  }
  const doing = [...work].map(([what, on]) => (on.length ? `${what} ${join(on)}` : what))
  const mine = tasks.filter((t) => t.status === 'signoff').map((t) => `T${t.seq}`)
  const now = doing.length ? `${join(doing)}.`
    : conversation.phase === 'paused' ? 'the team is paused.' : conversation.phase === 'planning' ? 'the plan waits for your approval.' : 'nobody works.'
  const you = [approvals.length && 'An agent needs your permission.', mine.length && `${join(mine)} ${mine.length > 1 ? 'wait' : 'waits'} for your sign-off.`]
  return [now[0].toUpperCase() + now.slice(1), ...you.filter(Boolean)].join(' ')
}

export type Activity = 'read' | 'edit' | 'run' | 'think' | 'wait'

/** What the agent does, from its latest output. The agents name their tools differently. */
export function activityOf({ latest, latestKind, waiting }: Pick<ActiveRun, 'latest' | 'latestKind' | 'waiting'>): Activity {
  if (waiting) return 'wait'
  if (latestKind !== 'tool' || !latest || /ezadev_board/.test(latest)) return 'think'
  if (/^(write|edit|update|patch|create)\b|^\/\S+$/i.test(latest)) return 'edit'
  if (/^(read|open|view|grep|glob|search|find|list)\b|codegraph/i.test(latest)) return 'read'
  return 'run'
}

// Geometry

export interface Box { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }
export const CARD_HEIGHT = 106
const PAD = 16, GAP = 16, MIN_CARD = 138, MAX_CARD = 224, MIN_ROW_GAP = 38, MAX_ROW_GAP = 96

const rowsOf = (places: Place[], columns: number): Place[][] => {
  const rows = Math.ceil(places.length / columns), size = Math.ceil(places.length / rows)
  return Array.from({ length: rows }, (_, i) => places.slice(i * size, (i + 1) * size))
}

/** The work flows from top to bottom: orchestrator, workers, checks and gates, user. */
export function arrange(width: number, height: number, roles: Role[], checks: boolean): { boxes: Record<Place, Box>; height: number } {
  const ids = (kind: Role['kind']): Place[] => roles.filter((r) => r.kind === kind).map((r) => r.id)
  const columns = Math.max(1, Math.floor((width - 2 * PAD + GAP) / (MIN_CARD + GAP)))
  const rows = [[ORCHESTRATOR], ids('worker'), [...(checks ? [CHECKS] : []), ...ids('gate')], [USER, DONE]]
    .flatMap((tier) => (tier.length ? rowsOf(tier, columns) : []))
  const free = (height - 2 * PAD - rows.length * CARD_HEIGHT) / Math.max(1, rows.length - 1)
  const gap = Math.min(MAX_ROW_GAP, Math.max(MIN_ROW_GAP, free))
  const total = rows.length * CARD_HEIGHT + (rows.length - 1) * gap
  const top = Math.max(PAD, (height - total) / 2)
  const widest = Math.max(...rows.map((r) => r.length))
  const w = Math.min(MAX_CARD, (width - 2 * PAD - GAP * (widest - 1)) / widest)
  const boxes: Record<Place, Box> = {}
  rows.forEach((row, r) => {
    // Wide windows spread the cards, so that the wires have room.
    const space = Math.min(64, Math.max(GAP, row.length > 1 ? (width - 2 * PAD - row.length * w) / (row.length - 1) : 0))
    const left = (width - row.length * w - (row.length - 1) * space) / 2
    row.forEach((id, i) => (boxes[id] = { x: left + i * (w + space), y: top + r * (CARD_HEIGHT + gap), w, h: CARD_HEIGHT }))
  })
  return { boxes, height: total + 2 * PAD }
}

type Curve = [Point, Point, Point, Point]

/** The wire between two cards. */
export function wire(a: Box, b: Box): Curve {
  const mid = (box: Box): number => box.x + box.w / 2
  if (a.y === b.y) {
    const right = b.x > a.x, distance = right ? b.x - a.x - a.w : a.x - b.x - b.w
    // The next card in the row is reached from side to side. Others from below, around the cards between.
    if (distance < a.w) {
      const from = { x: right ? a.x + a.w : a.x, y: a.y + a.h / 2 }, to = { x: right ? b.x : b.x + b.w, y: from.y }
      const pull = (to.x - from.x) / 2
      return [from, { x: from.x + pull, y: from.y }, { x: to.x - pull, y: to.y }, to]
    }
    const y = a.y + a.h
    return [{ x: mid(a), y }, { x: mid(a), y: y + 44 }, { x: mid(b), y: y + 44 }, { x: mid(b), y }]
  }
  const down = b.y > a.y
  const from = { x: mid(a), y: down ? a.y + a.h : a.y }, to = { x: mid(b), y: down ? b.y : b.y + b.h }
  const pull = (to.y - from.y) / 2
  return [from, { x: from.x, y: from.y + pull }, { x: to.x, y: to.y - pull }, to]
}

export const pathOf = ([a, b, c, d]: Curve): string => `M${a.x} ${a.y}C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`

export function along([a, b, c, d]: Curve, steps = 24): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, u = 1 - t
    const at = (k: 'x' | 'y'): number => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k]
    return { x: at('x'), y: at('y') }
  })
}

/** Keyframes with an even speed. Only transforms move, because the GPU does those without a new paint. */
export function keyframes(points: Point[], look: (progress: number) => Partial<Record<'opacity' | 'scale', number>> = () => ({})): Keyframe[] {
  const lengths = points.map((p, i) => (i ? Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0))
  const total = lengths.reduce((n, l) => n + l, 0) || 1
  let done = 0
  return points.map((p, i) => {
    const offset = i === points.length - 1 ? 1 : Math.min(1, (done += lengths[i]) / total)
    const { opacity, scale = 1 } = look(offset)
    return { offset, transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) scale(${scale.toFixed(3)})`, ...(opacity !== undefined && { opacity }) }
  })
}
