'use strict';

const { app, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const { createWindow, resizeForHistory } = require('../window');

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function testWindow() {
  ipcMain.handle('overlay:state', () => ({ status: 'idle', phase: 'waiting', tax: 10 }));
  let activations = 0;
  ipcMain.on('overlay:capture', () => { activations++; });
  const win = createWindow({ x: 40, y: 40 }, false);
  ipcMain.on('overlay:history', (_event, open) => resizeForHistory(win, open));
  await once(win.webContents, 'did-finish-load');

  const view = () => win.webContents.executeJavaScript('(' + (() => {
    const get = id => document.getElementById(id);
    return {
      clock: get('timer').textContent, status: get('status').textContent, ping: get('ping').textContent,
      lapClock: get('lap-clock').hidden ? null : get('lap-clock').textContent,
      leopold: get('leopold').textContent, taxed: get('taxed').textContent,
      sessions: get('session-count').textContent, rate: get('session-rate').textContent,
      historyHidden: get('history').hidden, page: get('history-page').textContent,
      historyOverflow: get('history').scrollHeight > get('history').clientHeight + 1,
      rows: [...get('history-rows').rows].map(row => [...row.cells].map(cell => cell.innerText)),
      activateHidden: get('activate').hidden, drag: getComputedStyle(document.querySelector('.grip')).webkitAppRegion,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    };
  }).toString() + ')()');
  const click = id => win.webContents.executeJavaScript('document.getElementById(' + JSON.stringify(id) + ').click()');
  async function snapshot(filename) {
    if (!filename) return;
    win.showInactive();
    await wait(250);
    const image = await win.webContents.capturePage();
    assert.equal(image.isEmpty(), false);
    fs.writeFileSync(filename, image.toPNG());
  }

  const initial = await view();
  assert.equal(initial.activateHidden, false);
  assert.equal(initial.status, 'Captura desativada');
  assert.equal(initial.clock, '00:00:00');
  assert.equal(initial.lapClock, null);
  assert.equal(initial.sessions, '0 DGs');
  assert.equal(initial.rate, '— DG/h');
  assert.equal(initial.historyHidden, true);
  assert.equal(initial.drag, 'drag');
  assert.equal(win.isAlwaysOnTop(), true);
  assert.equal(win.isMovable(), true);
  win.setPosition(90, 85);
  assert.deepEqual(win.getPosition(), [90, 85]);
  await click('activate');
  await wait(80);
  assert.equal(activations, 1);

  const now = Date.now();
  const started = now - 3600000;
  const laps = Array.from({ length: 6 }, (_, index) => ({
    startedAt: started + index * 450000, endedAt: started + index * 450000 + 180000,
    outcome: 'ended', leopoldGold: 1137256 + index, taxedGold: Math.floor((1137256 + index) * 9 / 10), partial: index === 5,
  }));
  const active = {
    status: 'connected', phase: 'running', tax: 10, partial: true,
    startedAt: now - 752000, leopoldGold: 1137256, taxedGold: 1023530,
    bank: { units: 658, leopoldGold: 7960807, taxedGold: 7164726, partial: true,
      startedAt: started, endedAt: null, endedRuns: 6, laps },
    ping: { ms: 314, time: now }, pingExpiryMs: 20000,
  };
  win.webContents.send('overlay:state', active);
  await wait(160);
  const running = await view();
  assert.equal(running.leopold, '7.960.807 G');
  assert.equal(running.taxed, '7.164.726 G');
  assert.equal(running.sessions, '6 DGs');
  assert.match(running.clock, /^01:00:0[0-2]$/);
  assert.equal(running.rate, '6,0 DG/h');
  assert.equal(running.activateHidden, true);
  assert.equal(running.horizontalOverflow, false);
  assert.equal(running.status, 'DG em andamento · total parcial');
  assert.equal(running.ping, '314 ms');
  assert.equal(running.lapClock, 'DG 12:32');
  await snapshot(process.env.AIKABR_OVERLAY_SMOKE_PNG);

  await click('history-toggle');
  await wait(150);
  const history = await view();
  assert.equal(history.historyHidden, false);
  assert.ok(win.getSize()[0] > 294 && win.getSize()[1] > 400);
  assert.equal(history.page, '1 / 2');
  assert.equal(history.rows.length, 5);
  assert.equal(history.rows[0][0], 'DG 7\nEm andamento');
  assert.match(history.rows[0][1], /^12:3[2-5]$/);
  assert.equal(history.rows[0][2], '1.137.256 G');
  assert.deepEqual(history.rows[1], ['DG 6\nParcial', '03:00', '1.137.261 G', '1.023.534 G']);
  assert.equal(history.horizontalOverflow, false);
  assert.equal(history.historyOverflow, false);
  await snapshot(process.env.AIKABR_OVERLAY_HISTORY_SMOKE_PNG);

  await click('history-older');
  const older = await view();
  assert.equal(older.page, '2 / 2');
  assert.equal(older.rows.length, 2);
  assert.equal(older.rows.at(-1)[0], 'DG 1');
  await click('history-newer');
  assert.equal((await view()).page, '1 / 2');
  await click('history-toggle');
  await wait(150);
  assert.deepEqual(win.getSize(), [294, 203]);
  assert.equal((await view()).historyHidden, true);

  win.webContents.send('overlay:state', { ...active, startedAt: Date.now() - 2000, leopoldGold: 0, taxedGold: 0 });
  await wait(150);
  assert.match((await view()).clock, /^01:00:0[0-4]$/);
  assert.equal((await view()).leopold, running.leopold);
  win.webContents.send('overlay:state', {
    ...active, phase: 'finished', startedAt: now - 182268, endedAt: now, elapsedMs: 182268,
  });
  await wait(80);
  const left = await view();
  assert.equal(left.status, 'DG encerrada · total parcial');
  assert.equal(left.lapClock, 'DG 03:02');
  assert.match(left.clock, /^01:00:0[0-4]$/);
  win.webContents.send('overlay:state', {
    ...active, phase: 'exit-observed', startedAt: null, endedAt: null, elapsedMs: 0,
  });
  await wait(80);
  const lateExit = await view();
  assert.equal(lateExit.status, 'Saída observada · entrada fora da captura');
  assert.equal(lateExit.lapClock, null);
  assert.equal(lateExit.sessions, '6 DGs');
  win.webContents.send('overlay:state', {
    ...active, status: 'game-closed', phase: 'finished', elapsedMs: 182268,
    bank: { ...active.bank, endedAt: now + 900000 },
  });
  await wait(80);
  const ended = await view();
  assert.equal(ended.status, 'Sessão encerrada');
  assert.equal(ended.clock, '01:15:00');
  assert.equal(ended.rate, '4,8 DG/h');
  console.log(JSON.stringify({ initial, running, history, older, ended }));
}

app.whenReady().then(testWindow).then(
  () => app.exit(0),
  error => { console.error(error); app.exit(1); },
);
