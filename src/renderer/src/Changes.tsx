import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, CircleCheck, CircleX, FileDiff, FileMinus2, FilePlus2, GitCommitHorizontal, type LucideIcon, MessageSquarePlus, SearchCheck, Sparkles, Undo2, X } from 'lucide-react'
import { isCovered } from '../../shared/scope.ts'
import type { ChangeSet, FileChange, GitInfo, Snapshot, Task } from '../../shared/types.ts'
import { api, errorText } from './api.ts'

const STATUSES: Record<FileChange['status'], { name: string; icon: LucideIcon }> = {
  added: { name: 'New', icon: FilePlus2 }, modified: { name: '', icon: FileDiff }, deleted: { name: 'Deleted', icon: FileMinus2 }
}
/** A longer diff starts closed, because it hides the other files. */
const LONG = 500

/** Longer selections are cut in the message. The agents can read the whole diff. */
const QUOTED = 20

/** A comment on lines of a diff. It keeps the lines, because the file can change before the user sends it. */
interface Note {
  id: number
  path: string
  /** Position in the diff of the last line, under which the comment is shown. */
  row: number
  /** For example "lines 39 to 49". */
  where: string
  quote: string
  text: string
}
type Selected = Pick<Note, 'row' | 'where' | 'quote'>

interface Props {
  snapshot: Snapshot
  /** Absent for the changes of the whole request. */
  task?: Task
  attempt(action: () => Promise<unknown>): Promise<void>
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

export function Changes({ snapshot, task, attempt }: Props) {
  const { conversation, messages, tasks, activeRuns } = snapshot
  const [set, setSet] = useState<ChangeSet | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [choices, setChoices] = useState<Record<string, boolean>>({})
  const [comments, setComments] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Note[]>([])
  const [message, setMessage] = useState(conversation.title)
  const [push, setPush] = useState<GitInfo['push']>(null)
  const [busy, setBusy] = useState(false)
  const [writing, setWriting] = useState(false)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const request = ++latest.current
    try {
      const [next, git] = await Promise.all([
        api.changes(conversation.id, task?.id ?? null), task ? null : api.gitInfo(conversation.projectId).catch(() => null)
      ])
      if (request !== latest.current) return
      setSet(next)
      setPush(git?.push ?? null)
      setError(null)
    } catch (e) {
      if (request === latest.current) setError(errorText(e))
    }
  }, [conversation.id, conversation.projectId, task?.id])
  // A snapshot of the project costs time, so only a real step loads it again, or the return of the user from an editor.
  const step = tasks.map((t) => t.status).join() + activeRuns.map((r) => r.id).join()
    // The app notes each switch of the branch in the chat.
    + messages.findLast((m) => m.author === 'system')?.id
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
  // On Windows, the folder has backslashes, but git paths never do.
  const planning = conversation.docsDir ? [conversation.docsDir.replaceAll('\\', '/')] : []
  // A file with earlier edits of the user starts without a check mark, because a commit takes those edits too.
  // The planning notes also do. Otherwise, the commit button stays after all code is committed.
  const isChosen = (f: FileChange): boolean => choices[f.path] ?? (!f.mixed && !isCovered(f.path, planning))
  const chosen = files.filter((f) => ready(f) && isChosen(f))
  const takesNotes = (f: FileChange): boolean => owner(f)?.status === 'signoff'
  const written = files.flatMap((f) => [
    ...(comments[f.path]?.trim() && ['signoff', 'done'].includes(owner(f)?.status ?? '') ? [{ task: owner(f)!, text: `- ${f.path}: ${comments[f.path].trim()}` }] : []),
    ...(takesNotes(f) ? notes.filter((n) => n.path === f.path && n.text.trim()) : [])
      .map((n) => ({ task: owner(f)!, text: `- ${f.path}, ${n.where}: ${n.text.trim()}\n\n${n.quote}\n` }))
  ])
  const receivers = [...new Set(written.map((w) => w.task))]
  const act = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    await attempt(action)
    setBusy(false)
    await load()
  }
  const commit = (andPush: boolean) => act(async () => {
    await api.commit(conversation.id, chosen.map((f) => f.path), message.trim())
    // It describes these files, not the next ones.
    setMessage(conversation.title)
    if (andPush) await api.push(conversation.id)
  })
  const write = async (): Promise<void> => {
    setWriting(true)
    await attempt(async () => setMessage(await api.commitMessage(conversation.id, chosen.map((f) => f.path))))
    setWriting(false)
  }
  const undo = () => confirm(`Undo T${task!.seq}? Its files go back to their content before this task. Work of other tasks that relies on it can break.`) && act(() => api.undoTask(task!.id))
  const send = (method: 'sendBack' | 'object') => act(async () => {
    await api[method](conversation.id, receivers.map((t) => ({
      taskId: t.id, text: written.filter((w) => w.task === t).map((w) => w.text).join('\n').trimEnd()
    })))
    setComments({})
    setNotes([])
  })

  return (
    <div className="changes">
      <p className="changes-sum">
        {count(files.length, 'file')} <b className="plus">+{files.reduce((n, f) => n + f.added, 0)}</b> <b className="minus">−{files.reduce((n, f) => n + f.removed, 0)}</b>
        {files.some(takesNotes) && ' Select lines to comment on them.'}
      </p>
      {files.map((f) => (
        <File key={f.path} file={f} task={task ? undefined : owner(f)}
          chosen={!task && branch && ready(f) ? isChosen(f) : null}
          onChoose={(on) => setChoices((c) => ({ ...c, [f.path]: on }))}
          comment={comments[f.path]} onComment={['signoff', 'done'].includes(owner(f)?.status ?? '') ? (text) => setComments((c) => ({ ...c, [f.path]: text })) : null}
          notes={takesNotes(f) ? notes.filter((n) => n.path === f.path) : []}
          onSelect={takesNotes(f) ? (lines) => setNotes((all) => [...all, { ...lines, id: Math.max(0, ...all.map((n) => n.id)) + 1, path: f.path, text: '' }]) : null}
          onNote={(id, text) => setNotes((all) => text === null ? all.filter((n) => n.id !== id) : all.map((n) => (n.id === id ? { ...n, text } : n)))} />
      ))}
      {written.length > 0 ? (
        <footer className="changes-bar">
          <p>{count(written.length, 'comment')} for {receivers.map((t) => `T${t.seq}`).join(', ')}</p>
          <button disabled={busy} title="Without a check by the orchestrator. The assignee fixes it, then the gates check again." onClick={() => send('sendBack')}><Undo2 size={14} />Send back</button>
          {receivers.every((t) => t.status === 'signoff') && (
            <button className="primary" disabled={busy} title="The orchestrator checks your comments. If you are right, it rejects the task. If not, it tells you why in the chat." onClick={() => send('object')}>
              <SearchCheck size={14} />Send to orchestrator
            </button>
          )}
        </footer>
      ) : task ? ['signoff', 'done', 'cancelled', 'blocked'].includes(task.status) && (
        <footer className="changes-bar">
          <p>{task.undone ? 'You undid this task. These changes are no longer in the project.' : 'Undo puts these files back as they were before this task.'}</p>
          {!task.undone && <button disabled={busy} onClick={undo}><Undo2 size={14} />Undo this task</button>}
        </footer>
      ) : (branch ? chosen.length > 0 ? (
        <form className="changes-bar commit" onSubmit={(e) => { e.preventDefault(); void commit(false) }}>
          <textarea rows={1} value={message} readOnly={writing} aria-label="Commit message" placeholder="Commit message" onChange={(e) => setMessage(e.target.value)} />
          <div className="row">
            <button type="button" disabled={busy || writing} title="The agent of the orchestrator writes the message from the checked files. This uses tokens." onClick={write}>
              <Sparkles size={14} />{writing ? 'Writing the message' : 'Generate message'}
            </button>
            <button className={push ? '' : 'primary'} disabled={busy || writing || !message.trim()} title={`Commits to ${branch}. It does not push.`}>
              <GitCommitHorizontal size={15} />Commit {count(chosen.length, 'file')} to <span className="ellipsis">{branch}</span>
            </button>
            {push && (
              <button type="button" className="primary" disabled={busy || writing || !message.trim()} title={`Commits, then pushes all commits of ${branch} to ${push.remote}/${branch}.`} onClick={() => commit(true)}>
                <ArrowUp size={14} />Commit and push
              </button>
            )}
          </div>
        </form>
      ) : push && push.commits > 0 && (
        <footer className="changes-bar">
          <p>{count(push.commits, 'commit')} not pushed</p>
          <button className="primary" disabled={busy} title={`Pushes to ${push.remote}/${branch}.`} onClick={() => act(() => api.push(conversation.id))}><ArrowUp size={14} />Push <span className="ellipsis">{branch}</span></button>
        </footer>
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
  notes: Note[]
  /** Null when the lines cannot get a comment now. */
  onSelect: ((lines: Selected) => void) | null
  /** Null removes the comment. */
  onNote(id: number, text: string | null): void
}

function File({ file, task, chosen, onChoose, comment, onComment, notes, onSelect, onNote }: FileProps) {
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
        : file.patch === '' ? <p className="muted">No change of the text.</p> : <Diff patch={file.patch} notes={notes} onSelect={onSelect} onNote={onNote} />)}
    </section>
  )
}

interface Row { kind: 'add' | 'remove' | 'same' | 'hunk'; before: number; after: number; text: string }

function rowsOf(patch: string): Row[] {
  let before = 0, after = 0
  return patch.replace(/\n$/, '').split('\n').flatMap((line, i): Row[] => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/.exec(line)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      return i === 0 && !hunk[3] ? [] : [{ kind: 'hunk', before, after, text: hunk[3] || '⋯' }]
    }
    if (line.startsWith('\\')) return [{ kind: 'hunk', before, after, text: 'No line break at the end of the file' }]
    const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : 'same'
    return [{ kind, before: kind === 'add' ? before : before++, after: kind === 'remove' ? after : after++, text: line.slice(1) }]
  })
}

/** Names the lines by their numbers in the new file, or in the old one when all of them were removed. */
function selectedLines(rows: Row[], from: number, to: number): Selected {
  const lines = rows.slice(from, to + 1).filter((r) => r.kind !== 'hunk')
  const kept = lines.filter((r) => r.kind !== 'remove')
  const numbers = kept.length ? kept.map((r) => r.after) : lines.map((r) => r.before)
  const [first, last] = [numbers[0], numbers.at(-1)!]
  const quote = lines.slice(0, QUOTED).map((r) => `    ${{ add: '+', remove: '-', same: ' ', hunk: '' }[r.kind]}${r.text}`)
  if (lines.length > QUOTED) quote.push(`    … ${count(lines.length - QUOTED, 'more line')}`)
  return { row: to, where: `${kept.length ? '' : 'removed '}${first === last ? `line ${first}` : `lines ${first} to ${last}`}`, quote: quote.join('\n') }
}

function Diff({ patch, notes, onSelect, onNote }: { patch: string } & Pick<FileProps, 'notes' | 'onSelect' | 'onNote'>) {
  const rows = useMemo(() => rowsOf(patch), [patch])
  const root = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  useEffect(() => {
    setSelected(null)
    if (!onSelect) return
    const read = (): void => {
      const selection = getSelection()
      const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null
      if (!range || !root.current?.contains(range.startContainer)) return setSelected(null)
      // A selection that ends before the first letter of a line does not hold that line.
      const inside = [...root.current.querySelectorAll<HTMLElement>('.line')].filter((line) => {
        const text = document.createRange()
        text.selectNodeContents(line.querySelector('code')!.firstChild!)
        return range.compareBoundaryPoints(Range.START_TO_END, text) > 0 && range.compareBoundaryPoints(Range.END_TO_START, text) < 0
      }).map((line) => Number(line.dataset.row))
      setSelected(inside.length ? selectedLines(rows, inside[0], inside.at(-1)!) : null)
    }
    // A click into a selection clears it only after the event.
    const later = (): void => void setTimeout(read)
    document.addEventListener('mouseup', later)
    document.addEventListener('keyup', later)
    return () => { document.removeEventListener('mouseup', later); document.removeEventListener('keyup', later) }
  }, [rows, !onSelect])
  const add = (): void => {
    onSelect!(selected!)
    setSelected(null)
    getSelection()?.removeAllRanges()
  }
  return (
    <div className="diff" ref={root}>
      {rows.map((r, i) => (
        <Fragment key={i}>
          {r.kind === 'hunk' ? <div className="hunk">{r.text}</div> : (
            <div className={`line ${r.kind}`} data-row={i}>
              <i>{r.kind === 'add' ? '' : r.before}</i><i>{r.kind === 'remove' ? '' : r.after}</i><code>{r.text || ' '}</code>
              {selected?.row === i && <button className="primary" onMouseDown={(e) => e.preventDefault()} onClick={add}><MessageSquarePlus size={13} />Comment</button>}
            </div>
          )}
          {notes.filter((n) => Math.min(n.row, rows.length - 1) === i).map((n) => (
            <div key={n.id} className="note">
              <header><span>Comment on {n.where}</span><button className="icon" title="Remove this comment" aria-label={`Remove the comment on ${n.where}`} onClick={() => onNote(n.id, null)}><X size={14} /></button></header>
              <textarea autoFocus rows={2} value={n.text} aria-label={`Comment on ${n.where}`} placeholder="What is wrong here?" onChange={(e) => onNote(n.id, e.target.value)} />
            </div>
          ))}
        </Fragment>
      ))}
    </div>
  )
}
