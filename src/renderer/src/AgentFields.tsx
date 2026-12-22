import { useCallback, useRef, useState } from 'react'
import { ChevronDown, CircleAlert, RotateCw } from 'lucide-react'
import type { Agent, AgentChoice, AgentOptions } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { Picker } from './Picker.tsx'
import { AgentMark } from './visuals.tsx'

/** Models and efforts by agent. A string is the error of an agent that did not answer. */
export function useAgentOptions() {
  const [options, setOptions] = useState<Record<string, AgentOptions | string | undefined>>({})
  const requested = useRef(new Set<string>())
  const load = useCallback((agentId: string, refresh = false): void => {
    if (!agentId || (requested.current.has(agentId) && !refresh)) return
    requested.current.add(agentId)
    setOptions((o) => ({ ...o, [agentId]: undefined }))
    api.agentOptions(agentId, refresh)
      .then((r) => setOptions((o) => ({ ...o, [agentId]: r })))
      .catch((e) => setOptions((o) => ({ ...o, [agentId]: errorText(e) })))
  }, [])
  return { options, load }
}

interface Props {
  value: AgentChoice
  agents: Agent[]
  known: AgentOptions | string | undefined
  onPick(choice: AgentChoice): void
  onRetry(): void
}

export function AgentFields({ value: { agentId, model, effort }, agents, known, onPick, onRetry }: Props) {
  const lists = typeof known === 'object' ? known : null
  return (
    <>
      <div className="fields">
        <label className="wide">Agent
          <span className="select"><AgentMark agent={agents.find((a) => a.id === agentId)} /><select value={agentId} onChange={(e) => onPick({ agentId: e.target.value, model: '', effort: '' })}>
            {!agents.some((a) => a.id === agentId) && <option value={agentId}>Not found</option>}
            {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select><ChevronDown size={14} /></span>
        </label>
        <label>Model
          <Picker value={model} choices={lists && [{ value: '', name: 'Agent default' }, ...lists.models]} onPick={(model) => onPick({ agentId, model, effort })} />
        </label>
        <label>Effort
          <span className="select plain"><select value={effort} disabled={!lists?.efforts.length} onChange={(e) => onPick({ agentId, model, effort: e.target.value })}>
            <option value="">Agent default</option>
            {lists?.efforts.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
          </select><ChevronDown size={14} /></span>
        </label>
      </div>
      {typeof known === 'string' && (
        <p className="run-error"><CircleAlert size={14} /><span>Could not read the models: {known}</span><button type="button" className="soft" onClick={onRetry}><RotateCw size={12} />Try again</button></p>
      )}
    </>
  )
}
