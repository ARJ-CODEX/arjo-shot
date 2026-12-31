'use strict';
/* ARJO Shot preload bridge. Only the named IPC channels are exposed. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('arjoShot', Object.freeze({
  info: () => ipcRenderer.invoke('app:info'),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  loadHistory: () => ipcRenderer.invoke('history:load'),
  saveHistory: (entries) => ipcRenderer.invoke('history:save', entries),
  listCaptureSources: () => ipcRenderer.invoke('capture:list'),
  grabCapture: (id, settings) => ipcRenderer.invoke('capture:grab', { id, settings }),
  openImage: () => ipcRenderer.invoke('image:open'),
  saveImage: (dataUrl, suggestedName) => ipcRenderer.invoke('image:save', { dataUrl, suggestedName }),
  copyImage: (dataUrl) => ipcRenderer.invoke('clipboard:copy', { dataUrl }),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:read'),
}));
