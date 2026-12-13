const fs = require('node:fs')
const { Script } = require('node:vm')
const read = (file) => fs.readFileSync(file, 'utf8')
const src = (file) => read('src/' + file)
const css = ['base.css', 'vendor/webrtc.css', 'app.css'].map(src).join('\n')
const demo = fs.readFileSync('assets/demo.pptx').toString('base64')
const pdfDir = 'src/vendor/pdf/'
const pdfAssets = Object.fromEntries(
  fs
    .readdirSync(pdfDir)
    .filter((n) => /\.(wasm|icc)$/.test(n))
    .sort()
    .map((n) => [n, fs.readFileSync(pdfDir + n).toString('base64')]),
)
const scripts = [
  'zh',
  'vendor/runtime',
  'vendor/webrtc',
  'core',
  'laser',
  'files',
  'motion',
  'slides',
  'transport',
  'companion',
  'ui',
  'local',
  'online',
  'events',
]
  .map((name) => (name === 'online' ? 'const online = null' : src(name + '.js')))
  .join('\n;\n')
const code =
  "(()=>{\n'use strict'\n/* LOCAL */\nconst DEMO_DATA='" +
  demo +
  "'\n" +
  'const PDF_ASSETS=' +
  JSON.stringify(pdfAssets) +
  '\n' +
  scripts +
  '\n})();'
new Script(code, { filename: 'PPT-Control.inline.js' })
if (/<\/script/i.test(code)) throw Error('Inline code contains a closing tag')
const template = src('index.html')
for (const slot of ['/* STYLES */', '/* CODE */', '<!-- EXTRA -->'])
  if (template.split(slot).length !== 2) throw Error('Template slot missing or duplicated ' + slot)
const html = template
  .replace('<!-- EXTRA -->', () => src('dialogs.html'))
  .replace('/* STYLES */', () => css)
  .replace('/* CODE */', () => code)
const legal = ['LICENSE', 'THIRD_PARTY.md'].map(read).join('\n').replaceAll('-->', '-- >')
fs.mkdirSync('dist', { recursive: true })
fs.writeFileSync('dist/PPT-Control.html', html + '\n<!--\n' + legal + '\n-->\n')
console.log('dist/PPT-Control.html · ' + (Buffer.byteLength(html) / 1048576).toFixed(2) + ' MiB')
// Only the website may reach the rendezvous endpoint. The downloaded build
// keeps connect-src 'none' and has no relay implementation.
const relay = src('online.js')
const site = html
  .replace('const online = null', () => relay)
  .replace("connect-src 'none'", 'connect-src wss://ppt-control-pair.coolcoldplay.workers.dev')
new Script(code.replace('const online = null', () => relay))
if (/<\/script/i.test(relay)) throw Error('Unsafe inline closing tag')
fs.mkdirSync('dist/web', { recursive: true })
fs.writeFileSync('dist/web/index.html', site + '\n<!--\n' + legal + '\n-->\n')
fs.copyFileSync('dist/PPT-Control.html', 'dist/web/PPT-Control.html')
