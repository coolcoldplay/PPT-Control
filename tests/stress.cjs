const { chromium } = require('playwright-core')
const { pathToFileURL } = require('url'),
  path = require('path'),
  fs = require('fs'),
  assert = require('node:assert/strict')
;(async () => {
  const browser = await chromium.launch({ channel: 'chromium' })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type()) && !m.text().includes('Canvas2D'))
        console.log(m.type(), m.text().slice(0, 220))
    })
    await page.addInitScript(() => {
      const orig = Blob.prototype.arrayBuffer
      window.reads = []
      Blob.prototype.arrayBuffer = function () {
        reads.push(this.size)
        return orig.call(this)
      }
    })
    const stats = []
    for (const kind of ['pptx', 'pdf']) {
      await page.goto(pathToFileURL(path.resolve('dist/PPT-Control.html')).href)
      const file = path.resolve('tmp/stress.' + kind)
      const start = Date.now()
      await page.locator('#fileInput').setInputFiles(file)
      const ready =
        kind === 'pdf' ? '#slideSurface canvas' : '#slideSurface .pptx-dom-frame [data-shape="7"]'
      const check = async (index) => {
        await page.waitForFunction(
          ([sel, i]) =>
            document.querySelector(sel) && document.querySelector('#slideNumber').value === String(i),
          [ready, index],
          { timeout: 26000 },
        )
        if (kind === 'pptx') {
          await page.waitForFunction(
            (i) =>
              document.querySelector('#slideSurface').textContent.includes('样本 ' + i) &&
              document.querySelector('#slideSurface img')?.naturalWidth === 1920,
            index,
            { timeout: 7000 },
          )
        } else {
          const result = await page.evaluate((i) => {
            const c = document.querySelector('#slideSurface canvas'),
              ctx = c.getContext('2d'),
              p = ctx.getImageData(
                Math.max(1, Math.floor((c.width * (i - 0.6)) / 90)),
                c.height - 4,
                1,
                1,
              ).data
            const beyond = ctx.getImageData(
              Math.min(c.width - 1, Math.floor((c.width * (i + 0.6)) / 90)),
              c.height - 4,
              1,
              1,
            ).data
            return p[0] === 0 && p[2] === 255 && (i === 90 || beyond[0] !== 0 || beyond[2] !== 255)
          }, index)
          assert(result, 'PDF page marker ' + index)
        }
      }
      try {
        await check(1)
        const loaded = Date.now()
        const initial = await page.evaluate(() => ({
          read: Math.round(reads.reduce((a, b) => a + b, 0) / 1048576),
          max: Math.max(...reads),
        }))
        for (let i = 2; i <= 90; i++) {
          await page.keyboard.press('ArrowRight')
          await check(i)
          if (i % 12 === 0) console.log(kind, i, 'pages', Date.now() - start, 'ms')
        }
        await page.keyboard.press('Home')
        await check(1)
        await page.keyboard.press('End')
        await check(90)
        await page.keyboard.press('ArrowLeft')
        await check(89)
        await page.waitForTimeout(340)
        const result = {
          kind,
          bytes: fs.statSync(file).size,
          loadedMs: loaded - start,
          initial,
          totalMs: Date.now() - start,
          thumbs: await page.locator('.thumb-preview > *').count(),
          maxRead: await page.evaluate(() => Math.max(...reads)),
        }
        console.log(result)
        assert(result.thumbs <= 16)
        assert(result.maxRead < fs.statSync(file).size)
        stats.push(result)
      } catch (e) {
        console.error((await page.locator('body').innerText()).slice(-440), errors)
        await page.screenshot({ path: 'tmp/large-' + kind + '.png' })
        throw e
      }
    }
    assert.deepEqual(errors, [])
    fs.writeFileSync('tmp/large-results.json', JSON.stringify(stats, null, 2))
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
