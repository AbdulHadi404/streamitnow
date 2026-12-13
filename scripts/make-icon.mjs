// Renders the app icons from one design: build/icon.png (macOS), the Android launcher PNGs and the
// iOS app icon. Run: npm run icon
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

const PLAY = 'M9.8 8v8a.6.6 0 0 0 .9.52l6.4-4a.6.6 0 0 0 0-1.04l-6.4-4A.6.6 0 0 0 9.8 8z'
const TILE = '<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#998bff"/><stop offset="1" stop-color="#7464f2"/></linearGradient>'
const mark = (size, scale) => `<g transform="translate(${size / 2} ${size / 2}) scale(${scale}) translate(-13.2 -12)"><path d="${PLAY}" fill="#0d0e16"/></g>`

// macOS: tile on the standard icon grid, with a shadow.
const mac = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${TILE}<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.25"/><stop offset="1" stop-color="#fff" stop-opacity="0.05"/></linearGradient></defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tile)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="184" fill="none" stroke="url(#rim)" stroke-width="3"/>
  ${mark(1024, 30)}
</svg>`
// iOS: full square, no transparency (the system rounds the corners).
const ios = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${TILE}</defs><rect width="1024" height="1024" fill="url(#tile)"/>${mark(1024, 36)}
</svg>`
// Android before 8.0 (8.0+ uses the adaptive icon in res/mipmap-anydpi-v26).
const android = size => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 192 192">
  <defs>${TILE}</defs><rect x="8" y="8" width="176" height="176" rx="40" fill="url(#tile)"/>${mark(192, 6.2)}
</svg>`

const jobs = [
  { svg: mac, size: 1024, shadow: true, out: 'build/icon.png' },
  { svg: ios, size: 1024, out: 'mobile/ios/StreamItNow/Assets.xcassets/AppIcon.appiconset/icon-1024.png' },
  ...[['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]].map(([d, size]) => ({
    svg: android(size), size, out: `mobile/android/app/src/main/res/mipmap-${d}/ic_launcher.png`,
  })),
]

// Every icon is drawn at 1024 px in one window and scaled down.
app.whenReady().then(async () => {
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
  fs.rmSync(profile, { recursive: true, force: true })
  app.exit(0)
}).catch(err => {
  console.error(err)
  fs.rmSync(profile, { recursive: true, force: true })
  app.exit(1)
})
