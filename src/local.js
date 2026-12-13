// The portable launcher is the only server. Files never travel through this channel.
// Each virtual channel uses the same message protocol as the standalone WebRTC path.
class LocalChannel extends EventTarget {
  constructor(socket, name, label) {
    super()
    this.socket = socket
    this.name = name
    this.label = label
    this.readyState = 'open'
  }
  get bufferedAmount() {
    return this.socket.bufferedAmount
  }
  send(data) {
    if (this.readyState !== 'open' || this.socket.readyState !== 1) throw new Error('通道已关闭')
    this.socket.send(JSON.stringify({ op: 'frame', channel: this.name, data }))
  }
  close() {
    this.readyState = 'closed'
    this.dispatchEvent(new Event('close'))
  }
}

const lan = (() => {
  const dialog = $('#linkDialog')
  let socket,
    auth,
    role,
    watchdog,
    retryId,
    stopped = false,
    pairing = false,
    linked = false,
    qrKey = '',
    code = '',
    qrRevision = 0
  const sessionName = 'ppt-control:session'
  const stored = () => {
    try {
      return JSON.parse(sessionStorage.getItem(sessionName))
    } catch {
      return null
    }
  }
  function save(value) {
    auth = value
    try {
      if (value) sessionStorage.setItem(sessionName, JSON.stringify(value))
      else sessionStorage.removeItem(sessionName)
    } catch {}
  }
  function send(op, extra = {}) {
    if (socket?.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify({ op, ...extra }))
    return true
  }
  function panel(title, message, note = '', actions = []) {
    ++qrRevision
    $('#linkHeading').textContent = title
    $('#linkHelp').textContent = message
    $('#linkNote').textContent = note
    for (const id of [
      'manualJoin',
      'pinForm',
      'newLink',
      'acceptLink',
      'forgetLink',
      'linkCode',
      'linkQR',
      'interfaces',
    ]) {
      $('#' + id).hidden = !actions.includes(id)
    }
    $('#linkQR').replaceChildren()
    $('#linkCode').textContent = actions.includes('linkCode') ? code : ''
    if (!dialog.open) dialog.showModal()
  }
  function request() {
    pairing = true
    panel('连接手机', '正在生成连接码…')
    if (!send('invite')) {
      panel('连接尚未就绪', '正在连接本机服务，请稍后再试。', '', ['newLink'])
      retry()
    }
  }
  async function draw() {
    const id = ++qrRevision,
      box = $('#linkQR'),
      url = $('#interfaces').value + '#join=' + qrKey
    $('#joinAddress').textContent = '或用手机浏览器打开 ' + $('#interfaces').value + ' 输入六位连接码'
    try {
      if (!window.qrcode)
        await StandaloneAssets.loadClassicScript('qrcode-generator', 'qrcode', 'qrcode')
      if (id !== qrRevision || !dialog.open) return
      const qr = window.qrcode(0, 'M')
      qr.addData(url)
      qr.make()
      box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 24, scalable: true, alt: '手机连接二维码' })
    } catch {
      panel('无法生成二维码', '请点击下方按钮重新生成。', '', ['newLink'])
    }
  }
  function ticket(m) {
    if (!pairing) return
    const addresses = m.urls || []
    if (!addresses.length) {
      panel('没有找到局域网', '请把电脑连到手机热点或 Wi-Fi，然后重新生成。', '仅支持私有 IPv4 网络。', [
        'newLink',
      ])
      return
    }
    qrKey = m.key
    const select = $('#interfaces')
    select.replaceChildren(...addresses.map((url) => new Option(new URL(url).hostname, url)))
    const actions = ['linkQR', 'newLink', 'manualJoin']
    $('#manualPin').textContent = m.code
    if (addresses.length > 1) actions.push('interfaces')
    panel(
      '用手机相机扫码',
      '手机和电脑连到同一 Wi-Fi，扫码后用系统浏览器打开。',
      (addresses[0].startsWith('https:')
        ? '3 分钟内有效。请在电脑上核对数字。'
        : '3 分钟内有效。HTTP 传输未加密，请使用可信 Wi-Fi 或个人热点。') +
        (addresses.length > 1 ? ' 扫码打不开时，可切换上方地址。' : ''),
      actions,
    )
    void draw()
  }
  function closeChannels() {
    for (const ch of Object.values(state.channels)) if (ch instanceof LocalChannel) ch.close()
    linked = false
  }
  function attach() {
    closeChannels()
    if (role === 'join') previewCacheClear()
    for (const [name, label] of Object.entries({
      pointer: POINTER_CHANNEL,
      preview: PREVIEW_CHANNEL,
      control: CONTROL_CHANNEL,
    })) {
      rememberChannel(role, new LocalChannel(socket, name, label))
    }
    linked = true
    pairing = false
    qrKey = ''
    code = ''
    dialog.close()
    $('#connectPhoneButton').blur()
    $('#linkQR').replaceChildren()
    onAppConnected(role)
    if (role === 'host') syncState()
  }
  function remoteGone() {
    closeChannels()
    onAppDisconnected(role)
    if (role === 'join') {
      $('#remoteView').hidden = true
      $('#startView').hidden = false
      setRemoteMode(false)
      previewCacheClear()
      $('#remoteNotesBody').textContent = ''
    }
  }
  function ended(reason) {
    stopped = true
    clearTimeout(retryId)
    clearInterval(watchdog)
    pairing = false
    save(null)
    socket?.close()
    remoteGone()
    panel('连接已结束', reason || '请让电脑重新生成连接码，再用手机相机扫码。')
  }
  function message(m) {
    switch (m.op) {
      case 'ready':
        if (pairing) request()
        break
      case 'ticket':
        ticket(m)
        break
      case 'verify':
        if (role === 'host' && !pairing) {
          send('cancel')
          return
        }
        code = m.code
        if (role === 'host')
          panel(
            '核对手机上的数字',
            '两边数字一致时，再确认允许这台手机查看备注和控制放映。',
            '不认识这台设备时，请换一个码。',
            ['linkCode', 'acceptLink', 'newLink'],
          )
        else panel('请在电脑上确认', '核对电脑上的数字，点击电脑上的「确认连接」。', '', ['linkCode'])
        break
      case 'linked':
        if (m.key) save({ op: 'resume', key: m.key })
        attach()
        break
      case 'left':
        remoteGone()
        dialog.close()
        break
      case 'offline':
        closeChannels()
        onAppDisconnected(role, true)
        break
      case 'ended':
        if (auth?.op === 'pin') {
          stopped = true
          save(null)
          socket?.close()
          pinEntry('连接码错误、已失效或另一台手机正在申请配对。')
          return
        }
        ended(role === 'host' ? '本机服务已关闭，请重新打开便携版。' : null)
        break
      case 'expired':
        if (pairing) panel('连接码已失效', '请生成新的二维码，再用手机扫码。', '', ['newLink'])
        break
      case 'frame': {
        if (!linked) return
        const ch = state.channels[m.channel]
        if (m.channel === 'control') handleControlMessage(role, m.data, ch)
        else if (m.channel === 'pointer') handlePointerMessage(role, m.data)
        else if (m.channel === 'preview') handlePreviewMessage(role, m.data, ch)
        break
      }
    }
  }
  function dial() {
    if (!auth || stopped) return
    clearTimeout(retryId)
    const s = (socket = new WebSocket(
      (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/link',
    ))
    s.addEventListener('open', () => {
      if (socket === s) send(auth.op, { key: auth.key })
    })
    s.addEventListener('message', (e) => {
      if (socket !== s || stopped) return
      const m = JSON.parse(e.data)
      message(m)
    })
    s.addEventListener('close', () => {
      if (socket !== s || stopped) return
      if (linked) {
        closeChannels()
        onAppDisconnected(role, true)
      }
      if (auth.op === 'join' || auth.op === 'pin') {
        ended('连接码已失效，请重新扫码。')
        return
      }
      if (role === 'host' && state.remote.everConnected) onAppDisconnected(role)
      retryId = setTimeout(dial, 1400)
    })
  }
  function retry() {
    if (stopped) {
      ended()
      return
    }
    if (socket?.readyState === 1) {
      if (!linked && role === 'host' && pairing) send('invite')
      return
    }
    if (socket?.readyState !== 0) dial()
  }
  function pinEntry(message = '在电脑点击「连接手机」，输入二维码下方的六位数字。') {
    panel('输入六位连接码', message, '请确认手机与电脑处于同一局域网。', ['pinForm'])
    $('#pinInput').value = ''
    $('#pinInput').focus()
  }
  $('#pinForm').onsubmit = (e) => {
    e.preventDefault()
    const key = $('#pinInput').value.trim()
    if (!/^[0-9]{6}$/.test(key)) return
    role = 'join'
    stopped = false
    save({ op: 'pin', key })
    panel('连接电脑', '正在核对连接码…')
    dial()
  }
  function start() {
    if (!window.PPT_LOCAL) return
    const params = new URLSearchParams(location.hash.slice(1))
    for (const op of ['host', 'join']) if (params.has(op)) save({ op, key: params.get(op) })
    auth = auth || stored()
    if (!auth || !['host', 'join', 'pin', 'resume'].includes(auth.op)) {
      role = 'join'
      $('#startView').hidden = true
      save(null)
      stopped = true
      pinEntry()
    }
    history.replaceState(null, '', location.pathname)
    role = auth?.op === 'host' ? 'host' : 'join'
    if (role === 'join' && auth) {
      $('#startView').hidden = true
      panel('连接电脑', '正在连接放映电脑…')
    } else if (role === 'host') {
      $('#exitButton').hidden = false
      $('#joinButton').hidden = true
      const how = {
        helpBasicsTitle: '使用便携版',
        helpStep2: '电脑点「连接手机」。手机可开热点让电脑加入，也可连接同一家庭 Wi-Fi。',
        helpStep3: '用相机扫码，或打开二维码下方的网址并输入六位连接码。',
        helpStep4Title: '确认配对',
        helpStep4: '两边显示相同数字后，在电脑确认。二维码 3 分钟有效，仅配对一部手机。',
        helpPrivacyBody:
          '原稿留在电脑，文稿名称、缩略图和备注会通过本机服务发送到已配对手机。默认局域网 HTTP 传输未加密，请使用可信 Wi-Fi 或个人热点。',
        helpRtcNearby: '手机刷新后会尝试重新连接。关闭电脑放映页将断开手机，90 秒后本机服务退出。',
      }
      Object.assign(zh, how)
      applyI18n()
    }
    if (!stopped) dial()
    watchdog = setInterval(() => {
      if (
        linked &&
        Date.now() - state.transport.lastPongAt > 15500 &&
        document.visibilityState === 'visible'
      )
        socket.close()
    }, 3000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !stopped) retry()
    })
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload()
    })
  }
  dialog.addEventListener('close', () => {
    ++qrRevision
    $('#linkQR').replaceChildren()
    if (pairing) {
      pairing = false
      send('cancel')
    }
    if (role === 'join' && !linked) {
      stopped = true
      save(null)
      socket?.close()
      $('#startView').hidden = false
    }
  })
  $('#interfaces').onchange = draw
  $('#cancelLink').onclick = () => {
    dialog.close()
    if (role === 'join') $('#startView').hidden = false
  }
  $('#acceptLink').onclick = () => {
    if (pairing) send('accept', { code })
  }
  $('#newLink').onclick = request
  $('#forgetLink').onclick = () => {
    send('cancel')
    remoteGone()
    dialog.close()
  }
  $('#exitButton').onclick = () => $('#endDialog').showModal()
  $('#keepSession').onclick = () => $('#endDialog').close()
  $('#endSession').onclick = () => {
    $('#endDialog').close()
    send('stop')
    ended('本机服务已关闭，可以关闭此页面。')
  }
  return {
    get active() {
      return Boolean(role)
    },
    pinEntry,
    get host() {
      return role === 'host'
    },
    start,
    retry,
    panel,
    sleep() {
      stopped = true
      clearTimeout(retryId)
      clearInterval(watchdog)
      socket?.close()
    },
    leave() {
      send('leave')
      ended('已断开，需要继续时请重新扫码。')
    },
    connect() {
      if (stopped) {
        panel('服务已关闭', '请重新双击便携版启动。')
        return
      }
      if (linked || (state.remote.everConnected && state.remote.reconnecting)) {
        panel(linked ? '手机已连接' : '手机暂时离线', '换一个码会断开之前的手机。', '', [
          'newLink',
          'forgetLink',
        ])
      } else request()
    },
  }
})()
