// Pinned engine 1.2.4: keep the original OOXML shape identifier on each painted
// object and allow loading the seekable archive instead of a second byte array.
function prepareRenderer(text) {
  const zip = 'const i = await yL.loadAsync(e), a = Object.entries(i.files)'
  const node = 'function Iu(e, t) {'
  if (!text.includes(zip) || !text.includes(node)) throw Error('RENDERER_VERSION')
  return text
    .replace(zip, 'const i = e.files ? e : await yL.loadAsync(e), a = Object.entries(i.files)')
    .replace(
      node,
      'function Iu(e,t){const el=renderAnimatedNode(e,t);if(e.id&&!t.skipPlaceholderChildren&&el?.setAttribute)el.setAttribute("data-shape",e.id);return el} function renderAnimatedNode(e,t){',
    )
}
const child = (el, name) => Array.from(el?.children || []).find((x) => x.localName === name)
function delayOf(node) {
  const delay = child(child(node, 'stCondLst'), 'cond')?.getAttribute('delay')
  return delay === 'indefinite' ? 0 : Math.max(0, Math.min(600000, Number(delay) || 0))
}
function motionEffect(node, kind) {
  const target = localOne(node, 'spTgt')
  const shape = target?.getAttribute('spid')
  if (!shape || !/^\d+$/.test(shape)) return null
  const range = localOne(target, 'pRg'),
    from = Number(range?.getAttribute('st')),
    to = Number(range?.getAttribute('end'))
  const filter = localOne(node, 'animEffect')?.getAttribute('filter')?.toLowerCase() || ''
  const preset = Number(node.getAttribute('presetID'))
  const subtype = Number(node.getAttribute('presetSubtype'))
  const tag = filter.split('(')[0]
  const times = [node, ...localAll(node, 'cTn')]
    .map((item) => Number(item.getAttribute('dur')))
    .filter((v) => v > 0 && Number.isFinite(v))
  const ms = Math.min(60000, Math.max(1, ...times))
  const effect = {
    shape,
    range: range ? [from, to] : null,
    kind,
    duration: ms,
    subtype,
    filter,
    approximate: false,
  }
  let style =
    {
      1: 'appear',
      2: 'fly',
      3: 'blinds',
      4: 'box',
      6: 'circle',
      7: 'fly',
      10: 'fade',
      12: 'wipe',
      13: 'box',
      16: 'split',
      17: 'zoom',
      19: 'swivel',
      22: 'wipe',
      23: 'zoom',
    }[preset] || tag
  if (kind === 'emph') {
    const spin = localOne(node, 'animRot'),
      by = child(localOne(node, 'animScale'), 'by')
    if (spin) {
      style = 'spin'
      effect.angle = Number(spin.getAttribute('by') || 21600000) / 60000
    } else if (by) {
      style = 'pulse'
      effect.scale = Number(by.getAttribute('x') || 110000) / 100000
    } else {
      style = 'pulse'
      effect.approximate = true
    }
  } else if (kind === 'path') {
    const path = localOne(node, 'animMotion')?.getAttribute('path') || ''
    const pairs = [...path.matchAll(/([ML])\s*(-?[.\d]+)\s+(-?[.\d]+)/gi)]
    if (pairs.length >= 2 && !/[CQAZ]/i.test(path)) {
      style = 'path'
      effect.points = pairs.map(([, , x, y]) => [Number(x), Number(y)])
    } else return null
  } else if (
    !['appear', 'fly', 'fade', 'box', 'circle', 'wipe', 'zoom', 'swivel', 'split', 'blinds'].includes(
      style,
    )
  ) {
    style = tag === 'wipe' ? 'wipe' : tag === 'fade' ? 'fade' : 'appear'
    effect.approximate = true
  }
  if (['blinds', 'split', 'swivel'].includes(style)) effect.approximate = true
  if (style === 'appear') effect.duration = 1
  effect.style = style
  return effect
}
function readMotion(doc) {
  const all = localAll(doc, 'cTn')
  const plan = {
    automatic: [],
    steps: [],
    approximate: !!all.find((n) => n.getAttribute('nodeType') === 'interactiveSeq'),
  }
  const seq = all.find((n) => n.getAttribute('nodeType') === 'mainSeq') || localOne(doc, 'timing')
  if (seq) {
    let group = plan.automatic,
      start = 0,
      end = 0
    for (const n of localAll(seq, 'cTn')) {
      const kind = n.getAttribute('presetClass')
      if (!kind || kind === 'mediacall') continue
      if (!['entr', 'exit', 'emph', 'path'].includes(kind)) {
        plan.approximate = true
        continue
      }
      const item = motionEffect(n, kind)
      if (!item) {
        plan.approximate = true
        continue
      }
      if (item.approximate) plan.approximate = true
      const type = n.getAttribute('nodeType') || ''
      let outerDelay = 0,
        waitClick = false
      for (let parent = n.parentElement; parent && parent !== seq; parent = parent.parentElement) {
        if (parent.localName !== 'cTn') continue
        outerDelay += delayOf(parent)
        if (child(child(parent, 'stCondLst'), 'cond')?.getAttribute('delay') === 'indefinite')
          waitClick = true
      }
      if (type === 'clickEffect' || (!type && waitClick)) {
        group = []
        plan.steps.push(group)
        start = 0
        end = 0
      }
      // A group's delay in PowerPoint is often absolute within this click.
      let offset = type === 'afterEffect' ? end : type === 'withEffect' ? start : 0
      if (outerDelay > 0) offset = outerDelay
      item.delay = offset + delayOf(n)
      start = item.delay
      end = Math.max(end, start + item.duration)
      group.push(item)
    }
    if (!plan.automatic.length && !plan.steps.length && localOne(seq, 'spTgt')) plan.approximate = true
  }
  const tr = localOne(doc, 'transition')
  if (tr) {
    const node = Array.from(tr.children).find((n) => !['sndAc', 'extLst'].includes(n.localName))
    const name = node?.localName || 'cut'
    const ms =
      Number(Array.from(tr.attributes).find((a) => a.localName === 'dur')?.value) ||
      { slow: 1000, med: 700, fast: 400 }[tr.getAttribute('spd')] ||
      500
    plan.transition = { name, ms, dir: node?.getAttribute('dir') || 'l' }
    if (
      !['cut', 'fade', 'push', 'wipe', 'cover', 'uncover', 'split', 'circle', 'zoom', 'blinds'].includes(
        name,
      )
    )
      plan.approximate = true
    const advance = tr.getAttribute('advTm')
    if (advance !== null && Number(advance) >= 0) plan.advance = Math.min(3600000, Number(advance))
  }
  return plan
}

const motion = (() => {
  let plan,
    view,
    step = 0,
    items = [],
    animations = [],
    autoTimer = 0,
    revision = 0,
    previousView
  const byShape = (item) => {
    const target = view?.querySelector('[data-shape="' + item.shape + '"]')
    if (!target) return []
    if (!item.range) return [target]
    const paragraphs = Array.from(target.querySelectorAll('div')).filter(
      (el) => el.style.textIndent && el.style.textAlign,
    )
    return paragraphs.length ? paragraphs.slice(item.range[0], item.range[1] + 1) : [target]
  }
  function frames(item) {
    let start = { opacity: 0 },
      finish = { opacity: 1 }
    let dir =
      item.filter?.match(/\(([^)]+)\)/)?.[1] ||
      { 1: 'up', 2: 'right', 4: 'down', 8: 'left' }[item.subtype] ||
      'up'
    const dim = (name) => Number(view?.dataset[name]) || 0
    const w = dim('pptxWidth'),
      h = dim('pptxHeight')
    if (item.style === 'path')
      return item.points.map(([x, y]) => ({ translate: x * w + 'px ' + y * h + 'px' }))
    if (item.style === 'spin') return [{ rotate: '0deg' }, { rotate: item.angle + 'deg' }]
    if (item.style === 'pulse') return [{ scale: 1 }, { scale: item.scale || 1.12 }, { scale: 1 }]
    if (item.style === 'fly') {
      const [x, y] = { up: [0, h], down: [0, -h], left: [w, 0], right: [-w, 0] }[dir] || [0, h]
      const sign = item.kind === 'exit' ? -1 : 1
      start = { translate: x * sign + 'px ' + y * sign + 'px' }
      finish = { translate: '0px 0px' }
    }
    if (
      item.style === 'wipe' ||
      item.style === 'blinds' ||
      item.style === 'split' ||
      item.style === 'box'
    ) {
      const inset =
        item.style === 'box'
          ? '50%'
          : item.style === 'split'
            ? '0 50%'
            : { up: '100% 0 0 0', down: '0 0 100% 0', left: '0 0 0 100%', right: '0 100% 0 0' }[dir] ||
              '0 100% 0 0'
      start = { clipPath: 'inset(' + inset + ')' }
      finish = { clipPath: 'inset(0)' }
    }
    if (item.style === 'circle') {
      start = { clipPath: 'circle(0%)' }
      finish = { clipPath: 'circle(75%)' }
    }
    if (item.style === 'zoom') {
      start = { scale: 0, opacity: 0 }
      finish = { scale: 1, opacity: 1 }
    }
    if (item.style === 'swivel') {
      start = { transform: 'rotateY(90deg)' }
      finish = { transform: 'rotateY(0deg)' }
    }
    return item.kind === 'exit' ? [finish, start] : [start, finish]
  }
  function stop() {
    revision++
    clearTimeout(autoTimer)
    for (const anim of animations) anim.cancel()
    animations = []
    previousView?.remove()
    previousView = null
  }
  function clear() {
    stop()
    plan = null
    view = null
    items = []
    step = 0
  }
  function stable(count) {
    for (const [el, list] of items) {
      const first = list.find((e) => e.kind === 'entr' || e.kind === 'exit')
      let visible = first?.kind !== 'entr'
      el.style.translate = ''
      for (const e of list)
        if (e.step <= count) {
          if (e.kind === 'entr') visible = true
          if (e.kind === 'exit') visible = false
          if (e.kind === 'path') el.style.translate = frames(e).at(-1).translate
        }
      el.style.visibility = visible ? 'visible' : 'hidden'
    }
  }
  function play(group, wait = 0) {
    const mark = revision
    let finish = wait
    for (const item of group) {
      const delay = wait + item.delay
      finish = Math.max(finish, delay + item.duration)
      for (const el of byShape(item)) {
        const kf = frames(item)
        if (item.kind === 'entr') {
          el.style.visibility = 'visible'
          kf[0].visibility = 'visible'
          if (item.style === 'appear') kf[0].opacity = 0
        }
        if (item.kind === 'exit') kf.at(-1).visibility = 'hidden'
        const anim = el.animate(kf, {
          duration: item.duration,
          delay,
          fill: 'both',
          easing: item.style === 'fly' ? 'ease-out' : 'linear',
        })
        animations.push(anim)
        anim.onfinish = () => {
          if (mark !== revision) return
          if (item.kind === 'exit') el.style.visibility = 'hidden'
          if (item.kind === 'path') el.style.translate = kf.at(-1).translate
          anim.cancel()
        }
      }
    }
    if (plan?.advance != null && step === plan.steps.length && document.fullscreenElement) {
      autoTimer = setTimeout(() => {
        if (mark === revision && document.fullscreenElement) next()
      }, finish + plan.advance)
    }
  }
  function transition(old) {
    const t = plan?.transition
    if (!t || t.name === 'cut' || !view || !document.fullscreenElement) return 0
    const end = { opacity: 1, translate: '0% 0%' }
    const direction = { l: '100% 0%', r: '-100% 0%', u: '0% 100%', d: '0% -100%' }[t.dir] || '100% 0%'
    let start = { opacity: 0 }
    if (['push', 'cover', 'uncover'].includes(t.name)) start = { translate: direction }
    if (t.name === 'wipe')
      start = {
        clipPath:
          'inset(' + { l: '0 0 0 100%', r: '0 100% 0 0', u: '100% 0 0 0', d: '0 0 100% 0' }[t.dir] + ')',
      }
    if (t.name === 'circle') start = { clipPath: 'circle(0%)' }
    if (t.name === 'zoom') start = { scale: 0.35, opacity: 0 }
    if (start.clipPath) end.clipPath = t.name === 'circle' ? 'circle(75%)' : 'inset(0)'
    if (old) {
      previousView = old
      const leave = old.animate(
        [
          { opacity: 1 },
          t.name === 'push'
            ? { translate: direction.replace(/-?100%/, (v) => (v.startsWith('-') ? '100%' : '-100%')) }
            : { opacity: 1 },
        ],
        { duration: t.ms, fill: 'both' },
      )
      animations.push(leave)
      leave.onfinish = () => old.remove()
    }
    animations.push(view.animate([start, end], { duration: t.ms, easing: 'ease-in-out' }))
    return t.ms
  }
  function prepare(index) {
    clear()
    if (!document.fullscreenElement || state.kind !== 'pptx' || !state.deck?.motion?.[index]?.transition)
      return
    const old = $('#slideSurface .pptx-dom-frame')
    if (!old) return
    previousView = old.cloneNode(true)
    previousView.classList.add('outgoing')
    previousView.setAttribute('aria-hidden', 'true')
    $('#slideSurface').before(previousView)
  }
  function mount(frame, index, back = false) {
    const old = previousView
    previousView = null
    clear()
    if (state.kind !== 'pptx' || !frame || !state.deck?.motion?.[index]) {
      old?.remove()
      return
    }
    plan = state.deck.motion[index]
    view = frame
    const map = new Map()
    for (const [number, group] of [plan.automatic, ...plan.steps].entries()) {
      for (const effect of group)
        for (const el of byShape(effect)) {
          if (!map.has(el)) map.set(el, [])
          map.get(el).push({ ...effect, step: number })
        }
    }
    items = [...map.entries()]
    step = back ? plan.steps.length : 0
    stable(back ? step : -1)
    const wait = back ? 0 : transition(old)
    if (!wait) old?.remove()
    if (!back) play(plan.automatic, wait)
  }
  function change(direction) {
    if (!plan || !view?.isConnected || step + direction < 0 || step + direction > plan.steps.length)
      return false
    stop()
    step += direction
    stable(direction === 1 ? step - 1 : step)
    if (direction === 1) play(plan.steps[step - 1])
    updateUiText()
    syncState()
    return true
  }
  function fullscreen() {
    clearTimeout(autoTimer)
    if (document.fullscreenElement && plan && step === 0) {
      stop()
      stable(-1)
      play(plan.automatic)
    }
  }
  return {
    get step() {
      return step
    },
    get count() {
      return plan?.steps.length || 0
    },
    prepare,
    mount,
    clear,
    change,
    fullscreen,
  }
})()
