function attachEvents() {
  const fileInput = $('#fileInput')
  $('#toastAction')?.addEventListener('click', () => {
    const handler = toastActionHandler
    dismissToast()
    if (handler) handler()
  })
  $('#chooseFileButton').addEventListener('click', (e) => {
    e.stopPropagation()
    fileInput.click()
  })
  $('#changeFileButton').addEventListener('click', () => fileInput.click())
  $('#dropZone').addEventListener('click', (e) => {
    if (e.target.closest('button')) return
    fileInput.click()
  })
  $('#dropZone').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fileInput.click()
    }
  })
  fileInput.addEventListener('change', () => {
    void chooseFiles([...fileInput.files])
    fileInput.value = ''
  })
  for (const ev of ['dragenter', 'dragover'])
    $('#dropZone').addEventListener(ev, (e) => {
      e.preventDefault()
      $('#dropZone').classList.add('is-drag')
    })
  for (const ev of ['dragleave', 'drop'])
    $('#dropZone').addEventListener(ev, (e) => {
      e.preventDefault()
      $('#dropZone').classList.remove('is-drag')
    })
  $('#dropZone').addEventListener('drop', (e) => {
    void chooseFiles([...e.dataTransfer.files])
  })
  $('#prevButton').addEventListener('click', previous)
  $('#nextButton').addEventListener('click', next)
  $('#slideNumber').addEventListener('change', jumpHostFromInput)
  $('#slideNumber').addEventListener('input', (e) => e.currentTarget.setCustomValidity(''))
  $('#stageHit').addEventListener('click', next)
  $('#blankButton').addEventListener('click', () => setBlank(!state.blank))
  $('#compatSummary').addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-compat-slide-index]')
    if (!button || !$('#compatSummary').contains(button) || state.phase !== 'ready') return
    const index = Number(button.dataset.compatSlideIndex)
    if (!Number.isInteger(index) || index < 0 || index >= state.total) return
    if (index === state.current) {
      $('#stageShell').scrollIntoView({ block: 'nearest' })
      return
    }
    void goTo(index).then((rendered) => {
      if (rendered && state.phase === 'ready') $('#stageShell').scrollIntoView({ block: 'nearest' })
    })
  })
  $('#pointerButton').addEventListener('click', togglePointer)
  $('#resetTimerButton').addEventListener('click', resetTimer)
  $('#connectPhoneButton').addEventListener('click', connectHost)
  $('#joinButton').addEventListener('click', connectRemote)
  $('#fullscreenButton').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await $('#stageShell').requestFullscreen()
      else await document.exitFullscreen()
    } catch {
      showToast(tr('fullscreenFailed'), 'warning')
    }
  })
  document.addEventListener('keydown', (e) => {
    if (
      state.phase !== 'ready' ||
      e.defaultPrevented ||
      e.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      document.querySelector('dialog[open]') ||
      ((e.key === ' ' || e.key === 'Enter') && e.target?.closest?.('button,a[href]')) ||
      e.target?.closest?.(
        'input,textarea,select,summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"],[role="slider"],[role="spinbutton"]',
      )
    )
      return
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) {
      e.preventDefault()
      next()
    } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) {
      e.preventDefault()
      previous()
    } else if (e.key === 'Home') {
      e.preventDefault()
      goTo(0)
    } else if (e.key === 'End' && state.totalKnown) {
      e.preventDefault()
      goTo(state.total - 1)
    } else if (e.key.toLowerCase() === 'b') {
      e.preventDefault()
      setBlank(!state.blank)
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault()
      $('#fullscreenButton').click()
    }
  })
  $('#helpButton').addEventListener('click', () => $('#helpDialog').showModal())
  $('#closeHelpButton').addEventListener('click', () => $('#helpDialog').close())
  $('#helpDialog').addEventListener('click', (e) => {
    if (e.target === $('#helpDialog')) $('#helpDialog').close()
  })
  $('#closePairButton').addEventListener('click', () => {
    if (!state.remote.connected) state.pairing?.close()
    $('#pairDialog').close()
  })
  $('#pairDialog').addEventListener('close', () => {
    if (!state.remote.connected) state.pairing?.close()
  })
  $('#remotePrev').addEventListener('click', () => {
    if (performance.now() < state.remoteUi.suppressNavClickUntil) return
    sendCommand('previous')
  })
  $('#remoteNext').addEventListener('click', () => {
    if (performance.now() < state.remoteUi.suppressNavClickUntil) return
    sendCommand('next')
  })
  $('#remoteBlank').addEventListener('click', () => sendCommand('blank'))
  setupLaser()
  $('#remoteMore').addEventListener('click', () => toggleRemoteMore())
  $('#remoteResetTimer').addEventListener('click', () => sendCommand('timer-reset'))
  $('#remoteSlideJumpOpen').addEventListener('click', openSlideJumpDialog)
  $('#remoteGotoButton').addEventListener('click', openSlideJumpDialog)
  $('#remoteGotoConfirm').addEventListener('click', jumpFromInput)
  $('#remoteGoto').addEventListener('input', (e) => e.currentTarget.setCustomValidity(''))
  $('#remoteGoto').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      jumpFromInput()
    }
  })
  $('#remoteSlideGrid').addEventListener('click', (e) => {
    const button = e.target.closest('[data-slide-index]')
    if (!button) return
    const index = Number(button.dataset.slideIndex)
    if (Number.isInteger(index) && sendCommand('goto', { index })) closeSlideJumpDialog()
  })
  $('#remoteSlideDialogClose').addEventListener('click', closeSlideJumpDialog)
  $('#remoteSlideDialog').addEventListener('click', (e) => {
    if (e.target === $('#remoteSlideDialog')) closeSlideJumpDialog()
  })
  $('#remotePreviewRetry').addEventListener('click', retryRemotePreview)
  $('#remoteNotesSmaller').addEventListener('click', () => adjustNotesFontSize(-2))
  $('#remoteNotesLarger').addEventListener('click', () => adjustNotesFontSize(2))
  $('#remoteReconnectButton').addEventListener('click', restartRemotePairing)
  $('#remoteSwipeNavigation').addEventListener('change', (e) =>
    setRemoteSwipeNavigation(e.currentTarget.checked),
  )
  $('#remoteHaptics').addEventListener('change', (e) => setRemoteHaptics(e.currentTarget.checked))
  $('#remotePresenterToggle').addEventListener('change', (e) =>
    setRemotePresenterView(e.currentTarget.checked),
  )
  $('#remoteDisconnectButton').addEventListener('click', () => {
    void releaseWakeLock()
    setRemoteMode(false)
    toggleRemoteMore(false)
    closeSlideJumpDialog()
    previewCacheClear()
    state.remote.lost = false
    if (lan.active) {
      lan.leave()
      state.remote.connected = false
      state.remote.reconnecting = false
      $('#remoteView').hidden = true
      $('#introSection').hidden = false
      $('#startView').hidden = false
      updateLinkUi()
    } else {
      online?.stop()
      state.pairing.close()
      state.remote.connected = false
      state.remote.reconnecting = false
      $('#remoteView').hidden = true
      $('#introSection').hidden = false
      $('#startView').hidden = false
      updateLinkUi()
    }
  })
  setupTouchpad()
  setupRemoteSwipe()
  let pptxFitRaf = 0,
    pdfFitTimer = 0
  const schedulePptxRefit = () => {
    cancelAnimationFrame(pptxFitRaf)
    pptxFitRaf = requestAnimationFrame(refitPptxCurrent)
  }
  const schedulePdfRefit = () => {
    clearTimeout(pdfFitTimer)
    if (state.phase !== 'ready' || state.kind !== 'pdf') return
    pdfFitTimer = setTimeout(() => {
      if (state.phase === 'ready' && state.kind === 'pdf')
        void renderCurrent().catch((error) => {
          console.warn('[PDF resize]', error)
          showToast(tr('slideRenderFailed'), 'warning')
        })
    }, 160)
  }
  window.addEventListener('resize', () => {
    schedulePptxRefit()
    schedulePdfRefit()
  })
  document.addEventListener('fullscreenchange', () => {
    motion.fullscreen()
    if (state.phase === 'ready' && state.kind === 'pdf') schedulePdfRefit()
    else schedulePptxRefit()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.transport.wakeLockWanted) void ensureWakeLock()
    else if (document.visibilityState !== 'visible' && state.transport.wakeLockWanted) {
      state.transport.wakeLockStatus = 'idle'
      renderWakeLockUi()
    }
  })
  window.addEventListener('pagehide', () => {
    closePointer()
    void releaseWakeLock()
    previewCacheClear()
    void cleanupDeck()
    online?.stop()
    lan.sleep()
    state.pairing?.destroy()
  })
}
function setupTimerControls() {
  for (const remote of [false, true]) {
    const prefix = remote ? 'remoteTimer' : 'timer'
    $(remote ? '#remoteTimerStart' : '#timerStartButton').addEventListener('click', () => {
      const status = remote ? state.remote.timerStatus : state.timer.status,
        action = status === 'paused' ? 'resume' : 'start'
      if (remote) sendCommand(`timer-${action}`)
      else timerAction(action)
    })
    $(remote ? '#remoteTimerPause' : '#timerPauseButton').addEventListener('click', () =>
      remote ? sendCommand('timer-pause') : timerAction('pause'),
    )
    $(`#${prefix}Apply`).addEventListener('click', () => applyTimerDuration(remote))
    const select = $(`#${prefix}Duration`),
      input = $(`#${prefix}Minutes`)
    select.addEventListener('change', () => {
      select.dataset.dirty = '1'
      select.dataset.editRevision = String(Number(select.dataset.editRevision || 0) + 1)
      input.hidden = select.value !== 'custom'
    })
    input.addEventListener('input', () => {
      select.dataset.dirty = '1'
      select.dataset.editRevision = String(Number(select.dataset.editRevision || 0) + 1)
      input.setCustomValidity('')
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        applyTimerDuration(remote)
      }
    })
  }
}
// Each contact starts a relative drag. Lifting and touching again never
// teleports the dot, and no gesture here participates in slide navigation.
let resetTouchpad = () => {}
function setupTouchpad() {
  const pad = $('#touchpad')
  let finger = null,
    dx = 0,
    dy = 0,
    frame = 0
  const enabled = () =>
    !phoneLocked &&
    state.remoteUi.pointerOpen &&
    !document.hidden &&
    state.remote.connected &&
    !state.remote.reconnecting &&
    !state.remote.lost
  function flush() {
    frame = 0
    if (enabled() && (dx || dy)) moveDot(dx, dy)
    dx = dy = 0
  }
  resetTouchpad = () => {
    const id = finger?.id
    finger = null
    cancelAnimationFrame(frame)
    frame = dx = dy = 0
    pad.classList.remove('is-active')
    if (id !== undefined && pad.hasPointerCapture(id)) pad.releasePointerCapture(id)
  }
  const track = (e) => {
    if (!finger || finger.id !== e.pointerId || !enabled()) return
    const r = pad.getBoundingClientRect()
    const x = e.clientX,
      y = e.clientY
    dx += (x - finger.x) / Math.max(1, r.width)
    dy += (y - finger.y) / Math.max(1, r.height)
    finger.x = x
    finger.y = y
    if (!frame) frame = requestAnimationFrame(flush)
  }
  pad.addEventListener('contextmenu', (e) => e.preventDefault())
  pad.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || finger || !enabled()) return
    e.preventDefault()
    finger = { id: e.pointerId, x: e.clientX, y: e.clientY }
    pad.setPointerCapture(e.pointerId)
    pad.classList.add('is-active')
    if (!state.remote.pointer) sendCommand('pointer-show')
    track(e)
  })
  pad.addEventListener('pointermove', track)
  pad.addEventListener('pointerup', (e) => {
    if (finger?.id !== e.pointerId) return
    track(e)
    cancelAnimationFrame(frame)
    flush()
    resetTouchpad()
  })
  for (const name of ['pointercancel', 'lostpointercapture']) {
    pad.addEventListener(name, (e) => {
      if (e.pointerId === finger?.id) resetTouchpad()
    })
  }
  window.addEventListener('blur', resetTouchpad)
  pad.addEventListener('keydown', (e) => {
    if (!enabled()) return
    const direction = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      e.key
    ]
    if (!direction) return
    e.preventDefault()
    moveDot(direction[0] * 0.02, direction[1] * 0.02)
  })
}
function setupRemoteSwipe() {
  const nav = $('#remoteNav')
  if (!nav) return
  let tracking = false,
    pointerId = -1,
    startX = 0,
    startY = 0,
    startAt = 0,
    swipeRevision = 0
  nav.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    tracking = true
    pointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    startAt = performance.now()
    swipeRevision = state.remoteUi.swipeGestureRevision
  })
  nav.addEventListener('pointerup', (e) => {
    if (!tracking || e.pointerId !== pointerId) return
    tracking = false
    const dx = e.clientX - startX,
      dy = e.clientY - startY,
      elapsed = performance.now() - startAt
    // Keep drag-click suppression even when swiping is off or the setting changed mid-gesture.
    if (Math.hypot(dx, dy) > 12) state.remoteUi.suppressNavClickUntil = performance.now() + 360
    if (
      !state.remoteUi.swipeNavigation ||
      swipeRevision !== state.remoteUi.swipeGestureRevision ||
      elapsed > 800 ||
      Math.abs(dx) < 52 ||
      Math.abs(dx) < Math.abs(dy) * 1.25
    )
      return
    const command = dx < 0 ? 'next' : 'previous'
    if (sendCommand(command)) flashRemoteGesture(command)
  })
  nav.addEventListener('pointercancel', () => {
    tracking = false
  })
  nav.addEventListener('pointerleave', (e) => {
    if (e.buttons === 0) tracking = false
  })
}

function timerTick() {
  refreshClock()
  const now = Date.now()
  renderTimerUi()
  if (state.phase === 'ready') {
    $('#timerText').textContent = fmtTime(elapsedMs())
    if (
      state.role === 'host' &&
      state.channels.control?.readyState === 'open' &&
      now - (state.transport.lastSyncAt || 0) >= 2000
    ) {
      state.transport.lastSyncAt = now
      syncState()
    }
  }
  if (state.remote.connected) $('#remoteTimer').textContent = fmtTime(remoteElapsedMs())
  if (state.channels.control?.readyState === 'open' && now - state.transport.lastPingAt >= HEARTBEAT_MS)
    sendPing()
  if (
    state.channels.control?.readyState === 'open' &&
    state.transport.lastPongAt &&
    now - state.transport.lastPongAt > HEARTBEAT_TIMEOUT_MS &&
    !state.transport.reconnecting
  )
    onAppDisconnected(state.role, true)
  setTimeout(timerTick, 1000)
}
function init() {
  initRemotePreferences()
  applyI18n()
  setupPairing()
  attachEvents()
  setupTimerControls()
  initUI()
  lan.start()
  online?.init()
  timerTick()
  if (BUILD_MANIFEST?.generatedAtUtc) document.body.dataset.built = BUILD_MANIFEST.generatedAtUtc
}
init()
