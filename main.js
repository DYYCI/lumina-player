'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const net = require('net');

// 启动耗时诊断：仅 --timing 时启用，把关键节点时间戳写入临时日志。
// 默认完全关闭，发布版不受影响（无额外 IO、无额外 IPC、无额外进程）。
const TIMING = process.argv.includes('--timing');
const T0 = Date.now();
const TIMING_LOG = path.join(require('os').tmpdir(), 'lumina-timing.log');
if (TIMING) { try { fs.writeFileSync(TIMING_LOG, ''); } catch { /* 忽略 */ } }
function mark(tag) {
  if (!TIMING) return;
  try {
    fs.appendFileSync(TIMING_LOG, '+' + String(Date.now() - T0).padStart(5) + 'ms  ' + tag + '\n');
  } catch { /* 忽略 */ }
}
mark('main.js 脚本开始');
let timingFirstFrame = false;

const isDev = process.argv.includes('--dev');
const shotArg = process.argv.find((a) => a.startsWith('--shot='));

// 播放器应用：打开文件后应直接播放，不受浏览器「需用户手势」策略限制
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 尝试启用 HEVC(H.265) 硬解：GPU 与系统装了 HEVC 扩展时可直接播放 H.265 视频
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

/** @type {BrowserWindow | null} */
let win = null;

// ---------- 多实例：每次启动都开一个新窗口（用户要求可同时开多个播放窗口） ----------
app.on('second-instance', () => { /* 兼容保留：不再加锁，正常不会触发 */ });

/** 从命令行参数里捞出真实存在的媒体文件路径（支持“右键-打开方式”） */
function pickFilesFromArgv(argv) {
  const exts = ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.flv', '.ts', '.avi', '.wmv',
    '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.m3u8', '.srt', '.vtt'];
  const out = [];
  for (const a of argv) {
    if (!a || a.startsWith('-') || a === '.' || a.includes('electron')) continue;
    const lower = a.toLowerCase();
    if (!exts.some((e) => lower.endsWith(e))) continue;
    try {
      if (fs.existsSync(a) && fs.statSync(a).isFile()) out.push(path.resolve(a));
    } catch { /* 忽略不可读路径 */ }
  }
  return out;
}

function createWindow() {
  mark('createWindow 开始');
  const { workAreaSize } = screen.getPrimaryDisplay();
  const width = Math.min(1360, Math.max(1080, Math.round(workAreaSize.width * 0.78)));
  const height = Math.min(860, Math.max(640, Math.round(workAreaSize.height * 0.8)));

  win = new BrowserWindow({
    width,
    height,
    minWidth: 880,
    minHeight: 540,
    show: false,
    frame: false,
    // 透明窗口：mpv 内核模式下画面区透出底下的 mpv 子窗口；平时 body 不透明不受影响
    transparent: true,
    backgroundColor: '#00000000',
    title: '流光播放器',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  win.removeMenu();
  mark('win 构造完成');
  // 启动意图随页面 query 同步下发给渲染层：双击文件 /「打开方式」时，窗口第一帧
  // 就知道要播什么，不必等 did-finish-load 再走一次 IPC。这是消除「先闪空界面」
  // 的关键——原来文件参数要在页面加载完成后才推送，窗口却早已 ready-to-show。
  const startupFiles = pickFilesFromArgv(process.argv.slice(1));
  const loadOpts = startupFiles.length
    ? { query: { startup: JSON.stringify(startupFiles), startupName: path.basename(startupFiles[0]) } }
    : {};
  win.loadFile(path.join(__dirname, 'src', 'index.html'), loadOpts);
  mark('loadFile 已发起');

  // 并行预热：页面加载（约 0.3s）与 mpv 进程启动 + 首帧解码（约 0.6s）同时进行，
  // 首帧从「两段相加」变成「取较慢者」。只在这些容器上预热——渲染层 playIndex 对
  // 同一组扩展名直接进 mpv，保证预热必定被 mpv:start 命中；其余格式走原路径不变。
  if (startupFiles.length && shouldPrestartMpv(startupFiles[0])) {
    mark('发起 mpv 并行预启动');
    launchMpv({ filePath: startupFiles[0], volume: 0.1, rate: 1, startAt: 0, prestart: true });
  }

  // 开发/自检模式下转发渲染层控制台，便于定位问题
  if (isDev || shotArg) {
    win.webContents.on('console-message', (_e, level, message, line, src) => {
      if (level >= 2) console.log('[renderer]', message, '|', String(src).split('/').pop() + ':' + line);
    });
  }

  // ready-to-show 表示页面已完成离屏渲染（顶层脚本已执行、启动态已铺好），
  // 此时 show 出来的第一帧就是「正在打开视频…」，不会闪空状态或透明画布。
  win.once('ready-to-show', () => {
    mark('ready-to-show（窗口显示）');
    win.show();
    if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  });

  // 窗口最大化状态变化 -> 通知渲染层切换图标
  const notifyMax = () => win && !win.isDestroyed() && win.webContents.send('win:max-state', win.isMaximized());
  win.on('maximize', notifyMax);
  win.on('unmaximize', notifyMax);

  // 拖入文件时阻止默认的页面跳转
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('closed', () => { mpvStop(); win = null; });

  // mpv 内核模式下，主窗口位置/大小变化时同步 mpv 子窗口
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, mpvSyncBounds);
  }
  // mpv 模式下画面窗口与主窗口是 owner 组：Windows 自动一起前置 / 一起隐藏，
  // 不再需要手动 hide/show、置顶或 Z 序重排。这里只同步画面区域的位置和大小
  //（owned 窗口不会随 owner 移动、缩放，必须显式 setBounds）。

  // 「app:open-paths」通道保留给后续由已运行实例转发的文件；
  // 启动文件已在 loadFile 的 query 里同步下发，不再做 did-finish-load 后的延迟推送。

  // 无头截图自检：--shot=C:\path\shot.png  可配合 --shot-js="js代码"
  if (shotArg) {
    const target = shotArg.slice('--shot='.length);
    const jsArg = process.argv.find((a) => a.startsWith('--shot-js='));
    const delayArg = process.argv.find((a) => a.startsWith('--shot-delay='));
    const delay = delayArg ? Number(delayArg.slice('--shot-delay='.length)) : 1400;
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, delay));
      try {
        if (jsArg) {
          const code = jsArg.slice('--shot-js='.length);
          await win.webContents.executeJavaScript(code);
          await new Promise((r) => setTimeout(r, 700));
        }
        const img = await win.webContents.capturePage();
        fs.writeFileSync(target, img.toPNG());
        console.log('[shot] saved ->', target);
      } catch (err) {
        console.error('[shot] failed', err);
      }
      setTimeout(() => app.quit(), 400);
    });
  }
}

// ---------- IPC ----------
ipcMain.handle('win:minimize', () => win && win.minimize());
ipcMain.handle('win:toggle-max', () => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', () => win && win.close());
ipcMain.handle('win:is-max', () => !!(win && win.isMaximized()));
ipcMain.handle('win:set-top', (_e, flag) => {
  if (!win) return false;
  pinnedByUser = !!flag;
  applyTopmost();
  return pinnedByUser;
});
ipcMain.handle('win:set-fullscreen', (_e, flag) => {
  if (!win) return false;
  win.setFullScreen(!!flag);
  return win.isFullScreen();
});

ipcMain.handle('dialog:open-files', async () => {
  if (!win) return [];
  const res = await dialog.showOpenDialog(win, {
    title: '打开视频 / 音频 / 字幕',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '视频', extensions: ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'flv', 'ts', 'avi', 'wmv', 'mpg', 'mpeg'] },
      { name: '音频', extensions: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus'] },
      { name: '流媒体列表', extensions: ['m3u8', 'mpd', 'm3u'] },
      { name: '字幕', extensions: ['srt', 'vtt', 'ass', 'ssa'] },
      { name: '全部文件', extensions: ['*'] },
    ],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('dialog:open-dir', async () => {
  if (!win) return '';
  const res = await dialog.showOpenDialog(win, { title: '选择截图保存目录', properties: ['openDirectory', 'createDirectory'] });
  return res.canceled ? '' : res.filePaths[0];
});

ipcMain.handle('dialog:open-subtitle', async () => {
  if (!win) return '';
  const res = await dialog.showOpenDialog(win, {
    title: '载入字幕',
    properties: ['openFile'],
    filters: [{ name: '字幕', extensions: ['srt', 'vtt', 'ass', 'ssa'] }],
  });
  return res.canceled ? '' : res.filePaths[0];
});

ipcMain.handle('file:info', async (_e, p) => {
  try {
    const st = fs.statSync(p);
    return { ok: true, size: st.size, mtime: st.mtimeMs };
  } catch {
    return { ok: false };
  }
});

// 把本地路径转成可被 <video> 使用的 URL（处理 # ? 空格 等字符）
ipcMain.handle('file:to-url', (_e, p) => {
  try {
    const normalized = path.resolve(p).replace(/\\/g, '/');
    return 'file:///' + encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  } catch {
    return '';
  }
});

ipcMain.handle('file:defaults', (_e, folder) => {
  try {
    return fs.readdirSync(folder)
      .filter((f) => /\.(mp4|mkv|webm|mov|m4v|flv|ts|avi|wmv|mp3|m4a|flac|wav|ogg)$/i.test(f))
      .map((f) => path.join(folder, f));
  } catch {
    return [];
  }
});

ipcMain.handle('shell:open-path', (_e, p) => {
  try { return shell.openPath(p); } catch { return 'error'; }
});
ipcMain.handle('shell:show-item', (_e, p) => {
  try { shell.showItemInFolder(p); return true; } catch { return false; }
});

// ---------- mpv 内核（嵌入解码后备） ----------
// mpvWin 是透明的 owned 子窗口（owned 永远在 owner 之上，正好盖住画面区）：
// Chromium 不绘制任何内容（透明），mpv 以 --wid 方式在其内部渲染视频，
// 画面即可正常显示；鼠标事件穿透给下层主窗口，控制条照常工作。
// 注意：mpvWin 不能不透明——Chromium 合成层会盖住窗口内的经典子窗口
//（mpv 的渲染子窗口），画面会被纯色背景整个挡住（黑屏 bug 的根源）。
// 打包后 vendor/mpv 解包到 app.asar.unpacked（asar 内的文件无法被 spawn）
const MPV_EXE = path.join(__dirname, 'vendor', 'mpv', 'mpv.exe')
  .replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
// 多实例：每个进程用独立命名管道，互不串台
const MPV_PIPE = '\\\\.\\pipe\\lumina-mpv-' + process.pid;
let mpvWin = null, mpvProc = null, mpvSock = null, mpvSockBuf = '', mpvFileDir = '';
let pinnedByUser = false;   // 标题栏图钉；默认不置顶（owner 组成组后无需置顶）

// ---------- 窗口层级：owner 组（架构级修复） ----------
// Windows 规则：owned window 永远显示在它的 owner 之上，且两者作为一个 Z 序组
// 一起前置 / 一起隐藏 / 一起最小化。
//   v1.1.6：mpvWin 是 win 的 owned → 画面稳定可见，但画面盖住控制条（成功一半）。
//   v1.1.8：为让控制条可见删掉 owned 关系，改成两个独立顶层窗口 → 控制条恢复，
//           但「点其他窗口→点回播放器」时只有主窗口被提前，画面留在别的窗口
//           后面，透明区透出桌面 → 全透明。置顶状态下两者都在 topmost band
//           尚能紧邻，这也就是用户说的「成功了一半」。
//   正确解：把关系反过来，mpvWin 作 owner、win 作它的 owned：
//       mpvWin(owner, 画面) < win(owned, 透明 UI + 控制条)
//   控制条恒在画面之上，系统保证两者成组，不需要任何手动重排 / 置顶补丁。
function applyTopmost() {
  try {
    if (mpvWin && !mpvWin.isDestroyed()) mpvWin.setAlwaysOnTop(pinnedByUser, 'floating');
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(pinnedByUser, 'floating');
  } catch { /* 忽略 */ }
}

function mpvContentBounds() {
  const b = win.getContentBounds();
  const top = win.isFullScreen() ? 0 : 42;   // 标题栏高度 42px，全屏时为 0
  return { x: b.x, y: b.y + top, width: b.width, height: Math.max(1, b.height - top) };
}
function mpvSyncBounds() {
  try {
    // 最小化时 getContentBounds 会返回收缩后的异常矩形，跳过同步；
    // owner 组会带着画面窗口一起隐藏，不需要手动 hide/show。
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    if (mpvWin && !mpvWin.isDestroyed()) mpvWin.setBounds(mpvContentBounds());
  } catch { /* 忽略 */ }
}
function mpvSend(cmd) {
  try {
    if (mpvSock && !mpvSock.destroyed) mpvSock.write(JSON.stringify({ command: cmd }) + '\n');
  } catch { /* 忽略 */ }
}
function mpvEmit(ev) {
  if (TIMING && ev && ev.event === 'playback-restart') mark('mpv playback-restart');
  if (TIMING && !timingFirstFrame && ev && ev.event === 'property-change'
      && ev.name === 'time-pos' && Number(ev.data) > 0.2) {
    timingFirstFrame = true;
    mark('首帧确认 time-pos>0.2（撤启动态）');
  }
  try { if (win && !win.isDestroyed()) win.webContents.send('mpv:event', ev); } catch { /* 忽略 */ }
}
function mpvStop() {
  preFilePath = '';
  pendingUnpause = false;
  mpvSend(['quit']);
  try { if (mpvSock && !mpvSock.destroyed) mpvSock.destroy(); } catch { /* 忽略 */ }
  mpvSock = null;
  try { if (mpvProc) mpvProc.kill(); } catch { /* 忽略 */ }
  mpvProc = null;
  // 先把主窗口从 owner 组里解除、变回普通顶层窗口（任务栏按钮与层级恢复），
  // 再销毁 owner；顺序反了会让 owned 窗口被系统留在异常状态。
  try { if (win && !win.isDestroyed()) win.setParentWindow(null); } catch { /* 忽略 */ }
  try { if (mpvWin && !mpvWin.isDestroyed()) mpvWin.destroy(); } catch { /* 忽略 */ }
  mpvWin = null;
  applyTopmost();          // 退出 mpv：回到用户设定的置顶状态
}
function mpvConnectPipe(tries) {
  if (tries <= 0 || !mpvProc) return;
  const sock = net.connect(MPV_PIPE);
  sock.on('connect', () => {
    mark('mpv IPC 管道已连接');
    mpvSock = sock;
    // UI 就绪早于管道连上时，放行指令会被暂缓，这里补发，避免 mpv 永久暂停
    if (pendingUnpause) { pendingUnpause = false; mpvSend(['set', 'pause', 'no']); }
    for (const p of ['time-pos', 'duration', 'pause', 'speed', 'eof-reached']) {
      mpvSend(['observe_property', 0, p]);
    }
  });
  sock.on('data', (d) => {
    mpvSockBuf += d.toString('utf8');
    let idx;
    while ((idx = mpvSockBuf.indexOf('\n')) >= 0) {
      const line = mpvSockBuf.slice(0, idx);
      mpvSockBuf = mpvSockBuf.slice(idx + 1);
      try {
        const obj = JSON.parse(line);
        if (obj && obj.event) mpvEmit(obj);
      } catch { /* 忽略不完整行 */ }
    }
  });
  sock.on('error', () => {
    if (mpvSock === sock) mpvSock = null;
    setTimeout(() => mpvConnectPipe(tries - 1), 250);
  });
}
// ---------- 并行预启动（启动提速） ----------
// 实测：Electron 页面加载 ~0.48s 与 mpv 进程启动+首帧 ~0.67s 原本串行，合计 ~1.3s。
// 这里把「建画面窗口 + spawn mpv」提前到 loadFile 之后，与页面加载并行；mpv 先 --pause，
// 待渲染层 mpv:start 时再显示窗口、建立 owner 关系、补齐设置并放行播放。
// ⚠️ owner 关系（win.setParentWindow）仍只在 UI 就绪后建立，与 1.1.13 实机验证过的
//    时序一致；预启动阶段窗口隐藏、不建 owner，不触碰已经修好的窗口层级。
let preFilePath = '';        // 已预启动、等待 mpv:start 命中的文件路径
let pendingUnpause = false;  // UI 就绪早于 IPC 连上时，放行指令延后补发
const PRESTART_EXTS = ['mkv', 'avi', 'wmv', 'flv', 'rmvb', 'rm', 'ts',
  'm2ts', 'mts', 'mpg', 'mpeg', 'vob', '3gp', 'asf'];

function shouldPrestartMpv(p) {
  if (process.env.LUMINA_NO_PRESTART) return false;   // 一键回退到 1.1.15 串行启动
  if (process.env.LUMINA_FORCE_MPV) return true;
  return PRESTART_EXTS.includes(String(p || '').split('.').pop().toLowerCase());
}

function attachPrestartedMpv({ volume, rate, startAt }) {
  // 显示画面窗口 + 建立 owner 关系：时机与 1.1.13 完全相同（UI 已就绪）。
  mpvWin.showInactive();
  mpvSyncBounds();
  try { win.setParentWindow(mpvWin); } catch (e) { console.log('[mpv] setParentWindow failed:', e.message); }
  applyTopmost();
  mark('预启动命中：显示画面窗口 + setParentWindow');
  // 补齐渲染层设置（预启动时用的是兜底默认值），再放行播放
  mpvSend(['set', 'volume', String(Math.round((volume ?? 0.1) * 100))]);
  mpvSend(['set', 'speed', String(rate ?? 1)]);
  if (startAt > 0) mpvSend(['seek', String(Math.floor(startAt)), 'absolute']);
  if (mpvSock && !mpvSock.destroyed) mpvSend(['set', 'pause', 'no']);
  else pendingUnpause = true;
  preFilePath = '';
  mpvEmit({ event: 'mpv-ready' });   // 通知渲染层撤掉启动过渡态
  return { ok: true, topmost: pinnedByUser, prestarted: true };
}

function launchMpv({ filePath, volume, rate, startAt, prestart }) {
  if (!win) return { ok: false, error: '窗口未就绪' };
  if (!fs.existsSync(MPV_EXE)) return { ok: false, error: '缺少内置解码内核 vendor/mpv/mpv.exe' };
  mpvStop();
  mpvFileDir = path.dirname(filePath);
  mpvWin = new BrowserWindow({
    // owner 窗口：主窗口稍后通过 setParentWindow 成为它的 owned。
    // 它本身显示在任务栏（owned 窗口默认不显示，需要 owner 提供任务栏入口）。
    show: false, frame: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, skipTaskbar: false,
    focusable: true,
    title: '流光播放器',
    // 关键：必须透明。Chromium 的合成层会盖住窗口内的经典子窗口（mpv 渲染面），
    // 不透明窗口会显示成纯黑；透明 + 空白页让 Chromium 什么都不画，mpv 画面可见。
    transparent: true,
    backgroundColor: '#00000000',
  });
  mpvWin.setIgnoreMouseEvents(true);   // 鼠标穿透到下层主窗口，控制条照常可点
  mpvWin.loadURL('data:text/html,<html><body style="margin:0;background:transparent"></body></html>');
  // 点任务栏按钮会激活 owner，把焦点交回 UI 窗口，避免焦点停在空白画面窗口上
  mpvWin.on('focus', () => {
    if (win && !win.isDestroyed() && !win.isFocused()) { try { win.focus(); } catch { /* 忽略 */ } }
  });
  mpvSyncBounds();
  // ★ owner 关系只在 UI 就绪后建立（见 attachPrestartedMpv / 常规分支），时序与 1.1.13
  //   实机验证过的版本完全一致。预启动阶段窗口保持隐藏、不建 owner，避免层级回归。
  if (!prestart) {
    mpvWin.showInactive();
    // 架构核心：主窗口成为画面窗口的 owned window。Windows 从此保证「画面在下、UI 在上」
    // 且两者成组前置 / 隐藏，置顶、moveTop、定时重排等所有补丁都不再需要。
    try { win.setParentWindow(mpvWin); } catch (e) { console.log('[mpv] setParentWindow failed:', e.message); }
    applyTopmost();   // 只在用户主动点图钉时置顶，默认保持普通层级
  }
  mark(prestart ? '预启动：画面窗口已建（隐藏，未建 owner）' : 'mpvWin 就绪 + setParentWindow 完成');
  const args = [
    '--wid=' + Number(mpvWin.getNativeWindowHandle().readBigUInt64LE(0)),
    '--no-border', '--no-osc', '--no-input-default-bindings', '--input-conf=', '--osc=no',
    '--input-ipc-server=' + MPV_PIPE,
    '--keep-open=yes', '--hwdec=auto-safe', '--fullscreen=no',
    // 运行期日志落盘，打包版无控制台时也能排查黑屏等问题
    '--log-file=' + path.join(app.getPath('userData'), 'mpv-run.log'),
    '--volume=' + Math.round((volume ?? 0.1) * 100),
    '--speed=' + (rate ?? 1),
    '--start=' + Math.max(0, startAt ?? 0),
    ...(prestart ? ['--pause=yes'] : []),   // 预热期间不播放：不出声、不错过片头
    filePath,
  ];
  mark(prestart ? '预启动 spawn mpv（带 --pause）' : 'spawn mpv 前');
  mpvProc = spawn(MPV_EXE, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  mark('spawn mpv 后');
  let mpvErrTail = '';
  mpvProc.on('error', (e) => { mpvErrTail = e.message; console.log('[mpv] spawn error:', e.message); });
  mpvProc.stderr && mpvProc.stderr.on('data', (d) => {
    const s = String(d).trim();
    if (s) {
      mpvErrTail = (mpvErrTail + '\n' + s).split('\n').slice(-4).join('\n');
      console.log('[mpv]', s.split('\n').slice(-3).join(' | '));
    }
  });
  mpvProc.on('close', (code) => {
    // 预启动的 mpv 若提前退出（坏文件 / 不支持的格式），不能让 UI 就绪后的 mpv:start
    // 误命中一个已死进程（否则会显示在空白画面上且永久暂停）；清掉标记走重新起播。
    preFilePath = '';
    const reason = (mpvErrTail || '').split('\n').filter(Boolean).pop() || '';
    // 落盘最近一次 mpv 退出日志，便于排查打包版无法看控制台的问题
    try {
      fs.writeFileSync(
        path.join(app.getPath('userData'), 'mpv-last-error.log'),
        `[${new Date().toLocaleString()}] mpv 退出 code=${code}\n${mpvErrTail || '(无 stderr 输出)'}\n`
      );
    } catch { /* 忽略写入失败 */ }
    mpvEmit({ event: 'mpv-exit', reason, code });
  });
  mpvConnectPipe(20);
  preFilePath = prestart ? filePath : '';
  return { ok: true, topmost: pinnedByUser, prestarted: !!prestart };
}

ipcMain.handle('mpv:start', (_e, opts) => {
  mark('收到 mpv:start（渲染层 boot→openFiles→enterMpv 完成）');
  const { filePath, volume, rate, startAt } = opts;
  // 命中预启动：不重新 spawn，只补齐显示 / owner / 设置并放行播放
  if (preFilePath && preFilePath === filePath && mpvProc && mpvWin && !mpvWin.isDestroyed()) {
    return attachPrestartedMpv({ volume, rate, startAt });
  }
  // 路径不一致（或预启动失败）时，launchMpv 开头的 mpvStop 会清掉残留，走原流程
  return launchMpv({ filePath, volume, rate, startAt, prestart: false });
});
ipcMain.handle('mpv:command', (_e, cmd) => { mpvSend(cmd); return true; });
ipcMain.handle('mpv:stop', () => { mpvStop(); return true; });
ipcMain.handle('mpv:screenshot', () => {
  if (!mpvProc) return { ok: false };
  try {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const file = path.join(mpvFileDir, 'shot-' + stamp + '.png');
    mpvSend(['screenshot-to-file', file, 'video']);
    return { ok: true, path: file };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// 截图：渲染层用 canvas 截，主进程负责落盘
ipcMain.handle('shot:save', async (_e, { dataUrl, dir, name }) => {
  try {
    const base64 = String(dataUrl).split(',')[1] || '';
    const buf = Buffer.from(base64, 'base64');
    const outDir = dir && dir.trim() ? dir : path.join(app.getPath('pictures'), '流光截图');
    fs.mkdirSync(outDir, { recursive: true });
    let file = path.join(outDir, name || `shot-${Date.now()}.png`);
    let i = 1;
    while (fs.existsSync(file)) {
      file = path.join(outDir, path.parse(name || 'shot.png').name + `-${i++}.png`);
    }
    fs.writeFileSync(file, buf);
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

// 兜底截图：canvas 被跨域污染时，直接抓窗口
ipcMain.handle('shot:capture-window', async (_e, { dir, name }) => {
  try {
    if (!win) return { ok: false };
    const img = await win.webContents.capturePage();
    const outDir = dir && dir.trim() ? dir : path.join(app.getPath('pictures'), '流光截图');
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, name || `shot-${Date.now()}.png`);
    fs.writeFileSync(file, img.toPNG());
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  forceMpv: !!process.env.LUMINA_FORCE_MPV,   // 调试：强制走 mpv 内核
  platform: process.platform,
  pictures: app.getPath('pictures'),
  videos: app.getPath('videos'),
}));

// ---------- 生命周期 ----------
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

app.whenReady().then(() => {
  mark('app.whenReady');
  createWindow();
  app.on('browser-window-created', (_e, w) => { w.removeMenu && w.removeMenu(); });
});
