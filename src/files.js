// A seekable ZIP directory backed by the File. Media is fetched only when rendered.
// ZIP64 and encrypted Office files require a separate reader.
const MiB = 1024 * 1024
class ZipPackage {
  static async open(file) {
    const zip = new ZipPackage()
    zip.file = file
    zip.entries = new Map()
    zip.files = Object.create(null)
    const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer())
    let pos = tail.byteLength - 22
    while (
      pos >= 0 &&
      (tail.getUint32(pos, true) !== 0x06054b50 ||
        pos + 22 + tail.getUint16(pos + 20, true) !== tail.byteLength)
    )
      pos--
    if (pos < 0) throw Error('ZIP_DIRECTORY')
    const count = tail.getUint16(pos + 10, true),
      size = tail.getUint32(pos + 12, true),
      start = tail.getUint32(pos + 16, true)
    if (!count || count > 32000 || size > 16 * MiB || start + size > file.size) throw Error('ZIP_LIMIT')
    const dir = await file.slice(start, start + size).arrayBuffer(),
      v = new DataView(dir)
    const u16 = (o) => v.getUint16(o, true),
      u32 = (o) => v.getUint32(o, true),
      decoder = new TextDecoder()
    let xmlSize = 0
    for (let i = 0, p = 0; i < count; i++) {
      if (u32(p) !== 0x02014b50) throw Error('ZIP_DIRECTORY')
      const name = decoder.decode(new Uint8Array(dir, p + 46, u16(p + 28))).replaceAll('\\', '/')
      const info = {
        flags: u16(p + 8),
        method: u16(p + 10),
        compressed: u32(p + 20),
        uncompressed: u32(p + 24),
        localOffset: u32(p + 42),
      }
      p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32)
      if (name.endsWith('/')) continue
      if (info.flags & 1 || zip.entries.has(name) || name.split('/').includes('..'))
        throw Error('ZIP_INVALID')
      if (/\.(xml|rels)$/i.test(name)) {
        xmlSize += info.uncompressed
        if (info.uncompressed > 32 * MiB || xmlSize > 256 * MiB) throw Error('ZIP_LIMIT')
      }
      zip.entries.set(name, info)
      zip.files[name] = {
        dir: false,
        _data: { uncompressedSize: info.uncompressed },
        async: (type) => (type === 'string' ? zip.text(name) : zip.getBytes(name)),
      }
    }
    return zip
  }
  has(path) {
    return this.entries.has(path)
  }
  async getBytes(path) {
    const e = this.entries.get(path)
    if (!e || e.uncompressed > 512 * MiB) throw Error('ZIP_LIMIT')
    const h = new DataView(await this.file.slice(e.localOffset, e.localOffset + 30).arrayBuffer())
    if (h.getUint32(0, true) !== 0x04034b50) throw Error('ZIP_HEADER')
    const start = e.localOffset + 30 + h.getUint16(26, true) + h.getUint16(28, true)
    if (start + e.compressed > this.file.size) throw Error('ZIP_SIZE')
    const part = this.file.slice(start, start + e.compressed)
    if (e.method === 0 && e.compressed === e.uncompressed)
      return new Uint8Array(await part.arrayBuffer())
    if (e.method !== 8 || !window.DecompressionStream) throw Error('DECOMPRESSION_UNSUPPORTED')
    const reader = part.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
    const bytes = new Uint8Array(e.uncompressed)
    let offset = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        bytes.set(value, offset)
        offset += value.length
      }
      if (offset !== bytes.length) throw Error('ZIP_SIZE')
    } finally {
      await reader.cancel().catch(() => {})
    }
    return bytes
  }
  async text(path) {
    return new TextDecoder().decode(await this.getBytes(path))
  }
  cleanup() {
    /* The original Blob is owned by the active deck, no copy to free. */
  }
}

// PDF.js takes ownership of each requested range, never of the original File.
async function pdfSource(lib, file) {
  if (file.size < 8 * MiB || !lib.PDFDataRangeTransport)
    return { data: new Uint8Array(await file.arrayBuffer()) }
  const chunk = 512 * 1024
  const first = new Uint8Array(await file.slice(0, chunk).arrayBuffer())
  const transport = new lib.PDFDataRangeTransport(file.size, first)
  let aborted = false
  transport.abort = () => {
    aborted = true
  }
  transport.requestDataRange = async (begin, end) => {
    try {
      const bytes = new Uint8Array(await file.slice(begin, end).arrayBuffer())
      if (!aborted) transport.onDataRange(begin, bytes)
    } catch {
      if (!aborted) {
        showToast('读取失败，请检查原文件是否仍可访问。', 'error')
        transport.onDataRange(begin, new Uint8Array(end - begin))
      }
    }
  }
  return {
    range: transport,
    length: file.size,
    rangeChunkSize: chunk,
    disableStream: true,
    disableAutoFetch: true,
  }
}

// The renderer caches decoded bytes independently from the URLs used by visible pages.
function trimMedia(deck) {
  if (!deck?.presentation) return
  const media = deck.presentation.mediaResolver?.media
  if (!media) return
  let size = 0
  for (const [k, v] of [...media.entries()].reverse()) {
    size += v.byteLength
    if (size > 80 * MiB) media.delete(k)
  }
  const urls = deck.mediaUrlCache
  if (urls.size > 32) {
    const used = new Set(
      Array.from(document.querySelectorAll('#presenterView img, #presenterView image')).flatMap((el) => [
        el.src,
        el.getAttribute('href'),
        el.getAttribute('xlink:href'),
      ]),
    )
    for (const [k, url] of urls) {
      if (urls.size <= 24) break
      if (used.has(url)) continue
      URL.revokeObjectURL(url)
      urls.delete(k)
    }
  }
}

let thumbObserver = null
function resetThumbs() {
  thumbObserver?.disconnect()
  thumbObserver = null
  for (const el of $$('#thumbList .thumb-preview>*')) discardRenderedView(el)
  $('#thumbList').replaceChildren()
}
function buildThumbs(generation) {
  resetThumbs()
  const list = $('#thumbList'),
    job = ++state.thumbJob
  const wanted = new Set(),
    deck = state.deck
  let busy = false
  const live = () => job === state.thumbJob && generation === state.generation
  const release = (btn) => {
    const host = btn.querySelector('.thumb-preview')
    for (const el of [...host.children]) discardRenderedView(el)
    host.replaceChildren()
    deck?.thumbHandles?.delete(Number(btn.dataset.index))
  }
  const pump = async () => {
    if (busy) return
    busy = true
    try {
      while (live()) {
        const btn = [...wanted].find(
          (b) => !b.querySelector('.thumb-preview').firstChild && !b.dataset.loading,
        )
        if (!btn) break
        const i = Number(btn.dataset.index),
          host = btn.querySelector('.thumb-preview')
        btn.dataset.loading = '1'
        try {
          const view =
            state.kind === 'pptx'
              ? await deck.render(i, true)
              : await renderPdfCanvas(i, true, () => live() && wanted.has(btn))
          if (live() && wanted.has(btn) && view) {
            view.removeAttribute('role')
            host.replaceChildren(view)
            if (view.classList.contains('pptx-thumb-frame')) fitPptxDomFrame(view)
            trimMedia(deck)
          } else {
            discardRenderedView(view)
            deck?.thumbHandles?.delete(i)
          }
        } catch {
          host.textContent = '第 ' + (i + 1) + ' 页'
        } finally {
          delete btn.dataset.loading
        }
        await new Promise((r) => setTimeout(r, 0))
      }
    } finally {
      busy = false
    }
  }
  const fragment = document.createDocumentFragment()
  for (let i = 0; i < state.total; i++) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'thumb'
    btn.dataset.index = String(i)
    btn.setAttribute('aria-label', '第 ' + (i + 1) + ' 页')
    btn.innerHTML = '<span class="thumb-num">' + (i + 1) + '</span><span class="thumb-preview"></span>'
    btn.onclick = () => goTo(i)
    fragment.append(btn)
  }
  list.append(fragment)
  thumbObserver = new IntersectionObserver(
    (entries) => {
      if (!live()) return
      for (const e of entries) {
        if (e.isIntersecting) wanted.add(e.target)
        else if (wanted.delete(e.target)) release(e.target)
      }
      void pump()
    },
    { root: list, rootMargin: '90px 0px' },
  )
  for (const child of list.children) thumbObserver.observe(child)
  updateCurrentThumb()
}
