'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * 暴露给渲染层的唯一接口。
 * 渲染层完全不接触 Node / fs，所有磁盘操作都走主进程。
 */
contextBridge.exposeInMainWorld('native', {
  // 窗口
  minimize: () => ipcRenderer.invoke('win:minimize'),
  toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
  close: () => ipcRenderer.invoke('win:close'),
  isMax: () => ipcRenderer.invoke('win:is-max'),
  setAlwaysOnTop: (f) => ipcRenderer.invoke('win:set-top', f),
  setFullscreen: (f) => ipcRenderer.invoke('win:set-fullscreen', f),
  onMaxState: (cb) => ipcRenderer.on('win:max-state', (_e, v) => cb(v)),

  // 对话框
  openFiles: () => ipcRenderer.invoke('dialog:open-files'),
  openDir: () => ipcRenderer.invoke('dialog:open-dir'),
  openSubtitle: () => ipcRenderer.invoke('dialog:open-subtitle'),

  // 文件
  fileInfo: (p) => ipcRenderer.invoke('file:info', p),
  toUrl: (p) => ipcRenderer.invoke('file:to-url', p),
  filesInFolder: (p) => ipcRenderer.invoke('file:defaults', p),
  openPath: (p) => ipcRenderer.invoke('shell:open-path', p),
  showItem: (p) => ipcRenderer.invoke('shell:show-item', p),

  // mpv 内核
  mpvStart: (opts) => ipcRenderer.invoke('mpv:start', opts),
  mpvStop: () => ipcRenderer.invoke('mpv:stop'),
  mpvCommand: (cmd) => ipcRenderer.invoke('mpv:command', cmd),
  mpvScreenshot: () => ipcRenderer.invoke('mpv:screenshot'),
  onMpvEvent: (cb) => ipcRenderer.on('mpv:event', (_e, ev) => cb(ev)),

  // 截图
  saveShot: (dataUrl, dir, name) => ipcRenderer.invoke('shot:save', { dataUrl, dir, name }),
  captureWindow: (dir, name) => ipcRenderer.invoke('shot:capture-window', { dir, name }),

  // 系统
  info: () => ipcRenderer.invoke('app:info'),

  // 拖入文件取真实路径（Electron 32+ 已移除 File.path）
  pathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') return webUtils.getPathForFile(file);
    } catch { /* noop */ }
    return file && file.path ? file.path : '';
  },

  // 由主进程转发过来的“打开文件”事件
  onOpenPaths: (cb) => ipcRenderer.on('app:open-paths', (_e, paths) => cb(paths)),
});
