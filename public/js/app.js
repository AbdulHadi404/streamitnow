import { api, esc, formatBytes, formatSpeed, icon, toast } from './ui.js'
import { Player } from './player.js'

const app = document.getElementById('app')
let teardown = null

// Bridge exposed by the desktop app (electron/tab-preload.cjs). Absent in a plain browser.
const desktop = window.playhex || null
if (desktop) document.documentElement.classList.add('desktop')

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
  if (parts[0] === 't' && parts[1] && parts[2] !== undefined) teardown = playerView(parts[1], Number(parts[2]))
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
    if (open.length && desktop) {
      // One torrent per tab: anything new gets a tab of its own.
      desktop.newTab(isFile ? await input.arrayBuffer() : input)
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

/** Stop the torrent and delete everything it downloaded. In the desktop app that closes the tab. */
async function closeTorrent (hash) {
  if (desktop) return desktop.closeTab()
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
  if (desktop) return desktop.save(path, name)
  const a = document.createElement('a')
  a.href = path
  a.download = name
  a.click()
}

if (desktop) {
  const saving = new Map()
  desktop.onSaveProgress(p => {
    let t = saving.get(p.id)
    if (!t) {
      t = toast(`Saving ${p.name}…`, { timeout: 24 * 3600e3 })
      saving.set(p.id, t)
    }
    if (p.error || p.done) {
      t()
      saving.delete(p.id)
      if (p.error) toast(`Could not save ${p.name}: ${p.error}`, { type: 'error' })
      else toast(`Saved ${p.name}`, { action: { label: 'Show in Finder', onClick: () => desktop.reveal(p.id) }, timeout: 8000 })
    } else {
      t.set(`Saving ${p.name}… ${p.total ? `${Math.floor((p.received / p.total) * 100)}%` : formatBytes(p.received)}`)
    }
  })
}

const storageNote = s => s === 'memory'
  ? `<span class="storage" title="Held in memory only; nothing is written to disk. Cleared when you close it.">${icon('chip')} In memory</span>`
  : s === 'disk'
    ? `<span class="storage" title="Too big to hold in memory, so it uses a temporary folder that is deleted when you close it.">${icon('chip')} Temporary folder</span>`
    : ''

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
      toast('ffmpeg is not installed, so only MP4 and WebM files will play. Install it with: brew install ffmpeg', { type: 'error', timeout: 12000 })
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
  document.title = 'Playhex'
  const el = document.createElement('div')
  el.className = 'view home'
  el.innerHTML = `
    <section class="hero">
      <h1>Stream any torrent.<br><span class="grad">Play it instantly.</span></h1>
      <p class="lead">Paste a magnet link or drop a <code>.torrent</code> file and playback starts in seconds. Anything that can't play natively is converted on the fly.</p>
      <form class="add-form" autocomplete="off">
        <div class="add-input">
          ${icon('magnet')}
          <input name="magnet" placeholder="magnet:?xt=urn:btih:…  ·  info hash  ·  .torrent URL" spellcheck="false" autofocus>
          <button type="button" class="btn btn-ghost" data-act="pick">${icon('upload')} .torrent</button>
        </div>
        <button class="btn btn-primary btn-lg" type="submit">Open</button>
        <input type="file" accept=".torrent,application/x-bittorrent" hidden>
      </form>
      <p class="hint">${desktop ? 'Each tab plays one torrent. ⌘T opens a new tab; ⌘W closes it and clears what it downloaded.' : 'Tip: paste a magnet link anywhere on the page, or drop a .torrent file.'}</p>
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
    let torrents
    try {
      ({ torrents } = await api('/api/torrents'))
    } catch { return }
    if (!torrents.length) {
      if (!list.querySelector('.empty')) {
        list.innerHTML = `
          <div class="empty">
            <div class="empty-icon">${icon('video')}</div>
            <p>Want to try it with a free, openly licensed film?</p>
            <div class="samples">${SAMPLES.map((s, i) => `<button class="btn" data-sample="${i}">${icon('play')} ${esc(s.name)}</button>`).join('')}</div>
          </div>`
      }
      return
    }
    const t = torrents[0]
    list.innerHTML = `
      <div class="section-head"><h2>Open in this ${desktop ? 'tab' : 'window'}</h2></div>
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
          <button class="btn btn-ghost danger" data-close="${t.infoHash}" title="Stop it and delete everything it downloaded">${icon('trash')} Close</button>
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
    document.title = `${data.name} · Playhex`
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
        <button class="btn" data-act="save-all" title="Save a copy of every file as one .zip">${icon('archive')} Save all…</button>
        <button class="btn" data-act="copy-magnet">${icon('link')} Copy magnet</button>
        <button class="btn btn-ghost danger" data-act="close" title="Stop it and delete everything it downloaded">${icon('trash')} Close</button>
      </div>
      <div class="files">
        <div class="files-head"><span>${files.length} file${files.length === 1 ? '' : 's'}</span><span class="muted">Only the parts you play are downloaded, unless you pin a file.</span></div>
        ${files.map(f => {
          const dir = f.path.includes('/') ? f.path.slice(f.path.indexOf('/') + 1, f.path.lastIndexOf('/') + 1) : ''
          return `
          <div class="file ${isPlayable(f) ? 'playable' : ''}" data-index="${f.index}">
            <div class="file-icon k-${f.kind}">${icon(f.kind)}</div>
            <div class="file-main">
              ${isPlayable(f) ? `<a class="file-name" href="#/t/${hash}/${f.index}">` : '<div class="file-name">'}${dir ? `<span class="dir">${esc(dir)}</span>` : ''}${esc(f.name)}${isPlayable(f) ? '</a>' : '</div>'}
              <div class="file-meta"><span>${formatBytes(f.length)}</span><span class="file-pct"></span></div>
              <div class="bar thin"><i></i></div>
            </div>
            <div class="file-actions">
              ${isPlayable(f) ? `<a class="icon-btn play" href="#/t/${hash}/${f.index}" title="Play">${icon('play')}</a>` : ''}
              <button class="icon-btn" data-act="save" title="Save a copy…">${icon('download')}</button>
              <button class="icon-btn keep" data-act="keep" title="Pin: fetch the whole file now for smooth playback">${icon('keep')}</button>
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
      toast(keep ? 'Fetching the whole file in the background' : 'Stopped fetching the whole file')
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
    document.title = `${file.name} · Playhex`
    el.querySelector('.pv-tname').textContent = data.name
    el.querySelector('.pv-title').textContent = file.name
    const streamUrl = `${location.origin}/stream/${hash}/${index}/${encodeURIComponent(file.name)}`
    el.querySelector('.pv-actions').innerHTML = `
      <button class="btn btn-sm" data-act="save">${icon('download')} Save a copy…</button>
      <button class="btn btn-sm" data-act="copy-url" title="Paste into VLC → Open Network. Works while this ${desktop ? 'tab' : 'torrent'} is open.">${icon('link')} Copy stream URL</button>`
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

route()
const fromDesktop = input => addTorrent(typeof input === 'string' ? input : new Blob([input], { type: 'application/x-bittorrent' }))
desktop?.takeInput().then(input => { if (input) fromDesktop(input) })
desktop?.onOpenInput(fromDesktop)
