import { app, BaseWindow, WebContentsView, clipboard, dialog, ipcMain, Menu, nativeTheme, session, shell, utilityProcess } from 'electron'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const BUNDLE_ID = 'app.playhex.desktop' // keep in sync with build.appId in package.json
const STRIP_H = 40 // height of the tab strip

// ---------- leave nothing behind ----------
// Everything Electron would normally keep in ~/Library (profile, caches, GPU shaders, crash
// dumps, logs) goes into one throwaway folder that is deleted after the app exits.
// The ".noindex" suffix keeps Spotlight from indexing it.
const TMP_ROOT = path.join(app.getPath('temp'), 'playhex.noindex')
const UI_DIR = path.join(TMP_ROOT, 'ui')
const TABS_DIR = path.join(TMP_ROOT, 'tabs') // only used for torrents too big to keep in RAM
app.setPath('userData', UI_DIR)
app.setPath('sessionData', UI_DIR)
app.setPath('crashDumps', path.join(UI_DIR, 'crashes'))
app.setPath('logs', path.join(UI_DIR, 'logs'))
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.commandLine.appendSwitch('disable-http-cache')

if (!app.requestSingleInstanceLock()) {
  // Another Playhex is running and owns the throwaway folder: just hand over and leave.
  app.exit(0)
} else {
  start()
}

function start () {
  /** id -> { id, view, engine, port, dir, input, title, loading, audible, closing, saves:Set<fn> } */
  const tabs = new Map()
  let order = []
  let activeId = null
  let fullscreenTab = null
  let caps = null // ffmpeg capabilities, probed by the first engine and reused by the rest
  let win = null
  let strip = null
  let quitting = false
  let wiped = false
  const savedFiles = new Map() // save id -> path, for "Show in Finder"

  // Crash leftovers from a previous run (we hold the single-instance lock, so nobody else uses them).
  fs.rmSync(TABS_DIR, { recursive: true, force: true })
  fs.mkdirSync(TABS_DIR, { recursive: true })

  nativeTheme.themeSource = 'dark'
  app.setAboutPanelOptions({
    applicationName: 'Playhex',
    applicationVersion: app.getVersion(),
    credits: 'Stream torrents in tabs. Closing a tab clears everything it downloaded.',
  })

  function hardenSession (ses) {
    const allowed = new Set(['fullscreen', 'clipboard-sanitized-write'])
    ses.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)))
    ses.setPermissionCheckHandler((_wc, perm) => allowed.has(perm))
    ses.setSpellCheckerEnabled(false)
    // Saving goes through our own code (no download history, no quarantine database entries).
    ses.on('will-download', e => e.preventDefault())
    return ses
  }

  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', e => e.preventDefault())
  })

  // ---------- tabs ----------

  const tabFor = sender => [...tabs.values()].find(t => t.view.webContents === sender) || null
  const activeTab = () => tabs.get(activeId) || null
  const cleanTitle = t => {
    const s = String(t || '').replace(/\s*·\s*Playhex$/, '').trim()
    return !s || s === 'Playhex' ? 'New Tab' : s
  }

  // Tab events can still fire while the app is shutting down, after the window is gone.
  const alive = () => !quitting && win && !win.isDestroyed() && strip && !strip.webContents.isDestroyed()

  function pushState () {
    if (!alive()) return
    strip.webContents.send('state', {
      tabs: order.map(id => {
        const t = tabs.get(id)
        return { id, title: t.title, loading: t.loading, audible: t.audible, crashed: !!t.crashed }
      }),
      active: activeId,
      fullscreen: win?.isFullScreen() || false,
    })
  }

  function layout () {
    if (!alive()) return
    const [width, height] = win.getContentSize()
    const full = fullscreenTab && tabs.has(fullscreenTab)
    strip.setVisible(!full)
    strip.setBounds({ x: 0, y: 0, width, height: STRIP_H })
    for (const t of tabs.values()) {
      t.view.setBounds(full && t.id === fullscreenTab
        ? { x: 0, y: 0, width, height }
        : { x: 0, y: STRIP_H, width, height: Math.max(0, height - STRIP_H) })
    }
  }

  function createTab ({ input = null, activate = true } = {}) {
    const id = crypto.randomBytes(6).toString('hex')
    // No "persist:" prefix: the tab's cookies, storage and cache live in memory only.
    const partition = `tab-${id}`
    hardenSession(session.fromPartition(partition))
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.join(here, 'tab-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        spellcheck: false,
      },
    })
    view.setBackgroundColor('#0a0b10')
    const tab = { id, view, partition, engine: null, port: null, dir: path.join(TABS_DIR, id), input, title: 'New Tab', loading: true, audible: false, closing: false, saves: new Set() }
    tabs.set(id, tab)
    order.push(id)
    win.contentView.addChildView(view)
    wireTab(tab)
    view.webContents.loadFile(path.join(here, 'shell', 'loading.html'))
    startEngine(tab)
    if (activate) activateTab(id)
    else view.setVisible(false)
    layout()
    pushState()
    return tab
  }

  function wireTab (tab) {
    const wc = tab.view.webContents
    wc.on('page-title-updated', (_e, title) => { tab.title = cleanTitle(title); pushState() })
    wc.on('did-start-loading', () => { tab.loading = true; pushState() })
    wc.on('did-stop-loading', () => { tab.loading = !tab.port; pushState() })
    wc.on('audio-state-changed', e => { tab.audible = e.audible; pushState() })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e, url) => {
      if (!tab.port || !url.startsWith(`http://127.0.0.1:${tab.port}/`)) e.preventDefault()
    })
    wc.on('enter-html-full-screen', () => {
      if (!alive()) return
      fullscreenTab = tab.id
      if (!win.isFullScreen()) win.setFullScreen(true)
      layout()
    })
    wc.on('leave-html-full-screen', () => {
      if (!alive()) return
      if (fullscreenTab === tab.id) fullscreenTab = null
      if (win.isFullScreen()) win.setFullScreen(false)
      layout()
    })
    wc.on('before-input-event', (e, input) => onKey(e, input))
    wc.on('render-process-gone', () => {
      if (!tab.closing && tab.port) wc.loadURL(`http://127.0.0.1:${tab.port}/`)
    })
  }

  function startEngine (tab) {
    const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', WORK_DIR: tab.dir }
    if (caps) env.PEERPLAY_CAPS = JSON.stringify(caps)
    const engine = utilityProcess.fork(path.join(root, 'server', 'index.js'), [], {
      env,
      serviceName: 'Playhex Tab Engine',
      stdio: app.isPackaged ? 'ignore' : 'inherit',
    })
    tab.engine = engine
    engine.on('message', msg => {
      if (msg?.type !== 'ready' || tab.closing) return
      caps ||= msg.caps
      tab.port = msg.port
      tab.view.webContents.loadURL(`http://127.0.0.1:${msg.port}/`)
    })
    engine.on('exit', () => {
      tab.engine = null
      fs.rm(tab.dir, { recursive: true, force: true }, () => {})
      if (tab.closing || quitting || !tabs.has(tab.id)) return
      // The engine died on its own: everything it held is gone. Say so instead of a dead page.
      tab.port = null
      tab.crashed = true
      tab.title = 'Engine stopped'
      tab.view.webContents.loadFile(path.join(here, 'shell', 'loading.html'), { hash: 'crashed' })
      pushState()
    })
  }

  /** Ask the engine to wipe and exit; force it if it takes too long. */
  function stopEngine (tab) {
    const engine = tab.engine
    if (!engine) return Promise.resolve()
    return new Promise(resolve => {
      const force = setTimeout(() => { try { process.kill(engine.pid, 'SIGKILL') } catch {} }, 2500)
      const giveUp = setTimeout(resolve, 4000)
      engine.once('exit', () => { clearTimeout(force); clearTimeout(giveUp); resolve() })
      try { engine.postMessage({ type: 'shutdown' }) } catch { engine.kill() }
    })
  }

  function activateTab (id) {
    if (!alive() || !tabs.has(id)) return
    activeId = id
    for (const t of tabs.values()) t.view.setVisible(t.id === id)
    tabs.get(id).view.webContents.focus()
    pushState()
  }

  async function closeTab (id) {
    const tab = tabs.get(id)
    if (!alive() || !tab || tab.closing) return
    tab.closing = true
    const idx = order.indexOf(id)
    order = order.filter(x => x !== id)
    tabs.delete(id)
    if (fullscreenTab === id) {
      fullscreenTab = null
      if (win.isFullScreen()) win.setFullScreen(false)
    }
    win.contentView.removeChildView(tab.view)
    tab.view.webContents.close()
    for (const abort of tab.saves) abort()
    if (!order.length && !quitting) createTab() // closing the last tab leaves a fresh one
    else if (activeId === id) activateTab(order[Math.min(idx, order.length - 1)])
    layout()
    pushState()
    await stopEngine(tab)
    await fs.promises.rm(tab.dir, { recursive: true, force: true })
    const ses = session.fromPartition(tab.partition)
    await ses.clearStorageData().catch(() => {})
    await ses.clearCache().catch(() => {})
  }

  function cycle (step) {
    if (order.length < 2) return
    const i = order.indexOf(activeId)
    activateTab(order[(i + step + order.length) % order.length])
  }

  function onKey (e, input) {
    if (input.type !== 'keyDown') return
    // Ctrl+Tab doesn't reach menu accelerators on macOS, so handle it here.
    if (input.control && input.key === 'Tab') {
      e.preventDefault()
      cycle(input.shift ? -1 : 1)
    }
  }

  // ---------- inputs from pages ----------

  function validInput (input) {
    if (typeof input === 'string') return input.length > 0 && input.length < 20_000 ? input.trim() : null
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) return input.byteLength < 20 * 2 ** 20 ? input : null
    return null
  }

  ipcMain.on('tab:new', (e, input) => {
    if (e.sender !== strip.webContents && !tabFor(e.sender)) return
    createTab({ input: input == null ? null : validInput(input) })
  })
  ipcMain.on('tab:close', e => {
    const tab = tabFor(e.sender)
    if (tab) closeTab(tab.id)
  })
  ipcMain.on('strip:close', (e, id) => { if (e.sender === strip.webContents) closeTab(String(id)) })
  ipcMain.on('strip:activate', (e, id) => { if (e.sender === strip.webContents) activateTab(String(id)) })
  ipcMain.on('strip:ready', e => { if (e.sender === strip.webContents) pushState() })
  ipcMain.handle('tab:take-input', e => {
    const tab = tabFor(e.sender)
    if (!tab) return null
    const input = tab.input
    tab.input = null
    return input
  })

  // ---------- saving a copy ----------
  // Streams the file from the tab's engine straight to where the user picked. Nothing else is
  // recorded (no browser download list, no quarantine event with the source URL).
  ipcMain.on('tab:save', async (e, { path: urlPath, name } = {}) => {
    const tab = tabFor(e.sender)
    if (!tab?.port || typeof urlPath !== 'string' || !/^\/(stream|api\/torrents)\//.test(urlPath)) return
    const safe = String(name || 'download').replace(/[/\\:]/g, '_').slice(0, 200) || 'download'
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safe) })
    if (canceled || !filePath || tab.closing) return
    const id = crypto.randomBytes(5).toString('hex')
    const shown = path.basename(filePath)
    const send = data => {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.send('save-progress', { id, name: shown, ...data })
    }
    const part = `${filePath}.playhex-part`
    const out = fs.createWriteStream(part)
    let finished = false
    const abort = (message = null) => {
      if (finished) return
      finished = true
      tab.saves.delete(abort)
      req.destroy()
      out.destroy()
      fs.rm(part, { force: true }, () => {})
      send({ error: message || 'cancelled' })
    }
    tab.saves.add(abort)
    const req = http.get({ host: '127.0.0.1', port: tab.port, path: urlPath }, res => {
      if (res.statusCode !== 200) return abort(`HTTP ${res.statusCode}`)
      const total = Number(res.headers['content-length']) || 0
      let received = 0
      let last = 0
      send({ received, total })
      res.on('data', chunk => {
        received += chunk.length
        if (Date.now() - last > 400) { last = Date.now(); send({ received, total }) }
      })
      res.on('aborted', () => abort('the download was interrupted'))
      res.pipe(out)
      out.on('finish', () => {
        if (finished) return
        finished = true
        tab.saves.delete(abort)
        fs.rename(part, filePath, err => {
          if (err) return send({ error: err.message })
          savedFiles.set(id, filePath)
          send({ done: true, received, total })
        })
      })
    })
    req.on('error', err => abort(err.message))
    out.on('error', err => abort(err.message))
  })
  ipcMain.on('tab:reveal', (_e, id) => {
    const p = savedFiles.get(String(id))
    if (p) shell.showItemInFolder(p)
  })

  async function openTorrentFile () {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Torrent', extensions: ['torrent'] }],
    })
    if (canceled || !filePaths[0]) return
    const buf = await fs.promises.readFile(filePaths[0])
    const tab = activeTab()
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    // The page decides: load it here if the tab is empty, otherwise open a new tab.
    if (tab?.port) tab.view.webContents.send('open-input', ab)
    else createTab({ input: ab })
  }

  // ---------- quitting: wipe everything ----------

  async function clearClipboardTraces () {
    const t = String((await clipboard.readText()) || '').trim() // async since Electron 45
    if (/^magnet:\?/i.test(t) || /^http:\/\/127\.0\.0\.1:\d+\/stream\//.test(t) || /^[a-f0-9]{40}$/i.test(t)) clipboard.clear()
  }

  /**
   * Chromium and macOS write a few last files while the app shuts down, so the final sweep runs
   * in a tiny detached shell that waits for this process to be gone first.
   */
  function scheduleFinalSweep () {
    const targets = [TMP_ROOT]
    let extra = ''
    if (app.isPackaged) {
      // The helper processes get bundle ids of their own (app.playhex.desktop.helper, …), hence the globs.
      const lib = path.join(os.homedir(), 'Library')
      const dirs = ['Saved Application State', 'Caches', 'HTTPStorages', 'WebKit'].map(d => `"${path.join(lib, d)}/${BUNDLE_ID}"*`)
      targets.push(
        path.join(lib, 'Application Support', app.getName()),
        path.join(lib, 'Logs', app.getName()),
      )
      extra = [
        `defaults delete ${BUNDLE_ID} >/dev/null 2>&1`,
        `rm -rf ${dirs.join(' ')} "${path.join(lib, 'Preferences')}/${BUNDLE_ID}"*.plist`,
        `rm -rf "$(getconf DARWIN_USER_CACHE_DIR)${BUNDLE_ID}"* "$(getconf DARWIN_USER_TEMP_DIR)${BUNDLE_ID}"*`,
      ].join('; ')
    }
    const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done; ${extra}; rm -rf "$@"`
    spawn('/bin/sh', ['-c', script, 'playhex-sweep', ...targets], { detached: true, stdio: 'ignore' }).unref()
  }

  async function wipeAndExit () {
    if (quitting) return
    quitting = true
    // Whatever happens below, the app must still exit and the final sweep must still run.
    const step = async fn => { try { await fn() } catch (err) { console.error('[quit]', err) } }
    await step(() => win?.hide())
    await step(() => Promise.all([...tabs.values()].map(t => {
      t.closing = true
      for (const abort of t.saves) abort()
      return stopEngine(t)
    })))
    await step(() => fs.rmSync(TABS_DIR, { recursive: true, force: true }))
    await step(clearClipboardTraces)
    await step(scheduleFinalSweep)
    wiped = true
    app.exit(0)
  }

  app.on('before-quit', e => {
    if (wiped) return
    e.preventDefault()
    wipeAndExit()
  })
  // An error dialog is modal and would stall the exit (and with it the cleanup), so errors
  // that happen while quitting are only logged.
  process.on('uncaughtException', err => {
    console.error(err)
    if (!quitting) dialog.showErrorBox('Playhex ran into a problem', String(err?.stack || err))
  })
  process.on('SIGINT', () => wipeAndExit())
  process.on('SIGTERM', () => wipeAndExit())
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  // ---------- menu ----------

  function buildMenu () {
    const hidden = (label, accelerator, click) => ({ label, accelerator, click, visible: false, acceleratorWorksWhenHidden: true })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      {
        label: 'File',
        submenu: [
          { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => createTab() },
          { label: 'Open .torrent File…', accelerator: 'CmdOrCtrl+O', click: openTorrentFile },
          { type: 'separator' },
          { label: 'Close Tab and Wipe', accelerator: 'CmdOrCtrl+W', click: () => activeId && closeTab(activeId) },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { label: 'Reload Tab', accelerator: 'CmdOrCtrl+R', click: () => activeTab()?.view.webContents.reload() },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { type: 'separator' },
          { label: 'Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', click: () => activeTab()?.view.webContents.toggleDevTools() },
        ],
      },
      {
        label: 'Window',
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { label: 'Show Next Tab', accelerator: 'Cmd+Shift+]', click: () => cycle(1) },
          { label: 'Show Previous Tab', accelerator: 'Cmd+Shift+[', click: () => cycle(-1) },
          ...Array.from({ length: 9 }, (_, i) => hidden(`Tab ${i + 1}`, `CmdOrCtrl+${i + 1}`, () => {
            const id = i === 8 ? order[order.length - 1] : order[i]
            if (id) activateTab(id)
          })),
        ],
      },
    ]))
  }

  // ---------- window ----------

  app.whenReady().then(() => {
    buildMenu()
    if (!app.isPackaged) app.dock?.setIcon(path.join(root, 'build', 'icon.png'))

    win = new BaseWindow({
      width: 1320,
      height: 860,
      minWidth: 760,
      minHeight: 520,
      title: 'Playhex',
      backgroundColor: '#0a0b10',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 15, y: 14 },
      show: false,
    })
    strip = new WebContentsView({
      webPreferences: {
        partition: 'shell',
        preload: path.join(here, 'shell-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        spellcheck: false,
      },
    })
    hardenSession(session.fromPartition('shell'))
    strip.setBackgroundColor('#0d0e14')
    strip.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    strip.webContents.on('will-navigate', e => e.preventDefault())
    strip.webContents.on('before-input-event', (e, input) => onKey(e, input))
    win.contentView.addChildView(strip)
    strip.webContents.loadFile(path.join(here, 'shell', 'index.html'))
    strip.webContents.once('did-finish-load', () => win.show())

    win.on('resize', layout)
    win.on('enter-full-screen', () => { layout(); pushState() })
    win.on('leave-full-screen', () => {
      const t = tabs.get(fullscreenTab)
      fullscreenTab = null
      t?.view.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {})
      layout()
      pushState()
    })
    win.on('focus', () => activeTab()?.view.webContents.focus())
    win.on('close', e => {
      if (wiped) return
      e.preventDefault()
      wipeAndExit()
    })

    createTab()
    layout()
  })
}
