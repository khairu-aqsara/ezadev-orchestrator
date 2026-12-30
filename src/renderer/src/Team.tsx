import { type ReactNode, useEffect, useState } from 'react'
import { ChevronRight, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { Agent, AgentChoice, InstructionFile, Role } from '../../shared/types.ts'
import { AgentFields, useAgentOptions } from './AgentFields.tsx'
import { api } from './api.ts'
import { AgentMark, RoleAvatar } from './visuals.tsx'

const KINDS: Record<Role['kind'], string> = {
  orchestrator: 'Talks to you, plans, and delegates tasks',
  worker: 'Works on tasks',
  gate: 'Checks results. Can approve or reject'
}

const agentsOf = (role: Role): string[] => [role, ...role.extra, ...(role.backup ? [role.backup] : []), ...(role.stronger ? [role.stronger] : [])].map((c) => c.agentId)

interface Props {
  roles: Role[]
  agents: Agent[]
  onChange(roles: Role[]): void
  attempt(action: () => Promise<unknown>): Promise<void>
}

const FILES: Record<string, string> = {
  shared: 'Everyone', orchestrator: 'Orchestrator', members: 'All members', worker: 'Members who do the work', gate: 'Members who approve or reject',
  tools: 'Use of tools', messages: 'Messages during the work'
}

/** The Markdown files that hold for more than one role. */
function TeamInstructions({ attempt }: Pick<Props, 'attempt'>) {
  const [files, setFiles] = useState<InstructionFile[]>([])
  const load = () => attempt(async () => setFiles(await api.instructionFiles()))
  useEffect(() => {
    void load()
    // The user comes back from the editor.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])
  return (
    <section className="role team-files">
      <h2>Instructions for the team</h2>
      <p className="muted">Markdown files. Open one to change it. A change counts from the next start of an agent.</p>
      {files.map((f) => (
        <div key={f.name} className="team-file">
          <div>
            <b>{FILES[f.name] ?? f.name}</b> <code>{f.name}.md</code>
            {f.problem && <p className="problem">The app uses the default. {f.problem}</p>}
          </div>
          <span className="muted">{f.own ? 'Your version' : 'Default'}</span>
          {f.own && <button onClick={() => confirm(`Delete your version of ${f.name}.md and use the default?`) && attempt(async () => { await api.resetInstructions(f.name); await load() })}>Use the default</button>}
          <button onClick={() => attempt(async () => { await api.editInstructions(f.name); await load() })}>Open</button>
        </div>
      ))}
    </section>
  )
}

/** An agent that a role uses only in a special case. */
function SpareAgent({ title, use, value, agents, options, load, first, onPick, children }: {
  title: string; use: string; value: AgentChoice | null; agents: Agent[]; children: ReactNode
  /** The choice that the switch starts with. */ first(): AgentChoice; onPick(choice: AgentChoice | null): void
} & Pick<ReturnType<typeof useAgentOptions>, 'options' | 'load'>) {
  return (
    <details>
      <summary><ChevronRight size={13} className="chevron" />{title}: {value ? agents.find((a) => a.id === value.agentId)?.label ?? 'not found' : 'none'}</summary>
      <p className="muted">{children}</p>
      <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => onPick(e.target.checked ? first() : null)} />
        {use}
      </label>
      {value && <AgentFields value={value} agents={agents} known={options[value.agentId]} onRetry={() => load(value.agentId, true)} onPick={onPick} />}
    </details>
  )
}

export function Team({ roles, agents, onChange, attempt }: Props) {
  const { options, load } = useAgentOptions()
  useEffect(() => roles.flatMap(agentsOf).forEach((id) => load(id)), [roles])

  const save = (role: Role) => attempt(async () => {
    await api.saveRole(role)
    onChange(await api.roles())
  })
  /** A new entry starts with an agent that the role does not use yet. */
  const another = (used: string[]): AgentChoice => ({ agentId: (agents.find((a) => !used.includes(a.id)) ?? agents[0])?.id ?? '', model: '', effort: '' })
  const add = () => save({
    id: `role_${Date.now().toString(36)}`, name: 'New role', kind: 'worker', agentId: roles[0]?.agentId ?? '', model: '', effort: '',
    instructions: '', builtin: false, extra: [], backup: null, stronger: null
  })

  return (
    <main className="team">
      <header className="bar drag">
        <div className="titles"><h1>Team</h1></div>
        <button onClick={() => [...new Set(roles.flatMap(agentsOf))].forEach((id) => load(id, true))}><RefreshCw size={14} />Refresh models</button>
        <button className="primary" onClick={add}><Plus size={15} />Add role</button>
      </header>
      <div className="team-body">
        <div className="found">
          {agents.length ? agents.map((a) => <span key={a.id} title={a.command}><AgentMark agent={a} />{a.label}</span>)
            : <p>No agents found. Install Claude Code, OpenCode, Command Code, or Codex, then reopen the app.</p>}
        </div>
        <p className="lead">Choose who does what. Changes apply from the next agent run, in all projects.</p>
        <div className="roles">
        {roles.map((role) => {
          return (
            <section key={role.id} className="role">
              <div className="role-head">
                <RoleAvatar role={role} size={40} />
                <div>
                {role.builtin ? <h2>{role.name}</h2> : (
                  <input className="name" defaultValue={role.name} aria-label="Role name"
                    onBlur={(e) => e.target.value.trim() && e.target.value !== role.name && save({ ...role, name: e.target.value.trim() })} />
                )}
                <p className="muted">{KINDS[role.kind]}</p>
                </div>
              </div>
              <AgentFields value={role} agents={agents} known={options[role.agentId]} onRetry={() => load(role.agentId, true)}
                onPick={({ agentId, model, effort }) => save({ ...role, agentId, model, effort })} />
              {role.extra.map((choice, i) => (
                <div key={i} className="extra">
                  <div className="row"><span>Agent {i + 2}</span>
                    <button className="soft" aria-label={`Remove agent ${i + 2} of ${role.name}`} onClick={() => save({ ...role, extra: role.extra.filter((_, n) => n !== i) })}><Trash2 size={12} />Remove</button>
                  </div>
                  <AgentFields value={choice} agents={agents} known={options[choice.agentId]} onRetry={() => load(choice.agentId, true)}
                    onPick={(picked) => save({ ...role, extra: role.extra.map((c, n) => (n === i ? picked : c)) })} />
                </div>
              ))}
              {role.kind !== 'orchestrator' && (
                <div className="more-agents">
                  <button className="soft" onClick={() => save({ ...role, extra: [...role.extra, another([role.agentId, ...role.extra.map((c) => c.agentId)])] })}><Plus size={12} />Add agent</button>
                  <p className="muted">{role.extra.length ? 'They share the tasks. Each task goes to the agent with the least to do.' : 'Add one to share the tasks of this role.'}</p>
                </div>
              )}
              <SpareAgent title="Backup" use="Use a backup" value={role.backup} agents={agents} options={options} load={load}
                first={() => another([role.agentId, ...role.extra.map((c) => c.agentId)])} onPick={(backup) => save({ ...role, backup })}>
                Takes over when an agent above fails, for example at its usage limit. It starts without the memory of the other one, from the task and the changes so far.
              </SpareAgent>
              {role.kind === 'worker' && (
                <SpareAgent title="Stronger agent" use="Use a stronger agent" value={role.stronger} agents={agents} options={options} load={load}
                  first={() => ({ agentId: role.agentId, model: role.model, effort: role.effort })} onPick={(stronger) => save({ ...role, stronger })}>
                  Takes over a task after the second rejection, in a new session. Choose a better model or a higher effort. If its work is rejected too, the orchestrator looks for the cause.
                </SpareAgent>
              )}
              <details>
                <summary><ChevronRight size={13} className="chevron" />Role instructions</summary>
                <p className="muted">Added on top of the agent's CLAUDE.md. It does not replace it.</p>
                <textarea defaultValue={role.instructions} rows={6} aria-label={`Instructions for ${role.name}`}
                  onBlur={(e) => e.target.value !== role.instructions && save({ ...role, instructions: e.target.value })} />
                {!role.builtin && (
                  <div className="row">
                    <label className="check">
                      <input type="checkbox" checked={role.kind === 'gate'} onChange={(e) => save({ ...role, kind: e.target.checked ? 'gate' : 'worker' })} />
                      Can approve and reject tasks
                    </label>
                    <button onClick={() => confirm(`Remove the role "${role.name}"?`) && attempt(async () => { await api.removeRole(role.id); onChange(await api.roles()) })}><Trash2 size={14} />Remove role</button>
                  </div>
                )}
              </details>
            </section>
          )
        })}
        </div>
        <TeamInstructions attempt={attempt} />
      </div>
    </main>
  )
}
