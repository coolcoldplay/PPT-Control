const { APP_CONFIG, BUILD_MANIFEST } = window.__PRESENTATION_APP_BOOT__
const SVG_NS = 'http://www.w3.org/2000/svg'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const EMU_PER_PT = 12700
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024 - 1
const CONTROL_CHANNEL = 'presentation-control'
const POINTER_CHANNEL = 'presentation-pointer'
const PREVIEW_CHANNEL = 'presentation-preview'
const PROTOCOL_VERSION = 4
const COMMAND_RESULT_TIMEOUT_MS = 10000
const COMMAND_RESULT_CACHE_LIMIT = 64
const PREVIEW_TARGET_WIDTH = 420
const PREVIEW_CHUNK_BYTES = 8 * 1024
const PREVIEW_CACHE_LIMIT = 4
const HEARTBEAT_MS = 3000
const HEARTBEAT_TIMEOUT_MS = 9000
const DISCONNECT_GRACE_MS = 8000
const POINTER_BUFFER_LIMIT = 16384
const DEFAULT_SLIDE = { cx: 12192000, cy: 6858000 }
const THEME_FALLBACK = {
  dk1: '#000000',
  lt1: '#ffffff',
  dk2: '#1f497d',
  lt2: '#eeeeee',
  accent1: '#16624f',
  accent2: '#c0504d',
  accent3: '#9bbb59',
  accent4: '#8064a2',
  accent5: '#4bacc6',
  accent6: '#f79646',
  hlink: '#0000ff',
  folHlink: '#800080',
  tx1: '#20211f',
  tx2: '#666963',
  bg1: '#ffffff',
  bg2: '#eeeeee',
}

const $ = (s) => document.querySelector(s)
const $$ = (s) => Array.from(document.querySelectorAll(s))
const state = {
  lang: 'zh',
  phase: 'empty',
  generation: 0,
  renderGeneration: 0,
  deckRevision: 0,
  file: null,
  kind: '',
  deck: null,
  notes: [],
  current: 0,
  total: 0,
  totalKnown: true,
  compat: [],
  blank: false,
  pointerVisible: false,
  pointerX: 0.5,
  pointerY: 0.5,
  pointerSensitivity: 1,
  timer: { status: 'idle', elapsedMs: 0, startedAt: 0, durationMs: 0 },
  pdfDoc: null,
  pdfLib: null,
  pdfRenderTask: null,
  pptxHiFiLib: null,
  pptxLib: null,
  pptxModuleUrls: [],
  pptxPreviewDeck: null,
  pptxPreviewDeckPromise: null,
  pairing: null,
  role: '',
  channels: { control: null, pointer: null, preview: null },
  remote: {
    hostSession: '',
    features: {},
    connected: false,
    reconnecting: false,
    lost: false,
    everConnected: false,
    index: 0,
    total: 0,
    totalKnown: false,
    title: '',
    kind: '',
    deckRevision: 0,
    blank: false,
    pointer: false,
    timerStatus: 'idle',
    durationMs: 0,
    elapsedMs: 0,
    receivedAt: performance.now(),
    latencyMs: null,
  },
  preview: { hostCache: new Map(), hostInflight: new Map(), hostToken: 0, assemblies: new Map() },
  remoteUi: {
    commandStatus: { kind: 'idle', seq: 0 },
    slideJumpRevision: null,
    slideJumpGridKey: '',
    previewRetry: null,
    previewRequestSequence: 0,
    moreOpen: false,
    swipeNavigation: true,
    swipeGestureRevision: 0,
    pointerOpen: false,
    presenterView: true,
    previewCache: new Map(),
    previewErrors: new Map(),
    previewStatus: new Map(),
    notesCache: new Map(),
    notesErrors: new Set(),
    previewRevision: 0,
    lastPreviewRequestKey: '',
    lastPreviewRequestAt: 0,
    previewAttemptStartedAt: 0,
    previewLastProgressAt: 0,
    previewRequestTimer: 0,
    haptics: true,
    hapticsSupported: false,
    notesFontSize: 24,
    notesLastIndex: -1,
    feedbackTimers: new Map(),
    suppressNavClickUntil: 0,
    gestureTimer: 0,
  },
  transport: {
    pendingCommands: new Map(),
    commandResultCache: new Map(),
    sessionId: '',
    commandSeq: 0,
    stateRevision: 0,
    lastCommandSeq: new Map(),
    boundChannels: new WeakSet(),
    pingSeq: 0,
    pendingPings: new Map(),
    latencyMs: null,
    lastPongAt: 0,
    lastMessageAt: 0,
    lastPingAt: 0,
    reconnecting: false,
    disconnectTimer: 0,
    wakeLock: null,
    wakeLockWanted: false,
    wakeLockStatus: 'idle',
    wakeLockError: '',
    lastCommandAt: new Map(),
  },
  thumbJob: 0,
}
let toastTimer = 0,
  toastActionHandler = null

function tr(k) {
  return T[state.lang]?.[k] ?? T.en[k] ?? k
}
function initRemotePreferences() {
  state.remoteUi.hapticsSupported = typeof navigator.vibrate === 'function'
  let saved = '',
    presenterSaved = '',
    notesSize = ''
  try {
    saved = localStorage.getItem(`${APP_CONFIG.slug}:remote-haptics`) || ''
    presenterSaved = localStorage.getItem(`${APP_CONFIG.slug}:presenter-view`) || ''
    notesSize = localStorage.getItem(`${APP_CONFIG.slug}:notes-font-size`) || ''
  } catch {}
  state.remoteUi.haptics = state.remoteUi.hapticsSupported && saved !== '0'
  state.remoteUi.presenterView = presenterSaved !== '0'
  const parsed = notesSize.trim() === '' ? 24 : Number(notesSize)
  state.remoteUi.notesFontSize = Number.isFinite(parsed)
    ? Math.max(16, Math.min(44, Math.round(parsed)))
    : 24
  const toggle = $('#remoteHaptics')
  if (toggle) {
    toggle.checked = state.remoteUi.haptics
    toggle.disabled = !state.remoteUi.hapticsSupported
  }
  const presenterToggle = $('#remotePresenterToggle')
  if (presenterToggle) presenterToggle.checked = state.remoteUi.presenterView
  const note = $('#remoteHapticsNote')
  if (note)
    note.textContent = state.remoteUi.hapticsSupported ? tr('hapticsHint') : tr('hapticsUnsupported')
  renderNotesControls()
  renderWakeLockUi()
}
function setRemoteSwipeNavigation(enabled) {
  const next = Boolean(enabled)
  if (next !== state.remoteUi.swipeNavigation) {
    state.remoteUi.swipeNavigation = next
    state.remoteUi.swipeGestureRevision++
  }
  const toggle = $('#remoteSwipeNavigation')
  if (toggle) toggle.checked = next
}
function setRemoteHaptics(enabled) {
  state.remoteUi.haptics = Boolean(enabled) && state.remoteUi.hapticsSupported
  try {
    localStorage.setItem(`${APP_CONFIG.slug}:remote-haptics`, state.remoteUi.haptics ? '1' : '0')
  } catch {}
  const toggle = $('#remoteHaptics')
  if (toggle) toggle.checked = state.remoteUi.haptics
}
function bytesToBase64(bytes) {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step)
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(binary)
}
function base64ToBytes(base64) {
  const binary = atob(base64),
    bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
function previewCacheClear() {
  clearTimeout(state.remoteUi.previewRequestTimer)
  state.remoteUi.previewRequestTimer = 0
  state.remoteUi.previewRetry = null
  for (const entry of state.remoteUi.previewCache.values())
    try {
      URL.revokeObjectURL(entry.url)
    } catch {}
  state.remoteUi.previewCache.clear()
  state.remoteUi.previewErrors.clear()
  state.remoteUi.previewStatus.clear()
  state.remoteUi.notesCache.clear()
  state.remoteUi.notesLastIndex = -1
  const notes = $('#remoteNotesBody')
  delete notes._script
  delete notes._cue
  notes.textContent = tr('notesWaiting')
  for (const el of [$('#remoteCurrentPreview'), $('#remoteNextPreview')]) {
    el.hidden = true
    el.removeAttribute('src')
  }
  state.remoteUi.notesErrors.clear()
  state.preview.assemblies.clear()
  state.remoteUi.lastPreviewRequestKey = ''
  state.remoteUi.lastPreviewRequestAt = 0
  state.remoteUi.previewAttemptStartedAt = 0
  state.remoteUi.previewLastProgressAt = 0
}
function setRemotePresenterView(enabled) {
  state.remoteUi.presenterView = Boolean(enabled)
  try {
    localStorage.setItem(`${APP_CONFIG.slug}:presenter-view`, state.remoteUi.presenterView ? '1' : '0')
  } catch {}
  const toggle = $('#remotePresenterToggle')
  if (toggle) toggle.checked = state.remoteUi.presenterView
  const card = $('.remote-card')
  if (card) card.classList.toggle('presenter-off', !state.remoteUi.presenterView)
  if (!state.remoteUi.presenterView) previewCacheClear()
  renderRemotePresenterView()
  if (state.remoteUi.presenterView) scheduleRemotePreviewRequest(true)
}
function touchCache(map, key, value, limit = PREVIEW_CACHE_LIMIT, onDrop = null) {
  if (map.has(key)) {
    const old = map.get(key)
    map.delete(key)
    if (onDrop && old !== value) onDrop(old)
  }
  map.set(key, value)
  while (map.size > limit) {
    const first = map.keys().next().value,
      entry = map.get(first)
    map.delete(first)
    if (onDrop) onDrop(entry)
  }
}
function haptic(command) {
  if (!state.remoteUi.haptics || !state.remoteUi.hapticsSupported) return
  if (
    !['next', 'previous', 'goto', 'blank', 'pointer-toggle', 'pointer-center', 'timer-reset'].includes(
      command,
    )
  )
    return
  try {
    navigator.vibrate(command === 'blank' || command === 'pointer-toggle' ? 18 : 12)
  } catch {}
}
function templateText(key, values = {}) {
  let text = tr(key)
  for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
function renderNotesControls() {
  const details = $('#remoteNotes'),
    body = $('#remoteNotesBody'),
    value = $('#remoteNotesSizeValue'),
    smaller = $('#remoteNotesSmaller'),
    larger = $('#remoteNotesLarger')
  const size = state.remoteUi.notesFontSize
  if (details) details.style.setProperty('--remote-notes-font-size', `${size}px`)
  if (body) body.style.fontSize = `${size}px`
  if (value) value.textContent = `${size} px`
  if (smaller) smaller.disabled = size <= 16
  if (larger) larger.disabled = size >= 44
}
function setNotesFontSize(size) {
  const next = Math.max(16, Math.min(44, Math.round(Number(size) || 24)))
  if (next === state.remoteUi.notesFontSize) {
    renderNotesControls()
    return
  }
  state.remoteUi.notesFontSize = next
  try {
    localStorage.setItem(`${APP_CONFIG.slug}:notes-font-size`, String(next))
  } catch {}
  renderNotesControls()
}
function adjustNotesFontSize(delta) {
  setNotesFontSize(state.remoteUi.notesFontSize + (Number(delta) || 0))
}
function renderWakeLockUi() {
  const row = $('#remoteWakeRow'),
    status = $('#remoteWakeStatus')
  if (!row || !status) return
  const stateName = state.transport.wakeLockStatus
  row.classList.toggle('is-active', stateName === 'active')
  row.classList.toggle('is-warning', stateName === 'failed' || stateName === 'unsupported')
  status.textContent =
    stateName === 'active'
      ? tr('wakeActive')
      : stateName === 'requesting'
        ? tr('wakeRequesting')
        : stateName === 'unsupported'
          ? tr('wakeUnsupported')
          : stateName === 'failed'
            ? tr('wakeFailed')
            : state.transport.wakeLockWanted && document.visibilityState !== 'visible'
              ? tr('wakePaused')
              : state.transport.wakeLockWanted
                ? tr('wakeRequesting')
                : tr('wakeInactive')
}
function renderConnectionRecoveryUi() {
  const banner = $('#remoteConnectionBanner'),
    title = $('#remoteConnectionBannerTitle'),
    body = $('#remoteConnectionBannerBody'),
    button = $('#remoteReconnectButton'),
    card = $('.remote-card')
  if (!banner) return
  const reconnecting = state.remote.reconnecting,
    lost = state.remote.lost
  banner.hidden = !reconnecting && !lost
  banner.classList.toggle('is-reconnecting', reconnecting)
  banner.classList.toggle('is-lost', lost)
  card?.classList.toggle('is-disconnected', lost)
  if (reconnecting) {
    if (title) title.textContent = tr('connectionUnstableTitle')
    if (body) body.textContent = tr('connectionUnstableBody')
    if (button) button.hidden = true
  } else if (lost) {
    if (title) title.textContent = tr('connectionLostTitle')
    if (body) body.textContent = tr('connectionLostBody')
    if (button) button.hidden = false
  } else if (button) button.hidden = true
}
function slideJumpIndexes(total, current) {
  if (!Number.isFinite(total) || total < 1) return []
  if (total <= 120) return Array.from({ length: total }, (_, i) => i)
  const keep = new Set()
  for (let i = 0; i < 10; i++) keep.add(i)
  for (let i = Math.max(0, current - 20); i <= Math.min(total - 1, current + 20); i++) keep.add(i)
  for (let i = Math.max(0, total - 10); i < total; i++) keep.add(i)
  const sorted = [...keep].sort((a, b) => a - b),
    out = []
  let prev = -1
  for (const i of sorted) {
    if (prev >= 0 && i - prev > 1) out.push(null)
    out.push(i)
    prev = i
  }
  return out
}
function renderSlideJumpDialog(force = false) {
  const dialog = $('#remoteSlideDialog'),
    input = $('#remoteGoto'),
    grid = $('#remoteSlideGrid'),
    currentText = $('#remoteSlideCurrentText'),
    summary = $('#remoteJumpSummary'),
    openButton = $('#remoteSlideJumpOpen')
  const current = Math.max(0, state.remote.index) + 1,
    total = state.remote.totalKnown ? state.remote.total : null
  if (summary) summary.textContent = total ? `${current} / ${total}` : `${current} / ?`
  if (input) {
    if (!dialog?.open || state.remoteUi.slideJumpRevision !== state.remote.deckRevision) {
      input.value = String(current)
      input.setCustomValidity?.('')
      state.remoteUi.slideJumpRevision = state.remote.deckRevision
    }
    input.disabled = !state.remote.connected || state.remote.reconnecting || state.remote.lost
    if (total) input.max = String(total)
    else input.removeAttribute('max')
  }
  if (openButton)
    openButton.disabled = !state.remote.connected || state.remote.reconnecting || state.remote.lost
  if (currentText)
    currentText.textContent = total
      ? templateText('currentSlideStatus', { current, total })
      : templateText('currentSlideStatusUnknown', { current })
  if (!grid || (!force && !dialog?.open)) return
  const gridKey = `${state.remote.deckRevision}:${current}:${total}:${state.lang}:${input?.disabled}`
  if (!force && state.remoteUi.slideJumpGridKey === gridKey) return
  state.remoteUi.slideJumpGridKey = gridKey
  grid.replaceChildren()
  if (!total) {
    const empty = document.createElement('div')
    empty.className = 'remote-slide-grid-empty'
    empty.textContent = tr('manualOnly')
    grid.append(empty)
    return
  }
  for (const index of slideJumpIndexes(total, state.remote.index)) {
    if (index === null) {
      const gap = document.createElement('span')
      gap.className = 'remote-slide-gap'
      gap.textContent = '…'
      gap.setAttribute('aria-hidden', 'true')
      grid.append(gap)
      continue
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'remote-slide-item'
    button.textContent = String(index + 1)
    button.dataset.slideIndex = String(index)
    if (index === state.remote.index) button.setAttribute('aria-current', 'page')
    button.disabled = !state.remote.connected || state.remote.reconnecting || state.remote.lost
    grid.append(button)
  }
}
function openSlideJumpDialog() {
  if (!state.remote.connected || state.remote.reconnecting || state.remote.lost) return
  toggleRemoteMore(false)
  const dialog = $('#remoteSlideDialog')
  if (dialog && !dialog.open) {
    state.remoteUi.slideJumpRevision = null
    dialog.showModal()
  }
  renderSlideJumpDialog(true)
  setTimeout(() => {
    $('#remoteGoto')?.select()
    $('#remoteSlideGrid [aria-current="page"]')?.scrollIntoView({ block: 'center' })
  }, 40)
}
function closeSlideJumpDialog() {
  const dialog = $('#remoteSlideDialog')
  if (dialog?.open) dialog.close()
}
function slideIndexFromInput(input, totalKnown, total) {
  const n = Number(input?.value),
    max = totalKnown ? total : 999,
    valid = String(input?.value || '').trim() !== '' && Number.isInteger(n) && n >= 1 && n <= max
  input?.setCustomValidity(valid ? '' : templateText('slideNumberError', { max }))
  if (!valid) {
    input?.reportValidity()
    return null
  }
  return n - 1
}
function jumpFromInput() {
  const input = $('#remoteGoto'),
    index = slideIndexFromInput(input, state.remote.totalKnown, state.remote.total)
  if (index === null) return
  if (sendCommand('goto', { index })) {
    closeSlideJumpDialog()
    input?.blur()
  }
}
function jumpHostFromInput() {
  const index = slideIndexFromInput($('#slideNumber'), state.totalKnown, state.total)
  if (index !== null) void goTo(index)
}
function commandFeedback(command) {
  const selectors = {
      next: '#remoteNext',
      previous: '#remotePrev',
      goto: '#remoteSlideJumpOpen',
      blank: '#remoteBlank',
      'pointer-toggle': '#remotePointer',
      'pointer-center': '#remotePointerCenter',
      'timer-reset': '#remoteResetTimer',
    },
    selector = selectors[command],
    el = selector ? $(selector) : null
  if (el) {
    const old = state.remoteUi.feedbackTimers.get(selector)
    if (old) clearTimeout(old)
    el.classList.remove('command-feedback')
    void el.offsetWidth
    el.classList.add('command-feedback')
    state.remoteUi.feedbackTimers.set(
      selector,
      setTimeout(() => {
        el.classList.remove('command-feedback')
        state.remoteUi.feedbackTimers.delete(selector)
      }, 240),
    )
  }
  const status = $('#remoteActionStatus')
  if (status) {
    const key =
      command === 'next'
        ? 'actionNextSent'
        : command === 'previous'
          ? 'actionPreviousSent'
          : command === 'goto'
            ? 'actionGotoSent'
            : command === 'blank'
              ? 'actionBlankSent'
              : command === 'pointer-toggle' || command === 'pointer-center'
                ? 'actionPointerSent'
                : command === 'timer-reset'
                  ? 'actionTimerSent'
                  : ''
    if (key) status.textContent = tr(key)
  }
}
function restartRemotePairing() {
  void releaseWakeLock()
  toggleRemoteMore(false)
  closeSlideJumpDialog()
  previewCacheClear()
  state.remote.connected = false
  state.remote.reconnecting = false
  state.remote.lost = false
  state.transport.reconnecting = false
  state.channels.control = null
  state.channels.pointer = null
  state.channels.preview = null
  renderRemoteState()
  if (lan.active) {
    lan.retry()
    return
  }
  try {
    state.pairing?.close()
  } catch {}
  online?.stop()
  connectRemote()
}
function setRemoteMode(active) {
  document.body.classList.toggle('remote-mode', Boolean(active))
  if (!active) closePointer()
}
function toggleRemoteMore(force) {
  state.remoteUi.moreOpen = typeof force === 'boolean' ? force : !state.remoteUi.moreOpen
  const panel = $('#remoteMorePanel'),
    button = $('#remoteMore'),
    pointerPanel = $('#remotePointerPanel')
  if (panel) panel.hidden = !state.remoteUi.moreOpen
  if (button) {
    button.setAttribute('aria-expanded', String(state.remoteUi.moreOpen))
    button.classList.toggle('is-active', state.remoteUi.moreOpen)
  }
  if (state.remoteUi.moreOpen && state.remoteUi.pointerOpen) closePointer()
  if (pointerPanel) pointerPanel.hidden = !state.remoteUi.pointerOpen || state.remoteUi.moreOpen
}
function flashRemoteGesture(direction) {
  const el = $('#remoteGestureFlash')
  if (!el) return
  clearTimeout(state.remoteUi.gestureTimer)
  el.textContent = direction === 'next' ? '→' : '←'
  el.classList.add('show')
  state.remoteUi.gestureTimer = setTimeout(() => el.classList.remove('show'), 150)
}
function dismissToast() {
  clearTimeout(toastTimer)
  toastTimer = 0
  $('#toast')?.classList.remove('show')
  toastActionHandler = null
}
function showAppToast({
  message = '',
  actionLabel = '',
  onAction = null,
  duration = 3200,
  tone = 'default',
} = {}) {
  const el = $('#toast'),
    text = $('#toastText'),
    action = $('#toastAction')
  if (!el || !text) return Object.freeze({ dismiss: dismissToast })
  clearTimeout(toastTimer)
  text.textContent = String(message)
  el.dataset.tone = tone
  toastActionHandler = typeof onAction === 'function' ? onAction : null
  if (action) {
    action.textContent = actionLabel || ''
    action.hidden = !toastActionHandler || !actionLabel
  }
  el.classList.add('show')
  if (duration > 0) toastTimer = setTimeout(dismissToast, duration)
  return Object.freeze({ dismiss: dismissToast })
}
window.AppToast = Object.freeze({ show: showAppToast, dismiss: dismissToast })
function showToast(msg, tone = 'default') {
  window.AppToast.show({ message: msg, tone })
}
function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)),
    m = Math.floor(s / 60),
    r = s % 60,
    h = Math.floor(m / 60)
  return h
    ? `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}
function formatBytes(n) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}
function updateUiText() {
  if (state.phase === 'ready') {
    $('#thumbCount').textContent = state.totalKnown ? String(state.total) : `${state.current + 1}+`
    $('#slideTotal').textContent = state.totalKnown ? String(state.total) : '?'
    const numberInput = $('#slideNumber')
    if (document.activeElement !== numberInput) numberInput.value = String(state.current + 1)
    numberInput.max = String(state.totalKnown ? state.total : 999)
    $('#blankButton').textContent = state.blank ? tr('restoreScreen') : tr('blankScreen')
    $('#pointerButton').textContent = state.pointerVisible ? tr('hidePointer') : tr('showPointer')
  }
  if (!$('#remoteView').hidden) renderRemoteState()
  else updateLinkUi()
}
