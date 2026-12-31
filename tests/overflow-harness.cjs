'use strict';
/* Electron harness for tests/overflow-check.mjs: loads the real app at
   three window sizes and reports any element overflowing its frame. */
const { app, BrowserWindow } = require('electron');
const path = require('path');

const root = path.dirname(__dirname);
app.disableHardwareAcceleration();

const MEASURE = `(() => {
  const bad = [];
  const vw = window.innerWidth, vh = window.innerHeight;
  document.querySelectorAll('body *').forEach((el) => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    if (el.classList && el.classList.contains('arj-footer')) {
      if (r.bottom > vh + 1 || r.left < -1 || r.right > vw + 1) bad.push('footer outside viewport');
      return;
    }
    if (r.right > vw + 1 && !el.closest('.stage-wrap')) {
      bad.push(el.tagName + '.' + (el.className || '') + ' right=' + Math.round(r.right) + ' vw=' + vw);
    }
    if (el.scrollWidth > el.clientWidth + 1 &&
        style.overflowX === 'visible' && el.children.length === 0 &&
        style.textOverflow !== 'ellipsis') {
      bad.push(el.tagName + '.' + (el.className || '') + ' text overflow ' +
        el.scrollWidth + '>' + el.clientWidth);
    }
  });
  return {
    vw, vh,
    docScrollW: document.documentElement.scrollWidth,
    tools: document.querySelectorAll('[data-tool]').length,
    footerLinks: document.querySelectorAll('.arj-footer .arj-links a').length,
    menuLinks: document.querySelectorAll('#menuDrawer .arj-links a').length,
    bad: bad.slice(0, 20),
  };
})()`;

app.whenReady().then(async () => {
  try {
    const results = [];
    const win = new BrowserWindow({
      width: 900, height: 600, show: false,
      webPreferences: {
        preload: path.join(root, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    await win.loadFile(path.join(root, 'index.html'));
    for (const [w, h] of [[900, 600], [1280, 820], [1600, 1000]]) {
      win.setSize(w, h);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const report = await win.webContents.executeJavaScript(MEASURE);
      results.push(Object.assign({ w, h }, report));
    }
    console.log('OVERFLOW_REPORT ' + JSON.stringify(results));
    const failed = results.length !== 3 || results.some((r) =>
      r.bad.length || r.docScrollW > r.vw + 1 || r.tools < 10 ||
      r.footerLinks !== 3 || r.menuLinks !== 3);
    app.exit(failed ? 1 : 0);
  } catch (err) {
    console.error('OVERFLOW_ERROR ' + (err && err.message));
    app.exit(5);
  }
});
setTimeout(() => { console.error('OVERFLOW_TIMEOUT'); app.exit(3); }, 60000).unref();
