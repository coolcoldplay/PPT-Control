// In paired-file mode the host renderer draws PDF pages while the remote
// requests PPTX notes by ordinal page. Keep the original file for instant undo.
let companion = null,
  pairingJob = 0
function sharedKind() {
  return companion ? 'pptx' : state.kind
}
function resetCompanion() {
  companion = null
  pairingJob++
}
function renderCompanion(status = '') {
  const primary = state.file?.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'pptx'
  $('#companionPick').hidden = !!companion
  $('#companionPick').textContent = primary === 'pdf' ? '添加 PPTX 备注' : '用 PDF 固定排版'
  $('#companionClear').hidden = !companion
  $('#companionFile').accept = primary === 'pdf' ? '.pptx' : '.pdf'
  $('#companionText').textContent =
    status ||
    (companion
      ? '已按页搭配「' + companion.name + '」，请核对页序。'
      : primary === 'pdf'
        ? '选择同一版的幻灯片，手机即可看备注。'
        : '可选。复杂图表建议搭配同版 PDF。')
  $('#fileDetail').textContent =
    (companion
      ? 'PDF 画面 + PPTX 备注'
      : primary.toUpperCase() + ' · ' + formatBytes(state.file?.size || 0)) +
    ' · ' +
    state.total +
    ' 页'
}
async function refreshDeckSources() {
  motion.clear()
  state.deckRevision++
  state.preview.hostToken++
  state.preview.hostCache.clear()
  state.preview.hostInflight.clear()
  state.pdfRenderTask?.cancel?.()
  renderCompanion()
  $('#compatDetails').open = false
  renderCompatibility()
  buildThumbs(state.generation)
  if (await renderCurrent()) syncState()
}
async function removeCompanion() {
  pairingJob++
  if (!companion) return
  const old = companion
  companion = null
  if (old.kind === 'pdf') {
    state.preview.hostToken++
    const doc = state.pdfDoc
    state.pdfDoc = null
    state.kind = 'pptx'
    await disposePdf(doc)
  } else state.notes = []
  if (state.phase === 'ready') await refreshDeckSources()
}
async function addCompanion(file) {
  if (!file || state.phase !== 'ready' || companion) return
  const isPdf = state.kind === 'pptx',
    extension = isPdf ? '.pdf' : '.pptx'
  if (!file.name.toLowerCase().endsWith(extension))
    return renderCompanion('请选择 ' + extension + ' 文件。')
  if (file.size > MAX_FILE_BYTES) return renderCompanion(tr('tooLarge'))
  const job = ++pairingJob,
    gen = state.generation
  const current = () => gen === state.generation && job === pairingJob && state.phase === 'ready'
  let doc, notes, count
  renderCompanion('正在逐页检查…')
  try {
    if (isPdf) {
      doc = await loadPdf(file, gen)
      count = doc.numPages
    } else {
      const pkg = await ZipPackage.open(file)
      try {
        const root = xml(await pkg.text('ppt/presentation.xml'))
        count = directChildrenByLocal(localOne(root, 'sldIdLst'), ['sldId']).length
      } finally {
        pkg.cleanup()
      }
      if (count === state.total) notes = await extractPptxSpeakerNotes(pkg, count)
    }
    if (!current()) return
    if (count !== state.total) {
      renderCompanion(
        '页数不一致（' + state.total + ' 和 ' + count + ' 页），未合并。请检查隐藏页和导出范围。',
      )
      return
    }
    if (!isPdf && !notes.some((n) => n.trim()))
      return renderCompanion('未读取到演讲备注，请检查 PPTX 备注区。')
    if (doc) {
      state.pdfDoc = doc
      doc = null
      state.kind = 'pdf'
    } else state.notes = notes
    companion = { name: file.name, kind: isPdf ? 'pdf' : 'pptx' }
    await refreshDeckSources()
  } catch (err) {
    if (!current()) return
    if (companion) await removeCompanion()
    renderCompanion('无法配对这份文件，请检查文件是否完好。')
  } finally {
    if (doc) await disposePdf(doc)
  }
}
async function chooseFiles(files) {
  if (!files.length) return
  if (files.length === 1) return openFile(files[0])
  const pptx = files.find((f) => /\.pptx$/i.test(f.name)),
    pdf = files.find((f) => /\.pdf$/i.test(f.name))
  if (files.length !== 2 || !pptx || !pdf)
    return showToast('请选择一份演示文稿，或同一版的 PDF 和 PPTX。', 'warning')
  if (await openFile(pdf)) await addCompanion(pptx)
}
