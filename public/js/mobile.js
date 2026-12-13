// Phone app: the tab bar around the tab pages. Each tab is /?tab=<id> in an iframe; the
// engine (mobile/engine) keeps one torrent per tab. The native app hosts this page in a web view,
// receives messages through native.post() and calls window.appEvent() / window.nativeBack().

const $ = s => document.getElementById(s)
const framesEl = $('frames')
const listEl = $('list')
const sheet = $('sheet')

/** id -> { id, pinned, frame, input, onOpenInput, title, hash } */
const tabs = new Map()
let order = []
let activeId = null

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const PIN = '<svg viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>'
const CLOSE = '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>'

async function api (path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
  return body
}

const native = {
  post (msg) {
    if (window.AndroidBridge) window.AndroidBridge.post(JSON.stringify(msg))
    else window.webkit?.messageHandlers?.app?.postMessage(msg)
  },
}

// ---------- bridge for the tab pages (read by public/js/app.js) ----------

window.streamitnowTab = id => ({
  mobile: true,
  newTab: input => openTab({ input }),
  closeTab: () => closeTab(id),
  takeInput: async () => {
    const tab = tabs.get(id)
    const input = tab?.input ?? null
    if (tab) tab.input = null
    return input
  },
  onOpenInput: cb => { const tab = tabs.get(id); if (tab) tab.onOpenInput = cb },
  play: opts => native.post({ type: 'play', tab: id, ...opts }),
})

// ---------- tabs ----------

function sortOrder () {
  order = [...order.filter(id => tabs.get(id).pinned), ...order.filter(id => !tabs.get(id).pinned)]
}

function addFrame (tab, route = '') {
  const frame = document.createElement('iframe')
  frame.src = `/?tab=${tab.id}${route || ''}`
  frame.hidden = true
  frame.addEventListener('load', () => {
    try { frame.contentWindow.addEventListener('hashchange', () => savePage(tab)) } catch {}
  })
  framesEl.append(frame)
  tab.frame = frame
}

async function openTab ({ input = null, activate = true } = {}) {
  const { id } = await api('/api/tabs', { method: 'POST' })
  const tab = { id, pinned: false, input, title: 'New Tab', hash: null }
  tabs.set(id, tab)
  order.push(id)
  addFrame(tab)
  if (activate) activateTab(id)
  render()
  return tab
}

function activateTab (id) {
  if (!tabs.has(id)) return
  activeId = id
  for (const t of tabs.values()) t.frame.hidden = t.id !== id
  render()
}

async function closeTab (id) {
  const tab = tabs.get(id)
  if (!tab) return
  const idx = order.indexOf(id)
  tabs.delete(id)
  order = order.filter(x => x !== id)
  tab.frame.remove()
  forgetPositions(tab.hash)
  await api(`/api/tabs/${id}`, { method: 'DELETE' }).catch(() => {})
  if (!order.length) await openTab()
  else if (activeId === id) activateTab(order[Math.min(idx, order.length - 1)])
  render()
}

async function setPinned (id, pinned) {
  const tab = tabs.get(id)
  if (!tab) return
  tab.pinned = pinned
  sortOrder()
  render()
  await api(`/api/tabs/${id}/pin`, { method: 'POST', body: JSON.stringify({ pinned, page: pinned ? pageState(tab) : null }) }).catch(() => {})
}

// ---------- what a pinned tab keeps: where its page was and the play positions ----------

const POS = 'streamitnow:pos:'

function pageState (tab) {
  let route = ''
  try { route = tab.frame.contentWindow.location.hash.replace(/^(#\/t\/[^/]+)\/.*$/, '$1') } catch {}
  const storage = {}
  if (tab.hash) {
    for (const k of Object.keys(localStorage)) if (k.startsWith(`${POS}${tab.hash}:`)) storage[k] = localStorage.getItem(k)
  }
  return { route, storage }
}

function savePage (tab) {
  if (!tab.pinned) return
  api(`/api/tabs/${tab.id}/page`, { method: 'POST', body: JSON.stringify({ page: pageState(tab) }) }).catch(() => {})
}

function forgetPositions (hash) {
  if (!hash) return
  for (const k of Object.keys(localStorage)) if (k.startsWith(`${POS}${hash}:`)) localStorage.removeItem(k)
}

function savePosition ({ key, position, duration }) {
  if (!key?.startsWith(POS)) return
  if (!duration || position < 5 || position > duration - 30) localStorage.removeItem(key)
  else localStorage.setItem(key, JSON.stringify({ t: position, d: duration, at: Date.now() }))
}

// ---------- drawing ----------

function cleanTitle (tab) {
  let t = ''
  try { t = tab.frame.contentDocument?.title || '' } catch {}
  t = t.replace(/\s*·\s*StreamItNow$/, '').trim()
  return !t || t === 'StreamItNow' ? 'New Tab' : t
}

function render () {
  for (const t of tabs.values()) t.title = cleanTitle(t)
  const active = tabs.get(activeId)
  $('title').textContent = active?.title || 'StreamItNow'
  $('titlePin').hidden = !active?.pinned
  $('titlePin').innerHTML = PIN
  $('count').textContent = String(order.length)
  if (sheet.hidden) return
  listEl.innerHTML = order.map(id => {
    const t = tabs.get(id)
    return `
      <div class="row ${id === activeId ? 'active' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${id}">
        <div class="row-main">
          <div class="row-title">${t.pinned ? `<span class="pin">${PIN}</span>` : ''}${esc(t.title)}</div>
          ${t.pinned ? '<div class="row-sub">Pinned</div>' : ''}
        </div>
        <button class="row-btn" data-pin>${t.pinned ? 'Unpin' : 'Pin'}</button>
        <button class="row-btn icon" data-close aria-label="Close tab">${CLOSE}</button>
      </div>`
  }).join('')
}

function showSheet (show) {
  sheet.hidden = !show
  render()
}

$('showTabs').onclick = () => showSheet(true)
$('closeSheet').onclick = () => showSheet(false)
$('newTab').onclick = () => openTab()
$('sheetNew').onclick = () => { showSheet(false); openTab() }
listEl.addEventListener('click', e => {
  const row = e.target.closest('.row')
  if (!row) return
  const id = row.dataset.id
  if (e.target.closest('[data-pin]')) return setPinned(id, !tabs.get(id).pinned)
  if (e.target.closest('[data-close]')) return closeTab(id)
  activateTab(id)
  showSheet(false)
})

// ---------- calls from the native app ----------

function toInput (data) {
  if (data.base64) {
    const bin = atob(data.base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes.buffer
  }
  return data.input
}

window.appEvent = (type, data = {}) => {
  if (type === 'playerClosed') {
    savePosition(data)
    const tab = tabs.get(data.tab)
    if (tab) savePage(tab)
  } else if (type === 'open') {
    showSheet(false)
    openInput(toInput(data))
  }
}

/** Info hash of a magnet link (hex or base32 btih), or null. */
function magnetHash (magnet) {
  const v = /[?&]xt=urn:btih:([a-z0-9]+)/i.exec(magnet)?.[1] || ''
  if (/^[a-f0-9]{40}$/i.test(v)) return v.toLowerCase()
  if (!/^[a-z2-7]{32}$/i.test(v)) return null
  const bits = [...v.toUpperCase()].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  return bits.match(/.{4}/g).map(b => parseInt(b, 2).toString(16)).join('')
}

/**
 * A magnet link or .torrent opened from another app. A tab that already has the same torrent is
 * shown instead. Otherwise it goes into the current tab if that one is empty, or a new tab.
 */
async function openInput (input) {
  const hash = typeof input === 'string' ? magnetHash(input) : null
  if (hash) {
    await refresh()
    const found = order.find(id => tabs.get(id)?.hash === hash)
    if (found) return activateTab(found)
  }
  const active = tabs.get(activeId)
  if (active && !active.hash && active.onOpenInput) active.onOpenInput(input)
  else if (active && !active.hash && active.input == null) active.input = input // taken once its page loads
  else openTab({ input })
}

/** Android back button: true if handled here, false to leave the app. */
window.nativeBack = () => {
  if (!sheet.hidden) { showSheet(false); return true }
  const tab = tabs.get(activeId)
  try {
    const w = tab?.frame.contentWindow
    if (w && w.location.hash && w.location.hash !== '#/') { w.history.back(); return true }
  } catch {}
  return false
}

// ---------- start ----------

async function refresh () {
  try {
    const { tabs: list } = await api('/api/tabs')
    for (const info of list) {
      const tab = tabs.get(info.id)
      if (tab) tab.hash = info.hash
    }
  } catch {}
  render()
}

;(async () => {
  // Tabs the engine already has: pinned tabs from the last run, or all tabs if the page reloaded.
  const { tabs: list } = await api('/api/tabs').catch(() => ({ tabs: [] }))
  for (const info of list) {
    for (const [k, v] of Object.entries(info.page?.storage || {})) localStorage.setItem(k, v)
    const tab = { id: info.id, pinned: info.pinned, input: null, title: info.name || 'New Tab', hash: info.hash }
    tabs.set(tab.id, tab)
    order.push(tab.id)
    addFrame(tab, info.page?.route || '')
  }
  sortOrder()
  if (order.length) activateTab(order[0])
  else await openTab()
  setInterval(refresh, 1500)
  native.post({ type: 'ready' })
})()
