'use strict';

const { app, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createCapture } = require('./capture');
const { createTracker } = require('./tracker');
const { SAMPLE_EXPIRY_MS } = require('./rtt');
const { createWindow, resizeForHistory } = require('./window');
const catalog = require('./catalog.json');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win;
  let status = 'idle';
  let saveTimer;
  let bankTimer;
  let gameSession;
  let ping = null;
  const positionsFile = path.join(app.getPath('userData'), 'position.json');
  const bankFile = path.join(app.getPath('userData'), 'bank.json');
  const tracker = createTracker(new Map(catalog.items.map(item => [item.id, item.gold])), catalog.cityTax);
  const model = () => ({ status, ...tracker.snapshot(), tax: catalog.cityTax, ping, pingExpiryMs: SAMPLE_EXPIRY_MS });
  const publish = () => {
    if (win && !win.isDestroyed()) win.webContents.send('overlay:state', model());
  };

  function savePosition() {
    clearTimeout(saveTimer);
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    try {
      fs.mkdirSync(path.dirname(positionsFile), { recursive: true });
      fs.writeFileSync(positionsFile, JSON.stringify({ x, y }));
    } catch {}
  }

  function saveBank() {
    clearTimeout(bankTimer);
    if (!gameSession) return;
    try {
      fs.mkdirSync(path.dirname(bankFile), { recursive: true });
      fs.writeFileSync(bankFile + '.tmp', JSON.stringify({ gameSession, bank: tracker.snapshot().bank }));
      fs.renameSync(bankFile + '.tmp', bankFile);
    } catch {}
  }

  function selectGameSession(next) {
    if (gameSession === next) return;
    saveBank();
    let saved;
    try { saved = JSON.parse(fs.readFileSync(bankFile, 'utf8')); } catch {}
    gameSession = next;
    tracker.restoreBank(saved?.gameSession === next ? saved.bank : undefined);
    publish();
  }

  const capture = createCapture(path.join(
    app.isPackaged ? process.resourcesPath : path.join(__dirname, 'runtime'),
    'AIKABR-Capture-Helper.exe',
  ), {
    game: selectGameSession,
    gameClosed(time) {
      if (tracker.finishSession(time)) saveBank();
    },
    packet(bytes, time) {
      if (!tracker.accept(bytes, time)) return;
      clearTimeout(bankTimer);
      bankTimer = setTimeout(saveBank, 400);
      publish();
    },
    interrupt(time) { tracker.interrupt(time); ping = null; saveBank(); publish(); },
    ping(ms, time) {
      if (ping && time - ping.time < 500) return;
      ping = { ms, time };
      publish();
    },
    status(next) { status = next; publish(); },
  });

  app.whenReady().then(() => {
    let position;
    try { position = JSON.parse(fs.readFileSync(positionsFile, 'utf8')); } catch {}
    win = createWindow(position);
    win.on('move', () => { clearTimeout(saveTimer); saveTimer = setTimeout(savePosition, 180); });
    win.on('close', savePosition);

    const isOverlay = event => win && !win.isDestroyed() && event.sender === win.webContents;
    ipcMain.handle('overlay:state', event => isOverlay(event) ? model() : null);
    ipcMain.on('overlay:capture', event => { if (isOverlay(event)) capture.start(); });
    ipcMain.on('overlay:history', (event, open) => {
      if (isOverlay(event) && typeof open === 'boolean') resizeForHistory(win, open);
    });
    ipcMain.on('overlay:close', event => { if (isOverlay(event)) win.close(); });
  });

  app.on('second-instance', () => { if (win && !win.isDestroyed()) win.show(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { savePosition(); capture.stop(); saveBank(); });
}
