import { api, esc, formatSpeed, formatTime, icon, langName, toast } from './ui.js'
import { activeCues, cueHtml, parseVtt } from './subs.js'

const probeVideo = document.createElement('video')
const HEVC = !!(probeVideo.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') || probeVideo.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"'))
const capsQuery = HEVC ? 'hevc=1' : ''

const store = {
  get: (k, d) => { try { const v = localStorage.getItem(`streamitnow:${k}`); return v == null ? d : JSON.parse(v) } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(`streamitnow:${k}`, JSON.stringify(v)) } catch {} },
  del: k => localStorage.removeItem(`streamitnow:${k}`),
}

const QUALITIES = [
  { id: 'auto', label: 'Auto', hint: 'Direct play when possible' },
  { id: 'original', label: 'Original', hint: 'Transcode at source resolution' },
  { id: '1080', label: '1080p', hint: 'Transcode' },
  { id: '720', label: '720p', hint: 'Transcode' },
  { id: '480', label: '480p', hint: 'Transcode · low bandwidth' },
]
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const CODEC_NAMES = { h264: 'H.264', hevc: 'HEVC', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg4: 'MPEG-4', aac: 'AAC', ac3: 'AC3', eac3: 'E-AC3', dts: 'DTS', truehd: 'TrueHD', mp3: 'MP3', opus: 'Opus', flac: 'FLAC', vorbis: 'Vorbis' }
const codecName = c => CODEC_NAMES[c] || (c || '?').toUpperCase()
const channelName = n => (n === 1 ? 'Mono' : n === 2 ? 'Stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : n ? `${n}ch` : '')

function subLangFromName (name) {
  const m = /[._ -]([a-z]{2,3})(?:[._ -](?:forced|sdh|cc|hi))?\.[a-z]{3}$/i.exec(name)
  return m ? langName(m[1]) : null
}

export class Player {
  /**
   * @param {HTMLElement} root
   * @param {{hash:string, index:number, file:object, files:object[], torrentName:string, next:object|null, onNext:Function, onInfo:Function}} opts
   */
  constructor (root, opts) {
    Object.assign(this, opts)
    this.root = root
    this.info = null
    this.duration = 0
    this.state = { mode: null, preferred: null, quality: 'auto', audio: -1, offset: 0, sid: null }
    this.sub = { key: 'off', kind: 'off', index: null, cues: [], cache: new Map(), label: 'Off' }
    this.subDelay = 0
    this.subSize = store.get('subSize', 'm')
    this.loadId = 0
    this.destroyed = false
    this.dragging = false
    this.lastSaved = 0
    this.torrentStats = null
    this.build()
    this.bind()
    this.init()
  }

  // ---------- setup ----------

  build () {
    const poster = this.files.find(f => f.kind === 'image' && /poster|cover|folder|front/i.test(f.name)) ||
      (this.file.kind === 'audio' ? this.files.find(f => f.kind === 'image') : null)
    this.root.classList.add('player', 'paused', 'loading')
    if (this.file.kind === 'audio') this.root.classList.add('audio-only')
    this.root.tabIndex = 0
    this.root.innerHTML = `
      <video playsinline preload="auto" ${poster ? `poster="/stream/${this.hash}/${poster.index}"` : ''}></video>
      <div class="audio-art">${icon('audio')}<div>${esc(this.file.name)}</div></div>
      <div class="subs-layer size-${this.subSize}"><div class="subs-text"></div></div>
      <div class="p-status"><div class="spinner"></div><div class="p-status-text">Connecting to peers…</div><div class="p-status-sub"></div></div>
      <div class="p-error" hidden><div class="p-error-text"></div><div class="p-error-actions"><button class="btn" data-act="retry">Retry</button><button class="btn btn-primary" data-act="force-transcode">Try transcoding</button></div></div>
      <button class="p-bigplay" aria-label="Play">${icon('play')}</button>
      <div class="p-upnext" hidden></div>
      <div class="p-controls">
        <div class="p-seek">
          <div class="p-seek-track">
            <div class="p-seek-dl"></div>
            <div class="p-seek-buf"></div>
            <div class="p-seek-fill"></div>
            <div class="p-seek-thumb"></div>
          </div>
          <div class="p-seek-tip"></div>
        </div>
        <div class="p-row">
          <button class="p-btn" data-act="play" title="Play (k)">${icon('play')}</button>
          <button class="p-btn" data-act="back" title="Back 10s (←)">${icon('rewind')}</button>
          <button class="p-btn" data-act="fwd" title="Forward 10s (→)">${icon('forward')}</button>
          ${this.next ? `<button class="p-btn" data-act="next" title="Next: ${esc(this.next.name)}">${icon('next')}</button>` : ''}
          <div class="p-volume">
            <button class="p-btn" data-act="mute" title="Mute (m)">${icon('volume')}</button>
            <input type="range" min="0" max="1" step="0.01" class="p-vol" aria-label="Volume">
          </div>
          <div class="p-time"><span class="p-cur">0:00</span> <span class="p-sep">/</span> <span class="p-dur">0:00</span></div>
          <div class="p-spacer"></div>
          <div class="p-badge" hidden></div>
          <button class="p-btn" data-act="subs" title="Subtitles (c)">${icon('cc')}</button>
          <button class="p-btn" data-act="settings" title="Settings">${icon('settings')}</button>
          ${document.pictureInPictureEnabled ? `<button class="p-btn" data-act="pip" title="Picture in picture">${icon('pip')}</button>` : ''}
          <button class="p-btn" data-act="fullscreen" title="Fullscreen (f)">${icon('fullscreen')}</button>
        </div>
      </div>
      <div class="p-menu" hidden></div>
      <input type="file" class="p-subfile" accept=".srt,.vtt,.ass,.ssa,.sub,.smi" hidden>`

    const q = s => this.root.querySelector(s)
    this.video = q('video')
    this.el = {
      subsLayer: q('.subs-layer'), subs: q('.subs-text'),
      status: q('.p-status'), statusText: q('.p-status-text'), statusSub: q('.p-status-sub'),
      error: q('.p-error'), errorText: q('.p-error-text'),
      bigplay: q('.p-bigplay'), upnext: q('.p-upnext'), controls: q('.p-controls'),
      seek: q('.p-seek'), track: q('.p-seek-track'), dl: q('.p-seek-dl'), buf: q('.p-seek-buf'), fill: q('.p-seek-fill'), thumb: q('.p-seek-thumb'), tip: q('.p-seek-tip'),
      play: q('[data-act=play]'), mute: q('[data-act=mute]'), vol: q('.p-vol'),
      cur: q('.p-cur'), dur: q('.p-dur'), badge: q('.p-badge'), fs: q('[data-act=fullscreen]'),
      subsBtn: q('[data-act=subs]'), menu: q('.p-menu'), subfile: q('.p-subfile'),
    }
    this.video.volume = store.get('volume', 1)
    this.video.muted = store.get('muted', false)
    this.el.vol.value = this.video.muted ? 0 : this.video.volume
  }

  bind () {
    const v = this.video
    const on = (target, ev, fn, opts) => {
      target.addEventListener(ev, fn, opts)
      ;(this.unbinders ||= []).push(() => target.removeEventListener(ev, fn, opts))
    }

    on(v, 'playing', () => { this.hideStatus(); this.root.classList.remove('loading') })
    on(v, 'waiting', () => this.showStatus('Buffering…'))
    on(v, 'seeking', () => { if (this.state.mode === 'direct') this.showStatus('Seeking…') })
    on(v, 'canplay', () => { if (!v.paused) this.hideStatus() })
    on(v, 'play', () => this.syncPlayState())
    on(v, 'pause', () => { this.syncPlayState(); this.saveResume(true) })
    on(v, 'volumechange', () => this.syncVolume())
    on(v, 'loadedmetadata', () => {
      if (this.state.mode === 'direct' && Number.isFinite(v.duration)) this.duration = v.duration
    })
    on(v, 'ended', () => this.onEnded())
    on(v, 'error', () => this.onVideoError())

    on(this.root, 'click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act
      if (act) return this.action(act, e)
      if (e.target.closest('.p-menu, .p-controls, .p-upnext, .p-error')) return
      if (!this.el.menu.hidden) return this.closeMenu()
      if (e.target === v || e.target.closest('.subs-layer, .audio-art, .p-status')) this.togglePlay()
    })
    on(this.el.bigplay, 'click', e => { e.stopPropagation(); this.togglePlay() })
    on(v, 'dblclick', () => this.toggleFullscreen())
    on(this.el.vol, 'input', () => {
      v.volume = Number(this.el.vol.value)
      v.muted = v.volume === 0
    })
    on(this.el.subfile, 'change', () => this.loadLocalSub(this.el.subfile.files[0]))

    // Seek bar
    const frac = e => {
      const r = this.el.track.getBoundingClientRect()
      return Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1)
    }
    on(this.el.seek, 'pointerdown', e => {
      if (!this.duration) return
      this.dragging = true
      this.el.seek.setPointerCapture(e.pointerId)
      this.dragFrac = frac(e)
      this.root.classList.add('dragging')
    })
    on(this.el.seek, 'pointermove', e => {
      const f = frac(e)
      if (this.duration) {
        this.el.tip.textContent = formatTime(f * this.duration)
        this.el.tip.style.left = `${f * 100}%`
      }
      if (this.dragging) this.dragFrac = f
    })
    on(this.el.seek, 'pointerup', () => {
      if (!this.dragging) return
      this.dragging = false
      this.root.classList.remove('dragging')
      this.seek(this.dragFrac * this.duration)
    })

    // Controls auto-hide
    let idleTimer
    const wake = () => {
      this.root.classList.remove('idle')
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        if (!v.paused && this.el.menu.hidden && !this.dragging) this.root.classList.add('idle')
      }, 2600)
    }
    on(this.root, 'pointermove', wake)
    on(this.root, 'pointerdown', wake)
    on(this.root, 'mouseleave', () => { if (!v.paused) this.root.classList.add('idle') })

    on(document, 'keydown', e => this.onKey(e))
    on(document, 'fullscreenchange', () => {
      const fs = document.fullscreenElement === this.root
      this.el.fs.innerHTML = icon(fs ? 'exitFullscreen' : 'fullscreen')
      this.root.classList.toggle('is-fullscreen', fs)
    })
    on(document, 'click', e => { if (!e.composedPath().includes(this.root)) this.closeMenu() })

    const tick = () => {
      if (this.destroyed) return
      this.render()
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  async init () {
    this.showStatus('Connecting to peers…')
    this.statsTimer = setInterval(() => this.pollStats(), 1500)
    this.rangesTimer = setInterval(() => this.pollRanges(), 3000)
    this.pollStats()
    this.pollRanges()

    try {
      this.showStatus('Reading file info…')
      this.info = await api(`/api/torrents/${this.hash}/files/${this.index}/info?${capsQuery}`)
    } catch (err) {
      if (!this.destroyed) this.showError(err.message)
      return
    }
    if (this.destroyed) return
    this.duration = this.info.duration || 0
    this.state.preferred = this.info.mode
    this.state.audio = this.info.defaultAudio
    this.onInfo?.(this.info)

    this.autoSelectSubtitle()
    const resume = this.loadResume()
    await this.load(resume)
    if (resume) {
      toast(`Resumed at ${formatTime(resume)}`, { action: { label: 'Start over', onClick: () => this.seek(0) } })
    }
  }

  destroy () {
    this.saveResume(true)
    this.destroyed = true
    cancelAnimationFrame(this.raf)
    clearInterval(this.statsTimer)
    clearInterval(this.rangesTimer)
    clearTimeout(this.liveTimer)
    clearInterval(this.upNextTimer)
    this.unbinders?.forEach(fn => fn())
    // Dropping the src closes the HTTP stream, which stops ffmpeg on the server.
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    if (document.fullscreenElement === this.root) document.exitFullscreen().catch(() => {})
  }

  // ---------- playback ----------

  get currentTime () {
    return this.state.offset + (this.video.currentTime || 0)
  }

  effectiveMode () {
    const s = this.state
    if (this.sub.kind === 'burn' || s.preferred === 'transcode') return 'transcode'
    if (s.preferred === 'direct' && s.audio === this.info.defaultAudio && this.sub.kind !== 'embedded') return 'direct'
    return 'remux'
  }

  async load (t = 0, { autoplay = true } = {}) {
    if (!this.info) return
    const id = ++this.loadId
    const v = this.video
    const mode = this.effectiveMode()
    this.state.mode = mode
    this.hideError()
    this.hideUpNext()
    this.showStatus(t > 0 ? 'Seeking…' : 'Starting playback…')
    this.root.classList.add('loading')
    clearTimeout(this.liveTimer)

    if (mode === 'direct') {
      this.state.offset = 0
      this.state.sid = null
      const src = `/stream/${this.hash}/${this.index}`
      const abs = new URL(src, location.href).href
      if (v.src.split('#')[0] !== abs) v.src = t > 0 ? `${src}#t=${t.toFixed(2)}` : src
      else v.currentTime = t
    } else {
      let start = t
      if (mode === 'remux' && t > 0) {
        try {
          start = (await api(`/api/torrents/${this.hash}/files/${this.index}/keyframe?t=${t.toFixed(3)}&${capsQuery}`)).t
        } catch {}
        if (id !== this.loadId || this.destroyed) return
      }
      const sid = Math.random().toString(36).slice(2, 12)
      this.state.offset = start
      this.state.sid = sid
      const params = new URLSearchParams({ start: start.toFixed(3), mode, audio: String(this.state.audio), q: this.state.quality, sid })
      if (HEVC) params.set('hevc', '1')
      if (this.sub.kind === 'embedded') params.set('sub', String(this.sub.index))
      if (this.sub.kind === 'burn') params.set('burn', String(this.sub.index))
      v.src = `/play/${this.hash}/${this.index}?${params}`
      if (this.sub.kind === 'embedded') this.pollLiveSubs(sid, start)
    }
    this.updateBadge()
    if (autoplay) {
      v.play().catch(err => {
        if (err.name === 'NotAllowedError') {
          this.hideStatus()
          this.root.classList.remove('loading')
        }
      })
    }
  }

  seek (t) {
    if (!this.info) return
    t = Math.min(Math.max(0, t), Math.max(0, (this.duration || Infinity) - 0.5))
    const v = this.video
    if (this.state.mode === 'direct') {
      v.currentTime = t
      return
    }
    // Inside what the current transcode already delivered? Seek locally.
    const rel = t - this.state.offset
    for (let i = 0; i < v.seekable.length; i++) {
      if (rel >= v.seekable.start(i) && rel <= v.seekable.end(i) - 0.5) {
        v.currentTime = rel
        return
      }
    }
    for (let i = 0; i < v.buffered.length; i++) {
      if (rel >= v.buffered.start(i) && rel <= v.buffered.end(i) - 0.5) {
        v.currentTime = rel
        return
      }
    }
    this.load(t)
  }

  togglePlay () {
    const v = this.video
    if (!v.src) return
    if (v.paused) v.play().catch(() => {})
    else v.pause()
  }

  onVideoError () {
    const err = this.video.error
    if (!err || this.destroyed || err.code === 1 || !this.info) return
    console.warn('[player] video error', { code: err.code, message: err.message, mode: this.state.mode, offset: this.state.offset, src: this.video.src })
    const t = this.currentTime
    if (this.state.mode === 'direct') {
      this.state.preferred = 'remux'
      toast('Your browser could not play this file directly. Repackaging it…')
      this.load(t)
    } else if (this.state.mode === 'remux') {
      this.state.preferred = 'transcode'
      toast('Switching to transcoding for compatibility')
      this.load(t)
    } else {
      this.showError(`Playback failed${err.message ? `: ${err.message}` : ''}`)
    }
  }

  onEnded () {
    const t = this.currentTime
    if (this.state.mode !== 'direct' && this.duration && t < this.duration - 5) {
      // The stream ended early (e.g. the server restarted); pick up where we were.
      this.load(t)
      return
    }
    store.del(`pos:${this.hash}:${this.index}`)
    if (this.next) this.showUpNext()
  }

  showUpNext () {
    let left = 8
    const box = this.el.upnext
    const draw = () => {
      box.innerHTML = `
        <div class="upnext-label">Up next in ${left}s</div>
        <div class="upnext-name">${esc(this.next.name)}</div>
        <div class="upnext-actions"><button class="btn" data-act="cancel-next">Cancel</button><button class="btn btn-primary" data-act="next">${icon('play')} Play now</button></div>`
    }
    draw()
    box.hidden = false
    this.upNextTimer = setInterval(() => {
      left--
      if (left <= 0) {
        clearInterval(this.upNextTimer)
        this.onNext(this.next.index)
      } else draw()
    }, 1000)
  }

  hideUpNext () {
    clearInterval(this.upNextTimer)
    this.el.upnext.hidden = true
  }

  // ---------- actions & keyboard ----------

  action (act, e) {
    const v = this.video
    switch (act) {
      case 'play': return this.togglePlay()
      case 'back': return this.seek(this.currentTime - 10)
      case 'fwd': return this.seek(this.currentTime + 10)
      case 'next': return this.next && this.onNext(this.next.index)
      case 'cancel-next': return this.hideUpNext()
      case 'mute':
        v.muted = !v.muted
        if (!v.muted && v.volume === 0) v.volume = 0.5
        return
      case 'fullscreen': return this.toggleFullscreen()
      case 'pip':
        if (document.pictureInPictureElement) document.exitPictureInPicture()
        else v.requestPictureInPicture?.().catch(() => {})
        return
      case 'subs': return this.toggleMenu('subs')
      case 'settings': return this.toggleMenu('settings')
      case 'retry': return this.load(this.currentTime)
      case 'force-transcode':
        this.state.preferred = 'transcode'
        return this.load(this.currentTime)
    }
    const item = e.target.closest('[data-act]')
    if (act === 'menu-item') this.onMenuItem(item.dataset)
  }

  toggleFullscreen () {
    if (document.fullscreenElement) document.exitFullscreen()
    else this.root.requestFullscreen?.().catch(() => {})
  }

  onKey (e) {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
    const v = this.video
    const k = e.key
    const handled = () => { e.preventDefault(); this.root.classList.remove('idle') }
    if (k === ' ' || k === 'k') { handled(); this.togglePlay() } else if (k === 'ArrowLeft' || k === 'j') { handled(); this.seek(this.currentTime - (k === 'j' ? 10 : 5)) } else if (k === 'ArrowRight' || k === 'l') { handled(); this.seek(this.currentTime + (k === 'l' ? 10 : 5)) } else if (k === 'ArrowUp') { handled(); v.muted = false; v.volume = Math.min(1, v.volume + 0.05) } else if (k === 'ArrowDown') { handled(); v.volume = Math.max(0, v.volume - 0.05) } else if (k === 'f') { handled(); this.toggleFullscreen() } else if (k === 'm') { handled(); v.muted = !v.muted } else if (k === 'c') { handled(); this.cycleSubs() } else if (k === 'z') { handled(); this.setSubDelay(this.subDelay - 0.1) } else if (k === 'x') { handled(); this.setSubDelay(this.subDelay + 0.1) } else if (k === 'Escape' && !this.el.menu.hidden) { handled(); this.closeMenu() } else if (/^[0-9]$/.test(k) && this.duration) { handled(); this.seek(this.duration * Number(k) / 10) }
  }

  // ---------- rendering ----------

  render () {
    const v = this.video
    const dur = this.duration || 0
    const t = this.dragging ? this.dragFrac * dur : this.currentTime
    const pct = dur ? Math.min(t / dur, 1) * 100 : 0
    this.el.fill.style.width = `${pct}%`
    this.el.thumb.style.left = `${pct}%`
    const cur = formatTime(t)
    if (this.el.cur.textContent !== cur) this.el.cur.textContent = cur
    const d = formatTime(dur)
    if (this.el.dur.textContent !== d) this.el.dur.textContent = d

    // buffered (relative to the current stream's offset)
    if (dur && v.buffered.length) {
      let html = ''
      for (let i = 0; i < v.buffered.length; i++) {
        const s = (this.state.offset + v.buffered.start(i)) / dur
        const e = (this.state.offset + v.buffered.end(i)) / dur
        html += `<i style="left:${(s * 100).toFixed(2)}%;width:${((e - s) * 100).toFixed(2)}%"></i>`
      }
      if (html !== this.lastBufHtml) {
        this.el.buf.innerHTML = html
        this.lastBufHtml = html
      }
    }

    // subtitles
    let html = ''
    if (this.sub.cues.length) {
      html = activeCues(this.sub.cues, this.currentTime - this.subDelay).map(c => cueHtml(c.text)).filter(Boolean).join('<br>')
    }
    if (html !== this.lastSubHtml) {
      this.el.subs.innerHTML = html ? `<span>${html}</span>` : ''
      this.lastSubHtml = html
    }

    // periodic resume save
    if (!v.paused && performance.now() - this.lastSaved > 5000) this.saveResume()
  }

  syncPlayState () {
    const paused = this.video.paused
    this.root.classList.toggle('paused', paused)
    this.el.play.innerHTML = icon(paused ? 'play' : 'pause')
    if (paused) this.root.classList.remove('idle')
  }

  syncVolume () {
    const v = this.video
    const level = v.muted ? 0 : v.volume
    this.el.vol.value = level
    this.el.vol.style.setProperty('--val', `${level * 100}%`)
    this.el.mute.innerHTML = icon(level === 0 ? 'mute' : level < 0.5 ? 'volumeLow' : 'volume')
    store.set('volume', v.volume)
    store.set('muted', v.muted)
  }

  showStatus (text) {
    this.el.statusText.textContent = text
    this.el.status.classList.add('show')
    this.updateStatusSub()
  }

  hideStatus () {
    this.el.status.classList.remove('show')
  }

  updateStatusSub () {
    const s = this.torrentStats
    if (!s) return
    const parts = [`${s.numPeers} peer${s.numPeers === 1 ? '' : 's'}`, formatSpeed(s.downloadSpeed)]
    if (this.fileProgress != null) parts.push(`${Math.floor(this.fileProgress * 100)}% downloaded`)
    this.el.statusSub.textContent = parts.join(' · ')
  }

  showError (msg) {
    this.hideStatus()
    this.root.classList.remove('loading')
    this.el.errorText.textContent = msg
    this.el.error.hidden = false
  }

  hideError () {
    this.el.error.hidden = true
  }

  updateBadge () {
    const labels = { direct: 'Direct', remux: 'Remux', transcode: 'Transcode' }
    const mode = this.state.mode
    this.el.badge.hidden = !mode
    this.el.badge.textContent = mode === 'transcode' && this.state.quality !== 'auto' && this.state.quality !== 'original'
      ? `${this.state.quality}p`
      : labels[mode] || ''
    this.el.badge.className = `p-badge mode-${mode}`
    this.el.badge.title = this.describeMode()
    this.onInfo?.(this.info, this.describeMode())
  }

  describeMode () {
    const i = this.info
    if (!i) return ''
    const a = i.audio[this.state.audio]
    const audio = a ? `${codecName(a.codec)}${['aac', 'mp3'].includes(a.codec) || this.state.mode === 'direct' ? '' : ' → AAC'}` : ''
    const vid = i.video
    const res = vid ? `${vid.width}×${vid.height}` : ''
    if (this.state.mode === 'direct') return ['Direct play', vid && `${codecName(vid.codec)} ${res}`, a && `${codecName(a.codec)} ${channelName(a.channels)}`].filter(Boolean).join(' · ')
    if (this.state.mode === 'remux') return ['Remuxing (no re-encode)', vid && `${codecName(vid.codec)} ${res}`, audio].filter(Boolean).join(' · ')
    const q = this.state.quality === 'auto' ? (vid && vid.height > 1080 ? '1080p' : 'source') : this.state.quality === 'original' ? 'source' : `${this.state.quality}p`
    return ['Transcoding', vid && `${codecName(vid.codec)} → H.264 ${q}`, audio, this.sub.kind === 'burn' ? 'burned-in subs' : ''].filter(Boolean).join(' · ')
  }

  // ---------- polling ----------

  async pollStats () {
    try {
      this.torrentStats = await api(`/api/torrents/${this.hash}?summary=1`)
      if (this.el.status.classList.contains('show')) this.updateStatusSub()
    } catch {}
  }

  async pollRanges () {
    try {
      const r = await api(`/api/torrents/${this.hash}/files/${this.index}/ranges`)
      this.fileProgress = r.progress
      const html = r.ranges.map(([s, e]) => `<i style="left:${(s * 100).toFixed(2)}%;width:${((e - s) * 100).toFixed(2)}%"></i>`).join('')
      if (html !== this.lastDlHtml) {
        this.el.dl.innerHTML = html
        this.lastDlHtml = html
      }
      if (r.progress >= 1) clearInterval(this.rangesTimer)
    } catch {}
  }

  // ---------- resume ----------

  loadResume () {
    const saved = store.get(`pos:${this.hash}:${this.index}`, null)
    if (!saved || !this.duration) return 0
    return saved.t > 20 && saved.t < this.duration - 30 ? saved.t : 0
  }

  saveResume (force = false) {
    if (!this.info || !this.duration) return
    this.lastSaved = performance.now()
    const t = this.currentTime
    if (t < 5 && !force) return
    if (t > this.duration - 30) store.del(`pos:${this.hash}:${this.index}`)
    else if (t > 5) store.set(`pos:${this.hash}:${this.index}`, { t, d: this.duration, at: Date.now() })
  }

  // ---------- subtitles ----------

  subtitleFiles () {
    const base = this.file.name.replace(/\.[^.]+$/, '').toLowerCase()
    return this.files
      .filter(f => f.kind === 'subtitle')
      .map(f => ({ ...f, score: f.name.toLowerCase().startsWith(base) ? 0 : f.path.includes('/') ? 1 : 2 }))
      .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
  }

  subOptions () {
    const opts = []
    for (const f of this.subtitleFiles()) {
      const lang = subLangFromName(f.name)
      opts.push({ key: `file:${f.index}`, kind: 'file', index: f.index, label: lang || f.name, hint: lang ? f.name : 'Subtitle file', lang })
    }
    for (const s of this.info?.subtitles || []) {
      const lang = langName(s.language)
      const name = [lang, s.title].filter(Boolean).join(' · ') || `Track ${s.index + 1}`
      const flags = [s.forced && 'forced', s.default && 'default'].filter(Boolean).join(', ')
      opts.push({
        key: `${s.text ? 'embedded' : 'burn'}:${s.index}`,
        kind: s.text ? 'embedded' : 'burn',
        index: s.index,
        label: name,
        hint: `Embedded ${codecName(s.codec)}${flags ? ` · ${flags}` : ''}${s.text ? '' : ' · burned in (transcodes)'}`,
        lang,
      })
    }
    return opts
  }

  autoSelectSubtitle () {
    const lang = store.get('subLang', null)
    if (!lang) return
    const opt = this.subOptions().find(o => o.lang === lang && o.kind !== 'burn')
    if (opt) this.selectSub(opt, { reload: false, quiet: true })
  }

  async selectSub (opt, { reload = true, quiet = false } = {}) {
    const prevKind = this.sub.kind
    this.sub = { key: opt.key, kind: opt.kind, index: opt.index, cues: [], cache: new Map(), label: opt.label }
    this.el.subsBtn.classList.toggle('on', opt.kind !== 'off')
    if (!quiet) store.set('subLang', opt.kind === 'off' ? null : opt.lang || null)

    if (opt.kind === 'file') {
      try {
        const vtt = await api(`/api/torrents/${this.hash}/files/${opt.index}/vtt`)
        if (this.sub.key === opt.key) this.sub.cues = parseVtt(vtt)
      } catch (err) {
        toast(`Couldn't load subtitles: ${err.message}`, { type: 'error' })
      }
    }
    // Embedded/burned-in subtitles ride along with the stream, so it has to restart.
    const needsReload = opt.kind === 'embedded' || opt.kind === 'burn' || prevKind === 'embedded' || prevKind === 'burn'
    if (reload && needsReload && this.info) this.load(this.currentTime)
  }

  pollLiveSubs (sid, offset) {
    const poll = async () => {
      if (this.destroyed || this.state.sid !== sid || this.sub.kind !== 'embedded') return
      let done = false
      try {
        const r = await api(`/api/sessions/${sid}/subs`)
        if (this.state.sid !== sid) return
        this.mergeCues(parseVtt(r.vtt, offset))
        done = r.done
      } catch {}
      if (!done) this.liveTimer = setTimeout(poll, 2000)
    }
    this.liveTimer = setTimeout(poll, 800)
  }

  /** Merge live cues; the same line seen from an earlier stream (slightly different offset) is replaced, not duplicated. */
  mergeCues (cues) {
    const cache = this.sub.cache
    for (const c of cues) {
      const list = cache.get(c.text) || []
      const i = list.findIndex(x => Math.abs(x.start - c.start) < 1.5)
      if (i >= 0) list[i] = c
      else list.push(c)
      cache.set(c.text, list)
    }
    this.sub.cues = [...cache.values()].flat().sort((a, b) => a.start - b.start)
  }

  async loadLocalSub (file) {
    if (!file) return
    this.el.subfile.value = ''
    try {
      const vtt = await api(`/api/subtitles/convert?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })
      const key = `local:${file.name}`
      await this.selectSub({ key, kind: 'local', index: null, label: file.name }, { quiet: true })
      this.sub.cues = parseVtt(vtt)
      this.localSub = { key, label: file.name, cues: this.sub.cues }
      toast(`Loaded ${file.name} (${this.sub.cues.length} lines)`)
    } catch (err) {
      toast(`Couldn't read subtitles: ${err.message}`, { type: 'error' })
    }
  }

  cycleSubs () {
    const opts = [{ key: 'off', kind: 'off', label: 'Off' }, ...this.subOptions().filter(o => o.kind !== 'burn')]
    const i = opts.findIndex(o => o.key === this.sub.key)
    const next = opts[(i + 1) % opts.length]
    this.selectSub(next)
    toast(`Subtitles: ${next.label}`, { timeout: 1500 })
  }

  setSubDelay (d) {
    this.subDelay = Math.round(d * 10) / 10
    toast(`Subtitle delay ${this.subDelay > 0 ? '+' : ''}${this.subDelay.toFixed(1)}s`, { timeout: 1200 })
    if (this.menuKind === 'subs') this.renderMenu()
  }

  // ---------- menus ----------

  toggleMenu (kind) {
    if (!this.el.menu.hidden && this.menuKind === kind) return this.closeMenu()
    this.menuKind = kind
    this.renderMenu()
    this.el.menu.hidden = false
  }

  closeMenu () {
    this.el.menu.hidden = true
    this.menuKind = null
  }

  renderMenu () {
    const item = (group, value, label, hint, active) => `
      <button class="m-item ${active ? 'active' : ''}" data-act="menu-item" data-group="${group}" data-value="${esc(value)}">
        <span class="m-check">${active ? icon('check') : ''}</span>
        <span class="m-label">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span>
      </button>`
    let html = ''
    if (this.menuKind === 'subs') {
      html += '<div class="m-title">Subtitles</div>'
      html += item('sub', 'off', 'Off', '', this.sub.key === 'off')
      for (const o of this.subOptions()) html += item('sub', o.key, o.label, o.hint, this.sub.key === o.key)
      if (this.localSub) html += item('sub', this.localSub.key, this.localSub.label, 'From your computer', this.sub.key === this.localSub.key)
      html += item('sub-upload', '1', 'Load from computer…', '.srt .vtt .ass', false)
      html += `
        <div class="m-row"><span>Delay</span>
          <div class="m-stepper"><button data-act="menu-item" data-group="delay" data-value="-0.5">−</button><b>${this.subDelay > 0 ? '+' : ''}${this.subDelay.toFixed(1)}s</b><button data-act="menu-item" data-group="delay" data-value="0.5">+</button></div>
        </div>
        <div class="m-row"><span>Size</span>
          <div class="m-seg">${['s', 'm', 'l', 'xl'].map(s => `<button class="${this.subSize === s ? 'active' : ''}" data-act="menu-item" data-group="size" data-value="${s}">${s.toUpperCase()}</button>`).join('')}</div>
        </div>`
    } else {
      const i = this.info
      if (i?.audio.length > 1) {
        html += '<div class="m-title">Audio</div>'
        for (const a of i.audio) {
          const label = [langName(a.language), a.title].filter(Boolean).join(' · ') || `Track ${a.index + 1}`
          html += item('audio', a.index, label, `${codecName(a.codec)} ${channelName(a.channels)}`, this.state.audio === a.index)
        }
      }
      if (i?.video) {
        html += '<div class="m-title">Quality</div>'
        const transcoding = this.state.preferred === 'transcode' && this.info.mode !== 'transcode'
        for (const q of QUALITIES) {
          const active = q.id === 'auto' ? !transcoding && this.state.quality === 'auto' : transcoding && this.state.quality === q.id
          html += item('quality', q.id, q.label, q.id === 'auto' && this.info.mode === 'transcode' ? 'Transcode (≤1080p)' : q.hint, active)
        }
      }
      html += '<div class="m-title">Speed</div><div class="m-seg m-speeds">'
      html += SPEEDS.map(s => `<button class="${this.video.playbackRate === s ? 'active' : ''}" data-act="menu-item" data-group="speed" data-value="${s}">${s}×</button>`).join('')
      html += '</div>'
      html += `<div class="m-foot">${esc(this.describeMode())}</div>`
    }
    this.el.menu.innerHTML = html
  }

  onMenuItem ({ group, value }) {
    switch (group) {
      case 'sub': {
        if (value === 'off') this.selectSub({ key: 'off', kind: 'off', label: 'Off' })
        else if (this.localSub && value === this.localSub.key) {
          this.selectSub({ key: value, kind: 'local', label: this.localSub.label }, { quiet: true })
          this.sub.cues = this.localSub.cues
        } else {
          const opt = this.subOptions().find(o => o.key === value)
          if (opt) this.selectSub(opt)
        }
        return this.renderMenu()
      }
      case 'sub-upload': return this.el.subfile.click()
      case 'delay': return this.setSubDelay(this.subDelay + Number(value))
      case 'size':
        this.subSize = value
        store.set('subSize', value)
        this.el.subsLayer.className = `subs-layer size-${value}`
        return this.renderMenu()
      case 'audio':
        if (this.state.audio !== Number(value)) {
          this.state.audio = Number(value)
          this.load(this.currentTime)
        }
        return this.renderMenu()
      case 'quality':
        if (value === 'auto') {
          this.state.quality = 'auto'
          this.state.preferred = this.info.mode
        } else {
          this.state.quality = value
          this.state.preferred = 'transcode'
        }
        this.load(this.currentTime)
        return this.renderMenu()
      case 'speed':
        this.video.playbackRate = Number(value)
        return this.renderMenu()
    }
  }
}

