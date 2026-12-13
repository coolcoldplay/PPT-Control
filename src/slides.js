function mimeFor(path) {
  const ext = path.split('.').pop().toLowerCase()
  return (
    {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      webp: 'image/webp',
      bmp: 'image/bmp',
    }[ext] || 'application/octet-stream'
  )
}
function xml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('Invalid OOXML XML')
  return doc
}
function localAll(root, name) {
  return Array.from(root.getElementsByTagNameNS('*', name))
}
function localOne(root, name) {
  return root.getElementsByTagNameNS('*', name)[0] || null
}
function relId(el) {
  return el?.getAttributeNS(REL_NS, 'id') || el?.getAttribute('r:id') || ''
}
function normalizePath(base, target) {
  if (target.startsWith('/')) return target.replace(/^\//, '')
  const parts = (base.slice(0, base.lastIndexOf('/') + 1) + target).split('/')
  const out = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}
function relsPath(path) {
  const i = path.lastIndexOf('/')
  return `${path.slice(0, i + 1)}_rels/${path.slice(i + 1)}.rels`
}
async function readRelationships(pkg, path) {
  const rp = relsPath(path)
  if (!pkg.has(rp)) return new Map()
  const doc = xml(await pkg.text(rp))
  const map = new Map()
  for (const r of localAll(doc, 'Relationship')) {
    const id = r.getAttribute('Id'),
      target = r.getAttribute('Target') || '',
      type = r.getAttribute('Type') || ''
    if (id && !target.startsWith('http')) map.set(id, { target: normalizePath(path, target), type })
  }
  return map
}
function textFromNotesBody(shape) {
  const paras = localAll(shape, 'p'),
    lines = []
  for (const para of paras) {
    const parts = Array.from(para.getElementsByTagName('*'))
      .filter((n) => ['t', 'br', 'tab'].includes(n.localName))
      .map((n) => (n.localName === 'br' ? '\n' : n.localName === 'tab' ? '\t' : n.textContent || ''))
    const line = parts.join('').trimEnd()
    if (line || lines.length) lines.push(line)
  }
  return lines.join('\n').trim()
}
async function extractPptxSpeakerNotes(buffer, slideCount) {
  const notes = Array.from({ length: slideCount }, () => ''),
    pkg = buffer
  try {
    const presPath = 'ppt/presentation.xml'
    if (!pkg.has(presPath)) return notes
    const pres = xml(await pkg.text(presPath)),
      rels = await readRelationships(pkg, presPath),
      paths = []
    const list = localOne(pres, 'sldIdLst')
    if (list)
      for (const id of directChildrenByLocal(list, ['sldId'])) {
        const rel = rels.get(relId(id))
        paths.push(rel?.target || '')
      }
    for (let i = 0; i < Math.min(paths.length, slideCount); i++) {
      const slidePath = paths[i]
      if (!slidePath) continue
      const slideRels = await readRelationships(pkg, slidePath)
      const noteRel = [...slideRels.values()].find((r) => /\/notesSlide$/i.test(r.type))
      if (!noteRel || !pkg.has(noteRel.target)) continue
      const doc = xml(await pkg.text(noteRel.target))
      for (const shape of localAll(doc, 'sp')) {
        const ph = localOne(shape, 'ph')
        if (String(ph?.getAttribute('type') || '').toLowerCase() !== 'body') continue
        const text = textFromNotesBody(shape)
        if (text) {
          notes[i] = text
          break
        }
      }
    }
  } catch (error) {
    console.warn('[speaker notes]', error)
  } finally {
    pkg.cleanup()
  }
  return notes
}
function colorFromNode(node, theme, defaultColor = 'transparent') {
  if (!node) return defaultColor
  const srgb = localOne(node, 'srgbClr')
  if (srgb?.getAttribute('val')) return `#${srgb.getAttribute('val').slice(0, 6)}`
  const sys = localOne(node, 'sysClr')
  if (sys) return `#${(sys.getAttribute('lastClr') || '000000').slice(0, 6)}`
  const scheme = localOne(node, 'schemeClr')
  if (scheme) {
    const k = scheme.getAttribute('val')
    return theme[k] || theme[k === 'tx1' ? 'dk1' : k === 'bg1' ? 'lt1' : k] || defaultColor
  }
  const prst = localOne(node, 'prstClr')
  if (prst?.getAttribute('val')) return presetColor(prst.getAttribute('val'))
  return defaultColor
}
function presetColor(v) {
  const m = {
    black: '#000',
    white: '#fff',
    red: '#f00',
    blue: '#00f',
    green: '#008000',
    yellow: '#ff0',
    gray: '#808080',
    grey: '#808080',
    orange: '#ffa500',
    purple: '#800080',
  }
  return m[v] || v || '#000'
}
function parseTheme(doc) {
  const theme = { ...THEME_FALLBACK }
  const scheme = localOne(doc, 'clrScheme')
  if (scheme)
    for (const child of Array.from(scheme.children)) {
      theme[child.localName] = colorFromNode(child, theme, theme[child.localName] || '#000')
    }
  return theme
}
function parseSlideSize(doc) {
  const s = localOne(doc, 'sldSz')
  if (!s) return { ...DEFAULT_SLIDE }
  return {
    cx: Number(s.getAttribute('cx')) || DEFAULT_SLIDE.cx,
    cy: Number(s.getAttribute('cy')) || DEFAULT_SLIDE.cy,
  }
}
function getPh(shape) {
  const ph = localOne(shape, 'ph')
  if (!ph) return null
  return { idx: ph.getAttribute('idx') || '', type: ph.getAttribute('type') || 'body' }
}
function shapeKey(shape) {
  const ph = getPh(shape)
  return ph ? `${ph.idx ? 'i:' + ph.idx : 't:' + ph.type}` : ''
}
function getXfrm(shape) {
  let spPr = null
  for (const c of Array.from(shape.children)) {
    if (['spPr', 'grpSpPr'].includes(c.localName)) {
      spPr = c
      break
    }
  }
  const x = spPr ? localOne(spPr, 'xfrm') : localOne(shape, 'xfrm')
  if (!x) return null
  const off = localOne(x, 'off'),
    ext = localOne(x, 'ext')
  if (!off || !ext) return null
  return {
    x: Number(off.getAttribute('x')) || 0,
    y: Number(off.getAttribute('y')) || 0,
    cx: Number(ext.getAttribute('cx')) || 0,
    cy: Number(ext.getAttribute('cy')) || 0,
    rot: (Number(x.getAttribute('rot')) || 0) / 60000,
    flipH: x.getAttribute('flipH') === '1',
    flipV: x.getAttribute('flipV') === '1',
  }
}
function collectPlaceholderGeometry(doc) {
  const m = new Map()
  for (const sp of [...localAll(doc, 'sp'), ...localAll(doc, 'pic')]) {
    const k = shapeKey(sp),
      x = getXfrm(sp)
    if (k && x && !m.has(k)) m.set(k, x)
  }
  return m
}
function bgColor(doc, theme) {
  const bg = localOne(doc, 'bg')
  if (!bg) return null
  const bgPr = localOne(bg, 'bgPr')
  if (bgPr) {
    const solid = localOne(bgPr, 'solidFill')
    if (solid) return colorFromNode(solid, theme, '#fff')
  }
  return null
}
function directChildrenByLocal(root, names) {
  return Array.from(root.children || []).filter((c) => names.includes(c.localName))
}

async function ensurePptxSvgLib() {
  if (state.pptxLib) return state.pptxLib
  const urls = {}
  const make = async (key, replacements = {}, transform = null) => {
    let code = await StandaloneAssets.textAsync('pptx-svg', key)
    for (const [specifier, url] of Object.entries(replacements)) {
      code = code.split(`'${specifier}'`).join(`'${url}'`).split(`"${specifier}"`).join(`"${url}"`)
    }
    if (transform) code = transform(code)
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    urls[key] = url
    return url
  }
  const patchRendererForEmbeddedWasm = (code) => {
    const pattern = /new URL\(\s*(['"])\.\/main\.wasm\1\s*,\s*import\.meta\.url\s*\)\.href/g
    let count = 0
    const patched = code.replace(pattern, () => {
      count++
      return "'data:application/wasm;base64,'"
    })
    if (count !== 1) throw new Error(`PPTX_WASM_URL_PATCH_FAILED:${count}`)
    return patched
  }
  try {
    const utils = await make('utils'),
      emf = await make('emf'),
      fonts = await make('fonts'),
      wasmCompat = await make('wasm-compat'),
      wmf = await make('wmf'),
      editing = await make('editing')
    const zip = await make('zip', { './utils.js': utils })
    const renderer = await make(
      'renderer',
      {
        './utils.js': utils,
        './emf-converter.js': emf,
        './wmf-converter.js': wmf,
        './wasm-compat.js': wasmCompat,
        './zip.js': zip,
        './font-fallbacks.js': fonts,
      },
      patchRendererForEmbeddedWasm,
    )
    const index = await make('index', {
      './pptx-renderer.js': renderer,
      './font-fallbacks.js': fonts,
      './utils.js': utils,
      './zip.js': zip,
      './wasm-compat.js': wasmCompat,
      './emf-converter.js': emf,
      './wmf-converter.js': wmf,
      './editing-helpers.js': editing,
    })
    const lib = await import(index)
    if (!lib?.PptxRenderer) throw new Error('PPTX_SVG_INVALID')
    state.pptxModuleUrls = Object.values(urls)
    state.pptxLib = lib
    return lib
  } catch (error) {
    Object.values(urls).forEach((url) => URL.revokeObjectURL(url))
    console.error('[pptx-svg]', error)
    throw new Error('PPTX_ENGINE_FAILED')
  }
}
function patchPptxRendererTextColorPrecedence(source) {
  // @aiden0z/pptx-renderer 1.2.4 can let a shape-level fontRef color
  // override a resolved paragraph defRPr / run color. PowerPoint gives the
  // resolved paragraph/run color precedence, so patch the pinned browser
  // module in memory before importing it. Keep the patch exact and fail soft.
  const oldExpr =
    'i != null && i.fontRefColor ? Q = tt ? H.color : i.fontRefColor : i != null && i.cellTextColor && !tt ? Q = i.cellTextColor : Q = H.color'
  const newExpr =
    'i != null && i.fontRefColor ? Q = H.color ?? i.fontRefColor : i != null && i.cellTextColor && !tt ? Q = H.color ?? i.cellTextColor : Q = H.color'
  if (!source.includes(oldExpr)) {
    console.warn('[pptx-renderer] text-color compatibility patch was not applied')
    return source
  }
  return source.replace(oldExpr, newExpr)
}
async function ensurePptxHiFiLib() {
  if (state.pptxHiFiLib) return state.pptxHiFiLib
  let moduleUrl = ''
  try {
    const source = prepareRenderer(
      patchPptxRendererTextColorPrecedence(await StandaloneAssets.textAsync('pptx-renderer', 'browser')),
    )
    moduleUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const lib = await import(moduleUrl)
    if (!lib?.parseZipLazyMedia || !lib?.buildPresentation || !lib?.renderSlide)
      throw new Error('PPTX_RENDERER_INVALID')
    state.pptxHiFiLib = lib
    return lib
  } catch (error) {
    console.error('[pptx-renderer]', error)
    throw new Error('PPTX_HIFI_ENGINE_FAILED')
  } finally {
    if (moduleUrl) URL.revokeObjectURL(moduleUrl)
  }
}
async function analyzePptxCompatibility(buffer, engine, slideCount) {
  const compat = []
  compat.motion = []
  let pkg = null
  try {
    pkg = buffer
    const presPath = 'ppt/presentation.xml'
    if (!pkg.has(presPath)) return compat
    const pres = xml(await pkg.text(presPath)),
      rels = await readRelationships(pkg, presPath),
      paths = []
    const lst = localOne(pres, 'sldIdLst')
    if (lst)
      for (const id of directChildrenByLocal(lst, ['sldId'])) {
        const rel = rels.get(relId(id))
        paths.push(rel?.target || '')
      }
    for (let i = 0; i < Math.min(paths.length, slideCount); i++) {
      if (!pkg.has(paths[i])) continue
      const doc = xml(await pkg.text(paths[i])),
        root = doc.documentElement
      const show = String(root?.getAttribute('show') || '').toLowerCase()
      if (localOne(doc, 'timing') || localOne(doc, 'transition')) {
        if (engine === 'hifi') {
          const plan = readMotion(doc)
          compat.motion[i] = plan
          if (plan.approximate)
            compat.push({ slide: i, type: 'motion', label: '部分动画或转场将简化，请预演核对' })
        } else compat.push({ slide: i, type: 'motion', label: '兼容渲染下此页为静态画面' })
      }
      if (localAll(doc, 'audio').length || localAll(doc, 'audioFile').length)
        compat.push({ slide: i, type: 'audio', label: '音频无法播放' })
      if (localAll(doc, 'video').length || localAll(doc, 'videoFile').length)
        compat.push({ slide: i, type: 'video', label: '视频仅显示封面' })
      if (show === '0' || show === 'false' || show === 'off' || show === 'no')
        compat.push({ slide: i, type: 'hidden', label: '原稿中隐藏的幻灯片，本页会显示' })
    }
    if (engine === 'fallback' && Array.from(pkg.entries.keys()).some((x) => x.startsWith('ppt/fonts/')))
      compat.push({ slide: 0, type: 'fonts', label: '嵌入字体可能被替换' })
  } catch (error) {
    console.warn('[PPTX compatibility scan]', error)
  } finally {
    pkg?.cleanup()
  }
  return compat
}
function sanitizeRenderedSvg(svg) {
  for (const bad of Array.from(svg.querySelectorAll('script,iframe,object,embed'))) bad.remove()
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of Array.from(el.attributes || [])) {
      const name = attr.name.toLowerCase(),
        value = String(attr.value || '').trim()
      if (name.startsWith('on')) el.removeAttribute(attr.name)
      if ((name === 'href' || name === 'xlink:href') && /^(?:https?:|file:|javascript:)/i.test(value))
        el.removeAttribute(attr.name)
    }
  }
}
function pptxDomScale(width, height, thumb = false, frame = null) {
  if (thumb) {
    const host = frame?.parentElement,
      targetW = Math.max(1, host?.clientWidth || 132),
      targetH = Math.max(1, host?.clientHeight || Math.round((targetW * height) / Math.max(1, width)))
    return Math.max(0.02, Math.min(targetW / Math.max(1, width), targetH / Math.max(1, height)))
  }
  const stage = $('#stageShell'),
    rect = stage?.getBoundingClientRect?.() || { width: 1000, height: 700 }
  const maxW = Math.max(260, (rect.width || 1000) - 4),
    maxH = Math.max(180, (document.fullscreenElement ? window.innerHeight : rect.height || 720) - 4)
  return Math.max(0.02, Math.min(maxW / Math.max(1, width), maxH / Math.max(1, height)))
}
function fitPptxDomFrame(frame) {
  if (!frame?.classList?.contains('pptx-dom-frame')) return
  const width = Number(frame.dataset.pptxWidth) || 960,
    height = Number(frame.dataset.pptxHeight) || 540,
    thumb = frame.classList.contains('pptx-thumb-frame'),
    scale = pptxDomScale(width, height, thumb, frame),
    inner = frame.firstElementChild
  frame.style.width = `${Math.max(1, Math.round(width * scale))}px`
  frame.style.height = `${Math.max(1, Math.round(height * scale))}px`
  if (inner) {
    inner.style.transform = `scale(${scale})`
    inner.style.transformOrigin = 'top left'
    inner.style.pointerEvents = 'none'
  }
}
function refitPptxCurrent() {
  if (state.phase !== 'ready' || state.kind !== 'pptx') return
  const frame = $('#slideSurface .pptx-dom-frame:not(.pptx-thumb-frame)')
  if (frame) fitPptxDomFrame(frame)
}
function officeFontAliases(name) {
  const n = String(name || '').trim(),
    k = n
      .toLowerCase()
      .replace(/[（(]\s*/g, ' ')
      .replace(/\s*[）)]/g, '')
      .replace(/\s+/g, ' ')
  const aliases = {
    微软雅黑: ['Microsoft YaHei', '微软雅黑', 'PingFang SC', 'Noto Sans CJK SC'],
    'microsoft yahei': ['Microsoft YaHei', '微软雅黑', 'PingFang SC', 'Noto Sans CJK SC'],
    'microsoft yahei ui': ['Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC'],
    黑体: ['SimHei', '黑体', 'Heiti SC', 'PingFang SC'],
    simhei: ['SimHei', '黑体', 'Heiti SC', 'PingFang SC'],
    宋体: ['SimSun', '宋体', 'Songti SC', 'Noto Serif CJK SC'],
    simsun: ['SimSun', '宋体', 'Songti SC', 'Noto Serif CJK SC'],
    等线: ['DengXian', '等线', 'Microsoft YaHei', 'PingFang SC'],
    dengxian: ['DengXian', '等线', 'Microsoft YaHei', 'PingFang SC'],
    '苹方-简': ['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC'],
    'pingfang sc': ['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC'],
    楷体: ['KaiTi', '楷体', 'Kaiti SC', 'STKaiti'],
    仿宋: ['FangSong', '仿宋', 'STFangsong', 'Songti SC'],
    游ゴシック: ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    '游ゴシック light': ['Yu Gothic Light', '游ゴシック Light', 'Yu Gothic'],
    '游ゴシック medium': ['Yu Gothic Medium', '游ゴシック Medium', 'Yu Gothic'],
    '游ゴシック 見出し': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    '游ゴシック 本文': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    'yu gothic': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    'yu gothic light': ['Yu Gothic Light', '游ゴシック Light', 'Yu Gothic'],
    'yu gothic headings': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    'yu gothic heading': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    'yu gothic body': ['Yu Gothic', '游ゴシック', 'Yu Gothic UI'],
    メイリオ: ['Meiryo', 'メイリオ'],
    'メイリオ 見出し': ['Meiryo', 'メイリオ'],
    'メイリオ 本文': ['Meiryo', 'メイリオ'],
    meiryo: ['Meiryo', 'メイリオ'],
    'meiryo headings': ['Meiryo', 'メイリオ'],
    'meiryo heading': ['Meiryo', 'メイリオ'],
    'meiryo body': ['Meiryo', 'メイリオ'],
    'ｍｓ ｐゴシック': ['MS PGothic', 'ＭＳ Ｐゴシック', 'Meiryo'],
    'ms pgothic': ['MS PGothic', 'ＭＳ Ｐゴシック', 'Meiryo'],
    'ｍｓ ゴシック': ['MS Gothic', 'ＭＳ ゴシック', 'Meiryo'],
    'ms gothic': ['MS Gothic', 'ＭＳ ゴシック', 'Meiryo'],
    'ヒラギノ角ゴ pro': ['Hiragino Kaku Gothic ProN', 'ヒラギノ角ゴ Pro'],
    'hiragino kaku gothic pron': ['Hiragino Kaku Gothic ProN', 'ヒラギノ角ゴ Pro'],
    'noto sans jp': ['Noto Sans JP', 'Noto Sans CJK JP'],
  }
  return aliases[k] || [n]
}
function cssFontToken(name) {
  return /^[a-z-]+$/i.test(name) &&
    ['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy'].includes(name.toLowerCase())
    ? name
    : `"${String(name).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}
function splitCssFontFamily(value) {
  const out = []
  for (const token of String(value || '').split(',')) {
    const clean = token.trim().replace(/^['"]|['"]$/g, '')
    if (clean) out.push(clean)
  }
  return out
}
function normalizeOfficeFontStack(value) {
  const out = []
  for (const token of splitCssFontFamily(value)) {
    for (const alias of officeFontAliases(token)) {
      if (alias && !out.some((x) => x.toLowerCase() === alias.toLowerCase())) out.push(alias)
    }
  }
  return out
}
function themeForSlide(presentation, index = 0) {
  if (!presentation) return null
  const layoutPath =
    presentation.slideToLayout?.get?.(index) || presentation.slides?.[index]?.layoutIndex || ''
  const masterPath = layoutPath ? presentation.layoutToMaster?.get?.(layoutPath) : ''
  const themePath = masterPath ? presentation.masterToTheme?.get?.(masterPath) : ''
  if (themePath) {
    const theme = presentation.themes?.get?.(themePath)
    if (theme) return theme
  }
  const first = presentation.themes?.values?.().next?.()
  return first && !first.done ? first.value : null
}
function themeJapaneseFont(theme, major = false) {
  const f = major ? theme?.majorFont : theme?.minorFont
  return String(f?.scripts?.Jpan || f?.ea || '').trim()
}
async function preparePptxThemeFonts(presentation, index = 0) {
  const fonts = document.fonts
  if (!fonts?.load) return
  const theme = themeForSlide(presentation, index)
  if (!theme) return
  const names = []
  for (const raw of [themeJapaneseFont(theme, true), themeJapaneseFont(theme, false)])
    for (const name of officeFontAliases(raw)) {
      if (name && !names.some((x) => x.toLowerCase() === name.toLowerCase())) names.push(name)
    }
  if (!names.length) return
  const sample = 'テスト てすと 日本語 ABC'
  const jobs = []
  for (const name of names.slice(0, 4)) {
    const token = cssFontToken(name)
    jobs.push(fonts.load(`16px ${token}`, sample))
    jobs.push(fonts.load(`42px ${token}`, sample))
  }
  const timeout = new Promise((r) => setTimeout(r, 700))
  try {
    await Promise.race([Promise.allSettled(jobs), timeout])
  } catch {}
}
async function settlePptxTextLayout() {
  const twice = () =>
    new Promise((r) => {
      if (typeof requestAnimationFrame === 'function')
        requestAnimationFrame(() => requestAnimationFrame(r))
      else setTimeout(r, 0)
    })
  await twice()
  try {
    if (document.fonts?.ready)
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 500))])
  } catch {}
  await twice()
}
function japaneseFontCompatibilityStack(value, text, presentation, slideIndex = 0) {
  const base = normalizeOfficeFontStack(value),
    current = base.join(', '),
    hasJapanese = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/
  if (!hasJapanese.test(String(text || ''))) return base
  const theme = themeForSlide(presentation, slideIndex)
  if (!theme) return base
  const majorJa = themeJapaneseFont(theme, true),
    minorJa = themeJapaneseFont(theme, false)
  if (!majorJa && !minorJa) return base
  const knownJapanese =
    /yu gothic|游ゴシック|yu mincho|游明朝|meiryo|メイリオ|ms p?gothic|ｍｓ [ｐp]?ゴシック|ms mincho|ｍｓ 明朝|hiragino|noto (?:sans|serif) (?:jp|cjk jp)|source han (?:sans|serif) jp/i
  if (knownJapanese.test(current)) return base
  const lower = current.toLowerCase(),
    majorLatin = String(theme.majorFont?.latin || '').toLowerCase(),
    minorLatin = String(theme.minorFont?.latin || '').toLowerCase(),
    latinFallback = /aptos|calibri|carlito|arial|helvetica|system-ui|sans-serif/i,
    useMajor = (majorLatin && lower.includes(majorLatin)) || /aptos display|calibri light/.test(lower),
    isThemeLatin =
      (majorLatin && lower.includes(majorLatin)) || (minorLatin && lower.includes(minorLatin))
  if (current && !isThemeLatin && !latinFallback.test(lower)) return base
  const ja = useMajor ? majorJa || minorJa : minorJa || majorJa
  if (!ja) return base
  const stack = [...officeFontAliases(ja), 'Meiryo', 'Noto Sans JP', 'sans-serif']
  for (const part of base)
    if (!stack.some((x) => x.toLowerCase() === part.toLowerCase())) stack.push(part)
  return stack
}
function applyJapaneseFontCompatibility(root, presentation, slideIndex = 0) {
  if (!root) return
  for (const el of Array.from(root.querySelectorAll('span'))) {
    const current = String(el.style.fontFamily || ''),
      stack = japaneseFontCompatibilityStack(current, el.textContent || '', presentation, slideIndex),
      before = splitCssFontFamily(current)
    if (
      stack.length &&
      (stack.length !== before.length ||
        stack.some((x, i) => x.toLowerCase() !== (before[i] || '').toLowerCase()))
    )
      el.style.fontFamily = stack.map(cssFontToken).join(', ')
  }
}
const OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
function patchSvgOnlyPictures(slide) {
  let patched = 0
  for (const node of slide?.nodes || []) {
    const root = node?.source?.element
    if (!root?.getElementsByTagNameNS) continue
    const blips = root.getElementsByTagNameNS('*', 'blip')
    for (const blip of Array.from(blips)) {
      const existing =
        blip.getAttributeNS(OFFICE_REL_NS, 'embed') ||
        blip.getAttribute('r:embed') ||
        blip.getAttribute('embed')
      if (existing) continue
      const svgBlips = blip.getElementsByTagNameNS('*', 'svgBlip')
      for (const svgBlip of Array.from(svgBlips)) {
        const rid =
          svgBlip.getAttributeNS(OFFICE_REL_NS, 'embed') ||
          svgBlip.getAttribute('r:embed') ||
          svgBlip.getAttribute('embed')
        if (!rid) continue
        blip.setAttributeNS(OFFICE_REL_NS, 'r:embed', rid)
        patched++
        break
      }
    }
    if (node.nodeType === 'picture' && !node.blipEmbed) {
      const blip = node.source?.child?.('blipFill')?.child?.('blip')
      const rid = blip?.attr?.('embed') ?? blip?.attr?.('r:embed')
      if (rid) node.blipEmbed = rid
    }
  }
  return patched
}
function wrapPptxDom(element, width, height, thumb = false) {
  const frame = document.createElement('div')
  frame.className = `pptx-dom-frame${thumb ? ' pptx-thumb-frame' : ''}`
  frame.dataset.pptxWidth = String(width)
  frame.dataset.pptxHeight = String(height)
  frame.setAttribute('role', thumb ? 'presentation' : 'img')
  if (!thumb)
    frame.setAttribute('aria-label', `${state.file?.name || 'Presentation'} - ${state.current + 1}`)
  frame.append(element)
  fitPptxDomFrame(frame)
  return frame
}
class PptxRenderGate {
  constructor() {
    this.busy = false
    this.high = []
    this.low = []
    this.cancelled = false
  }
  run(priority, task) {
    if (this.cancelled) return Promise.reject(new Error('STALE'))
    return new Promise((resolve, reject) => {
      ;(priority === 'main' ? this.high : this.low).push({ task, resolve, reject })
      this.pump()
    })
  }
  pump() {
    if (this.busy || this.cancelled) return
    const job = this.high.shift() || this.low.shift()
    if (!job) return
    this.busy = true
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        this.busy = false
        this.pump()
      })
  }
  cancel() {
    this.cancelled = true
    const error = new Error('STALE')
    for (const queue of [this.high, this.low]) for (const job of queue.splice(0)) job.reject(error)
  }
}
class HiFiPptxDeck {
  constructor(lib, presentation, compat, title) {
    this.lib = lib
    this.presentation = presentation
    this.slides = Array.from({ length: presentation.slides.length }, (_, i) => i)
    this.compat = compat
    this.title = title
    this.engine = 'hifi'
    this.mediaUrlCache = new Map()
    this.mainHandle = null
    this.thumbHandles = new Map()
    this.renderErrors = new Map()
    this.renderGate = new PptxRenderGate()
    this.initialConnectedPassPending = true
    this.preparedFontSlides = new Set()
    this.disposed = false
    this.width = Number(presentation.width) || 960
    this.height = Number(presentation.height) || 540
  }
  recordError(index, nodeId, error) {
    let m = this.renderErrors.get(index)
    if (!m) {
      m = new Map()
      this.renderErrors.set(index, m)
    }
    const key = String(nodeId || 'unknown')
    if (!m.has(key)) {
      m.set(key, error)
      console.warn(`[PPTX slide ${index + 1} / ${key}]`, error)
    }
  }
  errorSlides() {
    return [...this.renderErrors.entries()].filter(([, m]) => m.size).map(([i]) => i)
  }
  cleanup() {
    this.disposed = true
    this.renderGate?.cancel?.()
    try {
      this.mainHandle?.dispose?.()
    } catch {}
    this.mainHandle = null
    for (const h of this.thumbHandles.values())
      try {
        h?.dispose?.()
      } catch {}
    this.thumbHandles.clear()
    for (const url of this.mediaUrlCache.values())
      try {
        URL.revokeObjectURL(url)
      } catch {}
    this.mediaUrlCache.clear()
    this.renderErrors.clear()
    this.preparedFontSlides.clear()
    this.presentation = null
    this.lib = null
  }
  async render(index, thumb = false) {
    return this.renderGate.run(thumb ? 'thumb' : 'main', () => this.renderUnlocked(index, thumb))
  }
  needsInitialConnectedPass() {
    return this.initialConnectedPassPending
  }
  finishInitialConnectedPass() {
    this.initialConnectedPassPending = false
  }
  async settleAttachedMain(frame, index) {
    if (this.disposed || !frame?.isConnected || !this.presentation) return
    const root = frame.firstElementChild
    if (root) applyJapaneseFontCompatibility(root, this.presentation, index)
    await settlePptxTextLayout()
    if (this.disposed || !frame?.isConnected) return
    if (root) applyJapaneseFontCompatibility(root, this.presentation, index)
  }
  async renderUnlocked(index, thumb = false) {
    if (this.disposed || !this.presentation || !this.lib) return null
    if (!thumb && !this.preparedFontSlides.has(index)) {
      this.preparedFontSlides.add(index)
      await preparePptxThemeFonts(this.presentation, index)
    }
    if (this.disposed || !this.presentation || !this.lib) return null
    const slide = this.presentation.slides[index]
    if (!slide) throw new Error('PPTX_SLIDE_MISSING')
    try {
      this.lib.materializeSlideNodes?.(this.presentation, slide)
      const count = patchSvgOnlyPictures(slide)
      if (count)
        console.info(`[PPTX slide ${index + 1}] restored ${count} SVG-only Office icon reference(s)`)
    } catch (error) {
      console.warn('[PPTX SVG icon compatibility patch]', error)
    }
    if (thumb) {
      const previous = this.thumbHandles.get(index)
      if (previous)
        try {
          previous.dispose()
        } catch {}
    } else {
      if (this.mainHandle)
        try {
          this.mainHandle.dispose()
        } catch {}
      this.mainHandle = null
    }
    let handle
    try {
      handle = this.lib.renderSlide(this.presentation, slide, {
        mediaUrlCache: this.mediaUrlCache,
        pdfjs: false,
        onNodeError: (nodeId, error) => this.recordError(index, nodeId, error),
      })
    } catch (error) {
      this.recordError(index, '__slide__', error)
      throw error
    }
    if (!handle?.element) throw new Error('PPTX_RENDER_FAILED')
    const stagingHost = document.createElement('div')
    stagingHost.style.cssText = `position:fixed;left:-100000px;top:0;width:${this.width}px;height:${this.height}px;overflow:hidden;pointer-events:none;contain:layout paint style;`
    stagingHost.append(handle.element)
    document.body.append(stagingHost)
    try {
      try {
        await handle.ready
      } catch (error) {
        this.recordError(index, '__async__', error)
      }
      if (this.disposed) {
        try {
          handle.dispose?.()
        } catch {}
        return null
      }
      applyJapaneseFontCompatibility(handle.element, this.presentation, index)
      if (thumb) this.thumbHandles.set(index, handle)
      else this.mainHandle = handle
      const frame = wrapPptxDom(handle.element, this.width, this.height, thumb)
      let released = false
      frame.dispose = () => {
        if (released) return
        released = true
        if (this.mainHandle === handle) this.mainHandle = null
        if (this.thumbHandles.get(index) === handle) this.thumbHandles.delete(index)
        try {
          handle.dispose?.()
        } catch {}
      }
      if (thumb) frame.removeAttribute('aria-label')
      return frame
    } finally {
      stagingHost.remove()
    }
  }
}
class PptxSvgDeck {
  constructor(renderer, count, compat, title) {
    this.renderer = renderer
    this.slides = Array.from({ length: count }, (_, i) => i)
    this.compat = compat
    this.title = title
    this.cache = new Map()
    this.engine = 'fallback'
    this.renderErrors = new Map()
  }
  cleanup() {
    this.cache.clear()
    this.renderer = null
  }
  errorSlides() {
    return []
  }
  async render(index, thumb = false) {
    if (!this.renderer) return null
    let source = this.cache.get(index)
    if (!source) {
      source = this.renderer.renderSlideSvg(index)
      if (typeof source !== 'string' || !source.includes('<svg')) throw new Error('PPTX_RENDER_FAILED')
      this.cache.set(index, source)
    }
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
    if (doc.querySelector('parsererror')) throw new Error('PPTX_SVG_INVALID')
    const svg = document.importNode(doc.documentElement, true)
    sanitizeRenderedSvg(svg)
    svg.classList.add('pptx-svg-slide')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', `${this.title} - ${index + 1}`)
    if (!svg.getAttribute('viewBox')) {
      const w = parseFloat(svg.getAttribute('width')) || 1280,
        h = parseFloat(svg.getAttribute('height')) || 720
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    }
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
    if (thumb) {
      svg.style.width = '132px'
      svg.style.height = 'auto'
      svg.removeAttribute('aria-label')
    }
    return svg
  }
}
async function loadPptxHiFi(buffer, file, generation) {
  const lib = await ensurePptxHiFiLib()
  if (generation !== state.generation) throw new Error('STALE')
  const files = await lib.parseZipLazyMedia(buffer, {
    maxEntries: 32000,
    maxTotalUncompressedBytes: 4 * 1024 * MiB,
    maxMediaBytes: 3 * 1024 * MiB,
    maxConcurrency: 6,
  })
  if (generation !== state.generation) throw new Error('STALE')
  const presentation = lib.buildPresentation(files, { lazySlides: true })
  if (generation !== state.generation) throw new Error('STALE')
  const count = Number(presentation?.slides?.length) || 0
  if (!count) throw new Error('No slides found')
  const compat = await analyzePptxCompatibility(buffer, 'hifi', count)
  return new HiFiPptxDeck(lib, presentation, compat, file.name)
}
async function loadPptxFallback(buffer, file, generation, { withCompatibility = true } = {}) {
  const lib = await ensurePptxSvgLib()
  if (generation !== state.generation) throw new Error('STALE')
  const renderer = new lib.PptxRenderer({
    logLevel: 'error',
    fontFallbacks: {
      Calibri: ['Arial', 'Noto Sans JP', 'sans-serif'],
      Aptos: ['Arial', 'Noto Sans JP', 'sans-serif'],
      'Yu Gothic': ['Yu Gothic', 'Meiryo', 'Noto Sans JP', 'sans-serif'],
      'ＭＳ Ｐゴシック': ['MS PGothic', 'Meiryo', 'Noto Sans JP', 'sans-serif'],
    },
  })
  const wasm = await StandaloneAssets.bytesAsync('pptx-svg', 'wasm')
  await renderer.init(wasm)
  if (generation !== state.generation) throw new Error('STALE')
  const result = await renderer.loadPptx(buffer.slice(0))
  if (generation !== state.generation) throw new Error('STALE')
  const count = Number(result?.slideCount) || Number(renderer.getSlideCount?.()) || 0
  if (!count) throw new Error('No slides found')
  const compat = withCompatibility ? await analyzePptxCompatibility(buffer, 'fallback', count) : []
  return new PptxSvgDeck(renderer, count, compat, file.name)
}
async function loadPptx(file, generation) {
  const buffer = await ZipPackage.open(file)
  if (generation !== state.generation) throw new Error('STALE')
  let deck
  try {
    deck = await loadPptxHiFi(buffer, file, generation)
  } catch (primaryError) {
    if (primaryError?.message === 'STALE') throw primaryError
    console.warn('[PPTX high-fidelity renderer failed; trying fallback]', primaryError)
    try {
      if (
        file.size > 128 * MiB ||
        primaryError.message === 'ZIP_LIMIT' ||
        primaryError.message?.includes('zip limit')
      )
        throw primaryError
      deck = await loadPptxFallback(await file.arrayBuffer(), file, generation, {
        withCompatibility: false,
      })
      deck.compat = await analyzePptxCompatibility(buffer, 'fallback', deck.slides.length)
    } catch (fallbackError) {
      if (fallbackError?.message === 'STALE') throw fallbackError
      console.error('[PPTX fallback renderer]', fallbackError)
      throw new Error('PPTX_ENGINE_FAILED')
    }
  }
  if (generation !== state.generation) throw new Error('STALE')
  deck.motion = deck.compat.motion || []
  deck.notes = await extractPptxSpeakerNotes(buffer, deck.slides.length)
  return deck
}

function pdfEmbeddedKey(kind, filename) {
  const prefix = kind === 'cMapUrl' ? 'cmap' : kind === 'standardFontDataUrl' ? 'font' : ''
  if (!prefix) return ''
  return `${prefix}-${String(filename || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')}`
}
class EmbeddedPdfBinaryDataFactory {
  constructor({ cMapUrl = null, standardFontDataUrl = null, wasmUrl = null } = {}) {
    this.cMapUrl = cMapUrl
    this.standardFontDataUrl = standardFontDataUrl
    this.wasmUrl = wasmUrl
  }
  async fetch({ kind, filename }) {
    if (kind === 'wasmUrl' && Object.hasOwn(PDF_ASSETS, filename))
      return base64ToBytes(PDF_ASSETS[filename])
    const key = pdfEmbeddedKey(kind, filename)
    if (!key || !StandaloneAssets.has('pdfjs-dist', key))
      throw new Error(`Embedded PDF.js asset missing: ${kind}/${filename}`)
    return await StandaloneAssets.bytesAsync('pdfjs-dist', key)
  }
}
function installMapCompatibility() {
  if (typeof Map.prototype.getOrInsertComputed !== 'function') {
    Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value: function (key, callback) {
        if (this.has(key)) return this.get(key)
        const value = callback(key)
        this.set(key, value)
        return value
      },
    })
  }
}
// A module worker with a blob:null URL can fail asynchronously on file://.
// This pinned PDF.js build has one export and no static imports. Start its
// classic-worker equivalent, and wait for the PDF.js ready handshake before use.
async function pdfWorkerPort() {
  let port, url
  try {
    const raw = new TextDecoder().decode(await StandaloneAssets.bytesAsync('pdfjs-dist', 'worker'))
    const footer = 'export { WorkerMessageHandler };'
    if (!raw.includes(footer)) return null
    // qcms and the CMYK profile are normally fetched synchronously by the
    // worker. Keep all resolution local, including on file:// and air-gapped PCs.
    const inline = (name) =>
      'Uint8Array.from(atob("' + PDF_ASSETS[name] + '"),c=>c.charCodeAt(0)).buffer'
    const worker = raw
      .slice(0, raw.lastIndexOf(footer))
      .replaceAll('import.meta.url', 'self.location.href')
      .replace(
        'if (!useWorkerFetch) {\n      this.#useWasm = false;',
        'if (!useWasm) {\n      this.#useWasm = false;',
      )
      .replace('fetchSync(`${this.#wasmUrl}qcms_bg.wasm`)', () => inline('qcms_bg.wasm'))
      .replace('fetchSync(`${CmykICCBasedCS.#iccUrl}CGATS001Compat-v2-micro.icc`)', () =>
        inline('CGATS001Compat-v2-micro.icc'),
      )
    url = URL.createObjectURL(
      new Blob(
        ["'use strict';\n", String(installMapCompatibility), '\ninstallMapCompatibility();\n', worker],
        { type: 'text/javascript' },
      ),
    )
    port = new Worker(url)
    const ready = await new Promise((resolve) => {
      const timer = setTimeout(() => done(false), 4500)
      const done = (ok) => {
        clearTimeout(timer)
        port.onmessage = port.onerror = null
        resolve(ok)
      }
      port.onmessage = (e) => {
        if (e.data?.action === 'ready') done(true)
      }
      port.onerror = (e) => {
        e.preventDefault()
        done(false)
      }
    })
    if (ready) return port
  } catch {
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
  port?.terminate()
  return null
}

let pdfEngineLoading
async function ensurePdfJs() {
  if (!pdfEngineLoading)
    pdfEngineLoading = loadPdfEngine().catch((err) => {
      pdfEngineLoading = null
      throw err
    })
  return pdfEngineLoading
}
async function loadPdfEngine() {
  installMapCompatibility()
  if (state.pdfLib) return state.pdfLib
  try {
    const lib = await StandaloneAssets.importModule('pdfjs-dist', 'pdf')
    if (!lib?.getDocument) throw new Error('PDFJS_INVALID')
    const port = await pdfWorkerPort()
    if (port) lib.GlobalWorkerOptions.workerPort = port
    else {
      const worker = await StandaloneAssets.importModule('pdfjs-dist', 'worker')
      window.pdfjsWorker = worker
    }
    state.pdfLib = lib
    return lib
  } catch (error) {
    console.error('[PDF.js]', error)
    throw new Error('PDF_ENGINE_FAILED')
  }
}
function previewTimeout(promise, ms, code) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(code)), ms)),
  ])
}
function portableSvgPreview(source) {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  if (doc.querySelector('parsererror')) throw new Error('PREVIEW_SVG_INVALID')
  const svg = doc.documentElement
  sanitizeRenderedSvg(svg)
  const size = svgIntrinsicSize(source),
    width = PREVIEW_TARGET_WIDTH,
    height = Math.max(1, Math.round((width * size.height) / Math.max(1, size.width)))
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`)
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  return {
    blob: new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
    mime: 'image/svg+xml',
    width,
    height,
  }
}
async function ensurePptxPreviewDeck() {
  if (state.deck?.engine === 'fallback' && state.deck?.renderer) return state.deck
  if (state.pptxPreviewDeck) return state.pptxPreviewDeck
  if (state.pptxPreviewDeckPromise)
    return await previewTimeout(state.pptxPreviewDeckPromise, 12000, 'PREVIEW_RENDERER_TIMEOUT')
  if (state.kind !== 'pptx' || !state.file || state.file.size > 128 * MiB)
    throw new Error('PREVIEW_NO_PPTX')
  const generation = state.generation,
    file = state.file
  const rawPromise = (async () => {
    const buffer = await previewTimeout(file.arrayBuffer(), 5000, 'PREVIEW_FILE_TIMEOUT')
    if (generation !== state.generation) throw new Error('STALE')
    const deck = await loadPptxFallback(buffer, file, generation, { withCompatibility: false })
    if (generation !== state.generation) {
      try {
        deck.cleanup?.()
      } catch {}
      throw new Error('STALE')
    }
    state.pptxPreviewDeck = deck
    return deck
  })()
  state.pptxPreviewDeckPromise = rawPromise
  rawPromise
    .finally(() => {
      if (state.pptxPreviewDeckPromise === rawPromise) state.pptxPreviewDeckPromise = null
    })
    .catch(() => {})
  return await previewTimeout(rawPromise, 12000, 'PREVIEW_RENDERER_TIMEOUT')
}
function svgIntrinsicSize(source) {
  try {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml'),
      svg = doc.documentElement,
      view = String(svg.getAttribute('viewBox') || '')
        .trim()
        .split(/[ ,]+/)
        .map(Number)
    if (view.length === 4 && view.every(Number.isFinite) && view[2] > 0 && view[3] > 0)
      return { width: view[2], height: view[3] }
    const width = parseFloat(svg.getAttribute('width')) || 16,
      height = parseFloat(svg.getAttribute('height')) || 9
    return { width, height }
  } catch {
    return { width: 16, height: 9 }
  }
}
async function canvasPreviewBlob(canvas) {
  let blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.72))
  if (blob?.type === 'image/webp') return { blob, mime: 'image/webp' }
  blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.76))
  if (!blob) throw new Error('PREVIEW_ENCODE_FAILED')
  return { blob, mime: blob.type || 'image/jpeg' }
}
async function rasterizePreviewSvg(source) {
  const size = svgIntrinsicSize(source),
    width = PREVIEW_TARGET_WIDTH,
    height = Math.max(1, Math.round((width * size.height) / Math.max(1, size.width))),
    canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('CANVAS_UNAVAILABLE')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  // Inline self-contained SVG with a foreignObject. Chromium may flag the
  // blob: form as tainted, forcing the entire slide markup onto the wire.
  const url = source.includes('<foreignObject')
    ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source)
    : URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.decoding = 'async'
    const loaded = new Promise((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('PREVIEW_IMAGE_LOAD_FAILED'))
      img.src = url
    })
    await previewTimeout(loaded, 5000, 'PREVIEW_IMAGE_TIMEOUT')
    ctx.drawImage(img, 0, 0, width, height)
  } finally {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
  const encoded = await previewTimeout(canvasPreviewBlob(canvas), 4000, 'PREVIEW_ENCODE_TIMEOUT')
  return { ...encoded, width, height }
}
function existingHiFiPreviewFrame(index) {
  if (state.deck?.engine !== 'hifi') return null
  if (index === state.current) {
    const frame = $('#slideSurface .pptx-dom-frame:not(.pptx-thumb-frame)')
    if (frame?.firstElementChild) return frame
  }
  const thumb = $(`#thumbList .thumb[data-index="${index}"] .pptx-dom-frame.pptx-thumb-frame`)
  return thumb?.firstElementChild ? thumb : null
}
function copyCanvasPreviewPixels(originalRoot, cloneRoot) {
  const originals = Array.from(originalRoot.querySelectorAll('canvas')),
    clones = Array.from(cloneRoot.querySelectorAll('canvas'))
  for (let i = 0; i < Math.min(originals.length, clones.length); i++) {
    const original = originals[i],
      clone = clones[i]
    let src = ''
    try {
      src = original.toDataURL('image/png')
    } catch {}
    if (!src) continue
    const img = document.createElement('img')
    for (const attr of Array.from(clone.attributes || []))
      if (!['width', 'height'].includes(attr.name.toLowerCase())) img.setAttribute(attr.name, attr.value)
    img.src = src
    img.alt = ''
    img.style.cssText = clone.style.cssText
    img.style.width = clone.style.width || `${original.width}px`
    img.style.height = clone.style.height || `${original.height}px`
    clone.replaceWith(img)
  }
}
async function previewBlobUrlData(url, maxDimension = 560) {
  const img = new Image()
  img.decoding = 'async'
  const loaded = new Promise((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('PREVIEW_RESOURCE_LOAD_FAILED'))
    img.src = url
  })
  await previewTimeout(loaded, 3500, 'PREVIEW_RESOURCE_TIMEOUT')
  const naturalW = Math.max(1, img.naturalWidth || img.width || 1),
    naturalH = Math.max(1, img.naturalHeight || img.height || 1),
    scale = Math.min(1, maxDimension / Math.max(naturalW, naturalH)),
    canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(naturalW * scale))
  canvas.height = Math.max(1, Math.round(naturalH * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('CANVAS_UNAVAILABLE')
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/webp', 0.84)
}
async function inlineHiFiPreviewResources(root) {
  const elements = [root, ...root.querySelectorAll('*')],
    urls = new Set()
  for (const el of elements) {
    for (const name of ['src', 'href', 'xlink:href']) {
      const value = el.getAttribute?.(name)
      if (value?.startsWith('blob:')) urls.add(value)
    }
    const style = el.getAttribute?.('style')
    if (style && style.includes('blob:'))
      for (const url of style.match(/blob:[^)"'\s]+/g) || []) urls.add(url)
  }
  const resolved = new Map(
    await Promise.all(
      [...urls].map(async (url) => {
        try {
          return [url, await previewBlobUrlData(url)]
        } catch (error) {
          console.warn('[Presenter preview resource inline]', error)
          return [url, url]
        }
      }),
    ),
  )
  for (const el of elements) {
    for (const name of ['src', 'href', 'xlink:href']) {
      const value = el.getAttribute?.(name)
      if (value?.startsWith('blob:')) el.setAttribute(name, resolved.get(value) || value)
    }
    const style = el.getAttribute?.('style')
    if (style && style.includes('blob:')) {
      let next = style
      for (const [url, data] of resolved) if (next.includes(url)) next = next.split(url).join(data)
      el.setAttribute('style', next)
    }
  }
}
async function buildHiFiPreviewSvg(originalRoot, width, height) {
  const clone = originalRoot.cloneNode(true)
  clone.style.position = 'relative'
  clone.style.left = '0'
  clone.style.top = '0'
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.transform = 'none'
  clone.style.transformOrigin = 'top left'
  clone.style.pointerEvents = 'none'
  copyCanvasPreviewPixels(originalRoot, clone)
  await inlineHiFiPreviewResources(clone)
  const serialized = new XMLSerializer().serializeToString(clone),
    targetWidth = PREVIEW_TARGET_WIDTH,
    targetHeight = Math.max(1, Math.round((targetWidth * height) / Math.max(1, width)))
  return {
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="${targetWidth}" height="${targetHeight}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;overflow:hidden">${serialized}</div></foreignObject></svg>`,
    width: targetWidth,
    height: targetHeight,
  }
}
async function snapshotHiFiPreviewRoot(root, width, height) {
  const portable = await buildHiFiPreviewSvg(root, width, height)
  try {
    return await rasterizePreviewSvg(portable.source)
  } catch (error) {
    if (/PREVIEW_IMAGE_(?:LOAD_FAILED|TIMEOUT)/.test(String(error?.message || ''))) throw error
    if (error.name !== 'SecurityError') console.warn('[preview]', error)
    return {
      blob: new Blob([portable.source], { type: 'image/svg+xml' }),
      mime: 'image/svg+xml',
      width: portable.width,
      height: portable.height,
    }
  }
}
async function renderHiFiPresenterPreview(index) {
  const deck = state.deck
  if (!deck || deck.engine !== 'hifi' || deck.disposed || !deck.presentation || !deck.lib)
    throw new Error('PREVIEW_HIFI_UNAVAILABLE')
  const existing = existingHiFiPreviewFrame(index)
  if (existing)
    return await snapshotHiFiPreviewRoot(
      existing.firstElementChild,
      Number(existing.dataset.pptxWidth) || deck.width,
      Number(existing.dataset.pptxHeight) || deck.height,
    )
  return await deck.renderGate.run('thumb', async () => {
    if (deck.disposed || !deck.presentation || !deck.lib) throw new Error('STALE')
    if (!deck.preparedFontSlides.has(index)) {
      deck.preparedFontSlides.add(index)
      await preparePptxThemeFonts(deck.presentation, index)
    }
    const slide = deck.presentation.slides[index]
    if (!slide) throw new Error('PPTX_SLIDE_MISSING')
    try {
      deck.lib.materializeSlideNodes?.(deck.presentation, slide)
      patchSvgOnlyPictures(slide)
    } catch (error) {
      console.warn('[Presenter preview PPTX compatibility patch]', error)
    }
    const handle = deck.lib.renderSlide(deck.presentation, slide, {
      mediaUrlCache: deck.mediaUrlCache,
      pdfjs: false,
      onNodeError: (nodeId, error) =>
        console.warn(`[Presenter preview slide ${index + 1} / ${nodeId}]`, error),
    })
    if (!handle?.element) throw new Error('PPTX_RENDER_FAILED')
    const host = document.createElement('div')
    host.style.cssText = `position:fixed;left:-100000px;top:0;width:${deck.width}px;height:${deck.height}px;overflow:hidden;pointer-events:none;contain:layout paint style;`
    host.append(handle.element)
    document.body.append(host)
    try {
      await previewTimeout(handle.ready, 7000, 'PREVIEW_HIFI_READY_TIMEOUT')
      applyJapaneseFontCompatibility(handle.element, deck.presentation, index)
      await settlePptxTextLayout()
      return await snapshotHiFiPreviewRoot(handle.element, deck.width, deck.height)
    } finally {
      host.remove()
      try {
        handle.dispose?.()
      } catch {}
    }
  })
}
async function generateFallbackPptxPresenterPreview(index) {
  const previewDeck = await ensurePptxPreviewDeck(),
    source = previewDeck.renderer.renderSlideSvg(index)
  if (typeof source !== 'string' || !source.includes('<svg')) throw new Error('PREVIEW_RENDER_FAILED')
  try {
    return await rasterizePreviewSvg(source)
  } catch (error) {
    console.warn('[Presenter preview raster fallback]', error)
    return portableSvgPreview(source)
  }
}
async function generatePresenterPreview(index) {
  if (index < 0 || index >= state.total) throw new Error('PREVIEW_INDEX')
  const revision = state.deckRevision,
    cacheKey = `${revision}:${index}`,
    cached = state.preview.hostCache.get(cacheKey)
  if (cached) return cached
  const inflight = state.preview.hostInflight.get(cacheKey)
  if (inflight) return inflight
  const promise = (async () => {
    let result
    if (state.kind === 'pdf') {
      const page = await state.pdfDoc.getPage(index + 1),
        base = page.getViewport({ scale: 1 }),
        scale = PREVIEW_TARGET_WIDTH / Math.max(1, base.width),
        viewport = page.getViewport({ scale }),
        canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) throw new Error('CANVAS_UNAVAILABLE')
      await page.render({ canvasContext: ctx, viewport, background: 'rgb(255,255,255)' }).promise
      const encoded = await canvasPreviewBlob(canvas)
      result = { ...encoded, width: canvas.width, height: canvas.height }
    } else {
      if (state.deck?.engine === 'hifi')
        try {
          result = await renderHiFiPresenterPreview(index)
        } catch (error) {
          if (error?.message === 'STALE') throw error
          console.warn(
            '[Presenter high-fidelity preview failed; trying SVG compatibility renderer]',
            error,
          )
        }
      if (!result) result = await generateFallbackPptxPresenterPreview(index)
    }
    if (revision !== state.deckRevision) throw Error('STALE')
    touchCache(state.preview.hostCache, cacheKey, result, PREVIEW_CACHE_LIMIT)
    return result
  })()
  state.preview.hostInflight.set(cacheKey, promise)
  try {
    return await promise
  } finally {
    if (state.preview.hostInflight.get(cacheKey) === promise) state.preview.hostInflight.delete(cacheKey)
  }
}
const pdfTasks = new WeakMap()
async function disposePdf(doc) {
  const task = pdfTasks.get(doc)
  pdfTasks.delete(doc)
  if (task) await task.destroy().catch(() => {})
}
async function loadPdf(file, generation) {
  const lib = await ensurePdfJs()
  const source = await pdfSource(lib, file)
  if (generation !== state.generation) throw new Error('STALE')
  const task = lib.getDocument({
    ...source,
    isEvalSupported: false,
    enableScripting: false,
    useWorkerFetch: false,
    useWasm: true,
    wasmUrl: 'embedded-wasm:///',
    iccUrl: 'embedded-icc:///',
    useSystemFonts: true,
    disableFontFace: false,
    cMapUrl: 'embedded-cmap:///',
    cMapPacked: true,
    standardFontDataUrl: 'embedded-font:///',
    BinaryDataFactory: EmbeddedPdfBinaryDataFactory,
  })
  let doc
  try {
    doc = await task.promise
  } catch (e) {
    await task.destroy().catch(() => {})
    throw e
  }
  pdfTasks.set(doc, task)
  if (generation !== state.generation) {
    await disposePdf(doc)
    throw new Error('STALE')
  }
  return doc
}
function pdfRenderMetrics(page, thumb = false) {
  const base = page.getViewport({ scale: 1 })
  const stage = $('#stageShell')
  const rect = stage?.getBoundingClientRect?.() || { width: 1000, height: 700 }
  const maxW = thumb
    ? 132
    : Math.max(320, document.fullscreenElement ? rect.width : Math.min(1600, rect.width - 4 || 1000))
  const maxH = thumb
    ? 74
    : Math.max(
        220,
        document.fullscreenElement ? window.innerHeight : Math.min(900, (rect.height || 720) - 4),
      )
  const cssScale = Math.max(0.1, Math.min(maxW / base.width, maxH / base.height))
  const cssW = Math.max(1, Math.round(base.width * cssScale)),
    cssH = Math.max(1, Math.round(base.height * cssScale))
  const dpr = thumb ? 1 : Math.min(2, window.devicePixelRatio || 1)
  return { viewport: page.getViewport({ scale: cssScale * dpr }), cssW, cssH, dpr }
}
async function renderPdfCanvas(index, thumb = false, isCurrent = () => true) {
  const doc = state.pdfDoc,
    generation = state.generation
  if (!doc) return null
  const page = await doc.getPage(index + 1)
  if (doc !== state.pdfDoc || generation !== state.generation || !isCurrent()) return null
  const m = pdfRenderMetrics(page, thumb),
    canvas = document.createElement('canvas')
  canvas.className = thumb ? '' : 'pdf-canvas'
  canvas.width = Math.max(1, Math.round(m.viewport.width))
  canvas.height = Math.max(1, Math.round(m.viewport.height))
  canvas.style.width = `${m.cssW}px`
  canvas.style.height = `${m.cssH}px`
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('CANVAS_UNAVAILABLE')
  const task = page.render({ canvasContext: ctx, viewport: m.viewport, background: 'rgb(255,255,255)' })
  if (!thumb) state.pdfRenderTask = task
  try {
    await task.promise
  } finally {
    if (!thumb && state.pdfRenderTask === task) state.pdfRenderTask = null
    // Page cleanup is deferred by PDF.js while another render is active.
    if (doc === state.pdfDoc) page.cleanup()
  }
  if (doc !== state.pdfDoc || generation !== state.generation || !isCurrent()) {
    canvas.width = canvas.height = 0
    return null
  }
  return canvas
}

async function openFile(file) {
  if (!file) return
  const lower = file.name.toLowerCase()
  if (!lower.endsWith('.pptx') && !lower.endsWith('.pdf')) {
    showToast(tr('invalidType'), 'error')
    return
  }
  if (file.size > MAX_FILE_BYTES) {
    showToast(tr('tooLarge'), 'error')
    return
  }
  resetCompanion()
  const generation = ++state.generation
  state.deckRevision++
  state.notes = []
  state.preview.hostToken++
  state.preview.hostCache.clear()
  state.preview.hostInflight.clear()
  state.phase = 'loading'
  await cleanupDeck()
  if (generation !== state.generation) return
  state.file = file
  $('#introSection').hidden = true
  $('#startView').hidden = true
  $('#presenterView').hidden = true
  $('#remoteView').hidden = true
  $('#loadStatus').hidden = false
  $('#loadStatusText').textContent = lower.endsWith('.pptx') ? tr('parsingPptx') : tr('openingPdf')
  try {
    if (lower.endsWith('.pptx')) {
      state.kind = 'pptx'
      const deck = await loadPptx(file, generation)
      if (generation !== state.generation) {
        deck?.cleanup?.()
        return
      }
      state.deck = deck
      state.total = state.deck.slides.length
      state.totalKnown = true
      state.compat = state.deck.compat
      state.notes = Array.isArray(state.deck.notes) ? state.deck.notes : []
    } else {
      state.kind = 'pdf'
      const doc = await loadPdf(file, generation)
      if (generation !== state.generation) {
        await disposePdf(doc)
        return
      }
      state.pdfDoc = doc
      state.total = state.pdfDoc.numPages
      state.totalKnown = true
      state.compat = []
      state.notes = []
    }
    state.current = 0
    state.blank = false
    $('#blankOverlay').hidden = true
    $('#slideNumber').value = '1'
    $('#slideNumber').setCustomValidity('')
    state.pointerVisible = false
    state.timer = { status: 'idle', elapsedMs: 0, startedAt: 0, durationMs: state.timer.durationMs }
    state.phase = 'ready'
    $('#loadStatus').hidden = true
    $('#presenterView').hidden = false
    $('#compatDetails').open = false
    $('#fileName').textContent = file.name
    $('#fileDetail').textContent =
      `${state.kind.toUpperCase()} · ${formatBytes(file.size)} · ${state.total} ${state.kind === 'pdf' ? tr('pages') : tr('slides')}`
    renderCompatibility()
    await renderCurrent()
    if (generation !== state.generation) return
    buildThumbs(generation)
    updateUiText()
    syncState()
    renderCompanion()
    return true
  } catch (e) {
    if (generation !== state.generation || e.message === 'STALE') return
    console.error(e)
    await cleanupDeck()
    if (generation !== state.generation) return
    state.phase = 'error'
    $('#loadStatus').hidden = true
    $('#introSection').hidden = false
    $('#startView').hidden = false
    $('#presenterView').hidden = true
    showToast(
      e.message === 'ZIP_LIMIT'
        ? '压缩包结构或解压大小超出安全范围，请尝试 PDF。'
        : e.message === 'DECOMPRESSION_UNSUPPORTED'
          ? tr('zipUnsupported')
          : e.message === 'PDF_ENGINE_FAILED'
            ? tr('pdfEngineFailed')
            : e.message === 'PPTX_ENGINE_FAILED'
              ? tr('pptxEngineFailed')
              : tr('loadFailed'),
      'error',
    )
  }
}
async function cleanupDeck() {
  motion.clear()
  state.thumbJob++
  state.renderGeneration++
  state.preview.hostToken++
  try {
    state.pdfRenderTask?.cancel?.()
  } catch {}
  state.pdfRenderTask = null
  const deck = state.deck,
    previewDeck = state.pptxPreviewDeck,
    pdfDoc = state.pdfDoc
  state.deck = null
  state.pdfDoc = null
  state.pptxPreviewDeck = null
  state.pptxPreviewDeckPromise = null
  state.preview.hostCache.clear()
  state.preview.hostInflight.clear()
  $('#slideSurface').replaceChildren()
  resetThumbs()
  state.compat = []
  state.notes = []
  state.blank = false
  state.pointerVisible = false
  $('#blankOverlay').hidden = true
  $('#laser').hidden = true
  deck?.cleanup?.()
  if (previewDeck !== deck) previewDeck?.cleanup?.()
  if (pdfDoc) await disposePdf(pdfDoc)
}
function discardRenderedView(view) {
  try {
    view?.dispose?.()
  } catch {}
  view?.remove?.()
  if (view?.tagName === 'CANVAS') view.width = view.height = 0
}
async function renderCurrent(back = false) {
  if (state.phase !== 'ready') return false
  const generation = state.generation,
    renderGeneration = ++state.renderGeneration,
    index = state.current,
    deck = state.deck,
    surface = $('#slideSurface')
  const isCurrent = () =>
    generation === state.generation &&
    renderGeneration === state.renderGeneration &&
    state.phase === 'ready'
  try {
    state.pdfRenderTask?.cancel?.()
  } catch {}
  surface.replaceChildren()
  let view
  try {
    if (state.kind === 'pptx') {
      view = await deck.render(index, false)
      if (!isCurrent()) {
        discardRenderedView(view)
        return false
      }
      if (view) {
        const firstConnectedPass = Boolean(deck.needsInitialConnectedPass?.())
        view.style.visibility = 'hidden'
        surface.append(view)
        if (view.classList?.contains('pptx-dom-frame')) fitPptxDomFrame(view)
        await deck.settleAttachedMain?.(view, index)
        if (!isCurrent()) {
          discardRenderedView(view)
          return false
        }
        if (firstConnectedPass) {
          surface.replaceChildren()
          discardRenderedView(view)
          view = await deck.render(index, false)
          if (!isCurrent()) {
            discardRenderedView(view)
            return false
          }
          if (view) {
            view.style.visibility = 'hidden'
            surface.append(view)
            if (view.classList?.contains('pptx-dom-frame')) fitPptxDomFrame(view)
            await deck.settleAttachedMain?.(view, index)
            if (!isCurrent()) {
              discardRenderedView(view)
              return false
            }
          }
          deck.finishInitialConnectedPass?.()
        }
        if (view) {
          motion.mount(view, index, back)
          view.style.visibility = ''
        }
      }
      renderCompatibility()
    } else {
      view = await renderPdfCanvas(index, false, isCurrent)
      if (!isCurrent()) {
        discardRenderedView(view)
        return false
      }
      if (view) surface.append(view)
    }
  } catch (error) {
    if (
      !isCurrent() ||
      error?.message === 'STALE' ||
      error?.name === 'RenderingCancelledException' ||
      /cancel/i.test(error?.message || '')
    )
      return false
    throw error
  }
  updateCurrentThumb()
  updatePointer()
  updateUiText()
  trimMedia(deck)
  return true
}
function updateCurrentThumb() {
  $$('#thumbList .thumb').forEach((b) =>
    b.classList.toggle('is-current', Number(b.dataset.index) === state.current),
  )
  const cur = $(`#thumbList .thumb[data-index="${state.current}"]`)
  if (cur) cur.scrollIntoView({ block: 'nearest' })
}
function renderCompatibility() {
  const host = $('#compatSummary')
  host.replaceChildren()
  $('#compatWarning').hidden = true
  if (state.kind === 'pdf') {
    const ok = document.createElement('div')
    ok.className = 'compat-ok'
    ok.textContent = `✓ ${tr('pdfBrowser')}`
    host.append(ok)
    return
  }
  const fallback = state.deck?.engine === 'fallback',
    errorSlides = state.deck?.errorSlides?.() || []
  const engine = document.createElement('div')
  engine.className = fallback ? 'compat-item' : 'compat-ok'
  engine.textContent = `${fallback ? '⚠' : '✓'} ${tr(fallback ? 'compatFallback' : 'compatBasic')}`
  host.append(engine)
  const hasWarnings = state.compat.length > 0 || errorSlides.length > 0
  $('#compatWarning').hidden = !(hasWarnings || fallback)
  if (!hasWarnings) {
    const note = document.createElement('div')
    note.className = 'small-note'
    note.textContent = tr('compatNoWarnings')
    host.append(note)
  } else {
    const grouped = new Map()
    for (const w of state.compat) {
      if (!grouped.has(w.type)) grouped.set(w.type, { label: w.label, slides: [] })
      grouped.get(w.type).slides.push(w.slide + 1)
    }
    if (errorSlides.length)
      grouped.set('__render_errors__', {
        label: tr('compatNodeErrors'),
        slides: errorSlides.map((i) => i + 1),
      })
    const wrap = document.createElement('div')
    wrap.className = 'compat-warnings'
    const makeJump = (number) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'compat-slide-jump'
      button.dataset.compatSlideIndex = String(number - 1)
      button.textContent = String(number)
      button.setAttribute('aria-label', tr('compatJumpTo').replace('{number}', String(number)))
      return button
    }
    for (const group of grouped.values()) {
      const item = document.createElement('div')
      item.className = 'compat-item'
      const label = document.createElement('div')
      label.className = 'compat-issue'
      label.textContent = group.label
      item.append(label)
      const numbers = [...new Set(group.slides)]
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= state.total)
        .sort((a, b) => a - b)
      const links = document.createElement('div')
      links.className = 'compat-slide-links'
      for (const number of numbers.slice(0, 12)) links.append(makeJump(number))
      item.append(links)
      if (numbers.length > 12) {
        const rest = document.createElement('details')
        rest.className = 'compat-more'
        const summary = document.createElement('summary')
        summary.textContent = tr('compatMoreSlides').replace('{count}', String(numbers.length - 12))
        rest.append(summary)
        const remaining = document.createElement('div')
        remaining.className = 'compat-slide-links'
        rest.append(remaining)
        rest.addEventListener('toggle', () => {
          if (!rest.open || remaining.childElementCount) return
          for (const number of numbers.slice(12)) remaining.append(makeJump(number))
        })
        item.append(rest)
      }
      wrap.append(item)
    }
    host.append(wrap)
  }
  const notes = document.createElement('details')
  notes.className = 'details-clean'
  const summary = document.createElement('summary')
  summary.textContent = hasWarnings || fallback ? tr('unsupportedLabel') : tr('displayNotes')
  const text = document.createElement('p')
  text.className = 'small-note'
  text.textContent = tr('compatRecommendPdf')
  notes.append(summary, text)
  host.append(notes)
}
async function goTo(index, back = false) {
  if (state.phase !== 'ready' || !Number.isInteger(index)) return false
  const max = state.totalKnown ? state.total - 1 : 998
  if (index < 0 || index > max || index === state.current) return false
  const previous = state.current,
    generation = state.generation
  motion.prepare(index)
  state.current = index
  try {
    const rendered = await renderCurrent(back)
    if (rendered !== false) syncState()
    return rendered
  } catch (error) {
    console.warn('[slide navigation]', error)
    if (generation !== state.generation || state.current !== index) return false
    state.current = previous
    try {
      await renderCurrent()
    } catch (recoveryError) {
      console.warn('[slide navigation recovery]', recoveryError)
    }
    updateUiText()
    syncState()
    showToast(tr('slideRenderFailed'), 'warning')
    return false
  }
}
function next() {
  return motion.change(1) || goTo(state.current + 1)
}
function previous() {
  return motion.change(-1) || goTo(state.current - 1, true)
}
function setBlank(v) {
  state.blank = Boolean(v)
  $('#blankOverlay').hidden = !state.blank
  updatePointer()
  updateUiText()
  syncState()
}
function setPointerVisible(visible) {
  state.pointerVisible = Boolean(visible)
  updatePointer()
  updateUiText()
  syncState()
}
function togglePointer() {
  setPointerVisible(!state.pointerVisible)
}
function updatePointer() {
  const laser = $('#laser'),
    view = $('#slideSurface').firstElementChild
  laser.hidden = !state.pointerVisible || state.blank || !view
  if (laser.hidden) return
  // The screen can be wider or taller than the page. Never point into the black bars.
  const stage = $('#slideStage').getBoundingClientRect(),
    paper = $('#slideSurface').getBoundingClientRect()
  const px = (fraction, size) => Math.min(size - 10, Math.max(10, fraction * size))
  laser.style.left = paper.left - stage.left + px(state.pointerX, paper.width) + 'px'
  laser.style.top = paper.top - stage.top + px(state.pointerY, paper.height) + 'px'
}
function elapsedMs() {
  const timer = state.timer
  return Math.max(
    0,
    timer.elapsedMs +
      (timer.status === 'running' ? Math.max(0, performance.now() - timer.startedAt) : 0),
  )
}
function timerSnapshot() {
  return {
    status: state.timer.status,
    elapsedMs: Math.round(elapsedMs()),
    durationMs: state.timer.durationMs,
  }
}
function timerAction(action, durationMs) {
  if (state.phase !== 'ready') return false
  const timer = state.timer
  if (action === 'start' && timer.status === 'idle') {
    timer.status = 'running'
    timer.startedAt = performance.now()
  } else if (action === 'pause' && timer.status === 'running') {
    timer.elapsedMs = elapsedMs()
    timer.status = 'paused'
  } else if (action === 'resume' && timer.status === 'paused') {
    timer.status = 'running'
    timer.startedAt = performance.now()
  } else if (action === 'reset') {
    timer.status = 'idle'
    timer.elapsedMs = 0
    timer.startedAt = 0
  } else if (
    action === 'duration' &&
    typeof durationMs === 'number' &&
    Number.isInteger(durationMs) &&
    durationMs >= 0 &&
    durationMs <= 10800000 &&
    durationMs % 60000 === 0
  ) {
    timer.durationMs = durationMs
  } else return false
  renderTimerUi()
  syncState()
  return true
}
function resetTimer() {
  return timerAction('reset')
}
function timerDisplay(elapsed, duration) {
  return duration > 0
    ? {
        key: elapsed > duration ? 'overtime' : 'remaining',
        value: Math.abs(duration - elapsed),
        overtime: elapsed > duration,
      }
    : { key: 'elapsed', value: elapsed, overtime: false }
}
function timerDurationValue(prefix) {
  const select = $(`#${prefix}Duration`),
    input = $(`#${prefix}Minutes`),
    value = select?.value
  if (value !== 'custom')
    return ['0', '5', '10', '15', '20', '30', '60'].includes(value) ? Number(value) * 60000 : null
  const minutes = Number(input.value),
    valid = input.value.trim() !== '' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 180
  input.setCustomValidity(valid ? '' : tr('timerDurationError'))
  if (!valid) {
    input.reportValidity()
    return null
  }
  return minutes * 60000
}
function applyTimerDuration(remote = false) {
  const prefix = remote ? 'remoteTimer' : 'timer',
    durationMs = timerDurationValue(prefix)
  if (durationMs === null) return false
  if (remote) return sendCommand('timer-duration', { durationMs })
  if (!timerAction('duration', durationMs)) return false
  $(`#${prefix}Duration`).dataset.dirty = ''
  renderTimerUi()
  return true
}
function renderTimerUi() {
  for (const remote of [false, true]) {
    const prefix = remote ? 'remoteTimer' : 'timer',
      timer = remote
        ? { status: state.remote.timerStatus, durationMs: state.remote.durationMs }
        : state.timer
    if (!timer) continue
    const elapsed = remote ? remoteElapsedMs() : elapsedMs(),
      view = timerDisplay(elapsed, timer.durationMs),
      supported = !remote || state.remote.features?.timer === 1,
      enabled = remote
        ? state.remote.connected && !state.remote.reconnecting && !state.remote.lost && supported
        : state.phase === 'ready'
    const clock = $(remote ? '#remoteTimer' : '#timerText')
    if (clock) clock.textContent = fmtTime(elapsed)
    const status = $(`#${prefix}Status`)
    if (status)
      status.textContent = tr(
        !supported
          ? 'timerUnsupported'
          : timer.status === 'running'
            ? 'timerRunning'
            : timer.status === 'paused'
              ? 'timerPaused'
              : 'timerIdle',
      )
    const row = $(`#${prefix}RemainingRow`),
      label = $(`#${prefix}RemainingLabel`),
      value = $(`#${prefix}Remaining`)
    if (row) {
      row.hidden = !supported || !timer.durationMs
      row.classList.toggle('is-overtime', view.overtime)
    }
    if (label) label.textContent = tr(view.key)
    if (value) value.textContent = fmtTime(view.value)
    const start = $(remote ? '#remoteTimerStart' : '#timerStartButton'),
      pause = $(remote ? '#remoteTimerPause' : '#timerPauseButton'),
      reset = $(remote ? '#remoteResetTimer' : '#resetTimerButton')
    if (start) {
      start.textContent = tr(timer.status === 'paused' ? 'timerResume' : 'timerStart')
      start.disabled = !enabled || timer.status === 'running'
    }
    if (pause) pause.disabled = !enabled || timer.status !== 'running'
    if (reset) reset.disabled = !enabled
    const select = $(`#${prefix}Duration`),
      input = $(`#${prefix}Minutes`),
      apply = $(`#${prefix}Apply`)
    if (!select || !input) continue
    select.disabled = !enabled
    input.disabled = !enabled
    if (apply) apply.disabled = !enabled
    if (!select.dataset.dirty && document.activeElement !== select && document.activeElement !== input) {
      const minutes = String((timer.durationMs || 0) / 60000)
      select.value = ['0', '5', '10', '15', '20', '30', '60'].includes(minutes) ? minutes : 'custom'
      input.value = minutes === '0' ? '15' : minutes
    }
    input.hidden = select.value !== 'custom'
  }
}
