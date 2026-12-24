import { useCallback, useEffect, useState } from 'react'
import { Columns3, Info, Palette, RotateCw, TriangleAlert, UsersRound, Wrench, X, type LucideIcon } from 'lucide-react'
import type { Agent, Choice, Fonts, Project, Role, Settings, SettingsTab, Tools } from '../../shared/types.ts'
import icon from '../../../build/icon.svg'
import { author, version } from '../../../package.json'
import { api, errorText } from './api.ts'
import { applySettings } from './fonts.ts'
import { Picker } from './Picker.tsx'
import { Team } from './Team.tsx'

const TABS: Record<SettingsTab, { name: string; icon: LucideIcon }> = {
  appearance: { name: 'Appearance', icon: Palette }, team: { name: 'Team', icon: UsersRound }, tasks: { name: 'Tasks', icon: Columns3 },
  tools: { name: 'Tools', icon: Wrench }, about: { name: 'About', icon: Info }
}
const SYSTEM: Choice = { value: 'system-ui', name: 'System' }
const FONTS = [
  { key: 'uiFont', name: 'Interface', note: 'Menus, board, and buttons' },
  { key: 'userFont', name: 'Your messages', note: 'What you write in the chat' },
  { key: 'agentFont', name: 'Agent responses', note: 'Replies in the chat and in task activity' },
  { key: 'codeFont', name: 'Code', note: 'Code, commands, and file names' }
] as const
const SIZES = [12, 13, 14, 15, 16, 18]
const LIMITS = [1, 2, 3, 4, 5, 6]
const RULES = { command: 'Exact command', tool: 'Tool', folder: 'Edits in this folder' }

export function SettingsWindow({ first }: { first: SettingsTab }) {
  const [tab, setTab] = useState(first)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [error, setError] = useState<string | null>(null)
  const attempt = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError(null)
      await action()
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    void api.settings().then(setSettings)
    void api.roles().then(setRoles)
    void api.agents().then(setAgents)
    return window.bridge.on('tab', setTab)
  }, [])
  const change = (fields: Partial<Settings>): void => {
    const next = { ...settings!, ...fields }
    setSettings(next)
    applySettings(next)
    void attempt(() => api.saveSettings(next))
  }

  if (!settings) return null
  return (
    <div className="app settings">
      <nav className="sidebar">
        <div className="drag titlebar" />
        {(Object.keys(TABS) as SettingsTab[]).map((id) => {
          const { name, icon: Icon } = TABS[id]
          return <button key={id} className={`nav-item ${id === tab ? 'active' : ''}`} aria-current={id === tab ? 'page' : undefined} onClick={() => setTab(id)}><Icon size={16} />{name}</button>
        })}
      </nav>
      <div className="stage">
        {tab === 'team' ? <Team roles={roles} agents={agents} onChange={setRoles} attempt={attempt} /> : (
          <main className="team">
            <header className="bar drag"><div className="titles"><h1>{TABS[tab].name}</h1></div></header>
            <div className="team-body">
              {tab === 'appearance' && <Appearance settings={settings} change={change} />}
              {tab === 'tasks' && <Tasks settings={settings} change={change} attempt={attempt} />}
              {tab === 'tools' && <ToolsTab settings={settings} change={change} attempt={attempt} />}
              {tab === 'about' && <About />}
            </div>
          </main>
        )}
      </div>
      {error && (
        <div className="toast" role="alert">
          <TriangleAlert size={16} /><span>{error}</span>
          <button className="icon" aria-label="Close" onClick={() => setError(null)}><X size={15} /></button>
        </div>
      )}
    </div>
  )
}

interface TabProps { settings: Settings; change(fields: Partial<Settings>): void }

function Appearance({ settings, change }: TabProps) {
  const [fonts, setFonts] = useState<Fonts | null>(null)
  useEffect(() => void api.fonts().then(setFonts), [])
  const choices = (key: (typeof FONTS)[number]['key']): Choice[] | null => {
    if (!fonts) return null
    // All fonts stay available for code, because some coding fonts do not declare their fixed width.
    const names = key === 'codeFont' ? [...new Set([...fonts.fixed, ...fonts.all])] : fonts.all
    const list = names.map((name) => ({ value: name, name }))
    return key === 'codeFont' ? list : [SYSTEM, ...list]
  }
  return (
    <>
      <section className="preview" aria-label="Preview">
        <p className="user">Can Gold members get 10% off at checkout?</p>
        <div className="agent">
          <p>Yes. I add the rate in <code>src/discount.ts</code>, before tax:</p>
          <pre>{'const rate = { gold: 0.10, silver: 0.05 }\nreturn total * (1 - rate[tier])'}</pre>
        </div>
      </section>
      <section className="group">
        {FONTS.map(({ key, name, note }) => (
          <label key={key} className="setting">
            <span><strong>{name}</strong><small>{note}</small></span>
            <Picker value={settings[key]} choices={choices(key)} asFont onPick={(value) => change({ [key]: value })} />
          </label>
        ))}
        <div className="setting">
          <span><strong>Text size</strong><small>The chat, task details, and documents</small></span>
          <Segments name="Text size" options={SIZES} value={settings.chatSize} onPick={(chatSize) => change({ chatSize })} />
        </div>
      </section>
    </>
  )
}

const TOOLS = [
  {
    key: 'codegraph', name: 'CodeGraph', install: 'curl -fsSL https://raw.githubusercontent.com/colbymchenry/codegraph/main/install.sh | sh',
    note: 'An index of the code. When it is on, each agent must look there before it searches or reads code, and cannot hand over or review without it. The orchestrator asks you before it indexes a new project.'
  },
  {
    key: 'rtk', name: 'RTK', install: 'brew install rtk',
    note: 'Shortens the output of shell commands, which saves tokens. When it is on, commands of Claude Code and OpenCode run through it. Command Code gets it as an instruction only.'
  }
] as const

function ToolsTab({ settings, change, attempt }: TabProps & { attempt(action: () => Promise<unknown>): Promise<void> }) {
  const [found, setFound] = useState<Tools | null>(null)
  const check = useCallback(() => {
    setFound(null)
    void attempt(async () => setFound(await api.tools()))
  }, [attempt])
  useEffect(check, [check])
  return (
    <section className="group">
      {TOOLS.map(({ key, name, note, install }) => {
        const version = found?.[key], missing = found !== null && !version
        return (
          <div key={key} className="setting tool-setting">
            <span>
              <strong>{name}</strong><small>{note}</small>
              <small className={missing ? 'missing' : ''}>{!found ? 'Looking for it…' : version ? `Installed, version ${version}` : 'Not installed. Run this in a terminal, then check again:'}</small>
              {missing && <span className="install"><code>{install}</code><button onClick={check}><RotateCw size={13} />Check again</button></span>}
            </span>
            {/* A tool that disappeared can still be switched off. */}
            <input type="checkbox" role="switch" className="switch" aria-label={`Use ${name}`} checked={settings[key]} disabled={!version && !settings[key]}
              onChange={(e) => change({ [key]: e.target.checked })} />
          </div>
        )
      })}
    </section>
  )
}

function Tasks({ settings, change, attempt }: TabProps & { attempt(action: () => Promise<unknown>): Promise<void> }) {
  const [projects, setProjects] = useState<Project[]>([])
  const load = useCallback(async () => setProjects(await api.projects()), [])
  useEffect(() => {
    void load()
    // The user can add a project in the main window while this one is open.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [load])
  return (
    <>
    <section className="group">
      <div className="setting">
        <span><strong>Tasks at the same time</strong><small>Highest number for each project. 1 runs tasks one after another.</small></span>
        <Segments name="Tasks at the same time" options={LIMITS} value={settings.parallel} onPick={(parallel) => change({ parallel })} />
      </div>
      <p className="setting-note">Tasks run together only when they change different files. A task that needs a file of another task waits until that task is done. More tasks at once use up your agent limits faster.</p>
    </section>
    {projects.length > 0 && (
      <section className="group checks">
        <p className="setting-note">Checks are commands that the app runs in the project folder when a member hands over a task, for example a type check and the tests. Write one command per line. When a command fails, the task goes back to the member with the output. The orchestrator fills this in with the first request of a project and never changes it afterwards.</p>
        {projects.map((p) => ({ ...p, checks: p.checks ?? [], unset: !p.checks })).map((p) => (
          <label key={p.id} className="setting">
            <span><strong>{p.name}</strong><small className="ellipsis" title={p.path}>{p.path}</small></span>
            <textarea key={p.checks.join('\n')} rows={Math.max(2, p.checks.length)} defaultValue={p.checks.join('\n')} placeholder={p.unset ? 'The orchestrator sets them' : 'No checks'} spellCheck={false} aria-label={`Checks for ${p.name}`}
              onBlur={(e) => {
                const checks = e.target.value.split('\n').map((c) => c.trim()).filter(Boolean)
                // A blur without an edit must not write an old text over newer checks.
                if (checks.join('\n') !== p.checks.join('\n')) void attempt(() => api.saveChecks(p.id, checks).then(load))
              }} />
          </label>
        ))}
      </section>
    )}
    {projects.length > 0 && (
      <section className="group checks">
        <p className="setting-note">Lessons are facts about a project that every member reads in every task. The orchestrator adds one when a rejection or your correction shows something that a later request needs. Write one lesson per line. Remove a line that is wrong, because a wrong lesson misleads the whole team.</p>
        {projects.map((p) => (
          <label key={p.id} className="setting">
            <span><strong>{p.name}</strong><small className="ellipsis" title={p.path}>{p.path}</small></span>
            <textarea key={p.lessons.join('\n')} rows={2} className="lessons" defaultValue={p.lessons.join('\n')} placeholder="No lessons yet" aria-label={`Lessons for ${p.name}`}
              onBlur={(e) => {
                const lessons = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean)
                if (lessons.join('\n') !== p.lessons.join('\n')) void attempt(() => api.saveLessons(p.id, lessons).then(load))
              }} />
          </label>
        ))}
      </section>
    )}
    {projects.length > 0 && (
      <section className="group checks">
        <p className="setting-note">Always allowed lists what members do without a question, because you chose “Always allow”. Remove a line, and the app asks again.</p>
        {projects.map((p) => (
          <div key={p.id} className="setting">
            <span><strong>{p.name}</strong><small className="ellipsis" title={p.path}>{p.path}</small></span>
            {p.allowed.length ? (
              <ul className="allowed">
                {p.allowed.map((rule) => (
                  <li key={`${rule.kind} ${rule.value}`}>
                    <span><small>{RULES[rule.kind]}</small><code>{rule.value}</code></span>
                    <button className="icon" aria-label={`Remove ${rule.value}`} title="Remove" onClick={() => void attempt(() => api.removeAllowed(p.id, rule).then(load))}><X size={14} /></button>
                  </li>
                ))}
              </ul>
            ) : <small>Nothing yet</small>}
          </div>
        ))}
      </section>
    )}
    </>
  )
}

function About() {
  return (
    <>
      <section className="about">
        <img src={icon} alt="" width={104} height={104} />
        <h2>Ezadev Orchestrator</h2>
        <small>Version {version}</small>
        <p>Turns the coding agents on your computer into one software team. You describe what you need in a chat. The orchestrator writes the plan, and after you approve it, gives each task to a team member and has the work reviewed. You follow everything on the board and commit the changes you want to keep.</p>
      </section>
      <section className="group">
        <div className="setting"><span><strong>Author</strong></span><span>{author}</span></div>
        <div className="setting"><span><strong>Works with</strong></span><span>Claude Code, OpenCode, Command Code</span></div>
      </section>
    </>
  )
}

function Segments({ name, options, value, onPick }: { name: string; options: number[]; value: number; onPick(value: number): void }) {
  return (
    <div className="segments" role="radiogroup" aria-label={name}>
      {options.map((n) => <button key={n} role="radio" aria-checked={n === value} onClick={() => onPick(n)}>{n}</button>)}
    </div>
  )
}
