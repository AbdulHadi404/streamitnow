import { TAB, api, esc, formatBytes, formatSpeed, icon, toast } from './ui.js'
import { Player } from './player.js'

const app = document.getElementById('app')
let teardown = null

// Desktop app's system: 'darwin', 'win32' or 'linux' (wording, scrollbars).
const PLATFORM = window.streamitnow?.platform || 'darwin'
const REVEAL_LABEL = { darwin: 'Show in Finder', win32: 'Show in Explorer' }[PLATFORM] || 'Show in Folder'
const FFMPEG_HINT = {
  darwin: 'Install it with: brew install ffmpeg',
  win32: 'Install it with: winget install ffmpeg (then restart StreamItNow)',
}[PLATFORM] || 'Install it with your package manager, e.g. sudo apt install ffmpeg'
// Windows and Linux draw classic scrollbars (macOS overlays them); styles.css keeps them thin and dark.
if (PLATFORM !== 'darwin') document.documentElement.classList.add('classic-scrollbars')

// Bridge to the app this page runs in: the desktop app (electron/tab-preload.cjs) or the phone
// app, where each tab is an iframe of this page inside public/mobile.html. Absent in a plain browser.
const host = window.streamitnow || (TAB && window.parent !== window ? window.parent.streamitnowTab?.(TAB) : null) || null
const isMobile = !!host?.mobile
if (host) document.documentElement.classList.add(isMobile ? 'mobile-app' : 'desktop')
// The phone app plays files in its own player and has nowhere to save copies to.
const canSave = !isMobile

// Free, openly licensed films (Blender Foundation) for trying things out.
const SAMPLES = [
  { name: 'Sintel', magnet: 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=wss%3A%2F%2Ftracker.openwebtorrent.com&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fsintel.torrent' },
  { name: 'Big Buck Bunny', magnet: 'magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=wss%3A%2F%2Ftracker.openwebtorrent.com&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fbig-buck-bunny.torrent' },
  { name: 'Tears of Steel', magnet: 'magnet:?xt=urn:btih:209c8226b299b308beaf2b9cd3fb49212dbd13ec&dn=Tears+of+Steel&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=wss%3A%2F%2Ftracker.openwebtorrent.com&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Ftears-of-steel.torrent' },
]

const isPlayable = f => f.kind === 'video' || f.kind === 'audio'
const naturalSort = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' })

// ---------- routing ----------

function route () {
  teardown?.()
  teardown = null
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)
  if (parts[0] === 't' && parts[1] && parts[2] !== undefined && host?.play) {
    playNative(parts[1], Number(parts[2]))
    teardown = torrentView(parts[1])
  } else if (parts[0] === 't' && parts[1] && parts[2] !== undefined) teardown = playerView(parts[1], Number(parts[2]))
  else if (parts[0] === 't' && parts[1]) teardown = torrentView(parts[1])
  else teardown = homeView()
  window.scrollTo(0, 0)
}
window.addEventListener('hashchange', route)

// ---------- adding torrents ----------

async function addTorrent (input) {
  try {
    const isFile = input instanceof Blob
    const { torrents: open } = await api('/api/torrents')
    if (open.length && host) {
      // One torrent per tab: anything new gets a tab of its own.
      host.newTab(isFile ? await input.arrayBuffer() : input)
      return
    }
    const res = await api('/api/torrents', isFile
      ? { method: 'POST', headers: { 'Content-Type': 'application/x-bittorrent' }, body: input }
      : { method: 'POST', json: { magnet: input } })
    if (open.length && open[0].infoHash !== res.infoHash) toast(`Closed “${open[0].name}”`)
    location.hash = `#/t/${res.infoHash}`
  } catch (err) {
    toast(err.message, { type: 'error' })
  }
}

/** Stop the torrent and delete everything it downloaded. In the desktop and phone apps this closes the tab. */
async function closeTorrent (hash) {
  if (host) return host.closeTab()
  try {
    await api(`/api/torrents/${hash}`, { method: 'DELETE' })
    toast('Closed. Everything it downloaded was deleted.')
    location.hash = '#/'
  } catch (err) {
    toast(err.message, { type: 'error' })
  }
}

/** Save a copy somewhere the user picks. The desktop app writes it itself (no download history). */
function saveFile (path, name) {
  if (host) return host.save(path, name)
  const a = document.createElement('a')
  a.href = path
  a.download = name
  a.click()
}

if (host?.onSaveProgress) {
  const saving = new Map()
  host.onSaveProgress(p => {
    let t = saving.get(p.id)
    if (!t) {
      t = toast(`Saving ${p.name}…`, { timeout: 24 * 3600e3 })
      saving.set(p.id, t)
    }
    if (p.error || p.done) {
      t()
      saving.delete(p.id)
      if (p.error) toast(`Could not save ${p.name}: ${p.error}`, { type: 'error' })
      else toast(`Saved ${p.name}`, { action: { label: REVEAL_LABEL, onClick: () => host.reveal(p.id) }, timeout: 8000 })
    } else {
      t.set(`Saving ${p.name}… ${p.total ? `${Math.floor((p.received / p.total) * 100)}%` : formatBytes(p.received)}`)
    }
  })
}

const STORAGE = {
  memory: ['In memory', 'Held in memory. Cleared when the tab closes.'],
  disk: ['Temporary folder', 'Deleted when the tab closes.'],
  pinned: ['On disk', 'Kept while the tab is pinned. Deleted when the tab closes.'],
}
const storageNote = s => STORAGE[s] ? `<span class="storage" title="${STORAGE[s][1]}">${icon('chip')} ${STORAGE[s][0]}</span>` : ''

const looksLikeTorrent = s => /^magnet:\?/i.test(s) || /^[a-f0-9]{40}$/i.test(s) || /^[a-z2-7]{32}$/i.test(s) || /^https?:\/\/.+/i.test(s)

// Drop a .torrent anywhere
let dragDepth = 0
document.addEventListener('dragenter', e => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return
  dragDepth++
  document.body.classList.add('dragging-file')
})
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) document.body.classList.remove('dragging-file')
})
document.addEventListener('dragover', e => e.preventDefault())
document.addEventListener('drop', e => {
  e.preventDefault()
  dragDepth = 0
  document.body.classList.remove('dragging-file')
  const file = [...(e.dataTransfer?.files || [])].find(f => /\.torrent$/i.test(f.name))
  if (file) addTorrent(file)
  else {
    const text = e.dataTransfer?.getData('text/plain')?.trim()
    if (text && looksLikeTorrent(text)) addTorrent(text)
    else toast('Drop a .torrent file or a magnet link', { type: 'error' })
  }
})
// Paste a magnet link anywhere (outside inputs)
document.addEventListener('paste', e => {
  if (e.target.closest?.('input, textarea')) return
  const text = e.clipboardData?.getData('text')?.trim()
  if (text && looksLikeTorrent(text)) addTorrent(text)
})

// ---------- top bar stats ----------

const statsEl = document.getElementById('globalStats')
let warnedFfmpeg = false
async function refreshGlobal () {
  try {
    const { stats, ffmpeg } = await api('/api/torrents')
    if (ffmpeg === false && !warnedFfmpeg) {
      warnedFfmpeg = true
      toast(`ffmpeg is not installed, so only MP4 and WebM files will play. ${FFMPEG_HINT}`, { type: 'error', timeout: 12000 })
    }
    statsEl.innerHTML = stats.torrents
      ? `<span>${icon('down')} ${formatSpeed(stats.downloadSpeed)}</span><span>${icon('up')} ${formatSpeed(stats.uploadSpeed)}</span>`
      : ''
  } catch {}
}
setInterval(refreshGlobal, 2000)
refreshGlobal()

// ---------- home ----------

function homeView () {
  document.title = 'StreamItNow'
  const el = document.createElement('div')
  el.className = 'view home'
  const hint = isMobile
    ? 'Closing a tab deletes what it downloaded. Pinned tabs are kept when the app closes.'
    : host
      ? 'Closing a tab deletes what it downloaded. Right-click a tab to pin it; pinned tabs stay after you quit.'
      : 'You can also paste a magnet link anywhere on the page or drop a .torrent file.'
  el.innerHTML = `
    <section class="open">
      <h1>Open a torrent</h1>
      <form class="add-form" autocomplete="off">
        <div class="add-input">
          ${icon('magnet')}
          <input name="magnet" placeholder="Magnet link, info hash or .torrent URL" spellcheck="false" autocapitalize="off" autocorrect="off" ${isMobile ? '' : 'autofocus'}>
          <button type="button" class="btn btn-ghost" data-act="pick">${icon('upload')} .torrent</button>
        </div>
        <button class="btn btn-primary btn-lg" type="submit">Open</button>
        <input type="file" accept=".torrent,application/x-bittorrent" hidden>
      </form>
      <p class="hint">${hint}</p>
    </section>
    <section class="library">
      <div class="lib-list"></div>
    </section>`
  app.replaceChildren(el)

  const form = el.querySelector('form')
  const input = form.querySelector('input[name=magnet]')
  const fileInput = form.querySelector('input[type=file]')
  form.addEventListener('submit', e => {
    e.preventDefault()
    if (input.value.trim()) addTorrent(input.value.trim())
    else input.focus()
  })
  form.querySelector('[data-act=pick]').onclick = () => fileInput.click()
  fileInput.onchange = () => fileInput.files[0] && addTorrent(fileInput.files[0])

  const list = el.querySelector('.lib-list')
  list.addEventListener('click', e => {
    const sample = e.target.closest('[data-sample]')
    if (sample) return addTorrent(SAMPLES[Number(sample.dataset.sample)].magnet)
    const close = e.target.closest('[data-close]')
    if (close) {
      e.preventDefault()
      e.stopPropagation()
      closeTorrent(close.dataset.close)
    }
  })

  async function refresh () {
    let torrents, test
    try {
      ({ torrents, test } = await api('/api/torrents'))
    } catch { return }
    if (!torrents.length) {
      // Sample videos are for development builds only.
      if (!test) {
        list.innerHTML = ''
        return
      }
      if (!list.querySelector('.empty')) {
        list.innerHTML = `
          <div class="empty">
            <p>Sample videos</p>
            <div class="samples">${SAMPLES.map((s, i) => `<button class="btn" data-sample="${i}">${icon('play')} ${esc(s.name)}</button>`).join('')}</div>
          </div>`
      }
      return
    }
    const t = torrents[0]
    list.innerHTML = `
      <div class="section-head"><h2>In this ${host ? 'tab' : 'window'}</h2></div>
      <a class="card" href="#/t/${t.infoHash}">
        <div class="card-icon">${icon(t.ready ? 'video' : 'magnet')}</div>
        <div class="card-main">
          <div class="card-title">${esc(t.name)}</div>
          <div class="card-meta">
            ${t.ready ? `<span>${formatBytes(t.length)}</span><span>${t.fileCount} file${t.fileCount === 1 ? '' : 's'}</span>` : '<span class="pulse">Fetching metadata…</span>'}
            <span>${icon('peers')} ${t.numPeers}</span>
            ${t.downloadSpeed > 1024 ? `<span class="accent">${icon('down')} ${formatSpeed(t.downloadSpeed)}</span>` : ''}
          </div>
          <div class="bar"><i style="width:${(t.progress * 100).toFixed(1)}%"></i></div>
        </div>
        <div class="card-side">
          <button class="btn btn-ghost danger" data-close="${t.infoHash}" title="Close it and delete what it downloaded">${icon('trash')} Close</button>
        </div>
      </a>`
  }
  refresh()
  const timer = setInterval(refresh, 2000)
  return () => clearInterval(timer)
}

// ---------- torrent detail ----------

function torrentView (hash) {
  const el = document.createElement('div')
  el.className = 'view torrent'
  el.innerHTML = '<a class="back" href="#/">' + icon('back') + ' Home</a><div class="t-body"><div class="loading-block"><div class="spinner"></div></div></div>'
  app.replaceChildren(el)
  const body = el.querySelector('.t-body')
  let data = null
  let builtFor = -1

  async function refresh () {
    try {
      data = await api(`/api/torrents/${hash}`)
    } catch (err) {
      body.innerHTML = `<div class="empty"><p>${esc(err.message)}</p><a class="btn" href="#/">Home</a></div>`
      clearInterval(timer)
      return
    }
    document.title = `${data.name} · StreamItNow`
    if (!data.ready) {
      body.innerHTML = `
        <h1 class="t-title">${esc(data.name)}</h1>
        <div class="waiting">
          <div class="spinner"></div>
          <div><b>Fetching torrent metadata…</b><div class="muted">${data.numPeers} peer${data.numPeers === 1 ? '' : 's'} found so far</div></div>
        </div>`
      return
    }
    if (builtFor !== data.files.length) build()
    update()
  }

  function build () {
    builtFor = data.files.length
    const files = [...data.files].sort(naturalSort)
    const firstPlayable = files.find(f => f.kind === 'video') || files.find(isPlayable)
    body.innerHTML = `
      <h1 class="t-title">${esc(data.name)}</h1>
      <div class="t-stats"></div>
      <div class="t-actions">
        ${firstPlayable ? `<a class="btn btn-primary" href="#/t/${hash}/${firstPlayable.index}">${icon('play')} Play</a>` : ''}
        ${canSave ? `<button class="btn" data-act="save-all" title="Save a copy of every file as one .zip">${icon('archive')} Save all…</button>` : ''}
        <button class="btn" data-act="copy-magnet">${icon('link')} Copy magnet</button>
        <button class="btn btn-ghost danger" data-act="close" title="Close it and delete what it downloaded">${icon('trash')} Close</button>
      </div>
      <div class="files">
        <div class="files-head"><span>${files.length} file${files.length === 1 ? '' : 's'}</span><span class="muted">Only the parts you play are downloaded.</span></div>
        ${files.map(f => {
          const dir = f.path.includes('/') ? f.path.slice(f.path.indexOf('/') + 1, f.path.lastIndexOf('/') + 1) : ''
          return `
          <div class="file ${isPlayable(f) ? 'playable' : ''}" data-index="${f.index}">
            <span class="file-icon k-${f.kind}">${icon(f.kind)}</span>
            ${isPlayable(f) ? `<a class="file-name" href="#/t/${hash}/${f.index}" title="${esc(f.path)}">` : `<span class="file-name" title="${esc(f.path)}">`}${dir ? `<span class="dir">${esc(dir)}</span>` : ''}${esc(f.name)}${isPlayable(f) ? '</a>' : '</span>'}
            <span class="file-size">${formatBytes(f.length)}</span>
            <span class="file-progress"><span class="bar"><i></i></span><span class="file-pct"></span></span>
            <div class="file-actions">
              ${isPlayable(f) ? `<a class="icon-btn play" href="#/t/${hash}/${f.index}" title="Play">${icon('play')}</a>` : ''}
              ${canSave ? `<button class="icon-btn" data-act="save" title="Save a copy…">${icon('download')}</button>` : ''}
              <button class="icon-btn keep" data-act="keep" title="Download the whole file">${icon('fetch')}</button>
            </div>
          </div>`
        }).join('')}
      </div>`
  }

  function update () {
    el.querySelector('.t-stats').innerHTML = `
      <span>${formatBytes(data.length)}</span>
      <span>${icon('peers')} ${data.numPeers} peer${data.numPeers === 1 ? '' : 's'}</span>
      <span class="accent">${icon('down')} ${formatSpeed(data.downloadSpeed)}</span>
      <span>${icon('up')} ${formatSpeed(data.uploadSpeed)}</span>
      <span>${formatBytes(data.downloaded)} downloaded (${(data.progress * 100).toFixed(1)}%)</span>
      ${storageNote(data.storage)}`
    for (const f of data.files) {
      const row = el.querySelector(`.file[data-index="${f.index}"]`)
      if (!row) continue
      row.querySelector('.bar i').style.width = `${(f.progress * 100).toFixed(1)}%`
      row.querySelector('.file-pct').textContent = f.progress >= 1 ? 'Downloaded' : f.progress > 0 ? `${(f.progress * 100).toFixed(1)}%` : ''
      row.querySelector('.keep').classList.toggle('on', f.keep)
      row.classList.toggle('started', f.progress > 0)
      row.classList.toggle('done', f.progress >= 1)
    }
  }

  body.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act
    if (!act) return
    const row = e.target.closest('.file')
    const index = row ? Number(row.dataset.index) : null
    if (act === 'copy-magnet') {
      await navigator.clipboard.writeText(data.magnetURI)
      toast('Magnet link copied')
    } else if (act === 'close') {
      closeTorrent(hash)
    } else if (act === 'save-all') {
      saveFile(`/api/torrents/${hash}/zip`, `${data.name}.zip`)
    } else if (act === 'save') {
      saveFile(`/stream/${hash}/${index}?dl=1`, data.files[index].name)
    } else if (act === 'keep') {
      const keep = !data.files[index].keep
      await api(`/api/torrents/${hash}/files/${index}/keep`, { method: 'POST', json: { keep } })
      data.files[index].keep = keep
      update()
      toast(keep ? 'Downloading the whole file' : 'Stopped downloading the whole file')
    }
  })

  refresh()
  const timer = setInterval(refresh, 2000)
  return () => clearInterval(timer)
}

// ---------- player ----------

function playerView (hash, index) {
  const el = document.createElement('div')
  el.className = 'view player-view'
  el.innerHTML = `
    <div class="pv-head"><a class="back" href="#/t/${hash}">${icon('back')} <span class="pv-tname">Back</span></a></div>
    <div class="pv-stage"><div class="player-root"></div></div>
    <div class="pv-below">
      <div class="pv-info">
        <h1 class="pv-title"></h1>
        <div class="pv-tech muted"></div>
        <div class="pv-actions"></div>
        <div class="pv-keys muted">
          <span><kbd>Space</kbd> play/pause</span><span><kbd>←</kbd><kbd>→</kbd> 5s</span><span><kbd>J</kbd><kbd>L</kbd> 10s</span>
          <span><kbd>F</kbd> fullscreen</span><span><kbd>C</kbd> subtitles</span><span><kbd>Z</kbd><kbd>X</kbd> sub delay</span><span><kbd>0</kbd>–<kbd>9</kbd> jump</span>
        </div>
      </div>
      <aside class="pv-list" hidden><div class="pv-list-head">In this torrent</div><div class="pv-items"></div></aside>
    </div>`
  app.replaceChildren(el)

  let player = null
  let cancelled = false

  ;(async () => {
    let data
    try {
      data = await api(`/api/torrents/${hash}`)
      while (!data.ready && !cancelled) {
        el.querySelector('.player-root').innerHTML = `<div class="p-placeholder"><div class="spinner"></div><div>Fetching torrent metadata… ${data.numPeers} peers</div></div>`
        await new Promise(r => setTimeout(r, 1500))
        data = await api(`/api/torrents/${hash}`)
      }
    } catch (err) {
      el.querySelector('.player-root').innerHTML = `<div class="p-placeholder">${esc(err.message)}</div>`
      return
    }
    if (cancelled) return
    const file = data.files[index]
    if (!file) {
      el.querySelector('.player-root').innerHTML = '<div class="p-placeholder">File not found in this torrent.</div>'
      return
    }
    document.title = `${file.name} · StreamItNow`
    el.querySelector('.pv-tname').textContent = data.name
    el.querySelector('.pv-title').textContent = file.name
    const streamUrl = `${location.origin}/stream/${hash}/${index}/${encodeURIComponent(file.name)}`
    el.querySelector('.pv-actions').innerHTML = `
      <button class="btn btn-sm" data-act="save">${icon('download')} Save a copy…</button>
      <button class="btn btn-sm" data-act="copy-url" title="Paste into VLC → Open Network. Works while this ${host ? 'tab' : 'torrent'} is open.">${icon('link')} Copy stream URL</button>`
    el.querySelector('[data-act=save]').onclick = () => saveFile(`/stream/${hash}/${index}?dl=1`, file.name)
    el.querySelector('[data-act=copy-url]').onclick = async () => {
      await navigator.clipboard.writeText(streamUrl)
      toast('Stream URL copied: open it in VLC with File → Open Network')
    }

    const playlist = data.files.filter(isPlayable).sort(naturalSort)
    const pos = playlist.findIndex(f => f.index === index)
    const next = pos >= 0 ? playlist[pos + 1] || null : null
    if (playlist.length > 1) {
      const list = el.querySelector('.pv-list')
      list.hidden = false
      list.querySelector('.pv-items').innerHTML = playlist.map(f => `
        <a class="pv-item ${f.index === index ? 'current' : ''}" href="#/t/${hash}/${f.index}">
          <span class="pv-item-icon">${f.index === index ? icon('play') : icon(f.kind)}</span>
          <span class="pv-item-name">${esc(f.name)}</span>
          <span class="muted">${formatBytes(f.length)}</span>
        </a>`).join('')
      list.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
    }

    player = new Player(el.querySelector('.player-root'), {
      hash,
      index,
      file,
      files: data.files,
      torrentName: data.name,
      next,
      onNext: i => { location.hash = `#/t/${hash}/${i}` },
      onInfo: (_info, mode) => { if (mode) el.querySelector('.pv-tech').textContent = mode },
    })
    player.root.focus({ preventScroll: true })
  })()

  return () => {
    cancelled = true
    player?.destroy()
  }
}

// ---------- phone app: play in the app's own player ----------

async function playNative (hash, index) {
  try {
    const data = await api(`/api/torrents/${hash}`)
    const file = data.files?.[index]
    if (!file) return toast('Still fetching the torrent metadata')
    const base = file.name.replace(/\.[^.]+$/, '').toLowerCase()
    const subtitles = data.files
      .filter(f => f.kind === 'subtitle')
      .sort((a, b) => Number(!b.name.toLowerCase().startsWith(base)) - Number(!a.name.toLowerCase().startsWith(base)) || a.name.localeCompare(b.name))
      .map(f => ({ name: f.name, url: `${location.origin}/stream/${hash}/${f.index}/${encodeURIComponent(f.name)}` }))
    const key = `streamitnow:pos:${hash}:${index}`
    let start = 0
    try { start = JSON.parse(localStorage.getItem(key))?.t || 0 } catch {}
    host.play({ url: `${location.origin}/stream/${hash}/${index}/${encodeURIComponent(file.name)}`, title: file.name, subtitles, start, key })
  } catch (err) {
    toast(err.message, { type: 'error' })
  }
}

if (host?.play) {
  // Play links open the app's player instead of the page's own.
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[href^="#/t/"]')
    const m = a && /^#\/t\/([^/]+)\/(\d+)$/.exec(a.getAttribute('href'))
    if (!m) return
    e.preventDefault()
    playNative(m[1], Number(m[2]))
  }, true)
}

const fromHost = input => addTorrent(typeof input === 'string' ? input : new Blob([input], { type: 'application/x-bittorrent' }))

;(async () => {
  // A pinned tab reopened after a restart: put back its play positions and where it was.
  const restored = await host?.takeRestore?.().catch(() => null)
  if (restored) {
    for (const [k, v] of Object.entries(restored.storage || {})) localStorage.setItem(k, v)
    if (restored.route) history.replaceState(null, '', restored.route)
  }
  route()
  host?.takeInput().then(input => { if (input) fromHost(input) })
  host?.onOpenInput(fromHost)
})()
