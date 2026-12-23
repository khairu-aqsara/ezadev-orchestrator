import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, CircleCheck, CircleX, FileDiff, FileMinus2, FilePlus2, GitCommitHorizontal, type LucideIcon, MessageSquarePlus, Undo2 } from 'lucide-react'
import type { ChangeSet, FileChange, Snapshot, Task } from '../../shared/types.ts'
import { api, errorText } from './api.ts'

const STATUSES: Record<FileChange['status'], { name: string; icon: LucideIcon }> = {
  added: { name: 'New', icon: FilePlus2 }, modified: { name: '', icon: FileDiff }, deleted: { name: 'Deleted', icon: FileMinus2 }
}
/** A longer diff starts closed, because it hides the other files. */
const LONG = 500

interface Props {
  snapshot: Snapshot
  /** Absent for the changes of the whole request. */
  task?: Task
  attempt(action: () => Promise<unknown>): Promise<void>
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

export function Changes({ snapshot, task, attempt }: Props) {
  const { conversation, tasks, activeRuns } = snapshot
  const [set, setSet] = useState<ChangeSet | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [choices, setChoices] = useState<Record<string, boolean>>({})
  const [comments, setComments] = useState<Record<string, string>>({})
  const [message, setMessage] = useState(conversation.title)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const request = ++latest.current
    try {
      const next = await api.changes(conversation.id, task?.id ?? null)
      if (request !== latest.current) return
      setSet(next)
      setError(null)
    } catch (e) {
      if (request === latest.current) setError(errorText(e))
    }
  }, [conversation.id, task?.id])
  // A snapshot of the project costs time, so only a real step loads it again, or the return of the user from an editor.
  const step = tasks.map((t) => t.status).join() + activeRuns.map((r) => r.id).join()
  useEffect(() => void load(), [load, step])
  useEffect(() => {
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [load])

  if (error) return <p className="run-error"><CircleX size={14} /><span>Could not read the changes: {error}</span></p>
  if (!set) return <p className="muted">Reading the changes</p>
  const { files, branch } = set
  if (!files.length)
    return <p className="muted">{task ? 'This task has not changed any files.' : 'No changes yet. Work from before this version of the app has no record.'}</p>

  const owner = (f: FileChange): Task | undefined => tasks.find((t) => t.id === f.taskId)
  const ready = (f: FileChange): boolean => !f.committed && ['done', 'cancelled', undefined].includes(owner(f)?.status)
  // A file with earlier edits of the user starts without a check mark, because a commit takes those edits too.
  const isChosen = (f: FileChange): boolean => choices[f.path] ?? !f.mixed
  const chosen = files.filter((f) => ready(f) && isChosen(f))
  const written = files.filter((f) => comments[f.path]?.trim() && ['signoff', 'done'].includes(owner(f)?.status ?? ''))
  const receivers = [...new Set(written.map((f) => owner(f)!))]
  const act = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    await attempt(action)
    setBusy(false)
    await load()
  }
  const undo = () => confirm(`Undo T${task!.seq}? Its files go back to their content before this task. Work of other tasks that relies on it can break.`) && act(() => api.undoTask(task!.id))
  const sendBack = () => act(async () => {
    await api.sendBack(conversation.id, receivers.map((t) => ({
      taskId: t.id, text: written.filter((f) => owner(f) === t).map((f) => `- ${f.path}: ${comments[f.path].trim()}`).join('\n')
    })))
    setComments({})
  })

  return (
    <div className="changes">
      <p className="changes-sum">
        {count(files.length, 'file')} <b className="plus">+{files.reduce((n, f) => n + f.added, 0)}</b> <b className="minus">−{files.reduce((n, f) => n + f.removed, 0)}</b>
      </p>
      {files.map((f) => (
        <File key={f.path} file={f} task={task ? undefined : owner(f)}
          chosen={!task && branch && ready(f) ? isChosen(f) : null}
          onChoose={(on) => setChoices((c) => ({ ...c, [f.path]: on }))}
          comment={comments[f.path]} onComment={['signoff', 'done'].includes(owner(f)?.status ?? '') ? (text) => setComments((c) => ({ ...c, [f.path]: text })) : null} />
      ))}
      {written.length > 0 ? (
        <footer className="changes-bar">
          <p>{count(written.length, 'comment')} for {receivers.map((t) => `T${t.seq}`).join(', ')}. The assignee fixes it, then the gates check again.</p>
          <button className="primary" disabled={busy} onClick={sendBack}><Undo2 size={14} />Send back</button>
        </footer>
      ) : task ? ['signoff', 'done', 'cancelled', 'blocked'].includes(task.status) && (
        <footer className="changes-bar">
          <p>{task.undone ? 'You undid this task. These changes are no longer in the project.' : 'Undo puts these files back as they were before this task.'}</p>
          {!task.undone && <button disabled={busy} onClick={undo}><Undo2 size={14} />Undo this task</button>}
        </footer>
      ) : (branch ? files.some((f) => !f.committed) && (
        <form className="changes-bar" onSubmit={(e) => { e.preventDefault(); void act(() => api.commit(conversation.id, chosen.map((f) => f.path), message.trim())) }}>
          <input value={message} aria-label="Commit message" placeholder="Commit message" onChange={(e) => setMessage(e.target.value)} />
          <button className="primary" disabled={busy || !chosen.length || !message.trim()} title={`Commits to ${branch}. It does not push.`}>
            <GitCommitHorizontal size={15} />Commit {count(chosen.length, 'file')} to <span className="ellipsis">{branch}</span>
          </button>
        </form>
      ) : <p className="muted">This project is not a git repository, so there is no commit.</p>)}
    </div>
  )
}

interface FileProps {
  file: FileChange
  task: Task | undefined
  /** Null when the file cannot be part of a commit now. */
  chosen: boolean | null
  onChoose(on: boolean): void
  comment: string | undefined
  onComment: ((text: string) => void) | null
}

function File({ file, task, chosen, onChoose, comment, onComment }: FileProps) {
  const [open, setOpen] = useState(!file.committed && file.added + file.removed <= LONG)
  const { name, icon: Icon } = STATUSES[file.status]
  const slash = file.path.lastIndexOf('/') + 1
  return (
    <section className={`file ${file.status}`}>
      <header>
        {chosen !== null && <input type="checkbox" checked={chosen} aria-label={`Commit ${file.path}`} onChange={(e) => onChoose(e.target.checked)} />}
        <button className="file-name" aria-expanded={open} title={file.path} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className={open ? 'turned' : ''} /><Icon size={15} />
          <span className="ellipsis"><small>{file.path.slice(0, slash)}</small>{file.path.slice(slash)}</span>
        </button>
        {name && <span className="tag">{name}</span>}
        {file.mixed && <span className="tag mixed" title="This file had uncommitted changes before the agents started. A commit takes those too.">Has earlier edits</span>}
        {file.committed && <span className="tag committed"><CircleCheck size={11} />Committed</span>}
        {task && <span className="tag" title={task.title}>T{task.seq}</span>}
        <span className="counts"><b className="plus">+{file.added}</b> <b className="minus">−{file.removed}</b></span>
        {onComment && <button className="icon" title="Comment, to send it back" aria-label={`Comment on ${file.path}`} onClick={() => onComment(comment ?? '')}><MessageSquarePlus size={15} /></button>}
      </header>
      {comment !== undefined && onComment && (
        <textarea autoFocus rows={2} value={comment} aria-label={`Comment on ${file.path}`} placeholder="What must change in this file?" onChange={(e) => onComment(e.target.value)} />
      )}
      {open && (file.binary ? <p className="muted">Binary file</p> : file.patch === null ? <p className="muted">This change is too large to show.</p>
        : file.patch === '' ? <p className="muted">No change of the text.</p> : <Diff patch={file.patch} />)}
    </section>
  )
}

function Diff({ patch }: { patch: string }) {
  let before = 0, after = 0
  return (
    <div className="diff">
      {patch.replace(/\n$/, '').split('\n').map((line, i) => {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/.exec(line)
        if (hunk) {
          before = Number(hunk[1])
          after = Number(hunk[2])
          return i === 0 && !hunk[3] ? null : <div key={i} className="hunk">{hunk[3] || '⋯'}</div>
        }
        if (line.startsWith('\\')) return <div key={i} className="hunk">No line break at the end of the file</div>
        const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : ''
        return (
          <div key={i} className={`line ${kind}`}>
            <i>{kind === 'add' ? '' : before++}</i><i>{kind === 'remove' ? '' : after++}</i><code>{line.slice(1) || ' '}</code>
          </div>
        )
      })}
    </div>
  )
}
