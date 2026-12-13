// electron-builder afterPack hook for the Windows and Linux builds.
// node_modules is copied from this Mac as it is (npmRebuild is off), so the native modules carry
// macOS binaries. node-datachannel (WebRTC peers) ships one binary, fetched here for the target
// platform; the modules that ship binaries for every platform keep only the target's.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

exports.default = async function afterPack (context) {
  const platform = context.electronPlatformName
  if (platform === 'darwin' || platform === 'mas') return
  const arch = ARCH[context.arch]
  const modules = path.join(context.appOutDir, 'resources', 'app', 'node_modules')

  // node-datachannel: download the prebuilt binary for the target into a scratch copy, then swap it in.
  const pkgDir = path.join(modules, 'node-datachannel')
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'streamitnow-ndc-'))
  try {
    fs.copyFileSync(path.join(pkgDir, 'package.json'), path.join(scratch, 'package.json'))
    const bin = require.resolve('prebuild-install/bin.js', { paths: [path.join(__dirname, '..')] })
    execFileSync(process.execPath, [bin, '-r', 'napi', '--platform', platform, '--arch', arch, '--verbose'], {
      cwd: scratch, stdio: 'inherit', env: { ...process.env, npm_config_build_from_source: '' },
    })
    const built = path.join(scratch, 'build', 'Release', 'node_datachannel.node')
    if (!fs.existsSync(built)) throw new Error(`node-datachannel: no prebuilt binary for ${platform}-${arch}`)
    const release = path.join(pkgDir, 'build', 'Release')
    fs.rmSync(path.join(pkgDir, 'build'), { recursive: true, force: true })
    fs.mkdirSync(release, { recursive: true })
    fs.copyFileSync(built, path.join(release, 'node_datachannel.node'))
    console.log(`  • node-datachannel binary for ${platform}-${arch}`)
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }

  // Modules with prebuilds/<platform>-<arch>/ folders: drop the other platforms.
  const keep = `${platform}-${arch}`
  for (const name of fs.readdirSync(modules)) {
    const prebuilds = path.join(modules, name, 'prebuilds')
    if (!fs.existsSync(prebuilds)) continue
    for (const dir of fs.readdirSync(prebuilds)) {
      if (dir !== keep) fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true })
    }
  }
}
