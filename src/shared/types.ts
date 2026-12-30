export type Phase = 'planning' | 'running' | 'paused' | 'finished'

export type TaskStatus =
  | 'todo'
  | 'in_progress'
  | 'needs_discussion'
  | 'blocked'
  | 'in_review'
  /** All gates approved. Only the user moves it on, to done or to rejected. */
  | 'signoff'
  | 'rejected'
  | 'done'
  | 'cancelled'

export interface Agent {
  id: string
  kind: 'claude' | 'opencode' | 'cmd' | 'codex'
  label: string
  command: string
  /** Claude Code profile folder. Absent for the default profile. */
  configDir?: string
}

export interface Choice {
  value: string
  name: string
}

export interface AgentOptions {
  models: Choice[]
  efforts: Choice[]
}

/** Who runs a role. An empty string means the agent's own default. */
export interface AgentChoice {
  agentId: string
  model: string
  effort: string
}

export interface Role extends AgentChoice {
  id: string
  name: string
  /** Orchestrator plans, workers change the project, gates only judge. */
  kind: 'orchestrator' | 'worker' | 'gate'
  instructions: string
  builtin: boolean
  /** More agents that share the tasks of the role with the first one. */
  extra: AgentChoice[]
  /** Takes over after an agent of the role failed. Null for none. */
  backup: AgentChoice | null
  /** Takes over a task whose work was rejected too often. Null for none. */
  stronger: AgentChoice | null
}

export interface Project {
  id: number
  name: string
  path: string
  /** Commands that the app runs after each handover, for example a type check and the tests. Null until someone sets them. */
  checks: string[] | null
  /** What earlier requests taught about this project. Each task brief shows them. */
  lessons: string[]
  /** What the user always allows in this project. */
  allowed: AllowRule[]
  /** The user does not want a CodeGraph index for this project. */
  skipIndex: boolean
  conversations: ConversationSummary[]
}

export interface ConversationSummary {
  id: number
  projectId: number
  title: string
  phase: Phase
  createdAt: string
}

export interface Conversation extends ConversationSummary {
  docsDir: string | null
  /** The user's choice for this conversation. Null means the choice of the team. */
  orchestrator: AgentChoice | null
  sessionId: string | null
  sessionAgent: string | null
}

/** A file that the user sends in the chat. */
export interface Upload {
  name: string
  mime: string
  /** Where the file is on the disk. Empty when it has no place there, such as a pasted screenshot. */
  path: string
  /** Every image, and a file without a path. */
  data?: Uint8Array<ArrayBuffer>
  /** The data is a smaller JPEG of the image. */
  smaller?: boolean
}

/** Images that models and the chat can show. Any other image is a plain file. */
export const SHOWN_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export interface Attachment {
  name: string
  mime: string
  /** The user's own file, or a copy when it had no lasting place on the disk. */
  path: string
  /** A smaller JPEG of a large image, for the model. */
  smaller?: string
}

export interface Message {
  id: number
  conversationId: number
  author: 'user' | 'orchestrator' | 'system'
  text: string
  attachments: Attachment[]
  createdAt: string
}

export interface Task {
  id: number
  conversationId: number
  /** Number inside the conversation. Agents and the user see it as T1, T2. */
  seq: number
  title: string
  description: string
  roleId: string
  status: TaskStatus
  criteria: string[]
  gates: string[]
  gateIndex: number
  dependsOn: number[]
  /** Project paths that the task may change. Empty means unknown, and then the task runs alone. */
  files: string[]
  /** Waits for files that another task has. It gives way until those are free. */
  parked: boolean
  /** A gate asked to check again while no other task runs. */
  exclusive: boolean
  /** Whether the checks of the project apply to this task. */
  runChecks: boolean
  /** Handed over, and the app has not finished the checks of the project yet. */
  unchecked: boolean
  /** The user stopped it. It does not run until the user resumes it. */
  held: boolean
  /** The user took its changes out of the project again. */
  undone: boolean
  /** How often the work was rejected. A rejection because of an unclear task does not count. */
  rejections: number
  /** The stronger agent of the role has the task now. */
  escalated: boolean
  sessionId: string | null
  sessionAgent: string | null
  /** Text the assignee receives when its next run starts. */
  pendingNote: string | null
  updatedAt: string
}

export interface TaskEvent {
  id: number
  taskId: number
  actor: string
  type: 'comment' | 'handover' | 'approved' | 'rejected' | 'question' | 'answer' | 'system'
  body: string
  createdAt: string
}

/** Tokens of agent turns. The total includes those that the provider read from its cache. */
export interface Usage {
  tokens: number
  cachedTokens: number
  outputTokens: number
}

export interface UsageRow extends Usage {
  roleId: string
  agentLabel: string
  model: string
  runs: number
  cost: number
}

/** The cost and tokens of one run, with the names of what it belongs to. */
export interface UsageRun extends Usage {
  startedAt: string
  cost: number
  roleId: string
  agentLabel: string
  model: string
  projectId: number
  project: string
  conversationId: number
  /** Null when the user deleted it. The cost stays, the titles do not. */
  conversation: string | null
  /** The orchestrator works without a task. */
  taskId: number | null
  seq: number | null
  task: string | null
  /** The role that owns the task. A gate also runs for it. */
  assignee: string | null
}

/** What all projects used in a period. */
export interface Spend {
  /** Without what came from the cache. */
  tokens: number
  /** In US dollars, at the API prices that the agents know. A subscription does not bill it. */
  cost: number
}

/** How much of the plan of an agent is used up. Only Claude Code reports it. */
export interface PlanLimit {
  agentLabel: string
  windows: { name: string; /** From 0 to 1. */ used: number; /** In milliseconds. */ resetsAt: number }[]
}

export interface Spending { today: Spend; week: Spend; limits: PlanLimit[] }

export interface Run extends Usage {
  cost: number
  id: number
  conversationId: number
  taskId: number | null
  roleId: string
  agentLabel: string
  model: string
  purpose: 'plan' | 'work' | 'check' | 'review'
  status: 'running' | 'finished' | 'failed' | 'cancelled'
  error: string | null
  startedAt: string
  endedAt: string | null
}

export interface RunItem {
  id: number
  runId: number
  kind: 'text' | 'thought' | 'tool'
  key: string | null
  text: string
  status: string | null
  /** Images that the tool call read or made. */
  images: Attachment[]
  createdAt: string
}

/** An exact command, an MCP tool, or edits in a folder outside the project. */
export interface AllowRule {
  kind: 'command' | 'tool' | 'folder'
  value: string
}

export interface Approval {
  id: string
  conversationId: number
  taskId: number | null
  roleName: string
  title: string
  detail: string
  /** What "Always allow" covers. Null when the user can allow it only once. */
  rule: AllowRule | null
}

export interface Document {
  kind: DocumentKind
  path: string
}

export type DocumentKind = 'prd' | 'tech_spec' | 'decisions'

export interface Settings {
  /** "system" follows the appearance of the computer. */
  theme: 'system' | 'light' | 'dark'
  uiFont: string
  codeFont: string
  /** The user's own messages in the chat. */
  userFont: string
  /** Replies of agents in the chat and in the task history. */
  agentFont: string
  chatSize: number
  /** Most tasks that run at the same time in one project. */
  parallel: number
  /** A folder outside the projects where the orchestrator edits Markdown files. Null for none. */
  notesFolder: string | null
  /** Agents must use CodeGraph to find code. */
  codegraph: boolean
  /** Shell commands of agents run through RTK. */
  rtk: boolean
}

/** Versions of the optional command line tools. Null when a tool is not installed. */
export interface Tools { codegraph: string | null; rtk: string | null }

/** Off: not wanted. Missing: wanted, but the project has no index yet. */
export type CodeIndex = 'off' | 'missing' | 'ready'

export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
  added: number
  removed: number
  binary: boolean
  /** Hunks of a unified diff. Null when the file is too large to show. */
  patch: string | null
  /** The last task that changed the file. Null when only the orchestrator did. */
  taskId: number | null
  committed: boolean
  /** The file already had uncommitted changes before the agents started. A commit takes those too. */
  mixed: boolean
}

export interface ChangeSet {
  /** Null when the project is not a git repository. */
  branch: string | null
  files: FileChange[]
}

/** The state of the user's own repository. */
export interface GitInfo {
  /** Null when no branch is checked out. */
  branch: string | null
  /** Short hash of the current commit. Null before the first one. */
  head: string | null
  /** The remote branch that this one follows, and the commits that differ. */
  upstream: { name: string; ahead: number; behind: number } | null
  /** Where a push goes, and the commits that this remote does not have. Null without a branch or a remote. */
  push: { remote: string; commits: number } | null
  /** Uncommitted files. */
  files: { path: string; status: 'added' | 'modified' | 'deleted' | 'conflict' }[]
  /** The latest ones, newest first. */
  commits: { hash: string; subject: string; date: string }[]
}

/** Output of the terminal of a project. */
export interface TerminalOutput {
  projectId: number
  data: string
  /** Number of characters since the start of the shell, including this output. */
  end: number
  ended: boolean
}

/** What the terminal showed before, and where the next output continues. */
export interface TerminalStart { output: string; end: number }

export interface Fonts { all: string[]; fixed: string[] }

export type SettingsTab = 'appearance' | 'team' | 'tasks' | 'tools' | 'about'

/** A command that an agent left running. */
export interface BackgroundCommand {
  title: string
  startedAt: string
}

/** A file that tells agents how to work. */
export interface InstructionFile {
  name: string
  /** The user has a version of it. */
  own: boolean
  /** Why the app uses the default in place of the user's version. */
  problem: string | null
}

export interface ActiveRun extends Run {
  /** The end of the latest text or tool call. */
  latest: string | null
  latestKind: RunItem['kind'] | null
  /** Commands of a member. Those of the orchestrator are in the snapshot, because they outlive its run. */
  background: BackgroundCommand[]
  /** The member does nothing until such a command ends. */
  waiting: boolean
}

export interface Snapshot {
  conversation: Conversation
  messages: Message[]
  tasks: Task[]
  /** The latest ones of all tasks, oldest first, with the start of their text. */
  events: TaskEvent[]
  activeRuns: ActiveRun[]
  approvals: Approval[]
  documents: Document[]
  /** By role, agent, and model. */
  usage: UsageRow[]
  /** Continues the conversation now, because the chosen agent failed. */
  backup: AgentChoice | null
  /** Of the orchestrator. */
  background: BackgroundCommand[]
}

export interface TaskDetail {
  task: Task
  events: TaskEvent[]
  runs: (Run & { items: RunItem[] })[]
}

export interface Api {
  projects(): Promise<Project[]>
  addProject(): Promise<Project | null>
  /** Null when the user cancels. */
  chooseNotesFolder(): Promise<string | null>
  removeProject(id: number): Promise<void>
  saveChecks(projectId: number, checks: string[]): Promise<void>
  saveLessons(projectId: number, lessons: string[]): Promise<void>
  removeAllowed(projectId: number, rule: AllowRule): Promise<void>
  createConversation(projectId: number): Promise<number>
  removeConversation(id: number): Promise<void>
  /** Tells which conversation the user sees. */
  view(conversationId: number | null): Promise<void>
  snapshot(conversationId: number): Promise<Snapshot>
  taskDetail(taskId: number): Promise<TaskDetail>
  readDocument(conversationId: number, kind: DocumentKind): Promise<string>
  sendMessage(conversationId: number, text: string, uploads: Upload[]): Promise<void>
  readAttachment(messageId: number, index: number): Promise<Uint8Array<ArrayBuffer>>
  readRunImage(itemId: number, index: number): Promise<Uint8Array<ArrayBuffer>>
  openAttachment(messageId: number, index: number): Promise<void>
  setOrchestrator(conversationId: number, choice: AgentChoice | null): Promise<void>
  stopOrchestrator(conversationId: number): Promise<void>
  stopBackground(conversationId: number): Promise<void>
  startWork(conversationId: number): Promise<void>
  pauseWork(conversationId: number): Promise<void>
  resolveApproval(id: string, answer: 'deny' | 'once' | 'always'): Promise<void>
  agents(): Promise<Agent[]>
  agentOptions(agentId: string, refresh: boolean): Promise<AgentOptions>
  roles(): Promise<Role[]>
  saveRole(role: Role): Promise<void>
  removeRole(id: string): Promise<void>
  instructionFiles(): Promise<InstructionFile[]>
  editInstructions(name: string): Promise<void>
  resetInstructions(name: string): Promise<void>
  changes(conversationId: number, taskId: number | null): Promise<ChangeSet>
  /** Returns the short hash of the commit. */
  commit(conversationId: number, paths: string[], message: string): Promise<string>
  /** The agent of the orchestrator writes it from the changes of these files. */
  commitMessage(conversationId: number, paths: string[]): Promise<string>
  /** Pushes the current branch. */
  push(conversationId: number): Promise<void>
  /** Starts a branch at the current commit and switches to it. */
  createBranch(conversationId: number, name: string): Promise<void>
  /** The branches on this computer, the one with the latest commit first. */
  branches(projectId: number): Promise<string[]>
  /** Refuses while agents work in the project. */
  switchBranch(conversationId: number, name: string): Promise<void>
  sendBack(conversationId: number, comments: { taskId: number; text: string }[]): Promise<void>
  /** The orchestrator checks the comments, and rejects a task when they are right. */
  object(conversationId: number, comments: { taskId: number; text: string }[]): Promise<void>
  signOff(taskId: number): Promise<void>
  stopTask(taskId: number): Promise<void>
  resumeTask(taskId: number): Promise<void>
  /** Puts the files of a task back as they were before it. */
  undoTask(taskId: number): Promise<void>
  /** Null when the project is not a git repository. */
  gitInfo(projectId: number): Promise<GitInfo | null>
  startTerminal(projectId: number, cols: number, rows: number): Promise<TerminalStart>
  writeTerminal(projectId: number, data: string): Promise<void>
  resizeTerminal(projectId: number, cols: number, rows: number): Promise<void>
  spending(): Promise<Spending>
  /** Of all projects, oldest first. */
  usageRuns(): Promise<UsageRun[]>
  settings(): Promise<Settings>
  tools(): Promise<Tools>
  fonts(): Promise<Fonts>
  saveSettings(settings: Settings): Promise<void>
  openSettings(tab: SettingsTab): Promise<void>
}

export type ApiMethod = keyof Api
