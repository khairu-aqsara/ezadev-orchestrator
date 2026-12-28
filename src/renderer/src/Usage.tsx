import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, Folder, X } from 'lucide-react'
import type { Agent, Project, Role, UsageRun } from '../../shared/types.ts'
import { api } from './api.ts'
import { type Group, groupBy, perBucket, type Period, type PeriodKind, periodOf, sourceOf, ticks, within } from './usage.ts'
import { AgentMark, hueOf, money, newTokens, percent, RoleAvatar, short } from './visuals.tsx'

type Measure = 'cost' | 'tokens'
const KINDS: Record<PeriodKind, string> = { week: 'Week', month: 'Month', year: 'Year', all: 'All time' }
/** In this order, neighbors in a stack stay different for color-blind users, in both themes. Roles of the user come last. */
const STACK = ['orchestrator', 'database', 'analyst', 'implementor', 'architect', 'reviewer', 'tester']
const place = (roleId: string): number => (STACK.indexOf(roleId) + 1 || STACK.length + 1)
const inStack = (groups: Group[]): Group[] => groups.toSorted((a, b) => place(a.key) - place(b.key) || a.key.localeCompare(b.key))
const costText = (g: Group): string => (g.cost > 0 ? money(g.cost) : 'Not reported')
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
const TASKS_SHOWN = 10

interface Props {
  projects: Project[]
  roles: Role[]
  agents: Agent[]
  onOpen(conversationId: number): void
  onClose(): void
}

/** What all projects cost, by period. */
export function UsagePage({ projects, roles, agents, onOpen, onClose }: Props) {
  const [runs, setRuns] = useState<UsageRun[] | null>(null)
  const [kind, setKind] = useState<PeriodKind>('month')
  const [back, setBack] = useState(0)
  const [projectId, setProjectId] = useState(0)
  // A delete in the sidebar takes names away, so it loads the runs again at once.
  const names = projects.map((p) => `${p.id}:${p.conversations.length}`).join()
  useEffect(() => {
    const load = (): void => void api.usageRuns().then(setRuns)
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [names])
  if (!runs) return <main className="dash" />

  const first = runs[0] ? new Date(runs[0].startedAt) : null
  const period = periodOf(kind, back, new Date(), first)
  const chosen = projectId ? runs.filter((r) => r.projectId === projectId) : runs
  const shown = within(chosen, period)
  const removed = groupBy(runs.filter((r) => !projects.some((p) => p.id === r.projectId)), (r) => String(r.projectId))
  return (
    <main className="dash">
      <header className="bar drag">
        <div className="titles"><h1>Cost and usage</h1></div>
        <button className="icon" aria-label="Close cost and usage" title="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="dash-body"><div className="dash-page">
        <div className="dash-filters">
          <Segments label="Period" options={KINDS} value={kind} onChange={(k) => { setKind(k); setBack(0) }} />
          {kind !== 'all' && (
            <div className="dash-step">
              <button className="icon" aria-label={`Previous ${kind}`} disabled={!first || period.from <= first} onClick={() => setBack(back + 1)}><ChevronLeft size={16} /></button>
              <strong>{period.name}</strong>
              <button className="icon" aria-label={`Next ${kind}`} disabled={back === 0} onClick={() => setBack(back - 1)}><ChevronRight size={16} /></button>
            </div>
          )}
          <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(Number(e.target.value))}>
            <option value={0}>All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            {removed.map((g) => <option key={g.key} value={g.key}>{g.runs[0].project} (removed)</option>)}
          </select>
        </div>
        {shown.length === 0 ? <p className="dash-empty">No agent reported cost or tokens in this period.</p> : (
          <>
            <Overview key={`${kind} ${back} ${projectId}`} runs={shown} before={period.before && within(chosen, period.before)} period={period} kind={kind} current={back === 0} roles={roles} />
            <div className="dash-pair">
              {projectId ? <Requests runs={shown} onOpen={onOpen} /> : <Projects runs={shown} onChoose={setProjectId} />}
              <Models runs={shown} />
            </div>
            <Tokens runs={shown} roles={roles} agents={agents} />
            <Tasks key={`${kind} ${back} ${projectId} tasks`} runs={shown} roles={roles} onOpen={onOpen} />
            <p className="muted">The cost is an estimate of the agents at API prices, and a subscription does not bill it. New tokens are what a model read for the first time and what it wrote. Runs without a report of cost or tokens are missing. The cost of a deleted conversation or project stays here.</p>
          </>
        )}
      </div></div>
    </main>
  )
}

function Segments<T extends string>({ label, options, value, onChange }: { label: string; options: Record<NoInfer<T>, string>; value: T; onChange(value: NoInfer<T>): void }) {
  return (
    <div className="segments" role="radiogroup" aria-label={label}>
      {(Object.keys(options) as T[]).map((o) => <button key={o} role="radio" aria-checked={o === value} onClick={() => onChange(o)}>{options[o]}</button>)}
    </div>
  )
}

function Card({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="dash-card"><header><h2>{title}</h2>{extra}</header>{children}</section>
}

function Overview({ runs, before, period, kind, current, roles }: { runs: UsageRun[]; before: UsageRun[] | null; period: Period; kind: PeriodKind; current: boolean; roles: Role[] }) {
  const [total] = groupBy(runs, () => 'all')
  const past = before?.length ? groupBy(before, () => 'all')[0].cost : 0
  const tasks = groupBy(runs.filter((r) => r.taskId !== null), (r) => String(r.taskId)).filter((g) => g.cost > 0)
  const change = total.cost - past
  return (
    <section className="dash-hero">
      <div className="dash-figures">
        <div className="dash-total">
          <p>Estimated cost</p>
          <strong>{money(total.cost)}</strong>
          {past > 0 && <p>{change < 0 ? <ArrowDownRight size={15} /> : <ArrowUpRight size={15} />}{money(Math.abs(change))} {change < 0 ? 'less' : 'more'} than {current ? `at this point of the last ${kind}` : `the ${kind} before`}</p>}
        </div>
        <dl>
          <div><dt>New tokens</dt><dd>{short(newTokens(total))}</dd><dd>{short(total.outputTokens)} written</dd></div>
          <div><dt>From cache</dt><dd>{percent(total.cachedTokens, total.tokens)}</dd><dd>{short(total.cachedTokens)} tokens</dd></div>
          <div><dt>Average per task</dt><dd>{tasks.length ? money(tasks.reduce((n, t) => n + t.cost, 0) / tasks.length) : '–'}</dd><dd>{plural(tasks.length, 'task')}, without planning</dd></div>
        </dl>
      </div>
      <Timeline runs={runs} period={period} roles={roles} />
    </section>
  )
}

/** One column per day or month, split by member. */
function Timeline({ runs, period, roles }: { runs: UsageRun[]; period: Period; roles: Role[] }) {
  const [measure, setMeasure] = useState<Measure>('cost')
  const [over, setOver] = useState<number | null>(null)
  const value = (g: Group): number => (measure === 'cost' ? g.cost : newTokens(g))
  const show = measure === 'cost' ? money : short
  const role = (id: string): Role | undefined => roles.find((r) => r.id === id)
  const members = inStack(groupBy(runs, (r) => r.roleId)).filter((g) => value(g) > 0)
  const columns = perBucket(runs, period).map((list) => {
    const parts = inStack(groupBy(list, (r) => r.roleId)).filter((g) => value(g) > 0)
    return { parts, sum: parts.reduce((n, g) => n + value(g), 0) }
  })
  const highest = Math.max(...columns.map((c) => c.sum)), peak = columns.findIndex((c) => c.sum === highest)
  const axis = highest > 0 ? ticks(highest) : [0], top = axis.at(-1)!
  // A label such as "30 Nov" needs more room than a day number.
  const labelEvery = Math.ceil(columns.length / (period.buckets[0].short.length > 2 ? 12 : 31))
  const tip = over === null ? null : columns[over]
  return (
    <div className="timeline">
      <header>
        <ul className="dash-legend">
          {members.map((g) => <li key={g.key} className={hueOf(role(g.key))}><i />{role(g.key)?.name ?? g.key}<strong>{show(value(g))}</strong></li>)}
        </ul>
        <Segments label="Measure" options={{ cost: 'Cost', tokens: 'New tokens' }} value={measure} onChange={setMeasure} />
      </header>
      {highest === 0 ? <p className="dash-empty">No agent reported this in the period.</p> : (
        <div className="plot" onPointerLeave={() => setOver(null)}>
          {axis.map((t) => <span key={t} className="axis-tick" style={{ bottom: `${(t / top) * 100}%` }}>{measure === 'cost' ? `$${Number(t.toFixed(4)).toLocaleString('en-US')}` : short(t)}</span>)}
          <div className="slots">
            {columns.map((c, i) => (
              <div key={period.buckets[i].from.getTime()} className={`slot ${i === over ? 'over' : ''}`} role="img" tabIndex={c.sum > 0 ? 0 : undefined}
                aria-label={`${period.buckets[i].long}: ${show(c.sum)}. ${c.parts.map((g) => `${role(g.key)?.name ?? g.key} ${show(value(g))}`).join(', ')}`}
                onPointerEnter={() => setOver(i)} onFocus={() => setOver(i)} onBlur={() => setOver(null)}>
                {i === peak && <b style={{ bottom: `${(c.sum / top) * 100}%` }}>{show(c.sum)}</b>}
                <div className="stacked-bar" style={{ height: `${(c.sum / top) * 100}%`, '--i': i } as CSSProperties}>
                  {c.parts.map((g) => <i key={g.key} className={hueOf(role(g.key))} style={{ flexGrow: value(g) / c.sum }} />)}
                </div>
                {i % labelEvery === 0 && <small>{period.buckets[i].short}</small>}
              </div>
            ))}
          </div>
          {tip && over !== null && tip.sum > 0 && (
            <div className="tip" style={over < columns.length / 2 ? { left: `calc(48px + (100% - 48px) * ${(over + 1) / columns.length} + 6px)` } : { right: `calc((100% - 48px) * ${1 - over / columns.length} + 6px)` }}>
              <p>{period.buckets[over].long}</p><strong>{show(tip.sum)}</strong>
              <ul>{tip.parts.toReversed().map((g) => <li key={g.key} className={hueOf(role(g.key))}><i /><strong>{show(value(g))}</strong><span>{role(g.key)?.name ?? g.key}</span></li>)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** A name, its cost, and a bar that compares it with the most expensive one. */
function CostRow({ name, group, total, most, onClick, hint }: { name: ReactNode; group: Group; total: number; most: number; onClick?(): void; hint?: string }) {
  const content = (
    <>
      <span className="cost-name">{name}</span>
      <span className="cost-value"><strong>{costText(group)}</strong>{group.cost > 0 && <small>{percent(group.cost, total)}</small>}</span>
      <span className="bar-track">{group.cost > 0 && <i style={{ width: `${(group.cost / most) * 100}%` }} />}</span>
    </>
  )
  return <li>{onClick ? <button className="cost-row" title={hint} onClick={onClick}>{content}</button> : <div className="cost-row">{content}</div>}</li>
}

const sumCost = (groups: Group[]): number => groups.reduce((n, g) => n + g.cost, 0)

function Projects({ runs, onChoose }: { runs: UsageRun[]; onChoose(projectId: number): void }) {
  const groups = groupBy(runs, (r) => String(r.projectId))
  return (
    <Card title="Cost by project" extra={<small>Click one to see only that project</small>}>
      <ul>{groups.map((g) => (
        <CostRow key={g.key} group={g} total={sumCost(groups)} most={groups[0].cost} onClick={() => onChoose(Number(g.key))} hint="Show only this project"
          name={<><Folder size={15} className="muted-icon" /><span className="ellipsis">{g.runs[0].project}</span></>} />
      ))}</ul>
    </Card>
  )
}

function Requests({ runs, onOpen }: { runs: UsageRun[]; onOpen(conversationId: number): void }) {
  const groups = groupBy(runs, (r) => String(r.conversationId))
  return (
    <Card title="Cost by conversation">
      <ul>{groups.map((g) => (
        <CostRow key={g.key} group={g} total={sumCost(groups)} most={groups[0].cost} onClick={g.runs[0].conversation === null ? undefined : () => onOpen(Number(g.key))} hint="Open the conversation"
          name={<span className="ellipsis">{g.runs[0].conversation ?? 'Deleted conversation'}</span>} />
      ))}</ul>
    </Card>
  )
}

function Models({ runs }: { runs: UsageRun[] }) {
  const providers = groupBy(runs, (r) => sourceOf(r).provider)
  const models = providers.map((p) => groupBy(p.runs, (r) => sourceOf(r).model))
  const total = sumCost(providers), most = Math.max(...models.flat().map((m) => m.cost))
  return (
    <Card title="Cost by provider and model">
      {providers.map((p, i) => (
        <div key={p.key} className="provider">
          <h3><span className="ellipsis">{p.key}</span><span className="cost-value"><strong>{costText(p)}</strong>{p.cost > 0 && <small>{percent(p.cost, total)}</small>}</span></h3>
          <ul>{models[i].map((m) => <CostRow key={m.key} group={m} total={total} most={most} name={<span className="ellipsis" title={m.key}>{m.key}</span>} />)}</ul>
        </div>
      ))}
    </Card>
  )
}

function Tokens({ runs, roles, agents }: { runs: UsageRun[]; roles: Role[]; agents: Agent[] }) {
  const [by, setBy] = useState<'member' | 'agent'>('member')
  const groups = groupBy(runs, (r) => (by === 'member' ? r.roleId : r.agentLabel)).filter((g) => g.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  const most = groups[0]?.tokens
  return (
    <Card title="Tokens by agent" extra={<><span className="legend"><span><i />New tokens</span><span><i className="cached" />From cache</span></span>
      <Segments label="Group tokens by" options={{ member: 'Team member', agent: 'Agent' }} value={by} onChange={setBy} /></>}>
      <ul className="token-rows">
        {groups.map((g) => {
          const role = roles.find((r) => r.id === g.key)
          return (
            <li key={g.key}>
              {by === 'member' ? <RoleAvatar role={role} size={32} /> : <AgentMark agent={agents.find((a) => a.label === g.key)} />}
              <span className="token-name"><strong className="ellipsis">{by === 'member' ? role?.name ?? g.key : g.key}</strong><small>{plural(g.runs.length, 'run')}, {g.cost > 0 ? money(g.cost) : 'cost not reported'}</small></span>
              <span className="bar-track">
                <i style={{ width: `${(newTokens(g) / most) * 100}%` }} />
                {g.cachedTokens > 0 && <i className="cached" style={{ width: `${(g.cachedTokens / most) * 100}%` }} />}
              </span>
              <span className="token-value"><strong>{short(newTokens(g))} new</strong><small>{short(g.outputTokens)} written, {short(g.cachedTokens)} from cache</small></span>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

/** The orchestrator works for the whole conversation, so its runs are a row of their own. */
function Tasks({ runs, roles, onOpen }: { runs: UsageRun[]; roles: Role[]; onOpen(conversationId: number): void }) {
  const [all, setAll] = useState(false)
  const groups = groupBy(runs, (r) => (r.taskId === null ? `conversation ${r.conversationId}` : `task ${r.taskId}`))
  const most = groups[0].cost
  return (
    <Card title="Cost by task" extra={<small>Each bar shows who caused the cost</small>}>
      <ul className="task-rows">
        {(all ? groups : groups.slice(0, TASKS_SHOWN)).map((g) => {
          const [run] = g.runs
          return (
            <li key={g.key}>
              <button className="task-row" title={run.conversation === null ? undefined : 'Open the conversation'} disabled={run.conversation === null} onClick={() => onOpen(run.conversationId)}>
                <RoleAvatar role={roles.find((r) => r.id === (run.assignee ?? run.roleId))} size={32} />
                <span className="token-name">
                  <strong className="ellipsis">{run.taskId === null ? 'Planning and coordination' : `T${run.seq} ${run.task ?? 'Deleted task'}`}</strong>
                  <small className="ellipsis">{run.project} · {run.conversation ?? 'Deleted conversation'}</small>
                </span>
                <span className="task-bar">
                  {inStack(groupBy(g.runs, (r) => r.roleId)).filter((m) => m.cost > 0).map((m) => {
                    const role = roles.find((r) => r.id === m.key)
                    return <i key={m.key} className={hueOf(role)} title={`${role?.name ?? m.key}: ${money(m.cost)}`} style={{ width: `${(m.cost / most) * 100}%` }} />
                  })}
                </span>
                <span className="token-value"><strong>{costText(g)}</strong><small>{short(newTokens(g))} new tokens, {plural(g.runs.length, 'run')}</small></span>
              </button>
            </li>
          )
        })}
      </ul>
      {groups.length > TASKS_SHOWN && <button className="soft" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${groups.length}`}</button>}
    </Card>
  )
}
