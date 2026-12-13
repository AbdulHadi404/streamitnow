import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import FSChunkStore from 'fs-chunk-store'
import MemoryChunkStore from 'memory-chunk-store'
import parseTorrent, { toMagnetURI } from 'parse-torrent'
import { config } from './config.js'
import { HttpError } from './http.js'

// Extra public trackers help magnet links that ship with few (or no) trackers.
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://tracker.qu.ax:6969/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
]

export const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m2ts', '.mts', '.mpg', '.mpeg', '.ogv', '.3gp', '.divx', '.vob'])
export const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav', '.wma', '.alac', '.ape', '.mka', '.ac3', '.dts'])
export const SUB_EXT = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub', '.smi', '.sami'])
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])
const ARCHIVE_EXT = new Set(['.zip', '.rar', '.7z', '.tar', '.gz'])

export function fileKind (name) {
  const ext = path.extname(name).toLowerCase()
  if (VIDEO_EXT.has(ext)) return 'video'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (SUB_EXT.has(ext)) return 'subtitle'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ARCHIVE_EXT.has(ext)) return 'archive'
  return 'other'
}

export const client = new WebTorrent({
  maxConns: 80,
  lsd: false, // don't announce what you're downloading to everyone on the local network
  natUpnp: false, // don't open ports on the router (those mappings outlive the app)
  natPmp: false,
})
client.on('error', err => console.error('[webtorrent]', err.message))

/**
 * Each engine holds a single torrent: one per tab in the desktop app.
 * { torrent, infoHash, addedAt, name, magnetURI, keep:Set<number>, storage:'memory'|'disk'|null, dir }
 */
let current = null
/** Desktop app: the tab is pinned, so its torrent is kept in config.pinDir across restarts. */
let pinned = false

/** Remove anything left over from a crash. The folder is only created again if a torrent is too big for RAM. */
export async function wipeWorkDir () {
  await fs.rm(config.workDir, { recursive: true, force: true })
}

export function wipeWorkDirSync () {
  try { fss.rmSync(config.workDir, { recursive: true, force: true }) } catch {}
}

async function resolveInput (input) {
  if (Buffer.isBuffer(input)) return input
  const s = String(input || '').trim()
  if (!s) throw new HttpError(400, 'Paste a magnet link, info hash or .torrent URL')
  if (/^https?:\/\//i.test(s)) {
    const r = await fetch(s, { redirect: 'follow' }).catch(err => {
      throw new HttpError(400, `Could not fetch .torrent: ${err.message}`)
    })
    if (!r.ok) throw new HttpError(400, `Could not fetch .torrent (HTTP ${r.status})`)
    return Buffer.from(await r.arrayBuffer())
  }
  return s
}

/**
 * Torrents that fit the RAM budget never touch the disk. Bigger ones go to a throwaway
 * folder that is deleted when the torrent is closed.
 */
function storeFor (entry) {
  return function createStore (chunkLength, opts) {
    if (entry.storage === 'pinned') return new FSChunkStore(chunkLength, opts) // reopened from the pinned folder
    if (opts.length <= config.ramLimit) {
      entry.storage = 'memory'
      return new MemoryChunkStore(chunkLength, { length: opts.length })
    }
    entry.storage = 'disk'
    return new FSChunkStore(chunkLength, opts)
  }
}

export async function addTorrent (input, { restore = false } = {}) {
  const id = await resolveInput(input)
  let parsed
  try {
    parsed = await parseTorrent(id)
  } catch {}
  if (!parsed?.infoHash) throw new HttpError(400, 'That is not a valid magnet link, info hash or .torrent file')

  const infoHash = parsed.infoHash
  if (current?.infoHash === infoHash) return { infoHash }
  await closeTorrent()

  const entry = {
    infoHash,
    addedAt: Date.now(),
    name: parsed.name || null,
    magnetURI: toMagnetURI({ infoHash, name: parsed.name, announce: (parsed.announce || []).slice(0, 10) }),
    keep: new Set(),
    storage: restore ? 'pinned' : null,
    dir: restore ? path.join(config.pinDir, 'data') : path.join(config.workDir, infoHash),
  }
  entry.torrent = client.add(id, {
    path: entry.dir,
    deselect: true, // only download what is actually being streamed / kept
    announce: TRACKERS,
    store: storeFor(entry),
  })
  entry.torrent.on('error', err => console.error(`[torrent ${infoHash.slice(0, 8)}]`, err.message))
  entry.torrent.on('metadata', () => { if (pinned && current === entry) saveMeta(entry).catch(() => {}) })
  current = entry
  if (pinned) await saveMeta(entry)
  return { infoHash }
}

// ---------- pinned tabs (desktop app) ----------

/** Write what's needed to reopen the torrent: the .torrent once known, the magnet link before that. */
async function saveMeta (entry) {
  if (!config.pinDir) return
  await fs.mkdir(config.pinDir, { recursive: true })
  const file = entry.torrent.torrentFile
  if (file) {
    await fs.writeFile(path.join(config.pinDir, 'meta.torrent'), file)
    await fs.rm(path.join(config.pinDir, 'magnet.txt'), { force: true })
  } else {
    await fs.writeFile(path.join(config.pinDir, 'magnet.txt'), entry.magnetURI)
    await fs.rm(path.join(config.pinDir, 'meta.torrent'), { force: true })
  }
}

export async function setPinned (on) {
  pinned = !!on && !!config.pinDir
  if (pinned && current) await saveMeta(current)
}

const storeCall = (store, method, ...args) => new Promise((resolve, reject) => store[method](...args, (err, val) => (err ? reject(err) : resolve(val))))

/**
 * Called before the app quits. Pieces held in memory or in the temporary folder are copied into the
 * pinned folder, where restorePinned() picks them up on the next start.
 */
export async function persist () {
  const entry = current
  if (!pinned || !entry) return
  await saveMeta(entry)
  const t = entry.torrent
  if (entry.storage === 'pinned' || !t.ready) return
  const dir = path.join(config.pinDir, 'data')
  await fs.rm(dir, { recursive: true, force: true })
  t.pause()
  const out = new FSChunkStore(t.pieceLength, {
    path: dir,
    files: t.files.map(f => ({ path: f.path, length: f.length, offset: f.offset })),
    length: t.length,
  })
  try {
    for (let i = 0; i < t.pieces.length; i++) {
      if (!t.bitfield.get(i)) continue
      const buf = await storeCall(t.store, 'get', i, {})
      await storeCall(out, 'put', i, buf)
    }
  } finally {
    await storeCall(out, 'close').catch(() => {})
  }
}

/** Reopen the pinned torrent; WebTorrent checks the kept pieces and only fetches what's missing. */
export async function restorePinned () {
  if (!config.pinDir) return null
  const read = (name, enc) => fs.readFile(path.join(config.pinDir, name), enc).catch(() => null)
  const input = (await read('meta.torrent')) || (await read('magnet.txt', 'utf8'))?.trim()
  if (!input) return null
  pinned = true
  return addTorrent(input, { restore: true })
}

/** Stop the torrent and delete every byte of it: RAM pieces and any files on disk. */
export async function closeTorrent () {
  const entry = current
  if (!entry) return null
  current = null
  await new Promise(resolve => entry.torrent.destroy({ destroyStore: true }, () => resolve()))
  await fs.rm(entry.dir, { recursive: true, force: true })
  return entry.infoHash
}

export function getEntry (hash) {
  if (!current || current.infoHash !== String(hash).toLowerCase()) throw new HttpError(404, 'This torrent was closed')
  return current
}

/** Wait until metadata is available (needed before files can be listed or streamed). */
export async function getReadyTorrent (hash, timeoutMs = 90_000) {
  const { torrent } = getEntry(hash)
  if (torrent.ready) return torrent
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new HttpError(504, 'Still looking for peers to fetch the torrent metadata'))
    }, timeoutMs)
    const onReady = () => { cleanup(); resolve() }
    const onClose = () => { cleanup(); reject(new HttpError(410, 'Torrent was removed')) }
    function cleanup () {
      clearTimeout(timer)
      torrent.off('ready', onReady)
      torrent.off('close', onClose)
    }
    torrent.once('ready', onReady)
    torrent.once('close', onClose)
  })
  return torrent
}

export async function getFile (hash, index) {
  const torrent = await getReadyTorrent(hash)
  const file = torrent.files[Number(index)]
  if (!file) throw new HttpError(404, 'File not found in torrent')
  return { torrent, file }
}

export function setKeep (hash, index, keep) {
  const entry = getEntry(hash)
  const file = entry.torrent.files[index]
  if (!file) throw new HttpError(404, 'File not found in torrent')
  if (keep) {
    entry.keep.add(index)
    file.select()
  } else {
    entry.keep.delete(index)
    file.deselect()
  }
}

/** Downloaded byte ranges of a file, as [startFraction, endFraction] pairs. */
export function downloadedRanges (torrent, file) {
  const ranges = []
  if (!torrent.bitfield || !file.length) return ranges
  const pl = torrent.pieceLength
  const first = Math.floor(file.offset / pl)
  const last = Math.floor((file.offset + file.length - 1) / pl)
  let runStart = null
  const toFrac = byte => Math.min(Math.max((byte - file.offset) / file.length, 0), 1)
  for (let p = first; p <= last + 1; p++) {
    const have = p <= last && torrent.bitfield.get(p)
    if (have && runStart === null) runStart = p
    if (!have && runStart !== null) {
      ranges.push([toFrac(runStart * pl), toFrac(p * pl)])
      runStart = null
    }
  }
  return ranges
}

export function summary (entry) {
  const t = entry.torrent
  return {
    infoHash: t.infoHash || null,
    name: t.name || entry.name || t.infoHash,
    ready: !!t.ready,
    length: t.length || 0,
    downloaded: t.downloaded || 0,
    progress: t.progress || 0,
    downloadSpeed: t.downloadSpeed || 0,
    uploadSpeed: t.uploadSpeed || 0,
    numPeers: t.numPeers || 0,
    fileCount: t.files?.length || 0,
    addedAt: entry.addedAt,
    done: !!t.done,
  }
}

export function detail (entry) {
  const t = entry.torrent
  return {
    ...summary(entry),
    magnetURI: entry.magnetURI,
    storage: entry.storage,
    ramLimit: config.ramLimit,
    files: (t.files || []).map((f, index) => ({
      index,
      name: f.name,
      path: f.path,
      length: f.length,
      downloaded: f.downloaded,
      progress: f.progress,
      kind: fileKind(f.name),
      keep: entry.keep.has(index),
    })),
  }
}

export function listSummaries () {
  return current ? [summary(current)] : []
}

export function globalStats () {
  return {
    downloadSpeed: client.downloadSpeed,
    uploadSpeed: client.uploadSpeed,
    torrents: current ? 1 : 0,
  }
}
