/* ============================================================
   settings.js — 设置项存储 / 面板渲染 / 画面与字幕样式应用
   ============================================================ */
(function () {
  'use strict';

  const KEY = 'lumina.settings.v1';
  const MIG_VOL10 = 'lumina.migrate.defaultVolume10';

  const DEFAULTS = {
    // 播放
    autoNext: true,
    resume: true,
    resumeTip: true,
    defaultRate: 1,
    defaultVolume: 10,
    wheelVolume: true,
    dblclickFull: true,
    rightclickExitFull: true,
    clickPause: true,
    autoHide: true,
    hideDelay: 2500,
    showBuffer: true,
    // 长按快进（→ 键 / 鼠标左键）
    longPressFF: true,
    longPressRate: 3,
    longPressDelay: 400,
    skipIntro: 0,
    skipOutro: 0,
    // 画面
    aspect: 'contain',
    brightness: 100,
    contrast: 100,
    saturation: 100,
    zoom: 100,
    rotate: '0',
    mirror: false,
    sharpen: false,
    shadowBoost: false,
    // 字幕
    subSize: 100,
    subBottom: 8,
    subStroke: true,
    subBg: false,
    subDelay: 0,
    // 截图
    shotDir: '',
    shotFormat: 'png',
    // 快捷键（e.code）
    keys: {
      toggle: 'Space',
      forward: 'ArrowRight',
      back: 'ArrowLeft',
      volUp: 'ArrowUp',
      volDown: 'ArrowDown',
      mute: 'KeyM',
      full: 'KeyF',
      pip: 'KeyP',
      shot: 'KeyS',
      next: 'PageDown',
      prev: 'PageUp',
      sub: 'KeyC',
    },
  };

  const KEY_LABELS = {
    toggle: '播放 / 暂停',
    forward: '快进 5 秒 / 长按倍速',
    back: '后退 5 秒',
    volUp: '音量 +',
    volDown: '音量 −',
    mute: '静音',
    full: '全屏 / 退出全屏',
    pip: '画中画',
    shot: '截图',
    next: '下一个',
    prev: '上一个',
    sub: '字幕开关',
  };

  function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

  const state = { data: deepClone(DEFAULTS), listeners: [] };

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        state.data = Object.assign(deepClone(DEFAULTS), parsed);
        state.data.keys = Object.assign(deepClone(DEFAULTS.keys), parsed.keys || {});
        // 出厂默认音量由 80% 改为 10%：只迁移「仍是旧默认值 80」的旧配置，
        // 用户手动设过的其他数值一律保留，且只执行一次。
        if (!localStorage.getItem(MIG_VOL10)) {
          if (Number(state.data.defaultVolume) === 80) {
            state.data.defaultVolume = 10;
            save();
          }
          localStorage.setItem(MIG_VOL10, '1');
        }
      }
    } catch { state.data = deepClone(DEFAULTS); }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state.data)); } catch { /* 忽略配额错误 */ }
  }
  function get(k) { return state.data[k]; }
  function set(k, v) {
    state.data[k] = v;
    save();
    emit(k);
  }
  function emit(k) { state.listeners.forEach((fn) => fn(k, state.data)); }
  function onChange(fn) { state.listeners.push(fn); }

  /* ---------- 画面样式 ---------- */
  function applyPicture() {
    const d = state.data;
    const v = document.getElementById('video');
    if (!v) return;
    const filters = [
      `brightness(${d.brightness}%)`,
      `contrast(${d.contrast}%)`,
      `saturate(${d.saturation}%)`,
    ];
    // 锐化：轻微提高对比 + 反相模糊无法用 CSS 精确实现，这里用轻微 contrast/saturate 组合近似
    if (d.sharpen) { filters[1] = `contrast(${Math.min(d.contrast + 6, 150)}%)`; }
    if (d.shadowBoost) { filters[0] = `brightness(${Math.min(d.brightness + 5, 150)}%)`; filters[1] = `contrast(${Math.max(d.contrast - 4, 50)}%)`; }
    v.style.filter = filters.join(' ');

    const scale = d.zoom / 100;
    const rot = parseInt(d.rotate, 10) || 0;
    const mirror = d.mirror ? -1 : 1;
    v.style.transform = `rotate(${rot}deg) scale(${scale}) scaleX(${mirror})`;

    // 画面比例：contain / cover / fill / 固定比例
    if (d.aspect === '16:9' || d.aspect === '4:3') {
      const [w, h] = d.aspect.split(':').map(Number);
      v.style.objectFit = 'contain';
      const ratio = w / h;
      const box = v.parentElement.getBoundingClientRect();
      let width = box.width, height = width / ratio;
      if (height > box.height) { height = box.height; width = height * ratio; }
      v.style.width = width + 'px';
      v.style.height = height + 'px';
    } else {
      v.style.objectFit = d.aspect;
      v.style.width = '100%';
      v.style.height = '100%';
    }
  }

  /* ---------- 字幕样式 ---------- */
  function applySubtitleStyle() {
    const d = state.data;
    const layer = document.getElementById('subtitleLayer');
    if (!layer) return;
    layer.style.bottom = d.subBottom + '%';
    layer.classList.toggle('bg', !!d.subBg);
    layer.classList.toggle('stroke', !!d.subStroke);
    layer.querySelectorAll('span').forEach((s) => {
      s.style.fontSize = (22 * (d.subSize / 100)).toFixed(1) + 'px';
    });
    layer.dataset.size = d.subSize;
  }

  /* ---------- 滑块填充色 ---------- */
  function paintRange(el) {
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const v = Number(el.value);
    const pct = Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
    el.style.background =
      `linear-gradient(90deg, #12b5ff 0%, #61daff ${pct}%, rgba(255,255,255,.18) ${pct}%, rgba(255,255,255,.18) 100%)`;
  }

  /* ---------- 面板绑定 ---------- */
  function bindPanel() {
    document.querySelectorAll('[data-set]').forEach((el) => {
      const k = el.dataset.set;
      const val = state.data[k];
      if (el.type === 'checkbox') el.checked = !!val;
      else el.value = val;
      syncValLabel(k, val);
      if (el.type === 'range') paintRange(el);

      const ev = (el.tagName === 'SELECT' || el.type === 'checkbox') ? 'change' : 'input';
      el.addEventListener(ev, () => {
        let v;
        if (el.type === 'checkbox') v = el.checked;
        else if (el.type === 'range') v = Number(el.value);
        else v = el.value;
        state.data[k] = v;
        save();
        syncValLabel(k, v);
        if (el.type === 'range') paintRange(el);
        emit(k);
        if (k in PICTURE_KEYS) applyPicture();
        if (k in SUB_KEYS) applySubtitleStyle();
      });
    });

    // 分段控制
    document.querySelectorAll('[data-seg]').forEach((seg) => {
      const k = seg.dataset.seg;
      const mark = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(state.data[k])));
      mark();
      seg.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => {
          state.data[k] = b.dataset.v;
          save(); mark(); emit(k);
          applyPicture();
        });
      });
    });

    // 标签页
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tab.dataset.tab));
        if (tab.dataset.tab === 'keys') renderKeys();
      });
    });
  }

  const PICTURE_KEYS = { aspect: 1, brightness: 1, contrast: 1, saturation: 1, zoom: 1, rotate: 1, mirror: 1, sharpen: 1, shadowBoost: 1 };
  const SUB_KEYS = { subSize: 1, subBottom: 1, subStroke: 1, subBg: 1 };

  /* ---------- 可直接输入的数值项 ----------
     scale：显示值 × scale = 存储值（毫秒 / 百分比这类场景）
     decimals：显示保留几位小数 */
  const NUM_META = {
    defaultRate: { min: 0.1, max: 4, scale: 1, decimals: 2 },
    defaultVolume: { min: 0, max: 100, scale: 1, decimals: 0 },
    hideDelay: { min: 0.5, max: 10, scale: 1000, decimals: 1 },
    longPressRate: { min: 1.1, max: 8, scale: 1, decimals: 1 },
    longPressDelay: { min: 100, max: 1500, scale: 1, decimals: 0 },
    skipIntro: { min: 0, max: 300, scale: 1, decimals: 0 },
    skipOutro: { min: 0, max: 300, scale: 1, decimals: 0 },
    brightness: { min: 50, max: 150, scale: 1, decimals: 0 },
    contrast: { min: 50, max: 150, scale: 1, decimals: 0 },
    saturation: { min: 0, max: 200, scale: 1, decimals: 0 },
    zoom: { min: 50, max: 200, scale: 1, decimals: 0 },
    subSize: { min: 60, max: 200, scale: 1, decimals: 0 },
    subBottom: { min: 0, max: 40, scale: 1, decimals: 0 },
    subDelay: { min: -10, max: 10, scale: 1, decimals: 1 },
  };

  /** 存储值 -> 输入框里显示的文本（去掉多余的尾零：1.00 显示为 1） */
  function fmtNum(k, v) {
    const m = NUM_META[k];
    if (!m) return String(v);
    let d = Number(v) / m.scale;
    if (!isFinite(d)) d = 0;
    if (!m.decimals) return String(Math.round(d));
    let s = d.toFixed(m.decimals);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  }

  /** 把数值框的输入落到设置里（非法或越界时夹紧） */
  function commitNum(el, silent) {
    const k = el.dataset.num;
    const m = NUM_META[k];
    if (!m) return;
    let d = parseFloat(String(el.value).replace(',', '.'));
    if (!isFinite(d)) { el.value = fmtNum(k, state.data[k]); return; }
    d = Math.max(m.min, Math.min(m.max, d));
    d = m.decimals ? Math.round(d * 10 ** m.decimals) / 10 ** m.decimals : Math.round(d);
    // scale=1 且带小数时不能取整（如倍速 1.35、字幕延迟 -1.5）；带 scale 的（毫秒）取整
    const v = m.scale === 1 ? d : Math.round(d * m.scale);

    if (v === state.data[k] && !silent) { el.value = fmtNum(k, v); return; }
    state.data[k] = v;
    save();

    const range = document.querySelector(`[data-set="${k}"]`);
    if (range) { range.value = v; paintRange(range); }

    el.value = fmtNum(k, v);
    emit(k);
    if (k in PICTURE_KEYS) applyPicture();
    if (k in SUB_KEYS) applySubtitleStyle();
  }

  function bindNums() {
    document.querySelectorAll('[data-num]').forEach((el) => {
      const k = el.dataset.num;
      el.value = fmtNum(k, state.data[k]);
      // change 覆盖：失焦、回车、方向键微调
      el.addEventListener('change', () => commitNum(el));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commitNum(el); el.blur(); }
        else if (e.key === 'Escape') { e.stopPropagation(); el.value = fmtNum(k, state.data[k]); el.blur(); }
      });
      // 输入过程中实时同步滑杆位置，松手前不写设置
      el.addEventListener('input', () => {
        const range = document.querySelector(`[data-set="${k}"]`);
        if (!range) return;
        const n = parseFloat(String(el.value).replace(',', '.'));
        if (!isFinite(n)) return;
        const clamped = Math.max(NUM_META[k].min, Math.min(NUM_META[k].max, n));
        range.value = clamped * NUM_META[k].scale;
        paintRange(range);
      });
    });
  }

  function syncValLabel(k, v) {
    const el = document.querySelector(`[data-num="${k}"]`);
    if (!el) return;
    if (document.activeElement === el) return; // 正在输入时不要覆盖
    el.value = fmtNum(k, v);
  }

  /* ---------- 快捷键列表 ---------- */
  let recordingKey = null;

  function keyName(code) {
    if (!code) return '未设置';
    const map = {
      Space: 'Space', ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓',
      PageUp: 'PgUp', PageDown: 'PgDn', Escape: 'Esc', Enter: 'Enter',
      BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',',
      Period: '.', Slash: '/', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`',
      ControlLeft: 'Ctrl-L', ControlRight: 'Ctrl-R', ShiftLeft: 'Shift-L', ShiftRight: 'Shift-R',
      AltLeft: 'Alt-L', AltRight: 'Alt-R', Tab: 'Tab', CapsLock: 'Caps',
    };
    if (map[code]) return map[code];
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
    if (code.startsWith('F') && /^F\d+$/.test(code)) return code;
    return code;
  }

  function renderKeys() {
    const box = document.getElementById('keyList');
    if (!box) return;
    box.innerHTML = '';
    Object.keys(KEY_LABELS).forEach((k) => {
      const row = document.createElement('div');
      row.className = 'key-row';
      const label = document.createElement('span');
      label.textContent = KEY_LABELS[k];
      const btn = document.createElement('button');
      btn.className = 'key-btn';
      btn.dataset.k = k;
      btn.textContent = keyName(state.data.keys[k]);
      btn.addEventListener('click', () => {
        if (recordingKey) return;
        recordingKey = k;
        btn.classList.add('rec');
        btn.textContent = '请按键…';
      });
      row.append(label, btn);
      box.appendChild(row);
    });
  }

  function bindKeyRecorder() {
    window.addEventListener('keydown', (e) => {
      if (!recordingKey) return;
      e.preventDefault();
      e.stopPropagation();
      const btn = document.querySelector(`.key-btn[data-k="${recordingKey}"]`);
      if (e.code === 'Escape') {
        if (btn) { btn.classList.remove('rec'); btn.textContent = keyName(state.data.keys[recordingKey]); }
        recordingKey = null;
        return;
      }
      if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
      state.data.keys[recordingKey] = e.code;
      save();
      if (btn) { btn.classList.remove('rec'); btn.textContent = keyName(e.code); }
      recordingKey = null;
    }, true);
  }

  function isRecording() { return !!recordingKey; }

  /* ---------- 关于 / 环境 ---------- */
  async function fillAbout() {
    if (!window.native) return;
    try {
      const info = await window.native.info();
      document.getElementById('aboutVer').textContent = 'v' + info.version;
      document.getElementById('envEl').textContent = info.electron;
      document.getElementById('envCr').textContent = info.chrome;
      document.getElementById('envPf').textContent = info.platform === 'win32' ? 'Windows' : info.platform;
      const dirInput = document.getElementById('shotDir');
      if (state.data.shotDir) dirInput.value = state.data.shotDir;
      else dirInput.placeholder = info.pictures + '\\流光截图';
    } catch { /* 忽略 */ }
  }

  /* ---------- 初始化 ---------- */
  load();

  window.Settings = {
    get, set, onChange, isRecording,
    data: () => state.data,
    applyPicture, applySubtitleStyle,
    bindPanel, bindKeyRecorder, fillAbout, renderKeys,
    KEY_LABELS,
    resetAll() {
      state.data = deepClone(DEFAULTS);
      save();
      location.reload();
    },
    resetPicture() {
      ['aspect', 'brightness', 'contrast', 'saturation', 'zoom', 'rotate', 'mirror', 'sharpen', 'shadowBoost'].forEach((k) => {
        state.data[k] = DEFAULTS[k];
      });
      save();
      applyPicture();
      document.querySelectorAll('[data-set]').forEach((el) => {
        const k = el.dataset.set;
        if (!(k in PICTURE_KEYS)) return;
        if (el.type === 'checkbox') el.checked = !!state.data[k];
        else el.value = state.data[k];
        if (el.type === 'range') paintRange(el);
        syncValLabel(k, state.data[k]);
      });
      document.querySelectorAll('[data-seg]').forEach((seg) => {
        const k = seg.dataset.seg;
        seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(state.data[k])));
      });
    },
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindPanel();
    bindNums();
    bindKeyRecorder();
    applyPicture();
    applySubtitleStyle();
    fillAbout();
  });
})();
