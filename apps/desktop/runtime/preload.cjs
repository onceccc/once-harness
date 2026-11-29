'use strict';
/* 渲染层唯一的特权桥：只暴露启动快照与宿主状态订阅，不暴露任何 Node/Electron 能力。 */

const { contextBridge, ipcRenderer } = require('electron');

const HOST_STATE_CHANNEL = 'once:host-state';

contextBridge.exposeInMainWorld('once', {
  bootstrap: () => ipcRenderer.invoke('once:bootstrap'),
  onHostState: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('onHostState 需要回调函数');
    }
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on(HOST_STATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(HOST_STATE_CHANNEL, listener);
  },
});
