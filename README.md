<p align="center">
  <img src="docs/banner.png" alt="StreamItNow" width="100%">
</p>

<p align="center">
  <b>Stream torrents in tabs while they download, on macOS, Windows, Linux, Android and iOS.</b><br>
  Closing a tab deletes what it downloaded. Pinned tabs are kept until you unpin them.
</p>

<p align="center">
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/AbdulHadi404/streamitnow?style=flat-square&color=FF7A1A"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/AbdulHadi404/streamitnow/total?style=flat-square&color=FF7A1A"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-FF7A1A?style=flat-square"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/AbdulHadi404/streamitnow?style=flat-square&color=F7B53B"></a>
</p>

---

## ⬇️ Download

<p align="center">
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-mac-arm64.dmg"><img alt="Download for macOS (Apple Silicon)" src="https://img.shields.io/badge/macOS-Apple%20Silicon-111111?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-windows-x64.exe"><img alt="Download for Windows" src="https://img.shields.io/badge/Windows-x64-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-linux-x86_64.AppImage"><img alt="Download for Linux (AppImage)" src="https://img.shields.io/badge/Linux-AppImage-E95420?style=for-the-badge&logo=linux&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-android.apk"><img alt="Download for Android" src="https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-ios-unsigned.ipa"><img alt="Download for iOS" src="https://img.shields.io/badge/iOS-IPA-555555?style=for-the-badge&logo=apple&logoColor=white"></a>
</p>

| Platform | File | Notes |
| --- | --- | --- |
| **macOS** 13+ (M1 and later) | [`StreamItNow-mac-arm64.dmg`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-mac-arm64.dmg) | Drag to Applications. Install [ffmpeg](https://ffmpeg.org) (`brew install ffmpeg`) to play MKV, HEVC, AC3 and DTS |
| **Windows** 10 / 11 (64-bit) | [`StreamItNow-windows-x64.exe`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-windows-x64.exe) | Run the installer. Install ffmpeg (`winget install ffmpeg`) to play MKV, HEVC, AC3 and DTS |
| **Linux** x86_64 | [`StreamItNow-linux-x86_64.AppImage`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-linux-x86_64.AppImage) or [`StreamItNow-linux-amd64.deb`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-linux-amd64.deb) | AppImage: make it executable and run it. Debian / Ubuntu: `sudo apt install ./StreamItNow-linux-amd64.deb`. Install ffmpeg (`sudo apt install ffmpeg`) to play MKV, HEVC, AC3 and DTS |
| **Linux** arm64 | [`StreamItNow-linux-arm64.AppImage`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-linux-arm64.AppImage) or [`StreamItNow-linux-arm64.deb`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-linux-arm64.deb) | Same as x86_64 |
| **Android** 7.0+ (64-bit) | [`StreamItNow-android.apk`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-android.apk) | Open the file on your phone and allow installing from your browser or file manager |
| **iPhone / iPad**, iOS 15+ | [`StreamItNow-ios-unsigned.ipa`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-ios-unsigned.ipa) | Not signed. Install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io) and your Apple ID, or build it with Xcode (see below) |

> **First launch:** the apps aren't signed with paid certificates.
> **macOS:** open it once, then *System Settings → Privacy & Security → Open Anyway*
> (or run `xattr -dr com.apple.quarantine /Applications/StreamItNow.app`).
> **Windows:** if SmartScreen says it protected your PC, click *More info → Run anyway*.
> **iOS:** with a free Apple ID, apps you install yourself have to be refreshed every 7 days (AltStore does this for you).

---

## What it does

- **Plays while it downloads.** Paste a magnet link or open a `.torrent` file and press Play. Only the parts you
  watch are downloaded.
- **One torrent per tab.** Open as many tabs as you like. On the desktop each tab runs in its own process, so one
  torrent can't crash another.
- **Closing a tab deletes its data.** Everything the tab downloaded is removed when you close it or quit the app.
- **Pinned tabs stay.** Pin a tab and it reopens after you quit, with what it downloaded and where you stopped
  watching. Unpin it or close it and its data is deleted.
- **Subtitles.** Subtitle files in the torrent and subtitle tracks inside the video show up in the player's
  subtitle menu.
- **Plays most formats.** The phone apps play through VLC (MKV, HEVC, AC3, DTS and so on). The desktop app plays MP4
  and WebM directly and converts other formats with ffmpeg as it plays.
- **Save a copy.** Save a file or the whole torrent to a folder you pick. Saved copies are yours and are never deleted.

<p align="center">
  <img src="docs/desktop.png" alt="StreamItNow on macOS playing a video, with a pinned tab" width="90%">
</p>

<p align="center">
  <img src="docs/phones.png" alt="StreamItNow on iPhone: a torrent's files, the tab list and the player" width="90%">
</p>

## How to use it

1. **Open** a torrent: paste a magnet link, info hash or `.torrent` URL, or pick a `.torrent` file.
   Magnet links you click in a browser and `.torrent` files you open from Finder, Explorer or other apps go to
   StreamItNow too, and a link to a torrent that is already open switches to its tab. If another torrent app gets
   them, turn on *Default Torrent App*: in the *StreamItNow* menu on the Mac, in the *File* menu on Windows and
   Linux (press Alt to show the menu bar). On Windows and with the AppImage, do this once for magnet links to work.
2. **Play** the main video, or any file from the list.
3. **Pin** the tab to keep it. On the desktop, right-click the tab or use *File → Pin Tab*. On the phone, open the tab
   list (the number at the top right) and tap *Pin*.
4. **Close** the tab when you're done. What it downloaded is deleted.

## What is kept and what is deleted

| | Kept | Deleted |
| --- | --- | --- |
| Tab you close | Nothing | The torrent, the downloaded pieces, the play position |
| Unpinned tabs when you quit | Nothing | Everything, including caches and the window state |
| Pinned tabs | The torrent, the downloaded pieces, the open page and play positions | All of it when you unpin or close the tab |
| Files you save with *Save a copy* | The copy | Nothing |

- **Desktop:** torrents up to a quarter of your RAM are kept in memory only and never written to disk. Bigger ones
  use a temporary folder. Pinned tabs live in `Pinned.noindex` inside `~/Library/Application Support/StreamItNow`
  (macOS), `%LOCALAPPDATA%\StreamItNow` (Windows) or `~/.local/share/StreamItNow` (Linux). With no pinned tabs,
  that folder is removed too. Uninstalling on Windows removes the pinned tabs.
- **Phone:** downloads go to the app's private storage. If the app is killed, leftovers of unpinned tabs are deleted
  the next time it starts. Backups skip this storage.
- The apps don't announce torrents on your local network and don't open ports on your router (UPnP / NAT-PMP).
- Peers and trackers can see your IP address while a torrent is running, as with any torrent app.

## How it works

The desktop app and the phone apps use the same pages for the home screen, the file list and (on the desktop) the
player.

- **Desktop (macOS, Windows, Linux):** [Electron](https://www.electronjs.org/). Each tab runs its own engine process with
  [WebTorrent](https://webtorrent.io) and a small HTTP server that streams files to the page. ffmpeg remuxes or
  transcodes formats the browser can't play.
- **Android and iOS:** one engine written in Go with [anacrolix/torrent](https://github.com/anacrolix/torrent),
  built with gomobile. It serves the pages and streams on `127.0.0.1` inside the app. Videos play in a native
  player built on [libVLC](https://www.videolan.org/vlc/libvlc.html) (Android) and
  [MobileVLCKit](https://code.videolan.org/videolan/VLCKit) (iOS).

<details>
<summary><b>Desktop keyboard shortcuts</b></summary>

| macOS | Windows / Linux | Action |
| --- | --- | --- |
| ⌘T | Ctrl+T | New tab |
| ⌘W | Ctrl+W | Close tab (deletes its data) |
| ⌘O | Ctrl+O | Open a .torrent file |
| ⌘1–⌘9, ⌘⇧[ / ⌘⇧], ⌃Tab | Ctrl+1–Ctrl+9, Ctrl+PageUp / Ctrl+PageDown, Ctrl+Tab | Switch tabs |
| ⌘Q | Ctrl+Q | Quit |

In the player:

| Key | Action |
| --- | --- |
| Space / K | Play / pause |
| ← / → | Seek 5 s |
| J / L | Seek 10 s |
| F | Fullscreen |
| M | Mute |
| C | Cycle subtitles |
| Z / X | Subtitle delay −/+ 0.1 s |
| 0–9 | Jump to 0–90 % |

Paste a magnet link anywhere in the window, or drop a `.torrent` file onto a tab.
</details>

## FAQ

<details>
<summary><b>A video won't play on the desktop.</b></summary>

MP4 and WebM files play directly. Other formats (MKV, AVI, AC3 or DTS audio) need ffmpeg: `brew install ffmpeg`
on macOS, `winget install ffmpeg` on Windows (then restart StreamItNow), `sudo apt install ffmpeg` on Debian and
Ubuntu. Then reopen the tab.
</details>

<details>
<summary><b>Clicking a magnet link in the browser doesn't open StreamItNow.</b></summary>

Chrome, Edge and Brave ask before opening an app: tick *Always allow* and click *Open StreamItNow*, and that site
won't ask again. Safari asks every time. If nothing or another app opens instead, turn on *Default Torrent App*
(*StreamItNow* menu on the Mac, *File* menu on Windows and Linux), or pick StreamItNow when Android asks which app
to use.
</details>

<details>
<summary><b>Why is the iOS app not on the App Store?</b></summary>

Apple doesn't allow torrent apps on the App Store. Install the IPA with AltStore or Sideloadly, or build it yourself
with Xcode and a free Apple ID.
</details>

<details>
<summary><b>Android says the app can't be installed over the old one.</b></summary>

Updates must be signed with the same key as the version you have. If you built your own APK before, uninstall it
first. Uninstalling also removes pinned tabs.
</details>

## Build from source

Desktop (needs Node.js 20+):

```bash
git clone https://github.com/AbdulHadi404/streamitnow.git
cd streamitnow
npm install
npm start              # run from source (shows sample videos on the home screen)
npm run dist           # dist/StreamItNow-mac-arm64.dmg
npm run dist:win       # dist/StreamItNow-windows-x64.exe
npm run dist:linux     # dist/StreamItNow-linux-*.AppImage and .deb (x86_64 and arm64)
```

The Windows and Linux packages can be built on a Mac. Their native WebRTC library is downloaded for the target
system while packaging (`scripts/after-pack.cjs`).

Phones (needs Go, plus the Android SDK and NDK with JDK 21, or Xcode with XcodeGen and CocoaPods):

```bash
brew install go xcodegen cocoapods
mobile/scripts/build-android.sh   # dist/StreamItNow-android.apk
mobile/scripts/build-ios.sh       # dist/StreamItNow-ios-unsigned.ipa
```

To run the iOS app on your own iPhone, run `mobile/scripts/build-ios.sh` once, open
`mobile/ios/StreamItNow.xcworkspace` in Xcode, choose your team under *Signing & Capabilities* and press Run.

Development builds (`npm start`, Android debug builds, Xcode Debug) show sample videos on the home screen. Release
builds don't. `npm run web` runs the engine alone at http://localhost:7070.

```
electron/        desktop app: window, tabs, one engine per tab, pinned tabs, cleanup on quit
server/          desktop engine: WebTorrent, streaming, ffmpeg
public/          pages shared by all apps (mobile.html is the phone tab bar)
mobile/engine/   phone engine (Go)
mobile/android/  Android app
mobile/ios/      iOS app (the Xcode project is generated from project.yml)
mobile/scripts/  phone build scripts
```

## License

[MIT](LICENSE). Built on [Electron](https://github.com/electron/electron) (MIT),
[WebTorrent](https://github.com/webtorrent/webtorrent) (MIT),
[anacrolix/torrent](https://github.com/anacrolix/torrent) (MPL-2.0), [libVLC and MobileVLCKit](https://www.videolan.org)
(LGPL-2.1) and [ffmpeg](https://ffmpeg.org) (installed separately).

Only stream content you have the rights to. The sample videos are from the
[Blender Foundation](https://studio.blender.org/films/) (CC BY).
