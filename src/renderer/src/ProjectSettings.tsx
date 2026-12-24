import { X } from 'lucide-react'
import type { Project } from '../../shared/types.ts'
import { api } from './api.ts'

const RULES = { command: 'Exact command', tool: 'Tool', folder: 'Edits in this folder' }

interface Props {
  project: Project
  onChange(): Promise<void>
  onClose(): void
  attempt(action: () => Promise<unknown>): Promise<void>
}

/** The settings page of one project. */
export function ProjectSettings({ project, onChange, onClose, attempt }: Props) {
  const save = (action: () => Promise<void>) => void attempt(() => action().then(onChange))
  return (
    <main className="team settings">
      <header className="bar drag">
        <div className="titles"><h1 className="ellipsis">{project.name}</h1><span className="muted">Project settings</span></div>
        <button className="icon" aria-label="Close project settings" title="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="team-body">
        <section className="group">
          <div className="setting"><span><strong>Folder</strong><small className="project-path">{project.path}</small></span></div>
          <Lines name="Checks" code lines={project.checks ?? []} placeholder={project.checks ? 'No checks' : 'The orchestrator sets them'}
            note="Commands that the app runs in the project folder when a member hands over a task, for example a type check and the tests. Write one command per line. When a command fails, the task goes back to the member with the output. The orchestrator fills this in with the first request of a project and never changes it afterwards."
            onSave={(checks) => save(() => api.saveChecks(project.id, checks))} />
          <Lines name="Lessons" lines={project.lessons} placeholder="No lessons yet"
            note="Facts about the project that every member reads in every task. The orchestrator adds one when a rejection or your correction shows something that a later request needs. Write one lesson per line. Remove a line that is wrong, because a wrong lesson misleads the whole team."
            onSave={(lessons) => save(() => api.saveLessons(project.id, lessons))} />
          <div className="setting stacked">
            <span><strong>Always allowed</strong><small>What members do without a question, because you chose “Always allow”. Remove a line, and the app asks again.</small></span>
            {project.allowed.length ? (
              <ul className="allowed">
                {project.allowed.map((rule) => (
                  <li key={`${rule.kind} ${rule.value}`}>
                    <span><small>{RULES[rule.kind]}</small><code>{rule.value}</code></span>
                    <button className="icon" aria-label={`Remove ${rule.value}`} title="Remove" onClick={() => save(() => api.removeAllowed(project.id, rule))}><X size={14} /></button>
                  </li>
                ))}
              </ul>
            ) : <small>Nothing yet</small>}
          </div>
        </section>
      </div>
    </main>
  )
}

/** A text field with one entry per line. */
function Lines({ name, note, lines, placeholder, code, onSave }: { name: string; note: string; lines: string[]; placeholder: string; code?: boolean; onSave(lines: string[]): void }) {
  const saved = lines.join('\n')
  return (
    <label className="setting stacked">
      <span><strong>{name}</strong><small>{note}</small></span>
      <textarea key={saved} className={code ? 'code' : ''} defaultValue={saved} placeholder={placeholder} spellCheck={!code} aria-label={name}
        onBlur={(e) => {
          const next = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean)
          // A blur without an edit must not write an old text over newer lines.
          if (next.join('\n') !== saved) onSave(next)
        }} />
    </label>
  )
}
