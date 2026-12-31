import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../core.js');

/* Settings sanitization (corrupt / hostile stored settings) */
test('settings defaults for garbage input', () => {
  for (const bad of [null, undefined, 42, 'x', [], { color: 'red' }]) {
    const s = core.sanitizeSettings(bad);
    assert.equal(s.color, '#e30613');
    assert.equal(s.defaultTool, 'pen');
    assert.ok(s.historyLimit >= 1);
  }
});
test('settings clamp every numeric field', () => {
  const s = core.sanitizeSettings({
    lineWidth: 9999, fontSize: -5, pixelBlock: 0, blurRadius: 1e9,
    captureDelayMs: -100, historyLimit: 500, defaultTool: 'laser',
  });
  assert.equal(s.lineWidth, 40);
  assert.equal(s.fontSize, 10);
  assert.equal(s.pixelBlock, 4);
  assert.equal(s.blurRadius, 60);
  assert.equal(s.captureDelayMs, 0);
  assert.equal(s.historyLimit, core.LIMITS.maxHistoryEntries);
  assert.equal(s.defaultTool, 'pen');
});
test('settings keep valid values and strip prefix traversal', () => {
  const s = core.sanitizeSettings({ color: '#F5C', filenamePrefix: '../../etc/passwd', hideOnCapture: false });
  assert.equal(s.color, '#ff55cc');
  assert.ok(!s.filenamePrefix.includes('/'));
  assert.ok(!s.filenamePrefix.startsWith('.'));
  assert.equal(s.hideOnCapture, false);
});
test('color sanitization rejects css injection', () => {
  assert.equal(core.sanitizeColor('red; background:url(x)'), '#e30613');
  assert.equal(core.sanitizeColor('#12'), '#e30613');
  assert.equal(core.sanitizeColor('#AABBCC'), '#aabbcc');
});

/* Image validation: large / corrupt */
test('image meta accepts 8K, rejects bombs', () => {
  assert.equal(core.validateImageMeta({ width: 7680, height: 4320 }).ok, true);
  assert.equal(core.validateImageMeta({ width: 20000, height: 10 }).ok, false);
  assert.equal(core.validateImageMeta({ width: 10000, height: 10000 }).ok, false); // 100 MP
  assert.equal(core.validateImageMeta({ width: 0, height: 10 }).ok, false);
  assert.equal(core.validateImageMeta({ width: NaN, height: 10 }).ok, false);
  assert.equal(core.validateImageMeta({ width: 10, height: 10, bytes: 0 }).ok, false);
  assert.equal(core.validateImageMeta({ width: 10, height: 10, bytes: 64 * 1048576 }).ok, false);
  assert.equal(core.validateImageMeta(null).ok, false);
});
test('data url parsing rejects corrupt and oversized payloads', () => {
  const good = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  assert.equal(core.parseDataUrl(good).mime, 'image/png');
  assert.equal(core.parseDataUrl('data:text/html;base64,PHNjcmlwdD4='), null);
  assert.equal(core.parseDataUrl('data:image/png;base64,!!!'), null);
  assert.equal(core.parseDataUrl('data:image/png;base64,A'), null);
  assert.equal(core.parseDataUrl(''), null);
  assert.equal(core.parseDataUrl(null), null);
  assert.equal(core.parseDataUrl('data:image/png;base64,' + 'A'.repeat(core.LIMITS.maxDataUrlChars)), null);
});
test('magic sniffing identifies formats and rejects fakes', () => {
  assert.equal(core.sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/png');
  assert.equal(core.sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(core.sniffImageMime(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(core.sniffImageMime(Buffer.from('RIFF....WEBP')), 'image/webp');
  assert.equal(core.sniffImageMime(Buffer.from('BM..........')), 'image/bmp');
  assert.equal(core.sniffImageMime(Buffer.from('<script>....')), null);
  assert.equal(core.sniffImageMime(Buffer.from([1, 2, 3])), null);
  assert.equal(core.sniffImageMime(null), null);
});

/* Geometry */
test('normalizeRect handles any drag direction', () => {
  assert.deepEqual(core.normalizeRect(10, 20, 4, 6), { x: 4, y: 6, w: 6, h: 14 });
  assert.equal(core.normalizeRect(NaN, 0, 1, 1), null);
});
test('clampRectToBounds clips and rejects outside', () => {
  assert.deepEqual(core.clampRectToBounds({ x: -5, y: 5, w: 20, h: 10 }, 100, 100), { x: 0, y: 5, w: 15, h: 10 });
  assert.equal(core.clampRectToBounds({ x: 200, y: 0, w: 10, h: 10 }, 100, 100), null);
  assert.equal(core.clampRectToBounds(null, 100, 100), null);
});
test('validateCrop enforces minimum size and integer rect', () => {
  assert.equal(core.validateCrop({ x: 0, y: 0, w: 2, h: 50 }, 100, 100).ok, false);
  const ok = core.validateCrop({ x: 10.6, y: 10.2, w: 50.4, h: 40.6 }, 100, 100);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.rect, { x: 10, y: 10, w: 50, h: 41 });
});
test('displayToImage scales and clamps', () => {
  assert.deepEqual(
    core.displayToImage({ x: 50, y: 25 }, { w: 100, h: 100 }, { w: 1920, h: 1080 }),
    { x: 960, y: 270 });
  assert.deepEqual(
    core.displayToImage({ x: 9999, y: -5 }, { w: 100, h: 100 }, { w: 800, h: 600 }),
    { x: 800, y: 0 });
  assert.equal(core.displayToImage({ x: 1, y: 1 }, { w: 0, h: 10 }, { w: 10, h: 10 }), null);
});
test('fitScale and zoom clamp', () => {
  assert.equal(core.fitScale(800, 600, 1600, 1200, 1), 0.5);
  assert.equal(core.fitScale(4000, 4000, 100, 100, 1), 1);
  assert.equal(core.fitScale(0, 0, 100, 100), 1);
  assert.equal(core.clampZoom(100), 8);
  assert.equal(core.clampZoom(0), 0.05);
  assert.equal(core.clampZoom(NaN), 1);
});
test('arrow head geometry points backwards from tip', () => {
  const head = core.arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 20);
  assert.equal(head[1].x, 100);
  assert.ok(head[0].x < 100 && head[2].x < 100);
  assert.ok(head[0].y > 0 && head[2].y < 0);
  assert.equal(core.arrowHead({ x: 5, y: 5 }, { x: 5, y: 5 }), null);
  const diag = core.arrowHead({ x: 0, y: 0 }, { x: 30, y: 40 }, 500);
  assert.ok(diag.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});
test('simplifyPoints drops jitter, keeps ends, caps count', () => {
  const pts = Array.from({ length: 1000 }, (_, i) => ({ x: i * 0.1, y: 0 }));
  const out = core.simplifyPoints(pts, 5, 5000);
  assert.ok(out.length < 40);
  assert.equal(out[0].x, 0);
  assert.equal(out[out.length - 1].x, pts[pts.length - 1].x);
  const capped = core.simplifyPoints(
    Array.from({ length: 20000 }, (_, i) => ({ x: i, y: i % 7 })), 0.1, 100);
  assert.equal(capped.length, 100);
  assert.deepEqual(core.simplifyPoints('junk'), []);
  assert.deepEqual(core.simplifyPoints([{ x: NaN, y: 1 }, null, { x: 1, y: 2 }]), [{ x: 1, y: 2 }]);
});

/* Annotations */
test('sanitizeAnnotation accepts each type, rejects junk', () => {
  assert.ok(core.sanitizeAnnotation({ type: 'pen', points: [{ x: 1, y: 1 }] }));
  assert.ok(core.sanitizeAnnotation({ type: 'rect', x: 0, y: 0, w: 10, h: 10 }));
  assert.ok(core.sanitizeAnnotation({ type: 'arrow', x: 0, y: 0, x2: 9, y2: 9 }));
  assert.ok(core.sanitizeAnnotation({ type: 'text', x: 0, y: 0, text: 'hi' }));
  assert.ok(core.sanitizeAnnotation({ type: 'blur', x: 0, y: 0, w: 10, h: 10 }));
  assert.ok(core.sanitizeAnnotation({ type: 'pixelate', x: 0, y: 0, w: 10, h: 10 }));
  assert.ok(core.sanitizeAnnotation({ type: 'number', x: 0, y: 0, number: 3 }));
  assert.equal(core.sanitizeAnnotation({ type: 'laser', x: 0, y: 0 }), null);
  assert.equal(core.sanitizeAnnotation({ type: 'rect', x: 0, y: 0, w: 0, h: 10 }), null);
  assert.equal(core.sanitizeAnnotation({ type: 'text', x: 0, y: 0, text: '   ' }), null);
  assert.equal(core.sanitizeAnnotation({ type: 'pen', points: [] }), null);
  assert.equal(core.sanitizeAnnotation(null), null);
  assert.equal(core.sanitizeAnnotation([1, 2]), null);
});
test('sanitizeAnnotation clamps hostile numbers and text', () => {
  const a = core.sanitizeAnnotation({
    type: 'text', x: 1e12, y: -1e12, fontSize: 1e6,
    text: 'x'.repeat(5000) + '\u0000\u0007', color: 'evil',
  });
  assert.ok(a.x <= core.LIMITS.maxDimension * 2);
  assert.equal(a.fontSize, 160);
  assert.ok(a.text.length <= core.LIMITS.maxTextLength);
  assert.ok(!a.text.includes('\u0000'));
  assert.equal(a.color, '#e30613');
});
test('sanitizeAnnotations caps, dedupes ids, drops corrupt entries', () => {
  const many = Array.from({ length: 5000 }, () => ({ type: 'number', x: 1, y: 1, number: 1, id: 'same' }));
  const out = core.sanitizeAnnotations([...many, null, 'junk', { type: 'nope' }]);
  assert.equal(out.length, core.LIMITS.maxAnnotations);
  assert.equal(new Set(out.map((a) => a.id)).size, out.length);
  assert.deepEqual(core.sanitizeAnnotations('junk'), []);
});
test('nextNumber continues after highest badge, even after deletions', () => {
  assert.equal(core.nextNumber([]), 1);
  assert.equal(core.nextNumber([{ type: 'number', number: 1 }, { type: 'number', number: 3 }]), 4);
  assert.equal(core.nextNumber([{ type: 'pen' }, null]), 1);
});
test('crop translation shifts, clamps and drops outside annotations', () => {
  const crop = { x: 100, y: 100, w: 200, h: 200 };
  const out = core.translateAnnotationsForCrop([
    { type: 'rect', x: 150, y: 150, w: 50, h: 50, color: '#e30613', width: 4 },
    { type: 'rect', x: 0, y: 0, w: 50, h: 50, color: '#e30613', width: 4 },       // outside
    { type: 'rect', x: 280, y: 280, w: 100, h: 100, color: '#e30613', width: 4 }, // partial: clamp
    { type: 'pen', points: [{ x: 110, y: 110 }, { x: 120, y: 130 }], color: '#e30613', width: 4 },
    { type: 'number', x: 120, y: 120, number: 2, color: '#e30613', width: 4 },
    { type: 'text', x: 500, y: 500, text: 'gone', color: '#e30613', width: 4 },
  ], crop);
  assert.equal(out.length, 4);
  assert.deepEqual([out[0].x, out[0].y], [50, 50]);
  assert.deepEqual([out[1].x, out[1].y, out[1].w, out[1].h], [180, 180, 20, 20]);
  assert.deepEqual(out[2].points[0], { x: 10, y: 10 });
  assert.deepEqual([out[3].x, out[3].y], [20, 20]);
});

/* Undo / redo */
test('history undo/redo round trip', () => {
  const h = core.createHistory(10);
  h.reset({ n: 0 });
  h.push({ n: 1 }); h.push({ n: 2 });
  assert.equal(h.canUndo(), true);
  assert.equal(h.undo().n, 1);
  assert.equal(h.undo().n, 0);
  assert.equal(h.canUndo(), false);
  assert.equal(h.undo().n, 0); // undo at floor is a no-op
  assert.equal(h.redo().n, 1);
  assert.equal(h.redo().n, 2);
  assert.equal(h.canRedo(), false);
});
test('history new branch after undo kills redo', () => {
  const h = core.createHistory(10);
  h.reset({ n: 0 }); h.push({ n: 1 }); h.push({ n: 2 });
  h.undo();
  h.push({ n: 99 });
  assert.equal(h.canRedo(), false);
  assert.equal(h.current().n, 99);
  assert.equal(h.undo().n, 1);
});
test('history cap drops oldest, keeps current', () => {
  const h = core.createHistory(5);
  h.reset({ n: 0 });
  for (let i = 1; i <= 50; i++) h.push({ n: i });
  assert.equal(h.depth(), 5);
  assert.equal(h.current().n, 50);
  assert.equal(h.undo().n, 49);
});
test('history states are isolated copies (mutation cannot corrupt undo)', () => {
  const h = core.createHistory(10);
  const state = { annotations: [{ type: 'number', number: 1 }] };
  h.reset(state);
  state.annotations.push({ type: 'number', number: 2 });
  assert.equal(h.current().annotations.length, 1);
  const got = h.current();
  got.annotations.length = 0;
  assert.equal(h.current().annotations.length, 1);
});
test('history referenced image ids cover crop undo', () => {
  const h = core.createHistory(10);
  h.reset({ imageId: 'img-a' });
  h.push({ imageId: 'img-b' }); // crop
  assert.deepEqual([...h.referencedImageIds()].sort(), ['img-a', 'img-b']);
  h.undo();
  assert.equal(h.current().imageId, 'img-a');
});

/* Pixel operations */
function makeBuffer(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const [r, g, b, a] = fn(x, y);
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return data;
}
test('pixelate averages blocks and leaves outside untouched', () => {
  const data = makeBuffer(8, 8, (x) => [x * 30, 0, 0, 255]);
  assert.equal(core.pixelateRGBA(data, 8, 8, { x: 0, y: 0, w: 8, h: 8 }, 8), true);
  const first = data[0];
  for (let i = 0; i < data.length; i += 4) assert.equal(data[i], first);
  const data2 = makeBuffer(8, 8, () => [200, 10, 10, 255]);
  core.pixelateRGBA(data2, 8, 8, { x: 0, y: 0, w: 4, h: 4 }, 4);
  assert.equal(data2[(7 * 8 + 7) * 4], 200);
});
test('pixelate rejects bad buffers and out-of-bounds rects', () => {
  assert.equal(core.pixelateRGBA(null, 8, 8, { x: 0, y: 0, w: 4, h: 4 }, 4), false);
  assert.equal(core.pixelateRGBA(new Uint8ClampedArray(16), 8, 8, { x: 0, y: 0, w: 4, h: 4 }, 4), false);
  const data = makeBuffer(4, 4, () => [1, 2, 3, 255]);
  assert.equal(core.pixelateRGBA(data, 4, 4, { x: 99, y: 99, w: 4, h: 4 }, 4), false);
});
test('box blur softens a hard edge inside the region only', () => {
  const data = makeBuffer(16, 4, (x) => [x < 8 ? 0 : 255, 0, 0, 255]);
  assert.equal(core.boxBlurRGBA(data, 16, 4, { x: 4, y: 0, w: 8, h: 4 }, 3), true);
  const mid = data[(1 * 16 + 7) * 4];
  assert.ok(mid > 20 && mid < 235, 'edge pixel blended: ' + mid);
  assert.equal(data[0], 0); // far outside region untouched
  assert.equal(core.boxBlurRGBA(null, 4, 4, { x: 0, y: 0, w: 2, h: 2 }, 2), false);
});

/* Filenames */
test('filename sanitization blocks traversal and bad characters', () => {
  assert.equal(core.sanitizeFilename('../../etc/passwd'), 'passwd.png');
  assert.equal(core.sanitizeFilename('a/b\\c:d*e?f.png'), 'c-d-e-f.png');
  assert.equal(core.sanitizeFilename('shot.PNG'), 'shot.PNG');
  assert.equal(core.sanitizeFilename(''), 'ARJO-Shot.png');
  assert.equal(core.sanitizeFilename(null), 'ARJO-Shot.png');
  assert.ok(core.sanitizeFilename('x'.repeat(300)).length <= 124);
});
test('timestamp filename format', () => {
  const name = core.timestampFilename('ARJO-Shot', new Date(2026, 11, 28, 9, 5, 3));
  assert.equal(name, 'ARJO-Shot-20261228-090503.png');
  assert.ok(core.timestampFilename('../../evil', new Date()).endsWith('.png'));
  assert.ok(!core.timestampFilename('../../evil', new Date()).includes('/'));
});

/* History entries */
const tinyPng = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64');
test('history entry sanitization drops corrupt and oversized', () => {
  assert.ok(core.sanitizeHistoryEntry({ width: 100, height: 50, thumbnail: tinyPng }));
  assert.equal(core.sanitizeHistoryEntry({ width: 0, height: 50, thumbnail: tinyPng }), null);
  assert.equal(core.sanitizeHistoryEntry({ width: 99999, height: 50, thumbnail: tinyPng }), null);
  assert.equal(core.sanitizeHistoryEntry({ width: 100, height: 50, thumbnail: 'data:text/html;base64,AAAA' }), null);
  assert.equal(core.sanitizeHistoryEntry(null), null);
  const big = core.sanitizeHistoryEntry({
    width: 100, height: 50, thumbnail: tinyPng,
    image: 'data:image/png;base64,' + 'A'.repeat(core.LIMITS.maxHistoryFullChars),
  });
  assert.equal(big.image, null); // too large to keep: thumbnail only
  assert.ok(big.thumbnail);
});
test('history list caps, dedupes, sorts newest first', () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({
    id: 'h-' + (i % 40), width: 10, height: 10, thumbnail: tinyPng, createdAt: 1000 + i,
  }));
  const out = core.sanitizeHistory(entries, 20);
  assert.equal(out.length, 20);
  assert.ok(out[0].createdAt > out[out.length - 1].createdAt);
  const added = core.addHistoryEntry(out, { width: 5, height: 5, thumbnail: tinyPng, createdAt: 999999 }, 20);
  assert.equal(added.length, 20);
  assert.equal(added[0].createdAt, 999999);
  assert.deepEqual(core.sanitizeHistory('corrupt'), []);
});

/* Project serialize / deserialize (corrupt detection) */
test('project round trip', () => {
  const text = core.serializeProject({
    width: 800, height: 600, image: tinyPng,
    annotations: [{ type: 'arrow', x: 1, y: 2, x2: 30, y2: 40 }],
  });
  const back = core.deserializeProject(text);
  assert.equal(back.ok, true);
  assert.equal(back.state.annotations.length, 1);
});
test('project corrupt variants are rejected, never throw', () => {
  const good = core.serializeProject({ width: 8, height: 8, image: tinyPng, annotations: [] });
  assert.equal(core.deserializeProject('not json').ok, false);
  assert.equal(core.deserializeProject('{}').ok, false);
  assert.equal(core.deserializeProject(good.replace('"width":8', '"width":9')).ok, false); // checksum
  assert.equal(core.deserializeProject(null).ok, false);
  assert.equal(core.deserializeProject('x'.repeat(core.LIMITS.maxDataUrlChars + 1)).ok, false);
});
test('fnv1a is stable and input-sensitive', () => {
  assert.equal(core.fnv1a('arjo'), core.fnv1a('arjo'));
  assert.notEqual(core.fnv1a('arjo'), core.fnv1a('arjO'));
});

/* Fuzz-ish adversarial sweep: sanitizers never throw */
test('sanitizers survive adversarial fuzz inputs', () => {
  const junk = [undefined, null, NaN, Infinity, -Infinity, {}, [], { x: {} },
    { type: 'pen', points: 'x' }, { type: 'rect', x: '1', y: [], w: {}, h: null },
    { width: 'big' }, '💥'.repeat(100), 1e308, -0];
  for (const value of junk) {
    assert.doesNotThrow(() => core.sanitizeSettings(value));
    assert.doesNotThrow(() => core.sanitizeAnnotation(value));
    assert.doesNotThrow(() => core.sanitizeAnnotations(value));
    assert.doesNotThrow(() => core.sanitizeHistory(value));
    assert.doesNotThrow(() => core.validateImageMeta(value));
    assert.doesNotThrow(() => core.parseDataUrl(value));
    assert.doesNotThrow(() => core.sanitizeFilename(value));
    assert.doesNotThrow(() => core.deserializeProject(value));
  }
});
test('large pen stroke stays bounded', () => {
  const points = Array.from({ length: 200000 }, (_, i) => ({ x: i % 4000, y: (i * 7) % 3000 }));
  const a = core.sanitizeAnnotation({ type: 'pen', points });
  assert.ok(a.points.length <= core.LIMITS.maxPenPoints);
});

/* Regression: self bug-hunt 2026-12-29 */
test('imageDimensions parses every advertised format header', () => {
  const png = Buffer.alloc(24); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(png);
  png.writeUInt32BE(800, 16); png.writeUInt32BE(600, 20);
  assert.deepEqual(core.imageDimensions(png), { width: 800, height: 600, mime: 'image/png' });
  const gif = Buffer.alloc(12); gif.write('GIF89a'); gif.writeUInt16LE(320, 6); gif.writeUInt16LE(200, 8);
  assert.deepEqual(core.imageDimensions(gif), { width: 320, height: 200, mime: 'image/gif' });
  const bmp = Buffer.alloc(26); bmp.write('BM'); bmp.writeUInt32LE(40, 14);
  bmp.writeUInt32LE(1024, 18); bmp.writeInt32LE(-768, 22); // top-down BMP
  assert.deepEqual(core.imageDimensions(bmp), { width: 1024, height: 768, mime: 'image/bmp' });
  const webp = Buffer.alloc(30); webp.write('RIFF'); webp.write('WEBP', 8); webp.write('VP8X', 12);
  webp[24] = 0x7f; webp[25] = 0x02; webp[27] = 0xdf; webp[28] = 0x01; // 640x480 stored minus one
  assert.deepEqual(core.imageDimensions(webp), { width: 640, height: 480, mime: 'image/webp' });
  const jpg = Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0xff,0xc0,0x00,0x11,0x08,0x01,0xe0,0x02,0x80,0x03,0,0,0,0,0,0,0,0,0]);
  assert.deepEqual(core.imageDimensions(jpg), { width: 640, height: 480, mime: 'image/jpeg' });
  assert.equal(core.imageDimensions(Buffer.from('not an image at all')), null);
  assert.equal(core.imageDimensions(png.subarray(0, 12)), null);
});
test('history store total is bounded under the read cap', () => {
  const img = 'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024);
  const list = Array.from({ length: 20 }, (_, i) => ({
    id: 'h' + i, width: 10, height: 10, createdAt: 1000 + i, thumbnail: img, image: img,
  }));
  const out = core.sanitizeHistory(list, 20);
  const total = out.reduce((n, e) => n + (e.thumbnail?.length || 0) + (e.image?.length || 0), 0);
  assert.ok(total <= core.LIMITS.maxHistoryTotalChars, 'total ' + total);
  assert.ok(JSON.stringify(out).length < 64 * 1024 * 1024);
});
test('pen points are coordinate-clamped like every other type', () => {
  const a = core.sanitizeAnnotation({ type: 'pen', points: [{ x: 1e308, y: -1e308 }, { x: 1e308, y: 10 }] });
  for (const p of a.points) {
    assert.ok(Math.abs(p.x) <= core.LIMITS.maxDimension * 2);
    assert.ok(Math.abs(p.y) <= core.LIMITS.maxDimension);
  }
});
test('crop keeps long text whose anchor is left of the crop', () => {
  const out = core.translateAnnotationsForCrop(
    [{ id: 'a1', type: 'text', x: -200, y: 10, text: 'hello world, this is long', fontSize: 28, color: '#ff0000', width: 4 }],
    { x: 0, y: 0, w: 400, h: 400 });
  assert.equal(out.length, 1);
});
test('history entry rejects absurd future timestamps; data urls are strict', () => {
  const e = core.sanitizeHistoryEntry({ width: 1, height: 1, createdAt: 1e308, thumbnail: tinyPng });
  assert.ok(e.createdAt <= Date.now() + 86400000);
  assert.equal(core.parseDataUrl('data:image/png;base64,AB=C'), null);
  assert.equal(core.parseDataUrl('data:image/png;base64,ABC'), null);
});
