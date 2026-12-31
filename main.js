'use strict';
/* ARJO Shot main process. Owner: A.R.J.
   Official source: https://github.com/ARJ-CODEX/arjo-shot */
const { app, BrowserWindow, ipcMain, dialog, clipboard, ClipboardItem, nativeImage, desktopCapturer, screen, shell } = require('electron');
const fs = require('fs');
const { pathToFileURL } = require('url');
const path = require('path');
const core = require('./core');

const ALLOWED_EXTERNAL = new Set([
  'https://github.com/ARJ-CODEX',
  'https://github.com/ARJ-CODEX/',
  'https://github.com/ARJ-CODEX/arjo-shot',
  'https://github.com/ARJ-CODEX/arjo-shot/',
  'https://arj-apps.pages.dev',
  'https://arj-apps.pages.dev/',
  'https://arj-donate.pages.dev',
  'https://arj-donate.pages.dev/',
]);

let mainWindow = null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function dataFile(name) {
  return path.join(app.getPath('userData'), name);
}

let tmpCounter = 0;
function tmpPath(file) {
  tmpCounter = (tmpCounter + 1) % 1000000;
  return file + '.tmp-' + process.pid + '-' + tmpCounter + '-' + Date.now().toString(36);
}
async function writeJsonAtomic(file, value) {
  const tmp = tmpPath(file);
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(value), 'utf8');
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function readJson(file, fallback) {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return fallback;
    const text = await fs.promises.readFile(file, 'utf8');
    return JSON.parse(text);
  } catch (_) {
    return fallback; // missing or corrupt store: start clean, never crash
  }
}

function assertSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Rejected IPC from an unknown sender.');
  }
}

function decodeValidatedImage(dataUrl) {
  const parsed = core.parseDataUrl(dataUrl);
  if (!parsed) throw new Error('Image data is missing, corrupt or too large.');
  const image = nativeImage.createFromDataURL(dataUrl);
  if (image.isEmpty()) throw new Error('Image data could not be decoded.');
  const size = image.getSize();
  const meta = core.validateImageMeta({ width: size.width, height: size.height, bytes: parsed.bytes });
  if (!meta.ok) throw new Error(meta.error);
  return { image, size, parsed };
}

function registerIpc() {
  ipcMain.handle('app:info', (event) => {
    assertSender(event);
    return { version: app.getVersion(), platform: process.platform };
  });

  ipcMain.handle('settings:load', async (event) => {
    assertSender(event);
    return core.sanitizeSettings(await readJson(dataFile('settings.json'), {}));
  });

  ipcMain.handle('settings:save', async (event, raw) => {
    assertSender(event);
    const clean = core.sanitizeSettings(raw);
    await writeJsonAtomic(dataFile('settings.json'), clean);
    return clean;
  });

  ipcMain.handle('history:load', async (event) => {
    assertSender(event);
    return core.sanitizeHistory(await readJson(dataFile('history.json'), []), core.LIMITS.maxHistoryEntries);
  });

  ipcMain.handle('history:save', async (event, raw) => {
    assertSender(event);
    const clean = core.sanitizeHistory(raw, core.LIMITS.maxHistoryEntries);
    await writeJsonAtomic(dataFile('history.json'), clean);
    return clean;
  });

  ipcMain.handle('capture:list', async (event) => {
    assertSender(event);
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
      fetchWindowIcons: false,
    });
    // Keep sources even when the desktop gives no thumbnail (some Wayland
    // and X11 setups do): the picker shows the name and the grab can still work.
    return sources
      .filter((s) => s && typeof s.id === 'string')
      .slice(0, 40)
      .map((s) => ({
        id: s.id,
        name: String(s.name || 'Source').slice(0, 120),
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
      }));
  });

  ipcMain.handle('capture:grab', async (event, payload) => {
    assertSender(event);
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    if (!/^(screen|window):[A-Za-z0-9:_-]+$/.test(id)) {
      throw new Error('Invalid capture source.');
    }
    const settings = core.sanitizeSettings(payload && payload.settings);
    // Full-resolution request: largest display, scaled, capped for safety.
    let width = 1920, height = 1080;
    for (const display of screen.getAllDisplays()) {
      const scale = display.scaleFactor || 1;
      width = Math.max(width, Math.round(display.size.width * scale));
      height = Math.max(height, Math.round(display.size.height * scale));
    }
    width = Math.min(width, 7680);
    height = Math.min(height, 4320);

    const wasVisible = mainWindow.isVisible();
    try {
      if (settings.hideOnCapture && wasVisible) {
        mainWindow.hide();
        await sleep(Math.max(120, settings.captureDelayMs));
      } else if (settings.captureDelayMs > 0) {
        await sleep(settings.captureDelayMs);
      }
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });
      // Exact source only: silently falling back to the whole screen when a
      // chosen window closed would capture far more than the user picked.
      const source = sources.find((s) => s.id === id);
      if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
        throw new Error('Capture returned no image. On Wayland, approve the screen-share prompt and try again.');
      }
      const size = source.thumbnail.getSize();
      const meta = core.validateImageMeta({ width: size.width, height: size.height });
      if (!meta.ok) throw new Error(meta.error);
      return {
        dataUrl: source.thumbnail.toDataURL(),
        width: size.width, height: size.height,
        name: String(source.name || 'Screenshot').slice(0, 120),
      };
    } finally {
      if (settings.hideOnCapture && wasVisible && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });

  ipcMain.handle('image:open', async (event) => {
    assertSender(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const file = result.filePaths[0];
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error('That path is not a file.');
    if (stat.size > core.LIMITS.maxFileBytes) {
      throw new Error('File is too large: it exceeds ' + Math.round(core.LIMITS.maxFileBytes / 1048576) + ' MB.');
    }
    if (stat.size <= 0) throw new Error('File is empty.');
    const buffer = await fs.promises.readFile(file);
    if (buffer.length > core.LIMITS.maxFileBytes) {
      throw new Error('File is too large: it exceeds ' + Math.round(core.LIMITS.maxFileBytes / 1048576) + ' MB.');
    }
    // Header dimensions, not nativeImage: it cannot decode WebP/GIF/BMP.
    // The renderer fully decodes and re-validates before replacing anything.
    const dims = core.imageDimensions(buffer);
    if (!dims) throw new Error('That file is not a supported image (PNG, JPEG, WebP, GIF or BMP), or it is corrupt.');
    const meta = core.validateImageMeta({ width: dims.width, height: dims.height, bytes: buffer.length });
    if (!meta.ok) throw new Error(meta.error);
    const dataUrl = 'data:' + dims.mime + ';base64,' + buffer.toString('base64');
    return { dataUrl, width: dims.width, height: dims.height, name: path.basename(file).slice(0, 120) };
  });

  ipcMain.handle('image:save', async (event, payload) => {
    assertSender(event);
    const { image } = decodeValidatedImage(payload && payload.dataUrl);
    const suggested = core.sanitizeFilename(payload && payload.suggestedName, core.timestampFilename('ARJO-Shot'));
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save screenshot as PNG',
      defaultPath: path.join(app.getPath('pictures'), suggested),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const png = image.toPNG();
    if (!png || png.length === 0) throw new Error('Could not encode the PNG.');
    const tmp = tmpPath(result.filePath);
    try {
      await fs.promises.writeFile(tmp, png);
      await fs.promises.rename(tmp, result.filePath);
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => {});
      throw err;
    }
    return { path: result.filePath, name: path.basename(result.filePath), bytes: png.length };
  });

  ipcMain.handle('clipboard:copy', async (event, payload) => {
    assertSender(event);
    const { image, size } = decodeValidatedImage(payload && payload.dataUrl);
    if (typeof clipboard.writeImage === 'function') {
      clipboard.writeImage(image); // older Electron
    } else {
      // Electron 45+: W3C-style ClipboardItem API.
      const png = image.toPNG();
      await clipboard.write([new ClipboardItem({
        'image/png': new Blob([png], { type: 'image/png' }),
      })]);
    }
    return { width: size.width, height: size.height };
  });

  ipcMain.handle('clipboard:read', async (event) => {
    assertSender(event);
    let image = null;
    if (typeof clipboard.readImage === 'function') {
      image = clipboard.readImage(); // older Electron
    } else {
      const items = await clipboard.read();
      for (const item of items || []) {
        const type = (item.types || []).find((t) => t === 'image/png' || t === 'image/jpeg');
        if (!type) continue;
        const blob = await item.getType(type);
        const buffer = Buffer.from(await blob.arrayBuffer());
        if (buffer.length > core.LIMITS.maxFileBytes) {
          throw new Error('Clipboard image is too large.');
        }
        if (!core.sniffImageMime(buffer)) continue;
        image = nativeImage.createFromBuffer(buffer);
        break;
      }
    }
    if (!image || image.isEmpty()) return null;
    const size = image.getSize();
    const meta = core.validateImageMeta({ width: size.width, height: size.height });
    if (!meta.ok) throw new Error(meta.error);
    return { dataUrl: image.toDataURL(), width: size.width, height: size.height, name: 'Clipboard image' };
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#12060a',
    title: 'ARJO Shot',
    icon: path.join(__dirname, 'icon-512.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_EXTERNAL.has(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const indexUrl = pathToFileURL(path.join(__dirname, 'index.html')).href;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === indexUrl) return; // never let the preload bridge ride to another file
    event.preventDefault();
    if (ALLOWED_EXTERNAL.has(url)) shell.openExternal(url);
  });

  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Stay', 'Discard and close'],
      defaultId: 0, cancelId: 0,
      message: 'You have unsaved changes. Close ARJO Shot and discard them?',
    });
    if (choice === 1) event.preventDefault(); // allow the unload
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  if (process.env.ARJO_SHOT_SMOKE === '1') {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const report = await mainWindow.webContents.executeJavaScript(`(async () => {
          const q = (s) => document.querySelector(s);
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const out = { steps: [] };
          // Synthetic 800x500 image -> clipboard -> Paste (real IPC both ways).
          const c = document.createElement('canvas'); c.width = 800; c.height = 500;
          const g = c.getContext('2d');
          const grad = g.createLinearGradient(0, 0, 800, 500);
          grad.addColorStop(0, '#26418f'); grad.addColorStop(1, '#101828');
          g.fillStyle = grad; g.fillRect(0, 0, 800, 500);
          g.fillStyle = '#e8e8e8'; g.font = '700 44px sans-serif';
          g.fillText('Private note: example', 60, 120);
          try {
            const sources = await window.arjoShot.listCaptureSources();
            out.captureSources = sources.map((x) => x.kind + ':' + x.name);
            const screenSource = sources.find((x) => x.kind === 'screen');
            if (screenSource) {
              const grab = await window.arjoShot.grabCapture(screenSource.id,
                { hideOnCapture: false, captureDelayMs: 0 });
              out.captureGrab = grab.width + 'x' + grab.height;
            }
          } catch (e) { out.captureSources = 'error:' + e.message; }
          await window.arjoShot.copyImage(c.toDataURL('image/png'));
          q('#pasteBtn').click();
          for (let i = 0; i < 40 && !q('#docInfo').textContent.includes('800'); i++) await sleep(150);
          out.afterPaste = q('#docInfo').textContent;
          const canvas = q('#stage');
          const at = (fx, fy) => {
            const r = canvas.getBoundingClientRect();
            return { clientX: r.left + r.width * fx, clientY: r.top + r.height * fy };
          };
          const pointer = (type, fx, fy) => canvas.dispatchEvent(new PointerEvent(type,
            Object.assign({ bubbles: true, button: 0, pointerId: 7 }, at(fx, fy))));
          const drag = async (tool, x1, y1, x2, y2) => {
            q('[data-tool="' + tool + '"]').click();
            pointer('pointerdown', x1, y1);
            pointer('pointermove', (x1 + x2) / 2, (y1 + y2) / 2);
            pointer('pointermove', x2, y2);
            pointer('pointerup', x2, y2);
            await sleep(60);
            out.steps.push(tool + ':' + q('#docInfo').textContent);
          };
          await drag('pen', 0.1, 0.7, 0.4, 0.85);
          await drag('rect', 0.55, 0.15, 0.85, 0.45);
          await drag('arrow', 0.2, 0.5, 0.6, 0.3);
          await drag('blur', 0.05, 0.12, 0.75, 0.3);
          await drag('pixelate', 0.6, 0.6, 0.9, 0.9);
          q('[data-tool="number"]').click();
          pointer('pointerdown', 0.5, 0.5); await sleep(60);
          out.steps.push('number:' + q('#docInfo').textContent);
          q('[data-tool="text"]').click();
          pointer('pointerdown', 0.15, 0.35); await sleep(60);
          const editor = q('#textEditor');
          editor.value = 'Look here';
          editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await sleep(60);
          out.afterAnnotate = q('#docInfo').textContent;
          q('#undoBtn').click(); await sleep(80);
          out.afterUndo = q('#docInfo').textContent;
          q('#redoBtn').click(); await sleep(80);
          out.afterRedo = q('#docInfo').textContent;
          // Crop to the left-top quarter-ish, then copy the result.
          await drag('crop', 0.0, 0.0, 0.5, 0.5);
          q('#cropApply').click();
          for (let i = 0; i < 40 && !q('#docInfo').textContent.includes('400'); i++) await sleep(150);
          out.afterCrop = q('#docInfo').textContent;
          q('#copyBtn').click();
          for (let i = 0; i < 40 && !q('#toast').textContent.includes('Copied'); i++) await sleep(150);
          out.toast = q('#toast').textContent;
          out.title = document.title;
          out.footerLinks = document.querySelectorAll('.arj-footer .arj-links a').length;
          out.menuLinks = document.querySelectorAll('#menuDrawer .arj-links a').length;
          out.tools = document.querySelectorAll('[data-tool]').length;
          out.bodyScrollW = document.documentElement.scrollWidth;
          out.innerW = window.innerWidth;
          return out;
        })()`);
        if (process.env.ARJO_SHOT_SMOKE_SHOT) {
          const shot = await mainWindow.webContents.capturePage();
          await fs.promises.writeFile(process.env.ARJO_SHOT_SMOKE_SHOT, shot.toPNG());
        }
        console.log('ARJO_SHOT_SMOKE ' + JSON.stringify(report));
        const ok = /800/.test(report.afterPaste) &&
          /7 annotations/.test(report.afterAnnotate) &&
          /6 annotations/.test(report.afterUndo) &&
          /7 annotations/.test(report.afterRedo) &&
          /400/.test(report.afterCrop) &&
          /Copied/.test(report.toast) &&
          report.footerLinks === 3 && report.menuLinks === 3 && report.tools >= 10 &&
          report.bodyScrollW <= report.innerW + 1;
        app.exit(ok ? 0 : 2);
      } catch (err) {
        console.error('ARJO_SHOT_SMOKE_ERROR ' + (err && err.message));
        app.exit(3);
      }
    });
    setTimeout(() => { console.error('ARJO_SHOT_SMOKE_TIMEOUT'); app.exit(4); }, 30000).unref();
  }

  mainWindow.on('closed', () => { mainWindow = null; });
}

if (!app.requestSingleInstanceLock()) {
  app.quit(); // a second instance would race settings/history writes
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
