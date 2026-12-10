import { spawn } from 'node:child_process'
import path from 'node:path'
import jschardet from 'jschardet'

/** Decode subtitle bytes to a string, guessing the charset when it isn't UTF-8. */
export function decodeText (buf) {
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.subarray(3).toString('utf8')
  if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf.subarray(2))
  if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {}
  const guess = jschardet.detect(buf.subarray(0, 128 * 1024).toString('binary'))
  try {
    return new TextDecoder(guess?.encoding || 'windows-1252').decode(buf)
  } catch {
    return new TextDecoder('windows-1252').decode(buf)
  }
}

function srtToVtt (text) {
  const body = text
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/g, (_, hms, ms) => `${hms.padStart(8, '0')}.${ms.padEnd(3, '0')}`)
  return `WEBVTT\n\n${body}\n`
}

function assTime (t) {
  const m = /(\d+):(\d{2}):(\d{2})[.:](\d{1,3})/.exec(t.trim())
  if (!m) return null
  const cs = m[4].length === 2 ? `${m[4]}0` : m[4].padEnd(3, '0')
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}.${cs}`
}

function assToVtt (text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let inEvents = false
  let format = null
  const cues = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^\[.*\]$/.test(trimmed)) {
      inEvents = trimmed.toLowerCase() === '[events]'
      continue
    }
    if (!inEvents) continue
    if (/^format:/i.test(trimmed)) {
      format = trimmed.slice(7).split(',').map(s => s.trim().toLowerCase())
      continue
    }
    if (!/^dialogue:/i.test(trimmed) || !format) continue
    const parts = trimmed.slice(9).split(',')
    const fields = parts.slice(0, format.length - 1).concat(parts.slice(format.length - 1).join(','))
    const get = name => fields[format.indexOf(name)] ?? ''
    const start = assTime(get('start'))
    const end = assTime(get('end'))
    if (!start || !end) continue
    const body = get('text')
      .replace(/\{[^}]*\}/g, '') // override tags like {\an8}
      .replace(/\\N/gi, '\n')
      .replace(/\\h/g, ' ')
      .trim()
    if (body) cues.push({ start, end, body })
  }
  cues.sort((a, b) => (a.start < b.start ? -1 : 1))
  return `WEBVTT\n\n${cues.map(c => `${c.start} --> ${c.end}\n${c.body}`).join('\n\n')}\n`
}

function ffmpegToVtt (text) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 'webvtt', 'pipe:1'])
    let out = ''
    let err = ''
    proc.stdout.on('data', d => { out += d })
    proc.stderr.on('data', d => { err += d })
    proc.on('error', reject)
    proc.on('close', code => (code === 0 ? resolve(out) : reject(new Error(err.trim() || 'Unsupported subtitle format'))))
    proc.stdin.end(Buffer.from(text, 'utf8'))
  })
}

/** Convert a subtitle file (any common format/charset) into WebVTT text. */
export async function toVtt (buf, fileName = '') {
  const text = decodeText(buf)
  const ext = path.extname(fileName).toLowerCase()
  if (ext === '.vtt' || /^WEBVTT/.test(text.trimStart())) return text.replace(/\r\n?/g, '\n')
  if (ext === '.srt' || /^\d+\s*\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d+\s*-->/.test(text.trimStart().replace(/\r/g, ''))) return srtToVtt(text)
  if (ext === '.ass' || ext === '.ssa' || /\[Script Info\]/i.test(text)) return assToVtt(text)
  return ffmpegToVtt(text)
}
