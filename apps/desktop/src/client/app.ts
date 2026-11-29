/**
 * 对话客户端：只依赖 preload 暴露的启动桥与本机 WebSocket。
 * DOM 全部用 textContent 构建；不接触 Node / Electron API。
 */

import {
  assistantTextOf,
  buildTimeline,
  countToolCards,
  type TimelineEntry,
  type ToolCard,
} from './timeline.js';
import {
  RendererProtocolClient,
  type ServerRequest,
} from './protocol.js';
import {
  applySessionEvent,
  createSessionState,
  mergeSessionSummaries,
  type ClientSessionState,
} from './state.js';
import {
  basename,
  diffLines,
  formatJson,
  formatTime,
  isNearBottom,
  pluginDescription,
  riskLabel,
  sessionTitle,
  shortId,
  statusLabel,
  toolStatusLabel,
} from './format.js';
import {
  bindSplitter,
  clampSessions,
  clampSidebar,
  PLUGINS_MIN,
  readSize,
  SESSIONS_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  MAIN_MIN,
  SPLITTER_SIZE,
  writeSize,
} from './layout.js';
import type {
  ApprovalResponse,
  ApprovalView,
  PluginInfo,
  SessionEvent,
  SessionSummary,
  SubscribeResult,
} from './types.js';

interface HostEndpoint {
  url: string;
  token: string;
  pid: number;
}

interface HostSnapshot {
  state: string;
  endpoint?: HostEndpoint;
  restarts: number;
  lastError?: string;
  pid?: number;
}

interface Bootstrap {
  protocolVersion: number;
  appVersion: string;
  dataDir: string;
  host: HostSnapshot;
}

interface Bridge {
  bootstrap(): Promise<Bootstrap>;
  onHostState(callback: (snapshot: HostSnapshot) => void): () => void;
}

interface ClientStatus {
  connected: boolean;
  connecting: boolean;
  hostState: string;
  hostPid: number;
  protocolVersion: number;
  pluginCount: number;
  sessionId: string;
  sessionCount: number;
  sessionIds: string[];
  messageCount: number;
  toolCards: number;
  toolStatuses: string[];
  approvalOpen: boolean;
  approvalTool: string;
  running: boolean;
  assistantText: string;
  diffText: string;
  lastError: string;
}

declare global {
  interface Window {
    once?: Bridge;
    __onceStatus?: ClientStatus;
  }
}

const els = {
  dataDir: byId('data-dir'),
  sessionsPanel: byId('sessions-panel'),
  pluginsPanel: byId('plugins-panel'),
  sidebarResizer: byId('sidebar-resizer'),
  sessionsResizer: byId('sessions-resizer'),
  newSession: byId<HTMLButtonElement>('new-session'),
  sessionCount: byId('session-count'),
  sessionList: byId<HTMLUListElement>('session-list'),
  sessionEmpty: byId('session-empty'),
  pluginCount: byId('plugin-count'),
  pluginList: byId<HTMLUListElement>('plugin-list'),
  hostDot: byId('host-dot'),
  hostState: byId('host-state'),
  hostPid: byId('host-pid'),
  chatTitle: byId('chat-title'),
  chatMeta: byId('chat-meta'),
  sessionStatus: byId('session-status'),
  cancelTurn: byId<HTMLButtonElement>('cancel-turn'),
  banner: byId('banner'),
  messages: byId('messages'),
  emptyState: byId('empty-state'),
  composer: byId<HTMLFormElement>('composer'),
  input: byId<HTMLTextAreaElement>('input'),
  send: byId<HTMLButtonElement>('send'),
  approvalBackdrop: byId('approval-backdrop'),
  approvalTitle: byId('approval-title'),
  approvalRisk: byId('approval-risk'),
  approvalTool: byId('approval-tool'),
  approvalDetail: byId('approval-detail'),
  approvalDiff: byId<HTMLPreElement>('approval-diff'),
  approvalJson: byId<HTMLPreElement>('approval-json'),
  approveOnce: byId<HTMLButtonElement>('approve-once'),
  approveSession: byId<HTMLButtonElement>('approve-session'),
  deny: byId<HTMLButtonElement>('deny'),
};

let boot: Bootstrap = {
  protocolVersion: 1,
  appVersion: '0.0.0',
  dataDir: '',
  host: { state: 'stopped', restarts: 0 },
};
let host: HostSnapshot = boot.host;
let endpoint: HostEndpoint | undefined;
let client: RendererProtocolClient | undefined;
let generation = 0;
let connected = false;
let connecting = false;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let sessions: SessionSummary[] = [];
let plugins: PluginInfo[] = [];
let currentSessionId: string | undefined;
let session: ClientSessionState | undefined;
let lastTurnId: string | undefined;
let bannerText = '';
let approval: { view: ApprovalView } | undefined;
let renderedApprovalId: string | undefined;
const approvals = new Map<string, { promise: Promise<ApprovalResponse>; resolve: (value: ApprovalResponse) => void }>();
let renderQueued = false;
let stickToBottom = true;

wire();
publishStatus([]);
renderAll();
start();

async function start(): Promise<void> {
  if (!window.once) {
    bannerText = 'preload 未加载，无法取得宿主信息';
    renderAll();
    return;
  }
  window.once.onHostState(applyHostSnapshot);
  try {
    boot = await window.once.bootstrap();
  } catch (err) {
    bannerText = `读取启动信息失败：${messageOf(err)}`;
    renderAll();
    return;
  }
  els.dataDir.textContent = boot.dataDir;
  els.dataDir.title = boot.dataDir;
  applyHostSnapshot(boot.host);
  renderAll();
}

function wire(): void {
  wireLayout();
  els.newSession.addEventListener('click', () => void createSession());
  els.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitTurn();
  });
  els.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    els.composer.requestSubmit();
  });
  els.input.addEventListener('input', autosize);
  els.messages.addEventListener('scroll', () => {
    stickToBottom = isNearBottom(els.messages);
  });
  els.cancelTurn.addEventListener('click', () => void cancelTurn());
  els.sessionList.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-session-id]');
    const id = target?.dataset['sessionId'];
    if (id) void selectSession(id);
  });
  els.approveOnce.addEventListener('click', () => decide(true, 'once'));
  els.approveSession.addEventListener('click', () => decide(true, 'session'));
  els.deny.addEventListener('click', () => decide(false, undefined, '用户拒绝'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && approval) decide(false, undefined, '用户关闭审批');
  });
}

// ---- 分栏尺寸 ----

/** 侧栏 / 对话区 / 插件栏：拖动分割线调整，双击恢复默认，尺寸记在 localStorage。 */
function wireLayout(): void {
  const sidebarKey = 'once.layout.sidebar-width';
  const sessionsKey = 'once.layout.sessions-height';
  let sidebarWidth = SIDEBAR_DEFAULT;
  const applySidebar = (width: number): void => {
    sidebarWidth = clampSidebar(width, window.innerWidth);
    document.documentElement.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
    setSeparatorValue(
      els.sidebarResizer,
      sidebarWidth,
      SIDEBAR_MIN,
      Math.max(SIDEBAR_MIN, window.innerWidth - MAIN_MIN - SPLITTER_SIZE),
    );
  };
  const available = (): number =>
    els.sessionsPanel.offsetHeight + els.pluginsPanel.offsetHeight + SPLITTER_SIZE;
  const applySessions = (height: number): void => {
    const value = clampSessions(height, available());
    els.sessionsPanel.style.flexBasis = `${value}px`;
    setSeparatorValue(
      els.sessionsResizer,
      value,
      SESSIONS_MIN,
      Math.max(SESSIONS_MIN, available() - PLUGINS_MIN),
    );
  };

  applySidebar(readSize(sidebarKey) ?? SIDEBAR_DEFAULT);
  const sessions = readSize(sessionsKey);
  if (sessions !== undefined) applySessions(sessions);

  bindSplitter(els.sidebarResizer, {
    axis: 'x',
    current: () => sidebarWidth,
    apply: applySidebar,
    onChange: () => writeSize(sidebarKey, sidebarWidth),
  });
  bindSplitter(els.sessionsResizer, {
    axis: 'y',
    current: () => els.sessionsPanel.offsetHeight,
    apply: applySessions,
    onChange: () => writeSize(sessionsKey, els.sessionsPanel.offsetHeight),
  });

  els.sidebarResizer.addEventListener('dblclick', () => {
    writeSize(sidebarKey, undefined);
    applySidebar(SIDEBAR_DEFAULT);
  });
  els.sessionsResizer.addEventListener('dblclick', () => {
    writeSize(sessionsKey, undefined);
    els.sessionsPanel.style.flexBasis = '';
    setSeparatorValue(
      els.sessionsResizer,
      els.sessionsPanel.offsetHeight,
      SESSIONS_MIN,
      Math.max(SESSIONS_MIN, available() - PLUGINS_MIN),
    );
  });
  window.addEventListener('resize', () => {
    applySidebar(sidebarWidth);
    if (els.sessionsPanel.style.flexBasis !== '') applySessions(els.sessionsPanel.offsetHeight);
  });
}

function setSeparatorValue(element: HTMLElement, value: number, min: number, max: number): void {
  element.setAttribute('aria-valuenow', String(value));
  element.setAttribute('aria-valuemin', String(min));
  element.setAttribute('aria-valuemax', String(max));
}

// ---- 宿主快照与连接 ----

function applyHostSnapshot(snapshot: HostSnapshot): void {
  host = snapshot;
  if (snapshot.endpoint) {
    const next = snapshot.endpoint;
    const changed =
      !endpoint || endpoint.url !== next.url || endpoint.token !== next.token;
    endpoint = next;
    if (changed) void connect(next);
  } else {
    endpoint = undefined;
    resetConnection();
  }
  scheduleRender();
}

async function connect(target: HostEndpoint): Promise<void> {
  const my = ++generation;
  connecting = true;
  bannerText = '';
  scheduleRender();
  try {
    const next = await RendererProtocolClient.connect(target.url, target.token, {
      client: { name: 'once-desktop', version: boot.appVersion, capabilities: ['approval'] },
      protocolVersion: boot.protocolVersion,
    });
    if (my !== generation) {
      next.close();
      return;
    }
    client = next;
    connected = true;
    connecting = false;
    plugins = next.initialized?.plugins ?? [];
    next.onNotification(handleNotification);
    next.onRequest(handleServerRequest);
    next.onClose(() => {
      if (client !== next) return;
      client = undefined;
      connected = false;
      scheduleReconnect();
      scheduleRender();
    });
    await refreshSessions();
    if (currentSessionId) await restoreSession(currentSessionId);
    scheduleRender();
  } catch (err) {
    if (my !== generation) return;
    client = undefined;
    connected = false;
    connecting = false;
    bannerText = `连接宿主失败：${messageOf(err)}`;
    scheduleReconnect();
    scheduleRender();
  }
}

function resetConnection(): void {
  generation += 1;
  const previous = client;
  client = undefined;
  connected = false;
  connecting = false;
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
  cancelApprovals('宿主已断开');
  if (previous) previous.close();
}

function cancelApprovals(reason: string): void {
  for (const [requestId, entry] of approvals) {
    approvals.delete(requestId);
    entry.resolve({ allowed: false, reason });
  }
  approval = undefined;
}

function scheduleReconnect(): void {
  if (reconnectTimer !== undefined || !endpoint) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    if (endpoint && !connected && !connecting) void connect(endpoint);
  }, 1_000);
}

// ---- 会话 ----

async function refreshSessions(): Promise<void> {
  const active = client;
  if (!active) return;
  try {
    const result = await active.request<{ sessions: SessionSummary[] }>('session.list', {});
    if (active !== client) return;
    sessions = mergeSessionSummaries(
      result.sessions,
      session ? { id: session.id, cwd: session.cwd, model: session.model } : undefined,
      sessions,
      Date.now(),
    );
  } catch (err) {
    if (active !== client) return;
    bannerText = `读取会话列表失败：${messageOf(err)}`;
  }
  scheduleRender();
}

async function createSession(): Promise<void> {
  const active = client;
  if (!active) return;
  try {
    const result = await active.request<{ sessionId: string }>('session.create', {});
    await attachSession(result.sessionId);
    await refreshSessions();
    els.input.focus();
  } catch (err) {
    bannerText = `创建会话失败：${messageOf(err)}`;
    scheduleRender();
  }
}

async function selectSession(id: string): Promise<void> {
  if (id === currentSessionId) return;
  await attachSession(id);
}

async function restoreSession(id: string): Promise<void> {
  await attachSession(id);
}

async function attachSession(id: string): Promise<void> {
  const active = client;
  if (!active) return;
  cancelApprovals('切换会话');
  try {
    if (currentSessionId && currentSessionId !== id) {
      await active.request('session.unsubscribe', { sessionId: currentSessionId }).catch(() => undefined);
    }
    const result = await subscribeSession(active, id);
    if (active !== client) return;
    const summary = sessions.find((item) => item.id === id);
    currentSessionId = id;
    stickToBottom = true;
    session = createSessionState({
      id,
      cwd: summary?.cwd ?? '',
      model: result.model,
      snapshot: result.snapshot,
    });
    // 新会话的 session.created 可能还没落盘，先放进侧栏；refreshSessions 会保留当前会话。
    sessions = mergeSessionSummaries(
      sessions,
      { id: session.id, cwd: session.cwd, model: session.model },
      sessions,
      Date.now(),
    );
    if (result.snapshot.pendingApproval) requestApproval(result.snapshot.pendingApproval);
    bannerText = '';
    scheduleRender();
  } catch (err) {
    if (active !== client) return;
    currentSessionId = undefined;
    session = undefined;
    bannerText = `打开会话失败：${messageOf(err)}`;
    scheduleRender();
  }
}

/**
 * 同一宿主内会话可能仍在 hub 中：先 subscribe；只有未知会话（宿主重启后）才 resume。
 * 直接 resume 会与内核中已存在的句柄冲突。
 */
async function subscribeSession(
  active: RendererProtocolClient,
  sessionId: string,
): Promise<SubscribeResult> {
  try {
    return await active.request<SubscribeResult>('session.subscribe', { sessionId });
  } catch (first) {
    try {
      await active.request('session.resume', { sessionId });
    } catch (resumeError) {
      throw resumeError instanceof Error ? resumeError : first;
    }
    return active.request<SubscribeResult>('session.subscribe', { sessionId });
  }
}

async function submitTurn(): Promise<void> {
  const active = client;
  const current = session;
  const text = els.input.value.trim();
  if (!active || !current || !connected) return;
  if (current.status === 'running') return;
  if (text === '') return;
  try {
    const result = await active.request<{ turnId: string }>('turn.submit', {
      sessionId: current.id,
      input: text,
    });
    if (active !== client) return;
    lastTurnId = result.turnId;
    if (session && session.id === current.id) session = { ...session, status: 'running' };
    stickToBottom = true;
    els.input.value = '';
    autosize();
    scheduleRender();
  } catch (err) {
    bannerText = `提交失败：${messageOf(err)}`;
    scheduleRender();
  }
}

async function cancelTurn(): Promise<void> {
  const active = client;
  if (!active || !lastTurnId) return;
  try {
    await active.request('turn.cancel', { turnId: lastTurnId });
  } catch (err) {
    bannerText = `取消失败：${messageOf(err)}`;
    scheduleRender();
  }
}

// ---- 通知与服务端请求 ----

function handleNotification(message: Record<string, unknown>): void {
  const method = message['method'];
  const params = message['params'];
  if (method === 'event' && isRecord(params)) {
    handleEvent(params as unknown as SessionEvent);
    return;
  }
  if (method === 'plugins.changed' && isRecord(params)) {
    upsertPlugin(params);
    scheduleRender();
    return;
  }
  if (method === 'approval.cancelled' && isRecord(params)) {
    const requestId = params['requestId'];
    if (typeof requestId === 'string') {
      const reason = typeof params['reason'] === 'string' ? params['reason'] : '审批已取消';
      resolveApproval(requestId, { allowed: false, reason });
    }
  }
}

function handleEvent(event: SessionEvent): void {
  if (!session || event.sessionId !== session.id) return;
  if (event.type === 'turn.started' && typeof event.turnId === 'string') {
    lastTurnId = event.turnId;
  }
  session = applySessionEvent(session, event);
  if (event.type === 'turn.finished') {
    lastTurnId = undefined;
    cancelApprovals('turn 已结束');
    void refreshSessions();
  }
  scheduleRender();
}

function upsertPlugin(params: Record<string, unknown>): void {
  const id = params['id'];
  if (typeof id !== 'string') return;
  const state = typeof params['state'] === 'string' ? params['state'] : 'unknown';
  const lastError = typeof params['lastError'] === 'string' ? params['lastError'] : undefined;
  const existing = plugins.find((plugin) => plugin.id === id);
  const next: PluginInfo = {
    ...(existing ?? { id }),
    id,
    state,
    ...(lastError !== undefined ? { lastError } : {}),
  };
  plugins = existing
    ? plugins.map((plugin) => (plugin.id === id ? next : plugin))
    : [...plugins, next].sort((a, b) => a.id.localeCompare(b.id));
}

function handleServerRequest(request: ServerRequest): Promise<ApprovalResponse> | unknown {
  if (request.method !== 'approval.request') {
    throw new Error(`不支持的请求: ${request.method}`);
  }
  const view = request.params as ApprovalView | undefined;
  if (!view || typeof view.requestId !== 'string') {
    throw new Error('审批参数无效');
  }
  return requestApproval(view);
}

function requestApproval(view: ApprovalView): Promise<ApprovalResponse> {
  const existing = approvals.get(view.requestId);
  if (existing) return existing.promise;
  let resolve!: (value: ApprovalResponse) => void;
  const promise = new Promise<ApprovalResponse>((resolver) => {
    resolve = resolver;
  });
  approvals.set(view.requestId, { promise, resolve });
  approval = { view };
  scheduleRender();
  return promise;
}

function resolveApproval(requestId: string, response: ApprovalResponse): void {
  const entry = approvals.get(requestId);
  if (entry) {
    approvals.delete(requestId);
    entry.resolve(response);
  }
  if (approval?.view.requestId === requestId) approval = undefined;
  scheduleRender();
}

function decide(
  allowed: boolean,
  scope: 'once' | 'session' | undefined,
  reason?: string,
): void {
  if (!approval) return;
  resolveApproval(approval.view.requestId, {
    allowed,
    ...(scope ? { scope } : {}),
    ...(reason ? { reason } : {}),
  });
}

// ---- 渲染 ----

function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  const run = (): void => {
    renderQueued = false;
    renderAll();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

function renderAll(): void {
  const timeline = session ? buildTimeline(session) : [];
  renderSidebar();
  renderChat(timeline);
  renderApproval();
  renderBanner();
  publishStatus(timeline);
  updateComposer();
}

function renderSidebar(): void {
  els.sessionCount.textContent = String(sessions.length);
  els.sessionEmpty.hidden = sessions.length > 0;
  clear(els.sessionList);
  for (const summary of sessions) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'session-item';
    button.dataset['sessionId'] = summary.id;
    if (summary.id === currentSessionId) button.classList.add('active');
    const title = document.createElement('span');
    title.className = 'session-title';
    title.textContent = sessionTitle(summary);
    const meta = document.createElement('span');
    meta.className = 'session-meta';
    meta.textContent = `${formatTime(summary.updatedAt)} · ${summary.model}`;
    button.append(title, meta);
    item.append(button);
    els.sessionList.append(item);
  }

  els.pluginCount.textContent = String(plugins.length);
  clear(els.pluginList);
  const ordered = [...plugins].sort((a, b) => {
    const activeA = a.state === 'active' ? 0 : 1;
    const activeB = b.state === 'active' ? 0 : 1;
    return activeA - activeB || a.id.localeCompare(b.id);
  });
  for (const plugin of ordered) {
    const item = document.createElement('li');
    item.className = 'plugin';
    item.title = plugin.lastError ?? plugin.source ?? plugin.id;
    const dot = document.createElement('span');
    dot.className = `plugin-dot state-${plugin.state}`;
    const body = document.createElement('span');
    body.className = 'plugin-body';
    const head = document.createElement('span');
    head.className = 'plugin-head';
    const name = document.createElement('span');
    name.className = 'plugin-name';
    name.textContent = plugin.id.replace(/^@once\/(plugin-)?/, '');
    head.append(name);
    if (plugin.builtin) {
      const tag = document.createElement('span');
      tag.className = 'plugin-tag';
      tag.textContent = '内置';
      head.append(tag);
    }
    body.append(head);
    const description = pluginDescription(plugin.id);
    if (description) {
      const desc = document.createElement('span');
      desc.className = 'plugin-desc';
      desc.textContent = description;
      body.append(desc);
    }
    item.append(dot, body);
    els.pluginList.append(item);
  }

  els.hostState.textContent = host.state;
  els.hostPid.textContent = host.endpoint ? `pid ${host.endpoint.pid}` : '';
  els.hostDot.className = `dot host-${host.state}${connected ? ' live' : ''}`;
}

function renderChat(timeline: readonly TimelineEntry[]): void {
  const openDetails = new Set<string>();
  for (const element of Array.from(
    els.messages.querySelectorAll<HTMLDetailsElement>('details[data-key][open]'),
  )) {
    const key = element.dataset['key'];
    if (key) openDetails.add(key);
  }
  els.emptyState.hidden = session !== undefined;
  if (!els.emptyState.isConnected) els.messages.append(els.emptyState);
  els.chatTitle.textContent = session
    ? session.cwd
      ? basename(session.cwd)
      : shortId(session.id)
    : '未选择会话';
  els.chatMeta.textContent = session
    ? `${session.model || '—'} · ${session.cwd || '默认工作目录'} · ${session.messages.length} 条消息`
    : connected
      ? '宿主已连接；新建或选择左侧会话开始'
      : '等待宿主连接…';
  els.sessionStatus.textContent = statusLabel(session?.status, session?.status === 'running');
  els.sessionStatus.className = `badge status-${session?.status ?? 'idle'}`;
  els.cancelTurn.hidden = session?.status !== 'running';

  clear(els.messages);
  els.messages.append(els.emptyState);
  for (const entry of timeline) els.messages.append(renderEntry(entry, openDetails));
  if (stickToBottom) els.messages.scrollTop = els.messages.scrollHeight;
}

function renderEntry(entry: TimelineEntry, openDetails: ReadonlySet<string>): HTMLElement {
  if (entry.kind === 'user') {
    const section = document.createElement('section');
    section.className = 'message user';
    section.append(roleLabel('你'), textBlock(entry.text, 'message-text'));
    return section;
  }
  if (entry.kind === 'assistant') {
    const section = document.createElement('section');
    section.className = `message assistant${entry.streaming ? ' streaming' : ''}`;
    section.append(roleLabel('once'));
    if (entry.reasoning.trim() !== '') {
      const key = `reasoning-${entry.key}`;
      const details = document.createElement('details');
      details.className = 'reasoning';
      details.dataset['key'] = key;
      details.open = openDetails.has(key);
      const summary = document.createElement('summary');
      summary.textContent = '思考过程';
      const pre = document.createElement('pre');
      pre.textContent = entry.reasoning;
      details.append(summary, pre);
      section.append(details);
    }
    section.append(textBlock(entry.text, 'message-text'));
    return section;
  }
  return renderToolCard(entry.card, openDetails);
}

function renderToolCard(card: ToolCard, openDetails: ReadonlySet<string>): HTMLElement {
  const article = document.createElement('article');
  article.className = `tool-card status-${card.status}`;
  article.dataset['callId'] = card.callId;
  const head = document.createElement('header');
  head.className = 'tool-head';
  const name = document.createElement('span');
  name.className = 'tool-name';
  name.textContent = card.name;
  const state = document.createElement('span');
  state.className = 'tool-state';
  state.textContent = toolStatusLabel(card.status);
  head.append(name, state);
  article.append(head);
  if (card.inputJson.trim() !== '') {
    const key = `tool-input-${card.callId}`;
    const details = document.createElement('details');
    details.className = 'tool-input';
    details.dataset['key'] = key;
    details.open = openDetails.has(key);
    const summary = document.createElement('summary');
    summary.textContent = '参数';
    const pre = document.createElement('pre');
    pre.textContent = card.inputJson;
    details.append(summary, pre);
    article.append(details);
  }
  if (card.result !== undefined) {
    const pre = document.createElement('pre');
    pre.className = 'tool-result';
    pre.textContent = clamp(card.result, 4_000);
    article.append(pre);
  }
  return article;
}

function renderApproval(): void {
  const view = approval?.view;
  els.approvalBackdrop.hidden = view === undefined;
  if (!view) {
    renderedApprovalId = undefined;
    return;
  }
  els.approvalTool.textContent = view.tool.name;
  els.approvalRisk.textContent = riskLabel(view.risk, view.tool.annotations?.risk);
  els.approvalRisk.className = `badge risk risk-${view.risk ?? view.tool.annotations?.risk ?? 'unknown'}`;
  const preview = view.preview;
  const detail = preview ? [preview.title, preview.detail].filter(Boolean).join(' · ') : '';
  els.approvalDetail.textContent = detail;
  const diff = preview?.diff ?? '';
  els.approvalDiff.hidden = diff === '';
  clear(els.approvalDiff);
  if (diff !== '') {
    for (const line of diffLines(diff)) {
      const span = document.createElement('span');
      span.className = `diff-line diff-${line.kind}`;
      span.textContent = `${line.text}\n`;
      els.approvalDiff.append(span);
    }
  }
  els.approvalJson.textContent = formatJson(view.input);

  if (renderedApprovalId !== view.requestId) {
    renderedApprovalId = view.requestId;
    els.approveOnce.focus();
  }
}

function renderBanner(): void {
  const text =
    bannerText ||
    (host.state === 'failed'
      ? `宿主失败：${host.lastError ?? '未知原因'}`
      : host.state === 'restarting'
        ? '宿主重启中，稍后自动重连…'
        : host.state === 'starting'
          ? '宿主启动中…'
          : !connected && endpoint
            ? '正在连接宿主…'
            : '');
  els.banner.hidden = text === '';
  els.banner.textContent = text;
  els.banner.className = `banner${host.state === 'failed' ? ' error' : ''}`;
}

function publishStatus(timeline: readonly TimelineEntry[]): void {
  window.__onceStatus = {
    connected,
    connecting,
    hostState: host.state,
    hostPid: host.endpoint?.pid ?? 0,
    protocolVersion: client?.initialized?.protocolVersion ?? 0,
    pluginCount: plugins.length,
    sessionId: currentSessionId ?? '',
    sessionCount: sessions.length,
    sessionIds: sessions.map((item) => item.id),
    messageCount: session?.messages.length ?? 0,
    toolCards: countToolCards(timeline),
    toolStatuses: timeline
      .filter((entry): entry is Extract<TimelineEntry, { kind: 'tool' }> => entry.kind === 'tool')
      .map((entry) => entry.card.status),
    approvalOpen: approval !== undefined,
    approvalTool: approval?.view.tool.name ?? '',
    running: session?.status === 'running',
    assistantText: assistantTextOf(timeline),
    diffText: approval?.view.preview?.diff ?? '',
    lastError: bannerText || host.lastError || '',
  };
}

function updateComposer(): void {
  const disabled = !connected || !session || session.status === 'running';
  els.input.disabled = disabled;
  els.send.disabled = disabled;
  els.input.placeholder = !connected
    ? '等待宿主连接…'
    : !session
      ? '先新建或选择一个会话'
      : session.status === 'running'
        ? '正在运行，可取消当前 turn'
        : '给 once 一个任务…（Enter 发送，Shift+Enter 换行）';
}

function autosize(): void {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(els.input.scrollHeight, 180)}px`;
}

// ---- 小工具 ----

function roleLabel(text: string): HTMLElement {
  const label = document.createElement('span');
  label.className = 'role';
  label.textContent = text;
  return label;
}

function textBlock(text: string, className: string): HTMLElement {
  const element = document.createElement('div');
  element.className = className;
  element.textContent = text;
  if (text.trim() === '') element.classList.add('empty-text');
  return element;
}

function clamp(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（已截断 ${text.length - max} 字符）`;
}

function clear(element: Element): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少 DOM 元素 #${id}`);
  return element as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
