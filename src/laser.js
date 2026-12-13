// Contacts are relative. Send normalized positions so a lost move cannot
// offset the following stroke or make the phone and projection drift apart.
const padPosition = { x: 0.5, y: 0.5 }
function paintDot() {
  const dot = $('#padDot')
  dot.style.left = padPosition.x * 100 + '%'
  dot.style.top = padPosition.y * 100 + '%'
  dot.hidden = state.remote.blank
}
function moveDot(dx, dy) {
  padPosition.x = Math.min(1, Math.max(0, padPosition.x + dx))
  padPosition.y = Math.min(1, Math.max(0, padPosition.y + dy))
  paintDot()
  sendChannel('pointer', { type: 'pointer-absolute', ...padPosition })
}
function paintPointerButton() {
  const open = state.remoteUi.pointerOpen
  document.body.classList.toggle('using-pointer', open)
  $('#remotePointer').classList.toggle('is-active', open)
  $('#remotePointer').setAttribute('aria-pressed', String(open))
  $('#remotePointer').setAttribute('aria-label', open ? '收起指示笔' : '指示笔')
  if (open) paintDot()
}
function closePointer(hide = true) {
  if (!state.remoteUi.pointerOpen) return
  state.remoteUi.pointerOpen = false
  resetTouchpad()
  if (hide) sendCommand('pointer-hide')
  $('#remotePointerPanel').hidden = true
  paintPointerButton()
}
function setupLaser() {
  function center() {
    resetTouchpad()
    padPosition.x = padPosition.y = 0.5
    paintDot()
  }
  $('#remotePointerCenter').onclick = () => {
    center()
    sendCommand('pointer-center')
  }
  $('#remotePointer').onclick = () => {
    if (phoneLocked) return
    if (state.remoteUi.pointerOpen) return closePointer()
    toggleRemoteMore(false)
    if (!sendCommand('pointer-show', { center: true })) return
    center()
    state.remoteUi.pointerOpen = true
    $('#remotePointerPanel').hidden = false
    paintPointerButton()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) closePointer()
  })
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => {
      if (state.pointerVisible) updatePointer()
    })
    observer.observe($('#slideSurface'))
    observer.observe($('#slideStage'))
  }
}
