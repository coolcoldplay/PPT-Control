// One short-lived rendezvous per invitation. SDP is encrypted in the browser.
// Explicitly enabled fallback carries sealed browser frames only.
const origin = 'https://coolcoldplay.github.io'
const ttl = 180000
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === '/') return new Response('PPT Control · pairing v1')
    const role = path.slice(1)
    const protocol = request.headers.get('Sec-WebSocket-Protocol')
    if (
      request.method !== 'GET' ||
      request.headers.get('Upgrade') !== 'websocket' ||
      request.headers.get('Origin') !== origin ||
      !['host', 'join'].includes(role) ||
      !/^ppt-v1-\d{6}$/.test(protocol || '')
    )
      return new Response(null, { status: 403 })
    if (
      env.LIMIT &&
      !(await env.LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' })).success
    )
      return new Response(null, { status: 429 })
    return env.ROOM.getByName(protocol).fetch(request)
  },
}

export class PairRoom {
  constructor(ctx) {
    this.ctx = ctx
  }
  async fetch(request) {
    const role = new URL(request.url).pathname.slice(1)
    const members = this.ctx.getWebSockets()
    const host = role === 'host'
    if (
      host
        ? members.length !== 0
        : members.length !== 1 ||
          members[0].deserializeAttachment().role !== 'host' ||
          members[0].deserializeAttachment().paired ||
          members[0].deserializeAttachment().expires <= Date.now()
    ) {
      return new Response(null, { status: 409 })
    }
    const expires = host ? Date.now() + ttl : members[0].deserializeAttachment().expires
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ role, expires, paired: !host, sent: 0 })
    if (host) {
      await this.ctx.storage.setAlarm(expires)
    } else {
      const pc = members[0]
      pc.serializeAttachment({ ...pc.deserializeAttachment(), paired: true })
      pc.send('ready')
      server.send('ready')
    }
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': request.headers.get('Sec-WebSocket-Protocol') },
    })
  }
  webSocketMessage(ws, message) {
    const info = ws.deserializeAttachment()
    const peer = this.ctx.getWebSockets().find((other) => other !== ws)
    // Both peers start with P-256 keys and sealed descriptions. Additional
    // ciphertext is possible only after both descriptions were sent.
    const now = Date.now()
    if (now - (info.start || 0) >= 1000) {
      info.start = now
      info.burst = 0
    }
    info.burst++
    const other = peer?.deserializeAttachment()
    if (
      !peer ||
      !info.paired ||
      info.expires <= Date.now() ||
      typeof message !== 'string' ||
      info.burst > 160 ||
      info.sent >= 300000 ||
      message.length > 98304 ||
      (info.sent >= 2 && !info.live && (info.role !== 'host' || other.sent < 2)) ||
      (info.sent === 0 ? !/^B[A-Za-z0-9+/]{86}=$/.test(message) : !/^[A-Za-z0-9+/]+=*$/.test(message))
    ) {
      return this.finish()
    }
    if (info.sent === 2 && !info.live) {
      info.live = true
      info.expires = now + 7200000
      peer.serializeAttachment({ ...other, live: true, expires: info.expires })
      this.ctx.storage.setAlarm(info.expires)
    }
    ws.serializeAttachment({ ...info, sent: info.sent + 1 })
    peer.send(message)
  }
  finish() {
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'ended')
  }
  webSocketClose() {
    this.finish()
  }
  webSocketError() {
    this.finish()
  }
  alarm() {
    this.finish()
  }
}
