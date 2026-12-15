const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  applySettings: settings => ipcRenderer.invoke('shell:settings', settings),
  getBackendStatus: () => ipcRenderer.invoke('backend:get-status'),
  retryBackend: () => ipcRenderer.invoke('backend:retry'),
  getAuthToken: () => ipcRenderer.invoke('auth:get-token'),
  onBackendStatus: callback => {
    const listener = (_event, status) => {
      try { callback(status); } catch { /* 渲染层回调异常不影响主进程 */ }
    };
    ipcRenderer.on('backend:status', listener);
    return () => ipcRenderer.removeListener('backend:status', listener);
  },
});
