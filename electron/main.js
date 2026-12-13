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
const APP_NAME = 'StreamItNow'
const BUNDLE_ID = 'app.streamitnow.desktop' // keep in sync with build.appId in package.json
const STRIP_H = 40 // height of the tab strip
const IS_MAC = process.platform === 'darwin'
const IS_WIN = process.platform === 'win32'

// ---------- leave nothing behind ----------
// Everything Electron would normally keep in the user's profile (caches, GPU shaders, crash
// dumps, logs) goes into one throwaway folder that is deleted after the app exits.
// The ".noindex" suffix keeps Spotlight from indexing it. /tmp is shared on Linux, so the
// folder there carries the user id.
const TMP_ROOT = path.join(app.getPath('temp'), process.platform === 'linux' ? `streamitnow-${os.userInfo().uid}` : 'streamitnow.noindex')
const UI_DIR = path.join(TMP_ROOT, 'ui')
const TABS_DIR = path.join(TMP_ROOT, 'tabs') // only used for torrents too big to keep in RAM
// Pinned tabs are the one thing kept between runs: each has a folder with its torrent, the pieces
// it downloaded and tab.json. Unpinning or closing the tab deletes its folder.
// macOS: ~/Library/Application Support. Windows: %LOCALAPPDATA% (pieces are too big for a
// roaming profile). Linux: ~/.local/share.
const SUPPORT_DIR = path.join(
  IS_WIN ? (process.env.LOCALAPPDATA || app.getPath('appData'))
    : process.platform === 'linux' ? (process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'))
      : app.getPath('appData'),
  APP_NAME)
const PINNED_DIR = path.join(SUPPORT_DIR, 'Pinned.noindex')
app.setPath('userData', UI_DIR)
app.setPath('sessionData', UI_DIR)
app.setPath('crashDumps', path.join(UI_DIR, 'crashes'))
app.setPath('logs', path.join(UI_DIR, 'logs'))
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
// Linux: Mesa keeps its own shader cache in ~/.cache/mesa_shader_cache (the GPU process inherits this).
if (process.platform === 'linux') process.env.MESA_SHADER_CACHE_DISABLE = 'true'
app.commandLine.appendSwitch('disable-http-cache')

if (!app.requestSingleInstanceLock()) {
  // Another StreamItNow is running and owns the throwaway folder: just hand over and leave.
  app.exit(0)
} else {
  start()
}

function start () {
  /** id -> { id, view, engine, port, dir, pinDir, pinned, input, restore, title, loading, audible, closing, saves:Set<fn> } */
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

  // ---------- magnet links and .torrent files from other apps ----------
  // Magnet links clicked in a browser, .torrent files opened from a file manager or a download
  // list. macOS hands them over with the open-url and open-file events; Windows and Linux put
  // them on the command line (of this process, or of a second launch that hands over to us).
  // At launch they arrive before the window exists.
  let queued = [] // null once the window is up
  const fromOutside = input => queued ? queued.push(input) : openInput(input)
  const openMagnet = url => { if (/^magnet:\?/i.test(url) && url.length < 20_000) fromOutside(url) }
  function openTorrentPath (file) {
    if (!/\.torrent$/i.test(file)) return
    fs.promises.readFile(file)
      .then(buf => { if (buf.length < 20 * 2 ** 20) fromOutside(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) })
      .catch(() => {})
  }
  const openArgs = argv => {
    for (const arg of argv.slice(1)) {
      if (/^magnet:\?/i.test(arg)) openMagnet(arg)
      else if (/\.torrent$/i.test(arg) && path.isAbsolute(arg)) openTorrentPath(arg)
    }
  }
  app.on('open-url', (e, url) => { e.preventDefault(); openMagnet(url) })
  app.on('open-file', (e, file) => { e.preventDefault(); openTorrentPath(file) })
  if (!IS_MAC) openArgs(process.argv)

  // Crash leftovers from a previous run (we hold the single-instance lock, so nobody else uses them).
  fs.rmSync(TABS_DIR, { recursive: true, force: true })
  fs.mkdirSync(TABS_DIR, { recursive: true })

  nativeTheme.themeSource = 'dark'
  if (IS_WIN) app.setAppUserModelId(BUNDLE_ID) // matches the installer's shortcuts
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion() })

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
    const s = String(t || '').replace(/\s*·\s*StreamItNow$/, '').trim()
    return !s || s === APP_NAME ? 'New Tab' : s
  }

  // Tab events can still fire while the app is shutting down, after the window is gone.
  const alive = () => !quitting && win && !win.isDestroyed() && strip && !strip.webContents.isDestroyed()

  function pushState () {
    if (!alive()) return
    strip.webContents.send('state', {
      tabs: order.map(id => {
        const t = tabs.get(id)
        return { id, title: t.title, loading: t.loading, audible: t.audible, crashed: !!t.crashed, pinned: t.pinned }
      }),
      active: activeId,
      fullscreen: win?.isFullScreen() || false,
    })
    const item = Menu.getApplicationMenu()?.getMenuItemById('pin')
    if (item) item.checked = !!activeTab()?.pinned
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

  function createTab ({ input = null, activate = true, restore = null } = {}) {
    const id = restore?.id || crypto.randomBytes(6).toString('hex')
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
    view.setBackgroundColor('#151515')
    const tab = {
      id, view, partition, engine: null, port: null, dir: path.join(TABS_DIR, id), pinDir: path.join(PINNED_DIR, id),
      pinned: !!restore, input, restore, title: restore?.title || 'New Tab', loading: true, audible: false, closing: false, saves: new Set(),
      // A pinned tab's torrent is known before its engine is up (the route it was on is #/t/<hash>).
      restoredHash: /^#\/t\/([a-f0-9]{40})$/.exec(restore?.page?.route || '')?.[1] || null,
    }
    tabs.set(id, tab)
    // Pinned tabs stay together at the start of the strip.
    if (tab.pinned) order.splice(order.filter(x => tabs.get(x)?.pinned).length, 0, id)
    else order.push(id)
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
    // A new page has to ask for its input again before 'open-input' can reach it.
    wc.on('did-start-navigation', (e, _url, isInPlace, isMainFrame) => {
      if ((e.isMainFrame ?? isMainFrame) && !(e.isSameDocument ?? isInPlace)) tab.ready = false
    })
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
    const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', WORK_DIR: tab.dir, PIN_DIR: tab.pinDir }
    if (tab.restore) env.RESTORE = '1'
    if (!app.isPackaged) env.STREAMITNOW_TEST = '1' // sample videos while developing
    if (caps) env.ENGINE_CAPS = JSON.stringify(caps)
    const engine = utilityProcess.fork(path.join(root, 'server', 'index.js'), [], {
      env,
      serviceName: 'StreamItNow Tab Engine',
      stdio: app.isPackaged ? 'ignore' : 'inherit',
    })
    tab.engine = engine
    engine.on('message', msg => {
      if (msg?.type !== 'ready' || tab.closing) return
      caps ||= msg.caps
      tab.port = msg.port
      if (tab.pinned) engine.postMessage({ type: 'pin' })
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
    await fs.promises.rm(tab.pinDir, { recursive: true, force: true })
    const ses = session.fromPartition(tab.partition)
    await ses.clearStorageData().catch(() => {})
    await ses.clearCache().catch(() => {})
  }

  // ---------- pinned tabs ----------

  /** What the page needs to come back the same way: where it was and the saved play positions. */
  async function pageState (tab) {
    if (!tab.port || tab.view.webContents.isDestroyed()) return tab.restore?.page || null
    return tab.view.webContents.executeJavaScript(`({
      route: location.hash.replace(/^(#\\/t\\/[^/]+)\\/.*$/, '$1'),
      storage: Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('streamitnow:pos:')).map(k => [k, localStorage.getItem(k)])),
    })`).catch(() => tab.restore?.page || null)
  }

  async function writePinRecord (tab) {
    if (!tab.pinned) return
    const record = { id: tab.id, title: tab.title, order: order.indexOf(tab.id), page: await pageState(tab) }
    await fs.promises.mkdir(tab.pinDir, { recursive: true })
    await fs.promises.writeFile(path.join(tab.pinDir, 'tab.json'), JSON.stringify(record))
  }

  async function setPinned (id, on) {
    const tab = tabs.get(id)
    if (!alive() || !tab || tab.closing || tab.pinned === on) return
    tab.pinned = on
    order = order.filter(x => x !== id)
    order.splice(order.filter(x => tabs.get(x).pinned).length, 0, id)
    pushState()
    try { tab.engine?.postMessage({ type: on ? 'pin' : 'unpin' }) } catch {}
    if (on) await writePinRecord(tab)
    // Unpinned: forget the record now. Kept pieces stay until the tab closes or the app quits,
    // since the engine may still be reading them.
    else await fs.promises.rm(path.join(tab.pinDir, 'tab.json'), { force: true })
  }

  /** Ask a pinned tab's engine to copy what it downloaded into its pinned folder. */
  function persistEngine (tab) {
    const engine = tab.engine
    if (!engine) return Promise.resolve()
    return new Promise(resolve => {
      const giveUp = setTimeout(resolve, 120_000)
      const onMsg = msg => {
        if (msg?.type !== 'persisted') return
        clearTimeout(giveUp)
        engine.off('message', onMsg)
        resolve()
      }
      engine.on('message', onMsg)
      engine.once('exit', () => { clearTimeout(giveUp); resolve() })
      try { engine.postMessage({ type: 'persist' }) } catch { resolve() }
    })
  }

  function readPinRecords () {
    let names = []
    try { names = fs.readdirSync(PINNED_DIR) } catch { return [] }
    const records = []
    for (const name of names) {
      const dir = path.join(PINNED_DIR, name)
      try {
        const r = JSON.parse(fs.readFileSync(path.join(dir, 'tab.json'), 'utf8'))
        if (r.id === name && /^[a-f0-9]{12}$/.test(name)) { records.push(r); continue }
      } catch {}
      fs.rmSync(dir, { recursive: true, force: true }) // a tab that was unpinned or never finished pinning
    }
    return records.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }

  function showTabMenu (id) {
    const tab = tabs.get(id)
    if (!tab) return
    Menu.buildFromTemplate([
      { label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', click: () => setPinned(id, !tab.pinned) },
      { type: 'separator' },
      { label: 'Close Tab', click: () => closeTab(id) },
    ]).popup({ window: win })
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
  ipcMain.on('strip:menu', (e, id) => { if (e.sender === strip.webContents) showTabMenu(String(id)) })
  ipcMain.handle('tab:take-input', e => {
    const tab = tabFor(e.sender)
    if (!tab) return null
    // The page listens for 'open-input' from the moment it asks for its input.
    tab.ready = true
    const input = tab.input
    tab.input = null
    return input
  })
  ipcMain.handle('tab:take-restore', e => {
    const tab = tabFor(e.sender)
    const page = tab?.restore?.page || null
    if (tab?.restore) tab.restore.page = null
    return page
  })

  // ---------- saving a copy ----------
  // Streams the file from the tab's engine straight to where the user picked. Nothing else is
  // recorded (no browser download list, no quarantine event with the source URL).
  ipcMain.on('tab:save', async (e, { path: urlPath, name } = {}) => {
    const tab = tabFor(e.sender)
    if (!tab?.port || typeof urlPath !== 'string' || !/^\/(stream|api\/torrents)\//.test(urlPath)) return
    const safe = String(name || 'download').replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 200) || 'download'
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safe) })
    if (canceled || !filePath || tab.closing) return
    const id = crypto.randomBytes(5).toString('hex')
    const shown = path.basename(filePath)
    const send = data => {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.send('save-progress', { id, name: shown, ...data })
    }
    const part = `${filePath}.part`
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
    openInput(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  }

  /** Info hash of a magnet link (hex or base32 btih), or null. */
  function magnetHash (magnet) {
    const v = /[?&]xt=urn:btih:([a-z0-9]+)/i.exec(magnet)?.[1] || ''
    if (/^[a-f0-9]{40}$/i.test(v)) return v.toLowerCase()
    if (!/^[a-z2-7]{32}$/i.test(v)) return null
    const bits = [...v.toUpperCase()].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
    return bits.match(/.{4}/g).map(b => parseInt(b, 2).toString(16)).join('')
  }

  /** Info hashes of the torrents a tab's engine has open. */
  function tabHashes (tab) {
    if (tab.closing) return Promise.resolve([])
    if (!tab.port) return Promise.resolve(tab.restoredHash ? [tab.restoredHash] : [])
    return new Promise(resolve => {
      const req = http.get({ host: '127.0.0.1', port: tab.port, path: '/api/torrents', timeout: 2000 }, res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', c => { body += c })
        res.on('end', () => { try { resolve(JSON.parse(body).torrents.map(t => t.infoHash)) } catch { resolve([]) } })
      })
      req.on('timeout', () => req.destroy())
      req.on('error', () => resolve([]))
    })
  }

  /**
   * A magnet link or .torrent to open. A tab that already has the same torrent is shown instead.
   * Otherwise the current tab's page decides: load it there if the tab is empty, or open a new tab.
   */
  async function openInput (input) {
    if (!alive()) return
    if (win.isMinimized()) win.restore()
    else if (win.isVisible()) win.focus()
    const hash = typeof input === 'string' ? magnetHash(input) : null
    if (hash) {
      const all = [...tabs.values()]
      const found = (await Promise.all(all.map(tabHashes))).findIndex(list => list.includes(hash))
      if (found >= 0) return activateTab(all[found].id)
      if (!alive()) return
    }
    const tab = activeTab()
    if (tab?.ready && !tab.crashed) tab.view.webContents.send('open-input', input)
    else if (tab && !tab.restore && !tab.crashed && tab.input == null) tab.input = input // taken once its page loads
    else createTab({ input })
  }

  // ---------- default app for magnet links and .torrent files ----------

  const isDefaultTorrentApp = () => app.isDefaultProtocolClient('magnet')

  function refreshDefaultItem () {
    const item = Menu.getApplicationMenu()?.getMenuItemById('default')
    if (item) item.checked = isDefaultTorrentApp()
  }

  function makeDefaultTorrentApp () {
    // The AppImage is not installed anywhere, so the desktop needs a launcher entry for it first.
    if (process.platform === 'linux' && process.env.APPIMAGE) writeAppImageLauncher()
    app.setAsDefaultProtocolClient('magnet')
    // Electron has no call for file types. On Windows the installer registers .torrent files.
    if (IS_MAC) {
      const js = `ObjC.import('CoreServices'); $.LSSetDefaultRoleHandlerForContentType($('org.bittorrent.torrent'), $.kLSRolesAll, $('${BUNDLE_ID}'))`
      spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { stdio: 'ignore' }).on('exit', refreshDefaultItem).on('error', () => {})
    } else if (process.platform === 'linux') {
      spawn('xdg-mime', ['default', 'streamitnow.desktop', 'x-scheme-handler/magnet', 'application/x-bittorrent'], { stdio: 'ignore' })
        .on('exit', refreshDefaultItem).on('error', () => {})
    }
    refreshDefaultItem()
  }

  /** Linux, AppImage only: if a launcher entry was written for this AppImage before it was moved, point it at the new place. */
  function followMovedAppImage () {
    const entry = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications', 'streamitnow.desktop')
    fs.promises.readFile(entry, 'utf8')
      .then(text => { if (/\.AppImage/i.test(text) && !text.includes(process.env.APPIMAGE)) writeAppImageLauncher() })
      .catch(() => {})
  }

  /** Linux, AppImage only: ~/.local/share/applications/streamitnow.desktop pointing at this AppImage. */
  function writeAppImageLauncher () {
    try {
      const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
      const iconDir = path.join(data, 'icons', 'hicolor', '256x256', 'apps')
      fs.mkdirSync(iconDir, { recursive: true })
      fs.copyFileSync(path.join(here, 'window-icon.png'), path.join(iconDir, 'streamitnow.png'))
      // Quoted only when needed: xdg-open's fallback mode (no GNOME/KDE) can't read a quoted path.
      const file = process.env.APPIMAGE
      const exec = /^[/0-9A-Za-z._+-]+$/.test(file) ? file : `"${file.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%')}"`
      const entry = [
        '[Desktop Entry]', `Name=${APP_NAME}`, 'Comment=Stream torrents in tabs', `Exec=${exec} %U`,
        'Icon=streamitnow', 'Type=Application', 'Terminal=false', 'Categories=AudioVideo;',
        'MimeType=x-scheme-handler/magnet;application/x-bittorrent;', 'StartupWMClass=streamitnow', '', // Electron's WM class comes from desktopName in package.json
      ].join('\n')
      const apps = path.join(data, 'applications')
      fs.mkdirSync(apps, { recursive: true })
      fs.writeFileSync(path.join(apps, 'streamitnow.desktop'), entry)
      spawn('update-desktop-database', [apps], { stdio: 'ignore' }).on('error', () => {})
    } catch (err) {
      console.error('[default app]', err)
    }
  }

  // ---------- quitting: wipe everything ----------

  async function clearClipboardTraces () {
    const t = String((await clipboard.readText()) || '').trim() // async since Electron 45
    if (/^magnet:\?/i.test(t) || /^http:\/\/127\.0\.0\.1:\d+\/stream\//.test(t) || /^[a-f0-9]{40}$/i.test(t)) clipboard.clear()
  }

  /**
   * Chromium and the OS write a few last files while the app shuts down, so the final sweep runs
   * in a small detached process that waits for this one to be gone first.
   */
  function scheduleFinalSweep (unpinned) {
    const targets = [TMP_ROOT, ...unpinned]
    if (IS_WIN) return sweepWindows(targets)
    const q = p => `"${p}"`
    // The app's own support folder only ever holds the pinned tabs; anything else goes.
    const keepPinned = [
      `find ${q(SUPPORT_DIR)} -mindepth 1 -maxdepth 1 ! -name Pinned.noindex -exec rm -rf {} + 2>/dev/null`,
      `rmdir ${q(PINNED_DIR)} ${q(SUPPORT_DIR)} 2>/dev/null`,
    ]
    let extra = ''
    if (IS_MAC && app.isPackaged) {
      // The helper processes get bundle ids of their own (app.streamitnow.desktop.helper, …), hence the globs.
      const lib = path.join(os.homedir(), 'Library')
      const dirs = ['Saved Application State', 'Caches', 'HTTPStorages', 'WebKit'].map(d => `"${path.join(lib, d)}/${BUNDLE_ID}"*`)
      targets.push(path.join(lib, 'Logs', APP_NAME))
      extra = [
        `defaults delete ${BUNDLE_ID} >/dev/null 2>&1`,
        `rm -rf ${dirs.join(' ')} "${path.join(lib, 'Preferences')}/${BUNDLE_ID}"*.plist`,
        `rm -rf "$(getconf DARWIN_USER_CACHE_DIR)${BUNDLE_ID}"* "$(getconf DARWIN_USER_TEMP_DIR)${BUNDLE_ID}"*`,
      ].join('; ')
    }
    // Empty parts are left out: "done; ; rm" would be a shell syntax error and nothing would be deleted.
    const script = [`while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done`, extra, 'rm -rf "$@"', ...keepPinned].filter(Boolean).join('; ')
    spawn('/bin/sh', ['-c', script, 'streamitnow-sweep', ...targets], { detached: true, stdio: 'ignore', cwd: os.tmpdir() }).unref()
  }

  /** Windows: the same sweep in PowerShell. Files still held open can't be deleted there, so it retries. */
  function sweepWindows (targets) {
    const lit = p => `'${String(p).replace(/'/g, "''")}'`
    const list = `@(${targets.map(lit).join(', ')})`
    const ps = `
      $ErrorActionPreference = 'SilentlyContinue'
      while (Get-Process -Id ${process.pid}) { Start-Sleep -Milliseconds 200 }
      foreach ($i in 1..30) {
        foreach ($t in ${list}) { Remove-Item -LiteralPath $t -Recurse -Force }
        Get-ChildItem -LiteralPath ${lit(SUPPORT_DIR)} -Force | Where-Object { $_.Name -ne 'Pinned.noindex' } | Remove-Item -Recurse -Force
        if (-not (${list} | Where-Object { Test-Path -LiteralPath $_ })) { break }
        Start-Sleep -Milliseconds 500
      }
      try { [IO.Directory]::Delete(${lit(PINNED_DIR)}) } catch {}
      try { [IO.Directory]::Delete(${lit(SUPPORT_DIR)}) } catch {}
    `
    const encoded = Buffer.from(ps, 'utf16le').toString('base64')
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() }).on('error', () => {}).unref()
  }

  async function wipeAndExit () {
    if (quitting) return
    quitting = true
    // Whatever happens below, the app must still exit and the final sweep must still run.
    const step = async fn => { try { await fn() } catch (err) { console.error('[quit]', err) } }
    const all = [...tabs.values()]
    // Pinned tabs: save where each page was, then let its engine copy its pieces to the pinned folder.
    await step(() => Promise.all(all.filter(t => t.pinned).map(t => writePinRecord(t))))
    await step(() => win?.hide())
    await step(() => Promise.all(all.map(async t => {
      t.closing = true
      for (const abort of t.saves) abort()
      if (t.pinned) await persistEngine(t)
      return stopEngine(t)
    })))
    await step(() => fs.rmSync(TABS_DIR, { recursive: true, force: true }))
    await step(clearClipboardTraces)
    await step(() => scheduleFinalSweep(all.filter(t => !t.pinned).map(t => t.pinDir)))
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
    if (!quitting) dialog.showErrorBox(`${APP_NAME} ran into a problem`, String(err?.stack || err))
  })
  process.on('SIGINT', () => wipeAndExit())
  process.on('SIGTERM', () => wipeAndExit())
  app.on('second-instance', (_e, argv) => {
    if (!IS_MAC) openArgs(argv)
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  // ---------- menu ----------

  function buildMenu () {
    const hidden = (label, accelerator, click) => ({ label, accelerator, click, visible: false, acceleratorWorksWhenHidden: true })
    // Only the installed app can be the default (in development this would register Electron itself).
    const defaultItem = { id: 'default', label: 'Default Torrent App', type: 'checkbox', visible: app.isPackaged, checked: app.isPackaged && isDefaultTorrentApp(), click: () => isDefaultTorrentApp() ? refreshDefaultItem() : makeDefaultTorrentApp() }
    // Windows and Linux have no app menu: its items go to the end of File (the menu bar shows with Alt).
    const appMenu = IS_MAC
      ? [{
          label: APP_NAME,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            defaultItem,
            { type: 'separator', visible: app.isPackaged },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []
    const fileEnd = IS_MAC
      ? []
      : [{ type: 'separator' }, defaultItem, { role: 'about', label: `About ${APP_NAME}` }, { type: 'separator' }, { role: 'quit', label: 'Quit', accelerator: 'Ctrl+Q' }]
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...appMenu,
      {
        label: 'File',
        submenu: [
          { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => createTab() },
          { label: 'Open .torrent File…', accelerator: 'CmdOrCtrl+O', click: openTorrentFile },
          { type: 'separator' },
          { id: 'pin', label: 'Pin Tab', type: 'checkbox', click: item => activeId && setPinned(activeId, item.checked) },
          { type: 'separator' },
          { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => activeId && closeTab(activeId) },
          ...fileEnd,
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
          { label: 'Developer Tools', accelerator: IS_MAC ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => activeTab()?.view.webContents.toggleDevTools() },
        ],
      },
      {
        label: 'Window',
        submenu: [
          { role: 'minimize' },
          ...(IS_MAC ? [{ role: 'zoom' }] : []),
          { type: 'separator' },
          { label: 'Show Next Tab', accelerator: IS_MAC ? 'Cmd+Shift+]' : 'Ctrl+PageDown', click: () => cycle(1) },
          { label: 'Show Previous Tab', accelerator: IS_MAC ? 'Cmd+Shift+[' : 'Ctrl+PageUp', click: () => cycle(-1) },
          ...Array.from({ length: 9 }, (_, i) => hidden(`Tab ${i + 1}`, `CmdOrCtrl+${i + 1}`, () => {
            const id = i === 8 ? order[order.length - 1] : order[i]
            if (id) activateTab(id)
          })),
        ],
      },
    ]))
    // Another app may have taken magnet links over since the menu was built.
    Menu.getApplicationMenu().items[0].submenu.on('menu-will-show', refreshDefaultItem)
  }

  // ---------- window ----------

  app.whenReady().then(() => {
    buildMenu()
    if (!app.isPackaged) app.dock?.setIcon(path.join(root, 'build', 'icon.png'))
    if (process.platform === 'linux' && process.env.APPIMAGE) followMovedAppImage()

    win = new BaseWindow({
      width: 1320,
      height: 860,
      minWidth: 760,
      minHeight: 520,
      title: APP_NAME,
      backgroundColor: '#151515',
      // macOS: the tab strip sits in the title bar, next to the window buttons. Windows and Linux
      // keep their own title bar (dark, from nativeTheme) with the menu bar hidden until Alt.
      ...(IS_MAC
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 14 } }
        : { autoHideMenuBar: true, icon: path.join(here, 'window-icon.png') }),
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
    strip.setBackgroundColor('#1c1c1c')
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

    const pinned = readPinRecords()
    for (const record of pinned) createTab({ restore: record, activate: false })
    if (pinned.length) activateTab(order[0])
    else createTab()
    layout()
    // Links and files that started the app.
    const inputs = queued
    queued = null
    for (const input of inputs) openInput(input)
  })
}
