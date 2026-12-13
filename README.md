<p align="center">
  <img src="docs/banner.png" alt="StreamItNow" width="100%">
</p>

<p align="center">
  <b>Stream torrents in tabs while they download, on macOS, Android and iOS.</b><br>
  Closing a tab deletes what it downloaded. Pinned tabs are kept until you unpin them.
</p>

<p align="center">
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/AbdulHadi404/streamitnow?style=flat-square&color=7C6CF5"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/AbdulHadi404/streamitnow/total?style=flat-square&color=7C6CF5"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-7C6CF5?style=flat-square"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/AbdulHadi404/streamitnow?style=flat-square&color=F7B53B"></a>
</p>

---

## ⬇️ Download

<p align="center">
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-mac-arm64.dmg"><img alt="Download for macOS (Apple Silicon)" src="https://img.shields.io/badge/macOS-Apple%20Silicon-111111?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-android.apk"><img alt="Download for Android" src="https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white"></a>
  <a href="https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-ios-unsigned.ipa"><img alt="Download for iOS" src="https://img.shields.io/badge/iOS-IPA-555555?style=for-the-badge&logo=apple&logoColor=white"></a>
</p>

| Platform | File | Notes |
| --- | --- | --- |
| **macOS** 13+ (M1 and later) | [`StreamItNow-mac-arm64.dmg`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-mac-arm64.dmg) | Drag to Applications. Install [ffmpeg](https://ffmpeg.org) (`brew install ffmpeg`) to play MKV, HEVC, AC3 and DTS |
| **Android** 7.0+ (64-bit) | [`StreamItNow-android.apk`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-android.apk) | Open the file on your phone and allow installing from your browser or file manager |
| **iPhone / iPad**, iOS 15+ | [`StreamItNow-ios-unsigned.ipa`](https://github.com/AbdulHadi404/streamitnow/releases/latest/download/StreamItNow-ios-unsigned.ipa) | Not signed. Install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io) and your Apple ID, or build it with Xcode (see below) |

> **First launch:** the apps aren't signed with paid certificates.
> **macOS:** open it once, then *System Settings → Privacy & Security → Open Anyway*
> (or run `xattr -dr com.apple.quarantine /Applications/StreamItNow.app`).
> **iOS:** with a free Apple ID, apps you install yourself have to be refreshed every 7 days (AltStore does this for you).

---

## What it does

- **Plays while it downloads.** Paste a magnet link or open a `.torrent` file and press Play. Only the parts you
  watch are downloaded.
- **One torrent per tab.** Open as many tabs as you like. On the Mac each tab runs in its own process, so one
  torrent can't crash another.
- **Closing a tab deletes its data.** Everything the tab downloaded is removed when you close it or quit the app.
- **Pinned tabs stay.** Pin a tab and it reopens after you quit, with what it downloaded and where you stopped
  watching. Unpin it or close it and its data is deleted.
- **Subtitles.** Subtitle files in the torrent and subtitle tracks inside the video show up in the player's
  subtitle menu.
- **Plays most formats.** The phone apps play through VLC (MKV, HEVC, AC3, DTS and so on). The Mac app plays MP4 and
  WebM directly and converts other formats with ffmpeg as it plays.
- **Save a copy.** Save a file or the whole torrent to a folder you pick. Saved copies are yours and are never deleted.

<p align="center">
  <img src="docs/desktop.png" alt="StreamItNow on macOS playing a video, with a pinned tab" width="90%">
</p>

<p align="center">
  <img src="docs/phones.png" alt="StreamItNow on iPhone: a torrent's files, the tab list and the player" width="90%">
</p>

## How to use it

1. **Open** a torrent: paste a magnet link, info hash or `.torrent` URL, or pick a `.torrent` file.
   Magnet links you click in a browser and `.torrent` files you open from Finder or other apps go to StreamItNow
   too. On the Mac, turn on *StreamItNow → Default Torrent App* if another torrent app is installed, and a link to a
   torrent that is already open switches to its tab.
2. **Play** the main video, or any file from the list.
3. **Pin** the tab to keep it. On the Mac, right-click the tab or use *File → Pin Tab*. On the phone, open the tab
   list (the number at the top right) and tap *Pin*.
4. **Close** the tab when you're done. What it downloaded is deleted.

## What is kept and what is deleted

| | Kept | Deleted |
| --- | --- | --- |
| Tab you close | Nothing | The torrent, the downloaded pieces, the play position |
| Unpinned tabs when you quit | Nothing | Everything, including caches and the window state |
| Pinned tabs | The torrent, the downloaded pieces, the open page and play positions | All of it when you unpin or close the tab |
| Files you save with *Save a copy* | The copy | Nothing |

- **Mac:** torrents up to a quarter of your RAM are kept in memory only and never written to disk. Bigger ones use a
  temporary folder. Pinned tabs live in `~/Library/Application Support/StreamItNow/Pinned.noindex`. With no pinned
  tabs, that folder is removed too.
- **Phone:** downloads go to the app's private storage. If the app is killed, leftovers of unpinned tabs are deleted
  the next time it starts. Backups skip this storage.
- The apps don't announce torrents on your local network and don't open ports on your router (UPnP / NAT-PMP).
- Peers and trackers can see your IP address while a torrent is running, as with any torrent app.

## How it works

The Mac app and the phone apps use the same pages for the home screen, the file list and (on the Mac) the player.

- **Mac:** [Electron](https://www.electronjs.org/). Each tab runs its own engine process with
  [WebTorrent](https://webtorrent.io) and a small HTTP server that streams files to the page. ffmpeg remuxes or
  transcodes formats the browser can't play.
- **Android and iOS:** one engine written in Go with [anacrolix/torrent](https://github.com/anacrolix/torrent),
  built with gomobile. It serves the pages and streams on `127.0.0.1` inside the app. Videos play in a native
  player built on [libVLC](https://www.videolan.org/vlc/libvlc.html) (Android) and
  [MobileVLCKit](https://code.videolan.org/videolan/VLCKit) (iOS).

<details>
<summary><b>Mac keyboard shortcuts</b></summary>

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

Paste a magnet link anywhere in the window, or drop a `.torrent` file onto a tab.
</details>

## FAQ

<details>
<summary><b>A video won't play on the Mac.</b></summary>

MP4 and WebM files play directly. Other formats (MKV, AVI, AC3 or DTS audio) need ffmpeg:
`brew install ffmpeg`, then reopen the tab.
</details>

<details>
<summary><b>Clicking a magnet link in the browser doesn't open StreamItNow.</b></summary>

Chrome, Edge and Brave ask before opening an app: tick *Always allow* and click *Open StreamItNow*, and that site
won't ask again. Safari asks every time. If another app opens instead, turn on *StreamItNow → Default Torrent App*
on the Mac, or pick StreamItNow when Android asks which app to use.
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
```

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
electron/        Mac app: window, tabs, one engine per tab, pinned tabs, cleanup on quit
server/          Mac engine: WebTorrent, streaming, ffmpeg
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
