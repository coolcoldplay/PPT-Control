// Browser plugin not available. Exercise the local build in isolated Chromium contexts.
// The flow under test is: load file -> pair a phone -> present, read, navigate and reconnect.
const { chromium } = require('playwright-core')
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { spawn, execFileSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
const fs = require('node:fs')
let browser,
  server,
  url,
  errors = [],
  warnings = []
const file = pathToFileURL(path.resolve('dist/PPT-Control.html')).href
const shot = async (p, name) => {
  if (process.env.PPT_SHOTS)
    await p.screenshot({ path: path.join(process.env.PPT_SHOTS, name + '.png') })
}
const open = async (remote = false) => {
  const p = await browser.newPage({
    viewport: remote ? { width: 390, height: 844 } : { width: 1366, height: 820 },
    isMobile: remote,
    hasTouch: remote,
    locale: 'zh-CN',
  })
  p.setDefaultTimeout(11000)
  p.on('pageerror', (e) => errors.push(e.stack))
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 320))
    else if (m.type() === 'warning') warnings.push(m.text().slice(0, 140))
  })
  return p
}
async function decode(p) {
  await p.waitForSelector('#linkQR svg')
  return p.evaluate(async () => {
    if (!window.jsQR) await StandaloneAssets.loadClassicScript('jsqr', 'decoder', 'jsQR')
    const svg = document.querySelector('#linkQR svg').cloneNode(true)
    svg.setAttribute('width', 480)
    svg.setAttribute('height', 480)
    const im = new Image()
    im.src =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(new XMLSerializer().serializeToString(svg))
    await im.decode()
    const c = document.createElement('canvas')
    c.width = c.height = 480
    const g = c.getContext('2d')
    g.drawImage(im, 0, 0)
    return jsQR(g.getImageData(0, 0, 480, 480).data, 480, 480)?.data
  })
}
before(async () => {
  fs.mkdirSync('tmp', { recursive: true })
  execFileSync('python3', ['tests/fixtures.py'])
  if (!process.env.PPT_EXE) execFileSync('go', ['build', '-o', 'tmp/app', '.'])
  server = spawn(process.env.PPT_EXE || 'tmp/app', ['-no-open'])
  server.stderr.on('data', (data) => console.error(String(data).slice(0, 150)))
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.startsWith('http:')) {
      url = line
      break
    }
  }
  assert(url)
  browser = await chromium.launch({
    channel: process.env.PPT_BROWSER || 'chromium',
    args: ['--use-fake-device-for-media-stream'],
  })
})
after(async () => {
  await browser?.close()
  server?.kill()
  console.log('warnings', Array.from(new Set(warnings)))
  assert.deepEqual(errors, [])
})
async function waitNote(phone, text) {
  await phone.locator('#remoteNotesBody').filter({ hasText: text }).waitFor()
}
async function choose(pc, f) {
  await pc.locator('#fileInput').setInputFiles(f)
  await pc.locator('#presenterView').waitFor()
}
const slide = async (p, i) =>
  p.waitForFunction(
    (i) =>
      document.querySelector('#slideNumber').value == String(i) &&
      !!document.querySelector('#slideSurface>*'),
    i,
  )
async function linked(pc, ph, fallback = false) {
  await ph.locator('#linkCode').waitFor()
  await pc.locator('#acceptLink').waitFor()
  const [x, y] = await Promise.all([
    pc.locator('#linkCode').textContent(),
    ph.locator('#linkCode').textContent(),
  ])
  assert.match(x, /^\d{4}$/)
  assert.equal(x, y)
  assert(!(await ph.locator('#remoteView').isVisible()))
  await pc.click('#acceptLink')
  if (fallback) await pc.click('#useRelay')
  await ph.waitForSelector('#remoteNext')
  await ph.waitForFunction(
    (expect) => document.querySelector('#remoteConnectionText').textContent === expect,
    fallback ? '加密中转' : '已连接',
  )
}
test('单个离线文件、内置样稿、中文界面、全屏和键盘', async () => {
  const p = await open()
  try {
    const outside = []
    p.on('request', (r) => {
      if (/^https?:/.test(r.url())) outside.push(r.url())
    })
    await p.setViewportSize({ width: 1040, height: 1008 })
    await p.goto(file)
    assert.equal(p.url(), file)
    assert.match(await p.title(), /PPT Control/)
    assert.equal(await p.locator('h1').textContent(), '把演示文稿拖到这里')
    await shot(p, 'start')
    await p.click('#helpButton')
    await p.locator('#helpDialog[open]').waitFor()
    await p.click('#closeHelpButton')
    await p.click('#demoButton')
    await slide(p, 1)
    await p.click('#fullscreenButton')
    await p.waitForFunction(() => document.fullscreenElement)
    await p.keyboard.press('PageDown')
    await slide(p, 2)
    await p.waitForTimeout(200)
    await shot(p, 'screen')
    assert(!/6 个点位/.test(await p.locator('body').innerText()))
    await p.keyboard.press('PageUp')
    await slide(p, 1)
    assert.deepEqual(outside, [])
  } finally {
    await p.close()
  }
})
test('扫码配对、备注同步、预览、大字、防误触、黑屏、断线重连和六位码', async () => {
  const pc = await open(),
    ph = await open(true)
  try {
    await pc.goto(url)
    await pc.click('#demoButton')
    await slide(pc, 1)
    await pc.waitForTimeout(550)
    await shot(pc, 'desktop')
    await pc.click('#connectPhoneButton')
    const qr = await decode(pc)
    assert(qr?.includes('#join='))
    await ph.goto(qr)
    await linked(pc, ph)
    await waitNote(ph, '开场先')
    await ph.click('#remoteNext')
    await slide(pc, 2)
    await waitNote(ph, '还有 6 个点位')
    await ph.waitForFunction(() =>
      ['remoteCurrentPreview', 'remoteNextPreview'].every(
        (id) => document.getElementById(id).naturalWidth > 0,
      ),
    )
    await ph.waitForTimeout(300)
    await shot(ph, 'phone')
    if (process.env.PPT_SHOTS) {
      await ph.setViewportSize({ width: 470, height: 1008 })
      await ph.waitForTimeout(280)
      assert.equal(await ph.locator('.remote-top').count(), 1)
      const tools = await ph.locator('.remote-tools').boundingBox()
      assert(tools.y > 880 && tools.y + tools.height <= 1009)
      await shot(ph, 'phone-concept')
      await ph.setViewportSize({ width: 390, height: 844 })
    }
    assert.equal(
      await ph.locator('#remoteNotesBody').evaluate((el) => getComputedStyle(el).fontSize),
      '24px',
    )
    await ph.click('#remoteNotesLarger')
    assert.equal(
      await ph.locator('#remoteNotesBody').evaluate((el) => getComputedStyle(el).fontSize),
      '26px',
    )
    await ph.click('#toggleSlides')
    assert.equal(await ph.locator('.remote-preview-row').isVisible(), false)
    await ph.click('#toggleSlides')
    await ph.click('#lockToggle')
    await ph.locator('#remoteNext').evaluate((e) => e.click())
    await ph.locator('#remoteBlank').evaluate((e) => e.click())
    await ph.waitForTimeout(350)
    assert.equal(await pc.inputValue('#slideNumber'), '2')
    assert(!(await pc.locator('#blankOverlay').isVisible()))
    await pc.keyboard.press('ArrowRight')
    await slide(pc, 3)
    await waitNote(ph, '最后留两分钟')
    await ph.click('#lockToggle')
    await ph.click('#remoteBlank')
    await pc.waitForSelector('#blankOverlay')
    await ph.waitForTimeout(200)
    await ph.click('#remoteBlank')
    await pc.waitForSelector('#blankOverlay', { state: 'hidden' })
    await ph.click('#remotePrev')
    await slide(pc, 2)
    await ph.click('#timerToggle')
    await pc.getByText('计时中', { exact: true }).first().waitFor()
    await ph.waitForTimeout(200)
    await ph.click('#timerToggle')
    await pc.locator('#timerStatus').filter({ hasText: '已暂停' }).waitFor()
    await ph.click('#remoteMore')
    await ph.selectOption('#remoteTimerDuration', 'custom')
    await ph.fill('#remoteTimerMinutes', '1')
    await ph.click('#remoteTimerApply')
    await ph.click('#remoteMore')
    await ph.waitForSelector('#timerToggle.warning')
    await ph.reload()
    await waitNote(ph, '先停一下')
    await ph.setViewportSize({ width: 360, height: 640 })
    await shot(ph, 'small')
    for (const [width, height] of [
      [320, 568],
      [844, 390],
      [430, 900],
    ]) {
      await ph.setViewportSize({ width, height })
      assert(
        await ph.evaluate(() => {
          const r = document.querySelector('#remoteNext').getBoundingClientRect()
          return (
            r.right <= innerWidth + 1 &&
            r.bottom <= innerHeight &&
            document.body.scrollWidth <= innerWidth
          )
        }),
      )
    }
    await pc.click('#connectPhoneButton')
    await pc.click('#forgetLink')
    await pc.locator('#connectionPill').filter({ hasText: '未连接' }).waitFor()
    await pc.click('#connectPhoneButton')
    await pc.waitForSelector('#manualPin')
    const pin = await pc.locator('#manualPin').textContent()
    assert.match(pin, /^\d{6}$/)
    const address = new URL(qr).origin
    const p2 = await open(true)
    const p3 = await open(true)
    try {
      await p2.goto(address)
      await p2.fill('#pinInput', pin === '111111' ? '111112' : '111111')
      await p2.click('#pinForm button')
      await p2.locator('#linkHelp').filter({ hasText: '连接码错误' }).waitFor()
      await p2.fill('#pinInput', pin)
      await p2.click('#pinForm button')
      await linked(pc, p2)
      await waitNote(p2, '先停一下')
      await p3.goto(address)
      await p3.fill('#pinInput', pin)
      await p3.click('#pinForm button')
      await p3.locator('#linkHelp').filter({ hasText: '连接码错误' }).waitFor()
      assert(!(await p3.locator('#remoteView').isVisible()))
      await p2.click('#remoteNext')
      await waitNote(p2, '最后留')
    } finally {
      await p2.close()
      await p3.close()
    }
  } finally {
    await ph.close()
    await pc.close()
  }
})
test('同页动画、回退、下一页转场，手机与电脑保持一致', async () => {
  const pc = await open(),
    ph = await open(true)
  try {
    await pc.goto(url)
    await choose(pc, 'tmp/motion.pptx')
    const title = pc.locator('#slideSurface [data-shape="3"]'),
      sub = pc.locator('#slideSurface [data-shape="4"]'),
      top = pc.locator('#slideSurface [data-shape="2"]')
    await top.waitFor()
    assert(!(await title.isVisible()))
    assert(!(await sub.isVisible()))
    await pc.click('#connectPhoneButton')
    await ph.goto(await decode(pc))
    await linked(pc, ph)
    await waitNote(ph, '开场')
    await pc.click('#fullscreenButton')
    await pc.waitForFunction(() => document.fullscreenElement)
    await ph.getByText('下一步', { exact: true }).waitFor()
    await ph.click('#remoteNext')
    await title.waitFor()
    await pc.waitForFunction(
      () => document.querySelector('#slideSurface [data-shape="3"]').getAnimations().length > 0,
    )
    assert.equal(await pc.inputValue('#slideNumber'), '1')
    assert(!(await sub.isVisible()))
    await pc.waitForTimeout(480)
    await ph.locator('#remoteNotesBody mark').filter({ hasText: '第二段' }).waitFor()
    await shot(ph, 'cues')
    await shot(pc, 'build1')
    await pc.keyboard.press('ArrowRight')
    await sub.waitFor()
    await top.waitFor({ state: 'hidden' })
    await waitNote(ph, '开场')
    assert.equal(await pc.inputValue('#slideNumber'), '1')
    await ph.locator('#remoteNotesBody mark').filter({ hasText: '第三段' }).waitFor()
    await shot(pc, 'build2')
    await ph.click('#remotePrev')
    await ph.locator('#remoteNotesBody mark').filter({ hasText: '第二段' }).waitFor()
    await top.waitFor()
    assert(!(await sub.isVisible()))
    await pc.keyboard.press('PageDown')
    await sub.waitFor()
    await pc.keyboard.press('PageDown')
    await slide(pc, 2)
    await pc.waitForFunction(
      () => document.querySelector('#slideSurface .pptx-dom-frame')?.getAnimations().length > 0,
    )
    await waitNote(ph, '先停一下')
    await pc.keyboard.press('PageUp')
    await slide(pc, 1)
    await sub.waitFor()
    await waitNote(ph, '开场')
    await pc.keyboard.press('End')
    await slide(pc, 3)
    await waitNote(ph, '最后留')
    assert(await ph.locator('#remoteNext').isEnabled())
    await ph.click('#remoteNext')
    await title.waitFor()
    await ph.waitForTimeout(210)
    await ph.click('#remoteNext')
    await sub.waitFor()
    await ph.locator('#remoteNext:disabled').waitFor()
    assert.equal(await pc.inputValue('#slideNumber'), '3')
    await ph.click('#remotePrev')
    await top.waitFor()
    await ph.locator('#remoteNext:enabled').waitFor()
    assert(!(await sub.isVisible()))
  } finally {
    await ph.close()
    await pc.close()
  }
})
test('PDF 与 PPTX 配对、移除、两种导入次序、拒绝不同页数', async () => {
  const pc = await open(),
    ph = await open(true)
  try {
    await pc.goto(url)
    await choose(pc, ['tmp/example.pdf', 'assets/demo.pptx'])
    await pc.waitForSelector('#companionClear')
    await pc.click('#connectPhoneButton')
    await ph.goto(await decode(pc))
    await linked(pc, ph)
    await waitNote(ph, '开场')
    await pc.waitForSelector('#slideSurface canvas')
    await pc.click('#companionClear')
    await waitNote(ph, 'PDF 没有')
    await pc.locator('#fileInput').setInputFiles('assets/demo.pptx')
    await pc.waitForSelector('#slideSurface .pptx-dom-frame')
    await pc.locator('#companionFile').setInputFiles('tmp/example.pdf')
    await pc.waitForSelector('#companionClear')
    await pc.waitForSelector('#slideSurface canvas')
    await waitNote(ph, '开场')
    await pc.click('#companionClear')
    await pc.waitForSelector('#slideSurface .pptx-dom-frame')
    const p = await browser.newPage()
    await p.setContent('<p>one</p>')
    await p.pdf({ path: 'tmp/one.pdf' })
    await p.close()
    await pc.locator('#companionFile').setInputFiles('tmp/one.pdf')
    await pc.locator('#companionText').filter({ hasText: '页数不一致' }).waitFor()
    assert(await pc.locator('#slideSurface .pptx-dom-frame').isVisible())
  } finally {
    await ph.close()
    await pc.close()
  }
})
test('网页下载与离线发行版逐字节相同，断网后可以直接打开、播放和翻页', async () => {
  const pc = await open(),
    other = await open()
  try {
    await pc.goto(url)
    await pc.click('#demoButton')
    await slide(pc, 1)
    const [download] = await Promise.all([
      pc.waitForEvent('download'),
      pc.locator('a.offline-link:visible').first().click(),
    ])
    assert.equal(download.suggestedFilename(), 'PPT-Control.html')
    const saved = path.resolve('tmp/from-host.html')
    await download.saveAs(saved)
    assert(fs.readFileSync(saved).equals(fs.readFileSync('dist/PPT-Control.html')))
    await other.context().setOffline(true)
    await other.goto(pathToFileURL(saved).href)
    await other.click('#demoButton')
    await slide(other, 1)
    await other.click('#nextButton')
    await slide(other, 2)
  } finally {
    await pc.close()
    await other.close()
  }
})

// Reproduce both rotating QR displays in front of virtual cameras; the decoding,
// WebRTC negotiation, data channels, DOM and pointer controls run unmodified.
async function virtualCamera(p) {
  await p.context().grantPermissions(['camera'])
  await p.addInitScript(() => {
    const box = document.createElement('canvas')
    box.width = box.height = 960
    const g = box.getContext('2d')
    let im
    const frame = () => {
      g.fillStyle = 'white'
      g.fillRect(0, 0, 960, 960)
      if (im) g.drawImage(im, 80, 80, 800, 800)
    }
    window.fromQr = async (svg) => {
      const i = new Image()
      i.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
      await i.decode()
      im = i
      frame()
    }
    navigator.mediaDevices.getUserMedia = async () => {
      setInterval(frame, 60)
      return box.captureStream(15)
    }
    navigator.mediaDevices.enumerateDevices = async () => [
      { label: 'test', kind: 'videoinput', deviceId: 'test' },
    ]
  })
}
async function scan(from, to, role, until) {
  const qr = from.locator('[data-qr=' + role + '] svg')
  await qr.waitFor()
  for (let n = 0; n < 90; n++) {
    if (await until.isVisible()) return
    if (!(await qr.isVisible())) break
    const svg = await qr.evaluate((el) => {
      const node = el.cloneNode(true)
      node.setAttribute('width', '800')
      node.setAttribute('height', '800')
      return new XMLSerializer().serializeToString(node)
    })
    await to.evaluate((s) => window.fromQr(s), svg)
    await to.waitForTimeout(165)
  }
  await until.waitFor({ timeout: 8000 })
}
async function laserAt(pc, x, y) {
  await pc.waitForFunction(
    ([x, y]) => {
      const el = document.querySelector('#laser'),
        l = el.getBoundingClientRect(),
        r = document.querySelector('#slideSurface').getBoundingClientRect()
      if (el.hidden || !r.width || !r.height) return false
      const u = (l.x + l.width / 2 - r.x) / r.width,
        v = (l.y + l.height / 2 - r.y) / r.height
      return (
        Math.abs(u - x) < 0.036 &&
        Math.abs(v - y) < 0.036 &&
        l.x >= r.x - 1 &&
        l.y >= r.y - 1 &&
        l.right <= r.right + 1 &&
        l.bottom <= r.bottom + 1
      )
    },
    [x, y],
    { timeout: 5300 },
  )
}
const off = async (pc) => pc.waitForSelector('#laser', { state: 'hidden' })
// Feed touch contacts into the isolated mobile browser, including a second
// stroke starting elsewhere. No real device, permissions or network is needed.
async function dragPad(ph, from, to, shotName) {
  const session = await ph.context().newCDPSession(ph)
  try {
    const pad = await ph.locator('#touchpad').boundingBox()
    assert(pad?.width > 135 && pad.height > 84)
    const send = (type, p) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: p ? [{ x: pad.x + pad.width * p[0], y: pad.y + pad.height * p[1], id: 1 }] : [],
      })
    await send('touchStart', from)
    for (let i = 1; i <= 4; i++)
      await send(
        'touchMove',
        from.map((a, j) => a + ((to[j] - a) * i) / 4),
      )
    await ph.waitForSelector('#touchpad.is-active')
    if (shotName) await shot(ph, shotName)
    await send('touchEnd')
    await ph.waitForSelector('#touchpad.is-active', { state: 'hidden' })
  } finally {
    await session.detach()
  }
}
test('离线 HTML 双向扫码、滑动指示笔、防误触及 PDF', async () => {
  const pc = await open(),
    ph = await open(true),
    outside = []
  try {
    for (const p of [pc, ph]) {
      p.on('request', (r) => {
        if (/^https?:/.test(r.url())) outside.push(r.url())
      })
      await virtualCamera(p)
    }
    await Promise.all([pc.goto(file), ph.goto(file)])
    assert.equal(await ph.evaluate(() => window.isSecureContext), true)
    await pc.click('#demoButton')
    await slide(pc, 1)
    await pc.click('#connectPhoneButton')
    await ph.click('#joinButton')
    const show = ph.locator('[data-action="join-create-answer"]')
    await scan(pc, ph, 'host', show)
    await pc.click('[data-action="host-scan-answer"]')
    await pc.locator('[data-scan-video="host"]').waitFor()
    await show.click()
    await scan(ph, pc, 'join', ph.locator('#remoteNext'))
    await waitNote(ph, '开场')
    await ph.click('#remoteNext')
    await waitNote(ph, '先停一下')
    await pc.click('#fullscreenButton')
    await ph.click('#remotePointer')
    await laserAt(pc, 0.5, 0.5)
    assert.equal(await ph.locator('#remotePointerMotionMode').count(), 0)
    await ph.waitForSelector('#touchpad')
    await dragPad(ph, [0.2, 0.65], [0.43, 0.45])
    await laserAt(pc, 0.73, 0.3)
    await shot(ph, 'touch')
    assert.equal(await pc.inputValue('#slideNumber'), '2')
    await ph.click('#lockToggle')
    await off(pc)
    await ph.click('#lockToggle')
    await pc.evaluate(() => document.exitFullscreen())
    await choose(pc, 'tmp/example.pdf')
    await pc.waitForSelector('#slideSurface canvas')
    await waitNote(ph, 'PDF 没有')
    await ph.click('#remotePointer')
    await laserAt(pc, 0.5, 0.5)
    await dragPad(ph, [0.3, 0.45], [0.5, 0.65])
    await laserAt(pc, 0.7, 0.7)
    await ph.click('#remotePointer')
    await off(pc)
    assert.deepEqual(outside, [])
  } catch (e) {
    for (const p of [pc, ph]) console.log((await p.locator('body').innerText()).slice(-340))
    throw e
  } finally {
    await ph.close()
    await pc.close()
  }
})
test('普通 Wi-Fi 触控板切后台，单指续滑、不误翻页、居中、黑屏与断开', async () => {
  const pc = await open(),
    ph = await open(true)
  try {
    await pc.goto(url)
    await choose(pc, 'tmp/example.pdf')
    await pc.click('#connectPhoneButton')
    await ph.goto(await decode(pc))
    await linked(pc, ph)
    await ph.click('#remotePointer')
    await laserAt(pc, 0.5, 0.5)
    await ph.waitForSelector('#touchpad')
    await shot(ph, 'pad')
    await ph.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.hidden
    })
    await off(pc)
    await ph.waitForSelector('#touchpad', { state: 'hidden' })
    await ph.click('#remotePointer')
    await laserAt(pc, 0.5, 0.5)
    await dragPad(ph, [0.12, 0.45], [0.46, 0.26], 'drag')
    await laserAt(pc, 0.84, 0.31)
    await ph.waitForTimeout(220)
    await laserAt(pc, 0.84, 0.31)
    await dragPad(ph, [0.72, 0.38], [0.35, 0.68])
    await laserAt(pc, 0.47, 0.61)
    assert.equal(await pc.inputValue('#slideNumber'), '1')
    await ph.setViewportSize({ width: 320, height: 568 })
    await ph.waitForTimeout(200)
    await shot(ph, 'small-pad')
    assert(
      await ph.locator('#remotePointerLabel').evaluate((el) => el.getBoundingClientRect().height < 32),
    )
    assert(
      await ph
        .locator('#touchpad')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().bottom <
            document.querySelector('#remoteNav').getBoundingClientRect().top,
        ),
    )
    await dragPad(ph, [0.15, 0.43], [0.49, 0.41])
    await laserAt(pc, 0.81, 0.59)
    assert.equal(await pc.inputValue('#slideNumber'), '1')
    await ph.click('#remotePointerCenter')
    await laserAt(pc, 0.5, 0.5)
    await ph.click('#remoteBlank')
    await off(pc)
    await ph.waitForTimeout(200)
    await ph.click('#remoteBlank')
    await laserAt(pc, 0.5, 0.5)
    await ph.close()
    await off(pc)
  } finally {
    await ph.close()
    await pc.close()
  }
})
test('断网渲染 PDF 内嵌 JPEG 2000 与 CMYK 色块', async () => {
  const p = await open()
  try {
    await p.context().setOffline(true)
    await p.goto(file)
    await choose(p, 'tests/jpx-cmyk.pdf')
    await p.waitForSelector('#slideSurface canvas')
    const [left, right] = await p.locator('#slideSurface canvas').evaluate((canvas) => {
      const ctx = canvas.getContext('2d')
      const line = ctx.getImageData(0, canvas.height * 0.5, canvas.width, 1).data
      return [0.25, 0.75].map((k) => {
        const i = 4 * Math.floor(canvas.width * k)
        return Array.from(line.slice(i, i + 4))
      })
    })
    assert(left[2] > 210 && left[0] < 35, 'JPEG 2000 ' + left)
    assert(right[0] > 180 && right[1] < 85 && right[2] < 85, 'CMYK ' + right)
  } finally {
    await p.close()
  }
})

if (process.env.PPT_LARGE === '1')
  test('大文稿配对后跨到末页、回退、切换 PDF 并保持手机讲稿', async () => {
    const pc = await open(),
      ph = await open(true)
    try {
      const previews = []
      pc.on('websocket', (ws) =>
        ws.on('framesent', ({ payload }) => {
          if (!payload.includes('preview-meta')) return
          const outer = JSON.parse(payload)
          if (outer.channel === 'preview') {
            const { bytes, mime } = JSON.parse(outer.data)
            previews.push({ bytes, mime })
          }
        }),
      )
      await pc.goto(url)
      await choose(pc, 'tmp/stress.pptx')
      await pc.click('#connectPhoneButton')
      await ph.goto(await decode(pc))
      await linked(pc, ph)
      await waitNote(ph, '这是第 1 页备注')
      const thumbs = () =>
        ph.waitForFunction(() =>
          ['remoteCurrentPreview', 'remoteNextPreview'].every(
            (id) => document.getElementById(id).naturalWidth > 0,
          ),
        )
      await thumbs()
      await pc.keyboard.press('End')
      await slide(pc, 90)
      await waitNote(ph, '这是第 90 页备注')
      await ph.click('#remotePrev')
      await waitNote(ph, '这是第 89 页备注')
      await thumbs()
      await pc.locator('#companionFile').setInputFiles('tmp/stress.pdf')
      await pc.waitForSelector('#companionClear')
      await pc.waitForSelector('#slideSurface canvas')
      await waitNote(ph, '这是第 89 页备注')
      await ph.click('#remoteNext')
      await slide(pc, 90)
      await waitNote(ph, '这是第 90 页备注')
      await pc.keyboard.press('Home')
      await slide(pc, 1)
      await waitNote(ph, '这是第 1 页备注')
      await thumbs()
      assert(previews.length >= 6)
      console.log('最大手机缩略图字节数', Math.max(...previews.map((p) => p.bytes)))
      assert(previews.every((p) => p.bytes < 200000))
    } finally {
      await ph.close()
      await pc.close()
    }
  })

// Serve the exact hosted bundle on its HTTPS origin. The default test only
// bridges signaling frames. WebRTC, encryption and the UI are real browsers.
for (const manual of [false, true]) {
  test(
    '网页版' + (manual ? '六位码与加密中转' : '扫码与直连') + '、核对授权、预览与触控翻页',
    async () => {
      const site = 'https://coolcoldplay.github.io/PPT-Control/'
      const pc = await open(),
        ph = await open(true)
      const frames = [],
        peers = {}
      try {
        for (const p of [pc, ph]) {
          p.setDefaultTimeout(24000)
          // In headless Chrome, emulate a browser with LAN interfaces available.
          // Never request a camera in the app. The PIN case tests blocked LAN.
          if (!manual) await p.context().grantPermissions(['camera'], { origin: new URL(site).origin })
          else
            await p.addInitScript(() => {
              const RTC = window.RTCPeerConnection
              window.RTCPeerConnection = class extends RTC {
                constructor(opts) {
                  super({ ...opts, iceTransportPolicy: 'relay' })
                }
              }
            })
          if (!process.env.PPT_LIVE)
            await p.route(site + '**', (route) =>
              route.fulfill({ path: 'dist/web/index.html', contentType: 'text/html;charset=utf-8' }),
            )
          if (!process.env.PPT_LIVE && !process.env.PPT_RELAY) {
            await p.routeWebSocket('wss://ppt-control-pair.coolcoldplay.workers.dev/**', (ws) => {
              const role = new URL(ws.url()).pathname.slice(1)
              peers[role] = ws
              ws.onMessage((msg) => {
                frames.push(msg)
                peers[role === 'host' ? 'join' : 'host'].send(msg)
              })
              if (role === 'join') {
                peers.host.send('ready')
                ws.send('ready')
              }
            })
          }
        }
        await pc.goto(site)
        assert.equal(await pc.title(), 'PPT Control · 随身演讲者')
        assert.equal(pc.url(), site)
        await shot(pc, 'web')
        await pc.click('#demoButton')
        await slide(pc, 1)
        await pc.click('#connectPhoneButton')
        const qr = await decode(pc)
        assert.equal(qr, site + '#join=' + (await pc.textContent('#manualPin')))
        if (manual) {
          await ph.goto(site)
          await ph.click('#joinButton')
          await ph.fill('#pinInput', await pc.textContent('#manualPin'))
          await ph.click('#pinForm button')
        } else await ph.goto(qr)
        await pc.waitForSelector('#acceptLink')
        assert.equal(await ph.locator('#remoteNotesBody').textContent(), '正在获取备注…')
        assert(!(await ph.isVisible('#remoteView')))
        if (frames.length) assert.equal(frames.length, 2)
        await linked(pc, ph, manual)
        await waitNote(ph, '开场')
        await ph.click('#remoteNext')
        await waitNote(ph, '先停一下')
        await slide(pc, 2)
        await ph.waitForFunction(() => document.querySelector('#remoteCurrentPreview').naturalWidth > 0)
        await ph.waitForFunction(() => document.querySelector('#remoteNextPreview').naturalWidth > 0)
        await shot(ph, manual ? 'web-phone' : 'direct-phone')
        await ph.click('#remotePointer')
        await laserAt(pc, 0.5, 0.5)
        await shot(ph, manual ? 'web-pad' : 'direct-pad')
        await dragPad(ph, [0.2, 0.3], [0.5, 0.6])
        await laserAt(pc, 0.8, 0.8)
        await ph.click('#remotePointer')
        await off(pc)
        if (frames.length) {
          if (manual) assert(frames.length > 4)
          else assert.equal(frames.length, 4)
          assert(frames.every((msg) => /^[A-Za-z0-9+/]+=*$/.test(msg)))
        }
        await pc.click('#connectPhoneButton')
        if (manual && peers.join) await peers.join.close()
        await ph.waitForSelector('#remoteNext:disabled')
        assert(!(await ph.textContent('#remoteNotesBody')).includes('先停一下'))
      } catch (e) {
        for (const p of [pc, ph])
          console.log((await p.innerText('body')).slice(-250).replace(/\d{4,}/g, '…'))
        throw e
      } finally {
        await ph.close()
        await pc.close()
      }
    },
  )
}
