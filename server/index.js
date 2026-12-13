import { Readable } from 'node:stream'
import express from 'express'
import { ZipArchive } from 'archiver'
import { config } from './config.js'
import { HttpError, parseRange, pipeFileRange } from './http.js'
import * as torrents from './torrents.js'
import * as media from './media.js'
import { toVtt } from './subtitles.js'

const app = express()
app.disable('x-powered-by')
app.set('etag', false)

// Only answer requests addressed to this machine, so a web page can't reach the engine
// through DNS rebinding.
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i
if (['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
  app.use((req, res, next) => (LOOPBACK_HOST.test(req.headers.host || '') ? next() : res.status(403).end('Forbidden')))
}

// Optional password for other devices on your network. Loopback is always allowed
// (ffmpeg reads files back through this server).
if (config.password) {
  app.use((req, res, next) => {
    const ip = req.socket.remoteAddress || ''
    if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return next()
    const [, b64 = ''] = (req.headers.authorization || '').split(' ')
    const pass = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':')
    if (pass === config.password) return next()
    res.set('WWW-Authenticate', 'Basic realm="StreamItNow"').status(401).end('Password required')
  })
}

app.use(express.json({ limit: '1mb' }))
app.use(express.static(config.publicDir, {
  index: 'index.html',
  extensions: ['html'],
  // Revalidate every time (cheap 304s) so UI updates show up without a hard refresh.
  setHeaders: res => res.setHeader('Cache-Control', 'no-cache'),
}))

const index = req => Number.parseInt(req.params.index, 10)
const internalUrl = (hash, i) => `${config.internalBase}/stream/${hash}/${i}`
const clientCaps = req => ({ hevc: req.query.hevc === '1' })

async function fileInfo (hash, i, file, req) {
  const raw = await media.probe(internalUrl(hash, i), `${hash}:${i}`)
  return media.analyze(raw, file.name, clientCaps(req))
}

// ---------- torrents ----------

app.get('/api/torrents', (req, res) => {
  res.json({ torrents: torrents.listSummaries(), stats: torrents.globalStats(), ffmpeg: media.caps.ffmpeg, test: config.test })
})

app.post('/api/torrents', express.raw({ type: ['application/x-bittorrent', 'application/octet-stream'], limit: '20mb' }), async (req, res) => {
  const input = Buffer.isBuffer(req.body) && req.body.length ? req.body : req.body?.magnet
  const { infoHash } = await torrents.addTorrent(input)
  res.status(201).json({ infoHash })
})

app.get('/api/torrents/:hash', (req, res) => {
  const entry = torrents.getEntry(req.params.hash)
  res.json(req.query.summary ? torrents.summary(entry) : torrents.detail(entry))
})

// Close the torrent and wipe everything it downloaded.
app.delete('/api/torrents/:hash', async (req, res) => {
  torrents.getEntry(req.params.hash)
  media.forget()
  await torrents.closeTorrent()
  res.json({ ok: true })
})

app.post('/api/torrents/:hash/files/:index/keep', async (req, res) => {
  await torrents.getReadyTorrent(req.params.hash)
  torrents.setKeep(req.params.hash, index(req), !!req.body?.keep)
  res.json({ ok: true })
})

app.get('/api/torrents/:hash/files/:index/ranges', async (req, res) => {
  const { torrent, file } = await torrents.getFile(req.params.hash, index(req))
  res.json({ ranges: torrents.downloadedRanges(torrent, file), progress: file.progress })
})

// ---------- media ----------

app.get('/api/torrents/:hash/files/:index/info', async (req, res) => {
  const { hash } = req.params
  const { file } = await torrents.getFile(hash, index(req))
  try {
    res.json(await fileInfo(hash, index(req), file, req))
  } catch (err) {
    throw new HttpError(422, `Could not read this file's media info${err.stderr ? `: ${err.stderr.trim().split('\n').pop()}` : ''}`)
  }
})

app.get('/api/torrents/:hash/files/:index/keyframe', async (req, res) => {
  const { hash } = req.params
  const { file } = await torrents.getFile(hash, index(req))
  const info = await fileInfo(hash, index(req), file, req)
  const t = Math.max(0, Number(req.query.t) || 0)
  res.json({ t: await media.keyframeBefore(internalUrl(hash, index(req)), t, info) })
})

app.get('/play/:hash/:index', async (req, res) => {
  const { hash } = req.params
  const { file } = await torrents.getFile(hash, index(req))
  const info = await fileInfo(hash, index(req), file, req)
  const num = (v, d = null) => (v === undefined || v === '' ? d : Number(v))
  media.startPlayback(res, internalUrl(hash, index(req)), info, {
    start: Math.max(0, num(req.query.start, 0)),
    mode: req.query.mode,
    audio: num(req.query.audio, info.defaultAudio),
    sub: num(req.query.sub),
    burn: num(req.query.burn),
    quality: req.query.q || 'auto',
    sid: req.query.sid ? String(req.query.sid).slice(0, 64) : null,
  })
})

app.get('/api/sessions/:sid/subs', (req, res) => {
  const s = media.getSession(req.params.sid)
  if (!s) throw new HttpError(404, 'No such playback session')
  res.json({ vtt: s.vtt, done: s.done })
})

// ---------- subtitles ----------

async function readWholeFile (file, maxBytes = 20 * 1024 * 1024) {
  if (file.length > maxBytes) throw new HttpError(413, 'Subtitle file is too large')
  const chunks = []
  for await (const chunk of file[Symbol.asyncIterator]()) chunks.push(chunk)
  return Buffer.concat(chunks)
}

app.get('/api/torrents/:hash/files/:index/vtt', async (req, res) => {
  const { file } = await torrents.getFile(req.params.hash, index(req))
  const vtt = await toVtt(await readWholeFile(file), file.name)
  res.type('text/vtt; charset=utf-8').send(vtt)
})

app.post('/api/subtitles/convert', express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Empty subtitle file')
  const vtt = await toVtt(req.body, String(req.query.name || ''))
  res.type('text/vtt; charset=utf-8').send(vtt)
})

// ---------- raw streaming & downloads ----------

async function streamFile (req, res) {
  const { file } = await torrents.getFile(req.params.hash, index(req))
  const size = file.length
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'no-store')
  if (req.query.dl) res.attachment(file.name)
  else res.type(file.type || 'application/octet-stream')

  const range = parseRange(req.headers.range, size)
  if (range === -1) {
    res.setHeader('Content-Range', `bytes */${size}`)
    return res.status(416).end()
  }
  let start = 0
  let end = size - 1
  if (range) {
    ({ start, end } = range)
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.setHeader('Content-Length', String(end - start + 1))
  if (req.method === 'HEAD' || size === 0) return res.end()
  await pipeFileRange(file, res, start, end)
}

app.get('/stream/:hash/:index', streamFile)
app.get('/stream/:hash/:index/:name', streamFile)

app.get('/api/torrents/:hash/zip', async (req, res) => {
  const torrent = await torrents.getReadyTorrent(req.params.hash)
  const archive = new ZipArchive({ store: true })
  res.attachment(`${torrent.name}.zip`)
  archive.on('warning', err => console.warn('[zip]', err.message))
  archive.on('error', err => {
    console.error('[zip]', err.message)
    res.destroy(err)
  })
  res.on('close', () => { if (!res.writableFinished) archive.abort() })
  archive.pipe(res)
  for (const file of torrent.files) {
    // Lazily start each file so pieces are fetched one file at a time.
    const lazy = Readable.from((async function * () { yield * file[Symbol.asyncIterator]() })())
    archive.append(lazy, { name: file.path })
  }
  archive.finalize()
})

// ---------- errors ----------

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }))

app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || 500
  if (status >= 500 && status !== 504) console.error(err)
  if (res.headersSent) return res.destroy()
  res.status(status).json({ error: err.message || 'Something went wrong' })
})

// ---------- start ----------

await torrents.wipeWorkDir()
await media.detectCapabilities()
if (config.restore) await torrents.restorePinned().catch(err => console.error('[restore]', err.message))
const server = app.listen(config.port, config.host, () => {
  const { port } = server.address()
  const h = ['0.0.0.0', '::'].includes(config.host) ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host
  config.internalBase = `http://${h}:${port}`
  // Running as a tab engine inside the desktop app: tell it where to point the tab.
  if (process.parentPort) process.parentPort.postMessage({ type: 'ready', port, caps: media.caps })
  else {
    console.log(`StreamItNow running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${port}`)
    console.log(`Video encoder: ${media.caps.videotoolbox ? 'VideoToolbox (hardware)' : 'libx264 (software)'}`)
    console.log(`Torrents up to ${(config.ramLimit / 2 ** 30).toFixed(1)} GB stay in RAM; bigger ones use ${config.workDir} (deleted on close)`)
  }
})
server.requestTimeout = 0 // streams are long-lived

let shuttingDown = false
async function shutdown () {
  if (shuttingDown) return
  shuttingDown = true
  setTimeout(() => { torrents.wipeWorkDirSync(); process.exit(0) }, 3000).unref()
  media.forget()
  server.close()
  server.closeAllConnections()
  await torrents.closeTorrent().catch(() => {})
  await new Promise(resolve => torrents.client.destroy(() => resolve()))
  torrents.wipeWorkDirSync()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.parentPort?.on('message', async e => {
  const type = e.data?.type
  if (type === 'shutdown') shutdown()
  else if (type === 'pin') torrents.setPinned(true).catch(err => console.error('[pin]', err.message))
  else if (type === 'unpin') torrents.setPinned(false).catch(() => {})
  else if (type === 'persist') {
    // The app is quitting and this tab is pinned: write what it downloaded to the pinned folder first.
    await torrents.persist().catch(err => console.error('[persist]', err.message))
    process.parentPort.postMessage({ type: 'persisted' })
  }
})
// Last resort if something exits the process another way.
process.on('exit', () => torrents.wipeWorkDirSync())
