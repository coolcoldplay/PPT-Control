let phoneLocked = false
function applyI18n() {
  for (const node of $$('[data-i18n]')) node.textContent = tr(node.dataset.i18n)
  for (const attr of ['title', 'aria-label', 'placeholder']) {
    const key = 'data-i18n-' + attr
    for (const node of $$('[' + key + ']')) node.setAttribute(attr, tr(node.getAttribute(key)))
  }
  updateUiText()
}
function connectHost() {
  if (lan.host) return lan.connect()
  if (state.remote.connected || state.transport.reconnecting) {
    if (online?.active) return online.stop()
    state.pairing.close()
    onAppDisconnected('host')
    return
  }
  if (online) return online.start('host')
  openPair('host')
}
function connectRemote() {
  if (lan.active) return lan.pinEntry()
  if (online) return online.start('join')
  openPair('join')
}
function refreshClock() {
  if (!document.body.classList.contains('remote-mode')) return
  const timer = $('#timerToggle'),
    running = state.remote.timerStatus === 'running'
  timer.disabled = phoneLocked || !state.remote.connected
  timer.setAttribute('aria-label', running ? '暂停计时' : '开始计时')
  timer.classList.toggle('running', running)
  const remaining = state.remote.durationMs
  const elapsed = remoteElapsedMs()
  const over = remaining > 0 && elapsed > remaining
  timer.classList.toggle('overtime', over)
  timer.classList.toggle('warning', !over && remaining > 0 && remaining - elapsed <= 60000)
  const value = remaining ? Math.abs(remaining - elapsed) : elapsed
  $('#clockText').textContent = (over ? '+' : '') + fmtTime(value)
}
function refreshPhone() {
  const pos = state.remote.index + 1,
    count = state.remote.total || 0
  $('#progress div').style.width = Math.min(100, count ? (100 * pos) / count : 0) + '%'
  const step = state.remote.step || 0,
    steps = state.remote.steps || 0
  $('#pageCaption').textContent =
    '当前 ' + pos + ' / ' + (count || '—') + (steps ? ' · 动画 ' + step + '/' + steps : '')
  $('#remotePrev span').textContent = step > 0 ? '上一步' : '上一页'
  $('#remoteNext span').textContent = step < steps ? '下一步' : '下一页'
  refreshClock()
}
function toggleLock() {
  if (!phoneLocked) closePointer()
  phoneLocked = !phoneLocked
  $('#lockToggle').setAttribute('aria-pressed', String(phoneLocked))
  $('#lockToggle span').textContent = phoneLocked ? '解锁' : '防误触'
  document.body.classList.toggle('read-only', phoneLocked)
  if (phoneLocked) {
    toggleRemoteMore(false)
    closeSlideJumpDialog()
  }
  for (const id of ['remoteNav', 'remotePointerPanel', 'remoteMorePanel', 'pageCaption'])
    $('#' + id).inert = phoneLocked
  $('.remote-tools').inert = phoneLocked
  refreshClock()
}
function initUI() {
  for (const a of $$('.offline-link')) {
    const clean = new URL(location.href)
    clean.hash = ''
    clean.search = ''
    a.href = window.PPT_LOCAL ? '/PPT-Control.html' : online ? './PPT-Control.html' : clean.href
  }
  const clock = $('#timerToggle')
  clock.innerHTML =
    '<svg viewBox="0 0 24 24"><path class="pausedMark" d="M10 8l6 4-6 4z"/><path class="runningMark" d="M10 8v8m4-8v8"/></svg><span id="clockText">00:00</span>'
  clock.onclick = () => {
    const s = state.remote.timerStatus
    sendCommand(s === 'running' ? 'timer-pause' : s === 'paused' ? 'timer-resume' : 'timer-start')
    clock.blur()
  }
  const caption = document.createElement('button')
  caption.id = 'pageCaption'
  caption.title = '跳到指定页'
  caption.onclick = () => {
    if (!phoneLocked) openSlideJumpDialog()
  }
  $('.remote-preview-current .remote-preview-label').replaceChildren(caption)
  $('#lockToggle').onclick = toggleLock
  $('#toggleSlides').onclick = () => {
    const collapsed = $('#remotePresenterView').classList.toggle('hide-slides')
    $('#toggleSlides').setAttribute('aria-label', collapsed ? '展开预览' : '收起预览')
    $('#toggleSlides').setAttribute('aria-expanded', String(!collapsed))
  }
  let gesture
  const row = $('.remote-preview-row')
  row.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now() }
  })
  row.addEventListener('pointercancel', () => {
    gesture = null
  })
  row.addEventListener('pointerup', (e) => {
    const g = gesture
    gesture = null
    if (!g || g.id !== e.pointerId || !state.remoteUi.swipeNavigation || performance.now() - g.t > 800)
      return
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y
    if (Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      sendCommand(dx < 0 ? 'next' : 'previous')
    }
  })
  $('#demoButton').onclick = () => openFile(new File([base64ToBytes(DEMO_DATA)], '中文备注示例.pptx'))
  $('#companionPick').onclick = () => $('#companionFile').click()
  $('#companionFile').onchange = (e) => {
    void addCompanion(e.target.files[0])
    e.target.value = ''
  }
  $('#companionClear').onclick = removeCompanion
  $('#companionText').setAttribute('role', 'status')
  $('#remoteNotesBody').tabIndex = 0
  $('#remoteNotesBody').setAttribute('aria-label', '当前页讲稿')
  // Keep the keyboard and presenter clicker active when a click left focus on a button.
  document.addEventListener('click', (e) => {
    if (e.detail && e.target.closest('button') && document.activeElement === e.target.closest('button'))
      document.activeElement.blur()
  })
}

// Preserve the speaker's scroll position across heartbeats and preview updates.
// Keep every paragraph available even if the deck has fewer animations than cues.
function renderScript(el, text, changed) {
  const parts = text.split(/\[\s*(?:click|下一步)\s*\]/i)
  const follow = parts.length > 1 && state.remote.steps > 0
  const pos = follow ? Math.min(parts.length - 1, Math.max(0, state.remote.step)) : -1
  if (
    !changed &&
    el._script === text &&
    el._cue === pos &&
    el.hasChildNodes() &&
    (follow ? el.querySelector('mark') : el.textContent === text)
  )
    return
  el._script = text
  el._cue = pos
  if (!follow) {
    el.textContent = text
    return
  }
  el.replaceChildren(
    ...parts.map((part, i) => {
      const line = document.createElement(i === pos ? 'mark' : 'div')
      line.textContent = part.trim() || '—'
      if (i === pos) line.setAttribute('aria-current', 'step')
      return line
    }),
  )
  const active = el.querySelector('mark')
  el.scrollTop += active.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
}
