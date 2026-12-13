const { test } = require('node:test')
const assert = require('node:assert/strict')
test('配对中转限制来源、尝试频率、两台设备和过期时间', async () => {
  const { default: worker, PairRoom } = await import('../signaling/worker.mjs')
  const request = (role, origin = 'https://coolcoldplay.github.io') =>
    new Request('https://example.org/' + role, {
      headers: { origin, upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ppt-v1-123456' },
    })
  assert.equal((await worker.fetch(request('host', 'https://other.invalid'), {})).status, 403)
  assert.equal((await worker.fetch(request('invalid'), {})).status, 403)
  assert.equal(
    (await worker.fetch(request('host'), { LIMIT: { limit: () => ({ success: false }) } })).status,
    429,
  )
  const members = []
  const room = new PairRoom({ getWebSockets: () => members })
  assert.equal((await room.fetch(request('join'))).status, 409)
  function socket(role) {
    let data = { role, sent: 0, expires: Date.now() + 30000, paired: true }
    return {
      deserializeAttachment: () => data,
      serializeAttachment: (x) => (data = x),
      close() {
        this.closed = true
      },
      send(s) {
        this.last = s
      },
    }
  }
  const pc = socket('host'),
    phone = socket('join')
  members.push(pc, phone)
  assert.equal((await room.fetch(request('join'))).status, 409)
  assert.equal((await room.fetch(request('host'))).status, 409)
  room.webSocketMessage(pc, 'B'.repeat(87) + '=')
  assert.equal(phone.last.length, 88)
  room.webSocketMessage(pc, 'sealed')
  assert.equal(phone.last, 'sealed')
  room.webSocketMessage(pc, 'extra')
  assert.equal(phone.last, 'sealed')
  assert(pc.closed && phone.closed)
  members.splice(0, 2, socket('host'), socket('join'))
  members[0].serializeAttachment({ role: 'host', paired: true, sent: 0, expires: 0 })
  room.webSocketMessage(members[0], 'B'.repeat(87) + '=')
  assert.equal(members[1].last, undefined)
  assert(members[0].closed && members[1].closed)
})
