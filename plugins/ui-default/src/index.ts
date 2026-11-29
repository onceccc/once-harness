/**
 * 内置默认 workbench：拥有桌面窗口内的布局与全部渲染。
 * 只通过 UiHost 读取快照、调用动作；不直接接触协议、Node 或 Electron。
 */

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
import { renderMarkdown } from './markdown.js';
import {
  bindSplitter,
  clampSidebar,
  MAIN_MIN,
  readSize,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  SPLITTER_SIZE,
  writeSize,
} from './layout.js';
import type {
  ClientStatus,
  UiHost,
  UiPluginConfigField,
  UiRenderContext,
  UiState,
  UiTimelineEntry,
  UiToolCard,
  UiWorkbench,
} from '@once/ui-sdk';
import { EntryRendererRegistry } from './registry.js';

export * from './format.js';
export * from './layout.js';
export * from './markdown.js';
export * from './registry.js';

export const id = '@once/plugin-ui-default';

const SIDEBAR_STORAGE_KEY = 'once.layout.sidebar-width';

const renderers = new EntryRendererRegistry();
renderers.register('user', (entry) => renderUserEntry(entry as Extract<UiTimelineEntry, { kind: 'user' }>));
renderers.register('assistant', (entry, ctx) =>
  renderAssistantEntry(entry as Extract<UiTimelineEntry, { kind: 'assistant' }>, ctx),
);
renderers.register('tool', (entry, ctx) =>
  renderToolEntry(entry as Extract<UiTimelineEntry, { kind: 'tool' }>, ctx),
);

interface Elements {
  root: HTMLElement;
  dataDir: HTMLElement;
  tabSessions: HTMLButtonElement;
  tabPlugins: HTMLButtonElement;
  sessionsPanel: HTMLElement;
  pluginsPanel: HTMLElement;
  sidebarResizer: HTMLElement;
  main: HTMLElement;
  docsView: HTMLElement;
  docsBack: HTMLButtonElement;
  docsTitle: HTMLElement;
  docsMeta: HTMLElement;
  docsBody: HTMLElement;
  settingsView: HTMLElement;
  settingsBack: HTMLButtonElement;
  settingsTitle: HTMLElement;
  settingsMeta: HTMLElement;
  settingsNotice: HTMLElement;
  settingsError: HTMLElement;
  settingsFields: HTMLElement;
  settingsSave: HTMLButtonElement;
  settingsCancel: HTMLButtonElement;
  newSession: HTMLButtonElement;
  sessionCount: HTMLElement;
  sessionList: HTMLUListElement;
  sessionEmpty: HTMLElement;
  pluginCount: HTMLElement;
  pluginList: HTMLUListElement;
  hostDot: HTMLElement;
  hostState: HTMLElement;
  hostPid: HTMLElement;
  chatTitle: HTMLElement;
  chatMeta: HTMLElement;
  sessionStatus: HTMLElement;
  cancelTurn: HTMLButtonElement;
  banner: HTMLElement;
  messages: HTMLElement;
  emptyState: HTMLElement;
  composer: HTMLFormElement;
  modelSelect: HTMLSelectElement;
  modelConfig: HTMLButtonElement;
  input: HTMLTextAreaElement;
  send: HTMLButtonElement;
  setupBackdrop: HTMLElement;
  setupProvider: HTMLSelectElement;
  setupKey: HTMLInputElement;
  setupBaseRow: HTMLElement;
  setupBase: HTMLInputElement;
  setupModelRow: HTMLElement;
  setupModel: HTMLInputElement;
  setupError: HTMLElement;
  setupSave: HTMLButtonElement;
  setupLater: HTMLButtonElement;
  approvalBackdrop: HTMLElement;
  approvalTitle: HTMLElement;
  approvalRisk: HTMLElement;
  approvalTool: HTMLElement;
  approvalDetail: HTMLElement;
  approvalDiff: HTMLPreElement;
  approvalJson: HTMLPreElement;
  approveOnce: HTMLButtonElement;
  approveSession: HTMLButtonElement;
  deny: HTMLButtonElement;
}

export async function mount(root: HTMLElement, host: UiHost): Promise<UiWorkbench> {
  installStyle();
  await mountTemplate(root);
  return createWorkbench(root, host);
}

function installStyle(): void {
  if (document.querySelector('link[data-once-ui-default]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.dataset['onceUiDefault'] = '';
  link.href = new URL('./style.css', import.meta.url).href;
  document.head.append(link);
}

async function mountTemplate(root: HTMLElement): Promise<void> {
  const response = await fetch(new URL('./template.html', import.meta.url));
  if (!response.ok) throw new Error(`读取界面模板失败：HTTP ${response.status}`);
  const parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
  const fragment = document.createDocumentFragment();
  for (const node of Array.from(parsed.body.childNodes)) {
    fragment.append(document.importNode(node, true));
  }
  if (fragment.childElementCount === 0) throw new Error('界面模板为空');
  root.append(fragment);
}

function createWorkbench(root: HTMLElement, host: UiHost): UiWorkbench {
  const els: Elements = {
    root,
    dataDir: byId('data-dir'),
    tabSessions: byId<HTMLButtonElement>('tab-sessions'),
    tabPlugins: byId<HTMLButtonElement>('tab-plugins'),
    sessionsPanel: byId('sessions-panel'),
    pluginsPanel: byId('plugins-panel'),
    sidebarResizer: byId('sidebar-resizer'),
    main: byId('main'),
    docsView: byId('docs-view'),
    docsBack: byId<HTMLButtonElement>('docs-back'),
    docsTitle: byId('docs-title'),
    docsMeta: byId('docs-meta'),
    docsBody: byId('docs-body'),
    settingsView: byId('settings-view'),
    settingsBack: byId<HTMLButtonElement>('settings-back'),
    settingsTitle: byId('settings-title'),
    settingsMeta: byId('settings-meta'),
    settingsNotice: byId('settings-notice'),
    settingsError: byId('settings-error'),
    settingsFields: byId('settings-fields'),
    settingsSave: byId<HTMLButtonElement>('settings-save'),
    settingsCancel: byId<HTMLButtonElement>('settings-cancel'),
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
    modelSelect: byId<HTMLSelectElement>('model-select'),
    modelConfig: byId<HTMLButtonElement>('model-config'),
    input: byId<HTMLTextAreaElement>('input'),
    send: byId<HTMLButtonElement>('send'),
    setupBackdrop: byId('setup-backdrop'),
    setupProvider: byId<HTMLSelectElement>('setup-provider'),
    setupKey: byId<HTMLInputElement>('setup-key'),
    setupBaseRow: byId('setup-base-row'),
    setupBase: byId<HTMLInputElement>('setup-base'),
    setupModelRow: byId('setup-model-row'),
    setupModel: byId<HTMLInputElement>('setup-model'),
    setupError: byId('setup-error'),
    setupSave: byId<HTMLButtonElement>('setup-save'),
    setupLater: byId<HTMLButtonElement>('setup-later'),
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

  let stickToBottom = true;
  let setupOpenSeen = false;
  let docsRenderedKey = '';
  let settingsRenderedKey = '';
  let renderedApprovalId: string | undefined;
  let modelSignature = '';

  wire(els, host);
  wireLayout(els);
  render(host.getState());

  function render(state: UiState): void {
    const timeline = state.session?.timeline ?? [];
    els.dataDir.textContent = state.dataDir;
    els.dataDir.title = state.dataDir;
    renderSidebar(els, state);
    renderDocs(els, state);
    renderSettings(els, state);
    renderChat(els, state, timeline);
    renderModelPicker(els, state);
    renderSetup(els, state);
    renderApproval(els, state);
    renderBanner(els, state);
    updateComposer(els, state);
    publishStatus(state, timeline);
  }

  function wire(els: Elements, host: UiHost): void {
    els.tabSessions.addEventListener('click', () => host.actions.setSidebarTab('sessions'));
    els.tabPlugins.addEventListener('click', () => host.actions.setSidebarTab('plugins'));
    els.docsBack.addEventListener('click', () => host.actions.closeDocs());
    els.settingsBack.addEventListener('click', () => host.actions.closePluginSettings());
    els.settingsCancel.addEventListener('click', () => host.actions.closePluginSettings());
    els.settingsSave.addEventListener('click', () => saveSettings(els, host));
    els.newSession.addEventListener('click', () => {
      void host.actions.createSession().then(() => els.input.focus());
    });
    els.modelSelect.addEventListener('change', () => {
      void host.actions.changeModel(els.modelSelect.value);
    });
    els.modelConfig.addEventListener('click', () => host.actions.openSetup());
    els.setupProvider.addEventListener('change', () => updateSetupFields(els));
    els.setupSave.addEventListener('click', () => void saveSetup(els, host));
    els.setupLater.addEventListener('click', () => host.actions.closeSetup(true));
    for (const input of [els.setupKey, els.setupBase, els.setupModel]) {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        void saveSetup(els, host);
      });
    }
    els.composer.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit(els, host);
    });
    els.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      els.composer.requestSubmit();
    });
    els.input.addEventListener('input', () => autosize(els));
    els.messages.addEventListener('scroll', () => {
      stickToBottom = isNearBottom(els.messages);
    });
    els.cancelTurn.addEventListener('click', () => void host.actions.cancelTurn());
    els.sessionList.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-session-id]');
      const sessionId = target?.dataset['sessionId'];
      if (sessionId) void host.actions.selectSession(sessionId);
    });
    els.pluginList.addEventListener('click', (event) => {
      const origin = event.target as HTMLElement | null;
      const settings = origin?.closest<HTMLElement>('[data-plugin-settings]');
      const settingsId = settings?.dataset['pluginSettings'];
      if (settingsId) {
        host.actions.openPluginSettings(settingsId);
        return;
      }
      const target = origin?.closest<HTMLElement>('[data-plugin-id]');
      const pluginId = target?.dataset['pluginId'];
      if (pluginId) host.actions.openPluginDoc(pluginId);
    });
    els.approveOnce.addEventListener('click', () => host.actions.decide(true, 'once'));
    els.approveSession.addEventListener('click', () => host.actions.decide(true, 'session'));
    els.deny.addEventListener('click', () => host.actions.decide(false, undefined, '用户拒绝'));
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const state = host.getState();
      if (state.setup.open) host.actions.closeSetup(true);
      else if (state.approval) host.actions.decide(false, undefined, '用户关闭审批');
      else if (state.settings.openId !== undefined) host.actions.closePluginSettings();
      else if (state.docs.openId !== undefined) host.actions.closeDocs();
    });
  }

  function wireLayout(els: Elements): void {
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

    applySidebar(readSize(SIDEBAR_STORAGE_KEY) ?? SIDEBAR_DEFAULT);
    bindSplitter(els.sidebarResizer, {
      axis: 'x',
      current: () => sidebarWidth,
      apply: applySidebar,
      onChange: () => writeSize(SIDEBAR_STORAGE_KEY, sidebarWidth),
    });
    els.sidebarResizer.addEventListener('dblclick', () => {
      writeSize(SIDEBAR_STORAGE_KEY, undefined);
      applySidebar(SIDEBAR_DEFAULT);
    });
    window.addEventListener('resize', () => applySidebar(sidebarWidth));
  }

  function renderSidebar(els: Elements, state: UiState): void {
    els.tabSessions.classList.toggle('active', state.sidebarTab === 'sessions');
    els.tabSessions.setAttribute('aria-selected', String(state.sidebarTab === 'sessions'));
    els.tabPlugins.classList.toggle('active', state.sidebarTab === 'plugins');
    els.tabPlugins.setAttribute('aria-selected', String(state.sidebarTab === 'plugins'));
    els.sessionsPanel.hidden = state.sidebarTab !== 'sessions';
    els.pluginsPanel.hidden = state.sidebarTab !== 'plugins';

    els.sessionCount.textContent = String(state.sessions.length);
    els.sessionCount.hidden = state.sessions.length === 0;
    els.sessionEmpty.hidden = state.sessions.length > 0;
    clear(els.sessionList);
    for (const summary of state.sessions) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-item';
      button.dataset['sessionId'] = summary.id;
      if (summary.id === state.session?.id) button.classList.add('active');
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

    els.pluginCount.textContent = String(state.plugins.length);
    els.pluginCount.hidden = state.plugins.length === 0;
    clear(els.pluginList);
    const ordered = [...state.plugins].sort((a, b) => {
      const activeA = a.state === 'active' ? 0 : 1;
      const activeB = b.state === 'active' ? 0 : 1;
      return activeA - activeB || a.id.localeCompare(b.id);
    });
    for (const plugin of ordered) {
      const item = document.createElement('li');
      item.className = 'plugin-item';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'plugin';
      button.dataset['pluginId'] = plugin.id;
      button.title = plugin.lastError ?? plugin.source ?? plugin.id;
      if (plugin.id === state.docs.openId) button.classList.add('selected');
      const dot = document.createElement('span');
      dot.className = `plugin-dot state-${plugin.state}`;
      const body = document.createElement('span');
      body.className = 'plugin-body';
      const head = document.createElement('span');
      head.className = 'plugin-head';
      const name = document.createElement('span');
      name.className = 'plugin-name';
      name.textContent = pluginName(plugin.id);
      head.append(name);
      body.append(head);
      const description = pluginDescription(plugin.id);
      if (description) {
        const desc = document.createElement('span');
        desc.className = 'plugin-desc';
        desc.textContent = description;
        body.append(desc);
      }
      button.append(dot, body);
      if (plugin.builtin) {
        const tag = document.createElement('span');
        tag.className = 'plugin-tag';
        tag.textContent = '内置';
        button.append(tag);
      }
      item.append(button);
      if (plugin.config && plugin.config.length > 0) {
        const settings = document.createElement('button');
        settings.type = 'button';
        settings.className = 'plugin-settings';
        settings.dataset['pluginSettings'] = plugin.id;
        settings.textContent = '⚙';
        settings.title = '插件设置';
        settings.setAttribute('aria-label', `设置 ${pluginName(plugin.id)}`);
        if (plugin.id === state.settings.openId) settings.classList.add('selected');
        item.append(settings);
      }
      els.pluginList.append(item);
    }

    els.hostState.textContent = state.host.state;
    els.hostPid.textContent = state.host.pid ? `pid ${state.host.pid}` : '';
    els.hostDot.className = `dot host-${state.host.state}${state.connected ? ' live' : ''}`;
  }

  function renderDocs(els: Elements, state: UiState): void {
    const open = state.docs.openId !== undefined;
    els.main.classList.toggle('docs-open', open);
    els.docsView.hidden = !open;
    if (!open) {
      docsRenderedKey = '';
      return;
    }
    const plugin = state.plugins.find((item) => item.id === state.docs.openId);
    els.docsTitle.textContent = pluginName(state.docs.openId ?? '');
    const meta = [state.docs.openId ?? ''];
    if (plugin) meta.push(plugin.state);
    if (plugin?.builtin) meta.push('内置');
    if (plugin?.lastError) meta.push(plugin.lastError);
    els.docsMeta.textContent = meta.join(' · ');

    const key = `${state.docs.openId}\u0000${state.docs.loaded}\u0000${state.docs.error}\u0000${state.docs.markdown}`;
    if (key === docsRenderedKey) return;
    docsRenderedKey = key;
    clear(els.docsBody);
    if (state.docs.error !== '') {
      const note = document.createElement('p');
      note.className = 'docs-note';
      note.textContent = `读取插件说明失败：${state.docs.error}`;
      els.docsBody.append(note);
    } else if (!state.docs.loaded) {
      els.docsBody.textContent = '正在读取说明…';
    } else if (state.docs.markdown.trim() !== '') {
      renderMarkdown(els.docsBody, state.docs.markdown);
    } else {
      const note = document.createElement('p');
      note.className = 'docs-note';
      note.textContent = '这个插件没有内置 README。';
      els.docsBody.append(note);
    }
  }

  function renderSettings(els: Elements, state: UiState): void {
    const view = state.settings;
    const open = view.openId !== undefined;
    els.main.classList.toggle('settings-open', open);
    els.settingsView.hidden = !open;
    if (!open) {
      settingsRenderedKey = '';
      return;
    }
    const plugin = state.plugins.find((item) => item.id === view.openId);
    const fields = plugin?.config ?? [];
    els.settingsTitle.textContent = pluginName(view.openId ?? '');
    els.settingsMeta.textContent = [view.openId ?? '', plugin?.state ?? '']
      .filter((part) => part !== '')
      .join(' · ');
    els.settingsSave.disabled = !view.loaded || view.saving || fields.length === 0;
    els.settingsCancel.disabled = view.saving;
    els.settingsNotice.hidden = !view.saved;
    els.settingsError.hidden = view.error === '';
    els.settingsError.textContent = view.error;

    const key = `${view.openId}\u0000${view.loaded}\u0000${JSON.stringify(view.values)}\u0000${fields
      .map((field) => field.key)
      .join(',')}`;
    if (key === settingsRenderedKey) return;
    settingsRenderedKey = key;
    clear(els.settingsFields);
    if (!view.loaded) {
      els.settingsFields.textContent = '正在读取配置…';
      return;
    }
    if (fields.length === 0) {
      els.settingsFields.textContent = '这个插件没有可配置项。';
      return;
    }
    for (const field of fields) els.settingsFields.append(renderSettingField(field, view.values));
  }

  function renderSettingField(
    field: UiPluginConfigField,
    values: Readonly<Record<string, unknown>>,
  ): HTMLElement {
    const wrap = document.createElement('label');
    wrap.className = field.type === 'boolean' ? 'settings-check' : 'settings-field';
    if (field.type === 'text' || field.type === 'json') wrap.classList.add('settings-wide');
    const label = document.createElement('span');
    label.textContent = field.label;
    const control = createSettingControl(field, values[field.key] ?? field.default);
    control.dataset['settingKey'] = field.key;
    if (field.type === 'boolean') wrap.append(control, label);
    else wrap.append(label, control);
    if (field.description) {
      const hint = document.createElement('span');
      hint.className = 'settings-hint';
      hint.textContent = field.description;
      wrap.append(hint);
    }
    return wrap;
  }

  function saveSettings(els: Elements, host: UiHost): void {
    const view = host.getState().settings;
    if (view.openId === undefined || view.saving) return;
    const fields = host.getState().plugins.find((item) => item.id === view.openId)?.config ?? [];
    const result = readSettingsForm(els.settingsFields, fields);
    if ('error' in result) {
      els.settingsError.textContent = result.error;
      els.settingsError.hidden = false;
      return;
    }
    els.settingsError.hidden = true;
    void host.actions.savePluginSettings(result.values);
  }

  function renderChat(els: Elements, state: UiState, timeline: readonly UiTimelineEntry[]): void {
    const openDetails = new Set<string>();
    for (const element of Array.from(
      els.messages.querySelectorAll<HTMLDetailsElement>('details[data-key][open]'),
    )) {
      const key = element.dataset['key'];
      if (key) openDetails.add(key);
    }
    els.emptyState.hidden = state.session !== undefined;
    if (!els.emptyState.isConnected) els.messages.append(els.emptyState);
    els.chatTitle.textContent = state.session
      ? state.session.cwd
        ? basename(state.session.cwd)
        : shortId(state.session.id)
      : '未选择会话';
    els.chatMeta.textContent = state.session
      ? `${state.session.model || '—'} · ${state.session.cwd || '默认工作目录'} · ${state.session.messages.length} 条消息`
      : state.connected
        ? '宿主已连接；新建或选择左侧会话开始'
        : '等待宿主连接…';
    els.sessionStatus.textContent = statusLabel(state.session?.status, state.session?.status === 'running');
    els.sessionStatus.className = `badge status-${state.session?.status ?? 'idle'}`;
    els.cancelTurn.hidden = state.session?.status !== 'running';

    clear(els.messages);
    els.messages.append(els.emptyState);
    for (const entry of timeline) els.messages.append(renderEntry(entry, { openDetails }));
    if (stickToBottom) els.messages.scrollTop = els.messages.scrollHeight;
  }

  function renderEntry(entry: UiTimelineEntry, ctx: UiRenderContext): HTMLElement {
    return renderers.render(entry, ctx) ?? fallbackEntry(entry);
  }

  function fallbackEntry(entry: UiTimelineEntry): HTMLElement {
    const section = document.createElement('section');
    section.className = 'message';
    section.textContent = JSON.stringify(entry, null, 2);
    return section;
  }

  function renderModelPicker(els: Elements, state: UiState): void {
    const options = modelOptions(state);
    const value = resolvedModel(state);
    const signature = JSON.stringify([
      options.map((option) => [option.value, option.label, option.group]),
      value,
    ]);
    if (signature !== modelSignature) {
      modelSignature = signature;
      clear(els.modelSelect);
      if (options.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = '配置模型…';
        option.disabled = true;
        els.modelSelect.append(option);
      } else {
        const groups = new Map<string, HTMLOptGroupElement>();
        for (const item of options) {
          let group = groups.get(item.group);
          if (!group) {
            group = document.createElement('optgroup');
            group.label = item.group;
            groups.set(item.group, group);
            els.modelSelect.append(group);
          }
          const option = document.createElement('option');
          option.value = item.value;
          option.textContent = item.label;
          option.title = item.value;
          group.append(option);
        }
        els.modelSelect.value = value;
      }
    }
    const running = state.session?.status === 'running';
    els.modelSelect.disabled = !state.connected || options.length === 0 || running;
    els.modelSelect.title = running
      ? '当前 turn 运行中，结束后可切换模型'
      : value === ''
        ? '尚未配置模型'
        : `当前模型：${value}`;
  }

  function renderSetup(els: Elements, state: UiState): void {
    els.setupBackdrop.hidden = !state.setup.open;
    if (state.setup.open && !setupOpenSeen) {
      updateSetupFields(els);
      els.setupKey.focus();
    }
    setupOpenSeen = state.setup.open;
    if (!state.setup.open) return;
    els.setupSave.disabled = state.setup.busy;
    els.setupLater.disabled = state.setup.busy;
    els.setupProvider.disabled = state.setup.busy;
    els.setupKey.disabled = state.setup.busy;
    els.setupBase.disabled = state.setup.busy;
    els.setupModel.disabled = state.setup.busy;
    els.setupSave.textContent = state.setup.busy ? '保存中…' : '保存并重启宿主';
    els.setupError.hidden = state.setup.error === '';
    els.setupError.textContent = state.setup.error;
  }

  function renderApproval(els: Elements, state: UiState): void {
    const view = state.approval;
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

  function renderBanner(els: Elements, state: UiState): void {
    const text =
      state.banner ||
      (state.host.state === 'failed'
        ? `宿主失败：${state.host.lastError ?? '未知原因'}`
        : state.host.state === 'restarting'
          ? '宿主重启中，稍后自动重连…'
          : state.host.state === 'starting'
            ? '宿主启动中…'
            : !state.connected && state.connecting
              ? '正在连接宿主…'
              : '');
    els.banner.hidden = text === '';
    els.banner.textContent = text;
    els.banner.className = `banner${state.host.state === 'failed' ? ' error' : ''}`;
  }

  function updateComposer(els: Elements, state: UiState): void {
    const disabled = !state.connected || !state.session || state.session.status === 'running';
    els.input.disabled = disabled;
    els.send.disabled = disabled;
    els.input.placeholder = !state.connected
      ? '等待宿主连接…'
      : !state.session
        ? '先新建或选择一个会话'
        : state.session.status === 'running'
          ? '正在运行，可取消当前 turn'
          : '给 once 一个任务…（Enter 发送，Shift+Enter 换行）';
  }

  function publishStatus(state: UiState, timeline: readonly UiTimelineEntry[]): void {
    window.__onceStatus = {
      connected: state.connected,
      connecting: state.connecting,
      hostState: state.host.state,
      hostPid: state.host.pid ?? 0,
      protocolVersion: state.protocolVersion,
      pluginCount: state.plugins.length,
      sessionId: state.session?.id ?? '',
      sessionCount: state.sessions.length,
      sessionIds: state.sessions.map((item) => item.id),
      messageCount: state.session?.messages.length ?? 0,
      toolCards: countToolCards(timeline),
      toolStatuses: timeline
        .filter((entry): entry is Extract<UiTimelineEntry, { kind: 'tool' }> => entry.kind === 'tool')
        .map((entry) => entry.card.status),
      approvalOpen: state.approval !== undefined,
      approvalTool: state.approval?.tool.name ?? '',
      running: state.session?.status === 'running',
      assistantText: assistantTextOf(timeline),
      diffText: state.approval?.preview?.diff ?? '',
      sidebarTab: state.sidebarTab,
      pluginDocOpen: state.docs.openId !== undefined,
      pluginDocId: state.docs.openId ?? '',
      pluginDocLoaded: state.docs.loaded,
      model: resolvedModel(state),
      modelCount: modelOptions(state).length,
      configuredProviders: state.modelCatalog.filter(
        (provider) => provider.configured && provider.models.length > 0,
      ).length,
      setupOpen: state.setup.open,
      setupError: state.setup.error,
      lastError: state.banner || state.host.lastError || '',
    } satisfies ClientStatus;
  }

  return {
    id,
    render,
    dispose: () => {
      clear(root);
    },
  };
}

// ---- 插件设置表单 ----

function createSettingControl(
  field: UiPluginConfigField,
  current: unknown,
): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  switch (field.type) {
    case 'boolean': {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = current === true;
      return input;
    }
    case 'select': {
      const select = document.createElement('select');
      const options = field.options ?? [];
      const value =
        typeof current === 'string' && options.some((option) => option.value === current)
          ? current
          : '';
      for (const item of options) {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        select.append(option);
      }
      if (value !== '') select.value = value;
      return select;
    }
    case 'number': {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.value = current === undefined ? '' : String(current);
      return input;
    }
    case 'text': {
      const area = document.createElement('textarea');
      area.value = settingText(current);
      area.placeholder = field.placeholder ?? '';
      return area;
    }
    case 'json': {
      const area = document.createElement('textarea');
      area.value = current === undefined ? '' : JSON.stringify(current, null, 2);
      area.placeholder = field.placeholder ?? '';
      area.spellcheck = false;
      return area;
    }
    default: {
      const input = document.createElement('input');
      input.type = field.secret ? 'password' : 'text';
      input.value = settingText(current);
      input.placeholder = field.placeholder ?? '';
      input.autocomplete = 'off';
      input.spellcheck = false;
      return input;
    }
  }
}

function settingText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function readSettingsForm(
  container: HTMLElement,
  fields: readonly UiPluginConfigField[],
): { values: Record<string, unknown> } | { error: string } {
  const values: Record<string, unknown> = {};
  const controls = Array.from(container.querySelectorAll<HTMLElement>('[data-setting-key]'));
  for (const control of controls) {
    const key = control.dataset['settingKey'];
    const field = fields.find((item) => item.key === key);
    if (!key || !field) continue;
    if (field.type === 'boolean') {
      values[key] = (control as HTMLInputElement).checked;
      continue;
    }
    const raw = (control as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
    if (field.type === 'number') {
      if (raw.trim() === '') {
        values[key] = '';
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) return { error: `${field.label} 必须是数字` };
      values[key] = value;
      continue;
    }
    if (field.type === 'json' && raw.trim() !== '') {
      try {
        values[key] = JSON.parse(raw) as unknown;
      } catch {
        return { error: `${field.label} 不是合法 JSON` };
      }
      continue;
    }
    values[key] = raw;
  }
  return { values };
}

// ---- 默认渲染器 ----

function renderUserEntry(entry: Extract<UiTimelineEntry, { kind: 'user' }>): HTMLElement {
  const section = document.createElement('section');
  section.className = 'message user';
  section.append(roleLabel('你'), textBlock(entry.text, 'message-text'));
  return section;
}

function renderAssistantEntry(
  entry: Extract<UiTimelineEntry, { kind: 'assistant' }>,
  ctx: UiRenderContext,
): HTMLElement {
  const section = document.createElement('section');
  section.className = `message assistant${entry.streaming ? ' streaming' : ''}`;
  section.append(roleLabel('once'));
  if (entry.reasoning.trim() !== '') {
    const key = `reasoning-${entry.key}`;
    const details = document.createElement('details');
    details.className = 'reasoning';
    details.dataset['key'] = key;
    details.open = ctx.openDetails.has(key);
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

function renderToolEntry(
  entry: Extract<UiTimelineEntry, { kind: 'tool' }>,
  ctx: UiRenderContext,
): HTMLElement {
  return renderToolCard(entry.card, ctx.openDetails);
}

function renderToolCard(card: UiToolCard, openDetails: ReadonlySet<string>): HTMLElement {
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

function countToolCards(entries: readonly UiTimelineEntry[]): number {
  return entries.filter((entry) => entry.kind === 'tool').length;
}

function assistantTextOf(entries: readonly UiTimelineEntry[]): string {
  return entries
    .filter(
      (entry): entry is Extract<UiTimelineEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant',
    )
    .map((entry) => entry.text)
    .join('\n');
}

// ---- 表单 ----

async function submit(els: Elements, host: UiHost): Promise<void> {
  const text = els.input.value.trim();
  if (text === '') return;
  const accepted = await host.actions.submitTurn(text);
  if (accepted) {
    els.input.value = '';
    autosize(els);
  }
}

async function saveSetup(els: Elements, host: UiHost): Promise<void> {
  const provider = els.setupProvider.value;
  if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'custom') return;
  const custom = provider === 'custom';
  const accepted = await host.actions.saveSetup({
    provider,
    apiKey: els.setupKey.value,
    ...(custom ? { baseUrl: els.setupBase.value, model: els.setupModel.value } : {}),
  });
  if (accepted) els.setupKey.value = '';
}

function updateSetupFields(els: Elements): void {
  const custom = els.setupProvider.value === 'custom';
  els.setupBaseRow.hidden = !custom;
  els.setupModelRow.hidden = !custom;
}

// ---- 模型选项 ----

interface ModelOption {
  value: string;
  label: string;
  group: string;
}

function modelOptions(state: UiState): ModelOption[] {
  const options: ModelOption[] = [];
  const seen = new Set<string>();
  const providers = state.modelCatalog
    .filter((provider) => provider.configured && provider.models.length > 0)
    .sort((a, b) => a.provider.localeCompare(b.provider));
  for (const provider of providers) {
    for (const model of provider.models) {
      const value = `${provider.provider}/${model.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      options.push({ value, label: model.id, group: provider.provider });
    }
  }
  const fallbacks: Array<[string, string]> = [
    [state.session?.model ?? '', '当前会话'],
    [state.selectedModel, '当前选择'],
    [state.defaultModel, '默认'],
  ];
  for (const [value, group] of fallbacks) {
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    options.push({ value, label: value, group });
  }
  return options;
}

function resolvedModel(state: UiState): string {
  return state.session?.model || state.selectedModel || state.defaultModel;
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

function pluginName(id: string): string {
  return id.replace(/^@once\/(plugin-)?/, '');
}

function clamp(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（已截断 ${text.length - max} 字符）`;
}

function clear(element: Element): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function setSeparatorValue(element: HTMLElement, value: number, min: number, max: number): void {
  element.setAttribute('aria-valuenow', String(value));
  element.setAttribute('aria-valuemin', String(min));
  element.setAttribute('aria-valuemax', String(max));
}

function autosize(els: Elements): void {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(els.input.scrollHeight, 180)}px`;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少 DOM 元素 #${id}`);
  return element as T;
}
