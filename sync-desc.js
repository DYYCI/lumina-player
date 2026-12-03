// 打包前同步 exe 元数据：electron-builder 会把 package.json 的 description
// 写进 exe 的 FileDescription（Windows「打开方式」列表显示的就是它）。
// 这里把 description 自动带上版本号，保证列表里能看到当前版本。
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync(__dirname + '/package.json', 'utf8'));
const desc = `流光播放器 v${pkg.version}`;
if (pkg.description !== desc) {
  pkg.description = desc;
  fs.writeFileSync(__dirname + '/package.json', JSON.stringify(pkg, null, 2) + '\n');
  console.log('[sync-desc] description ->', desc);
}
