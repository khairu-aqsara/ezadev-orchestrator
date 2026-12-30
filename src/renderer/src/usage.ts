import type { UsageRun } from '../../shared/types.ts'

export type PeriodKind = 'week' | 'month' | 'year' | 'all'
interface Range { from: Date; to: Date }
export interface Bucket { from: Date; short: string; long: string }
export interface Period extends Range {
  name: string
  buckets: Bucket[]
  /** The period before, up to the same moment when this one is not over. Null for all time. */
  before: Range | null
}
/** Runs that belong together, with their sums. */
export interface Group { key: string; runs: UsageRun[]; cost: number; tokens: number; cachedTokens: number; outputTokens: number }

const DAY = 86_400_000
const text = (date: Date, options: Intl.DateTimeFormatOptions): string => date.toLocaleDateString('en-GB', options)
const day = (date: Date, add = 0): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate() + add)

/** The period that lies `back` steps before the one of today. Weeks start on Monday. */
export function periodOf(kind: PeriodKind, back: number, now: Date, first: Date | null): Period {
  if (kind === 'all') {
    const start = day(first ?? now), to = day(now, 1), daily = to.getTime() - start.getTime() <= 62 * DAY
    const from = daily ? start : new Date(start.getFullYear(), start.getMonth(), 1)
    return { from, to, name: 'All time', before: null, buckets: bucketsOf(from, to, daily, { day: 'numeric', month: 'short' }) }
  }
  const at = (steps: number): Date =>
    kind === 'week' ? day(now, -((now.getDay() + 6) % 7) - steps * 7)
      : kind === 'month' ? new Date(now.getFullYear(), now.getMonth() - steps, 1) : new Date(now.getFullYear() - steps, 0, 1)
  const from = at(back), to = at(back - 1), previous = at(back + 1)
  const passed = back === 0 ? previous.getTime() + now.getTime() - from.getTime() : Infinity
  const name = kind === 'year' ? String(from.getFullYear())
    : kind === 'month' ? text(from, { month: 'long', year: 'numeric' })
      : `${text(from, { day: 'numeric', month: 'short' })} – ${text(day(to, -1), { day: 'numeric', month: 'short', year: 'numeric' })}`
  return {
    from, to, name, before: { from: previous, to: new Date(Math.min(from.getTime(), passed)) },
    buckets: bucketsOf(from, to, kind !== 'year', kind === 'week' ? { weekday: 'short', day: 'numeric' } : { day: 'numeric' })
  }
}

function bucketsOf(from: Date, to: Date, daily: boolean, label: Intl.DateTimeFormatOptions): Bucket[] {
  const buckets: Bucket[] = []
  for (let at = from; at < to; at = daily ? day(at, 1) : new Date(at.getFullYear(), at.getMonth() + 1, 1))
    buckets.push(daily
      ? { from: at, short: text(at, label), long: text(at, { weekday: 'long', day: 'numeric', month: 'long' }) }
      : { from: at, short: text(at, { month: 'short' }), long: text(at, { month: 'long', year: 'numeric' }) })
  return buckets
}

export const within = (runs: UsageRun[], { from, to }: Range): UsageRun[] =>
  runs.filter((r) => { const at = Date.parse(r.startedAt); return at >= from.getTime() && at < to.getTime() })

/** The runs of each bucket, in the order of the buckets. */
export const perBucket = (runs: UsageRun[], { buckets, to }: Period): UsageRun[][] =>
  buckets.map((b, i) => within(runs, { from: b.from, to: buckets[i + 1]?.from ?? to }))

/** The most expensive group comes first. */
export function groupBy(runs: UsageRun[], keyOf: (run: UsageRun) => string): Group[] {
  const groups = new Map<string, Group>()
  for (const run of runs) {
    const key = keyOf(run)
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { key, runs: [], cost: 0, tokens: 0, cachedTokens: 0, outputTokens: 0 }))
    g.runs.push(run)
    g.cost += run.cost; g.tokens += run.tokens; g.cachedTokens += run.cachedTokens; g.outputTokens += run.outputTokens
  }
  return [...groups.values()].sort((a, b) => b.cost - a.cost || (b.tokens - b.cachedTokens) - (a.tokens - a.cachedTokens))
}

/** OpenCode puts the provider in front of the model. The others serve their models through one provider. */
export function sourceOf({ agentLabel, model }: Pick<UsageRun, 'agentLabel' | 'model'>): { provider: string; model: string } {
  const [, provider, rest] = /^(.+?) \/ (.+)$/.exec(model) ?? []
  // The same model has the name "Claude Sonnet" in one agent and "Sonnet" in another.
  const name = (rest ?? model).replace(/^Claude (?=\w)/, '') || 'Unknown model'
  return { provider: provider ?? (agentLabel.startsWith('Claude Code') ? 'Anthropic' : agentLabel === 'Codex' ? 'OpenAI' : agentLabel), model: name }
}

/** Round numbers for an axis from zero to at least the highest value. */
export function ticks(highest: number): number[] {
  const rough = highest / 4, power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough)!
  return Array.from({ length: Math.ceil(highest / step) + 1 }, (_, i) => i * step)
}
