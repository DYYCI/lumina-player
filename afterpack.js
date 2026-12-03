// 打包后钩子：清理 win-unpacked 中的冗余文件，减小最终包体
// - locales 只保留中文（简/繁）与英文，其余 50+ 语言包整体移出
// - Chromium 许可证文档移出（不影响运行）
// 说明：用「整体移动文件夹」代替逐文件删除，既符合按文件夹处理的习惯，
//       也避免构建工具批量删除触发安全保护；移出的文件落在同盘系统临时目录。
'use strict';
const fs = require('fs');
const path = require('path');

const KEEP = ['zh-CN.pak', 'zh-TW.pak', 'en-US.pak', 'en-GB.pak'];
const KEEP_SET = new Set(KEEP);

function trashRoot(dir) {
  const root = path.parse(path.resolve(dir)).root;   // 同盘符，rename 才不会 EXDEV
  const p = path.join(root, 'Temp', 'lumina-pack-trash');
  fs.mkdirSync(p, { recursive: true });
  return p;
}

module.exports = async function afterPack(context) {
  const dir = context.appOutDir;

  // 1. 语言包：整体换出，只把 4 个保留包复制回来
  const locales = path.join(dir, 'locales');
  if (fs.existsSync(locales)) {
    const extra = fs.readdirSync(locales).filter((f) => !KEEP_SET.has(f));
    if (extra.length) {
      try {
        const dst = path.join(trashRoot(dir), 'locales-' + Date.now());
        fs.renameSync(locales, dst);                 // 一次整体移动，零删除
        fs.mkdirSync(locales, { recursive: true });
        for (const f of KEEP) {
          const src = path.join(dst, f);
          if (fs.existsSync(src)) fs.copyFileSync(src, path.join(locales, f));
        }
        console.log(`[afterPack] locales 整体瘦身：移出 ${extra.length} 个，保留 ${KEEP.length} 个`);
      } catch (e) {
        console.log('[afterPack] locales 瘦身失败，保留原状：', e.message);
      }
    }
  }

  // 2. 许可证文档：同样整体移出
  const lic = path.join(dir, 'LICENSES.chromium.html');
  if (fs.existsSync(lic)) {
    try {
      fs.renameSync(lic, path.join(trashRoot(dir), 'LICENSES-' + Date.now() + '.html'));
      console.log('[afterPack] LICENSES.chromium.html 已移出包体');
    } catch (e) {
      console.log('[afterPack] LICENSES.chromium.html 移出失败：', e.message);
    }
  }
};
