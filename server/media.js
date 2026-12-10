import { execFile, spawn } from 'node:child_process'
import path from 'node:path'

export const caps = { ffmpeg: false, videotoolbox: false }

/** Running ffmpeg processes, so they can all be stopped when the torrent is closed. */
const procs = new Set()

function run (cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr
        reject(err)
      } else resolve(stdout)
    })
  })
}

export async function detectCapabilities () {
  // The desktop app probes once and hands the result to every new tab's engine.
  if (process.env.PEERPLAY_CAPS) {
    try { return Object.assign(caps, JSON.parse(process.env.PEERPLAY_CAPS)) } catch {}
  }
  caps.ffmpeg = await run('ffprobe', ['-version']).then(() => true, () => false)
  if (caps.ffmpeg && process.platform === 'darwin') {
    caps.videotoolbox = await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
      '-t', '0.3', '-c:v', 'h264_videotoolbox', '-b:v', '2M', '-f', 'null', '-',
    ]).then(() => true, () => false)
  }
  return caps
}

// Codecs a desktop browser can decode natively.
const BROWSER_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac'])
const MP4_COPY_AUDIO = new Set(['aac', 'mp3'])
const DIRECT_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.m4a', '.mp3', '.ogg', '.oga', '.opus', '.flac', '.wav', '.aac'])
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer', 'subviewer1', 'sami', 'realtext', 'mpl2', 'pjs', 'vplayer', 'jacosub', 'stl'])

function browserVideo (v, client) {
  if (!v) return true
  const pix = v.pix_fmt || ''
  switch (v.codec_name) {
    case 'h264': return !/(10|12)(le|be)|422|444/.test(pix) // Hi10P etc. won't decode in Chrome
    case 'vp8':
    case 'vp9':
    case 'av1': return true
    case 'hevc': return !!client.hevc
    default: return false
  }
}

function rate (r) {
  if (!r || r === '0/0') return null
  const [n, d] = r.split('/').map(Number)
  return d ? n / d : n || null
}

const probeCache = new Map()

export function probe (url, key) {
  if (!caps.ffmpeg) return Promise.reject(Object.assign(new Error('ffmpeg is not installed'), { stderr: 'ffmpeg is not installed (brew install ffmpeg)' }))
  if (!probeCache.has(key)) {
    const p = run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url], { timeout: 180_000 })
      .then(out => JSON.parse(out))
    probeCache.set(key, p)
    p.catch(() => probeCache.delete(key))
  }
  return probeCache.get(key)
}

/** Turn raw ffprobe output into what the player needs, including the playback plan. */
export function analyze (data, fileName, client = {}) {
  const ext = path.extname(fileName).toLowerCase()
  const fmt = data.format || {}
  const streams = data.streams || []
  const lang = s => (s.tags?.language && s.tags.language !== 'und') ? s.tags.language : null

  const videos = streams.filter(s => s.codec_type === 'video')
  const vRel = videos.findIndex(s => !s.disposition?.attached_pic)
  const v = vRel >= 0 ? videos[vRel] : null

  const audio = streams.filter(s => s.codec_type === 'audio').map((s, index) => ({
    index,
    codec: s.codec_name,
    channels: s.channels || null,
    layout: s.channel_layout || null,
    language: lang(s),
    title: s.tags?.title || null,
    default: !!s.disposition?.default,
  }))
  let defaultAudio = audio.findIndex(a => a.default)
  if (defaultAudio < 0) defaultAudio = audio.length ? 0 : -1

  const subtitles = streams.filter(s => s.codec_type === 'subtitle').map((s, index) => ({
    index,
    codec: s.codec_name,
    language: lang(s),
    title: s.tags?.title || null,
    default: !!s.disposition?.default,
    forced: !!s.disposition?.forced,
    text: TEXT_SUBS.has(s.codec_name),
  }))

  const video = v
    ? {
        index: vRel,
        codec: v.codec_name,
        profile: v.profile || null,
        pixFmt: v.pix_fmt || null,
        width: v.width,
        height: v.height,
        fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
        hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer),
      }
    : null

  const videoOk = browserVideo(v, client)
  const audioOk = defaultAudio < 0 || BROWSER_AUDIO.has(audio[defaultAudio].codec)
  let mode = 'transcode'
  if (videoOk && audioOk && DIRECT_EXT.has(ext)) mode = 'direct'
  else if (videoOk) mode = 'remux'

  return {
    duration: parseFloat(fmt.duration) || parseFloat(v?.duration) || null,
    startTime: parseFloat(fmt.start_time) || 0,
    container: fmt.format_name || null,
    bitrate: Number(fmt.bit_rate) || null,
    video,
    audio,
    defaultAudio,
    subtitles,
    mode,
    encoder: caps.videotoolbox ? 'h264_videotoolbox' : 'libx264',
  }
}

/**
 * With stream copy, ffmpeg can only start on a keyframe. Find the keyframe at or
 * before `t` so the player knows exactly where the remuxed stream begins.
 */
export async function keyframeBefore (url, t, info) {
  if (!info.video || t <= 0) return Math.max(0, t)
  const target = t + info.startTime
  try {
    const out = await run('ffprobe', [
      '-v', 'error', '-select_streams', `v:${info.video.index}`,
      '-read_intervals', `${target.toFixed(3)}%+1`,
      '-show_entries', 'packet=pts_time,dts_time,flags', '-of', 'json', url,
    ], { timeout: 90_000 })
    const packets = JSON.parse(out).packets || []
    const k = packets.find(p => p.flags?.includes('K')) || packets[0]
    const ts = parseFloat(k?.pts_time ?? k?.dts_time)
    if (Number.isFinite(ts)) return Math.max(0, ts - info.startTime)
  } catch (err) {
    console.warn('[keyframe]', err.message)
  }
  return t
}

function videoBitrate (height, fps) {
  const base = height >= 2000 ? 18e6 : height >= 1400 ? 11e6 : height >= 1000 ? 7e6 : height >= 700 ? 4e6 : 2e6
  return Math.round(base * (fps && fps > 40 ? 1.4 : 1))
}

/**
 * ffmpeg arguments for a playback stream (fragmented MP4 on stdout).
 * Optional: text subtitle track mirrored as WebVTT on fd 3 for instant subtitles.
 */
export function buildPlayArgs (url, info, opts) {
  const { start = 0, audio = info.defaultAudio, sub = null, burn = null, quality = 'auto' } = opts
  let mode = opts.mode === 'transcode' ? 'transcode' : 'remux'
  if (burn != null) mode = 'transcode'

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  if (mode === 'transcode' && caps.videotoolbox) args.push('-hwaccel', 'videotoolbox')
  // Copied video starts on a keyframe anyway. Accurate seek would also trim the
  // re-encoded audio, and with mixed copy/encode that leaves audio on the source
  // timeline (a ~10s jump in Chrome's clock), so keep both streams on the keyframe.
  if (mode === 'remux') args.push('-noaccurate_seek')
  // In remux mode `start` is an exact keyframe. ffmpeg subtracts ~0.13s from -ss
  // for B-frame video in containers that can't seek by PTS (e.g. MKV), which
  // would land on the *previous* keyframe, so aim slightly past it.
  if (start > 0) args.push('-ss', (mode === 'remux' ? start + 0.2 : start).toFixed(3))
  args.push('-i', url)

  const v = info.video
  if (v) {
    if (mode === 'remux') {
      args.push('-map', `0:v:${v.index}`, '-c:v', 'copy')
      if (v.codec === 'hevc') args.push('-tag:v', 'hvc1')
    } else {
      const srcH = v.height || 1080
      let h = srcH
      if (quality === 'auto') h = Math.min(srcH, 1080)
      else if (quality !== 'original') h = Math.min(srcH, Number(quality) || 1080)
      h -= h % 2
      const scale = h < srcH ? `scale=-2:${h},` : ''
      const chain = `${scale}format=yuv420p`
      if (burn != null) {
        args.push('-filter_complex', `[0:v:${v.index}][0:s:${burn}]overlay=eof_action=pass,${chain}[vout]`, '-map', '[vout]')
      } else {
        args.push('-map', `0:v:${v.index}`, '-vf', chain)
      }
      const br = videoBitrate(h, v.fps)
      const gop = String(Math.round((v.fps || 24) * 2))
      if (caps.videotoolbox) {
        args.push('-c:v', 'h264_videotoolbox', '-prio_speed', '1', '-profile:v', 'high',
          '-b:v', String(br), '-maxrate', String(Math.round(br * 1.5)), '-bufsize', String(br * 2), '-g', gop)
      } else {
        args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-profile:v', 'high',
          '-maxrate', String(br), '-bufsize', String(br * 2), '-g', gop)
      }
    }
  }

  const a = audio >= 0 ? info.audio[audio] : null
  if (a) {
    args.push('-map', `0:a:${a.index}`)
    if (MP4_COPY_AUDIO.has(a.codec)) args.push('-c:a', 'copy')
    else args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k')
  }

  args.push(
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-max_muxing_queue_size', '4096',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4', 'pipe:1',
  )

  if (sub != null && info.subtitles[sub]?.text) {
    args.push('-map', `0:s:${sub}`, '-c:s', 'webvtt', '-flush_packets', '1', '-f', 'webvtt', 'pipe:3')
  }
  return { args, mode }
}

/** Drop cached media info and stop every ffmpeg process (used when a torrent is closed). */
export function forget () {
  probeCache.clear()
  sessions.clear()
  for (const p of procs) p.kill('SIGKILL')
  procs.clear()
}

/** sid -> { vtt, done, startedAt } ; keeps live-extracted subtitles for the player to poll. */
const sessions = new Map()

export function getSession (sid) {
  return sessions.get(sid) || null
}

setInterval(() => {
  const cutoff = Date.now() - 30 * 60_000
  for (const [sid, s] of sessions) if (s.done && s.endedAt < cutoff) sessions.delete(sid)
}, 60_000).unref()

/** Spawn ffmpeg and pipe its output to the response; kill it when the player goes away. */
export function startPlayback (res, url, info, opts) {
  const { args, mode } = buildPlayArgs(url, info, opts)
  const wantsSubs = args.includes('pipe:3')
  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe', wantsSubs ? 'pipe' : 'ignore'] })
  procs.add(proc)

  const session = { vtt: '', done: false, endedAt: 0 }
  if (opts.sid) sessions.set(opts.sid, session)
  if (wantsSubs) proc.stdio[3].on('data', d => { session.vtt += d.toString('utf8') })

  let stderr = ''
  proc.stderr.on('data', d => { stderr = (stderr + d).slice(-4000) })

  let killed = false
  res.on('close', () => {
    if (proc.exitCode === null) {
      killed = true
      proc.kill('SIGKILL')
    }
  })
  proc.on('error', err => {
    console.error('[ffmpeg] failed to start:', err.message)
    if (!res.headersSent) res.status(500).end('ffmpeg failed to start')
  })
  proc.on('close', code => {
    procs.delete(proc)
    session.done = true
    session.endedAt = Date.now()
    if (code && !killed) console.error(`[ffmpeg ${mode}] exited ${code}: ${stderr.trim()}`)
    if (!res.writableEnded) res.end()
  })

  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-store',
    'X-Playback-Mode': mode,
  })
  proc.stdout.pipe(res)
}
