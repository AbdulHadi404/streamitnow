// Draws the app icons from one design: build/icon.png (macOS), build/icon-tile.png (Windows),
// build/linux-icons (the sizes Linux icon themes look up) and the window icon, the iOS app icon, the Android launcher icons (PNGs before
// Android 8, the adaptive icon's layers after) and public/favicon.svg.
// The mark is torrent pieces streaming into a play button. Run: npm run icon
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'streamitnow-icon-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.disableHardwareAcceleration() // GPU tiling leaves faint bands in the gradients
// Chromium may still be writing to the profile when we finish, so retry the removal.
const cleanUp = () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) } catch {} }

const ACCENT = '#ff7a1a'
const MARK_GRADIENT = '<linearGradient id="mark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9447"/><stop offset="1" stop-color="#ff6a14"/></linearGradient>'
const TILE_GRADIENT = '<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2b2d"/><stop offset="1" stop-color="#141415"/></linearGradient>'
const RIM_GRADIENT = '<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.16"/><stop offset="1" stop-color="#fff" stop-opacity="0.04"/></linearGradient>'

// ---------- the mark, drawn in a 100×100 box ----------

const num = n => +n.toFixed(2)

/** A closed path through the points with each corner rounded by up to r. */
function rounded (pts, r) {
  let d = ''
  pts.forEach((c, i) => {
    const p = pts[(i - 1 + pts.length) % pts.length]
    const q = pts[(i + 1) % pts.length]
    const l1 = Math.hypot(c[0] - p[0], c[1] - p[1])
    const l2 = Math.hypot(q[0] - c[0], q[1] - c[1])
    const k = Math.min(r, l1 / 2, l2 / 2)
    const a = [c[0] + (p[0] - c[0]) * k / l1, c[1] + (p[1] - c[1]) * k / l1]
    const b = [c[0] + (q[0] - c[0]) * k / l2, c[1] + (q[1] - c[1]) * k / l2]
    d += `${i ? 'L' : 'M'}${num(a[0])} ${num(a[1])}Q${num(c[0])} ${num(c[1])} ${num(b[0])} ${num(b[1])}`
  })
  return d + 'Z'
}

/**
 * The mark as one path. `small` drops the smallest piece (for 16–32 px). `to` maps a point of the
 * 100×100 box to the output, so the numbers can go straight into an Android vector.
 */
function markPath ({ small = false, to = (x, y) => [x, y] } = {}) {
  const scale = to(1, 0)[0] - to(0, 0)[0]
  const shape = (pts, r) => rounded(pts.map(([x, y]) => to(x, y)), r * scale)
  const piece = (cx, cy, s, r) => shape([[cx - s / 2, cy - s / 2], [cx + s / 2, cy - s / 2], [cx + s / 2, cy + s / 2], [cx - s / 2, cy + s / 2]], r)
  const parts = [
    shape([[44, 27], [84, 50], [44, 73]], 4), // play
    piece(36, 37, 7, 1.5), piece(36, 50, 7, 1.5), piece(36, 63, 7, 1.5),
    piece(26.5, 43.5, 5.5, 1.3), piece(26.5, 56.5, 5.5, 1.3),
  ]
  if (!small) parts.push(piece(18.5, 50, 4, 1))
  return parts.join('')
}

/** Maps the 100×100 box onto a square at (x0, y0), the mark taking `scale` of it and centred. */
function place (x0, y0, size, scale, small = false) {
  const s = size * scale / 100
  const cx = small ? 53.9 : 50.25 // middle of the mark, without and with the smallest piece
  return (x, y) => [x0 + size / 2 + (x - cx) * s, y0 + size / 2 + (y - 50) * s]
}

// ---------- icons ----------

// macOS: tile on the standard icon grid (824 px in 1024), with a shadow.
const mac = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${TILE_GRADIENT}${RIM_GRADIENT}${MARK_GRADIENT}</defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tile)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="183.5" fill="none" stroke="url(#rim)" stroke-width="3"/>
  <path d="${markPath({ to: place(100, 100, 824, 0.94) })}" fill="url(#mark)"/>
</svg>`
// iOS: full square, no transparency (the system rounds the corners).
const ios = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${TILE_GRADIENT}${MARK_GRADIENT}</defs>
  <rect width="1024" height="1024" fill="url(#tile)"/>
  <path d="${markPath({ to: place(0, 0, 1024, 0.94) })}" fill="url(#mark)"/>
</svg>`
// Windows and Linux: the tile filling the square, without the macOS grid margin and shadow.
// `small` (16–32 px) drops the smallest piece, as in the favicon.
const tile = (small = false) => `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${TILE_GRADIENT}${RIM_GRADIENT}${MARK_GRADIENT}</defs>
  <rect x="16" y="16" width="992" height="992" rx="212" fill="url(#tile)"/>
  <rect x="18" y="18" width="988" height="988" rx="210" fill="none" stroke="url(#rim)" stroke-width="4"/>
  <path d="${markPath({ small, to: place(16, 16, 992, small ? 0.9 : 0.94, small) })}" fill="url(#mark)"/>
</svg>`
// Android before 8.0 (8.0+ uses the adaptive icon in res/mipmap-anydpi-v26).
const android = size => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 192 192">
  <defs>${TILE_GRADIENT}${RIM_GRADIENT}${MARK_GRADIENT}</defs>
  <rect x="8" y="8" width="176" height="176" rx="40" fill="url(#tile)"/>
  <rect x="8.5" y="8.5" width="175" height="175" rx="39.5" fill="none" stroke="url(#rim)" stroke-width="1"/>
  <path d="${markPath({ to: place(8, 8, 176, 0.94) })}" fill="url(#mark)"/>
</svg>`

const jobs = [
  { svg: mac, size: 1024, shadow: true, out: 'build/icon.png' },
  { svg: tile(), size: 1024, out: 'build/icon-tile.png' },
  { svg: tile(), size: 256, out: 'electron/window-icon.png' },
  ...[16, 24, 32, 48, 64, 128, 256, 512].map(size => ({ svg: tile(size <= 32), size, out: `build/linux-icons/${size}x${size}.png` })),
  { svg: ios, size: 1024, out: 'mobile/ios/StreamItNow/Assets.xcassets/AppIcon.appiconset/icon-1024.png' },
  ...[['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]].map(([d, size]) => ({
    svg: android(size), size, out: `mobile/android/app/src/main/res/mipmap-${d}/ic_launcher.png`,
  })),
]

// Text files: the browser tab icon and the adaptive icon's layers (108 dp, the middle 72 dp visible).
const texts = {
  'public/favicon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#1c1c1e"/>
  <path d="${markPath({ small: true, to: place(0, 0, 32, 0.9, true) })}" fill="${ACCENT}"/>
</svg>
`,
  'mobile/android/app/src/main/res/drawable/ic_launcher_fg.xml': `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/make-icon.mjs -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="${ACCENT.toUpperCase()}" android:pathData="${markPath({ to: place(18, 18, 72, 0.9) })}" />
</vector>
`,
  'mobile/android/app/src/main/res/drawable/ic_launcher_bg.xml': `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/make-icon.mjs -->
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient android:angle="270" android:startColor="#2B2B2D" android:endColor="#141415" />
</shape>
`,
}

// Every PNG is drawn at 1024 px in one window and scaled down.
app.whenReady().then(async () => {
  for (const [file, text] of Object.entries(texts)) {
    fs.writeFileSync(path.join(root, file), text)
    console.log(`wrote ${file}`)
  }
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
  win.webContents.setFrameRate(1)
  for (const job of jobs) {
    const style = job.shadow ? 'filter:drop-shadow(0 14px 18px rgba(0,0,0,.45));' : ''
    const svg = job.svg.replace(/width="\d+" height="\d+"/, 'width="1024" height="1024"')
    await win.loadURL(`data:text/html,${encodeURIComponent(`<html><body style="margin:0;background:transparent"><div style="${style}width:1024px;height:1024px">${svg}</div></body></html>`)}`)
    await new Promise(r => setTimeout(r, 400))
    let img = await win.webContents.capturePage()
    if (img.getSize().width !== job.size) img = img.resize({ width: job.size, height: job.size, quality: 'best' })
    const out = path.join(root, job.out)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, img.toPNG())
    console.log(`wrote ${job.out} (${img.getSize().width}×${img.getSize().height})`)
  }
  win.destroy()
  cleanUp()
  app.exit(0)
}).catch(err => {
  console.error(err)
  cleanUp()
  app.exit(1)
})
