import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type {
  ActiveRun, AllowRule, Attachment, Conversation, ConversationSummary, Message, Phase, Project, Role, Run, RunItem, Settings, Spend, Task, TaskEvent, Usage, UsageRow, UsageRun
} from '../shared/types.ts'
import { onWindows } from './processes.ts'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY, projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, phase TEXT NOT NULL DEFAULT 'planning', docsDir TEXT,
  sessionId TEXT, sessionAgent TEXT, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, conversationId INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY, conversationId INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  source TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, conversationId INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, roleId TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo', criteria TEXT NOT NULL, gates TEXT NOT NULL,
  gateIndex INTEGER NOT NULL DEFAULT 0, dependsOn TEXT NOT NULL, rejections INTEGER NOT NULL DEFAULT 0,
  sessionId TEXT, sessionAgent TEXT, pendingNote TEXT, updatedAt TEXT NOT NULL,
  UNIQUE (conversationId, seq));
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, conversationId INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  taskId INTEGER REFERENCES tasks(id) ON DELETE CASCADE, roleId TEXT NOT NULL, agentLabel TEXT NOT NULL,
  model TEXT NOT NULL, purpose TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', error TEXT,
  startedAt TEXT NOT NULL, endedAt TEXT);
CREATE TABLE IF NOT EXISTS run_items (
  id INTEGER PRIMARY KEY, runId INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, key TEXT, text TEXT NOT NULL, status TEXT, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS run_changes (
  runId INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, base TEXT NOT NULL, head TEXT, end TEXT,
  paths TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, agentId TEXT NOT NULL,
  model TEXT NOT NULL, effort TEXT NOT NULL, instructions TEXT NOT NULL, builtin INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session_costs (sessionId TEXT PRIMARY KEY, total REAL NOT NULL);
CREATE TABLE IF NOT EXISTS deleted_usage (
  id INTEGER PRIMARY KEY, startedAt TEXT NOT NULL, cost REAL NOT NULL, tokens INTEGER NOT NULL, cachedTokens INTEGER NOT NULL, outputTokens INTEGER NOT NULL,
  roleId TEXT NOT NULL, agentLabel TEXT NOT NULL, model TEXT NOT NULL, projectId INTEGER NOT NULL, project TEXT NOT NULL,
  conversationId INTEGER NOT NULL, taskId INTEGER, seq INTEGER, assignee TEXT);
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversationId);
CREATE INDEX IF NOT EXISTS runs_conversation ON runs (conversationId, status);
CREATE INDEX IF NOT EXISTS runs_task ON runs (taskId);
CREATE INDEX IF NOT EXISTS run_items_run ON run_items (runId);
CREATE INDEX IF NOT EXISTS task_events_task ON task_events (taskId);
`

type Row = Record<string, any>
const now = (): string => new Date().toISOString()
const JSON_COLUMNS = new Set(['criteria', 'gates', 'dependsOn', 'files', 'orchestrator', 'lessons', 'allowed'])
/** Columns that came after the first version. */
const ADDED_COLUMNS = {
  projects: { checks: "TEXT NOT NULL DEFAULT 'null'", skipIndex: 'INTEGER NOT NULL DEFAULT 0', lessons: "TEXT NOT NULL DEFAULT '[]'", allowed: "TEXT NOT NULL DEFAULT '[]'" },
  tasks: {
    files: "TEXT NOT NULL DEFAULT '[]'", parked: 'INTEGER NOT NULL DEFAULT 0', exclusive: 'INTEGER NOT NULL DEFAULT 0',
    runChecks: 'INTEGER NOT NULL DEFAULT 1', unchecked: 'INTEGER NOT NULL DEFAULT 0', undone: 'INTEGER NOT NULL DEFAULT 0',
    held: 'INTEGER NOT NULL DEFAULT 0', escalated: 'INTEGER NOT NULL DEFAULT 0'
  },
  conversations: { orchestrator: 'TEXT' },
  runs: { tokens: 'INTEGER NOT NULL DEFAULT 0', cachedTokens: 'INTEGER NOT NULL DEFAULT 0', outputTokens: 'INTEGER NOT NULL DEFAULT 0', cost: 'REAL NOT NULL DEFAULT 0' },
  run_items: { images: "TEXT NOT NULL DEFAULT '[]'" },
  roles: { backup: "TEXT NOT NULL DEFAULT 'null'", stronger: "TEXT NOT NULL DEFAULT 'null'", extra: "TEXT NOT NULL DEFAULT '[]'" },
  messages: { attachments: "TEXT NOT NULL DEFAULT '[]'" },
  inbox: { attachments: "TEXT NOT NULL DEFAULT '[]'" }
}
const DEFAULT_SETTINGS: Settings = {
  theme: 'system', uiFont: 'system-ui', codeFont: onWindows() ? 'Consolas' : 'Menlo', userFont: 'system-ui', agentFont: onWindows() ? 'Georgia' : 'Charter', chatSize: 14, parallel: 3, notesFolder: null, codegraph: false, rtk: false
}

/** News that the orchestrator has not read yet. */
export interface InboxItem {
  id: number
  source: 'user' | 'board'
  text: string
  attachments: Attachment[]
}

/** Git trees of the project before and after a run. No end means that the run goes on or was cut off. */
export interface RunChanges {
  runId: number
  conversationId: number
  taskId: number | null
  base: string
  head: string | null
  end: string | null
  paths: string[]
}

const CHANGES = 'SELECT c.*, r.conversationId, r.taskId FROM run_changes c JOIN runs r ON r.id = c.runId'

const USAGE = `SELECT r.startedAt, r.cost, r.tokens, r.cachedTokens, r.outputTokens, r.roleId, r.agentLabel, r.model,
    p.id AS projectId, p.name AS project, c.id AS conversationId, c.title AS conversation, t.id AS taskId, t.seq, t.title AS task, t.roleId AS assignee
  FROM runs r JOIN conversations c ON c.id = r.conversationId JOIN projects p ON p.id = c.projectId LEFT JOIN tasks t ON t.id = r.taskId
  WHERE (r.tokens > 0 OR r.cost > 0)`
const toChanges = (r: Row): RunChanges => ({ ...r, paths: JSON.parse(r.paths) }) as RunChanges

const toProject = (r: Row): Omit<Project, 'conversations'> =>
  ({ ...r, checks: JSON.parse(r.checks), lessons: JSON.parse(r.lessons), allowed: JSON.parse(r.allowed), skipIndex: !!r.skipIndex }) as Project
const toConversation = (r: Row): Conversation => ({ ...r, orchestrator: JSON.parse(r.orchestrator) }) as Conversation
const withAttachments = <T>(r: Row): T => ({ ...r, attachments: JSON.parse(r.attachments) }) as T

const toTask = (r: Row): Task =>
  ({
    ...r, criteria: JSON.parse(r.criteria), gates: JSON.parse(r.gates), dependsOn: JSON.parse(r.dependsOn), files: JSON.parse(r.files),
    parked: !!r.parked, exclusive: !!r.exclusive, runChecks: !!r.runChecks, unchecked: !!r.unchecked, undone: !!r.undone, held: !!r.held,
    escalated: !!r.escalated
  }) as Task

export class Store {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.db.exec(SCHEMA)
    for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
      const present = new Set(this.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name))
      for (const [name, type] of Object.entries(columns))
        if (!present.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
    }
  }

  close(): void {
    this.db.close()
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as T[]
  }

  private get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined
  }

  private run(sql: string, ...args: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...args).lastInsertRowid)
  }

  private patch(table: string, id: number, fields: Row): void {
    const keys = Object.keys(fields)
    const values = keys.map((k) => (JSON_COLUMNS.has(k) ? JSON.stringify(fields[k]) : typeof fields[k] === 'boolean' ? Number(fields[k]) : fields[k]))
    this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...values, id)
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // Projects and conversations

  projects(): Project[] {
    const conversations = this.all<ConversationSummary>(
      'SELECT id, projectId, title, phase, createdAt FROM conversations ORDER BY id DESC'
    )
    return this.all<Row>('SELECT * FROM projects ORDER BY name COLLATE NOCASE').map((p) => ({
      ...toProject(p),
      conversations: conversations.filter((c) => c.projectId === p.id)
    }) as Project)
  }

  addProject(name: string, path: string): Project {
    this.run('INSERT INTO projects (name, path) VALUES (?, ?) ON CONFLICT (path) DO NOTHING', name, path)
    return this.projects().find((p) => p.path === path)!
  }

  removeProject(id: number): void {
    this.transaction(() => {
      this.keepUsage('c.projectId', id)
      // SQLite gives the id of a deleted row to a new one, so the costs get a negative id that no project has.
      this.run('UPDATE deleted_usage SET projectId = -(SELECT MIN(id) FROM deleted_usage WHERE projectId = ?) WHERE projectId = ?', id, id)
      this.run('DELETE FROM projects WHERE id = ?', id)
    })
  }

  saveChecks(projectId: number, checks: string[]): void {
    this.run('UPDATE projects SET checks = ? WHERE id = ?', JSON.stringify(checks), projectId)
  }

  saveLessons(projectId: number, lessons: string[]): void {
    this.patch('projects', projectId, { lessons })
  }

  saveAllowed(projectId: number, allowed: AllowRule[]): void {
    this.patch('projects', projectId, { allowed })
  }

  skipIndex(projectId: number): void {
    this.run('UPDATE projects SET skipIndex = 1 WHERE id = ?', projectId)
  }

  projectOf(conversationId: number): Omit<Project, 'conversations'> {
    const row = this.get<Row>('SELECT p.* FROM projects p JOIN conversations c ON c.projectId = p.id WHERE c.id = ?', conversationId)!
    return toProject(row)
  }

  createConversation(projectId: number): number {
    return this.run('INSERT INTO conversations (projectId, title, createdAt) VALUES (?, ?, ?)', projectId, '', now())
  }

  removeConversation(id: number): void {
    this.transaction(() => {
      this.keepUsage('c.id', id)
      this.run('DELETE FROM conversations WHERE id = ?', id)
    })
  }

  conversation(id: number): Conversation | undefined {
    const row = this.get<Row>('SELECT * FROM conversations WHERE id = ?', id)
    return row && toConversation(row)
  }

  conversationsIn(phase: Phase): Conversation[] {
    return this.all<Row>('SELECT * FROM conversations WHERE phase = ? ORDER BY id', phase).map(toConversation)
  }

  updateConversation(id: number, fields: Partial<Omit<Conversation, 'id'>>): void {
    this.patch('conversations', id, fields)
  }

  // Chat

  messages(conversationId: number): Message[] {
    return this.all<Row>('SELECT * FROM messages WHERE conversationId = ? ORDER BY id', conversationId).map((r) => withAttachments<Message>(r))
  }

  attachment(messageId: number, index: number): Attachment | undefined {
    const row = this.get<Row>('SELECT attachments FROM messages WHERE id = ?', messageId)
    return row && JSON.parse(row.attachments)[index]
  }

  addMessage(conversationId: number, author: Message['author'], text: string, attachments: Attachment[] = []): number {
    return this.run(
      'INSERT INTO messages (conversationId, author, text, attachments, createdAt) VALUES (?, ?, ?, ?, ?)',
      conversationId, author, text, JSON.stringify(attachments), now()
    )
  }

  setMessageText(id: number, text: string): void {
    this.run('UPDATE messages SET text = ? WHERE id = ?', text, id)
  }

  pushInbox(conversationId: number, source: 'user' | 'board', text: string, attachments: Attachment[] = []): void {
    this.run('INSERT INTO inbox (conversationId, source, text, attachments) VALUES (?, ?, ?, ?)', conversationId, source, text, JSON.stringify(attachments))
  }

  inbox(conversationId: number): InboxItem[] {
    return this.all<Row>('SELECT * FROM inbox WHERE conversationId = ? ORDER BY id', conversationId).map((r) => withAttachments<InboxItem>(r))
  }

  inboxConversations(): number[] {
    return this.all<{ id: number }>('SELECT DISTINCT conversationId AS id FROM inbox').map((r) => r.id)
  }

  clearInbox(conversationId: number, upToId: number): void {
    this.run('DELETE FROM inbox WHERE conversationId = ? AND id <= ?', conversationId, upToId)
  }

  // Tasks

  tasks(conversationId: number): Task[] {
    return this.all<Row>('SELECT * FROM tasks WHERE conversationId = ? ORDER BY seq', conversationId).map(toTask)
  }

  task(id: number): Task | undefined {
    const row = this.get<Row>('SELECT * FROM tasks WHERE id = ?', id)
    return row && toTask(row)
  }

  addTask(t: Pick<Task, 'conversationId' | 'title' | 'description' | 'roleId' | 'criteria' | 'gates' | 'dependsOn' | 'files'> & Partial<Pick<Task, 'runChecks'>>): Task {
    const { seq } = this.get<{ seq: number }>(
      'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM tasks WHERE conversationId = ?', t.conversationId
    )!
    const id = this.run(
      `INSERT INTO tasks (conversationId, seq, title, description, roleId, criteria, gates, dependsOn, files, runChecks, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.conversationId, seq, t.title, t.description, t.roleId,
      JSON.stringify(t.criteria), JSON.stringify(t.gates), JSON.stringify(t.dependsOn), JSON.stringify(t.files), Number(t.runChecks ?? true), now()
    )
    return this.task(id)!
  }

  updateTask(id: number, fields: Partial<Omit<Task, 'id'>>): void {
    this.patch('tasks', id, { ...fields, updatedAt: now() })
  }

  events(taskId: number): TaskEvent[] {
    return this.all('SELECT * FROM task_events WHERE taskId = ? ORDER BY id', taskId)
  }

  /** The start of the latest events of all tasks, oldest first. */
  recentEvents(conversationId: number): TaskEvent[] {
    return this.all<TaskEvent>(
      `SELECT e.id, e.taskId, e.actor, e.type, substr(e.body, 1, 300) AS body, e.createdAt
       FROM task_events e JOIN tasks t ON t.id = e.taskId WHERE t.conversationId = ? ORDER BY e.id DESC LIMIT 30`, conversationId).reverse()
  }

  addEvent(taskId: number, actor: string, type: TaskEvent['type'], body: string): void {
    this.run(
      'INSERT INTO task_events (taskId, actor, type, body, createdAt) VALUES (?, ?, ?, ?, ?)', taskId, actor, type, body, now()
    )
  }

  // Runs

  startRun(r: Pick<Run, 'conversationId' | 'taskId' | 'roleId' | 'agentLabel' | 'model' | 'purpose'>): number {
    return this.run(
      `INSERT INTO runs (conversationId, taskId, roleId, agentLabel, model, purpose, startedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      r.conversationId, r.taskId, r.roleId, r.agentLabel, r.model, r.purpose, now()
    )
  }

  /** Replaces the choice of the user with what the agent reports. */
  setRunModel(id: number, model: string): void {
    this.run('UPDATE runs SET model = ? WHERE id = ?', model, id)
  }

  addUsage(id: number, u: Usage): void {
    this.run('UPDATE runs SET tokens = tokens + ?, cachedTokens = cachedTokens + ?, outputTokens = outputTokens + ? WHERE id = ?',
      u.tokens, u.cachedTokens, u.outputTokens, id)
  }

  /** Agents report the total of the session, which goes on after a resume. The run gets the part that is new. */
  addCost(runId: number, sessionId: string, total: number, resumed: boolean): void {
    const before = this.get<{ total: number }>('SELECT total FROM session_costs WHERE sessionId = ?', sessionId)?.total
    this.run('INSERT INTO session_costs (sessionId, total) VALUES (?, ?) ON CONFLICT (sessionId) DO UPDATE SET total = excluded.total', sessionId, total)
    // An old session without a record: nobody knows which part is new.
    if (before === undefined && resumed) return
    const start = before ?? 0
    this.run('UPDATE runs SET cost = cost + ? WHERE id = ?', total < start ? total : total - start, runId)
  }

  spentSince(time: Date): Spend {
    return this.get(
      `SELECT COALESCE(SUM(MAX(tokens - cachedTokens, 0)), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost
       FROM (SELECT startedAt, tokens, cachedTokens, cost FROM runs UNION ALL SELECT startedAt, tokens, cachedTokens, cost FROM deleted_usage) WHERE startedAt >= ?`, time.toISOString())!
  }

  usage(conversationId: number): UsageRow[] {
    return this.all(
      `SELECT roleId, agentLabel, model, COUNT(*) AS runs, SUM(tokens) AS tokens, SUM(cachedTokens) AS cachedTokens, SUM(outputTokens) AS outputTokens, SUM(cost) AS cost
       FROM runs WHERE conversationId = ? AND (tokens > 0 OR cost > 0) GROUP BY roleId, agentLabel, model ORDER BY SUM(tokens - cachedTokens) DESC`, conversationId)
  }

  usageRuns(): UsageRun[] {
    return this.all(
      `${USAGE} UNION ALL
       SELECT startedAt, cost, tokens, cachedTokens, outputTokens, roleId, agentLabel, model, projectId, project, conversationId, NULL, taskId, seq, NULL, assignee
       FROM deleted_usage ORDER BY startedAt`)
  }

  /** Copies the cost and tokens of runs before a delete takes them away. The titles go, because the user deleted them. */
  private keepUsage(column: 'c.id' | 'c.projectId', id: number): void {
    // The first row of a conversation or task gives it a negative id, for the same reason as the id of a removed project.
    const ids = new Map<string, number>()
    let next = this.get<{ id: number }>('SELECT COALESCE(MAX(id), 0) AS id FROM deleted_usage')!.id
    const idOf = (key: string): number => {
      if (!ids.has(key)) ids.set(key, -next)
      return ids.get(key)!
    }
    for (const r of this.all<UsageRun>(`${USAGE} AND ${column} = ?`, id)) {
      next++
      this.run(
        `INSERT INTO deleted_usage (startedAt, cost, tokens, cachedTokens, outputTokens, roleId, agentLabel, model, projectId, project, conversationId, taskId, seq, assignee)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.startedAt, r.cost, r.tokens, r.cachedTokens, r.outputTokens, r.roleId, r.agentLabel, r.model, r.projectId, r.project,
        idOf(`conversation ${r.conversationId}`), r.taskId === null ? null : idOf(`task ${r.taskId}`), r.seq, r.assignee)
    }
  }

  endRun(id: number, status: Run['status'], error: string | null = null): void {
    this.run('UPDATE runs SET status = ?, error = ?, endedAt = ? WHERE id = ?', status, error, now(), id)
  }

  activeRuns(conversationId: number): (Run & Pick<ActiveRun, 'latest' | 'latestKind'>)[] {
    return this.all(
      `SELECT r.*, (SELECT substr(text, -300) FROM run_items i WHERE i.runId = r.id ORDER BY i.id DESC LIMIT 1) AS latest,
         (SELECT kind FROM run_items i WHERE i.runId = r.id ORDER BY i.id DESC LIMIT 1) AS latestKind
       FROM runs r WHERE conversationId = ? AND status = 'running'`,
      conversationId
    )
  }

  taskRuns(taskId: number): Run[] {
    return this.all('SELECT * FROM runs WHERE taskId = ? ORDER BY id', taskId)
  }

  runItems(runId: number): RunItem[] {
    return this.all<Row>('SELECT * FROM run_items WHERE runId = ? ORDER BY id', runId).map((r) => ({ ...r, images: JSON.parse(r.images) }) as RunItem)
  }

  runImage(itemId: number, index: number): Attachment | undefined {
    const row = this.get<Row>('SELECT images FROM run_items WHERE id = ?', itemId)
    return row && JSON.parse(row.images)[index]
  }

  setRunImages(itemId: number, images: Attachment[]): void {
    this.run('UPDATE run_items SET images = ? WHERE id = ?', JSON.stringify(images), itemId)
  }

  addRunItem(runId: number, kind: RunItem['kind'], text: string, key: string | null, status: string | null): number {
    return this.run(
      'INSERT INTO run_items (runId, kind, key, text, status, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      runId, kind, key, text, status, now()
    )
  }

  updateRunItem(id: number, text: string, status: string | null): void {
    this.run('UPDATE run_items SET text = ?, status = ? WHERE id = ?', text, status, id)
  }

  // Changes

  beginChanges(runId: number, base: string, head: string | null): void {
    this.run('INSERT INTO run_changes (runId, base, head) VALUES (?, ?, ?)', runId, base, head)
  }

  endChanges(runId: number, end: string, paths: string[]): void {
    this.run('UPDATE run_changes SET end = ?, paths = ? WHERE runId = ?', end, JSON.stringify(paths), runId)
  }

  changes(conversationId: number): RunChanges[] {
    return this.all<Row>(`${CHANGES} WHERE r.conversationId = ? ORDER BY c.runId`, conversationId).map(toChanges)
  }

  /** Tasks of the project that changed a file after a run, for example "T5". */
  laterTasks(runId: number, path: string): string[] {
    return this.all<{ seq: number }>(
      `SELECT DISTINCT t.id, t.seq FROM run_changes x JOIN runs r ON r.id = x.runId JOIN tasks t ON t.id = r.taskId
       JOIN conversations c ON c.id = r.conversationId, runs me JOIN conversations mc ON mc.id = me.conversationId
       WHERE me.id = ? AND r.id > me.id AND c.projectId = mc.projectId AND t.id IS NOT me.taskId AND NOT t.undone
         AND EXISTS (SELECT 1 FROM json_each(x.paths) WHERE value = ?)`, runId, path).map((t) => `T${t.seq}`)
  }

  openChanges(): RunChanges[] {
    return this.all<Row>(`${CHANGES} WHERE c.end IS NULL ORDER BY c.runId`).map(toChanges)
  }

  /** Files of the task of a run, and files of other tasks that ran in the same project at the same moment. */
  filesAround(runId: number): { own: string[]; others: string[] } {
    const files = (rows: { files: string }[]): string[] => rows.flatMap((r) => JSON.parse(r.files) as string[])
    return {
      own: files(this.all('SELECT t.files FROM tasks t JOIN runs r ON r.taskId = t.id WHERE r.id = ?', runId)),
      others: files(this.all(
        `SELECT DISTINCT t.id, t.files FROM runs me JOIN conversations mc ON mc.id = me.conversationId
         JOIN conversations c ON c.projectId = mc.projectId JOIN runs r ON r.conversationId = c.id JOIN tasks t ON t.id = r.taskId
         WHERE me.id = ? AND t.id IS NOT me.taskId AND (r.endedAt IS NULL OR r.endedAt > me.startedAt)
           AND (me.endedAt IS NULL OR r.startedAt < me.endedAt)`, runId))
    }
  }

  /** Work that a crash or a quit cut off. The user resumes it from the board. */
  recoverInterrupted(): void {
    this.run("UPDATE runs SET status = 'cancelled', endedAt = ? WHERE status = 'running'", now())
    // A request that only waits for the user has no work to resume.
    this.run(`UPDATE conversations SET phase = 'paused' WHERE phase = 'running'
      AND EXISTS (SELECT 1 FROM tasks t WHERE t.conversationId = conversations.id AND t.status NOT IN ('signoff', 'done', 'cancelled'))`)
  }

  // Team and cache

  roles(): Role[] {
    return this.all<Row>('SELECT * FROM roles ORDER BY rowid').map((r) => ({ ...r, builtin: !!r.builtin, backup: JSON.parse(r.backup), stronger: JSON.parse(r.stronger), extra: JSON.parse(r.extra) }) as Role)
  }

  role(id: string): Role | undefined {
    return this.roles().find((r) => r.id === id)
  }

  saveRole(r: Role): void {
    this.run(
      `INSERT INTO roles (id, name, kind, agentId, model, effort, instructions, builtin, backup, stronger, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, agentId = excluded.agentId,
         model = excluded.model, effort = excluded.effort, instructions = excluded.instructions, backup = excluded.backup, stronger = excluded.stronger, extra = excluded.extra`,
      r.id, r.name, r.kind, r.agentId, r.model, r.effort, r.instructions, r.builtin ? 1 : 0, JSON.stringify(r.backup), JSON.stringify(r.stronger), JSON.stringify(r.extra)
    )
  }

  removeRole(id: string): void {
    this.run('DELETE FROM roles WHERE id = ? AND builtin = 0', id)
  }

  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.cached<Partial<Settings>>('settings') }
  }

  saveSettings(settings: Settings): void {
    this.setCached('settings', settings)
  }

  cached<T>(key: string): T | undefined {
    const row = this.get<{ value: string }>('SELECT value FROM cache WHERE key = ?', key)
    return row && JSON.parse(row.value)
  }

  setCached(key: string, value: unknown): void {
    this.run('INSERT INTO cache (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
  }
}
