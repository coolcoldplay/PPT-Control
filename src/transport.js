function transportSession() {
  if (state.transport.sessionId) return state.transport.sessionId
  const a = new Uint32Array(3)
  crypto.getRandomValues(a)
  state.transport.sessionId = Array.from(a, (x) => x.toString(36)).join('-')
  return state.transport.sessionId
}
function statePayload() {
  return {
    type: 'state',
    v: PROTOCOL_VERSION,
    features: { commandResults: 1, timer: 1 },
    hostSession: transportSession(),
    revision: ++state.transport.stateRevision,
    step: motion.step,
    steps: motion.count,
    index: state.current,
    total: state.totalKnown ? state.total : null,
    title: state.file?.name || '',
    kind: sharedKind(),
    deckRevision: state.deckRevision,
    blank: state.blank,
    pointer: state.pointerVisible,
    elapsedMs: Math.round(elapsedMs()),
    timer: timerSnapshot(),
  }
}
function sendChannel(name, payload) {
  if (phoneLocked && name === 'pointer') return false
  const ch = state.channels[name]
  if (ch?.readyState === 'open') {
    if (name === 'pointer' && ch.bufferedAmount > POINTER_BUFFER_LIMIT) return false
    try {
      ch.send(JSON.stringify(payload))
      return true
    } catch {}
  }
  return false
}
function syncState() {
  if (state.role === 'host') sendChannel('control', statePayload())
}
function latencyLabel(ms) {
  return Number.isFinite(ms) ? `${Math.max(1, Math.round(ms))} ms` : '—'
}
function updateLinkUi() {
  const label = $('#connectPhoneButton span')
  if (label)
    label.textContent =
      state.remote.connected || state.remote.reconnecting
        ? lan.host
          ? '管理连接'
          : '断开手机'
        : '连接手机'
  const pill = $('#connectionPill')
  pill?.classList.toggle('connected', state.remote.connected && !state.remote.reconnecting)
  pill?.classList.toggle('reconnecting', state.remote.reconnecting)
  if (pill)
    pill.textContent = state.remote.reconnecting
      ? tr('reconnecting')
      : state.remote.connected
        ? document.body.classList.contains('relaying')
          ? '加密中转'
          : tr('connected')
        : tr('notConnected')
  const lt = $('#latencyText')
  if (lt) lt.textContent = latencyLabel(state.transport.latencyMs)
  const rlt = $('#remoteLatency')
  if (rlt) rlt.textContent = latencyLabel(state.remote.latencyMs)
}
function sendHello(role) {
  sendChannel('control', { type: 'hello', v: PROTOCOL_VERSION, role, session: transportSession() })
}
function handlePong(msg) {
  const started = state.transport.pendingPings.get(msg.id)
  if (started == null) return
  state.transport.pendingPings.delete(msg.id)
  state.transport.latencyMs = Math.max(0, performance.now() - started)
  state.transport.lastPongAt = Date.now()
  if (state.role === 'join') state.remote.latencyMs = state.transport.latencyMs
  updateLinkUi()
}
function sendPing() {
  const ch = state.channels.control
  if (ch?.readyState !== 'open') return
  const id = `${transportSession()}:${++state.transport.pingSeq}`
  state.transport.pendingPings.set(id, performance.now())
  while (state.transport.pendingPings.size > 6)
    state.transport.pendingPings.delete(state.transport.pendingPings.keys().next().value)
  sendChannel('control', { type: 'ping', id })
  state.transport.lastPingAt = Date.now()
}
function acceptCommand(msg) {
  const session = String(msg.clientSession || 'legacy'),
    seq = Number(msg.seq) || 0
  if (!seq) return true
  const last = state.transport.lastCommandSeq.get(session) || 0
  if (seq <= last) return false
  state.transport.lastCommandSeq.set(session, seq)
  if (state.transport.lastCommandSeq.size > 12)
    state.transport.lastCommandSeq.delete(state.transport.lastCommandSeq.keys().next().value)
  return true
}
// A transport receipt is not a successful UI update. Results are emitted only after execution.
async function executeHostCommand(msg, channel = state.channels.control) {
  const session = String(msg.clientSession || ''),
    seq = Number(msg.seq),
    key = `${session}:${seq}`,
    revision = state.deckRevision,
    generation = state.generation
  const reply = (result) => {
    if (channel && channel === state.channels.control && channel.readyState === 'open')
      try {
        channel.send(JSON.stringify(result))
      } catch {}
    return result
  }
  const cached = state.transport.commandResultCache.get(key)
  if (session && Number.isSafeInteger(seq) && seq > 0 && cached) return reply(await cached)
  const task = (async () => {
    let result = 'rejected'
    if (
      state.phase === 'ready' &&
      (!msg.hostSession || msg.hostSession === transportSession()) &&
      (msg.deckRevision == null || msg.deckRevision === revision) &&
      acceptCommand(msg)
    ) {
      try {
        const command = msg.command
        if (
          (command === 'next' || command === 'previous') &&
          motion.change(command === 'next' ? 1 : -1)
        ) {
          result = 'applied'
        } else if (['next', 'previous', 'goto'].includes(command)) {
          const target =
            command === 'next'
              ? state.current + 1
              : command === 'previous'
                ? state.current - 1
                : msg.index
          if (
            Number.isInteger(target) &&
            target >= 0 &&
            target < (state.totalKnown ? state.total : 999)
          ) {
            if (target === state.current) result = 'unchanged'
            else {
              const rendered = await goTo(target, command === 'previous')
              result =
                rendered === false ||
                generation !== state.generation ||
                revision !== state.deckRevision ||
                state.current !== target
                  ? 'superseded'
                  : 'applied'
            }
          }
        } else if (command === 'blank') {
          setBlank(!state.blank)
          result = 'applied'
        } else if (command === 'pointer-toggle') {
          togglePointer()
          result = 'applied'
        } else if (command === 'pointer-show' || command === 'pointer-hide') {
          if (msg.center) state.pointerX = state.pointerY = 0.5
          setPointerVisible(command === 'pointer-show')
          result = 'applied'
        } else if (command === 'pointer-center') {
          state.pointerX = 0.5
          state.pointerY = 0.5
          updatePointer()
          syncState()
          result = 'applied'
        } else if (
          ['timer-start', 'timer-pause', 'timer-resume', 'timer-reset', 'timer-duration'].includes(
            command,
          )
        ) {
          result = timerAction(command.slice(6), msg.durationMs) ? 'applied' : 'rejected'
        }
      } catch (error) {
        console.warn('[command result]', error)
        result = 'failed'
      }
    }
    return {
      type: 'command-result',
      v: PROTOCOL_VERSION,
      clientSession: session,
      seq,
      hostSession: transportSession(),
      deckRevision: revision,
      result,
    }
  })()
  if (session && Number.isSafeInteger(seq) && seq > 0) {
    state.transport.commandResultCache.set(key, task)
    while (state.transport.commandResultCache.size > COMMAND_RESULT_CACHE_LIMIT)
      state.transport.commandResultCache.delete(state.transport.commandResultCache.keys().next().value)
  }
  return reply(await task)
}
function renderCommandStatus() {
  const el = $('#remoteCommandStatus')
  if (!el) return
  const status = state.remoteUi.commandStatus || { kind: 'idle' }
  el.hidden = status.kind === 'idle'
  el.dataset.status = status.kind
  el.textContent =
    status.kind === 'pending'
      ? tr('commandPending')
      : status.kind === 'applied'
        ? tr('commandApplied')
        : status.kind === 'unsupported'
          ? tr('commandUnsupported')
          : status.kind === 'unconfirmed'
            ? tr('commandUnconfirmed')
            : ''
}
function trackCommandResult(seq, command) {
  const entry = {
    seq,
    command,
    deckRevision: state.remote.deckRevision,
    hostSession: state.remote.hostSession,
    timer: 0,
    durationDraft:
      command === 'timer-duration'
        ? {
            editRevision: $('#remoteTimerDuration')?.dataset.editRevision || '0',
            value: $('#remoteTimerDuration')?.value,
            minutes: $('#remoteTimerMinutes')?.value,
          }
        : null,
  }
  state.remoteUi.commandStatus = { kind: 'pending', seq, command }
  state.transport.pendingCommands.set(seq, entry)
  entry.timer = setTimeout(() => finishPendingCommand(seq, 'unconfirmed'), COMMAND_RESULT_TIMEOUT_MS)
  renderCommandStatus()
}
function finishPendingCommand(seq, kind) {
  const entry = state.transport.pendingCommands.get(seq)
  if (!entry) return
  clearTimeout(entry.timer)
  state.transport.pendingCommands.delete(seq)
  if (state.remoteUi.commandStatus.seq === seq) {
    state.remoteUi.commandStatus = { kind, seq, command: entry.command }
    renderCommandStatus()
  }
}
function handleCommandResult(msg) {
  if (msg.type !== 'command-result' || msg.clientSession !== transportSession()) return
  const entry = state.transport.pendingCommands.get(msg.seq)
  if (!entry || msg.deckRevision !== entry.deckRevision || msg.hostSession !== entry.hostSession) return
  if (msg.result === 'applied' && entry.command === 'timer-duration') {
    const select = $('#remoteTimerDuration')
    if (
      select &&
      (select.dataset.editRevision || '0') === entry.durationDraft?.editRevision &&
      select.value === entry.durationDraft?.value &&
      $('#remoteTimerMinutes')?.value === entry.durationDraft?.minutes
    )
      select.dataset.dirty = ''
    renderTimerUi()
  }
  finishPendingCommand(msg.seq, msg.result === 'applied' ? 'applied' : 'unconfirmed')
}
function invalidatePendingCommands() {
  for (const seq of [...state.transport.pendingCommands.keys()])
    finishPendingCommand(seq, 'unconfirmed')
}

function previewTransportChannel() {
  const dedicated = state.channels.preview
  if (dedicated?.readyState === 'open') return dedicated
  return null
}
function sendPreviewJson(payload, channel = previewTransportChannel()) {
  if (!channel || channel.readyState !== 'open') return false
  try {
    channel.send(JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}
async function waitPreviewWritable(channel) {
  if (!channel || channel.readyState !== 'open') throw new Error('PREVIEW_CHANNEL_CLOSED')
  if (channel.bufferedAmount < 192 * 1024) return
  // WebSockets expose bufferedAmount but do not fire bufferedamountlow.
  if (channel instanceof LocalChannel) {
    const until = performance.now() + 8000
    while (channel.bufferedAmount > 65536) {
      if (channel.readyState !== 'open') throw Error('PREVIEW_CHANNEL_CLOSED')
      if (performance.now() > until) throw Error('PREVIEW_CHANNEL_BUSY')
      await new Promise((resolve) => setTimeout(resolve, 12))
    }
    return
  }
  channel.bufferedAmountLowThreshold = 64 * 1024
  await new Promise((resolve, reject) => {
    const done = () => {
      channel.removeEventListener('bufferedamountlow', done)
      channel.removeEventListener('close', fail)
      resolve()
    }
    const fail = () => {
      channel.removeEventListener('bufferedamountlow', done)
      reject(new Error('PREVIEW_CHANNEL_CLOSED'))
    }
    channel.addEventListener('bufferedamountlow', done, { once: true })
    channel.addEventListener('close', fail, { once: true })
    setTimeout(done, 1200)
  })
}
async function sendPreviewImage(index, requestId, revision, token, responseChannel = null) {
  const result = await generatePresenterPreview(index)
  if (token !== state.preview.hostToken || revision !== state.deckRevision) return
  const bytes = new Uint8Array(await result.blob.arrayBuffer()),
    total = Math.max(1, Math.ceil(bytes.length / PREVIEW_CHUNK_BYTES)),
    id = `${revision}-${index}-${requestId}-${Date.now().toString(36)}`,
    channel = responseChannel?.readyState === 'open' ? responseChannel : previewTransportChannel()
  if (!channel) throw new Error('PREVIEW_CHANNEL_CLOSED')
  if (
    !sendPreviewJson(
      {
        type: 'preview-meta',
        v: PROTOCOL_VERSION,
        id,
        requestId,
        revision,
        index,
        mime: result.mime,
        width: result.width,
        height: result.height,
        bytes: bytes.length,
        total,
      },
      channel,
    )
  )
    throw new Error('PREVIEW_META_SEND_FAILED')
  for (let seq = 0; seq < total; seq++) {
    if (token !== state.preview.hostToken || revision !== state.deckRevision) return
    if (channel.readyState !== 'open') throw new Error('PREVIEW_CHANNEL_CLOSED')
    await waitPreviewWritable(channel)
    const chunk = bytes.subarray(
      seq * PREVIEW_CHUNK_BYTES,
      Math.min(bytes.length, (seq + 1) * PREVIEW_CHUNK_BYTES),
    )
    if (
      !sendPreviewJson(
        {
          type: 'preview-chunk',
          v: PROTOCOL_VERSION,
          id,
          requestId,
          revision,
          index,
          seq,
          data: bytesToBase64(chunk),
        },
        channel,
      )
    )
      throw new Error('PREVIEW_CHUNK_SEND_FAILED')
  }
}
async function respondPresenterRequest(msg, responseChannel = null) {
  const channel = responseChannel?.readyState === 'open' ? responseChannel : previewTransportChannel()
  if (!channel) return
  const revision = Number(msg.revision) || 0,
    requestId = String(msg.requestId || ''),
    requested = Array.from(
      new Set((Array.isArray(msg.indexes) ? msg.indexes : []).map(Number).filter(Number.isInteger)),
    ).slice(0, 2),
    notesIndex = Number(msg.notesIndex)
  if (state.phase !== 'ready') {
    for (const index of requested)
      sendPreviewJson(
        {
          type: 'preview-status',
          v: PROTOCOL_VERSION,
          requestId,
          revision,
          index,
          stage: 'requesting',
        },
        channel,
      )
    return
  }
  if (revision !== state.deckRevision) {
    syncState()
    return
  }
  const token = state.preview.hostToken,
    indexes = requested.filter((i) => i >= 0 && i < state.total),
    note =
      sharedKind() === 'pdf'
        ? null
        : Number.isInteger(notesIndex) && notesIndex >= 0 && notesIndex < state.notes.length
          ? state.notes[notesIndex] || ''
          : ''
  for (const index of indexes)
    sendPreviewJson(
      { type: 'preview-status', v: PROTOCOL_VERSION, requestId, revision, index, stage: 'generating' },
      channel,
    )
  if (Number.isInteger(notesIndex))
    sendPreviewJson(
      {
        type: 'preview-notes',
        v: PROTOCOL_VERSION,
        requestId,
        revision,
        index: notesIndex,
        kind: sharedKind(),
        text: note,
      },
      channel,
    )
  for (const index of indexes) {
    if (token !== state.preview.hostToken) return
    try {
      await sendPreviewImage(index, requestId, revision, token, channel)
    } catch (error) {
      // Replacing a PDF cancels outstanding renders. Their replies belong to
      // the former deck, so they must never mark a new preview as failed.
      if (
        token !== state.preview.hostToken ||
        revision !== state.deckRevision ||
        channel.readyState !== 'open'
      )
        return
      console.warn('[Presenter preview]', error)
      sendPreviewJson(
        {
          type: 'preview-error',
          v: PROTOCOL_VERSION,
          requestId,
          revision,
          index,
          code: String(error?.message || 'PREVIEW_FAILED').slice(0, 80),
        },
        channel,
      )
    }
  }
}
function cacheRemotePreview(index, blob, mime, width, height) {
  const url = URL.createObjectURL(blob)
  state.remoteUi.previewErrors.delete(index)
  state.remoteUi.previewStatus.delete(index)
  touchCache(
    state.remoteUi.previewCache,
    index,
    { url, mime, width, height },
    PREVIEW_CACHE_LIMIT,
    (entry) => {
      try {
        URL.revokeObjectURL(entry.url)
      } catch {}
    },
  )
}
function previewPlaceholderText(index, short = false) {
  if (state.remote.lost) return tr('previewAfterReconnect')
  if (state.remote.reconnecting) return tr('previewWaitingRecovery')
  if (state.remoteUi.previewErrors.has(index)) return tr('previewUnavailable')
  const stage = state.remoteUi.previewStatus.get(index) || ''
  if (stage === 'requesting') return tr('previewRequesting')
  if (stage === 'generating') return tr('previewGenerating')
  if (stage === 'receiving') return tr('previewReceiving')
  if (stage === 'slow') return tr('previewSlow')
  return tr(short ? 'previewWaitingShort' : 'previewWaiting')
}
function renderRemotePresenterView() {
  const card = $('.remote-card'),
    panel = $('#remotePresenterView'),
    enabled = state.remoteUi.presenterView
  card?.classList.toggle('presenter-off', !enabled)
  if (panel) panel.hidden = !enabled
  if (!enabled) return
  const current = state.remote.index,
    next = current + 1,
    currentEntry = state.remoteUi.previewCache.get(current),
    nextEntry = state.remoteUi.previewCache.get(next),
    currentImg = $('#remoteCurrentPreview'),
    nextImg = $('#remoteNextPreview'),
    currentPlaceholder = $('#remoteCurrentPreviewPlaceholder'),
    nextPlaceholder = $('#remoteNextPreviewPlaceholder')
  if (currentImg) {
    currentImg.hidden = !currentEntry
    if (currentEntry) currentImg.src = currentEntry.url
  }
  if (currentPlaceholder) {
    currentPlaceholder.hidden = Boolean(currentEntry)
    currentPlaceholder.textContent = previewPlaceholderText(current, false)
  }
  const hasNext = !state.remote.totalKnown || next < state.remote.total
  if (nextImg) {
    nextImg.hidden = !nextEntry || !hasNext
    if (nextEntry && hasNext) nextImg.src = nextEntry.url
  }
  if (nextPlaceholder) {
    nextPlaceholder.hidden = Boolean(nextEntry && hasNext)
    nextPlaceholder.textContent = hasNext ? previewPlaceholderText(next, true) : tr('lastSlide')
  }
  const notes = $('#remoteNotesBody'),
    noteEntry = state.remoteUi.notesCache.get(current),
    slideChanged = state.remoteUi.notesLastIndex !== current
  if (notes) {
    if (state.remote.kind === 'pdf') notes.textContent = tr('pdfNoSpeakerNotes')
    else if (state.remote.lost) notes.textContent = tr('notesAfterReconnect')
    else if (state.remote.reconnecting && noteEntry === undefined)
      notes.textContent = tr('notesWaitingRecovery')
    else if (state.remoteUi.notesErrors.has(current)) notes.textContent = tr('notesUnavailable')
    else if (noteEntry === undefined) notes.textContent = tr('notesWaiting')
    else renderScript(notes, noteEntry || tr('noSpeakerNotes'), slideChanged)
    if (slideChanged && !notes.querySelector('mark')) notes.scrollTop = 0
  }
  state.remoteUi.notesLastIndex = current
  renderNotesControls()
  const retryButton = $('#remotePreviewRetry')
  if (retryButton) {
    const status = previewRetryState()
    retryButton.hidden = !status.failed && !status.retrying
    retryButton.disabled =
      status.pending ||
      !state.remote.connected ||
      state.remote.reconnecting ||
      state.remote.lost ||
      !previewTransportChannel()
    retryButton.textContent = tr(status.retrying ? 'previewRetrying' : 'retryPreview')
  }
}
function previewRetryState() {
  const ui = state.remoteUi,
    remote = state.remote,
    indexes = [remote.index]
  if (!remote.totalKnown || remote.index + 1 < remote.total) indexes.push(remote.index + 1)
  const failedIndexes = indexes.filter((i) => !ui.previewCache.has(i) && ui.previewErrors.has(i)),
    notesFailed =
      remote.kind !== 'pdf' && !ui.notesCache.has(remote.index) && ui.notesErrors.has(remote.index),
    retry = ui.previewRetry
  const pending = Boolean(
    (ui.previewAttemptStartedAt &&
      (indexes.some((i) => !ui.previewCache.has(i) && !ui.previewErrors.has(i)) ||
        (remote.kind !== 'pdf' &&
          !ui.notesCache.has(remote.index) &&
          !ui.notesErrors.has(remote.index)))) ||
    (retry &&
      retry.revision === remote.deckRevision &&
      retry.index === remote.index &&
      (retry.indexes.some((i) => !ui.previewCache.has(i) && !ui.previewErrors.has(i)) ||
        (retry.notes && !ui.notesCache.has(remote.index) && !ui.notesErrors.has(remote.index)))),
  )
  return {
    failed: failedIndexes.length > 0 || notesFailed,
    failedIndexes,
    notesFailed,
    pending,
    retrying: Boolean(
      pending && retry && retry.revision === remote.deckRevision && retry.index === remote.index,
    ),
  }
}
function retryRemotePreview() {
  const ui = state.remoteUi,
    remote = state.remote,
    status = previewRetryState()
  if (
    !ui.presenterView ||
    !remote.connected ||
    remote.reconnecting ||
    remote.lost ||
    !previewTransportChannel() ||
    status.pending ||
    !status.failed
  )
    return
  ui.previewRetry = {
    revision: remote.deckRevision,
    index: remote.index,
    indexes: status.failedIndexes,
    notes: status.notesFailed,
    requestIds: new Set(),
  }
  for (const index of status.failedIndexes) {
    ui.previewErrors.delete(index)
    ui.previewStatus.delete(index)
    for (const [id, assembly] of state.preview.assemblies)
      if (assembly.index === index) state.preview.assemblies.delete(id)
  }
  if (status.notesFailed) ui.notesErrors.delete(remote.index)
  ui.lastPreviewRequestKey = ''
  ui.lastPreviewRequestAt = 0
  ui.previewAttemptStartedAt = 0
  ui.previewLastProgressAt = 0
  scheduleRemotePreviewRequest(true)
}
function scheduleRemotePreviewRequest(force = false) {
  clearTimeout(state.remoteUi.previewRequestTimer)
  state.remoteUi.previewRequestTimer = 0
  if (
    !state.remoteUi.presenterView ||
    !state.remote.connected ||
    state.remote.reconnecting ||
    state.remote.lost
  )
    return
  const revision = state.remote.deckRevision,
    index = state.remote.index,
    next = index + 1,
    indexes = [index]
  if (
    state.remoteUi.previewRetry &&
    (state.remoteUi.previewRetry.revision !== revision || state.remoteUi.previewRetry.index !== index)
  )
    state.remoteUi.previewRetry = null
  if (!state.remote.totalKnown || next < state.remote.total) indexes.push(next)
  const missing = indexes.filter(
      (i) => !state.remoteUi.previewCache.has(i) && !state.remoteUi.previewErrors.has(i),
    ),
    needsNotes =
      !state.remoteUi.notesCache.has(index) &&
      !state.remoteUi.notesErrors.has(index) &&
      state.remote.kind !== 'pdf'
  if (!missing.length && !needsNotes) {
    state.remoteUi.previewAttemptStartedAt = 0
    renderRemotePresenterView()
    return
  }
  const now = Date.now(),
    key = `${revision}:${index}:${missing.join(',')}:${needsNotes ? 'n' : ''}`
  const sameRequest = key === state.remoteUi.lastPreviewRequestKey
  if (!sameRequest) {
    const sameSlide = state.remoteUi.lastPreviewRequestKey.startsWith(`${revision}:${index}:`)
    state.remoteUi.lastPreviewRequestKey = key
    if (!sameSlide) state.remoteUi.previewAttemptStartedAt = now
    state.remoteUi.previewLastProgressAt = 0
  } else if (!state.remoteUi.previewAttemptStartedAt) state.remoteUi.previewAttemptStartedAt = now
  const attemptAge = now - state.remoteUi.previewAttemptStartedAt
  if (attemptAge >= 30000) {
    for (const i of missing) {
      state.remoteUi.previewStatus.delete(i)
      state.remoteUi.previewErrors.set(i, 'PREVIEW_TIMEOUT')
    }
    if (needsNotes) state.remoteUi.notesErrors.add(index)
    renderRemotePresenterView()
    return
  }
  for (const i of missing)
    if (!state.remoteUi.previewStatus.has(i))
      state.remoteUi.previewStatus.set(i, attemptAge >= 9000 ? 'slow' : 'requesting')
  renderRemotePresenterView()
  const ch = previewTransportChannel()
  if (!ch) {
    state.remoteUi.previewRequestTimer = setTimeout(() => scheduleRemotePreviewRequest(true), 1000)
    return
  }
  const sinceProgress = state.remoteUi.previewLastProgressAt
    ? now - state.remoteUi.previewLastProgressAt
    : Infinity
  if (force && sinceProgress < 9000) {
    state.remoteUi.previewRequestTimer = setTimeout(
      () => scheduleRemotePreviewRequest(true),
      Math.max(1500, 9000 - sinceProgress),
    )
    return
  }
  if (!force && sameRequest && now - state.remoteUi.lastPreviewRequestAt < 1800) {
    state.remoteUi.previewRequestTimer = setTimeout(() => scheduleRemotePreviewRequest(true), 1800)
    return
  }
  state.remoteUi.lastPreviewRequestAt = now
  const requestId = `${revision}-${index}-${now.toString(36)}-${(state.remoteUi.previewRequestSequence = (state.remoteUi.previewRequestSequence || 0) + 1)}`
  const retry = state.remoteUi.previewRetry
  if (retry && retry.revision === revision && retry.index === index) retry.requestIds.add(requestId)
  if (
    !sendPreviewJson(
      {
        type: 'preview-request',
        v: PROTOCOL_VERSION,
        requestId,
        revision,
        indexes: missing,
        ...(needsNotes ? { notesIndex: index } : {}),
      },
      ch,
    )
  ) {
    for (const i of missing) state.remoteUi.previewStatus.set(i, 'slow')
    renderRemotePresenterView()
  }
  state.remoteUi.previewRequestTimer = setTimeout(() => {
    if (!state.remoteUi.presenterView) return
    const elapsed = Date.now() - state.remoteUi.previewAttemptStartedAt
    if (elapsed >= 9000)
      for (const i of missing)
        if (!state.remoteUi.previewCache.has(i) && !state.remoteUi.previewErrors.has(i))
          state.remoteUi.previewStatus.set(i, 'slow')
    renderRemotePresenterView()
    scheduleRemotePreviewRequest(true)
  }, 3000)
}
function handlePreviewMessage(role, data, channel = null) {
  let msg
  try {
    msg = JSON.parse(data)
  } catch {
    return
  }
  if (Number(msg.v) !== PROTOCOL_VERSION) return
  if (role === 'host') {
    if (msg.type === 'preview-request') void respondPresenterRequest(msg, channel)
    return
  }
  if (role !== 'join' || !state.remoteUi.presenterView) return
  const revision = Number(msg.revision) || 0
  if (revision !== state.remote.deckRevision) return
  const retry = state.remoteUi.previewRetry,
    messageIndex = Number(msg.index)
  if (
    retry &&
    retry.revision === revision &&
    retry.index === state.remote.index &&
    ((msg.type === 'preview-notes' && retry.notes && messageIndex === retry.index) ||
      (msg.type !== 'preview-notes' && retry.indexes.includes(messageIndex))) &&
    !retry.requestIds.has(String(msg.requestId || ''))
  )
    return
  if (String(msg.type || '').startsWith('preview-')) state.remoteUi.previewLastProgressAt = Date.now()
  if (msg.type === 'preview-status') {
    const index = Number(msg.index)
    if (Number.isInteger(index)) {
      state.remoteUi.previewStatus.set(index, String(msg.stage || 'generating'))
      renderRemotePresenterView()
    }
    return
  }
  if (msg.type === 'preview-notes') {
    const index = Number(msg.index)
    if (Number.isInteger(index)) {
      state.remoteUi.notesErrors.delete(index)
      touchCache(state.remoteUi.notesCache, index, String(msg.text || ''), PREVIEW_CACHE_LIMIT)
      renderRemotePresenterView()
    }
    return
  }
  if (msg.type === 'preview-error') {
    const index = Number(msg.index)
    if (Number.isInteger(index) && !state.remoteUi.previewCache.has(index)) {
      state.remoteUi.previewStatus.delete(index)
      state.remoteUi.previewErrors.set(index, String(msg.code || 'PREVIEW_FAILED'))
    }
    renderRemotePresenterView()
    return
  }
  if (msg.type === 'preview-meta') {
    const total = Number(msg.total),
      metaIndex = Number(msg.index)
    if (!msg.id || !Number.isInteger(total) || total < 1 || total > 512) return
    if (Number.isInteger(metaIndex)) state.remoteUi.previewStatus.set(metaIndex, 'receiving')
    renderRemotePresenterView()
    state.preview.assemblies.set(msg.id, {
      revision,
      index: metaIndex,
      mime: String(msg.mime || 'image/webp'),
      width: Number(msg.width) || 0,
      height: Number(msg.height) || 0,
      total,
      chunks: Array(total),
      received: 0,
      createdAt: Date.now(),
    })
    while (state.preview.assemblies.size > 4)
      state.preview.assemblies.delete(state.preview.assemblies.keys().next().value)
    return
  }
  if (msg.type === 'preview-chunk') {
    const a = state.preview.assemblies.get(msg.id),
      seq = Number(msg.seq)
    if (
      !a ||
      a.revision !== revision ||
      !Number.isInteger(seq) ||
      seq < 0 ||
      seq >= a.total ||
      a.chunks[seq]
    )
      return
    try {
      a.chunks[seq] = base64ToBytes(String(msg.data || ''))
      a.received++
    } catch {
      state.preview.assemblies.delete(msg.id)
      if (Number.isInteger(a.index)) {
        state.remoteUi.previewStatus.delete(a.index)
        state.remoteUi.previewErrors.set(a.index, 'PREVIEW_CHUNK_DECODE_FAILED')
      }
      renderRemotePresenterView()
      return
    }
    if (a.received === a.total) {
      state.preview.assemblies.delete(msg.id)
      let size = 0
      for (const c of a.chunks) size += c.length
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const c of a.chunks) {
        bytes.set(c, offset)
        offset += c.length
      }
      cacheRemotePreview(a.index, new Blob([bytes], { type: a.mime }), a.mime, a.width, a.height)
      renderRemotePresenterView()
      scheduleRemotePreviewRequest(false)
    }
  }
}
function handleControlMessage(role, data, channel = null) {
  let msg
  try {
    msg = JSON.parse(data)
  } catch {
    return
  }
  state.transport.lastMessageAt = Date.now()
  if (String(msg.type || '').startsWith('preview-')) {
    handlePreviewMessage(role, data, channel)
    return
  }
  if (msg.type === 'ping') {
    sendChannel('control', { type: 'pong', id: msg.id })
    return
  }
  if (msg.type === 'pong') {
    handlePong(msg)
    return
  }
  if (msg.type === 'hello') {
    if (role === 'host') syncState()
    return
  }
  if (msg.type === 'ack') return
  if (msg.type === 'command-result') {
    if (role === 'join') handleCommandResult(msg)
    return
  }
  if (role === 'host' && msg.type === 'command') {
    void executeHostCommand(msg, channel || state.channels.control)
  } else if (role === 'join' && msg.type === 'state') {
    const hostSession = String(msg.hostSession || '')
    if (state.remote.hostSession && hostSession !== state.remote.hostSession)
      invalidatePendingCommands()
    state.remote.hostSession = hostSession
    state.remote.features = msg.features && typeof msg.features === 'object' ? msg.features : {}
    state.remote.connected = true
    state.remote.reconnecting = false
    state.remote.lost = false
    state.remote.everConnected = true
    state.remote.index = Number(msg.index) || 0
    state.remote.step = Number(msg.step) || 0
    state.remote.steps = Number(msg.steps) || 0
    state.remote.total = Number(msg.total) || 0
    state.remote.totalKnown = Number.isFinite(msg.total) && msg.total > 0
    state.remote.title = msg.title || 'Presentation'
    state.remote.kind = msg.kind || ''
    const incomingRevision = Number(msg.deckRevision) || 0
    if (incomingRevision !== state.remote.deckRevision) {
      invalidatePendingCommands()
      const durationDraft = $('#remoteTimerDuration')
      if (durationDraft) durationDraft.dataset.dirty = ''
      state.remote.deckRevision = incomingRevision
      previewCacheClear()
      state.remoteUi.previewRevision = incomingRevision
    }
    state.remote.blank = Boolean(msg.blank)
    state.remote.pointer = Boolean(msg.pointer)
    state.remote.timerStatus = ['idle', 'running', 'paused'].includes(msg.timer?.status)
      ? msg.timer.status
      : 'idle'
    state.remote.durationMs =
      Number.isFinite(msg.timer?.durationMs) &&
      msg.timer.durationMs >= 0 &&
      msg.timer.durationMs <= 10800000
        ? msg.timer.durationMs
        : 0
    state.remote.elapsedMs = Math.max(0, Number(msg.timer?.elapsedMs ?? msg.elapsedMs) || 0)
    state.remote.receivedAt = performance.now()
    renderRemoteState()
    updateLinkUi()
    scheduleRemotePreviewRequest(false)
  }
}
function handlePointerMessage(role, data) {
  if (role !== 'host' || !state.pointerVisible || state.phase !== 'ready') return
  let msg
  try {
    msg = JSON.parse(data)
  } catch {
    return
  }
  if (msg.type === 'pointer-delta') {
    state.pointerX = Math.max(
      0,
      Math.min(1, state.pointerX + (Number(msg.dx) || 0) * state.pointerSensitivity),
    )
    state.pointerY = Math.max(
      0,
      Math.min(1, state.pointerY + (Number(msg.dy) || 0) * state.pointerSensitivity),
    )
  } else if (msg.type === 'pointer-absolute') {
    const x = Number(msg.x),
      y = Number(msg.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    state.pointerX = Math.max(0, Math.min(1, x))
    state.pointerY = Math.max(0, Math.min(1, y))
  } else return
  // A late packet on the unordered WebRTC channel must never revive a released pointer.
  updatePointer()
}
function remoteElapsedMs() {
  return (
    state.remote.elapsedMs +
    (state.remote.timerStatus === 'running'
      ? Math.max(0, performance.now() - state.remote.receivedAt)
      : 0)
  )
}
function renderRemoteState() {
  refreshPhone()
  const dot = $('#remoteDot')
  dot.classList.toggle(
    'connected',
    state.remote.connected && !state.remote.reconnecting && !state.remote.lost,
  )
  dot.classList.toggle('reconnecting', state.remote.reconnecting)
  $('#remoteConnectionText').textContent = state.remote.reconnecting
    ? tr('reconnecting')
    : state.remote.lost
      ? tr('disconnected')
      : state.remote.connected
        ? document.body.classList.contains('relaying')
          ? '加密中转'
          : tr('remoteConnected')
        : tr('connecting')
  $('#remoteDeckTitle').textContent = state.remote.title || 'PPT Control'
  $('#remoteCurrent').textContent = String(state.remote.index + 1)
  $('#remoteTotal').textContent = state.remote.totalKnown ? String(state.remote.total) : '?'
  $('#remoteTimer').textContent = fmtTime(remoteElapsedMs())
  const blank = $('#remoteBlank'),
    pointer = $('#remotePointer')
  blank.classList.toggle('is-warning', state.remote.blank)
  blank.setAttribute('aria-pressed', String(state.remote.blank))
  $('#remoteBlankLabel').textContent = state.remote.blank ? tr('restoreScreen') : tr('blankScreen')
  paintPointerButton()
  const enabled = state.remote.connected && !state.remote.reconnecting && !state.remote.lost
  $('#remotePrev').disabled = !enabled || (state.remote.index <= 0 && !state.remote.step)
  $('#remoteNext').disabled =
    !enabled ||
    (state.remote.totalKnown &&
      state.remote.index >= state.remote.total - 1 &&
      !(state.remote.step < state.remote.steps))
  for (const el of [
    blank,
    pointer,
    $('#remoteResetTimer'),
    $('#remoteGotoButton'),
    $('#remotePointerCenter'),
  ])
    if (el) el.disabled = !enabled
  const input = $('#remoteGoto')
  if (input) {
    input.disabled = !enabled
    if (state.remote.totalKnown) input.max = String(state.remote.total)
    else input.removeAttribute('max')
  }
  const confirm = $('#remoteGotoConfirm')
  if (confirm) confirm.disabled = !enabled
  const swipeToggle = $('#remoteSwipeNavigation')
  if (swipeToggle) swipeToggle.checked = state.remoteUi.swipeNavigation
  const toggle = $('#remoteHaptics')
  if (toggle) {
    toggle.checked = state.remoteUi.haptics
    toggle.disabled = !state.remoteUi.hapticsSupported
  }
  const note = $('#remoteHapticsNote')
  if (note)
    note.textContent = state.remoteUi.hapticsSupported ? tr('hapticsHint') : tr('hapticsUnsupported')
  toggleRemoteMore(state.remoteUi.moreOpen)
  $('#remotePointerCenter').disabled = !enabled
  renderRemotePresenterView()
  renderConnectionRecoveryUi()
  renderWakeLockUi()
  renderSlideJumpDialog()
  renderCommandStatus()
  renderTimerUi()
  const presenterToggle = $('#remotePresenterToggle')
  if (presenterToggle) presenterToggle.checked = state.remoteUi.presenterView
  updateLinkUi()
}
function sendCommand(command, extra = {}) {
  if (phoneLocked) return false
  if (command.startsWith('timer-') && state.remote.features?.timer !== 1) return false
  if (
    command === 'goto' &&
    (!Number.isInteger(extra.index) ||
      extra.index < 0 ||
      extra.index >= (state.remote.totalKnown ? state.remote.total : 999))
  )
    return false
  if (!state.remote.connected || state.remote.reconnecting || state.remote.lost) return false
  if (command === 'previous' && state.remote.index <= 0 && !state.remote.step) return false
  if (
    command === 'next' &&
    state.remote.totalKnown &&
    state.remote.index >= state.remote.total - 1 &&
    !(state.remote.step < state.remote.steps)
  )
    return false
  const now = performance.now(),
    last = state.transport.lastCommandAt.get(command) || 0
  if (
    last &&
    ['next', 'previous', 'blank', 'pointer-toggle', 'timer-reset'].includes(command) &&
    now - last < 140
  )
    return false
  state.transport.lastCommandAt.set(command, now)
  const seq = ++state.transport.commandSeq,
    supported = state.remote.features?.commandResults === 1
  if (supported) trackCommandResult(seq, command)
  else {
    state.remoteUi.commandStatus = { kind: 'unsupported', seq, command }
    renderCommandStatus()
  }
  const sent = sendChannel('control', {
    type: 'command',
    v: PROTOCOL_VERSION,
    clientSession: transportSession(),
    seq,
    command,
    ...extra,
    ...(supported
      ? { deckRevision: state.remote.deckRevision, hostSession: state.remote.hostSession }
      : {}),
  })
  if (!sent && supported) finishPendingCommand(seq, 'unconfirmed')
  if (sent) {
    haptic(command)
    commandFeedback(command)
  }
  return sent
}

async function ensureWakeLock() {
  if (!state.transport.wakeLockWanted) {
    state.transport.wakeLockStatus = 'idle'
    renderWakeLockUi()
    return
  }
  if (!navigator.wakeLock?.request) {
    state.transport.wakeLockStatus = 'unsupported'
    renderWakeLockUi()
    return
  }
  if (document.visibilityState !== 'visible') {
    state.transport.wakeLockStatus = 'idle'
    renderWakeLockUi()
    return
  }
  try {
    if (state.transport.wakeLock && !state.transport.wakeLock.released) {
      state.transport.wakeLockStatus = 'active'
      renderWakeLockUi()
      return
    }
    state.transport.wakeLockStatus = 'requesting'
    state.transport.wakeLockError = ''
    renderWakeLockUi()
    const lock = await navigator.wakeLock.request('screen')
    if (!state.transport.wakeLockWanted) {
      try {
        await lock.release()
      } catch {}
      return
    }
    state.transport.wakeLock = lock
    state.transport.wakeLockStatus = 'active'
    renderWakeLockUi()
    lock.addEventListener('release', () => {
      if (state.transport.wakeLock === lock) state.transport.wakeLock = null
      if (!state.transport.wakeLockWanted) state.transport.wakeLockStatus = 'idle'
      else if (document.visibilityState !== 'visible') state.transport.wakeLockStatus = 'idle'
      else state.transport.wakeLockStatus = 'requesting'
      renderWakeLockUi()
    })
  } catch (error) {
    state.transport.wakeLock = null
    state.transport.wakeLockStatus = 'failed'
    state.transport.wakeLockError = String(error?.message || error || '')
    console.info('[Wake Lock unavailable]', state.transport.wakeLockError)
    renderWakeLockUi()
  }
}
async function releaseWakeLock() {
  state.transport.wakeLockWanted = false
  const lock = state.transport.wakeLock
  state.transport.wakeLock = null
  state.transport.wakeLockStatus = 'idle'
  state.transport.wakeLockError = ''
  renderWakeLockUi()
  try {
    await lock?.release?.()
  } catch {}
}
function clearDisconnectTimer() {
  clearTimeout(state.transport.disconnectTimer)
  state.transport.disconnectTimer = 0
}
function markTransportRecovered(role) {
  clearDisconnectTimer()
  const wasConnected = state.remote.connected && !state.remote.reconnecting && !state.remote.lost,
    wasReconnecting = state.transport.reconnecting || state.remote.reconnecting || state.remote.lost
  state.transport.reconnecting = false
  state.remote.reconnecting = false
  state.remote.lost = false
  state.remote.connected = true
  state.remote.everConnected = true
  if (role === 'join') {
    state.transport.wakeLockWanted = true
    void ensureWakeLock()
    renderRemoteState()
  } else {
    syncState()
  }
  updateLinkUi()
  if ($('#pairDialog').open)
    setTimeout(() => {
      if (state.remote.connected && $('#pairDialog').open) $('#pairDialog').close()
    }, 0)
  if (wasReconnecting) showToast(tr('rtcRestored'))
  else if (!wasConnected && role === 'host') showToast(tr('rtcReady'))
}
function onTransportState(role, status) {
  if (status === 'connected') {
    if (state.channels.control?.readyState === 'open') markTransportRecovered(role)
    return
  }
  if (status === 'disconnected') {
    onAppDisconnected(role, true)
    return
  }
  if (status === 'failed' || status === 'closed') onAppDisconnected(role, false)
}
function bindTransportState(role, pc) {
  if (!pc || pc.__bkPresentationBound) return
  pc.__bkPresentationBound = true
  pc.addEventListener('connectionstatechange', () => onTransportState(role, pc.connectionState))
}
function rememberChannel(role, channel) {
  if (role === 'host' || role === 'join') state.role = role
  if (channel.label === CONTROL_CHANNEL) state.channels.control = channel
  if (channel.label === POINTER_CHANNEL) state.channels.pointer = channel
  if (channel.label === PREVIEW_CHANNEL) state.channels.preview = channel
  if (!state.transport.boundChannels.has(channel)) {
    state.transport.boundChannels.add(channel)
    channel.addEventListener('open', () => {
      if (channel.label === CONTROL_CHANNEL) {
        state.transport.lastPongAt = Date.now()
        sendHello(role)
        markTransportRecovered(role)
        if (role === 'host') setTimeout(syncState, 30)
      } else if (channel.label === PREVIEW_CHANNEL && role === 'join') {
        scheduleRemotePreviewRequest(true)
      }
    })
    channel.addEventListener('close', () => {
      if (state.channels.control === channel) {
        invalidatePendingCommands()
        state.channels.control = null
      }
      if (state.channels.pointer === channel) state.channels.pointer = null
      if (state.channels.preview === channel) state.channels.preview = null
    })
  }
  if (channel.label === CONTROL_CHANNEL && channel.readyState === 'open') {
    state.transport.lastPongAt = Date.now()
    sendHello(role)
    markTransportRecovered(role)
    if (role === 'host') setTimeout(syncState, 30)
  } else if (channel.label === PREVIEW_CHANNEL && channel.readyState === 'open' && role === 'join') {
    scheduleRemotePreviewRequest(true)
  }
}
function onAppConnected(role) {
  state.role = role
  clearDisconnectTimer()
  state.transport.reconnecting = false
  state.remote.reconnecting = false
  state.remote.lost = false
  const channelReady = state.channels.control?.readyState === 'open'
  state.remote.connected = Boolean(channelReady)
  if (role === 'host') {
    if (channelReady) {
      markTransportRecovered(role)
    }
  } else {
    $('#introSection').hidden = true
    $('#startView').hidden = true
    $('#presenterView').hidden = true
    $('#loadStatus').hidden = true
    $('#remoteView').hidden = false
    setRemoteMode(true)
    state.transport.wakeLockWanted = true
    void ensureWakeLock()
    if (channelReady) markTransportRecovered(role)
    else renderRemoteState()
  }
  updateLinkUi()
}
function markTransportLongDisconnected(role) {
  if (!state.transport.reconnecting) return
  clearDisconnectTimer()
  state.remote.reconnecting = false
  state.remote.connected = false
  if (role === 'join') {
    state.remote.lost = state.remote.everConnected
    void releaseWakeLock()
    previewCacheClear()
    closeSlideJumpDialog()
    renderRemoteState()
  } else showToast(tr('rtcLost'), 'warning')
  updateLinkUi()
}
function onAppDisconnected(role, temporary = false) {
  if (role === 'join') closePointer(false)
  if (role === 'host' && state.pointerVisible) setPointerVisible(false)
  if (role === 'join') invalidatePendingCommands()
  if (temporary) {
    if (role === 'join' && state.remote.lost && state.transport.reconnecting) return
    state.transport.reconnecting = true
    state.remote.reconnecting = true
    state.remote.lost = false
    state.remote.connected = true
    updateLinkUi()
    if (role === 'join') renderRemoteState()
    clearDisconnectTimer()
    state.transport.disconnectTimer = setTimeout(
      () => markTransportLongDisconnected(role),
      DISCONNECT_GRACE_MS,
    )
    return
  }
  clearDisconnectTimer()
  state.transport.reconnecting = false
  state.remote.reconnecting = false
  state.remote.connected = false
  state.channels.control = null
  state.channels.pointer = null
  state.channels.preview = null
  state.transport.pendingPings.clear()
  state.transport.latencyMs = null
  if (role === 'join') {
    state.remote.lost = state.remote.everConnected
    void releaseWakeLock()
    previewCacheClear()
    closeSlideJumpDialog()
  }
  updateLinkUi()
  if (role === 'host') showToast(tr('rtcLost'), 'warning')
  else renderRemoteState()
}

function setupPairing() {
  state.pairing = AppWebRtcQrPairing.mount($('#peerPairing'), {
    language: 'en',
    createDefaultChannel: true,
    dataChannelLabel: CONTROL_CHANNEL,
    dataChannelInit: { ordered: true },
    payloadPrefix: 'bkpr1',
    qrPrefix: 'bkprq1',
    notify: (m, tone) => showToast(m, tone === 'warning' ? 'warning' : 'default'),
    onPeerCreated({ role, pc, createDataChannel }) {
      bindTransportState(role, pc)
      if (role === 'host') {
        rememberChannel(role, createDataChannel(POINTER_CHANNEL, { ordered: false, maxRetransmits: 0 }))
        rememberChannel(role, createDataChannel(PREVIEW_CHANNEL, { ordered: true }))
      }
    },
    onChannel({ role, channel }) {
      rememberChannel(role, channel)
    },
    onMessage({ role, channel, data }) {
      if (channel.label === CONTROL_CHANNEL) handleControlMessage(role, data, channel)
      else if (channel.label === POINTER_CHANNEL) handlePointerMessage(role, data)
      else if (channel.label === PREVIEW_CHANNEL) handlePreviewMessage(role, data, channel)
    },
    onConnected({ role }) {
      onAppConnected(role)
    },
    onDisconnected({ role, temporary }) {
      onAppDisconnected(role, Boolean(temporary))
    },
  })
}
function openPair(mode) {
  state.role = mode
  invalidatePendingCommands()
  state.remote.features = {}
  state.remote.hostSession = ''
  if (mode === 'join') {
    state.remote.connected = false
    state.remote.reconnecting = false
    state.remote.lost = false
  }
  $('#pairTitle').textContent = mode === 'host' ? tr('pairTitle') : tr('remotePairTitle')
  $('#pairLead').textContent = mode === 'host' ? tr('pairLead') : tr('remotePairLead')
  state.channels.control = null
  state.channels.pointer = null
  state.channels.preview = null
  $('#pairDialog').showModal()
  const action = mode === 'host' ? state.pairing.startHost() : state.pairing.startJoin()
  Promise.resolve(action).catch((error) => showToast(error?.message || tr('pairFailed'), 'warning'))
}
