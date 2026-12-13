// Compiled only into the hosted page. A pairing relay carries two public keys
// and sealed descriptions. By default it closes at WebRTC connection.
// If direct negotiation fails, only the host can opt into a sealed relay.
const online = (() => {
  const relay = 'wss://ppt-control-pair.coolcoldplay.workers.dev/'
  const dialog = $('#linkDialog')
  let current, role
  const notice = '请使用同一 Wi-Fi 或个人热点。默认直连，原稿留在电脑。'
  const show = (title, help, actions = [], note = notice) => {
    $('#useRelay').hidden = true
    lan.panel(title, help, note, actions)
    $('#offlinePair').hidden = false
  }
  function stop() {
    const session = current
    current = null
    if (!session) return
    clearTimeout(session.timeout)
    clearTimeout(session.slow)
    for (const ch of session.channels || []) ch.close()
    session.ws?.close()
    session.pc?.close()
    document.body.classList.remove('relaying')
    if (session.linked) onAppDisconnected(session.role)
  }
  function pinEntry(message = '在电脑打开文稿，点「连接手机」，输入二维码下方的六位数字。') {
    stop()
    role = 'join'
    show('输入六位连接码', message, ['pinForm'])
    $('#pinInput').value = ''
    $('#pinInput').focus()
  }
  function fail(s, message) {
    if (s !== current || s.linked) return
    stop()
    if (role === 'join') return pinEntry(message)
    show('暂时无法连接', message, ['newLink'])
  }
  function timeout(s, ms, message) {
    clearTimeout(s.timeout)
    s.timeout = setTimeout(() => fail(s, message), ms)
  }
  function start(mode, pin) {
    stop()
    role = mode
    const host = role === 'host'
    if (!host && !pin) return pinEntry()
    const s = (current = {
      role,
      linked: false,
      pin: pin || String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0'),
    })
    show(host ? '连接手机' : '连接电脑', host ? '正在生成连接码…' : '正在核对连接码…')
    const trouble = '连接码失效或无法访问配对服务。请重试，或改用双向扫码。'
    timeout(s, 10000, trouble)
    if (!window.RTCPeerConnection || !crypto.subtle)
      return fail(s, '请用新版 Chrome、Edge 或 Safari 打开网页。')
    try {
      const ws = (s.ws = new WebSocket(relay + role, 'ppt-v1-' + s.pin))
      ws.onopen = async () => {
        if (current !== s) return
        timeout(s, 180000, '配对已过期，请重新连接。')
        if (!host) return
        try {
          if (!window.qrcode)
            await StandaloneAssets.loadClassicScript('qrcode-generator', 'qrcode', 'qrcode')
          if (current !== s || s.exchange) return
          const url = new URL(location.pathname, location.origin)
          const qr = window.qrcode(0, 'M')
          qr.addData(url.href + '#join=' + s.pin)
          qr.make()
          show(
            '用手机相机扫码',
            '扫码后用浏览器打开，或输入下面的连接码。',
            ['linkQR', 'manualJoin', 'newLink'],
            '3 分钟内有效。' + notice,
          )
          $('#linkQR').innerHTML = qr.createSvgTag({
            cellSize: 6,
            margin: 24,
            scalable: true,
            alt: '手机连接二维码',
          })
          $('#joinAddress').textContent =
            '手机打开 ' + url.host + url.pathname + '，点「用这台设备当遥控器」'
          $('#manualPin').textContent = s.pin
        } catch {
          fail(s, trouble)
        }
      }
      let queue = Promise.resolve()
      ws.onmessage = ({ data }) => {
        queue = queue
          .then(() => receive(s, data))
          .catch(() => (s === current && s.linked ? stop() : fail(s, trouble)))
      }
      ws.onclose = () => {
        if (s !== current) return
        if (s.relaying && s.linked) return stop()
        if (!s.linked) {
          if (!s.exchanged) fail(s, trouble)
          else timeout(s, 3500, trouble)
        }
      }
      ws.onerror = () => fail(s, trouble)
    } catch {
      fail(s, trouble)
    }
  }
  async function receive(s, data) {
    if (s !== current || typeof data !== 'string' || data.length > 98304) return
    const host = s.role === 'host'
    const alg = { name: 'ECDH', namedCurve: 'P-256' }
    const api = crypto.subtle
    if (!s.exchange && data === 'ready') {
      s.exchange = true
      s.keys = await api.generateKey(alg, false, ['deriveBits'])
      const raw = await api.exportKey('raw', s.keys.publicKey)
      if (s === current) s.ws.send(bytesToBase64(new Uint8Array(raw)))
      return
    }
    if (!s.key) {
      const pub = await api.importKey('raw', base64ToBytes(data), alg, false, [])
      const bits = await api.deriveBits({ name: 'ECDH', public: pub }, s.keys.privateKey, 256)
      const material = await api.importKey('raw', bits, 'HKDF', false, ['deriveBits'])
      const bytes = new Uint8Array(
        await api.deriveBits(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new TextEncoder().encode(s.pin),
            info: new TextEncoder().encode('ppt-control/v1'),
          },
          material,
          288,
        ),
      )
      s.sent = s.received = 0
      s.queue = Promise.resolve()
      const code = new DataView(bytes.buffer).getUint32(32) % 10000
      s.key = await api.importKey('raw', bytes.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt'])
      if (s !== current) return
      show(
        host ? '核对手机上的数字' : '请在电脑上确认',
        host ? '两边数字一致时，允许这台手机查看讲稿和控制演示。' : '请确认电脑上的数字与下方一致。',
        host ? ['linkCode', 'acceptLink', 'newLink'] : ['linkCode'],
        '数字不同或不认识这台设备时，请取消连接。',
      )
      $('#linkCode').textContent = String(code).padStart(4, '0')
      return
    }
    if (host && !s.approved) throw Error('invalid sequence')
    const cipher = base64ToBytes(data)
    const plain = await api.decrypt({ name: 'AES-GCM', iv: nonce(!host, ++s.received) }, s.key, cipher)
    if (s !== current) return
    const frame = JSON.parse(new TextDecoder().decode(plain))
    if (frame.channel === 'relay' && !host && !s.linked && s.exchanged) return activateRelay(s)
    if (s.relaying) {
      const ch = s.channels.find((ch) => ch.name === frame.channel)
      if (!ch || typeof frame.data !== 'string') throw Error('invalid channel')
      ch.pending = (ch.pending || '') + frame.data
      if (ch.pending.length > 1048576) throw Error('message too long')
      if (!frame.more) {
        const message = ch.pending
        ch.pending = ''
        handlers[ch.label](s.role, message, ch)
      }
      return
    }
    if (s.exchanged || frame.channel !== 'sdp') throw Error('unexpected frame')
    const description = { type: host ? 'answer' : 'offer', sdp: frame.data }
    if (host) {
      s.exchanged = true
      await s.pc.setRemoteDescription(description)
      s.slow = setTimeout(() => offerRelay(s), 5500)
    } else await negotiate(s, description)
  }
  const handlers = {
    [CONTROL_CHANNEL]: handleControlMessage,
    [POINTER_CHANNEL]: handlePointerMessage,
    [PREVIEW_CHANNEL]: handlePreviewMessage,
  }
  // Disjoint nonce spaces by direction. Both peers consume strictly ordered
  // counters, so replayed, reordered or reflected ciphertext fails closed.
  function nonce(host, seq) {
    const iv = new Uint8Array(12)
    iv[0] = host ? 1 : 2
    new DataView(iv.buffer).setUint32(8, seq)
    return iv
  }
  function seal(s, channel, data, more = false) {
    const bytes = new TextEncoder().encode(JSON.stringify({ channel, data, more }))
    s.queued = (s.queued || 0) + bytes.length
    s.queue = s.queue
      .then(async () => {
        if (s !== current) return
        const iv = nonce(s.role === 'host', ++s.sent)
        const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, s.key, bytes)
        s.queued -= bytes.length
        if (s === current) s.ws.send(bytesToBase64(new Uint8Array(encrypted)))
      })
      .catch(() => {
        if (current === s) stop()
      })
    return s.queue
  }
  function offerRelay(s) {
    if (s !== current || s.linked || !s.exchanged || s.role !== 'host') return
    show(
      '设备未能直连',
      '可以改用个人热点，或允许本次演示通过 Cloudflare 加密中转。',
      [],
      '中转包含预览、备注和遥控指令，原文件留在电脑。本次最长 2 小时。',
    )
    $('#useRelay').hidden = false
  }
  class RelayChannel extends LocalChannel {
    constructor(s, name, label) {
      super(s.ws, name, label)
      this.session = s
    }
    get bufferedAmount() {
      return super.bufferedAmount + (this.session.queued || 0)
    }
    send(data) {
      if (this.session !== current || this.readyState !== 'open') throw Error('Channel closed')
      // Bound the base64 envelope even for long multilingual speaker notes.
      const chunk = 12000
      for (let offset = 0; offset < data.length; offset += chunk) {
        seal(this.session, this.name, data.slice(offset, offset + chunk), offset + chunk < data.length)
      }
    }
  }
  function activateRelay(s) {
    if (s !== current || s.linked || !s.exchanged || s.ws.readyState !== WebSocket.OPEN) return
    s.relaying = s.linked = true
    clearTimeout(s.timeout)
    clearTimeout(s.slow)
    s.pc.close()
    document.body.classList.add('relaying')
    if (s.role === 'host') seal(s, 'relay', '')
    s.channels = []
    for (const [name, label] of Object.entries({
      pointer: POINTER_CHANNEL,
      preview: PREVIEW_CHANNEL,
      control: CONTROL_CHANNEL,
    })) {
      const ch = new RelayChannel(s, name, label)
      s.channels.push(ch)
      rememberChannel(s.role, ch)
    }
    dialog.close()
    onAppConnected(s.role)
    if (s.role === 'host') syncState()
  }
  async function negotiate(s, offer) {
    const host = s.role === 'host'
    show('正在建立直连', '请保持两台设备的页面打开。')
    timeout(s, 110000, '设备无法直连。请试用个人热点，或下载便携版。')
    const pc = (s.pc = new RTCPeerConnection({ iceServers: [] }))
    function attach(ch) {
      if (s !== current || s.relaying || !Object.hasOwn(handlers, ch.label)) return ch.close()
      ch.onmessage = (e) => {
        if (s === current && !s.relaying) handlers[ch.label](s.role, e.data, ch)
      }
      rememberChannel(s.role, ch)
      if (ch.label !== CONTROL_CHANNEL) return
      function ready() {
        if (s !== current || s.linked) return
        s.linked = true
        clearTimeout(s.timeout)
        clearTimeout(s.slow)
        s.ws.close()
        s.key = s.keys = null
        dialog.close()
        onAppConnected(s.role)
      }
      if (ch.readyState === 'open') ready()
      else ch.onopen = ready
      ch.onclose = () => {
        if (s === current && s.linked && !s.relaying) stop()
      }
    }
    pc.onconnectionstatechange = () => {
      if (s !== current || s.relaying) return
      if (pc.connectionState === 'failed') {
        if (s.linked) stop()
        else if (host) offerRelay(s)
        else show('等待电脑选择连接方式', '可以在电脑上选择加密中转。')
      } else if (s.linked) onTransportState(s.role, pc.connectionState)
    }
    if (host) {
      for (const label of Object.keys(handlers))
        attach(
          pc.createDataChannel(
            label,
            label === POINTER_CHANNEL ? { ordered: false, maxRetransmits: 0 } : { ordered: true },
          ),
        )
    } else {
      previewCacheClear()
      pc.ondatachannel = (e) => attach(e.channel)
      await pc.setRemoteDescription(offer)
    }
    await pc.setLocalDescription(host ? await pc.createOffer() : await pc.createAnswer())
    if (pc.iceGatheringState !== 'complete')
      await new Promise((resolve) => {
        const id = setTimeout(resolve, 4500)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(id)
            resolve()
          }
        }
      })
    if (s !== current) return
    if (!host) s.exchanged = true
    await seal(s, 'sdp', pc.localDescription.sdp)
  }
  function init() {
    Object.assign(zh, {
      helpBasicsTitle: '使用网页版',
      helpStep1: '电脑浏览器打开本页，拖入 PPTX 或 PDF。旧版 PPT 请先另存为 PPTX。',
      helpStep3:
        '用手机系统相机扫码，也可在手机打开同一网址，点「用这台设备当遥控器」并输入六位连接码。',
      helpStep4Title: '确认配对',
      helpStep4: '核对两边的四位数字后，电脑点「确认连接」。连接不上时尝试个人热点，或用双向扫码。',
      helpPrivacyBody:
        '配对服务临时转发公钥和加密连接信息。确认后两台设备直接传输文稿名、备注、预览和遥控指令。直连失败可在电脑选择经 Cloudflare 加密中转这些数据。离线版不访问配对服务。',
    })
    document.body.classList.add('online')
    applyI18n()
    $('#pinForm').onsubmit = (e) => {
      e.preventDefault()
      if (/^\d{6}$/.test($('#pinInput').value)) start('join', $('#pinInput').value)
    }
    $('#useRelay').onclick = () => {
      if (current?.approved && current.role === 'host') activateRelay(current)
    }
    $('#newLink').onclick = () => start('host')
    $('#acceptLink').onclick = () => {
      const s = current
      if (s?.role !== 'host' || !s.key || s.approved) return
      s.approved = true
      negotiate(s).catch(() => fail(s, '建立连接失败，请重新配对。'))
    }
    $('#offlinePair').onclick = () => {
      stop()
      dialog.close()
      openPair(role)
    }
    dialog.addEventListener('close', () => {
      if (!dialog.open && !current?.linked) stop()
    })
    const match = location.hash.match(/^#join=(\d{6})$/)
    if (match) {
      history.replaceState(null, '', location.pathname)
      start('join', match[1])
    }
  }
  return {
    start,
    stop,
    init,
    get active() {
      return !!current
    },
  }
})()
