// 用 Electron 把矢量图标渲染成 512x512 透明 PNG（无需额外图形库）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    transparent: true,
    frame: false,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: false },
  });
  await win.loadFile(path.join(__dirname, 'build', 'icon.html'));
  await new Promise((r) => setTimeout(r, 700));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  const out = path.join(__dirname, 'build', 'icon.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('icon saved', out, fs.statSync(out).size, 'bytes');
  app.quit();
});
