'use strict';
/* 最小状态页：验证 preload → main → 宿主 WebSocket 的链路；对话 UI 属于 M3-02。 */

const status = {
  hostState: 'stopped',
  connected: false,
  protocolVersion: 0,
  pluginCount: 0,
  hostPid: 0,
  error: '',
};
window.__onceStatus = status;

const els = {
  host: document.getElementById('host-state'),
  ws: document.getElementById('ws-state'),
  pid: document.getElementById('host-pid'),
  protocol: document.getElementById('protocol'),
  plugins: document.getElementById('plugin-count'),
  dataDir: document.getElementById('data-dir'),
  detail: document.getElementById('detail'),
};

let boot = { protocolVersion: 1, appVersion: '0.0.0', dataDir: '', host: { state: 'stopped' } };
let socket;
let generation = 0;

function render() {
  els.host.textContent = status.hostState;
  els.ws.textContent = status.connected ? '已连接' : '未连接';
  els.pid.textContent = status.hostPid ? String(status.hostPid) : '—';
  els.protocol.textContent =
    status.connected && status.protocolVersion ? String(status.protocolVersion) : '—';
  els.plugins.textContent =
    status.connected ? String(status.pluginCount) : '—';
  els.detail.textContent = status.error;
  document.body.dataset.host = status.hostState;
  document.body.dataset.ws = status.connected ? 'connected' : 'disconnected';
}

function applySnapshot(snapshot) {
  status.hostState = snapshot?.state ?? 'stopped';
  status.hostPid = snapshot?.endpoint?.pid ?? 0;
  status.error = snapshot?.lastError ?? '';
  if (snapshot?.endpoint) openSocket(snapshot.endpoint);
  else closeSocket();
  render();
}

function openSocket(endpoint) {
  closeSocket();
  const current = ++generation;
  status.connected = false;
  status.protocolVersion = 0;
  status.pluginCount = 0;
  render();

  let ws;
  try {
    ws = new WebSocket(`${endpoint.url}?token=${encodeURIComponent(endpoint.token)}`);
  } catch (err) {
    status.error = `WebSocket 创建失败：${String(err)}`;
    render();
    return;
  }
  socket = ws;

  ws.onopen = () => {
    if (generation !== current) return;
    ws.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: boot.protocolVersion,
          client: {
            name: 'once-desktop-renderer',
            version: boot.appVersion,
            capabilities: [],
          },
        },
      }),
    );
  };

  ws.onmessage = (event) => {
    if (generation !== current) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || message.id !== 1) return;
    if (message.error) {
      status.error = message.error.message || 'initialize 失败';
      render();
      ws.close();
      return;
    }
    status.connected = true;
    status.error = '';
    status.protocolVersion = message.result?.protocolVersion ?? 0;
    status.pluginCount = Array.isArray(message.result?.plugins)
      ? message.result.plugins.length
      : 0;
    render();
  };

  ws.onerror = () => {
    if (generation !== current) return;
    status.error = 'WebSocket 连接失败';
    render();
  };

  ws.onclose = () => {
    if (generation !== current || socket !== ws) return;
    socket = undefined;
    status.connected = false;
    status.protocolVersion = 0;
    status.pluginCount = 0;
    render();
  };
}

function closeSocket() {
  generation += 1;
  const old = socket;
  socket = undefined;
  if (!old) return;
  old.onclose = null;
  old.onerror = null;
  old.onmessage = null;
  try {
    old.close();
  } catch {
    // 已关闭。
  }
  status.connected = false;
  status.protocolVersion = 0;
  status.pluginCount = 0;
}

async function start() {
  if (!window.once) {
    status.error = 'preload 未加载';
    render();
    return;
  }
  // 先订阅再取快照，避免错过两者之间的状态变化。
  window.once.onHostState(applySnapshot);
  boot = await window.once.bootstrap();
  els.dataDir.textContent = boot.dataDir || '—';
  els.dataDir.title = boot.dataDir || '';
  applySnapshot(boot.host);
}

start().catch((err) => {
  status.error = err && err.message ? err.message : String(err);
  render();
});
