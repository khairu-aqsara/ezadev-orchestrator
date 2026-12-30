import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, screen, shell } from 'electron'
import type { Api, Approval, PlanLimit, SettingsTab } from '../shared/types.ts'
import { clean, LocalAgents, loginShellEnv } from './agents.ts'
import { Attachments } from './attachments.ts'
import { Board } from './board.ts'
import { Changes } from './changes.ts'
import { runCheck } from './checks.ts'
import { Store } from './db.ts'
import { type Attention, Engine } from './engine.ts'
import { installedFonts } from './fonts.ts'
import { BoardServer } from './mcp.ts'
import { decide, isAllowed, ruleFor } from './policy.ts'
import { Instructions } from './instructions.ts'
import { DEFAULT_ROLES } from './team.ts'
import { Terminals } from './terminals.ts'

// Lets a test run use its own data folder.
if (process.env.EZADEV_DATA_DIR) app.setPath('userData', process.env.EZADEV_DATA_DIR)

const onMac = process.platform === 'darwin'

let window: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let engine: Engine | null = null

function openWindow(size: Electron.BrowserWindowConstructorOptions, hash = ''): BrowserWindow {
  const window = new BrowserWindow({
    ...size,
    ...(onMac ? {
      titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 },
      // The sidebar is translucent, so the desktop shows through it.
      vibrancy: 'sidebar', backgroundColor: '#00000000'
    } : { backgroundColor: nativeTheme.shouldUseDarkColors ? '#11181a' : '#e4eaeb' }),
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true }
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash })
  return window
}

function createWindow(conversationId?: number): void {
  const { workAreaSize } = screen.getPrimaryDisplay()
  window = openWindow({
    width: Math.min(1680, workAreaSize.width - 60), height: Math.min(1050, workAreaSize.height - 40), minWidth: 1040, minHeight: 600
  }, conversationId === undefined ? '' : String(conversationId))
  window.on('closed', () => (window = null))
}

function openSettings(tab: SettingsTab): void {
  if (settingsWindow) {
    settingsWindow.webContents.send('tab', tab)
    settingsWindow.show()
    return
  }
  settingsWindow = openWindow({ width: 1040, height: 740, minWidth: 700, minHeight: 480, title: 'Settings' }, tab)
  // On Windows and Linux, each window shows the menu, and here it has no use.
  if (!onMac) settingsWindow.removeMenu()
  settingsWindow.on('closed', () => (settingsWindow = null))
}

/** The conversation that the user sees in the main window. */
let viewed: number | null = null
/** Keeps a notification alive until the user reacts, or a click on it does nothing. */
const notifications = new Set<Notification>()

function notify(conversationId: number, conversation: string, { title, body }: Attention): void {
  if (window?.isFocused() && viewed === conversationId) return
  const plain = body.replace(/[*`#|>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 180)
  const notification = new Notification({ title, subtitle: conversation, body: plain })
  notifications.add(notification)
  notification.on('click', () => {
    if (window) {
      window.show()
      window.webContents.send('open', conversationId)
    } else createWindow(conversationId)
  })
  notification.on('close', () => notifications.delete(notification))
  notification.on('failed', (_event, error) => console.error('Notification failed:', error))
  notification.show()
}

function setMenu(): void {
  const settings: Electron.MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openSettings('appearance') }
  const first: Electron.MenuItemConstructorOptions[] = onMac ? [
    { role: 'appMenu', submenu: [
      { role: 'about' }, { type: 'separator' },
      settings, { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
    ] },
    { role: 'fileMenu' }
  ] : [{ label: 'File', submenu: [settings, { type: 'separator' }, { role: 'quit' }] }]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...first, { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Show or Hide Sidebar', accelerator: 'CmdOrCtrl+B', click: () => window?.webContents.send('sidebar') },
      { label: 'Show or Hide Git and Terminal', accelerator: 'CmdOrCtrl+J', click: () => window?.webContents.send('tools') }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }
    ] },
    // On Windows and Linux, it closes the window with Ctrl+W, which deletes a word in a terminal.
    ...(onMac ? [{ role: 'windowMenu' } as const] : [])
  ]))
}

async function start(): Promise<void> {
  const data = app.getPath('userData')
  mkdirSync(data, { recursive: true })
  const store = new Store(join(data, 'orchestrator.db'))
  nativeTheme.themeSource = store.settings().theme
  store.recoverInterrupted()
  const instructions = new Instructions(join(app.getAppPath(), 'resources/instructions'), join(data, 'instructions'))
  const board = new Board(store, instructions)

  const pendingChanges = new Set<number>()
  const changed = (conversationId: number): void => {
    // Streams change many times per second. The window needs a few updates per second.
    if (pendingChanges.size === 0)
      setTimeout(() => {
        for (const id of pendingChanges) window?.webContents.send('changed', id)
        pendingChanges.clear()
      }, 120)
    pendingChanges.add(conversationId)
  }

  const env = await loginShellEnv()
  const changes = new Changes(join(data, 'snapshots'), store, env)
  const boardServer = new BoardServer(board, changes, (conversationId) => {
    changed(conversationId)
    engine?.tick()
  })
  await boardServer.listen()
  void changes.recover()
  const terminals = new Terminals(clean(env), (output) => window?.webContents.send('terminal', output))
  const attachments = new Attachments(join(data, 'attachments'))
  const agents = new LocalAgents({
    env, boardServer, probeDir: join(data, 'probe'), settings: () => store.settings(),
    instructions, pluginPath: join(app.getAppPath(), 'resources/opencode-plugin'),
    adapters: {
      claude: join(app.getAppPath(), 'node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js'),
      codex: join(app.getAppPath(), 'node_modules/@agentclientprotocol/codex-acp/dist/index.js')
    }
  })
  if (store.roles().length === 0)
    for (const role of DEFAULT_ROLES)
      store.saveRole({ ...role, instructions: '', agentId: agents.agents[0]?.id ?? '', model: '', effort: '', builtin: true, extra: [], backup: null, stronger: null })
  // Earlier versions kept the text of a role in the database.
  for (const role of store.roles()) if (role.instructions) {
    instructions.saveRole(role.id, role.instructions)
    store.saveRole({ ...role, instructions: '' })
  }

  const approvals = new Map<string, Approval & { answer(allow: boolean): void; covered(): boolean }>()
  engine = new Engine(store, board, agents, changes, {
    stopped: (taskId) => dropApprovals((a) => a.taskId === taskId),
    changed,
    keepImages: (id, images) => attachments.save(id, images),
    check: (command, cwd, signal) => runCheck(command, cwd, clean(env), signal),
    attention: (id, attention) => notify(id, store.conversation(id)?.title ?? '', attention),
    permission(role, actor, cwd, call) {
      const decision = decide(call, actor.kind, cwd, store.settings().notesFolder)
      if (decision !== 'ask') return Promise.resolve(decision === 'allow')
      const covered = (): boolean => isAllowed(call, cwd, store.projectOf(actor.conversationId).allowed)
      if (covered()) return Promise.resolve(true)
      return new Promise((answer) => {
        const id = randomUUID()
        const input = (call.rawInput ?? {}) as Record<string, unknown>
        approvals.set(id, {
          id, conversationId: actor.conversationId, taskId: actor.taskId, roleName: role.name, title: call.title ?? 'Tool',
          detail: typeof input.command === 'string' ? input.command : JSON.stringify(input, null, 2).slice(0, 3000),
          rule: ruleFor(call, cwd), answer, covered
        })
        changed(actor.conversationId)
        notify(actor.conversationId, store.conversation(actor.conversationId)?.title ?? '', {
          title: `${role.name} needs your permission`, body: typeof input.command === 'string' ? input.command : call.title ?? 'Tool'
        })
      })
    }
  })
  const engineRef = engine
  /** A stopped agent no longer waits for an answer. */
  const dropApprovals = (match: (a: Approval) => boolean): void => {
    for (const a of approvals.values()) if (match(a)) { approvals.delete(a.id); a.answer(false) }
  }

  /** Both windows show roles and fonts. */
  const settingsChanged = (): void => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('settings'))

  const projectPath = (id: number): string => {
    const project = store.projects().find((p) => p.id === id)
    if (!project) throw new Error('This project does not exist.')
    return project.path
  }

  const api: Api = {
    projects: async () => store.projects(),
    async addProject() {
      const result = await dialog.showOpenDialog(window!, {
        properties: ['openDirectory', 'createDirectory'], message: 'Choose a project folder', buttonLabel: 'Choose'
      })
      const path = result.filePaths[0]
      return path ? store.addProject(basename(path), path) : null
    },
    async chooseNotesFolder() {
      const result = await dialog.showOpenDialog((settingsWindow ?? window)!, {
        properties: ['openDirectory', 'createDirectory'], message: 'Choose a folder for notes', buttonLabel: 'Choose'
      })
      return result.filePaths[0] ?? null
    },
    async removeProject(id) {
      const project = store.projects().find((p) => p.id === id)
      for (const c of project?.conversations ?? []) await api.removeConversation(c.id)
      terminals.close(id)
      store.removeProject(id)
      changes.removeProject(id)
    },
    async saveChecks(projectId, checks) {
      store.saveChecks(projectId, checks)
    },
    async saveLessons(projectId, lessons) {
      store.saveLessons(projectId, lessons)
    },
    async removeAllowed(projectId, rule) {
      const { allowed } = store.projects().find((p) => p.id === projectId)!
      store.saveAllowed(projectId, allowed.filter((a) => a.kind !== rule.kind || a.value !== rule.value))
    },
    createConversation: async (projectId) => store.createConversation(projectId),
    async removeConversation(id) {
      dropApprovals((a) => a.conversationId === id)
      await engineRef.release(id)
      store.removeConversation(id)
      attachments.remove(id)
    },
    view: async (id) => { viewed = id },
    async snapshot(id) {
      const conversation = store.conversation(id)
      if (!conversation) throw new Error('This conversation does not exist.')
      return {
        conversation, messages: store.messages(id), tasks: store.tasks(id), events: store.recentEvents(id), activeRuns: store.activeRuns(id).map((r) => ({ ...r, ...engineRef.commandsOf(r.taskId) })),
        approvals: [...approvals.values()].filter((a) => a.conversationId === id).map(({ answer: _, covered: __, ...a }) => a),
        documents: board.documents(id), usage: store.usage(id), backup: engineRef.backupIn(id), background: engineRef.backgroundOf(id)
      }
    },
    async taskDetail(taskId) {
      return {
        task: store.task(taskId)!, events: store.events(taskId),
        runs: store.taskRuns(taskId).map((r) => ({ ...r, items: store.runItems(r.id) }))
      }
    },
    async readDocument(conversationId, kind) {
      const path = board.documentPath(conversationId, kind)
      return path ? readFileSync(path, 'utf8') : ''
    },
    async sendMessage(id, text, uploads) {
      if (!existsSync(store.projectOf(id).path)) throw new Error(`The project folder is missing: ${store.projectOf(id).path}`)
      engineRef.userMessage(id, text, attachments.save(id, uploads))
    },
    readAttachment: async (messageId, index) => new Uint8Array(readFileSync(store.attachment(messageId, index)!.path)),
    readRunImage: async (itemId, index) => new Uint8Array(readFileSync(store.runImage(itemId, index)!.path)),
    async openAttachment(messageId, index) {
      const { mime, path } = store.attachment(messageId, index)!
      if (!existsSync(path)) throw new Error(`The file was moved or deleted: ${path}`)
      // macOS runs a script that it opens.
      if (mime !== 'application/pdf') return shell.showItemInFolder(path)
      const failure = await shell.openPath(path)
      if (failure) throw new Error(failure)
    },
    async setOrchestrator(id, choice) {
      store.updateConversation(id, { orchestrator: choice })
      engineRef.forgetBackup(id)
      changed(id)
    },
    async stopOrchestrator(id) {
      dropApprovals((a) => a.conversationId === id && a.taskId === null)
      engineRef.stopOrchestrator(id)
    },
    stopBackground: async (id) => engineRef.stopBackground(id),
    startWork: async (id) => engineRef.startWork(id),
    pauseWork: async (id) => engineRef.pauseWork(id),
    async resolveApproval(id, answer) {
      const approval = approvals.get(id)
      if (!approval) return
      if (answer === 'always' && approval.rule) {
        const project = store.projectOf(approval.conversationId)
        store.saveAllowed(project.id, [...project.allowed, approval.rule])
      }
      approvals.delete(id)
      approval.answer(answer !== 'deny')
      changed(approval.conversationId)
      // The new rule can also answer other members that wait.
      if (answer === 'always') for (const a of approvals.values()) if (a.covered()) {
        approvals.delete(a.id)
        a.answer(true)
        changed(a.conversationId)
      }
    },
    agents: async () => agents.agents,
    async agentOptions(agentId, refresh) {
      const key = `options:${agentId}`
      const cached = refresh ? undefined : store.cached<Awaited<ReturnType<Api['agentOptions']>>>(key)
      if (cached) return cached
      const options = await agents.options(agentId)
      store.setCached(key, options)
      return options
    },
    roles: async () => store.roles().map((r) => ({ ...r, instructions: instructions.read(`roles/${r.id}`) })),
    async saveRole(role) {
      instructions.saveRole(role.id, role.instructions)
      store.saveRole({ ...role, instructions: '' })
      settingsChanged()
    },
    async removeRole(id) {
      const used = store.projects().flatMap((p) => p.conversations).flatMap((c) => store.tasks(c.id))
        .some((t) => (t.roleId === id || t.gates.includes(id)) && t.status !== 'done' && t.status !== 'cancelled')
      if (used) throw new Error('This role still has unfinished tasks.')
      store.removeRole(id)
      if (!store.role(id)) instructions.reset(`roles/${id}`)
      settingsChanged()
    },
    instructionFiles: async () => instructions.files(),
    async editInstructions(name) {
      const failure = await shell.openPath(instructions.edit(name))
      if (failure) throw new Error(failure)
    },
    resetInstructions: async (name) => instructions.reset(name),
    changes: (id, taskId) => changes.list(id, taskId),
    async commit(id, paths, message) {
      const hash = await changes.commit(id, paths, message)
      store.addMessage(id, 'system', `You committed ${paths.length} ${paths.length === 1 ? 'file' : 'files'} as ${hash}.`)
      changed(id)
      return hash
    },
    async commitMessage(id, paths) {
      const { diff, subjects } = await changes.commitPreview(id, paths)
      const conversation = store.conversation(id)!
      const choice = engineRef.backupIn(id) ?? { ...store.role('orchestrator')!, ...conversation.orchestrator }
      const answer = await agents.ask(choice, instructions.message('commit-message', { request: conversation.title, subjects: subjects || 'None', diff }))
      // The user can delete the conversation while the agent writes.
      if (store.conversation(id)) {
        const run = store.startRun({ conversationId: id, taskId: null, roleId: 'orchestrator', agentLabel: agents.label(choice.agentId), model: answer.model || choice.model, purpose: 'plan' })
        if (answer.usage) store.addUsage(run, answer.usage)
        if (answer.cost !== null) store.addCost(run, answer.sessionId, answer.cost, false)
        store.endRun(run, 'finished')
        changed(id)
      }
      return answer.text
    },
    async push(id) {
      const target = await changes.push(id)
      store.addMessage(id, 'system', `You pushed to ${target}.`)
      changed(id)
    },
    async createBranch(id, name) {
      await changes.createBranch(id, name)
      store.addMessage(id, 'system', `You created the branch ${name} and switched to it.`)
      changed(id)
    },
    branches: (projectId) => changes.branches(projectId),
    async switchBranch(id, name) {
      await changes.switchBranch(id, name)
      store.addMessage(id, 'system', `You switched to the branch ${name}.`)
      changed(id)
    },
    sendBack: async (id, comments) => engineRef.sendBack(id, comments),
    object: async (id, comments) => engineRef.object(id, comments),
    signOff: async (id) => engineRef.signOff(id),
    stopTask: async (id) => engineRef.stopTask(id),
    resumeTask: async (id) => engineRef.resumeTask(id),
    undoTask: (id) => engineRef.undoTask(id),
    gitInfo: (projectId) => changes.info(projectPath(projectId)),
    startTerminal: async (projectId, cols, rows) => terminals.start(projectId, projectPath(projectId), cols, rows),
    writeTerminal: async (projectId, data) => terminals.write(projectId, data),
    resizeTerminal: async (projectId, cols, rows) => terminals.resize(projectId, cols, rows),
    async spending() {
      const midnight = new Date(), weekAgo = new Date()
      midnight.setHours(0, 0, 0, 0)
      weekAgo.setDate(weekAgo.getDate() - 7)
      return {
        today: store.spentSince(midnight), week: store.spentSince(weekAgo),
        limits: agents.agents.flatMap((a) => {
          // After a reset the old number is wrong, and the next run brings a new one.
          const windows = (store.cached<PlanLimit['windows']>(`limits:${a.id}`) ?? []).filter((w) => w.resetsAt > Date.now())
          return windows.length ? [{ agentLabel: a.label, windows }] : []
        })
      }
    },
    usageRuns: async () => store.usageRuns(),
    settings: async () => store.settings(),
    fonts: installedFonts,
    tools: () => agents.tools(),
    async saveSettings(settings) {
      store.saveSettings(settings)
      nativeTheme.themeSource = settings.theme
      settingsChanged()
      engineRef.tick()
    },
    openSettings: async (tab) => openSettings(tab)
  }
  ipcMain.handle('api', (_event, method: string, args: unknown[]) => {
    if (!Object.hasOwn(api, method)) throw new Error(`Unknown method ${method}`)
    return (api[method as keyof Api] as (...a: unknown[]) => unknown)(...args)
  })
  app.on('will-quit', () => {
    engineRef.shutdown()
    terminals.closeAll()
    boardServer.close()
  })
  setMenu()
  createWindow()
  engineRef.tick()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => window?.focus())
  app.on('activate', () => engine && !window && createWindow())
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
  void app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox('Ezadev Orchestrator could not start', e instanceof Error ? (e.stack ?? e.message) : String(e))
    app.quit()
  })
}
