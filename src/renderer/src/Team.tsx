import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, Plus, RefreshCw, RotateCw, Trash2 } from 'lucide-react'
import type { Agent, AgentOptions, Role } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { Picker } from './Picker.tsx'
import { AgentMark, RoleAvatar } from './visuals.tsx'

const KINDS: Record<Role['kind'], string> = {
  orchestrator: 'Talks to you, plans, and delegates tasks',
  worker: 'Works on tasks',
  gate: 'Checks results. Can approve or reject'
}

interface Props {
  roles: Role[]
  agents: Agent[]
  onChange(roles: Role[]): void
  attempt(action: () => Promise<unknown>): Promise<void>
}

export function Team({ roles, agents, onChange, attempt }: Props) {
  const [options, setOptions] = useState<Record<string, AgentOptions | string | undefined>>({})
  const requested = useRef(new Set<string>())

  const load = (agentId: string, refresh = false): void => {
    if (!agentId || (requested.current.has(agentId) && !refresh)) return
    requested.current.add(agentId)
    setOptions((o) => ({ ...o, [agentId]: undefined }))
    api.agentOptions(agentId, refresh)
      .then((r) => setOptions((o) => ({ ...o, [agentId]: r })))
      .catch((e) => setOptions((o) => ({ ...o, [agentId]: errorText(e) })))
  }
  useEffect(() => roles.forEach((r) => load(r.agentId)), [roles])

  const save = (role: Role) => attempt(async () => {
    await api.saveRole(role)
    onChange(await api.roles())
  })
  const add = () => save({
    id: `role_${Date.now().toString(36)}`, name: 'New role', kind: 'worker', agentId: roles[0]?.agentId ?? '', model: '', effort: '',
    instructions: '', builtin: false
  })

  return (
    <main className="team">
      <header className="bar drag">
        <div className="titles"><h1>Team</h1></div>
        <button onClick={() => [...new Set(roles.map((r) => r.agentId))].forEach((id) => load(id, true))}><RefreshCw size={14} />Refresh models</button>
        <button className="primary" onClick={add}><Plus size={15} />Add role</button>
      </header>
      <div className="team-body">
        <div className="found">
          {agents.length ? agents.map((a) => <span key={a.id} title={a.command}><AgentMark agent={a} />{a.label}</span>)
            : <p>No agents found. Install Claude Code, OpenCode, or Command Code, then reopen the app.</p>}
        </div>
        <p className="lead">Choose who does what. Changes apply from the next agent run, in all projects.</p>
        <div className="roles">
        {roles.map((role) => {
          const known = options[role.agentId]
          const lists = typeof known === 'object' ? known : null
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
              <div className="fields">
                <label className="wide">Agent
                  <span className="select"><AgentMark agent={agents.find((a) => a.id === role.agentId)} /><select value={role.agentId} onChange={(e) => save({ ...role, agentId: e.target.value, model: '', effort: '' })}>
                    {!agents.some((a) => a.id === role.agentId) && <option value={role.agentId}>Not found</option>}
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select><ChevronDown size={14} /></span>
                </label>
                <label>Model
                  <Picker value={role.model} choices={lists && [{ value: '', name: 'Agent default' }, ...lists.models]} onPick={(model) => save({ ...role, model })} />
                </label>
                <label>Effort
                  <span className="select plain"><select value={role.effort} disabled={!lists?.efforts.length} onChange={(e) => save({ ...role, effort: e.target.value })}>
                    <option value="">Agent default</option>
                    {lists?.efforts.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
                  </select><ChevronDown size={14} /></span>
                </label>
              </div>
              {typeof known === 'string' && (
                <p className="run-error"><CircleAlert size={14} /><span>Could not read the models: {known}</span><button className="soft" onClick={() => load(role.agentId, true)}><RotateCw size={12} />Try again</button></p>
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
      </div>
    </main>
  )
}
