import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Apps started from Finder get a minimal PATH; ffmpeg usually lives in Homebrew's bin folder.
if (process.platform === 'darwin') {
  process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean))].join(':')
}

const host = process.env.HOST || '127.0.0.1'

export const config = {
  root,
  host,
  // 0 picks a free port (the desktop app runs one engine per tab).
  port: process.env.PORT !== undefined ? Number(process.env.PORT) : 7070,
  password: process.env.PASSWORD || '',
  // Throwaway folder for torrents too big to keep in RAM. Wiped on close, on exit and on the next start.
  // A ".noindex" suffix keeps Spotlight out of it.
  workDir: path.resolve(process.env.WORK_DIR || path.join(os.tmpdir(), 'streamitnow-web.noindex')),
  // Desktop app only: where this tab's torrent and downloaded pieces are kept while the tab is pinned.
  pinDir: process.env.PIN_DIR ? path.resolve(process.env.PIN_DIR) : '',
  // Development only: show the sample videos on the home screen.
  test: process.env.STREAMITNOW_TEST === '1',
  // Reopen the pinned torrent kept in pinDir (the app was restarted).
  restore: process.env.RESTORE === '1',
  // Torrents up to this size are held in RAM only, so nothing is written to disk at all.
  ramLimit: Number(process.env.RAM_LIMIT) || Math.floor(os.totalmem() * 0.25),
  publicDir: path.join(root, 'public'),
  internalBase: '', // set once the server is listening
}
