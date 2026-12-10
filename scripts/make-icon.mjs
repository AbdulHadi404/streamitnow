// Renders build/icon.png (1024×1024, macOS icon grid) from the Playhex logo. Run: npm run icon
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'playhex-icon-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.disableHardwareAcceleration() // GPU tiling leaves faint bands in the gradients

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d1f30"/><stop offset="1" stop-color="#0b0c13"/></linearGradient>
    <linearGradient id="hex" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9a8cff"/><stop offset="1" stop-color="#2fd6c4"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#8b7bff" stop-opacity="0.45"/><stop offset="1" stop-color="#8b7bff" stop-opacity="0"/></radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.16"/><stop offset="1" stop-color="#fff" stop-opacity="0.03"/></linearGradient>
    <clipPath id="clip"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tile)"/>
  <g clip-path="url(#clip)"><circle cx="512" cy="500" r="380" fill="url(#glow)"/></g>
  <rect x="101.5" y="101.5" width="821" height="821" rx="184" fill="none" stroke="url(#rim)" stroke-width="3"/>
  <g transform="translate(512 512) scale(23) translate(-12 -12)">
    <path d="M12 1.8 2.8 7v10L12 22.2l9.2-5.2V7z" fill="url(#hex)"/>
    <path d="M10 8.4v7.2a.6.6 0 0 0 .9.5l6-3.6a.6.6 0 0 0 0-1l-6-3.6a.6.6 0 0 0-.9.5z" fill="#0d0e16"/>
  </g>
</svg>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
  win.webContents.setFrameRate(1)
  await win.loadURL(`data:text/html,${encodeURIComponent(`<html><body style="margin:0;background:transparent"><div style="filter:drop-shadow(0 14px 18px rgba(0,0,0,.45));width:1024px;height:1024px">${svg}</div></body></html>`)}`)
  await new Promise(r => setTimeout(r, 400))
  let img = await win.webContents.capturePage()
  if (img.getSize().width !== 1024) img = img.resize({ width: 1024, height: 1024, quality: 'best' })
  fs.writeFileSync(out, img.toPNG())
  console.log(`wrote ${out} (${img.getSize().width}×${img.getSize().height})`)
  win.destroy()
  fs.rmSync(profile, { recursive: true, force: true })
  app.exit(0)
}).catch(err => {
  console.error(err)
  fs.rmSync(profile, { recursive: true, force: true })
  app.exit(1)
})
