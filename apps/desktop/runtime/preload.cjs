'use strict';
/* 渲染层唯一的特权桥：只暴露启动快照、宿主状态订阅与受校验的 Provider 配置。 */

const { contextBridge, ipcRenderer } = require('electron');

const HOST_STATE_CHANNEL = 'once:host-state';

contextBridge.exposeInMainWorld('once', {
  bootstrap: () => ipcRenderer.invoke('once:bootstrap'),
  configureProvider: (input) => ipcRenderer.invoke('once:provider-setup', input),
  pluginSettings: (id) => ipcRenderer.invoke('once:plugin-settings', id),
  savePluginSettings: (id, values) => ipcRenderer.invoke('once:plugin-save-settings', id, values),
  onHostState: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('onHostState 需要回调函数');
    }
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on(HOST_STATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(HOST_STATE_CHANNEL, listener);
  },
});
