# Playhex

A macOS app for streaming torrents. Paste a magnet link (or drop a `.torrent`
file) and it starts playing within seconds, while it downloads. Files that
can't play natively (MKV, HEVC, AC3/DTS audio…) are repackaged or transcoded on
the fly with ffmpeg.

## How data is handled

- **One torrent per tab, one process per tab.** Every tab runs its own engine
  process with its own in-memory browser session.
- **In memory first.** Torrents up to a quarter of your RAM (16 GB on a 64 GB
  Mac) are held in memory only, so nothing is written to disk. Bigger ones use
  a temporary folder under `$TMPDIR/playhex.noindex/tabs/<tab>`.
- **Closing a tab** stops its engine and deletes everything it downloaded.
- **Quitting** closes every tab, then deletes the app's temporary folder, its
  macOS caches and preferences, and its saved window state once the process
  has exited. If a magnet link or stream URL is still on the clipboard, it is
  cleared.
- No library, history or saved settings. Resume positions and player
  preferences only last until the app quits.
- Leftovers from a crash are removed the next time the app starts.
- Local network discovery (LSD) and router port mapping (UPnP / NAT-PMP) are
  turned off.

Two things the app can't control:

- Peers and trackers see your IP address while a torrent is running.
- macOS records that the app exists and was opened, for example in its Spotlight
  and Siri app lists. It records nothing about what you played.

## Use it

Requirements: **ffmpeg** (`brew install ffmpeg`), needed for MKV/HEVC/AC3 etc.
MP4 and WebM play without it.

Open `dist/mac-arm64/Playhex.app`, or drag it into Applications.

| Shortcut | Action |
| --- | --- |
| ⌘T | New tab |
| ⌘W | Close tab (deletes its data) |
| ⌘O | Open a .torrent file |
| ⌘1–⌘9, ⌘⇧[ / ⌘⇧], ⌃Tab | Switch tabs |
| Space / K | Play / pause |
| ← / → | Seek 5 s |
| J / L | Seek 10 s |
| F | Fullscreen |
| M | Mute |
| C | Cycle subtitles |
| Z / X | Subtitle delay −/+ 0.1 s |
| 0–9 | Jump to 0–90 % |

Paste a magnet link anywhere, or drop a `.torrent` file onto a tab. If the tab
already has a torrent, the new one opens in a new tab.

**Save a copy…** writes a file (or the whole torrent as a .zip) to a place you
pick. That copy is yours and is not deleted.

## Build

Requirements: Node.js 20+.

```bash
npm install
npm start          # run from source
npm run dist       # build dist/mac-arm64/Playhex.app
npm run icon       # re-render build/icon.png
```

`npm run web` runs only the streaming engine as a web page at
http://localhost:7070, without tabs and with one torrent at a time.

### Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `RAM_LIMIT` | 25 % of RAM | Largest torrent (bytes) kept in memory only |
| `PORT` | `7070` (web mode) | Engine port; the app picks a free one per tab |
| `WORK_DIR` | `$TMPDIR/playhex-web.noindex` | Temp folder for torrents too big for RAM |

## Project structure

```
electron/
  main.js            window, tabs, one engine per tab, quit-time cleanup
  tab-preload.cjs    bridge for the tab pages (new tab, close, save)
  shell-preload.cjs  bridge for the tab strip
  shell/             tab strip UI and the "starting" page
server/
  index.js           HTTP API, streaming, startup and shutdown
  torrents.js        WebTorrent: one torrent per engine, RAM or temp folder
  media.js           ffprobe analysis, direct / remux / transcode with ffmpeg
  subtitles.js       SRT/ASS → WebVTT, charset detection
  http.js            range requests, piping torrent files
public/              the player UI (also used by web mode)
scripts/make-icon.mjs
build/icon.png
```

Only stream content you have the rights to.
