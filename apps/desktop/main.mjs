import { app, BrowserWindow, Menu, Tray, dialog, nativeImage, session, shell } from 'electron'
import { fork } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), shot = process.env.FIDUCIAL_SCREENSHOT
let server, url, win, tray, leaving = false
app.setName('Fiducial')
if (!app.requestSingleInstanceLock()) app.exit(0)

const free = port => new Promise(ok => { const s = createServer(); s.once('error', () => ok(false)); s.listen(port, '127.0.0.1', () => s.close(() => ok(true))) })
/** The server runs in its own process, so a heavy job can never freeze the window. */
async function start() {
  let port = Number(process.env.PORT ?? 4600)
  while (!await free(port)) {
    const other = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(1500) }).then(r => r.json()).catch(() => undefined)
    if (other?.name === 'Fiducial' && !other.hosted) return `http://127.0.0.1:${port}`
    port++
  }
  server = fork(join(root, 'packages/server/src/main.ts'), ['--port', String(port)], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FIDUCIAL_ROOT: root }, execArgv: ['--no-warnings'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let log = ''; server.stderr.on('data', d => { log = (log + d).slice(-4000); process.stderr.write(d) })
  await new Promise((ok, no) => { server.stdout.on('data', d => { if (String(d).includes('running at')) ok() }); server.once('exit', code => no(new Error(`The engine stopped (code ${code}).\n${log}`))) })
  server.on('exit', () => { if (!leaving) { dialog.showErrorBox('Fiducial stopped', `The engine closed unexpectedly. Your saved work is safe.\n\n${log.slice(-800)}`); app.exit(1) } })
  return `http://127.0.0.1:${port}`
}

const stateFile = () => join(app.getPath('userData'), 'window.json')
const saved = () => { try { return JSON.parse(readFileSync(stateFile(), 'utf8')) } catch { return {} } }
const icon = nativeImage.createFromPath(join(root, 'apps/desktop/icon.png'))
const send = (type, detail) => win?.webContents.executeJavaScript(`dispatchEvent(new CustomEvent(${JSON.stringify(type)}, { detail: ${JSON.stringify(detail)} }))`).catch(() => {})
const open = path => win?.webContents.executeJavaScript(`history.pushState(null, '', ${JSON.stringify(path)}); dispatchEvent(new Event('popstate'))`).catch(() => {})

function show() {
  if (win) { win.show(); win.focus(); return }
  const s = saved()
  win = new BrowserWindow({ width: s.width ?? 1440, height: s.height ?? 900, x: s.x, y: s.y, minWidth: 380, minHeight: 480, show: false, icon, autoHideMenuBar: true, backgroundColor: '#111214', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  if (s.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())
  // The window only ever shows the local app. Everything else opens in the person's browser.
  win.webContents.setWindowOpenHandler(({ url: to }) => { if (/^https?:/.test(to)) void shell.openExternal(to); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, to) => { if (new URL(to).origin !== url) { e.preventDefault(); if (/^https?:/.test(to)) void shell.openExternal(to) } })
  win.on('close', () => { const b = win.getNormalBounds(); try { mkdirSync(dirname(stateFile()), { recursive: true }); writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() })) } catch { /* the size is only a convenience */ } })
  win.on('closed', () => { win = undefined })
  void win.loadURL(url + (process.env.FIDUCIAL_OPEN ?? '/'))
}

function menu() {
  const view = (label, id, n) => ({ label, accelerator: `CmdOrCtrl+${n}`, click: () => send('fiducial-view', id) })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'New project', accelerator: 'CmdOrCtrl+N', click: () => send('fiducial-new') }, { label: 'Open project file', accelerator: 'CmdOrCtrl+O', click: () => send('fiducial-open') }, { type: 'separator' }, { label: 'Projects', accelerator: 'CmdOrCtrl+Shift+P', click: () => open('/') }, { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => open('/settings') }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [view('Schematic', 'circuit', 1), view('PCB', 'board', 2), view('3D', 'body', 3), view('Firmware', 'code', 4), view('Test', 'test', 5), view('Manufacture', 'make', 6), { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { label: 'Go', submenu: [{ label: 'Components', click: () => open('/parts') }, { label: 'Research', click: () => open('/research') }, { label: 'Community', click: () => open('/community') }] },
    { role: 'windowMenu' },
  ]))
}

/** Phone access outlives the window, so the tray says that it is on and offers the way to stop it. */
async function phoneAccess() { const r = await session.defaultSession.fetch(url + '/api/devices').then(x => x.json()).catch(() => undefined); return !!r?.companion?.on }

app.on('second-instance', show)
app.on('activate', show)
app.on('window-all-closed', async () => {
  if (leaving) return
  if (!await phoneAccess()) return app.quit()
  try { tray ??= new Tray(icon.resize({ width: 22, height: 22 })); tray.setToolTip('Fiducial, phone access is on'); tray.on('click', show); tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Fiducial', click: show }, { label: 'Quit and stop phone access', click: () => app.quit() }])) } catch { app.quit() }
})
app.on('before-quit', () => { leaving = true; server?.kill('SIGTERM') })

// Electron only becomes ready after this file has finished loading, so nothing here may wait for it at the top level.
void app.whenReady().then(async () => {
  try { url = await start() } catch (e) { dialog.showErrorBox('Fiducial could not start', e.message); return app.exit(1) }
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(new URL(wc.getURL()).origin === url && ['notifications', 'fullscreen', 'clipboard-sanitized-write'].includes(permission)))
  menu(); show()
  if (shot) win.webContents.once('did-finish-load', () => setTimeout(async () => { writeFileSync(shot, (await win.webContents.capturePage()).toPNG()); app.quit() }, 5000))
})
