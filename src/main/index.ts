import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron'
import type { Api, Approval, SettingsTab } from '../shared/types.ts'
import { LocalAgents, loginShellEnv } from './agents.ts'
import { Board } from './board.ts'
import { Store } from './db.ts'
import { Engine } from './engine.ts'
import { installedFonts } from './fonts.ts'
import { BoardServer } from './mcp.ts'
import { decide } from './policy.ts'
import { DEFAULT_ROLES } from './team.ts'

// Lets a test run use its own data folder.
if (process.env.EZADEV_DATA_DIR) app.setPath('userData', process.env.EZADEV_DATA_DIR)

let window: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let engine: Engine | null = null

function openWindow(size: Electron.BrowserWindowConstructorOptions, hash = ''): BrowserWindow {
  const window = new BrowserWindow({
    ...size,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 },
    // The sidebar is translucent, so the desktop shows through it.
    vibrancy: 'sidebar', backgroundColor: '#00000000',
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

function createWindow(): void {
  const { workAreaSize } = screen.getPrimaryDisplay()
  window = openWindow({
    width: Math.min(1680, workAreaSize.width - 60), height: Math.min(1050, workAreaSize.height - 40), minWidth: 1040, minHeight: 600
  })
  window.on('closed', () => (window = null))
}

function openSettings(tab: SettingsTab): void {
  if (settingsWindow) {
    settingsWindow.webContents.send('tab', tab)
    settingsWindow.show()
    return
  }
  settingsWindow = openWindow({ width: 1040, height: 740, minWidth: 700, minHeight: 480, title: 'Settings' }, tab)
  settingsWindow.on('closed', () => (settingsWindow = null))
}

function setMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu', submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', click: () => openSettings('appearance') }, { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
    ] },
    { role: 'fileMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Show or Hide Sidebar', accelerator: 'Cmd+B', click: () => window?.webContents.send('sidebar') }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }
    ] },
    { role: 'windowMenu' }
  ]))
}

async function start(): Promise<void> {
  const data = app.getPath('userData')
  mkdirSync(data, { recursive: true })
  const store = new Store(join(data, 'orchestrator.db'))
  store.recoverInterrupted()
  const board = new Board(store)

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

  const boardServer = new BoardServer(board, (conversationId) => {
    changed(conversationId)
    engine?.tick()
  })
  await boardServer.listen()
  const agents = new LocalAgents({
    env: await loginShellEnv(), boardServer, probeDir: join(data, 'probe'),
    adapterPath: join(app.getAppPath(), 'node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js')
  })
  if (store.roles().length === 0)
    for (const role of DEFAULT_ROLES)
      store.saveRole({ ...role, agentId: agents.agents[0]?.id ?? '', model: '', effort: '', builtin: true })

  const approvals = new Map<string, Approval & { answer(allow: boolean): void }>()
  engine = new Engine(store, board, agents, {
    changed,
    permission(role, actor, cwd, call) {
      const decision = decide(call, actor.kind, cwd)
      if (decision !== 'ask') return Promise.resolve(decision === 'allow')
      return new Promise((answer) => {
        const id = randomUUID()
        const input = (call.rawInput ?? {}) as Record<string, unknown>
        approvals.set(id, {
          id, conversationId: actor.conversationId, taskId: actor.taskId, roleName: role.name, title: call.title ?? 'Tool',
          detail: typeof input.command === 'string' ? input.command : JSON.stringify(input, null, 2).slice(0, 3000), answer
        })
        changed(actor.conversationId)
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

  const api: Api = {
    projects: async () => store.projects(),
    async addProject() {
      const result = await dialog.showOpenDialog(window!, {
        properties: ['openDirectory', 'createDirectory'], message: 'Choose a project folder', buttonLabel: 'Choose'
      })
      const path = result.filePaths[0]
      return path ? store.addProject(basename(path), path) : null
    },
    async removeProject(id) {
      const project = store.projects().find((p) => p.id === id)
      for (const c of project?.conversations ?? []) await api.removeConversation(c.id)
      store.removeProject(id)
    },
    createConversation: async (projectId) => store.createConversation(projectId),
    async removeConversation(id) {
      dropApprovals((a) => a.conversationId === id)
      await engineRef.release(id)
      store.removeConversation(id)
    },
    async snapshot(id) {
      const conversation = store.conversation(id)
      if (!conversation) throw new Error('This conversation does not exist.')
      return {
        conversation, messages: store.messages(id), tasks: store.tasks(id), activeRuns: store.activeRuns(id),
        approvals: [...approvals.values()].filter((a) => a.conversationId === id).map(({ answer: _, ...a }) => a),
        documents: board.documents(id)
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
    async sendMessage(id, text) {
      if (!existsSync(store.projectOf(id).path)) throw new Error(`The project folder is missing: ${store.projectOf(id).path}`)
      engineRef.userMessage(id, text)
    },
    async stopOrchestrator(id) {
      dropApprovals((a) => a.conversationId === id && a.taskId === null)
      engineRef.stopOrchestrator(id)
    },
    startWork: async (id) => engineRef.startWork(id),
    async pauseWork(id) {
      engineRef.pauseWork(id)
      dropApprovals((a) => a.conversationId === id && a.taskId !== null)
    },
    async resolveApproval(id, allow) {
      const approval = approvals.get(id)
      if (!approval) return
      approvals.delete(id)
      approval.answer(allow)
      changed(approval.conversationId)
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
    roles: async () => store.roles(),
    async saveRole(role) {
      store.saveRole(role)
      settingsChanged()
    },
    async removeRole(id) {
      const used = store.projects().flatMap((p) => p.conversations).flatMap((c) => store.tasks(c.id))
        .some((t) => (t.roleId === id || t.gates.includes(id)) && t.status !== 'done' && t.status !== 'cancelled')
      if (used) throw new Error('This role still has unfinished tasks.')
      store.removeRole(id)
      settingsChanged()
    },
    settings: async () => store.settings(),
    fonts: installedFonts,
    async saveSettings(settings) {
      store.saveSettings(settings)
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
