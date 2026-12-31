'use strict';
/* ARJO Shot core logic. Pure, dependency-free, shared by the renderer,
   the Electron main process and the Node test suite.
   Owner: A.R.J. https://github.com/ARJ-CODEX/arjo-shot */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ArjoShotCore = api;
})(typeof self !== 'undefined' ? self : this, function () {

  const LIMITS = Object.freeze({
    maxDimension: 16384,
    maxPixels: 50000000,          // 50 MP: covers 8K, rejects decompression bombs
    maxFileBytes: 32 * 1024 * 1024,
    maxDataUrlChars: 48 * 1024 * 1024,
    maxAnnotations: 2000,
    maxPenPoints: 5000,
    maxTextLength: 500,
    maxHistoryEntries: 30,
    maxHistoryFullChars: 6 * 1024 * 1024,
    maxHistoryThumbChars: 400000,
    maxHistoryTotalChars: 24 * 1024 * 1024, // whole store stays well under the read cap
    maxUndoDepth: 60,
    minCropSize: 4,
  });

  const TOOLS = Object.freeze(['pen', 'line', 'rect', 'ellipse', 'arrow', 'text', 'blur', 'pixelate', 'number', 'crop']);
  const ANNOTATION_TYPES = Object.freeze(['pen', 'line', 'rect', 'ellipse', 'arrow', 'text', 'blur', 'pixelate', 'number']);

  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
  function clamp(v, lo, hi) {
    if (!isNum(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
  }
  function clampInt(v, lo, hi, fallback) {
    if (!isNum(v)) return fallback;
    return Math.round(clamp(v, lo, hi));
  }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  function sanitizeColor(value, fallback) {
    const fb = typeof fallback === 'string' && /^#[0-9a-fA-F]{6}$/.test(fallback) ? fallback.toLowerCase() : '#e30613';
    if (typeof value !== 'string') return fb;
    const v = value.trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(v)) return v;
    if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    return fb;
  }

  const DEFAULT_SETTINGS = Object.freeze({
    color: '#e30613',
    lineWidth: 4,
    fontSize: 28,
    pixelBlock: 14,
    blurRadius: 12,
    captureDelayMs: 350,
    hideOnCapture: true,
    confirmClear: true,
    historyEnabled: true,
    historyLimit: 20,
    filenamePrefix: 'ARJO-Shot',
    defaultTool: 'pen',
  });

  function sanitizeSettings(raw) {
    const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prefix = typeof s.filenamePrefix === 'string'
      ? s.filenamePrefix.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40)
      : '';
    return {
      color: sanitizeColor(s.color, DEFAULT_SETTINGS.color),
      lineWidth: clampInt(s.lineWidth, 1, 40, DEFAULT_SETTINGS.lineWidth),
      fontSize: clampInt(s.fontSize, 10, 120, DEFAULT_SETTINGS.fontSize),
      pixelBlock: clampInt(s.pixelBlock, 4, 64, DEFAULT_SETTINGS.pixelBlock),
      blurRadius: clampInt(s.blurRadius, 2, 60, DEFAULT_SETTINGS.blurRadius),
      captureDelayMs: clampInt(s.captureDelayMs, 0, 5000, DEFAULT_SETTINGS.captureDelayMs),
      hideOnCapture: typeof s.hideOnCapture === 'boolean' ? s.hideOnCapture : DEFAULT_SETTINGS.hideOnCapture,
      confirmClear: typeof s.confirmClear === 'boolean' ? s.confirmClear : DEFAULT_SETTINGS.confirmClear,
      historyEnabled: typeof s.historyEnabled === 'boolean' ? s.historyEnabled : DEFAULT_SETTINGS.historyEnabled,
      historyLimit: clampInt(s.historyLimit, 1, LIMITS.maxHistoryEntries, DEFAULT_SETTINGS.historyLimit),
      filenamePrefix: prefix || DEFAULT_SETTINGS.filenamePrefix,
      defaultTool: TOOLS.includes(s.defaultTool) ? s.defaultTool : DEFAULT_SETTINGS.defaultTool,
    };
  }

  /* ---------- image validation ---------- */

  function validateImageMeta(meta) {
    const m = meta && typeof meta === 'object' ? meta : {};
    const { width, height, bytes } = m;
    if (!isNum(width) || !isNum(height) || width < 1 || height < 1) {
      return { ok: false, error: 'Image has no valid dimensions.' };
    }
    if (width > LIMITS.maxDimension || height > LIMITS.maxDimension) {
      return { ok: false, error: 'Image is too large: a side exceeds ' + LIMITS.maxDimension + ' px.' };
    }
    if (width * height > LIMITS.maxPixels) {
      return { ok: false, error: 'Image is too large: it exceeds ' + Math.round(LIMITS.maxPixels / 1e6) + ' megapixels.' };
    }
    if (isNum(bytes) && bytes > LIMITS.maxFileBytes) {
      return { ok: false, error: 'File is too large: it exceeds ' + Math.round(LIMITS.maxFileBytes / 1048576) + ' MB.' };
    }
    if (isNum(bytes) && bytes <= 0) return { ok: false, error: 'File is empty.' };
    return { ok: true, error: null };
  }

  const DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif|bmp);base64,([A-Za-z0-9+/=]+)$/;
  function parseDataUrl(value) {
    if (typeof value !== 'string' || value.length > LIMITS.maxDataUrlChars) return null;
    const match = DATA_URL_RE.exec(value);
    if (!match) return null;
    const b64 = match[2];
    if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    const bytes = Math.floor(b64.length * 3 / 4) - padding;
    if (bytes <= 0 || bytes > LIMITS.maxFileBytes) return null;
    return { mime: 'image/' + match[1], base64: b64, bytes };
  }

  function sniffImageMime(buf) {
    if (!buf || typeof buf.length !== 'number' || buf.length < 12) return null;
    const b = buf;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
        b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    return null;
  }

  /* Header-only dimension parsing. Electron nativeImage cannot decode
     WebP/GIF/BMP, so import validation must not depend on it; the renderer
     still fully decodes before replacing the current image. */
  function imageDimensions(buf) {
    const mime = sniffImageMime(buf);
    if (!mime) return null;
    const b = buf;
    const u16le = (o) => b[o] | (b[o + 1] << 8);
    const u16be = (o) => (b[o] << 8) | b[o + 1];
    const u32le = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    const u32be = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
    let width = 0, height = 0;
    if (mime === 'image/png') {
      if (b.length < 24) return null;
      width = u32be(16); height = u32be(20);
    } else if (mime === 'image/gif') {
      width = u16le(6); height = u16le(8);
    } else if (mime === 'image/bmp') {
      if (b.length < 26) return null;
      const dib = u32le(14);
      if (dib === 12) { width = u16le(18); height = u16le(20); }
      else { width = u32le(18); height = Math.abs(u32le(22) | 0); }
    } else if (mime === 'image/webp') {
      const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (kind === 'VP8X' && b.length >= 30) {
        width = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
        height = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
      } else if (kind === 'VP8L' && b.length >= 25) {
        const bits = u32le(21);
        width = 1 + (bits & 0x3fff); height = 1 + ((bits >> 14) & 0x3fff);
      } else if (kind === 'VP8 ' && b.length >= 30) {
        width = u16le(26) & 0x3fff; height = u16le(28) & 0x3fff;
      } else return null;
    } else if (mime === 'image/jpeg') {
      let o = 2;
      while (o + 9 < b.length) {
        if (b[o] !== 0xff) return null;
        let marker = b[o + 1];
        while (marker === 0xff && o + 2 < b.length) { o++; marker = b[o + 1]; }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
        const len = u16be(o + 2);
        if (len < 2 || o + 2 + len > b.length) return null;
        if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
          height = u16be(o + 5); width = u16be(o + 7); break;
        }
        o += 2 + len;
      }
      if (!width) return null;
    }
    if (!width || !height) return null;
    return { width, height, mime };
  }

  /* ---------- geometry ---------- */

  function normalizeRect(x1, y1, x2, y2) {
    if (![x1, y1, x2, y2].every(isNum)) return null;
    return {
      x: Math.min(x1, x2), y: Math.min(y1, y2),
      w: Math.abs(x2 - x1), h: Math.abs(y2 - y1),
    };
  }

  function clampRectToBounds(rect, width, height) {
    if (!rect || ![rect.x, rect.y, rect.w, rect.h, width, height].every(isNum)) return null;
    const x = clamp(rect.x, 0, Math.max(0, width));
    const y = clamp(rect.y, 0, Math.max(0, height));
    const right = clamp(rect.x + rect.w, 0, Math.max(0, width));
    const bottom = clamp(rect.y + rect.h, 0, Math.max(0, height));
    if (right - x < 1 || bottom - y < 1) return null;
    return { x, y, w: right - x, h: bottom - y };
  }

  function validateCrop(rect, width, height) {
    const clamped = clampRectToBounds(rect, width, height);
    if (!clamped) return { ok: false, error: 'Crop area is outside the image.', rect: null };
    if (clamped.w < LIMITS.minCropSize || clamped.h < LIMITS.minCropSize) {
      return { ok: false, error: 'Crop area is too small (minimum ' + LIMITS.minCropSize + ' px per side).', rect: null };
    }
    return {
      ok: true, error: null,
      rect: {
        x: Math.floor(clamped.x), y: Math.floor(clamped.y),
        w: Math.max(LIMITS.minCropSize, Math.round(clamped.w)),
        h: Math.max(LIMITS.minCropSize, Math.round(clamped.h)),
      },
    };
  }

  function displayToImage(point, display, image) {
    if (!point || !display || !image) return null;
    if (![point.x, point.y, display.w, display.h, image.w, image.h].every(isNum)) return null;
    if (display.w <= 0 || display.h <= 0 || image.w <= 0 || image.h <= 0) return null;
    return {
      x: clamp(point.x / display.w * image.w, 0, image.w),
      y: clamp(point.y / display.h * image.h, 0, image.h),
    };
  }

  function fitScale(containerW, containerH, imageW, imageH, maxScale) {
    if (![containerW, containerH, imageW, imageH].every(isNum)) return 1;
    if (containerW <= 0 || containerH <= 0 || imageW <= 0 || imageH <= 0) return 1;
    const cap = isNum(maxScale) && maxScale > 0 ? maxScale : 1;
    return clamp(Math.min(containerW / imageW, containerH / imageH), 0.02, cap);
  }

  function clampZoom(zoom) { return clamp(isNum(zoom) ? zoom : 1, 0.05, 8); }

  function distance(a, b) {
    if (!a || !b || ![a.x, a.y, b.x, b.y].every(isNum)) return 0;
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function polylineLength(points) {
    if (!Array.isArray(points)) return 0;
    let total = 0;
    for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
    return total;
  }

  function simplifyPoints(points, minDistance, maxPoints) {
    if (!Array.isArray(points)) return [];
    const min = isNum(minDistance) && minDistance > 0 ? minDistance : 1.5;
    const cap = clampInt(maxPoints, 2, LIMITS.maxPenPoints, LIMITS.maxPenPoints);
    const clean = [];
    for (const p of points) {
      if (!p || !isNum(p.x) || !isNum(p.y)) continue;
      const pt = { x: p.x, y: p.y };
      if (clean.length === 0 || distance(clean[clean.length - 1], pt) >= min) clean.push(pt);
    }
    // Always keep the final point so the stroke ends where the user lifted.
    const lastRaw = [...points].reverse().find((p) => p && isNum(p.x) && isNum(p.y));
    if (lastRaw && clean.length && distance(clean[clean.length - 1], lastRaw) > 0.001) {
      clean.push({ x: lastRaw.x, y: lastRaw.y });
    }
    if (clean.length <= cap) return clean;
    // Evenly thin down, keeping first and last.
    const thinned = [];
    const step = (clean.length - 1) / (cap - 1);
    for (let i = 0; i < cap; i++) thinned.push(clean[Math.round(i * step)]);
    return thinned;
  }

  function arrowHead(from, to, size) {
    if (!from || !to || ![from.x, from.y, to.x, to.y].every(isNum)) return null;
    const len = distance(from, to);
    if (len < 1) return null;
    const head = clamp(isNum(size) ? size : len * 0.22, 6, 90);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const spread = Math.PI / 7;
    return [
      { x: to.x - head * Math.cos(angle - spread), y: to.y - head * Math.sin(angle - spread) },
      { x: to.x, y: to.y },
      { x: to.x - head * Math.cos(angle + spread), y: to.y - head * Math.sin(angle + spread) },
    ];
  }

  /* ---------- annotations ---------- */

  let idCounter = 0;
  function makeId(prefix) {
    idCounter = (idCounter + 1) % 1000000000;
    return (prefix || 'a') + '-' + Date.now().toString(36) + '-' + idCounter.toString(36);
  }

  function sanitizeText(value) {
    if (typeof value !== 'string') return '';
    // Strip control characters (keep newlines), cap length.
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, LIMITS.maxTextLength);
  }

  function sanitizeAnnotation(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!ANNOTATION_TYPES.includes(raw.type)) return null;
    const base = {
      id: typeof raw.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(raw.id) ? raw.id : makeId('a'),
      type: raw.type,
      color: sanitizeColor(raw.color),
      width: clampInt(raw.width, 1, 40, 4),
    };
    const coord = (v) => (isNum(v) ? clamp(v, -LIMITS.maxDimension, LIMITS.maxDimension * 2) : null);
    if (raw.type === 'pen') {
      const rawPoints = (Array.isArray(raw.points) ? raw.points : [])
        .map((p) => (p && isNum(p.x) && isNum(p.y) ? { x: coord(p.x), y: coord(p.y) } : p));
      const points = simplifyPoints(rawPoints, 0.5, LIMITS.maxPenPoints);
      if (points.length < 1) return null;
      return Object.assign(base, { points });
    }
    if (raw.type === 'line' || raw.type === 'arrow') {
      const x = coord(raw.x), y = coord(raw.y), x2 = coord(raw.x2), y2 = coord(raw.y2);
      if ([x, y, x2, y2].some((v) => v === null)) return null;
      if (distance({ x, y }, { x: x2, y: y2 }) < 1) return null;
      return Object.assign(base, { x, y, x2, y2 });
    }
    if (raw.type === 'text') {
      const x = coord(raw.x), y = coord(raw.y);
      const text = sanitizeText(raw.text);
      if (x === null || y === null || !text.trim()) return null;
      return Object.assign(base, { x, y, text, fontSize: clampInt(raw.fontSize, 10, 160, 28) });
    }
    if (raw.type === 'number') {
      const x = coord(raw.x), y = coord(raw.y);
      if (x === null || y === null) return null;
      return Object.assign(base, {
        x, y,
        number: clampInt(raw.number, 1, 9999, 1),
        fontSize: clampInt(raw.fontSize, 12, 120, 30),
      });
    }
    // rect, ellipse, blur, pixelate
    const x = coord(raw.x), y = coord(raw.y), w = coord(raw.w), h = coord(raw.h);
    if ([x, y, w, h].some((v) => v === null) || w < 1 || h < 1) return null;
    const out = Object.assign(base, { x, y, w, h });
    if (raw.type === 'pixelate') out.block = clampInt(raw.block, 4, 64, 14);
    if (raw.type === 'blur') out.radius = clampInt(raw.radius, 2, 60, 12);
    if (raw.type === 'rect' || raw.type === 'ellipse') out.filled = raw.filled === true;
    return out;
  }

  function sanitizeAnnotations(raw, cap) {
    if (!Array.isArray(raw)) return [];
    const limit = clampInt(cap, 0, LIMITS.maxAnnotations, LIMITS.maxAnnotations);
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (out.length >= limit) break;
      const clean = sanitizeAnnotation(item);
      if (!clean) continue;
      if (seen.has(clean.id)) clean.id = makeId('a');
      seen.add(clean.id);
      out.push(clean);
    }
    return out;
  }

  function nextNumber(annotations) {
    let max = 0;
    if (Array.isArray(annotations)) {
      for (const a of annotations) {
        if (a && a.type === 'number' && isNum(a.number)) max = Math.max(max, Math.floor(a.number));
      }
    }
    return max + 1;
  }

  function annotationBounds(a) {
    if (!a || typeof a !== 'object') return null;
    if (a.type === 'pen' && Array.isArray(a.points) && a.points.length) {
      const xs = a.points.map((p) => p.x), ys = a.points.map((p) => p.y);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    if (a.type === 'line' || a.type === 'arrow') {
      return normalizeRect(a.x, a.y, a.x2, a.y2);
    }
    if (a.type === 'number') {
      const r = (a.fontSize || 30) * 0.72;
      return { x: a.x - r, y: a.y - r, w: r * 2, h: r * 2 };
    }
    if (a.type === 'text') {
      const size = a.fontSize || 28;
      const lines = String(a.text || '').split('\n');
      const w = Math.max(1, ...lines.map((line) => line.length)) * size * 0.62;
      return { x: a.x, y: a.y, w, h: lines.length * size * 1.22 };
    }
    if (isNum(a.x) && isNum(a.y) && isNum(a.w) && isNum(a.h)) return { x: a.x, y: a.y, w: a.w, h: a.h };
    return null;
  }

  function rectsIntersect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  /* Shift annotations into cropped coordinates. Annotations fully outside
     the crop are dropped; region shapes are clamped to the new bounds. */
  function translateAnnotationsForCrop(annotations, crop) {
    if (!Array.isArray(annotations) || !crop) return [];
    const out = [];
    for (const raw of annotations) {
      const a = clone(raw);
      const bounds = annotationBounds(a);
      if (!bounds || !rectsIntersect(bounds, crop)) continue;
      if (a.type === 'pen') {
        a.points = a.points.map((p) => ({ x: p.x - crop.x, y: p.y - crop.y }));
      } else if (a.type === 'line' || a.type === 'arrow') {
        a.x -= crop.x; a.y -= crop.y; a.x2 -= crop.x; a.y2 -= crop.y;
      } else if (a.type === 'text' || a.type === 'number') {
        a.x -= crop.x; a.y -= crop.y;
      } else {
        const clamped = clampRectToBounds(
          { x: a.x - crop.x, y: a.y - crop.y, w: a.w, h: a.h }, crop.w, crop.h);
        if (!clamped) continue;
        Object.assign(a, clamped);
      }
      const clean = sanitizeAnnotation(a);
      if (clean) out.push(clean);
    }
    return out;
  }

  /* ---------- undo / redo ---------- */

  function createHistory(limit) {
    const cap = clampInt(limit, 1, 500, LIMITS.maxUndoDepth);
    let stack = [];
    let index = -1;
    return {
      reset(state) { stack = [clone(state)]; index = 0; },
      push(state) {
        if (index < stack.length - 1) stack = stack.slice(0, index + 1); // new branch kills redo
        stack.push(clone(state));
        while (stack.length > cap) stack.shift();
        index = stack.length - 1;
        return this.current();
      },
      undo() { if (index > 0) index -= 1; return this.current(); },
      redo() { if (index < stack.length - 1) index += 1; return this.current(); },
      current() { return index >= 0 ? clone(stack[index]) : null; },
      canUndo() { return index > 0; },
      canRedo() { return index >= 0 && index < stack.length - 1; },
      depth() { return stack.length; },
      position() { return index; },
      referencedImageIds() {
        const ids = new Set();
        for (const s of stack) if (s && typeof s.imageId === 'string') ids.add(s.imageId);
        return ids;
      },
    };
  }

  /* ---------- pixel operations (pure, on RGBA buffers) ---------- */

  function checkBuffer(data, width, height) {
    return data && typeof data.length === 'number' &&
      isNum(width) && isNum(height) && width >= 1 && height >= 1 &&
      data.length >= width * height * 4;
  }

  function pixelateRGBA(data, width, height, rect, block) {
    if (!checkBuffer(data, width, height)) return false;
    const area = clampRectToBounds(rect, width, height);
    if (!area) return false;
    const size = clampInt(block, 2, 128, 14);
    const x0 = Math.floor(area.x), y0 = Math.floor(area.y);
    const x1 = Math.min(width, Math.ceil(area.x + area.w));
    const y1 = Math.min(height, Math.ceil(area.y + area.h));
    for (let by = y0; by < y1; by += size) {
      for (let bx = x0; bx < x1; bx += size) {
        const ex = Math.min(x1, bx + size), ey = Math.min(y1, by + size);
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let y = by; y < ey; y++) {
          for (let x = bx; x < ex; x++) {
            const i = (y * width + x) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n++;
          }
        }
        if (!n) continue;
        r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n); a = Math.round(a / n);
        for (let y = by; y < ey; y++) {
          for (let x = bx; x < ex; x++) {
            const i = (y * width + x) * 4;
            data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
          }
        }
      }
    }
    return true;
  }

  function boxBlurRGBA(data, width, height, rect, radius) {
    if (!checkBuffer(data, width, height)) return false;
    const area = clampRectToBounds(rect, width, height);
    if (!area) return false;
    const r = clampInt(radius, 1, 64, 8);
    const x0 = Math.floor(area.x), y0 = Math.floor(area.y);
    const x1 = Math.min(width, Math.ceil(area.x + area.w));
    const y1 = Math.min(height, Math.ceil(area.y + area.h));
    const src = Uint8ClampedArray.from(data.subarray ? data.subarray(0, width * height * 4) : data);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (let yy = Math.max(0, y - r); yy <= Math.min(height - 1, y + r); yy++) {
          for (let xx = Math.max(0, x - r); xx <= Math.min(width - 1, x + r); xx++) {
            const i = (yy * width + xx) * 4;
            sr += src[i]; sg += src[i + 1]; sb += src[i + 2]; sa += src[i + 3]; n++;
          }
        }
        const o = (y * width + x) * 4;
        data[o] = Math.round(sr / n); data[o + 1] = Math.round(sg / n);
        data[o + 2] = Math.round(sb / n); data[o + 3] = Math.round(sa / n);
      }
    }
    return true;
  }

  /* ---------- filenames, history, project files ---------- */

  function sanitizeFilename(name, fallback) {
    const fb = typeof fallback === 'string' && fallback ? fallback : 'ARJO-Shot.png';
    if (typeof name !== 'string') return fb;
    let base = name.split(/[\\/]/).pop() || '';
    base = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '-').replace(/\s+/g, ' ').trim();
    base = base.replace(/^\.+/, '').slice(0, 120);
    if (!base) return fb;
    if (!/\.png$/i.test(base)) base += '.png';
    return base;
  }

  function timestampFilename(prefix, date) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const cleanPrefix = sanitizeFilename(String(prefix || 'ARJO-Shot'), 'ARJO-Shot.png').replace(/\.png$/i, '');
    return cleanPrefix + '-' + stamp + '.png';
  }

  function sanitizeHistoryEntry(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!isNum(raw.width) || !isNum(raw.height) ||
        raw.width < 1 || raw.height < 1 ||
        raw.width > LIMITS.maxDimension || raw.height > LIMITS.maxDimension) return null;
    const width = Math.round(raw.width);
    const height = Math.round(raw.height);
    if (width * height > LIMITS.maxPixels) return null;
    const thumb = typeof raw.thumbnail === 'string' &&
      raw.thumbnail.length <= LIMITS.maxHistoryThumbChars && parseDataUrl(raw.thumbnail)
      ? raw.thumbnail : null;
    const full = typeof raw.image === 'string' &&
      raw.image.length <= LIMITS.maxHistoryFullChars && parseDataUrl(raw.image)
      ? raw.image : null;
    if (!thumb && !full) return null;
    const when = isNum(raw.createdAt) && raw.createdAt > 0 && raw.createdAt <= Date.now() + 86400000
      ? Math.floor(raw.createdAt) : Date.now();
    return {
      id: typeof raw.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(raw.id) ? raw.id : makeId('h'),
      name: sanitizeText(typeof raw.name === 'string' ? raw.name : 'Screenshot').slice(0, 120) || 'Screenshot',
      action: ['capture', 'import', 'save', 'copy', 'paste'].includes(raw.action) ? raw.action : 'capture',
      width, height, createdAt: when, thumbnail: thumb, image: full,
    };
  }

  function sanitizeHistory(raw, limit) {
    if (!Array.isArray(raw)) return [];
    const cap = clampInt(limit, 1, LIMITS.maxHistoryEntries, 20);
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (out.length >= cap) break;
      const clean = sanitizeHistoryEntry(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push(clean);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    // Bound the whole store: per-entry caps alone let 20 entries exceed the
    // main-process read cap, silently wiping history on the next restart.
    const kept = [];
    let total = 0;
    for (const entry of out) {
      let size = (entry.thumbnail ? entry.thumbnail.length : 0) + (entry.image ? entry.image.length : 0);
      if (total + size > LIMITS.maxHistoryTotalChars && entry.image && entry.thumbnail) {
        entry.image = null; // degrade to thumbnail-only before dropping
        size = entry.thumbnail.length;
      }
      if (total + size > LIMITS.maxHistoryTotalChars) continue;
      total += size;
      kept.push(entry);
    }
    return kept;
  }

  function addHistoryEntry(list, entry, limit) {
    const clean = sanitizeHistoryEntry(entry);
    const existing = sanitizeHistory(list, LIMITS.maxHistoryEntries);
    if (!clean) return existing.slice(0, clampInt(limit, 1, LIMITS.maxHistoryEntries, 20));
    return sanitizeHistory([clean, ...existing.filter((e) => e.id !== clean.id)], limit);
  }

  function fnv1a(str) {
    let hash = 0x811c9dc5;
    const s = String(str == null ? '' : str);
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  }

  function serializeProject(state) {
    const s = state && typeof state === 'object' ? state : {};
    const body = {
      app: 'arjo-shot', version: 1,
      width: clampInt(s.width, 0, LIMITS.maxDimension, 0),
      height: clampInt(s.height, 0, LIMITS.maxDimension, 0),
      image: typeof s.image === 'string' && parseDataUrl(s.image) ? s.image : null,
      annotations: sanitizeAnnotations(s.annotations),
    };
    return JSON.stringify(Object.assign({}, body, { checksum: fnv1a(JSON.stringify(body)) }));
  }

  function deserializeProject(text) {
    if (typeof text !== 'string' || text.length > LIMITS.maxDataUrlChars) {
      return { ok: false, error: 'Project data is missing or too large.' };
    }
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) {
      return { ok: false, error: 'Project data is corrupt (not valid JSON).' };
    }
    if (!parsed || typeof parsed !== 'object' || parsed.app !== 'arjo-shot' || parsed.version !== 1) {
      return { ok: false, error: 'Project data is not an ARJO Shot project.' };
    }
    const body = {
      app: parsed.app, version: parsed.version,
      width: parsed.width, height: parsed.height,
      image: parsed.image, annotations: parsed.annotations,
    };
    if (typeof parsed.checksum !== 'string' || parsed.checksum !== fnv1a(JSON.stringify(body))) {
      return { ok: false, error: 'Project data is corrupt (checksum mismatch).' };
    }
    const meta = validateImageMeta({ width: parsed.width, height: parsed.height });
    if (!meta.ok) return { ok: false, error: meta.error };
    if (!parseDataUrl(parsed.image)) return { ok: false, error: 'Project image is corrupt.' };
    return {
      ok: true, error: null,
      state: {
        width: parsed.width, height: parsed.height, image: parsed.image,
        annotations: sanitizeAnnotations(parsed.annotations),
      },
    };
  }

  return {
    LIMITS, TOOLS, ANNOTATION_TYPES, DEFAULT_SETTINGS,
    isNum, clamp, clampInt, clone, makeId,
    sanitizeColor, sanitizeSettings, sanitizeText,
    validateImageMeta, parseDataUrl, sniffImageMime, imageDimensions,
    normalizeRect, clampRectToBounds, validateCrop,
    displayToImage, fitScale, clampZoom, distance, polylineLength,
    simplifyPoints, arrowHead,
    sanitizeAnnotation, sanitizeAnnotations, nextNumber,
    annotationBounds, rectsIntersect, translateAnnotationsForCrop,
    createHistory, pixelateRGBA, boxBlurRGBA,
    sanitizeFilename, timestampFilename,
    sanitizeHistoryEntry, sanitizeHistory, addHistoryEntry,
    fnv1a, serializeProject, deserializeProject,
  };
});
