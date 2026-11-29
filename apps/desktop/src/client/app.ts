/**
 * 桌面渲染层 shell：只负责协议连接、会话折叠、审批路由与动作。
 * 布局与渲染由内置 workbench 通过 UiHost 契约接管；第一阶段不加载第三方 UI。
 */

import {
  applySessionEvent,
  createSessionState,
  mergeSessionSummaries,
  type ClientSessionState,
} from './state.js';
import { buildTimeline } from './timeline.js';
import { RendererProtocolClient, type ServerRequest } from './protocol.js';
import type {
  ApprovalResponse,
  ApprovalView,
  ModelsListResult,
  PluginConfigField,
  PluginInfo,
  ProviderModels,
  ProviderSetupInput,
  ProviderSetupResult,
  SessionEvent,
  SessionSummary,
  SubscribeResult,
} from './types.js';
import type {
  SidebarTab,
  UiActions,
  UiHost,
  UiSetupInput,
  UiState,
  UiWorkbench,
} from '@once/ui-sdk';
import { loadBuiltinWorkbench } from './ui/registry.js';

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

interface PluginCatalog {
  docs: Record<string, string>;
  plugins: Record<string, { config?: PluginConfigField[] }>;
}

interface PluginSettingsResult {
  values: Record<string, unknown>;
}

interface Bridge {
  bootstrap(): Promise<Bootstrap>;
  configureProvider(input: ProviderSetupInput): Promise<ProviderSetupResult>;
  pluginSettings(id: string): Promise<PluginSettingsResult>;
  savePluginSettings(id: string, values: Record<string, unknown>): Promise<PluginSettingsResult>;
  onHostState(callback: (snapshot: HostSnapshot) => void): () => void;
}

declare global {
  interface Window {
    once?: Bridge;
  }
}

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
let renderQueued = false;
let sidebarTab: SidebarTab = 'sessions';
let selectedPluginId: string | undefined;
let catalog: PluginCatalog | undefined;
let catalogPromise: Promise<PluginCatalog> | undefined;
let docsLoaded = false;
let docsBody = '';
let docsError = '';
let docsGeneration = 0;
let settingsOpenId: string | undefined;
let settingsLoaded = false;
let settingsSaving = false;
let settingsSaved = false;
let settingsValues: Record<string, unknown> = {};
let settingsError = '';
let settingsGeneration = 0;
const MODEL_STORAGE_KEY = 'once.model.selected';
const SETUP_DISMISSED_KEY = 'once.setup.dismissed';

let modelCatalog: ProviderModels[] = [];
let defaultModel = '';
let selectedModel = readStoredModel() ?? '';
let setupOpen = false;
let setupBusy = false;
let setupAutoOpened = false;
let setupError = '';
/** 引导保存后，宿主重启完成时把空会话切到新模型一次。 */
let pendingModel: string | undefined;

let workbench: UiWorkbench | undefined;

const actions: UiActions = {
  createSession,
  selectSession,
  submitTurn,
  cancelTurn,
  setSidebarTab,
  openPluginDoc,
  closeDocs,
  openPluginSettings,
  closePluginSettings,
  savePluginSettings,
  changeModel,
  openSetup,
  closeSetup,
  saveSetup,
  decide,
};
const uiHost: UiHost = { getState: snapshot, actions };

void bootApplication();

async function bootApplication(): Promise<void> {
  const root = document.getElementById('root');
  if (!root) return;
  try {
    const module = await loadBuiltinWorkbench();
    workbench = await module.mount(root, uiHost);
    // 提前读取插件目录：没有 README 的插件不进入列表，可配置插件带上设置项。
    void loadPluginCatalog().catch((err: unknown) => {
      bannerText = `读取插件目录失败：${messageOf(err)}`;
      scheduleRender();
    });
  } catch (err) {
    // 模板或 workbench 失败时保持启动器可见；shell 仍连接宿主，审批按拒绝兜底。
    console.error('[once] workbench 加载失败', err);
    root.textContent = `界面加载失败：${messageOf(err)}`;
  }
  await start();
}

async function start(): Promise<void> {
  if (!window.once) {
    bannerText = 'preload 未加载，无法取得宿主信息';
    scheduleRender();
    return;
  }
  window.once.onHostState(applyHostSnapshot);
  try {
    boot = await window.once.bootstrap();
  } catch (err) {
    bannerText = `读取启动信息失败：${messageOf(err)}`;
    scheduleRender();
    return;
  }
  applyHostSnapshot(boot.host);
  scheduleRender();
}

// ---- 状态快照 ----

function snapshot(): UiState {
  const timeline = session ? buildTimeline(session) : [];
  return {
    appVersion: boot.appVersion,
    dataDir: boot.dataDir,
    host: {
      state: host.state,
      restarts: host.restarts,
      ...(host.lastError !== undefined ? { lastError: host.lastError } : {}),
      ...(host.endpoint?.pid !== undefined ? { pid: host.endpoint.pid } : {}),
    },
    connected,
    connecting,
    protocolVersion: client?.initialized?.protocolVersion ?? 0,
    ...(session
      ? {
          session: {
            id: session.id,
            cwd: session.cwd,
            model: session.model,
            status: session.status,
            seq: session.seq,
            messages: session.messages,
            timeline,
          },
        }
      : {}),
    sessions,
    plugins: visiblePlugins(),
    ...(approval ? { approval: approval.view } : {}),
    banner: bannerText,
    modelCatalog,
    defaultModel,
    selectedModel,
    setup: { open: setupOpen, busy: setupBusy, error: setupError },
    docs: {
      ...(selectedPluginId !== undefined ? { openId: selectedPluginId } : {}),
      loaded: docsLoaded,
      markdown: docsBody,
      error: docsError,
    },
    settings: {
      ...(settingsOpenId !== undefined ? { openId: settingsOpenId } : {}),
      loaded: settingsLoaded,
      saving: settingsSaving,
      saved: settingsSaved,
      values: settingsValues,
      error: settingsError,
    },
    sidebarTab,
  };
}

/** 目录未加载时先展示全部；加载后只保留有 README 的插件，并带上声明的设置项。 */
function visiblePlugins(): PluginInfo[] {
  if (!catalog) return plugins;
  const visible: PluginInfo[] = [];
  for (const plugin of plugins) {
    if (catalog.docs[plugin.id] === undefined) continue;
    const config = catalog.plugins[plugin.id]?.config;
    visible.push(config && config.length > 0 ? { ...plugin, config } : plugin);
  }
  return visible;
}

function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  const run = (): void => {
    renderQueued = false;
    if (!workbench) return;
    try {
      workbench.render(snapshot());
    } catch (err) {
      // 渲染期异常不能让 shell 持续抛错；停用 workbench，审批随之为拒绝兜底。
      workbench = undefined;
      const root = document.getElementById('root');
      if (root) root.textContent = `界面渲染失败：${messageOf(err)}`;
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

// ---- 宿主快照与连接 ----

function applyHostSnapshot(next: HostSnapshot): void {
  host = next;
  if (next.endpoint) {
    const endpointNext = next.endpoint;
    const changed = !endpoint || endpoint.url !== endpointNext.url || endpoint.token !== endpointNext.token;
    endpoint = endpointNext;
    if (changed) void connect(endpointNext);
  } else {
    endpoint = undefined;
    resetConnection();
  }
  const failure = next.state === 'failed' ? (next.lastError ?? '') : '';
  if (failure !== '' && /keychain|钥匙串|环境变量|config|配置/i.test(failure) && !setupOpen) {
    setupAutoOpened = true;
    setupOpen = true;
    setupError = failure;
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
    await Promise.all([refreshSessions(), refreshModels()]);
    if (currentSessionId) await restoreSession(currentSessionId);
    maybeOpenSetup();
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

async function refreshModels(): Promise<void> {
  const active = client;
  if (!active) return;
  try {
    const result = await active.request<ModelsListResult>('models.list', {});
    if (active !== client) return;
    modelCatalog = result.providers;
    defaultModel = result.defaultModel;
    if (!session && selectedModel === '') selectedModel = defaultModel;
    maybeOpenSetup();
  } catch {
    // 宿主刚重启或协议版本较旧时可能暂时不可用；保留当前选项，不打断对话。
  }
  scheduleRender();
}

/** 没有已配置的 Provider 时自动弹出引导；用户主动关掉后不再重复打扰。 */
function maybeOpenSetup(): void {
  if (setupOpen || setupBusy || setupAutoOpened) return;
  if (hasConfiguredProvider()) return;
  if (storageGet(SETUP_DISMISSED_KEY) === '1') return;
  setupAutoOpened = true;
  openSetup();
}

function hasConfiguredProvider(): boolean {
  return modelCatalog.some((provider) => provider.configured && provider.models.length > 0);
}

async function createSession(): Promise<void> {
  const active = client;
  if (!active) return;
  try {
    const model = resolvedModel();
    const params = model === '' ? {} : { model };
    const result = await active.request<{ sessionId: string }>('session.create', params);
    await attachSession(result.sessionId);
    await refreshSessions();
    setSidebarTab('sessions');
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
    selectedModel = result.model;
    storageSet(MODEL_STORAGE_KEY, result.model);
    session = createSessionState({
      id,
      cwd: summary?.cwd ?? '',
      model: result.model,
      snapshot: result.snapshot,
    });
    // 刚配置完 Provider：空会话自动切到新模型；有历史则保持原模型，由用户显式切换。
    if (pendingModel !== undefined) {
      const target = pendingModel;
      pendingModel = undefined;
      if (result.model !== target && result.snapshot.messages.length === 0) {
        try {
          const changed = await active.request<{ model: string }>('session.setModel', {
            sessionId: id,
            model: target,
          });
          if (active !== client) return;
          if (session && session.id === id) session = { ...session, model: changed.model };
          selectedModel = changed.model;
          storageSet(MODEL_STORAGE_KEY, changed.model);
          sessions = sessions.map((item) =>
            item.id === id ? { ...item, model: changed.model, updatedAt: Date.now() } : item,
          );
        } catch {
          // 保持原模型；下拉框仍可手动切换。
        }
      }
    }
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

// ---- 模型选择与 Provider 引导 ----

function resolvedModel(): string {
  return session?.model || selectedModel || defaultModel;
}

async function changeModel(model: string): Promise<void> {
  if (model === '') {
    scheduleRender();
    return;
  }
  selectedModel = model;
  storageSet(MODEL_STORAGE_KEY, model);
  const active = client;
  const current = session;
  if (!active || !current || current.status === 'running') {
    scheduleRender();
    return;
  }
  try {
    const result = await active.request<{ model: string }>('session.setModel', {
      sessionId: current.id,
      model,
    });
    if (active !== client) return;
    if (session && session.id === current.id) session = { ...session, model: result.model };
    sessions = sessions.map((item) =>
      item.id === current.id ? { ...item, model: result.model, updatedAt: Date.now() } : item,
    );
  } catch (err) {
    selectedModel = current.model;
    storageSet(MODEL_STORAGE_KEY, current.model);
    bannerText = `切换模型失败：${messageOf(err)}`;
  }
  scheduleRender();
}

function openSetup(): void {
  setupOpen = true;
  setupError = '';
  scheduleRender();
}

function closeSetup(dismiss: boolean): void {
  hideSetup(dismiss);
}

function hideSetup(dismiss: boolean): void {
  setupOpen = false;
  setupError = '';
  if (dismiss) storageSet(SETUP_DISMISSED_KEY, '1');
  else storageRemove(SETUP_DISMISSED_KEY);
  scheduleRender();
}

async function saveSetup(input: UiSetupInput): Promise<boolean> {
  if (setupBusy) return false;
  const provider = input.provider;
  if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'custom') return false;
  const apiKey = input.apiKey.trim();
  if (apiKey === '') {
    setupError = '请输入 API Key';
    scheduleRender();
    return false;
  }
  let baseUrl: string | undefined;
  let model: string | undefined;
  if (provider === 'custom') {
    baseUrl = (input.baseUrl ?? '').trim();
    model = (input.model ?? '').trim();
    if (baseUrl === '') {
      setupError = '请填写 Base URL';
      scheduleRender();
      return false;
    }
    if (model === '') {
      setupError = '请填写模型名称';
      scheduleRender();
      return false;
    }
  }
  const bridge = window.once;
  if (!bridge?.configureProvider) {
    setupError = '当前版本不支持应用内配置，请编辑 ~/.once/config.json';
    scheduleRender();
    return false;
  }

  setupBusy = true;
  setupError = '';
  scheduleRender();
  try {
    const result = await bridge.configureProvider({
      provider,
      apiKey,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(model !== undefined ? { model } : {}),
    });
    if (result.model !== '') {
      selectedModel = result.model;
      storageSet(MODEL_STORAGE_KEY, result.model);
      if (session) pendingModel = result.model;
    }
    setupAutoOpened = true;
    hideSetup(false);
    bannerText = '配置已保存，正在重启宿主…';
    return true;
  } catch (err) {
    setupError = messageOf(err);
    return false;
  } finally {
    setupBusy = false;
    scheduleRender();
  }
}

function readStoredModel(): string | undefined {
  const value = storageGet(MODEL_STORAGE_KEY);
  return value !== null && value !== '' ? value : undefined;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 隐私模式下禁用存储：选择仍在本进程内有效。
  }
}

function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 同上。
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

async function submitTurn(text: string): Promise<boolean> {
  const active = client;
  const current = session;
  if (!active || !current || !connected) return false;
  if (current.status === 'running') return false;
  if (text === '') return false;
  try {
    const result = await active.request<{ turnId: string }>('turn.submit', {
      sessionId: current.id,
      input: text,
    });
    if (active !== client) return false;
    lastTurnId = result.turnId;
    if (session && session.id === current.id) session = { ...session, status: 'running' };
    scheduleRender();
    return true;
  } catch (err) {
    bannerText = `提交失败：${messageOf(err)}`;
    scheduleRender();
    return false;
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

// ---- 侧栏 tab 与插件说明 ----

function setSidebarTab(tab: SidebarTab): void {
  sidebarTab = tab;
  if (tab === 'sessions') {
    if (selectedPluginId) closeDocs();
    if (settingsOpenId) closePluginSettings();
  }
  scheduleRender();
}

function openPluginDoc(id: string): void {
  if (settingsOpenId) closePluginSettings();
  selectedPluginId = id;
  docsLoaded = false;
  docsBody = '';
  docsError = '';
  scheduleRender();
  void loadPluginDoc(id);
}

function closeDocs(): void {
  selectedPluginId = undefined;
  docsLoaded = false;
  docsBody = '';
  docsError = '';
  docsGeneration += 1;
  scheduleRender();
}

async function loadPluginDoc(id: string): Promise<void> {
  const generation = ++docsGeneration;
  try {
    const all = await loadPluginCatalog();
    if (generation !== docsGeneration || selectedPluginId !== id) return;
    docsBody = all.docs[id] ?? '';
    docsError = '';
    docsLoaded = true;
  } catch (err) {
    if (generation !== docsGeneration || selectedPluginId !== id) return;
    docsBody = '';
    docsError = messageOf(err);
    docsLoaded = true;
  }
  scheduleRender();
}

function openPluginSettings(id: string): void {
  const plugin = visiblePlugins().find((item) => item.id === id);
  if (!plugin?.config || plugin.config.length === 0) return;
  if (selectedPluginId) closeDocs();
  settingsOpenId = id;
  settingsLoaded = false;
  settingsSaving = false;
  settingsSaved = false;
  settingsValues = {};
  settingsError = '';
  scheduleRender();
  void loadPluginSettings(id);
}

function closePluginSettings(): void {
  settingsOpenId = undefined;
  settingsLoaded = false;
  settingsSaving = false;
  settingsSaved = false;
  settingsValues = {};
  settingsError = '';
  settingsGeneration += 1;
  scheduleRender();
}

async function loadPluginSettings(id: string): Promise<void> {
  const generation = ++settingsGeneration;
  try {
    const bridge = window.once;
    if (!bridge) throw new Error('桌面桥不可用');
    const result = await bridge.pluginSettings(id);
    if (generation !== settingsGeneration || settingsOpenId !== id) return;
    settingsValues = result.values;
    settingsError = '';
    settingsLoaded = true;
  } catch (err) {
    if (generation !== settingsGeneration || settingsOpenId !== id) return;
    settingsValues = {};
    settingsError = messageOf(err);
    settingsLoaded = true;
  }
  scheduleRender();
}

async function savePluginSettings(values: Readonly<Record<string, unknown>>): Promise<boolean> {
  const id = settingsOpenId;
  if (id === undefined || settingsSaving) return false;
  const generation = settingsGeneration;
  settingsSaving = true;
  settingsSaved = false;
  settingsError = '';
  scheduleRender();
  try {
    const bridge = window.once;
    if (!bridge) throw new Error('桌面桥不可用');
    const result = await bridge.savePluginSettings(id, { ...values });
    if (generation !== settingsGeneration || settingsOpenId !== id) return false;
    settingsValues = result.values;
    settingsSaving = false;
    settingsSaved = true;
  } catch (err) {
    if (generation !== settingsGeneration || settingsOpenId !== id) return false;
    settingsSaving = false;
    settingsError = messageOf(err);
    scheduleRender();
    return false;
  }
  scheduleRender();
  return true;
}

function loadPluginCatalog(): Promise<PluginCatalog> {
  if (catalog) return Promise.resolve(catalog);
  catalogPromise ??= fetch('/plugin-docs.json')
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<PluginCatalog>;
    })
    .then((loaded) => {
      catalog = loaded;
      scheduleRender();
      return loaded;
    })
    .catch((err: unknown) => {
      catalogPromise = undefined;
      throw err;
    });
  return catalogPromise;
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
    void refreshModels();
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
  if (event.type === 'session.model.changed' && typeof event.model === 'string') {
    const model = event.model;
    selectedModel = model;
    storageSet(MODEL_STORAGE_KEY, model);
    sessions = sessions.map((item) =>
      item.id === event.sessionId ? { ...item, model, updatedAt: Date.now() } : item,
    );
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

const approvals = new Map<
  string,
  { promise: Promise<ApprovalResponse>; resolve: (value: ApprovalResponse) => void }
>();

function requestApproval(view: ApprovalView): Promise<ApprovalResponse> {
  const existing = approvals.get(view.requestId);
  if (existing) return existing.promise;
  // 没有 workbench 就没有可用的审批界面；按拒绝处理，避免请求悬挂到宿主超时。
  if (!workbench) return Promise.resolve({ allowed: false, reason: '界面未加载' });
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

// ---- 小工具 ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
