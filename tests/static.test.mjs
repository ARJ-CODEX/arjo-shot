import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('required files exist', () => {
  for (const f of ['main.js', 'preload.js', 'core.js', 'app.js', 'guide.js',
    'index.html', 'style.css', 'package.json', 'README.md', 'GUIDE.md', 'LICENSE',
    'icon-512.png', 'icon-192.png', 'arj-home.webp', 'arj-donate.webp',
    'scripts/generate-icons.py']) {
    assert.ok(fs.existsSync(path.join(root, f)), f);
  }
});

test('no "By A.R.J" anywhere in shipped text', () => {
  for (const f of ['main.js', 'preload.js', 'core.js', 'app.js', 'guide.js',
    'index.html', 'style.css', 'README.md', 'GUIDE.md', 'LICENSE', 'package.json']) {
    assert.ok(!/by\s+A\.R\.J/i.test(read(f)), f);
  }
});

test('A.R.J links in menu drawer and fixed footer, copy under icons', () => {
  const html = read('index.html');
  assert.equal((html.match(/arj-links/g) || []).length, 2);
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  for (const url of ['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev']) {
    assert.equal(html.split(url).length - 1, 2, url);
  }
  const css = read('style.css');
  assert.match(css, /\.arj-footer\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.arj-footer\s*\{[^}]*border-top/);
  assert.ok(!/border-radius:\s*999px/.test(css), 'footer must not be a floating pill');
});

test('proprietary license, English, package metadata', () => {
  assert.match(read('LICENSE'), /Proprietary/);
  assert.match(read('LICENSE'), /All rights reserved/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.author, 'A.R.J');
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
  assert.equal(pkg.build.linux.target.length, 2);
  assert.ok(pkg.description.length > 40);
});

test('electron security posture', () => {
  const main = read('main.js');
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /desktopCapturer\.getSources/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /ALLOWED_EXTERNAL/);
  const html = read('index.html');
  assert.match(html, /Content-Security-Policy/);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(html));
  const preload = read('preload.js');
  assert.match(preload, /contextBridge\.exposeInMainWorld/);
  assert.ok(!preload.includes('ipcRenderer.send('), 'no fire-and-forget channel');
});

test('all required tools and features are wired in the UI', () => {
  const html = read('index.html');
  for (const tool of ['pen', 'line', 'rect', 'ellipse', 'arrow', 'text', 'blur', 'pixelate', 'number', 'crop']) {
    assert.ok(html.includes('data-tool="' + tool + '"'), tool);
  }
  const app = read('app.js');
  for (const token of ['listCaptureSources', 'grabCapture', 'openImage', 'saveImage',
    'copyImage', 'readClipboardImage', 'loadHistory', 'saveSettings',
    'translateAnnotationsForCrop', 'nextNumber', 'pushUndo']) {
    assert.ok(app.includes(token), token);
  }
});

test('guide exists in app and repo with the same sections', () => {
  const guide = read('guide.js');
  const md = read('GUIDE.md');
  for (const section of ['Capture', 'Annotate', 'Crop', 'Undo', 'History', 'Settings', 'Privacy']) {
    assert.ok(guide.includes(section), 'guide.js ' + section);
    assert.ok(md.includes(section), 'GUIDE.md ' + section);
  }
});

test('overflow defences are present in CSS', () => {
  const css = read('style.css');
  assert.match(css, /box-sizing:\s*border-box/);
  assert.match(css, /overflow:\s*hidden/);
  assert.match(css, /text-overflow:\s*ellipsis/);
  assert.match(css, /flex-wrap:\s*wrap/);
  assert.match(css, /overflow-y:\s*auto/);
  assert.match(css, /padding-bottom:\s*72px/); // space reserved for fixed footer
});

test('no competitor or third-party brand names in shipped text', () => {
  const banned = /\b(snagit|sharex|greenshot|lightshot|flameshot|ksnip|shutter|monosnap|screenpresso)\b/i;
  for (const f of ['index.html', 'app.js', 'guide.js', 'README.md', 'GUIDE.md']) {
    assert.ok(!banned.test(read(f)), f);
  }
});

test('regression: capture never falls back to the whole screen', () => {
  const main = read('main.js');
  assert.ok(!/find\(\(s\) => s\.id\.startsWith\('screen:'\)\)/.test(main));
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /url === indexUrl/);
  assert.ok(!main.includes("url.startsWith('file://')"));
  const app = read('app.js');
  assert.match(app, /if \(!dirty\) return true/);
  assert.match(app, /beforeunload/);
});
