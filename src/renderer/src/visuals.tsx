import { type ReactNode, useEffect, useState } from 'react'
import {
  BadgeCheck, CircleCheckBig, CircleDashed, CirclePause, CirclePlay, Compass, DatabaseZap, FilePen, FileSearch, FlaskConical, Hammer,
  LayoutDashboard, Hourglass, type LucideIcon, NotebookPen, Plug, ScanEye, Search, ShieldCheck, SquareTerminal, Undo2, UserCheck, Waypoints
} from 'lucide-react'
import type { ActiveRun, Agent, BackgroundCommand, Phase, Role, Run, Usage } from '../../shared/types.ts'
import claude from './agents/claude.svg'
import codex from './agents/codex.svg'
import commandcode from './agents/commandcode.png'
import opencode from './agents/opencode.svg'

const ROLE_LOOK: Record<string, [LucideIcon, string]> = {
  orchestrator: [Waypoints, 'teal'], analyst: [FileSearch, 'violet'], architect: [Compass, 'blue'], database: [DatabaseZap, 'orange'],
  implementor: [Hammer, 'green'], reviewer: [ScanEye, 'amber'], tester: [FlaskConical, 'pink']
}
const SPARE_HUES = ['blue', 'pink', 'orange', 'violet', 'green', 'amber']

function look(role: Role | undefined): [LucideIcon, string] {
  if (!role) return [CircleDashed, 'gray']
  const known = ROLE_LOOK[role.id]
  if (known) return known
  const hash = [...role.id].reduce((n, c) => n + c.charCodeAt(0), 0)
  return [role.kind === 'gate' ? ShieldCheck : BadgeCheck, SPARE_HUES[hash % SPARE_HUES.length]]
}

export function RoleAvatar({ role, size = 28, busy = false }: { role: Role | undefined; size?: number; busy?: boolean }) {
  const [Icon, hue] = look(role)
  return (
    <span className={`avatar hue-${hue}`} style={{ width: size, height: size }} title={role?.name}>
      <Icon size={Math.round(size * 0.56)} strokeWidth={2} />
      {busy && <span className="ring"><i /></span>}
    </span>
  )
}

export const hueOf = (role: Role | undefined): string => `hue-${look(role)[1]}`

const AGENT_ICONS: Record<Agent['kind'], string> = { claude, opencode, cmd: commandcode, codex }
export function AgentMark({ agent }: { agent: Agent | undefined }) {
  return agent ? <img className={`agent-mark ${agent.kind}`} src={AGENT_ICONS[agent.kind]} alt="" /> : <span className="agent-mark" aria-hidden>?</span>
}

/** Which agent and model do a run. */
export function RunAgent({ run, agents }: { run: Pick<Run, 'agentLabel' | 'model'> & { purpose?: Run['purpose'] }; agents: Agent[] }) {
  return (
    <span className="run-agent" title={`${run.agentLabel}${run.model && `, ${run.model}`}`}>
      {run.purpose !== 'check' && <AgentMark agent={agents.find((a) => a.label === run.agentLabel)} />}
      {run.model && <strong>{run.model}</strong>}<span className="ellipsis">{run.agentLabel}</span>
    </span>
  )
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const short = (n: number): string => compact.format(n)
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export const money = (n: number): string => (n > 0 && n < 0.01 ? '<$0.01' : dollars.format(n))
export const percent = (part: number, whole: number): string => `${whole ? Math.round((part / whole) * 100) : 0}%`
/** Without what the provider read from its cache, because that costs only a small part. */
export const newTokens = (u: Usage): number => Math.max(0, u.tokens - u.cachedTokens)

export const PHASES: Record<Phase, { name: string; icon: LucideIcon }> = {
  planning: { name: 'Planning', icon: NotebookPen }, running: { name: 'Running', icon: CirclePlay },
  paused: { name: 'Paused', icon: CirclePause }, finished: { name: 'Finished', icon: CircleCheckBig }
}

export const COLUMN_ICONS: Record<string, LucideIcon> = {
  todo: CircleDashed, progress: CirclePlay, waiting: Hourglass, review: ScanEye, signoff: UserCheck, rejected: Undo2, done: CircleCheckBig
}

/** The agents name their tools differently, so the icon comes from the text of the call. */
export function ToolIcon({ text, size = 13 }: { text: string; size?: number }) {
  const Icon = /ezadev_board/.test(text) ? LayoutDashboard
    : /^(mcp__|\w+: )/.test(text) && !/^(read|write|edit|shell)/i.test(text) ? Plug
      : /^(read|open|view)\b/i.test(text) ? FileSearch
        : /^(write|edit|update|patch|create)\b|^\/\S+$/i.test(text) ? FilePen
          : /^(grep|glob|search|find|list)\b/i.test(text) ? Search : SquareTerminal
  return <Icon size={size} />
}

export function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000))
  return <time className="elapsed">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
}

/** Commands that an agent left running. */
export function BackgroundCommands({ commands, note, children }: { commands: BackgroundCommand[]; note?: string; children?: ReactNode }) {
  if (!commands.length) return null
  return (
    <section className="background" aria-label="Running in the background">
      <div>
        <p>{commands.length} {commands.length === 1 ? 'command runs' : 'commands run'} in the background{note && `. ${note}`}</p>
        {commands.map((c) => <p key={c.startedAt + c.title} className="job"><SquareTerminal size={13} /><code className="ellipsis" title={c.title}>{c.title}</code><Elapsed since={c.startedAt} /></p>)}
      </div>
      {children}
    </section>
  )
}

/** For a card: what the member left running, and whether it waits for that. */
export function CardCommands({ run }: { run: ActiveRun }) {
  const { background, waiting } = run
  if (!background.length && !waiting) return null
  return (
    <span className={`live card-commands ${waiting ? 'waiting' : ''}`}>
      <span className="state">
        {waiting ? <Hourglass size={13} /> : <SquareTerminal size={13} />}
        <span>{!background.length ? 'Command ended' : waiting ? 'Waiting' : 'Background'}</span>{background[0] && <Elapsed since={background[0].startedAt} />}
      </span>
      {background.map((c) => <code key={c.startedAt + c.title} title={c.title}>{c.title}</code>)}
    </span>
  )
}

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="15" fill="#0d2b2e" />
      <path d="M32 17v7M16 34v-4a6 6 0 0 1 6-6h20a6 6 0 0 1 6 6v4M32 24v10" fill="none" stroke="#5fd6c8" strokeWidth="3" strokeLinecap="round" />
      <circle cx="32" cy="14" r="5" fill="#eafffb" />
      <rect x="11" y="34" width="10" height="17" rx="3.5" fill="#5fd6c8" />
      <rect x="27" y="34" width="10" height="11" rx="3.5" fill="#ffb454" />
      <rect x="43" y="34" width="10" height="20" rx="3.5" fill="#7fb2ff" />
    </svg>
  )
}

export const lastLine = (text: string | null): string | undefined => text?.trim().split('\n').at(-1) || undefined
