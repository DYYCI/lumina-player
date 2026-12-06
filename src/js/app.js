/* ============================================================
   app.js — 界面接线：控制条 / 菜单 / 队列 / 设置面板 / 快捷键
   ============================================================ */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const S = () => window.Settings;
  let isMpv = false;          // 是否处于 mpv 解码内核模式
  let mpvApi = null;          // mpv 模式下替代 Player 的控制适配器
  let mpvState = { time: 0, dur: 0, paused: false, rate: 1, eof: false };
  let mpvTriedSrc = '';       // mpv 已尝试过且失败的片源，避免退出后无限重试
  const P = () => isMpv ? mpvApi : window.Player;

  const app = $('app');
  const stage = $('stage');
  const video = $('video');
  const controls = $('controls');
  const emptyEl = $('empty');
  const centerPlay = $('centerPlay');
  const progress = $('progress');
  const pPlayed = $('pPlayed');
  const pBuffer = $('pBuffer');
  const pKnob = $('pKnob');
  const pTip = $('pTip');
  const seekFlash = $('seekFlash');
  const menu = $('menu');
  const queueEl = $('queue');
  const queueList = $('queueList');
  const settingsEl = $('settings');
  const toastEl = $('toast');
  const resumeTip = $('resumeTip');
  const bootSplash = $('bootSplash');
  const bootFileEl = $('bootFile');

  /* ---------------- 启动过渡态 ----------------
     主进程把「双击打开的文件」随页面 query 同步传进来。这里在脚本顶层
     （早于 DOMContentLoaded、早于首次绘制）就把界面切成「正在打开」，
     保证窗口一出现既不是空状态引导，也不是 mpv 模式下透出桌面的透明区。 */
  let STARTUP_PATHS = [];
  let STARTUP_NAME = '';
  try {
    const q = new URLSearchParams(location.search);
    const raw = q.get('startup');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) STARTUP_PATHS = arr.filter((p) => typeof p === 'string' && p);
    }
    STARTUP_NAME = q.get('startupName') || '';
  } catch { /* query 损坏时退化为普通启动 */ }
  const hasStartup = STARTUP_PATHS.length > 0;

  function hideBootSplash() {
    if (!bootSplash || bootSplash.hidden) return;
    bootSplash.classList.add('fade');
    setTimeout(() => { bootSplash.hidden = true; }, 300);
  }
  if (hasStartup) {
    emptyEl.classList.add('hide');
    if (bootFileEl) bootFileEl.textContent = STARTUP_NAME || '本地视频';
    if (bootSplash) {
      bootSplash.hidden = false;
      bootSplash.classList.remove('fade');
      setTimeout(hideBootSplash, 5000);   // 兜底：异常时不让启动态永久挡住画面
    }
  }

  /* ---------------- 队列 ---------------- */
  let queue = [];
  let qIndex = -1;
  let loopMode = 'all';           // one | all | list | shuffle
  const LOOP_LABEL = { one: '单集循环', all: '列表循环', list: '顺序播放', shuffle: '随机播放' };

  let dragging = false;
  let pinned = false;         // 标题栏图钉：总在最前（mpv 模式下会自动开启）
  let hideTimer = 0;
  let menuOpenFor = null;
  let qualityLevels = [];
  let currentLevel = -1;
  let outroDone = false;
  let subFile = '';

  /* ---------------- 跨内核（html5 / mpv）统一状态 ----------------
     mpv 解码时 <video> 没有片源，duration / currentTime / ended 全是空的，
     进度条与播放按钮若直接读 video 就会「点了没反应」。
     这里统一取时长、跳转、结束态，两种内核走同一套逻辑。 */
  function curDuration() {
    return isMpv ? (mpvState.dur || 0) : video.duration;
  }
  function isEnded() {
    return isMpv ? !!mpvState.eof : !!video.ended;
  }
  function seekTo(t) {
    const d = curDuration();
    if (!isFinite(d) || d <= 0) return;
    const target = Math.max(0, Math.min(t, d - 0.15));
    if (isMpv) {
      P().seek(target);
      mpvState.time = target;              // 立即刷新，免得 1s 轮询把进度弹回去
      if (mpvState.eof) { mpvState.eof = false; P().play(); }
      paintProgress(target, d, d);
    } else {
      P().seek(target);
      if (video.ended) { try { video.play(); } catch { /* 忽略 */ } }
    }
  }
  function restartPlayback() {
    if (isMpv) {
      mpvState.eof = false;
      mpvState.time = 0;
      if (mpvApi && mpvApi.restart) mpvApi.restart();
      else { P().seek(0); P().play(); }
      paintProgress(0, mpvState.dur || 0, mpvState.dur || 0);
    } else {
      try { video.currentTime = 0; } catch { /* 忽略 */ }
      P().play();
    }
    paintPlayState();
  }
  function togglePlay() {
    if (isEnded()) { restartPlayback(); return; }
    P().toggle();
  }

  /* ---------------- 小工具 ---------------- */
  function paintVerBadge() {
    const el = $('verBadge');
    if (!el) return;
    el.textContent = (window.__appVersion ? 'v' + window.__appVersion : '') + (isMpv ? ' · mpv' : '');
  }
  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    t = Math.floor(t);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  let toastTimer = 0;
  function toast(msg, ms, action) {
    // 清掉上一次的动作按钮
    const oldBtn = toastEl.querySelector('.toast-btn');
    if (oldBtn) oldBtn.remove();
    toastEl.textContent = msg;
    if (action) {
      const b = document.createElement('button');
      b.className = 'toast-btn';
      b.textContent = action.label;
      b.addEventListener('click', () => {
        clearTimeout(toastTimer);
        toastEl.classList.remove('show');
        action.fn();
      });
      toastEl.appendChild(b);
    }
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms || 2200);
  }

  function setIcon(btn, id) {
    const use = btn.querySelector('use');
    if (use) use.setAttribute('href', '#' + id);
  }

  /* ---------------- 菜单系统 ---------------- */
  function closeMenu() {
    menu.hidden = true;
    menu.innerHTML = '';
    menuOpenFor = null;
  }

  function showMenu(anchor, items) {
    if (menuOpenFor === anchor && !menu.hidden) { closeMenu(); return; }
    menu.innerHTML = '';
    items.forEach((it) => {
      if (it.sep) {
        const sep = document.createElement('div');
        sep.className = 'menu-sep';
        menu.appendChild(sep);
        return;
      }
      if (it.head) {
        const h = document.createElement('div');
        h.className = 'menu-label';
        h.textContent = it.head;
        menu.appendChild(h);
        return;
      }
      const b = document.createElement('button');
      b.className = 'menu-item' + (it.on ? ' on' : '');
      b.innerHTML = `<span>${it.label}</span><svg class="tick"><use href="#i-check"/></svg>`;
      b.addEventListener('click', () => {
        closeMenu();
        it.action && it.action();
      });
      menu.appendChild(b);
    });

    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    let left = r.left + r.width / 2 - mr.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - mr.width - 8));
    let top = r.top - mr.height - 10;
    if (top < 50) top = r.bottom + 10;
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    menuOpenFor = anchor;
  }

  document.addEventListener('mousedown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !menuOpenFor?.contains(e.target)) closeMenu();
  });

  /* ---------------- 控件显示/隐藏 ---------------- */
  function pokeUI() {
    stage.classList.add('ui-active');
    clearTimeout(hideTimer);
    const hide = () => {
      if (ffActive) return; // 长按快进期间控制条保持可见
      if (video.paused || dragging || !menu.hidden || settingsEl.classList.contains('open') || queueEl.classList.contains('open')) return;
      if (isTyping()) return; // 在音量/数值框里输入时不隐藏控制条
      stage.classList.remove('ui-active');
    };
    if (S().get('autoHide')) hideTimer = setTimeout(hide, S().get('hideDelay'));
  }

  stage.addEventListener('mousemove', pokeUI);
  stage.addEventListener('mouseleave', () => {
    if (!video.paused && !dragging && menu.hidden && !isTyping()) stage.classList.remove('ui-active');
  });
  controls.addEventListener('mouseenter', () => { stage.classList.add('ui-active'); clearTimeout(hideTimer); });
  controls.addEventListener('mouseleave', pokeUI);

  /* ---------------- 进度条 ---------------- */
  function ratioFromEvent(e) {
    const r = progress.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  }

  function paintProgress(cur, dur, buf) {
    const pct = dur > 0 ? (cur / dur) * 100 : 0;
    pPlayed.style.width = pct + '%';
    pKnob.style.left = pct + '%';
    if (S().get('showBuffer') && isFinite(buf) && dur > 0) {
      pBuffer.style.width = Math.min(100, (buf / dur) * 100) + '%';
    } else {
      pBuffer.style.width = '0%';
    }
    $('tCur').textContent = fmt(cur);
    $('tDur').textContent = fmt(dur);
  }

  progress.addEventListener('mousemove', (e) => {
    const r = progress.getBoundingClientRect();
    const ratio = ratioFromEvent(e);
    pTip.style.left = (ratio * r.width) + 'px';
    pTip.firstChild.textContent = fmt(ratio * (curDuration() || 0));
  });

  progress.addEventListener('pointerdown', (e) => {
    const d = curDuration();
    if (!isFinite(d) || d <= 0) return;
    dragging = true;
    progress.classList.add('dragging');
    progress.setPointerCapture(e.pointerId);
    seekTo(ratioFromEvent(e) * d);
    pokeUI();
  });
  progress.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const d = curDuration();
    if (!isFinite(d) || d <= 0) return;
    seekTo(ratioFromEvent(e) * d);
  });
  progress.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    progress.classList.remove('dragging');
    try { progress.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  });

  /* ---------------- 音量 ---------------- */
  const volSlider = $('volSlider');
  const volFill = $('volFill');
  const volDot = $('volDot');
  const volNum = $('volNum');
  let volDrag = false;

  function paintVolume() {
    const v = video.muted ? 0 : video.volume;
    const pct = Math.round(v * 100);
    volFill.style.height = pct + '%';
    volDot.style.bottom = pct + '%';
    // 正在输入时不要覆盖用户敲的字符
    if (document.activeElement !== volNum) volNum.value = pct;
    const btn = $('btnMute');
    if (video.muted || v === 0) setIcon(btn, 'i-mute');
    else if (v < 0.5) setIcon(btn, 'i-vol-low');
    else setIcon(btn, 'i-vol');
    btn.classList.toggle('on', video.muted || v === 0);
  }

  // 音量数字直接输入：回车 / 失焦生效，Esc 还原
  volNum.addEventListener('change', () => {
    let n = parseInt(String(volNum.value), 10);
    if (!Number.isFinite(n)) { paintVolume(); return; }
    n = Math.max(0, Math.min(100, n));
    if (video.muted && n > 0) P().setMuted(false);
    P().setVolume(n / 100);
    volNum.value = n;
  });
  volNum.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') volNum.blur();
    else if (e.key === 'Escape') { paintVolume(); volNum.blur(); }
  });

  function volFromEvent(e) {
    const r = volSlider.getBoundingClientRect();
    return Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
  }

  volSlider.addEventListener('pointerdown', (e) => {
    volDrag = true;
    volSlider.setPointerCapture(e.pointerId);
    P().setVolume(volFromEvent(e));
  });
  volSlider.addEventListener('pointermove', (e) => { if (volDrag) P().setVolume(volFromEvent(e)); });
  volSlider.addEventListener('pointerup', (e) => {
    volDrag = false;
    try { volSlider.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  });

  $('btnMute').addEventListener('click', () => {
    P().setMuted(!video.muted);
    if (!video.muted && video.volume === 0) P().setVolume(0.6);
  });

  // 滚轮调音量
  stage.addEventListener('wheel', (e) => {
    if (!S().get('wheelVolume')) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.05 : 0.05;
    P().setVolume((video.muted ? 0 : video.volume) + delta);
    if (video.muted) P().setMuted(false);
    toast('音量 ' + Math.round(video.volume * 100) + '%', 800);
  }, { passive: false });

  /* ---------------- 播放/暂停 ---------------- */
  function paintPlayState() {
    const playing = isMpv ? (!mpvState.paused && !mpvState.eof) : (!video.paused && !video.ended);
    setIcon($('btnPlay'), playing ? 'i-pause' : 'i-play');
    centerPlay.hidden = playing || !P().current();
    stage.classList.toggle('paused-idle', !playing && !!P().current());
    if (!playing) stage.classList.add('ui-active');
  }

  $('btnPlay').addEventListener('click', togglePlay);
  centerPlay.addEventListener('click', togglePlay);

  stage.addEventListener('click', (e) => {
    if (ffConsumeClick()) return; // 长按快进结束后的误触点击，不再触发暂停
    if (e.target.closest('.controls') || e.target.closest('.empty') || e.target.closest('.settings') ||
        e.target.closest('.queue') || e.target.closest('.resume-tip') || e.target.closest('.center-play')) return;
    if (!P().current()) return;
    if (!S().get('clickPause')) return;
    togglePlay();
  });

  stage.addEventListener('dblclick', async (e) => {
    if (ffConsumeClick()) return; // 长按快进不应被当成双击全屏
    if (e.target.closest('.controls') || e.target.closest('.empty')) return;
    if (!S().get('dblclickFull') || !P().current()) return;
    await P().toggleFullscreen();
    paintFull();
  });

  // 鼠标右键退出全屏：全屏时在画面区右击即还原（Esc 之外的第二个退出手势）。
  // 用 contextmenu 而不是 mousedown + button===2，原因有三：
  //   1) preventDefault() 能干净抑制 Chromium 自带的右键菜单；
  //   2) 右键不触发 click（只触发未监听的 auxclick），不会误触「单击暂停」；
  //   3) 长按快进的 pointerdown 只收 e.button===0，右键不会误触 3 倍速。
  // 退出必须走 toggleFullscreen(false)：它同时改渲染层 .fs、主进程窗口全屏状态，
  // 并触发 leave-full-screen 让 mpv 画面窗口恢复 42px 标题栏偏移；直接删 class
  // 会让窗口仍处全屏、画面窗口边界错位。
  // 输入类元素 / 面板内的右键保留原生行为（复制粘贴、选中），否则全屏下改
  // 音量、倍速数值框时右键会莫名其妙退出全屏。
  // 开关关闭时直接 return（在 preventDefault 之前）：与「双击全屏」关闭时一样，
  // 对右键零干预，Chromium 原生菜单照常弹出。
  const FS_RIGHT_KEEP = 'input,textarea,select,[contenteditable],.menu,.settings,.queue,.modal,.resume-tip';
  stage.addEventListener('contextmenu', (e) => {
    if (!app.classList.contains('fs')) return;   // 非全屏完全不干预，保持原有右键行为
    if (!S().get('rightclickExitFull')) return;  // 设置开关：与 dblclickFull 同构
    if (e.target.closest && e.target.closest(FS_RIGHT_KEEP)) return;
    e.preventDefault();
    P().toggleFullscreen(false).then(paintFull);
  });

  /* ---------------- 倍速 ---------------- */
  const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  $('btnRate').addEventListener('click', (e) => {
    const cur = video.playbackRate;
    const items = RATES.map((r) => ({
      label: r === 1 ? '1.0x（正常）' : r + 'x',
      on: Math.abs(cur - r) < 0.01,
      action: () => { P().setRate(r); paintRate(); toast('播放速度 ' + r + 'x', 1000); },
    }));
    showMenu(e.currentTarget, items);
  });
  /** 倍速文本：整数保留一位（3.0x），小数去掉多余尾零（2.5x / 1.35x） */
  function fmtRate(r) {
    const n = Number(r) || 1;
    if (Number.isInteger(n)) return n.toFixed(1) + 'x';
    let s = n.toFixed(2).replace(/0+$/, '');
    if (s.endsWith('.')) s += '0';
    return s + 'x';
  }
  function paintRate() { $('btnRate').textContent = fmtRate(isMpv ? mpvState.rate : video.playbackRate); }

  /* ---------------- 长按快进（→ 键 / 鼠标左键） ----------------
     按住超过 longPressDelay 毫秒 → 临时切到 longPressRate 倍速；
     松手恢复进入前的倍速。短按不触发长按，→ 键仍是快进 5 秒。 */
  const fastHud = $('fastHud');
  const fhRate = $('fhRate');
  const fhTip = $('fhTip');
  let ffActive = false;       // 是否正在临时加速
  let ffSource = null;        // 'mouse' | 'key'
  let ffPressSource = null;   // 当前判定计时器属于哪个输入源
  let ffTimer = 0;
  let ffRestore = 1;          // 进入长按前的倍速
  let ffEndTime = 0;          // 长按结束时刻，用于吞掉紧随的 click / dblclick
  let ffKeyPending = false;   // → 键已按下，等待判定短按 / 长按

  function ffEnabled() {
    return !!S().get('longPressFF') && !!P().current() && !isTyping() && !S().isRecording();
  }
  function ffConsumeClick() {
    if (ffActive) return true;
    if (ffEndTime && Date.now() - ffEndTime < 320) return true;
    return false;
  }
  function ffBegin(source) {
    if (ffActive || ffTimer || !ffEnabled()) return;
    ffPressSource = source;
    const delay = Math.max(100, Number(S().get('longPressDelay')) || 400);
    ffTimer = setTimeout(() => {
      ffTimer = 0;
      ffPressSource = null;
      if (!ffEnabled()) return;
      ffStart(source);
    }, delay);
  }
  function ffStart(source) {
    if (ffActive) return;
    ffActive = true;
    ffSource = source;
    ffRestore = video.playbackRate || Number(S().get('defaultRate')) || 1;
    const r = Math.max(0.1, Number(S().get('longPressRate')) || 3);
    if (video.paused) P().play();           // 暂停时按住也直接快进
    // 渐进提速：先到 2x 过渡一拍再上目标倍速，避免 1→3 突变造成的音频管线卡顿
    P().setRate(Math.min(2, r));
    setTimeout(() => { if (ffActive) P().setRate(r); }, 120);
    paintRate();
    fhRate.textContent = fmtRate(r);
    fhTip.textContent = source === 'key' ? '快进中 · 松开 → 恢复' : '快进中 · 松开左键恢复';
    fastHud.hidden = false;
    stage.classList.add('ff-active', 'ui-active');
    clearTimeout(hideTimer);
  }
  /** silent=true 用于失焦、换片这类被动中断（不产生点击抑制） */
  function ffStop(silent) {
    if (!ffActive) return;
    ffActive = false;
    ffSource = null;
    P().setRate(ffRestore);
    paintRate();
    fastHud.hidden = true;
    stage.classList.remove('ff-active');
    if (!silent) { ffEndTime = Date.now(); pokeUI(); }
  }
  /** 松手/松键：返回 true 表示这是一次长按，调用方不要再执行短按动作 */
  function ffEnd(source) {
    if (ffPressSource === source) {
      clearTimeout(ffTimer);
      ffTimer = 0;
      ffPressSource = null;
    }
    if (ffActive) { if (ffSource === source) ffStop(false); return true; }
    return false;
  }
  function ffCancel() {
    clearTimeout(ffTimer);
    ffTimer = 0;
    ffPressSource = null;
    ffKeyPending = false;
    ffStop(true);
  }
  function ffApplyRate(r) {
    P().setRate(r);
    paintRate();
    fhRate.textContent = fmtRate(r);
  }

  /* ---------------- mpv 解码内核（编码不支持时自动切换） ----------------
     Chromium 解不了的编码（H.265/RMVB 等）交给内嵌 mpv：
     mpv 子窗口垫在主窗口下面，画面区背景透明处即见 mpv 画面，
     控制条/快捷键/长按快进全部照常工作（经 mpvApi 路由）。 */
  function makeMpvApi(item) {
    const c = (cmd) => window.native.mpvCommand(cmd);
    return {
      current: () => item,
      hasHls: () => false,
      play: () => c(['set', 'pause', 'no']),
      pause: () => c(['set', 'pause', 'yes']),
      toggle: () => c(['cycle', 'pause']),
      seek: (t) => c(['seek', t, 'absolute']),
      seekBy: (d) => c(['seek', d, 'relative']),
      // 播放到结尾后 mpv 停在 eof，必须先回到 0 再解除暂停才能重播
      restart: () => {
        c(['seek', 0, 'absolute']);
        c(['set', 'pause', 'no']);
        mpvState.eof = false;
        mpvState.time = 0;
      },
      // 注意：此 mpv 版本的 IPC set 命令只接受字符串值，数字会被判 invalid parameter
      setRate: (r) => { mpvState.rate = r; c(['set', 'speed', String(r)]); },
      // 同步回 video 状态：mpv 模式下键盘调音量等逻辑以 video.volume 为准，不同步会卡在旧值
      setVolume: (v) => {
        const vol = Math.min(1, Math.max(0, v));
        try { video.volume = vol; video.muted = false; } catch { /* 忽略 */ }
        c(['set', 'volume', String(Math.round(vol * 100))]);
        if (vol > 0) c(['set', 'mute', 'no']);
      },
      setMuted: (m) => { try { video.muted = m; } catch { /* 忽略 */ } c(['set', 'mute', m ? 'yes' : 'no']); },
      setQuality: () => {},
      togglePip: () => toast('mpv 内核暂不支持画中画', 1800),
      toggleFullscreen: (f) => window.Player.toggleFullscreen(f),
      loadSubtitleFile: (p) => c(['sub-add', p, 'select']),
      clearSubtitle: () => c(['set', 'sub', 'no']),
      screenshot: () => window.native.mpvScreenshot(),
      getResume: (k) => window.Player.getResume(k),
      setResume: (k, t) => window.Player.setResume(k, t),
      // 事件订阅在 init 时已绑到 Player 上，mpv 模式不重复
      on: () => {},
    };
  }

  async function enterMpv(item) {
    if (isMpv) return;
    if (!window.native || !window.native.mpvStart) { toast('当前环境不支持 mpv 内核', 4000); return; }
    const r = await window.native.mpvStart({
      filePath: item.path,
      volume: (video.muted ? 0 : video.volume),
      rate: Number(S().get('defaultRate')) || 1,
      startAt: Math.floor(video.currentTime || 0),
    });
    if (!r || !r.ok) { toast('mpv 内核启动失败：' + ((r && r.error) || '未知原因'), 6000); return; }
    isMpv = true;
    paintVerBadge();
    mpvTriedSrc = item.src;          // 记录 mpv 试过的片源，失败退出后不再反复重试
    mpvState = { time: 0, dur: 0, paused: false, rate: Number(S().get('defaultRate')) || 1, eof: false };
    mpvApi = makeMpvApi(item);
    app.classList.add('mpv-mode');
    document.documentElement.classList.add('mpv-bg');   // html 画布必须透明，否则挡住 mpv 画面
    document.body.classList.add('mpv-bg');
    // 同步主进程返回的图钉状态（默认不置顶，owner 组保证画面随窗口一起前置）
    pinned = !!(r && r.topmost);
    $('tbPin').classList.toggle('on', pinned);
    toast('已切换 mpv 解码内核（支持 H.265/RMVB 等）', 3200);
    paintPlayState();
  }

  function exitMpv() {
    if (!isMpv) return;
    isMpv = false;
    paintVerBadge();
    mpvApi = null;
    window.native.mpvStop();
    app.classList.remove('mpv-mode');
    document.documentElement.classList.remove('mpv-bg');
    document.body.classList.remove('mpv-bg');
    $('spinner').hidden = true;
    try { video.pause(); } catch { /* 忽略 */ }   // 停掉残留的加载循环，防止转圈复活
    pinned = false;
    $('tbPin').classList.remove('on');
  }

  // mpv 状态事件 → 驱动 UI
  if (window.native && window.native.onMpvEvent) window.native.onMpvEvent((ev) => {
    // 并行预启动命中：画面窗口已显示、owner 已建立、mpv 已放行且首帧已渲染 → 撤启动态。
    if (ev.event === 'mpv-ready') hideBootSplash();
    // 只在 mpv 真正开始播放（time-pos 向前推进）后撤启动态。
    // file-loaded / duration / playback-restart 都早于首帧，用它们会提前撤掉
    // 覆盖层，重新露出 mpv 模式下的透明窗口（透出桌面）。
    // 判断不依赖 isMpv：enterMpv 是 async，事件可能早于标志位到达。
    if (ev.event === 'property-change' && ev.name === 'time-pos' && Number(ev.data) > 0.2) hideBootSplash();
    if (!isMpv) return;
    if (ev.event === 'property-change') {
      if (ev.name === 'time-pos') {
        mpvState.time = Number(ev.data) || 0;
        // 重播后时间回到片头，清掉粘滞的结束态
        if (mpvState.eof && mpvState.time < Math.max(1, (mpvState.dur || 0) - 1)) mpvState.eof = false;
      }
      else if (ev.name === 'duration') mpvState.dur = Number(ev.data) || 0;
      else if (ev.name === 'pause') { mpvState.paused = !!ev.data; paintPlayState(); }
      else if (ev.name === 'speed') { mpvState.rate = Number(ev.data) || 1; paintRate(); }
      else if (ev.name === 'eof-reached' && ev.data) { mpvState.eof = true; handleEnded(); }
    } else if (ev.event === 'mpv-exit') {
      exitMpv();
      const cur = queue[qIndex];
      // 优酷/爱奇艺等客户端下载的 .ts/.kux 是加密格式，任何通用内核都解不了
      const likelyEncrypted = cur && cur.path && /\.(ts|kux|m2ts)$/i.test(cur.path);
      toast('mpv 内核也无法播放此文件' + (ev.reason ? '：' + ev.reason : '')
        + (likelyEncrypted ? ' —— 客户端下载的这类视频多为加密格式，只能在对应客户端观看' : ''), 12000);
    }
  });
  // 低频兜底：进度条与断点记忆
  let mpvResTick = 0;
  setInterval(() => {
    if (!isMpv || dragging) return;
    paintProgress(mpvState.time, mpvState.dur || 0, mpvState.dur || 0);
    const item = mpvApi && mpvApi.current();
    if (item && item.src && mpvState.time > 0 && (++mpvResTick) % 6 === 0) {
      window.Player.setResume(item.src, mpvState.time);
    }
  }, 1000);

  // 鼠标左键：只在画面区域按下才计入，控制条 / 面板 / 按钮一律排除
  const FF_EXCLUDE = '.controls,.empty,.settings,.queue,.resume-tip,.center-play,.menu,.modal,.toast,.dropzone,.fast-hud,button,input,select,textarea';
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    if (e.target.closest && e.target.closest(FF_EXCLUDE)) return;
    if (!ffEnabled()) return;
    // 捕获指针，保证松手时的 click 落回 stage，便于统一抑制
    try { stage.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    ffBegin('mouse');
  });
  window.addEventListener('pointerup', (e) => {
    if (e.button !== 0) return;
    try { stage.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    ffEnd('mouse');
  });
  window.addEventListener('pointercancel', ffCancel);
  window.addEventListener('blur', ffCancel);
  document.addEventListener('visibilitychange', () => { if (document.hidden) ffCancel(); });

  // 长按过程中改倍速设置，立即套用
  S().onChange((k) => {
    if (k !== 'longPressRate' || !ffActive) return;
    ffApplyRate(Math.max(0.1, Number(S().get('longPressRate')) || 3));
  });

  /* ---------------- 清晰度 ---------------- */
  $('btnQuality').addEventListener('click', (e) => {
    if (!qualityLevels.length) { toast('当前片源只有一个清晰度'); return; }
    const items = qualityLevels.map((lv) => ({
      label: lv.label,
      on: currentLevel === lv.index,
      action: () => {
        P().setQuality(lv.index);
        currentLevel = lv.index;
        $('btnQuality').textContent = lv.label;
        toast('清晰度切换为 ' + lv.label, 1200);
      },
    }));
    showMenu(e.currentTarget, items);
  });

  /* ---------------- 字幕菜单 ---------------- */
  $('btnSub').addEventListener('click', (e) => {
    const size = S().get('subSize');
    showMenu(e.currentTarget, [
      { head: '字幕' },
      { label: '关闭字幕', on: !subFile, action: () => { P().clearSubtitle(); subFile = ''; paintSubBtn(); } },
      { label: '载入字幕文件…', action: loadSubtitleDialog },
      { label: '同目录自动匹配', action: autoMatchSubtitle },
      { sep: true },
      { label: '字号 更大', action: () => { S().set('subSize', Math.min(200, size + 10)); S().applySubtitleStyle(); toast('字幕字号 ' + S().get('subSize') + '%', 900); } },
      { label: '字号 更小', action: () => { S().set('subSize', Math.max(60, size - 10)); S().applySubtitleStyle(); toast('字幕字号 ' + S().get('subSize') + '%', 900); } },
      { label: '延迟 +0.5 秒', action: () => { S().set('subDelay', +(S().get('subDelay') + 0.5).toFixed(1)); toast('字幕延迟 ' + S().get('subDelay') + 's', 900); } },
      { label: '延迟 −0.5 秒', action: () => { S().set('subDelay', +(S().get('subDelay') - 0.5).toFixed(1)); toast('字幕延迟 ' + S().get('subDelay') + 's', 900); } },
      { sep: true },
      { label: '字幕样式设置…', action: () => openSettings('subtitle') },
    ]);
  });

  function paintSubBtn() {
    $('btnSub').classList.toggle('on', !!subFile);
    const box = $('subFile');
    if (box) {
      box.textContent = subFile ? subFile.split(/[\\/]/).pop() : '未载入字幕';
      box.classList.toggle('has', !!subFile);
    }
  }

  async function loadSubtitleDialog() {
    if (!window.native) { toast('仅桌面版支持载入字幕'); return; }
    const p = await window.native.openSubtitle();
    if (!p) return;
    if (/\.(ass|ssa)$/i.test(p)) { toast('暂不支持 ASS/SSA 字幕，请转成 SRT 或 VTT'); return; }
    const ok = await P().loadSubtitleFile(p);
    subFile = ok ? p : '';
    paintSubBtn();
    toast(ok ? '字幕已载入' : '字幕解析失败');
  }

  async function autoMatchSubtitle() {
    const cur = P().current();
    if (!cur || !cur.path) { toast('仅本地文件支持自动匹配'); return; }
    const dir = cur.path.replace(/[\\/][^\\/]+$/, '');
    const base = cur.path.replace(/\.[^.]+$/, '').split(/[\\/]/).pop().toLowerCase();
    try {
      const files = await window.native.filesInFolder(dir);
      void files;
      // 用与视频同名的 srt/vtt
      for (const ext of ['.srt', '.vtt', '.zh.srt', '.chs.srt', '.zh-CN.srt']) {
        const candidate = window.native.toUrl(`${dir}\\${base}${ext}`);
        const url = await candidate;
        try {
          const res = await fetch(url);
          if (res.ok) {
            const ok = await P().loadSubtitleFile(`${dir}\\${base}${ext}`);
            if (ok) { subFile = `${dir}\\${base}${ext}`; paintSubBtn(); toast('已匹配同名字幕'); return; }
          }
        } catch { /* 继续尝试 */ }
      }
      toast('没找到同名字幕文件');
    } catch { toast('匹配失败'); }
  }

  /* ---------------- 画面菜单 ---------------- */
  $('btnScreen').addEventListener('click', (e) => {
    const d = S().data();
    showMenu(e.currentTarget, [
      { head: '画面比例' },
      { label: '适应窗口', on: d.aspect === 'contain', action: () => setAspect('contain') },
      { label: '填充（裁切）', on: d.aspect === 'cover', action: () => setAspect('cover') },
      { label: '拉伸铺满', on: d.aspect === 'fill', action: () => setAspect('fill') },
      { label: '16:9', on: d.aspect === '16:9', action: () => setAspect('16:9') },
      { label: '4:3', on: d.aspect === '4:3', action: () => setAspect('4:3') },
      { sep: true },
      { head: '方向' },
      { label: '旋转 90°', action: () => setRotate(((parseInt(d.rotate, 10) || 0) + 90) % 360) },
      { label: '水平镜像', on: !!d.mirror, action: () => { S().set('mirror', !d.mirror); S().applyPicture(); syncSeg('mirror'); } },
      { sep: true },
      { label: '画面调节…', action: () => openSettings('picture') },
    ]);
  });

  function setAspect(v) {
    S().set('aspect', v);
    S().applyPicture();
    syncSeg('aspect');
    document.querySelectorAll('[data-seg="aspect"] button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  }
  function setRotate(v) {
    S().set('rotate', String(v));
    S().applyPicture();
    document.querySelectorAll('[data-seg="rotate"] button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
    toast('旋转 ' + v + '°', 900);
  }
  function syncSeg(k) {
    document.querySelectorAll(`[data-seg="${k}"] button`).forEach((b) => b.classList.toggle('on', b.dataset.v === String(S().data()[k])));
  }

  /* ---------------- 循环模式 ---------------- */
  $('btnLoop').addEventListener('click', (e) => {
    const modes = ['one', 'all', 'list', 'shuffle'];
    showMenu(e.currentTarget, modes.map((m) => ({
      label: LOOP_LABEL[m],
      on: loopMode === m,
      action: () => {
        loopMode = m;
        $('btnLoop').classList.toggle('on', m !== 'list');
        $('btnLoop').title = '循环模式：' + LOOP_LABEL[m];
        toast(LOOP_LABEL[m], 1100);
      },
    })));
  });

  /* ---------------- 截图 / 画中画 / 全屏 ---------------- */
  $('btnShot').addEventListener('click', doShot);
  async function doShot() {
    const r = await P().screenshot();
    if (r && r.ok) {
      toast('截图已保存：' + r.file.split(/[\\/]/).pop(), 2600);
    } else {
      toast('截图失败：' + ((r && r.error) || '未知原因'));
    }
  }

  $('btnPip').addEventListener('click', async () => {
    const ok = await P().togglePip();
    if (!ok) toast('当前片源不支持画中画');
  });

  function paintFull() {
    const fs = app.classList.contains('fs');
    setIcon($('btnFull'), fs ? 'i-full-exit' : 'i-full');
  }
  $('btnFull').addEventListener('click', async () => { await P().toggleFullscreen(); paintFull(); });

  /* ---------------- 打开文件 ---------------- */
  async function openFiles(paths) {
    if (!paths || !paths.length) return;
    queue = [];
    qIndex = 0;
    for (const p of paths) {
      queue.push({
        src: await window.native.toUrl(p),
        path: p,
        title: p.split(/[\\/]/).pop(),
        kind: 'local',
      });
    }
    renderQueue();
    playIndex(0);
  }

  async function openUrl(url) {
    queue = [{ src: url, path: '', title: guessTitle(url), kind: 'net' }];
    qIndex = 0;
    renderQueue();
    playIndex(0);
  }

  function guessTitle(url) {
    try {
      const u = new URL(url);
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || u.hostname);
      return last.replace(/\.(m3u8|mp4|webm|mpd)$/i, '') || u.hostname;
    } catch { return url; }
  }

  async function playIndex(i) {
    if (i < 0 || i >= queue.length) return;
    ffCancel();                          // 换片前先退出长按，避免旧倍速覆盖新片
    exitMpv();                           // 若正处 mpv 内核模式，先退出再走普通内核
    if (window.__forceMpv) {             // 调试开关：强制走 mpv 内核验证嵌入
      qIndex = i;
      const it = queue[i];
      emptyEl.classList.add('hide');
      $('mediaTitle').textContent = it.title;
      enterMpv(it);
      renderQueue();
      return;
    }
    qIndex = i;
    const item = queue[i];
    outroDone = false;

    emptyEl.classList.add('hide');

    // Chromium 内置解码器不支持这些容器：先让它加载失败再自动切 mpv，
    // 会白白耗掉 1~2 秒。双击打开时直接进 mpv 内核。
    // （.mp4 内的 H.265 等编码不支持仍由 error → enterMpv 兜底）
    const MPV_DIRECT_EXTS = ['mkv', 'avi', 'wmv', 'flv', 'rmvb', 'rm', 'ts',
      'm2ts', 'mts', 'mpg', 'mpeg', 'vob', '3gp', 'asf'];
    const ext = (item.path || '').split('.').pop().toLowerCase();
    if (item.path && MPV_DIRECT_EXTS.includes(ext) && window.native && window.native.mpvStart) {
      $('mediaTitle').textContent = item.title;
      document.title = item.title + ' - 流光播放器';
      $('resBadge').hidden = true;
      P().setRate(Number(S().get('defaultRate')) || 1);
      paintRate();
      P().setVolume((S().get('defaultVolume') ?? 10) / 100);
      enterMpv(item);
      renderQueue();
      return;
    }

    $('mediaTitle').textContent = item.title;
    document.title = item.title + ' - 流光播放器';
    $('resBadge').hidden = true;

    P().setRate(Number(S().get('defaultRate')) || 1);
    paintRate();
    P().setVolume((S().get('defaultVolume') ?? 10) / 100);

    await P().open(item);
    renderQueue();
    setIcon($('btnPlay'), 'i-play');

    // 断点续播
    const saved = P().getResume(item.src);
    if (S().get('resume') && saved > 10) {
      pendingResume = saved;
    }
  }

  let pendingResume = 0;

  /* ---------------- 播放器事件 ---------------- */
  function wirePlayerEvents() {
    P().on('loaded', (d) => {
      hideBootSplash();          // 首帧元数据就绪，撤掉启动过渡态
      ffCancel();
      paintProgress(0, d.duration, 0);
      // 换片后重新套用默认倍速与音量（load() 会把 playbackRate 重置为 1）
      P().setRate(Number(S().get('defaultRate')) || 1);
      paintRate();
      P().setVolume((S().get('defaultVolume') ?? 10) / 100);
      const badge = $('resBadge');
      if (d.width && d.height) {
        badge.hidden = false;
        badge.textContent = `${d.width}×${d.height}`;
      }
      const skip = Number(S().get('skipIntro')) || 0;
      $('btnSkipIntro').hidden = !(skip > 0);

      if (pendingResume > 0 && pendingResume < d.duration - 10) {
        if (S().get('resumeTip')) {
          $('resumeText').textContent = '上次看到 ' + fmt(pendingResume);
          resumeTip.hidden = false;
          resumeTip.dataset.time = String(pendingResume);
          setTimeout(() => { resumeTip.hidden = true; }, 12000);
        } else {
          P().seek(pendingResume);
        }
      }
      pendingResume = 0;
      paintPlayState();
    });

    P().on('timeupdate', ({ current, duration }) => {
      if (!dragging) paintProgress(current, duration, lastBuffer);
      // 片尾跳过
      const outro = Number(S().get('skipOutro')) || 0;
      if (outro > 0 && !outroDone && duration > 0 && duration - current <= outro && duration - current > 0) {
        outroDone = true;
        handleEnded();
      }
    });

    let lastBuffer = 0;
    P().on('buffer', (t) => { lastBuffer = t; if (!dragging) paintProgress(video.currentTime, video.duration, t); });
    P().on('play', () => { paintPlayState(); pokeUI(); });
    P().on('pause', () => { paintPlayState(); stage.classList.add('ui-active'); clearTimeout(hideTimer); });
    // 缓冲圈延迟 200ms 才显示：短暂缓冲（本地 seek 通常 <200ms）不闪圈
    let spinTimer = 0;
    P().on('buffering', (on) => {
      const sp = $('spinner');
      clearTimeout(spinTimer);
      if (on) spinTimer = setTimeout(() => { sp.hidden = false; }, 200);
      else sp.hidden = true;
    });
    P().on('ratechange', paintRate);

    // 设置面板里改「默认播放速度」时，对当前播放立即生效
    S().onChange((k) => {
      if (k !== 'defaultRate' || !P().current()) return;
      const r = Number(S().get('defaultRate')) || 1;
      P().setRate(r);
      paintRate();
    });
    P().on('volumechange', paintVolume);
    P().on('ended', handleEnded);

    P().on('qualities', (levels) => {
      qualityLevels = levels || [];
      const btn = $('btnQuality');
      btn.hidden = qualityLevels.length <= 1;
      currentLevel = -1;
      btn.textContent = '自动';
    });

    P().on('qualitychange', (idx) => {
      currentLevel = idx;
      const lv = qualityLevels.find((x) => x.index === idx);
      if (lv) $('btnQuality').textContent = lv.label;
    });

    P().on('subtitle', ({ file, count }) => {
      subFile = file || '';
      paintSubBtn();
      if (count) toast('已载入 ' + count + ' 条字幕', 1600);
    });

    P().on('error', ({ message, code }) => {
      hideBootSplash();          // 加载失败也不能让启动态挡住错误提示
      const cur = P().current();
      $('spinner').hidden = true;
      // 解码不支持（4=编码不支持 / 3=解码出错）且有本地路径 → 自动切换内嵌 mpv 内核
      const canSwitch = window.native && cur && cur.path
        && cur.src !== mpvTriedSrc
        && (code === 4 || code === 3);
      if (canSwitch) {
        enterMpv(cur);
      } else {
        toast(message, 9000);
      }
      if (P().current() && P().current().path) {
        console.warn('播放失败，可尝试系统播放器：', P().current().path);
      }
    });

    P().on('fullscreen', () => paintFull());
  }

  function handleEnded() {
    if (isMpv) mpvState.eof = true;
    if (loopMode === 'one') { restartPlayback(); return; }
    if (loopMode === 'shuffle' && queue.length > 1) {
      let n = qIndex;
      while (n === qIndex) n = Math.floor(Math.random() * queue.length);
      playIndex(n);
      return;
    }
    const hasNext = qIndex + 1 < queue.length;
    if (hasNext && (S().get('autoNext') || loopMode === 'all')) { playIndex(qIndex + 1); return; }
    if (!hasNext && loopMode === 'all' && queue.length > 1) { playIndex(0); return; }
    paintPlayState();          // 结束态统一显示播放图标 + 中央按钮
    toast('播放结束', 1600);
  }

  /* ---------------- 队列渲染 ---------------- */
  function renderQueue() {
    $('queueCount').textContent = queue.length;
    queueList.innerHTML = '';
    if (!queue.length) {
      queueList.innerHTML = '<div class="queue-empty">队列是空的<br/>点击下方按钮添加视频</div>';
      return;
    }
    queue.forEach((item, i) => {
      const row = document.createElement('div');
      row.className = 'q-item' + (i === qIndex ? ' active' : '');
      row.innerHTML = `
        <span class="q-idx">${i === qIndex ? '▶' : i + 1}</span>
        <div class="q-info">
          <div class="q-name" title="${item.title.replace(/"/g, '&quot;')}">${item.title}</div>
          <div class="q-meta">${item.kind === 'net' ? '网络直链' : '本地文件'}</div>
        </div>
        <button class="q-del" title="移出队列"><svg><use href="#i-close"/></svg></button>`;
      row.addEventListener('click', (e) => {
        if (e.target.closest('.q-del')) return;
        playIndex(i);
      });
      row.querySelector('.q-del').addEventListener('click', (e) => {
        e.stopPropagation();
        queue.splice(i, 1);
        if (i < qIndex) qIndex--;
        else if (i === qIndex) {
          if (queue.length) playIndex(Math.min(qIndex, queue.length - 1));
          else { qIndex = -1; resetToEmpty(); }
        }
        renderQueue();
      });
      queueList.appendChild(row);
    });
  }

  function resetToEmpty() {
    video.pause();
    video.removeAttribute('src');
    video.load();
    emptyEl.classList.remove('hide');
    $('mediaTitle').textContent = '未打开文件';
    document.title = '流光播放器';
    $('resBadge').hidden = true;
    centerPlay.hidden = true;
    paintProgress(0, 0, 0);
  }

  function toggleQueue(force) {
    const open = typeof force === 'boolean' ? force : !queueEl.classList.contains('open');
    queueEl.classList.toggle('open', open);
    if (open) settingsEl.classList.remove('open');
    stage.classList.add('ui-active');
  }

  /* ---------------- 设置面板 ---------------- */
  function openSettings(tab) {
    settingsEl.classList.add('open');
    queueEl.classList.remove('open');
    stage.classList.add('ui-active');
    if (tab) {
      const t = document.querySelector(`.tab[data-tab="${tab}"]`);
      if (t) t.click();
    }
  }
  function closeSettings() { settingsEl.classList.remove('open'); }
  function toggleSettings() {
    if (settingsEl.classList.contains('open')) closeSettings(); else openSettings();
  }

  /* ---------------- 快捷键 ---------------- */
  function isTyping() {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  }

  function toggleSubtitle() {
    if (subFile) { P().clearSubtitle(); subFile = ''; paintSubBtn(); toast('字幕已关闭', 1000); }
    else loadSubtitleDialog();
  }

  window.addEventListener('keydown', (e) => {
    if (window.Settings.isRecording()) return;
    if (isTyping()) {
      if (e.key === 'Escape') { $('urlModal').hidden = true; menu.hidden = true; }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.code === 'KeyO') { e.preventDefault(); dialogOpen(); }
      return;
    }

    const k = S().data().keys;
    const map = {
      [k.toggle]: () => togglePlay(),
      [k.forward]: () => { P().seekBy(5); flashSeek('快进 5 秒'); },
      [k.back]: () => { P().seekBy(-5); flashSeek('后退 5 秒'); },
      [k.volUp]: () => { P().setVolume((video.muted ? 0 : video.volume) + 0.05); flashSeek('音量 ' + Math.round(video.volume * 100) + '%'); },
      [k.volDown]: () => { P().setVolume((video.muted ? 0 : video.volume) - 0.05); flashSeek('音量 ' + Math.round(video.volume * 100) + '%'); },
      [k.mute]: () => { P().setMuted(!video.muted); toast(video.muted ? '已静音' : '取消静音', 900); },
      [k.full]: () => P().toggleFullscreen().then(paintFull),
      [k.pip]: () => P().togglePip(),
      [k.shot]: () => doShot(),
      [k.next]: () => playIndex(Math.min(qIndex + 1, queue.length - 1)),
      [k.prev]: () => playIndex(Math.max(qIndex - 1, 0)),
      [k.sub]: () => toggleSubtitle(),
    };

    if (e.code === 'Escape') {
      if (!menu.hidden) { closeMenu(); return; }
      if ($('urlModal').hidden === false) { $('urlModal').hidden = true; return; }
      if (settingsEl.classList.contains('open')) { closeSettings(); return; }
      if (queueEl.classList.contains('open')) { toggleQueue(false); return; }
      if (app.classList.contains('fs')) { e.preventDefault(); P().toggleFullscreen(false).then(paintFull); return; }
    }

    // → 键长按：短按仍在 keyup 里执行「快进 5 秒」，按住超过阈值改为倍速快进
    if (e.code === k.forward && S().get('longPressFF')) {
      e.preventDefault();
      if (e.repeat) return;             // 系统按键重复不参与判定
      ffKeyPending = true;
      ffBegin('key');
      pokeUI();
      return;
    }

    const fn = map[e.code];
    if (fn) {
      e.preventDefault();
      fn();
      pokeUI();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (!ffKeyPending || e.code !== S().data().keys.forward) return;
    ffKeyPending = false;
    if (ffEnd('key')) return;           // 长按已发生，不再短按跳 5 秒
    if (isTyping()) return;
    P().seekBy(5);
    flashSeek('快进 5 秒');
  });

  let flashTimer = 0;
  function flashSeek(text) {
    seekFlash.textContent = text;
    seekFlash.hidden = false;
    seekFlash.style.left = '50%';
    seekFlash.style.top = '';
    // 与长按「3 倍速」提示框顶部齐平：这个框较矮，同样 16px 会显得偏下
    seekFlash.style.bottom = '24px';
    seekFlash.style.marginLeft = '-' + (seekFlash.offsetWidth / 2) + 'px';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { seekFlash.hidden = true; }, 620);
  }

  /* ---------------- 断点续播按钮 ---------------- */
  $('resumeYes').addEventListener('click', () => {
    P().seek(Number(resumeTip.dataset.time) || 0);
    resumeTip.hidden = true;
    P().play();
  });
  $('resumeNo').addEventListener('click', () => {
    resumeTip.hidden = true;
    P().seek(0);
  });

  /* ---------------- 跳过片头 ---------------- */
  $('btnSkipIntro').addEventListener('click', () => {
    P().seek(Number(S().get('skipIntro')) || 0);
    $('btnSkipIntro').hidden = true;
  });

  /* ---------------- 链接弹层 ---------------- */
  function openUrlModal() {
    $('urlModal').hidden = false;
    const input = $('urlInput');
    input.value = '';
    setTimeout(() => input.focus(), 50);
  }
  $('urlCancel').addEventListener('click', () => { $('urlModal').hidden = true; });
  $('urlOk').addEventListener('click', submitUrl);
  $('urlInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitUrl(); });
  function submitUrl() {
    const v = $('urlInput').value.trim();
    if (!/^https?:\/\//i.test(v)) { toast('请输入以 http(s):// 开头的地址'); return; }
    $('urlModal').hidden = true;
    openUrl(v);
  }

  /* ---------------- 按钮绑定 ---------------- */
  async function dialogOpen() {
    if (!window.native) { toast('仅桌面版支持打开文件'); return; }
    const paths = await window.native.openFiles();
    if (paths && paths.length) openFiles(paths);
  }

  $('emptyOpen').addEventListener('click', dialogOpen);
  $('emptyUrl').addEventListener('click', openUrlModal);
  $('queueAdd').addEventListener('click', async () => {
    const paths = await window.native.openFiles();
    if (!paths || !paths.length) return;
    for (const p of paths) {
      queue.push({ src: await window.native.toUrl(p), path: p, title: p.split(/[\\/]/).pop(), kind: 'local' });
    }
    renderQueue();
    if (qIndex < 0) playIndex(0);
  });
  $('queueClear').addEventListener('click', () => { queue = []; qIndex = -1; renderQueue(); resetToEmpty(); });
  $('queueClose').addEventListener('click', () => toggleQueue(false));
  $('btnQueue').addEventListener('click', () => toggleQueue());
  $('btnNext').addEventListener('click', () => playIndex(Math.min(qIndex + 1, queue.length - 1)));
  $('btnPrev').addEventListener('click', () => playIndex(Math.max(qIndex - 1, 0)));

  $('btnSettings').addEventListener('click', toggleSettings);
  $('setClose').addEventListener('click', closeSettings);

  // 关于页按钮
  $('pickDir').addEventListener('click', async () => {
    const d = await window.native.openDir();
    if (!d) return;
    S().set('shotDir', d);
    $('shotDir').value = d;
  });
  $('openDir').addEventListener('click', async () => {
    const info = await window.native.info();
    const d = S().get('shotDir') || (info.pictures + '\\流光截图');
    window.native.openPath(d);
  });
  $('resetPicture').addEventListener('click', () => { S().resetPicture(); toast('画面已恢复默认'); });
  $('resetKeys').addEventListener('click', () => {
    S().set('keys', {
      toggle: 'Space', forward: 'ArrowRight', back: 'ArrowLeft',
      volUp: 'ArrowUp', volDown: 'ArrowDown', mute: 'KeyM',
      full: 'KeyF', pip: 'KeyP', shot: 'KeyS',
      next: 'PageDown', prev: 'PageUp', sub: 'KeyC',
    });
    S().renderKeys();
    toast('快捷键已恢复默认');
  });
  $('resetAll').addEventListener('click', () => {
    if (confirm('确定把所有设置恢复为默认值吗？')) S().resetAll();
  });

  $('subLoad').addEventListener('click', loadSubtitleDialog);
  $('subClear').addEventListener('click', () => { P().clearSubtitle(); subFile = ''; paintSubBtn(); toast('字幕已移除'); });
  $('subAuto').addEventListener('click', autoMatchSubtitle);

  // 窗口按钮
  $('tbMin').addEventListener('click', () => window.native.minimize());
  $('tbMax').addEventListener('click', async () => {
    const max = await window.native.toggleMax();
    setIcon($('tbMax'), max ? 'i-restore' : 'i-max');
  });
  $('tbClose').addEventListener('click', () => window.native.close());
  $('tbSettings').addEventListener('click', toggleSettings);
  $('tbPin').addEventListener('click', async () => {
    pinned = await window.native.setAlwaysOnTop(!pinned);
    $('tbPin').classList.toggle('on', pinned);
    toast(pinned ? '窗口已置顶' : '取消置顶', 1100);
  });
  if (window.native && window.native.onMaxState) {
    window.native.onMaxState((max) => setIcon($('tbMax'), max ? 'i-restore' : 'i-max'));
  }

  /* ---------------- 拖放 ---------------- */
  let dragDepth = 0;
  const dropzone = $('dropzone');
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropzone.hidden = false;
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropzone.hidden = true;
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropzone.hidden = true;
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;

    const paths = files.map((f) => (window.native ? window.native.pathForFile(f) : '')).filter(Boolean);
    if (!paths.length) { toast('无法读取拖入的文件路径'); return; }

    const subs = paths.filter((p) => /\.(srt|vtt|ass|ssa)$/i.test(p));
    const media = paths.filter((p) => !/\.(srt|vtt|ass|ssa)$/i.test(p));

    if (media.length) openFiles(media);
    if (subs.length) {
      const ok = await P().loadSubtitleFile(subs[0]);
      subFile = ok ? subs[0] : '';
      paintSubBtn();
      if (ok) toast('已载入拖入的字幕');
    }
  });

  /* ---------------- 启动 ---------------- */
  function boot() {
    P().init();
    wirePlayerEvents();
    // 空状态也按「默认音量」显示，避免打开视频时音量从 100% 突然跳到设定值
    P().setVolume((S().get('defaultVolume') ?? 10) / 100);
    paintVolume();
    paintPlayState();
    paintSubBtn();
    paintProgress(0, 0, 0);
    $('btnLoop').title = '循环模式：' + LOOP_LABEL[loopMode];
    $('btnLoop').classList.add('on');
    renderQueue();
    stage.classList.add('ui-active');
    setTimeout(() => { if (video.paused) return; stage.classList.remove('ui-active'); }, 2600);

    if (window.native) {
      window.native.onOpenPaths((paths) => {
        // 启动文件已由 query 同步处理，忽略可能重发的同一批路径，避免重复打开
        if (hasStartup && paths && paths.length === STARTUP_PATHS.length && paths[0] === STARTUP_PATHS[0]) return;
        openFiles(paths);
      });
      window.native.info().then((info) => {
        window.__forceMpv = !!info.forceMpv;
        window.__appVersion = info.version || '';
        paintVerBadge();
        const dir = $('shotDir');
        if (S().get('shotDir')) dir.value = S().get('shotDir');
        else dir.placeholder = info.pictures + '\\流光截图';
      });
    }

    // 带启动文件：boot 内立即起播（不再等 did-finish-load 的 IPC）；
    // 无启动文件：保持空状态引导页。
    if (hasStartup) openFiles(STARTUP_PATHS);
    else if (!P().current()) emptyEl.classList.remove('hide');
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
