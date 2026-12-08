'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dungeonOverlay', {
  current: () => ipcRenderer.invoke('overlay:state'),
  capture: () => ipcRenderer.send('overlay:capture'),
  history: open => ipcRenderer.send('overlay:history', open),
  close: () => ipcRenderer.send('overlay:close'),
  onChange: callback => {
    ipcRenderer.on('overlay:state', (_event, state) => callback(state));
  },
});
