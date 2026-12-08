'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

const COMPACT = { width: 294, height: 203 };
const HISTORY = { width: 420, height: 496 };

function visibleBounds(position, size) {
  if (!Number.isInteger(position?.x) || !Number.isInteger(position?.y)) return size;
  const { workArea } = screen.getDisplayNearestPoint(position);
  return {
    ...size,
    x: Math.max(workArea.x, Math.min(position.x, workArea.x + workArea.width - size.width)),
    y: Math.max(workArea.y, Math.min(position.y, workArea.y + workArea.height - size.height)),
  };
}

function createWindow(position, visible = true) {
  const win = new BrowserWindow({
    ...visibleBounds(position, COMPACT),
    title: 'AIKABR · DG',
    frame: false, transparent: true, resizable: false, movable: true,
    maximizable: false, fullscreenable: false, hasShadow: false,
    alwaysOnTop: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'ui', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  if (visible) win.once('ready-to-show', () => win.showInactive());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  return win;
}

function resizeForHistory(win, open) {
  const [x, y] = win.getPosition();
  win.setBounds(visibleBounds({ x, y }, open ? HISTORY : COMPACT));
}

module.exports = { createWindow, resizeForHistory };
