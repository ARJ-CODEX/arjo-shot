'use strict';
/* ARJO Shot renderer. Owner: A.R.J. https://github.com/ARJ-CODEX/arjo-shot */
(function () {
  const core = window.ArjoShotCore;
  const api = window.arjoShot || null;
  const $ = (id) => document.getElementById(id);
  const els = {
    canvas: $('stage'), wrap: $('stageWrap'), inner: $('stageInner'), empty: $('emptyState'),
    docInfo: $('docInfo'), toast: $('toast'), textEditor: $('textEditor'),
    color: $('colorInput'), width: $('widthInput'), font: $('fontInput'), pixel: $('pixelInput'),
    fill: $('fillInput'), widthVal: $('widthVal'), fontVal: $('fontVal'), pixelVal: $('pixelVal'),
    zoomVal: $('zoomVal'), cropBar: $('cropBar'), cropInfo: $('cropInfo'),
    cropApply: $('cropApply'), undo: $('undoBtn'), redo: $('redoBtn'),
    save: $('saveBtn'), copy: $('copyBtn'),
    historyList: $('historyList'), historyHint: $('historyHint'),
    captureModal: $('captureModal'), sourceGrid: $('sourceGrid'), captureError: $('captureError'),
    confirmModal: $('confirmModal'), confirmText: $('confirmText'),
    drawer: $('menuDrawer'), scrim: $('menuScrim'),
  };
  const ctx = els.canvas.getContext('2d');

  let settings = core.sanitizeSettings({});
  let tool = settings.defaultTool;
  let baseImage = null;            // HTMLImageElement at native resolution
  let imageId = null;
  let imageName = '';
  let annotations = [];
  let draft = null;
  let cropRect = null;
  let cropStart = null;
  let dragStart = null;
  let textPos = null;
  let textCancelled = false;
  let zoom = 1;
  let zoomMode = 'fit';
  let dirty = false;
  let busy = false;
  const images = new Map();        // imageId -> {dataUrl,width,height,name}
  const undoHistory = core.createHistory(core.LIMITS.maxUndoDepth);
  let historyEntries = [];
  let toastTimer = null;
  let confirmResolve = null;

  /* ---------- small helpers ---------- */

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 4200);
  }

  function confirmDialog(message) {
    if (confirmResolve) return Promise.resolve(false); // never orphan a pending confirm
    els.confirmText.textContent = message;
    els.confirmModal.hidden = false;
    $('confirmYes').focus();
    return new Promise((resolve) => { confirmResolve = resolve; });
  }
  function settleConfirm(value) {
    els.confirmModal.hidden = true;
    if (confirmResolve) { confirmResolve(value); confirmResolve = null; }
  }
  $('confirmYes').addEventListener('click', () => settleConfirm(true));
  $('confirmNo').addEventListener('click', () => settleConfirm(false));

  async function guardDirty(actionLabel) {
    if (!dirty) return true; // a crop with zero annotations is still unsaved work
    return confirmDialog('You have unsaved changes. ' + actionLabel + ' will discard them. Continue?');
  }
  window.addEventListener('beforeunload', (event) => {
    if (dirty) event.preventDefault(); // main asks Stay / Discard and close
  });

  function setBusy(value) {
    busy = value;
    document.body.style.cursor = value ? 'progress' : '';
    refreshButtons();
  }

  function refreshButtons() {
    const has = !!baseImage;
    els.save.disabled = !has || busy;
    els.copy.disabled = !has || busy;
    els.undo.disabled = !undoHistory.canUndo() || busy;
    els.redo.disabled = !undoHistory.canRedo() || busy;
    $('deleteLastBtn').disabled = !annotations.length || busy;
    $('clearBtn').disabled = !annotations.length || busy;
    els.empty.style.display = has ? 'none' : 'flex';
    els.docInfo.textContent = has
      ? imageName + ' — ' + baseImage.naturalWidth + ' × ' + baseImage.naturalHeight +
        ' px, ' + annotations.length + ' annotation' + (annotations.length === 1 ? '' : 's') +
        (dirty ? ', unsaved changes' : '')
      : 'No image yet — capture or import one.';
  }

  /* ---------- image loading ---------- */

  function decodeImage(dataUrl) {
    return new Promise((resolve, reject) => {
      if (!core.parseDataUrl(dataUrl)) { reject(new Error('Image data is corrupt or too large.')); return; }
      const img = new Image();
      img.onload = () => {
        const meta = core.validateImageMeta({ width: img.naturalWidth, height: img.naturalHeight });
        if (!meta.ok) reject(new Error(meta.error));
        else resolve(img);
      };
      img.onerror = () => reject(new Error('That image could not be decoded. It may be corrupt.'));
      img.src = dataUrl;
    });
  }

  function snapshot() {
    return {
      imageId,
      width: baseImage ? baseImage.naturalWidth : 0,
      height: baseImage ? baseImage.naturalHeight : 0,
      name: imageName,
      annotations: core.clone(annotations),
    };
  }

  function pruneImages() {
    const keep = undoHistory.referencedImageIds();
    if (imageId) keep.add(imageId);
    for (const id of [...images.keys()]) if (!keep.has(id)) images.delete(id);
  }

  function pushUndo() {
    undoHistory.push(snapshot());
    pruneImages();
    refreshButtons();
  }

  async function applySnapshot(state) {
    if (!state) return;
    if (state.imageId !== imageId) {
      const record = images.get(state.imageId);
      if (!record) { toast('That step is no longer available.'); return; }
      baseImage = await decodeImage(record.dataUrl);
      imageId = state.imageId;
      imageName = state.name || record.name;
      fitZoom();
    }
    annotations = core.sanitizeAnnotations(state.annotations);
    draft = null; cropRect = null;
    dirty = true; // undo/redo state differs from the last save/copy
    updateCropBar();
    layoutCanvas();
    redraw();
    refreshButtons();
  }

  async function loadImage(dataUrl, name, action) {
    // Decode and validate first: a corrupt or oversized image must never
    // replace the image currently being edited.
    const img = await decodeImage(dataUrl);
    imageId = core.makeId('img');
    images.set(imageId, { dataUrl, width: img.naturalWidth, height: img.naturalHeight, name: name || 'Screenshot' });
    baseImage = img;
    imageName = name || 'Screenshot';
    annotations = [];
    draft = null; cropRect = null; dirty = false;
    undoHistory.reset(snapshot());
    pruneImages();
    zoomMode = 'fit';
    fitZoom();
    updateCropBar();
    layoutCanvas();
    redraw();
    refreshButtons();
    if (action) addHistoryEntry(action, dataUrl, img.naturalWidth, img.naturalHeight, imageName);
  }

  /* ---------- canvas layout and drawing ---------- */

  function fitZoom() {
    if (!baseImage) { zoom = 1; return; }
    const availW = Math.max(200, els.wrap.clientWidth - 40);
    const availH = Math.max(200, els.wrap.clientHeight - 40);
    zoom = core.fitScale(availW, availH, baseImage.naturalWidth, baseImage.naturalHeight, 1);
  }

  function layoutCanvas() {
    const w = baseImage ? baseImage.naturalWidth : 960;
    const h = baseImage ? baseImage.naturalHeight : 600;
    els.canvas.width = w;
    els.canvas.height = h;
    els.canvas.style.width = Math.round(w * zoom) + 'px';
    els.canvas.style.height = Math.round(h * zoom) + 'px';
    els.zoomVal.textContent = Math.round(zoom * 100) + '%';
  }

  const pixelCanvas = document.createElement('canvas');
  function drawAnnotation(c, a, base) {
    c.save();
    c.strokeStyle = a.color;
    c.fillStyle = a.color;
    c.lineWidth = a.width || 4;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (a.type === 'pen') {
      if (a.points.length === 1) {
        c.beginPath();
        c.arc(a.points[0].x, a.points[0].y, Math.max(1.5, a.width / 2), 0, Math.PI * 2);
        c.fill();
      } else {
        c.beginPath();
        c.moveTo(a.points[0].x, a.points[0].y);
        for (const p of a.points.slice(1)) c.lineTo(p.x, p.y);
        c.stroke();
      }
    } else if (a.type === 'line') {
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(a.x2, a.y2); c.stroke();
    } else if (a.type === 'arrow') {
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(a.x2, a.y2); c.stroke();
      const head = core.arrowHead({ x: a.x, y: a.y }, { x: a.x2, y: a.y2 }, Math.max(14, a.width * 5));
      if (head) {
        c.beginPath();
        c.moveTo(head[0].x, head[0].y); c.lineTo(head[1].x, head[1].y); c.lineTo(head[2].x, head[2].y);
        c.closePath(); c.fill();
      }
    } else if (a.type === 'rect' || a.type === 'ellipse') {
      c.beginPath();
      if (a.type === 'rect') c.rect(a.x, a.y, a.w, a.h);
      else c.ellipse(a.x + a.w / 2, a.y + a.h / 2, a.w / 2, a.h / 2, 0, 0, Math.PI * 2);
      if (a.filled) { c.globalAlpha = 0.35; c.fill(); c.globalAlpha = 1; }
      c.stroke();
    } else if (a.type === 'text') {
      const size = a.fontSize || 28;
      c.font = '700 ' + size + 'px "Segoe UI", system-ui, sans-serif';
      c.textBaseline = 'top';
      c.lineWidth = Math.max(2, size / 9);
      c.strokeStyle = 'rgba(16,3,8,0.9)';
      const lines = String(a.text).split('\n');
      lines.forEach((line, i) => {
        const y = a.y + i * size * 1.22;
        c.strokeText(line, a.x, y);
        c.fillText(line, a.x, y);
      });
    } else if (a.type === 'number') {
      const size = a.fontSize || 30;
      const r = size * 0.72;
      c.beginPath(); c.arc(a.x, a.y, r, 0, Math.PI * 2); c.fill();
      c.lineWidth = Math.max(2, size / 10);
      c.strokeStyle = '#f5c542'; c.stroke();
      c.fillStyle = '#fff8e6';
      c.font = '800 ' + size + 'px "Segoe UI", system-ui, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(String(a.number), a.x, a.y + 1);
    } else if ((a.type === 'blur' || a.type === 'pixelate') && base) {
      c.beginPath(); c.rect(a.x, a.y, a.w, a.h); c.clip();
      if (a.type === 'blur') {
        // Draw the base through a blur filter, twice, so edges stay hidden.
        try { c.filter = 'blur(' + (a.radius || 12) + 'px)'; } catch (_) { /* older engine */ }
        c.drawImage(base, 0, 0);
        c.drawImage(base, 0, 0);
        try { c.filter = 'none'; } catch (_) { /* ignore */ }
      } else {
        const block = a.block || 14;
        const sw = Math.max(1, Math.round(a.w / block));
        const sh = Math.max(1, Math.round(a.h / block));
        pixelCanvas.width = sw; pixelCanvas.height = sh;
        const pc = pixelCanvas.getContext('2d');
        pc.imageSmoothingEnabled = true;
        pc.drawImage(base, a.x, a.y, a.w, a.h, 0, 0, sw, sh);
        c.imageSmoothingEnabled = false;
        c.drawImage(pixelCanvas, 0, 0, sw, sh, a.x, a.y, a.w, a.h);
        c.imageSmoothingEnabled = true;
      }
    }
    c.restore();
  }

  function redraw() {
    const w = els.canvas.width, h = els.canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!baseImage) {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#3d0712'); grad.addColorStop(1, '#17040a');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
      return;
    }
    ctx.drawImage(baseImage, 0, 0);
    for (const a of annotations) drawAnnotation(ctx, a, baseImage);
    if (draft) drawAnnotation(ctx, draft, baseImage);
    if (tool === 'crop' && cropRect) {
      ctx.save();
      ctx.fillStyle = 'rgba(10,2,5,0.55)';
      ctx.fillRect(0, 0, w, cropRect.y);
      ctx.fillRect(0, cropRect.y + cropRect.h, w, h - cropRect.y - cropRect.h);
      ctx.fillRect(0, cropRect.y, cropRect.x, cropRect.h);
      ctx.fillRect(cropRect.x + cropRect.w, cropRect.y, w - cropRect.x - cropRect.w, cropRect.h);
      ctx.strokeStyle = '#f5c542';
      ctx.lineWidth = Math.max(2, 2 / zoom);
      ctx.setLineDash([8 / zoom, 6 / zoom]);
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      ctx.restore();
    }
  }

  function exportDataUrl() {
    if (!baseImage) return null;
    const out = document.createElement('canvas');
    out.width = baseImage.naturalWidth;
    out.height = baseImage.naturalHeight;
    const c = out.getContext('2d');
    c.drawImage(baseImage, 0, 0);
    for (const a of annotations) drawAnnotation(c, a, baseImage);
    return out.toDataURL('image/png');
  }

  function thumbnailDataUrl(dataUrl) {
    return decodeImage(dataUrl).then((img) => {
      const scale = Math.min(1, 360 / img.naturalWidth, 240 / img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.82);
    }).catch(() => null);
  }

  /* ---------- history panel ---------- */

  let historyGeneration = 0;
  let historyPersistChain = Promise.resolve();
  function persistHistory() {
    if (!api) return historyPersistChain;
    const snapshotEntries = historyEntries;
    historyPersistChain = historyPersistChain.then(async () => {
      try {
        const saved = await api.saveHistory(snapshotEntries);
        if (historyEntries === snapshotEntries) historyEntries = saved;
      } catch (_) { /* history is best-effort; editing must not fail because of it */ }
    });
    return historyPersistChain;
  }

  async function addHistoryEntry(action, dataUrl, width, height, name) {
    if (!settings.historyEnabled) return;
    const generation = historyGeneration;
    const thumb = await thumbnailDataUrl(dataUrl);
    if (generation !== historyGeneration) return; // cleared while decoding: do not resurrect
    historyEntries = core.addHistoryEntry(historyEntries, {
      id: core.makeId('h'), name, action, width, height,
      createdAt: Date.now(), thumbnail: thumb,
      image: dataUrl.length <= core.LIMITS.maxHistoryFullChars ? dataUrl : null,
    }, settings.historyLimit);
    renderHistory();
    persistHistory();
  }

  function renderHistory() {
    els.historyList.textContent = '';
    els.historyHint.textContent = settings.historyEnabled
      ? (historyEntries.length
        ? historyEntries.length + ' recent item' + (historyEntries.length === 1 ? '' : 's') + '. Load restores the image for more annotation.'
        : 'Recent captures and exports appear here.')
      : 'History is off in Settings.';
    for (const entry of historyEntries) {
      const li = document.createElement('li');
      if (entry.thumbnail) {
        const img = document.createElement('img');
        img.src = entry.thumbnail; img.alt = '';
        li.appendChild(img);
      }
      const meta = document.createElement('p');
      meta.className = 'history-meta';
      meta.textContent = entry.name + ' — ' + entry.width + ' × ' + entry.height + ' px, ' +
        entry.action + ', ' + new Date(entry.createdAt).toLocaleString() +
        (entry.image ? '' : ' (thumbnail only, image was too large to keep)');
      li.appendChild(meta);
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      const load = document.createElement('button');
      load.type = 'button'; load.className = 'btn small'; load.textContent = 'Load';
      load.disabled = !entry.image;
      load.addEventListener('click', async () => {
        if (!entry.image || busy) return;
        if (!(await guardDirty('Loading this history item'))) return;
        setBusy(true);
        try { await loadImage(entry.image, entry.name, null); toast('History image loaded.'); }
        catch (err) { toast(err.message); }
        finally { setBusy(false); }
      });
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'btn small'; remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        historyEntries = historyEntries.filter((e) => e.id !== entry.id);
        renderHistory(); persistHistory();
      });
      actions.append(load, remove);
      li.appendChild(actions);
      els.historyList.appendChild(li);
    }
  }

  $('clearHistoryBtn').addEventListener('click', async () => {
    if (!historyEntries.length) return;
    if (!(await confirmDialog('Remove every history entry? Saved files are not touched.'))) return;
    historyGeneration += 1;
    historyEntries = [];
    renderHistory(); persistHistory();
    toast('History cleared.');
  });

  /* ---------- tools and pointer input ---------- */

  function currentStyle() {
    return {
      color: core.sanitizeColor(els.color.value, settings.color),
      width: core.clampInt(Number(els.width.value), 1, 40, settings.lineWidth),
      fontSize: core.clampInt(Number(els.font.value), 10, 120, settings.fontSize),
      block: core.clampInt(Number(els.pixel.value), 4, 64, settings.pixelBlock),
      radius: settings.blurRadius,
      filled: els.fill.checked,
    };
  }

  let activePointerId = null;
  function setTool(next) {
    if (!core.TOOLS.includes(next)) return;
    if (next !== tool && dragStart) { draft = null; dragStart = null; cropStart = null; activePointerId = null; }
    tool = next;
    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });
    els.canvas.style.cursor = tool === 'text' ? 'text' : 'crosshair';
    if (tool !== 'crop') { cropRect = null; }
    updateCropBar();
    redraw();
  }
  document.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  function updateCropBar() {
    const show = tool === 'crop' && !!baseImage;
    els.cropBar.hidden = !show;
    if (!show) return;
    els.cropApply.disabled = !cropRect;
    els.cropInfo.textContent = cropRect
      ? 'Crop to ' + Math.round(cropRect.w) + ' × ' + Math.round(cropRect.h) + ' px?'
      : 'Drag on the image to choose the crop area.';
  }

  function commitAnnotation(raw) {
    const clean = core.sanitizeAnnotation(raw);
    if (!clean) return false;
    if (annotations.length >= core.LIMITS.maxAnnotations) {
      toast('Annotation limit reached (' + core.LIMITS.maxAnnotations + '). Save or clear some first.');
      return false;
    }
    annotations.push(clean);
    dirty = true;
    pushUndo();
    redraw();
    refreshButtons();
    return true;
  }

  function pointerPos(event) {
    const rect = els.canvas.getBoundingClientRect();
    return core.displayToImage(
      { x: event.clientX - rect.left, y: event.clientY - rect.top },
      { w: rect.width, h: rect.height },
      { w: els.canvas.width, h: els.canvas.height });
  }

  els.canvas.addEventListener('pointerdown', (event) => {
    if (!baseImage || busy || event.button !== 0 || activePointerId !== null) return;
    activePointerId = event.pointerId;
    const pos = pointerPos(event);
    if (!pos) return;
    try { els.canvas.setPointerCapture(event.pointerId); } catch (_) { /* synthetic or released pointer */ }
    const style = currentStyle();
    if (tool === 'text') { activePointerId = null; openTextEditor(pos); return; }
    if (tool === 'number') {
      commitAnnotation({
        type: 'number', x: pos.x, y: pos.y,
        number: core.nextNumber(annotations),
        color: style.color, width: style.width, fontSize: Math.max(18, style.fontSize),
      });
      activePointerId = null;
      return;
    }
    dragStart = pos;
    if (tool === 'pen') {
      draft = { type: 'pen', color: style.color, width: style.width, points: [pos] };
    } else if (tool === 'crop') {
      cropStart = pos; cropRect = null; updateCropBar();
    } else if (tool === 'line' || tool === 'arrow') {
      draft = { type: tool, color: style.color, width: style.width, x: pos.x, y: pos.y, x2: pos.x, y2: pos.y };
    } else {
      draft = {
        type: tool, color: style.color, width: style.width,
        x: pos.x, y: pos.y, w: 0, h: 0,
        block: style.block, radius: style.radius, filled: style.filled,
      };
    }
    redraw();
  });

  els.canvas.addEventListener('pointermove', (event) => {
    if (!baseImage || !dragStart || event.pointerId !== activePointerId) return;
    const pos = pointerPos(event);
    if (!pos) return;
    if (tool === 'pen' && draft) {
      const last = draft.points[draft.points.length - 1];
      if (core.distance(last, pos) >= Math.max(0.75, 1 / zoom)) {
        if (draft.points.length < core.LIMITS.maxPenPoints) draft.points.push(pos);
      }
    } else if (tool === 'crop' && cropStart) {
      cropRect = core.normalizeRect(cropStart.x, cropStart.y, pos.x, pos.y);
      updateCropBar();
    } else if (draft && (tool === 'line' || tool === 'arrow')) {
      draft.x2 = pos.x; draft.y2 = pos.y;
    } else if (draft) {
      const rect = core.normalizeRect(dragStart.x, dragStart.y, pos.x, pos.y);
      if (rect) Object.assign(draft, rect);
    }
    redraw();
  });

  function finishDrag(event) {
    if (event && activePointerId !== null && event.pointerId !== activePointerId) return;
    activePointerId = null;
    if (!dragStart) return;
    dragStart = null; cropStart = null;
    if (tool === 'crop') { updateCropBar(); redraw(); return; }
    if (!draft) return;
    const finished = draft;
    draft = null;
    if (finished.type === 'pen') {
      finished.points = core.simplifyPoints(finished.points, 1.2, core.LIMITS.maxPenPoints);
      commitAnnotation(finished);
    } else if (finished.type === 'line' || finished.type === 'arrow') {
      if (core.distance({ x: finished.x, y: finished.y }, { x: finished.x2, y: finished.y2 }) >= 3) {
        commitAnnotation(finished);
      }
    } else if (finished.w >= 3 && finished.h >= 3) {
      commitAnnotation(finished);
    }
    redraw();
  }
  els.canvas.addEventListener('pointerup', finishDrag);
  els.canvas.addEventListener('pointercancel', (event) => {
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    activePointerId = null; draft = null; dragStart = null; cropStart = null; redraw();
  });

  /* ---------- text editor ---------- */

  function openTextEditor(pos) {
    textPos = pos;
    textCancelled = false;
    const editor = els.textEditor;
    editor.value = '';
    editor.hidden = false;
    editor.style.left = Math.round(pos.x * zoom) + 'px';
    editor.style.top = Math.round(pos.y * zoom) + 'px';
    editor.style.fontSize = Math.max(13, Math.round(currentStyle().fontSize * zoom)) + 'px';
    editor.style.color = currentStyle().color;
    editor.focus();
  }
  function closeTextEditor(commit) {
    const editor = els.textEditor;
    if (editor.hidden) return;
    const text = core.sanitizeText(editor.value);
    editor.hidden = true;
    if (commit && !textCancelled && text.trim() && textPos) {
      const style = currentStyle();
      commitAnnotation({
        type: 'text', x: textPos.x, y: textPos.y, text,
        color: style.color, width: style.width, fontSize: style.fontSize,
      });
    }
    textPos = null;
  }
  els.textEditor.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); closeTextEditor(true); }
    if (event.key === 'Escape') { textCancelled = true; closeTextEditor(false); }
    event.stopPropagation();
  });
  els.textEditor.addEventListener('blur', () => closeTextEditor(true));

  /* ---------- crop, undo, clear ---------- */

  $('cropCancel').addEventListener('click', () => { cropRect = null; updateCropBar(); redraw(); });
  els.cropApply.addEventListener('click', async () => {
    if (!baseImage || !cropRect || busy) return;
    const check = core.validateCrop(cropRect, baseImage.naturalWidth, baseImage.naturalHeight);
    if (!check.ok) { toast(check.error); return; }
    const crop = check.rect;
    setBusy(true);
    try {
      const out = document.createElement('canvas');
      out.width = crop.w; out.height = crop.h;
      out.getContext('2d').drawImage(baseImage, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
      const dataUrl = out.toDataURL('image/png');
      const img = await decodeImage(dataUrl);
      imageId = core.makeId('img');
      images.set(imageId, { dataUrl, width: crop.w, height: crop.h, name: imageName });
      baseImage = img;
      annotations = core.translateAnnotationsForCrop(annotations, crop);
      cropRect = null; dirty = true;
      pushUndo();               // crop is undoable: the old image stays referenced
      fitZoom(); layoutCanvas(); updateCropBar(); redraw(); refreshButtons();
      toast('Cropped to ' + crop.w + ' × ' + crop.h + ' px. Undo restores the full image.');
    } catch (err) {
      toast('Crop failed: ' + err.message);
    } finally { setBusy(false); }
  });

  async function stepHistory(direction) {
    if (busy) return;
    const state = direction < 0
      ? (undoHistory.canUndo() ? undoHistory.undo() : null)
      : (undoHistory.canRedo() ? undoHistory.redo() : null);
    if (!state) return;
    setBusy(true);
    try { await applySnapshot(state); } finally { setBusy(false); }
  }
  els.undo.addEventListener('click', () => stepHistory(-1));
  els.redo.addEventListener('click', () => stepHistory(1));

  $('deleteLastBtn').addEventListener('click', () => {
    if (!annotations.length) return;
    annotations.pop();
    dirty = true;
    pushUndo(); redraw(); refreshButtons();
  });

  $('clearBtn').addEventListener('click', async () => {
    if (!annotations.length) return;
    if (settings.confirmClear &&
        !(await confirmDialog('Remove all ' + annotations.length + ' annotations? Undo can bring them back.'))) return;
    annotations = [];
    dirty = true; // differs from the last saved/copied image
    pushUndo(); redraw(); refreshButtons();
    toast('Annotations cleared.');
  });

  /* ---------- zoom ---------- */

  function setZoom(next, mode) {
    zoom = core.clampZoom(next);
    zoomMode = mode || 'manual';
    layoutCanvas(); redraw();
  }
  $('zoomIn').addEventListener('click', () => setZoom(zoom * 1.25));
  $('zoomOut').addEventListener('click', () => setZoom(zoom / 1.25));
  $('zoom100').addEventListener('click', () => setZoom(1));
  $('zoomFit').addEventListener('click', () => { zoomMode = 'fit'; fitZoom(); layoutCanvas(); redraw(); });
  window.addEventListener('resize', () => {
    if (zoomMode === 'fit' && baseImage) { fitZoom(); layoutCanvas(); redraw(); }
  });

  /* ---------- capture / import / paste / save / copy ---------- */

  async function openCapturePicker() {
    if (busy) return;
    if (!api) { toast('Screen capture needs the ARJO Shot desktop app.'); return; }
    if (!(await guardDirty('Capturing a new screenshot'))) return;
    els.captureModal.hidden = false;
    els.captureError.hidden = true;
    els.sourceGrid.textContent = 'Loading screens and windows…';
    try {
      const sources = await api.listCaptureSources();
      els.sourceGrid.textContent = '';
      if (!sources.length) {
        els.captureError.textContent = 'No capture sources were offered by the desktop. On Wayland, approve the screen-share prompt, then press Refresh.';
        els.captureError.hidden = false;
        return;
      }
      for (const source of sources) {
        const card = document.createElement('button');
        card.type = 'button'; card.className = 'source-card';
        const img = document.createElement('img');
        if (source.thumbnail) img.src = source.thumbnail;
        img.alt = '';
        const kind = document.createElement('small');
        kind.textContent = source.kind;
        const name = document.createElement('span');
        name.textContent = source.name;
        card.append(img, kind, name);
        card.addEventListener('click', () => grabSource(source));
        els.sourceGrid.appendChild(card);
      }
    } catch (err) {
      els.sourceGrid.textContent = '';
      els.captureError.textContent = 'Capture is unavailable: ' + err.message;
      els.captureError.hidden = false;
    }
  }

  async function grabSource(source) {
    if (busy) return;
    els.captureModal.hidden = true;
    setBusy(true);
    try {
      const shot = await api.grabCapture(source.id, settings);
      await loadImage(shot.dataUrl, shot.name || 'Screenshot', 'capture');
      toast('Captured ' + shot.width + ' × ' + shot.height + ' px. Annotate, then Save PNG or Copy.');
    } catch (err) {
      toast('Capture failed: ' + err.message);
    } finally { setBusy(false); }
  }
  $('captureBtn').addEventListener('click', openCapturePicker);
  $('captureCancel').addEventListener('click', () => { els.captureModal.hidden = true; });
  $('captureRefresh').addEventListener('click', openCapturePicker);

  async function importImage() {
    if (busy) return;
    if (!api) { toast('Import needs the ARJO Shot desktop app.'); return; }
    if (!(await guardDirty('Importing another image'))) return;
    setBusy(true);
    try {
      const picked = await api.openImage();
      if (!picked) return;
      await loadImage(picked.dataUrl, picked.name, 'import');
      toast('Imported ' + picked.width + ' × ' + picked.height + ' px.');
    } catch (err) {
      toast('Import failed: ' + err.message);
    } finally { setBusy(false); }
  }
  $('importBtn').addEventListener('click', importImage);

  async function pasteImage() {
    if (busy) return;
    if (!api) { toast('Paste needs the ARJO Shot desktop app.'); return; }
    if (!(await guardDirty('Pasting another image'))) return;
    setBusy(true);
    try {
      const pasted = await api.readClipboardImage();
      if (!pasted) { toast('The clipboard has no image. Copy an image first, then paste.'); return; }
      await loadImage(pasted.dataUrl, pasted.name, 'paste');
      toast('Pasted ' + pasted.width + ' × ' + pasted.height + ' px from the clipboard.');
    } catch (err) {
      toast('Paste failed: ' + err.message);
    } finally { setBusy(false); }
  }
  $('pasteBtn').addEventListener('click', pasteImage);

  async function savePng() {
    if (!baseImage || busy) return;
    setBusy(true);
    try {
      const dataUrl = exportDataUrl();
      const suggested = core.timestampFilename(settings.filenamePrefix);
      if (api) {
        const saved = await api.saveImage(dataUrl, suggested);
        if (!saved) return; // user cancelled the dialog: no success claim
        dirty = false;
        refreshButtons();
        addHistoryEntry('save', dataUrl, baseImage.naturalWidth, baseImage.naturalHeight, saved.name);
        toast('Saved ' + saved.name + ' (' + Math.max(1, Math.round(saved.bytes / 1024)) + ' KB).');
      } else {
        const a = document.createElement('a');
        a.href = dataUrl; a.download = suggested; a.click();
        dirty = false; refreshButtons();
        toast('Download started: ' + suggested);
      }
    } catch (err) {
      toast('Save failed: ' + err.message);
    } finally { setBusy(false); }
  }
  els.save.addEventListener('click', savePng);

  async function copyPng() {
    if (!baseImage || busy) return;
    setBusy(true);
    try {
      const dataUrl = exportDataUrl();
      if (api) {
        await api.copyImage(dataUrl);
      } else if (navigator.clipboard && window.ClipboardItem) {
        const blob = await (await fetch(dataUrl)).blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      } else {
        throw new Error('Clipboard image copy is not available here.');
      }
      dirty = false;
      refreshButtons();
      addHistoryEntry('copy', dataUrl, baseImage.naturalWidth, baseImage.naturalHeight, imageName);
      toast('Copied to the clipboard. Paste it anywhere.');
    } catch (err) {
      toast('Copy failed: ' + err.message);
    } finally { setBusy(false); }
  }
  els.copy.addEventListener('click', copyPng);

  /* ---------- settings ---------- */

  function applySettingsToUi() {
    els.color.value = settings.color;
    els.width.value = settings.lineWidth;
    els.font.value = settings.fontSize;
    els.pixel.value = settings.pixelBlock;
    syncOptionLabels();
    $('setTool').value = settings.defaultTool;
    $('setDelay').value = settings.captureDelayMs;
    $('setHide').checked = settings.hideOnCapture;
    $('setConfirm').checked = settings.confirmClear;
    $('setHistory').checked = settings.historyEnabled;
    $('setHistoryLimit').value = settings.historyLimit;
    $('setPrefix').value = settings.filenamePrefix;
  }
  function syncOptionLabels() {
    els.widthVal.textContent = els.width.value;
    els.fontVal.textContent = els.font.value;
    els.pixelVal.textContent = els.pixel.value;
  }
  [els.width, els.font, els.pixel].forEach((input) => input.addEventListener('input', syncOptionLabels));

  async function persistSettings() {
    settings = core.sanitizeSettings(Object.assign({}, settings, currentStyle(), {
      lineWidth: Number(els.width.value),
      fontSize: Number(els.font.value),
      pixelBlock: Number(els.pixel.value),
    }));
    if (!api) return false;
    try { settings = core.sanitizeSettings(await api.saveSettings(settings)); return true; }
    catch (_) { toast('Settings could not be saved.'); return false; }
  }
  [els.color, els.width, els.font, els.pixel].forEach((input) =>
    input.addEventListener('change', persistSettings));

  $('saveSettingsBtn').addEventListener('click', async () => {
    settings = core.sanitizeSettings(Object.assign({}, settings, {
      defaultTool: $('setTool').value,
      captureDelayMs: Number($('setDelay').value),
      hideOnCapture: $('setHide').checked,
      confirmClear: $('setConfirm').checked,
      historyEnabled: $('setHistory').checked,
      historyLimit: Number($('setHistoryLimit').value),
      filenamePrefix: $('setPrefix').value,
    }));
    historyEntries = core.sanitizeHistory(historyEntries, settings.historyLimit);
    renderHistory();
    const saved = await persistSettings();
    applySettingsToUi();
    if (saved) toast('Settings saved.');
  });

  /* ---------- tabs, drawer, guide ---------- */

  function showTab(name) {
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
    });
    ['history', 'settings', 'guide'].forEach((tab) => {
      $('tab-' + tab).hidden = tab !== name;
    });
  }
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  function setDrawer(open) {
    els.drawer.hidden = !open;
    els.scrim.hidden = !open;
  }
  $('menuBtn').addEventListener('click', () => setDrawer(true));
  $('menuClose').addEventListener('click', () => setDrawer(false));
  els.scrim.addEventListener('click', () => setDrawer(false));
  $('menuCapture').addEventListener('click', () => { setDrawer(false); openCapturePicker(); });
  $('menuImport').addEventListener('click', () => { setDrawer(false); importImage(); });
  $('menuGuide').addEventListener('click', () => { setDrawer(false); showTab('guide'); });
  $('menuSettings').addEventListener('click', () => { setDrawer(false); showTab('settings'); });

  function renderGuide() {
    const body = $('guideBody');
    body.textContent = '';
    for (const [title, text] of window.ARJO_SHOT_GUIDE || []) {
      const h = document.createElement('h3'); h.textContent = title;
      const p = document.createElement('p'); p.textContent = text;
      body.append(h, p);
    }
  }

  /* ---------- keyboard ---------- */

  const TOOL_KEYS = { p: 'pen', l: 'line', r: 'rect', e: 'ellipse', a: 'arrow', t: 'text', b: 'blur', x: 'pixelate', n: 'number', c: 'crop' };
  document.addEventListener('keydown', (event) => {
    const tag = (event.target && event.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (event.key === 'Escape') {
      if (!els.captureModal.hidden) els.captureModal.hidden = true;
      else if (!els.confirmModal.hidden) settleConfirm(false);
      else if (!els.drawer.hidden) setDrawer(false);
      else if (tool === 'crop' && cropRect) { cropRect = null; updateCropBar(); redraw(); }
      return;
    }
    if (!els.captureModal.hidden || !els.confirmModal.hidden || !els.drawer.hidden) return;
    if (typing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z' && !event.shiftKey) { event.preventDefault(); els.undo.click(); }
    else if (mod && (key === 'y' || (key === 'z' && event.shiftKey))) { event.preventDefault(); els.redo.click(); }
    else if (mod && key === 's') { event.preventDefault(); savePng(); }
    else if (mod && key === 'o') { event.preventDefault(); importImage(); }
    else if (mod && key === 'v') { event.preventDefault(); pasteImage(); }
    else if (mod && key === 'c') { event.preventDefault(); copyPng(); }
    else if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault(); $('deleteLastBtn').click();
    } else if (!mod && TOOL_KEYS[key]) setTool(TOOL_KEYS[key]);
  });

  /* ---------- start ---------- */

  async function init() {
    renderGuide();
    if (api) {
      try { settings = core.sanitizeSettings(await api.loadSettings()); } catch (_) { /* defaults */ }
      try { historyEntries = core.sanitizeHistory(await api.loadHistory(), settings.historyLimit); }
      catch (_) { historyEntries = []; }
    }
    applySettingsToUi();
    setTool(settings.defaultTool);
    renderHistory();
    layoutCanvas();
    redraw();
    refreshButtons();
  }
  init();
})();
