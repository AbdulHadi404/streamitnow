// Minimal WebVTT parsing + safe rendering. Subtitles are drawn in our own overlay
// (not <track>) so timing stays correct when the server restarts a transcode at an offset.

const TS = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/

function parseTs (s) {
  const m = TS.exec(s)
  if (!m) return null
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}

export function parseVtt (text, offset = 0) {
  const cues = []
  for (const block of String(text).replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const i = lines.findIndex(l => l.includes('-->'))
    if (i < 0) continue
    const [a, b] = lines[i].split('-->')
    const start = parseTs(a)
    const end = parseTs(b)
    if (start == null || end == null) continue
    const body = lines.slice(i + 1).join('\n').trim()
    if (body) cues.push({ start: start + offset, end: end + offset, text: body })
  }
  return cues.sort((x, y) => x.start - y.start)
}

/** Escape everything, then re-allow simple <i>, <b>, <u> styling. */
export function cueHtml (text) {
  let s = text
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  s = s.replace(/&lt;(\/?)(i|b|u)&gt;/gi, '<$1$2>')
  s = s.replace(/&lt;\/?[a-z][^&]*?&gt;/gi, '')
  return s.split('\n').map(l => l.trim()).filter(Boolean).join('<br>')
}

/** Active cues at time t (cues sorted by start). */
export function activeCues (cues, t) {
  const out = []
  // binary search for the last cue starting <= t, then walk back over overlaps
  let lo = 0
  let hi = cues.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= t) { idx = mid; lo = mid + 1 } else hi = mid - 1
  }
  for (let i = idx; i >= 0 && i > idx - 20; i--) {
    if (cues[i].end > t) out.unshift(cues[i])
  }
  return out
}
