/* ============================================================
   player.js — 播放内核
   本地文件 / 直链 / HLS(m3u8) / 字幕 / 截图
   ============================================================ */
(function () {
  'use strict';

  const listeners = {};
  function on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); }
  function emit(ev, payload) { (listeners[ev] || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } }); }

  const el = { video: null, layer: null, spinner: null };

  let hls = null;
  let current = null;          // { src, title, path, kind }
  let cues = [];               // 字幕
  let cueIndex = 0;
  let lastText = null;
  let nativeRate = 1;

  const RESUME_KEY = 'lumina.resume.v1';

  /* ---------------- 断点记忆 ---------------- */
  function readResume() {
    try { return JSON.parse(localStorage.getItem(RESUME_KEY) || '{}'); } catch { return {}; }
  }
  function getResume(src) {
    const all = readResume();
    return all[src] || 0;
  }
  function setResume(src, time) {
    const all = readResume();
    if (!src) return;
    if (!time || time < 5) return;
    all[src] = Math.floor(time);
    const keys = Object.keys(all);
    if (keys.length > 300) delete all[keys[0]];
    try { localStorage.setItem(RESUME_KEY, JSON.stringify(all)); } catch { /* 忽略 */ }
  }

  /* ---------------- 加载 ---------------- */
  function reset() {
    destroyHls();
    cues = [];
    cueIndex = 0;
    lastText = null;
    el.layer.innerHTML = '';
  }

  function destroyHls() {
    if (hls) {
      try { hls.destroy(); } catch { /* 忽略 */ }
      hls = null;
    }
  }

  function isStream(url) {
    return /\.m3u8(\?|#|$)/i.test(url) || /\.mpd(\?|#|$)/i.test(url);
  }

  async function open(item) {
    reset();
    current = item;
    const v = el.video;

    v.pause();
    v.removeAttribute('src');
    v.load();

    if (isStream(item.src) && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        // 前向缓冲加大，高倍速快进时不易耗尽而转圈
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
      });
      hls.loadSource(item.src);
      hls.attachMedia(v);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        emit('qualities', buildLevels());
        tryPlay();
      });
      hls.on(window.Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        emit('qualitychange', data.level);
      });
      hls.on(window.Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) {
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            emit('error', { message: '网络流加载失败，可能是地址失效或需要鉴权', fatal: true });
          } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            try { hls.recoverMediaError(); } catch { emit('error', { message: '媒体解码异常', fatal: true }); }
          } else {
            emit('error', { message: '播放失败：' + (data.details || ''), fatal: true });
          }
        }
      });
      emit('source', item);
      return;
    }

    v.src = item.src;
    v.load();
    emit('qualities', []);
    emit('source', item);
    // 本地文件 / 直接 mp4 直链：加载后立即起播
    tryPlay();
    v.addEventListener('loadedmetadata', () => tryPlay(), { once: true });
  }

  function buildLevels() {
    if (!hls || !hls.levels) return [];
    const seen = new Set();
    const out = [{ index: -1, label: '自动' }];
    hls.levels.forEach((lv, i) => {
      const h = lv.height || 0;
      const label = h ? h + 'P' : Math.round((lv.bitrate || 0) / 1000) + 'K';
      if (seen.has(label)) return;
      seen.add(label);
      out.push({ index: i, label, height: h });
    });
    return out;
  }

  function tryPlay() {
    const p = el.video.play();
    if (p && p.catch) p.catch(() => { /* 自动播放被拦，等用户点 */ });
  }

  /* ---------------- 播放控制 ---------------- */
  function toggle() {
    if (!current) return;
    const v = el.video;
    // 播放结束后 paused 未必为 true，直接 toggle 只会再调一次 pause()，
    // 表现为「点播放按钮没反应」；显式回到片头再起播。
    if (v.ended) { v.currentTime = 0; tryPlay(); return; }
    if (v.paused) tryPlay(); else v.pause();
  }
  function play() { tryPlay(); }
  function pause() { el.video.pause(); }
  function seek(t) {
    if (!isFinite(el.video.duration)) return;
    el.video.currentTime = Math.max(0, Math.min(t, el.video.duration - 0.15));
  }
  /* seekBy 连按合并：首按立即跳，160ms 内的连按只累计秒数，
     连按结束后一次性跳，避免每次按键都触发一次重新定位解码的顿感 */
  let mergePending = 0;
  let mergeTimer = 0;
  function seekBy(d) {
    const v = el.video;
    if (!isFinite(v.duration)) return;
    const clamp = (t) => Math.max(0, Math.min(t, v.duration - 0.15));
    if (mergeTimer) { mergePending += d; return; }
    mergePending = 0;
    v.currentTime = clamp(v.currentTime + d);
    mergeTimer = setTimeout(() => {
      mergeTimer = 0;
      if (mergePending) {
        const extra = mergePending;
        mergePending = 0;
        v.currentTime = clamp(v.currentTime + extra);
      }
    }, 160);
  }
  function setVolume(v) {
    const val = Math.max(0, Math.min(1, v));
    el.video.volume = val;
    if (val > 0) el.video.muted = false;
  }
  function setMuted(m) { el.video.muted = m; }
  function setRate(r) {
    nativeRate = r;
    el.video.playbackRate = r;
    // 变速时压掉静音后的爆音风险（保持音高）
    try { el.video.preservesPitch = true; } catch { /* 忽略 */ }
  }
  function setQuality(index) {
    if (!hls) return false;
    if (index < 0) { hls.currentLevel = -1; hls.nextLevel = -1; }
    else { hls.currentLevel = index; }
    return true;
  }
  async function togglePip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await el.video.requestPictureInPicture();
      return true;
    } catch { return false; }
  }
  async function toggleFullscreen(force) {
    if (!window.native) return;
    const isFs = document.getElementById('app').classList.contains('fs');
    const next = typeof force === 'boolean' ? force : !isFs;
    await window.native.setFullscreen(next);
    document.getElementById('app').classList.toggle('fs', next);
    emit('fullscreen', next);
    window.dispatchEvent(new Event('resize'));
  }

  /* ---------------- 截图 ---------------- */
  async function screenshot() {
    const v = el.video;
    if (!v.videoWidth) return { ok: false, error: '还没有画面' };
    const fmt = (window.Settings && window.Settings.get('shotFormat')) || 'png';
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);

    let dataUrl;
    try {
      dataUrl = canvas.toDataURL(fmt === 'jpeg' ? 'image/jpeg' : 'image/png', 0.94);
    } catch {
      // canvas 被跨域污染（网络直链），退化为抓窗口
      if (window.native) {
        const name = shotName('jpg');
        const r = await window.native.captureWindow(window.Settings.get('shotDir'), name);
        return r;
      }
      return { ok: false, error: '该来源不允许截图' };
    }

    if (!window.native) return { ok: false, error: '仅桌面版支持截图' };
    const name = shotName(fmt === 'jpeg' ? 'jpg' : 'png');
    return window.native.saveShot(dataUrl, window.Settings.get('shotDir'), name);
  }

  function shotName(ext) {
    const base = current ? String(current.title || '截图').replace(/[\\/:*?"<>|]/g, '_').replace(/\.[^.]+$/, '') : '截图';
    const t = el.video.currentTime || 0;
    const hh = String(Math.floor(t / 3600)).padStart(2, '0');
    const mm = String(Math.floor(t % 3600 / 60)).padStart(2, '0');
    const ss = String(Math.floor(t % 60)).padStart(2, '0');
    return `${base}_${hh}-${mm}-${ss}.${ext}`;
  }

  /* ---------------- 字幕 ---------------- */
  function parseTime(str) {
    const m = String(str).trim().match(/(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})/);
    if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000;
    const m2 = String(str).trim().match(/(\d{1,2}):(\d{1,2})[.,](\d{1,3})/);
    if (m2) return (+m2[1]) * 60 + (+m2[2]) + (+m2[3]) / 1000;
    return 0;
  }

  function parseSubtitle(text) {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalized.split(/\n{2,}/);
    const out = [];
    for (const block of blocks) {
      const lines = block.split('\n').filter((l) => l.trim() !== '');
      if (!lines.length) continue;
      const timeIdx = lines.findIndex((l) => l.includes('-->'));
      if (timeIdx < 0) continue;
      const [a, b] = lines[timeIdx].split('-->');
      const start = parseTime(a);
      const end = parseTime(b);
      const body = lines.slice(timeIdx + 1).join('\n')
        .replace(/\{[^}]*\}/g, '')          // 去 ASS 样式标签
        .replace(/<[^>]+>/g, '')            // 去 HTML 标签
        .replace(/\\N/g, '\n')
        .trim();
      if (!body) continue;
      out.push({ start, end, text: body });
    }
    return out.sort((x, y) => x.start - y.start);
  }

  async function loadSubtitleFile(filePath) {
    if (!window.native) return false;
    try {
      const url = await window.native.toUrl(filePath);
      const res = await fetch(url);
      let text = await res.text();
      // 简易编码兜底：GBK 字幕常见乱码，检测到替换字符就提示
      if (/\uFFFD/.test(text)) text = text.normalize('NFC');
      cues = parseSubtitle(text);
      cueIndex = 0;
      lastText = null;
      el.layer.innerHTML = '';
      emit('subtitle', { file: filePath, count: cues.length });
      return cues.length > 0;
    } catch (e) {
      emit('subtitle', { file: filePath, count: 0, error: String(e) });
      return false;
    }
  }

  function clearSubtitle() {
    cues = [];
    cueIndex = 0;
    lastText = null;
    el.layer.innerHTML = '';
    emit('subtitle', { file: '', count: 0 });
  }

  function updateSubtitle(time) {
    if (!cues.length) return;
    const delay = (window.Settings && window.Settings.get('subDelay')) || 0;
    const t = time - delay;

    // 顺序推进指针（多数情况 O(1)），时间跳变时二分
    if (cueIndex >= cues.length || cues[cueIndex].start > t || (cueIndex > 0 && cues[cueIndex - 1].start > t)) {
      let lo = 0, hi = cues.length - 1, pos = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cues[mid].start <= t) { pos = mid; lo = mid + 1; } else hi = mid - 1;
      }
      cueIndex = Math.max(0, pos);
    } else {
      while (cueIndex + 1 < cues.length && cues[cueIndex + 1].start <= t) cueIndex++;
    }

    const cue = cues[cueIndex];
    let text = '';
    if (cue && t >= cue.start && t <= cue.end) text = cue.text;
    if (text === lastText) return;
    lastText = text;

    if (!text) { el.layer.innerHTML = ''; return; }
    const size = ((window.Settings && window.Settings.get('subSize')) || 100) / 100;
    el.layer.innerHTML = text.split('\n')
      .map((line) => `<span style="font-size:${(22 * size).toFixed(1)}px">${escapeHtml(line)}</span>`)
      .join('<br/>');
    window.Settings.applySubtitleStyle();
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------------- 事件接线 ---------------- */
  function init() {
    el.video = document.getElementById('video');
    el.layer = document.getElementById('subtitleLayer');
    el.spinner = document.getElementById('spinner');
    const v = el.video;

    v.addEventListener('loadedmetadata', () => {
      emit('loaded', { duration: v.duration, width: v.videoWidth, height: v.videoHeight });
    });
    v.addEventListener('timeupdate', () => {
      emit('timeupdate', { current: v.currentTime, duration: v.duration });
      updateSubtitle(v.currentTime);
      if (current && current.src) setResume(current.src, v.currentTime);
    });
    v.addEventListener('progress', () => {
      try {
        if (v.buffered.length) emit('buffer', v.buffered.end(v.buffered.length - 1));
      } catch { /* 忽略 */ }
    });
    v.addEventListener('play', () => emit('play'));
    v.addEventListener('pause', () => emit('pause'));
    v.addEventListener('waiting', () => emit('buffering', true));
    v.addEventListener('canplay', () => emit('buffering', false));
    v.addEventListener('playing', () => emit('buffering', false));
    v.addEventListener('ratechange', () => emit('ratechange', v.playbackRate));
    v.addEventListener('volumechange', () => emit('volumechange', { volume: v.volume, muted: v.muted }));
    v.addEventListener('ended', () => emit('ended'));
    v.addEventListener('error', () => {
      const err = v.error;
      let msg = '播放失败';
      if (err) {
        if (err.code === 4) msg = '当前内核不支持该视频的编码格式（如 H.265 / RMVB / 部分 MKV），建议转成 MP4(H.264) 后播放';
        else if (err.code === 2) msg = '文件读取失败，路径可能已失效';
        else if (err.code === 3) msg = '视频解码出错';
      }
      emit('error', { message: msg, fatal: true, code: err ? err.code : 0 });
    });

    window.addEventListener('beforeunload', () => {
      if (current && current.src) setResume(current.src, el.video.currentTime);
    });
  }

  window.Player = {
    init, on, open, toggle, play, pause, seek, seekBy,
    setVolume, setMuted, setRate, setQuality, togglePip, toggleFullscreen,
    screenshot, loadSubtitleFile, clearSubtitle,
    getResume, setResume,
    video: () => el.video,
    current: () => current,
    hasHls: () => !!hls,
    subtitleCount: () => cues.length,
  };
})();
