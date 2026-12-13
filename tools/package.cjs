// Build portable binaries on macOS. No runtime outside the system browser is required.
require('./build.cjs')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { chromium } = require('playwright-core')
const { version } = require('../package.json')
const run = (bin, args, opts = {}) => execFileSync(bin, args, { stdio: 'inherit', ...opts })
const folder = (p) => fs.mkdirSync(p, { recursive: true })
const app = 'dist/PPT-Control.app',
  contents = app + '/Contents',
  exec = contents + '/MacOS/PPT-Control'
function build(os, cpu, file) {
  run('go', ['build', '-buildvcs=false', '-trimpath', '-ldflags=-s -w', '-o', file, '.'], {
    env: { ...process.env, CGO_ENABLED: '0', GOOS: os, GOARCH: cpu },
  })
}
async function icon() {
  const set = 'tmp/PPT-Control.iconset'
  folder(set)
  const source = fs
    .readFileSync('src/index.html', 'utf8')
    .match(/href="(data:image\/svg\+xml,[^"]+)"/)[1]
  const b = await chromium.launch({ channel: process.env.PPT_BROWSER || 'chromium' })
  try {
    const page = await b.newPage()
    await page.setContent(
      '<body style="margin:0;display:grid;place-items:center;height:100vh"><img width="82%" src="' +
        source +
        '"></body>',
    )
    await page.locator('img').evaluate((image) => image.decode())
    for (const size of [16, 32, 128, 256, 512])
      for (const scale of [1, 2]) {
        await page.setViewportSize({ width: size * scale, height: size * scale })
        await page.screenshot({
          omitBackground: true,
          path: set + '/icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png',
        })
      }
  } finally {
    await b.close()
  }
  run('iconutil', ['-c', 'icns', set, '-o', contents + '/Resources/PPT-Control.icns'])
}
async function main() {
  if (process.platform !== 'darwin')
    throw Error('通用 Mac 应用的合并和本地签名需要 macOS。单平台可执行 npm run build 和 go build。')
  folder('tmp')
  folder(contents + '/MacOS')
  folder(contents + '/Resources')
  build('darwin', 'arm64', 'tmp/mac-arm64')
  build('darwin', 'amd64', 'tmp/mac-x64')
  build('windows', 'amd64', 'dist/PPT-Control.exe')
  run('lipo', ['-create', 'tmp/mac-arm64', 'tmp/mac-x64', '-output', exec])
  fs.writeFileSync(
    contents + '/Info.plist',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>PPT-Control</string>
<key>CFBundleDisplayName</key><string>PPT Control</string>
<key>CFBundleIdentifier</key><string>local.ppt-control.presenter</string>
<key>CFBundleIconFile</key><string>PPT-Control</string>
<key>CFBundleName</key><string>PPT Control</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSLocalNetworkUsageDescription</key><string>让配对的手机同步演讲备注、翻页和移动指示笔。</string>
<key>LSUIElement</key><true/>
</dict></plist>\n`,
  )
  await icon()
  run('plutil', ['-lint', contents + '/Info.plist'])
  run('codesign', ['--force', '--sign', '-', app])
  run('codesign', ['--verify', '--deep', '--strict', app])
  run('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', app, 'dist/PPT-Control-Mac.zip'])
  run('zip', ['-j', '-q', 'dist/PPT-Control-Windows.zip', 'dist/PPT-Control.exe'])
  for (const platform of ['Mac', 'Windows'])
    run('unzip', ['-tq', 'dist/PPT-Control-' + platform + '.zip'])
  console.log('便携版已生成于 ' + path.resolve('dist'))
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
