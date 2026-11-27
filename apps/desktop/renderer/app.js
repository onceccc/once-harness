/* once-harness 渲染进程：只消费事件流，不含任何 Agent 逻辑。 */

const els = {
  meta: document.getElementById('meta'),
  status: document.getElementById('status'),
  tree: document.getElementById('tree'),
  editor: document.getElementById('editor'),
  editorFallback: document.getElementById('editor-fallback'),
  editorPath: document.getElementById('editor-path'),
  messages: document.getElementById('messages'),
  approvals: document.getElementById('approvals'),
  input: document.getElementById('input'),
  send: document.getElementById('send'),
  abort: document.getElementById('abort'),
  composer: document.getElementById('composer'),
  overlay: document.getElementById('overlay'),
  overlayTitle: document.getElementById('overlay-title'),
  overlayClose: document.getElementById('overlay-close'),
  diffEditor: document.getElementById('diff-editor'),
  diffFallback: document.getElementById('diff-fallback'),
};

let monacoEditor = null;
let diffEditor = null;
let diffModels = null;
let currentAssistant = null;
let running = false;
const toolCards = new Map();

/* ---------------- 工具函数 ---------------- */

function esc(value) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (ch) => map[ch]);
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败 ${response.status}`);
  return data;
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function setRunning(value) {
  running = value;
  els.status.textContent = value ? '执行中…' : '空闲';
  els.status.classList.toggle('running', value);
  els.send.disabled = value;
  els.abort.hidden = !value;
}

function appendNote(text, kind) {
  const el = document.createElement('div');
  el.className = kind === 'error' ? 'msg system-note error' : 'msg system-note';
  el.textContent = text;
  els.messages.appendChild(el);
  scrollToBottom();
}

function formatInput(input) {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'object') return String(input);
  if (typeof input.command === 'string') return `$ ${input.command}`;
  if (typeof input.old_string === 'string') return `- ${input.old_string}\n+ ${input.new_string ?? ''}`;
  if (typeof input.content === 'string') return input.content;
  return JSON.stringify(input, null, 2);
}

function languageOf(path) {
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
  if (path.endsWith('.js') || path.endsWith('.mjs')) return 'javascript';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.md')) return 'markdown';
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.html')) return 'html';
  return 'plaintext';
}

/* ---------------- 初始化 ---------------- */

async function init() {
  try {
    const state = await fetchJson('/api/state');
    els.meta.textContent = `${state.provider} · ${state.model} · ${state.cwd}`;
    setRunning(state.running);
  } catch (error) {
    els.meta.textContent = `无法连接服务：${error.message}`;
  }

  await loadTree();
  connectEvents();
  loadMonaco();
}

/* ---------------- 文件树 ---------------- */

function buildTree(files) {
  const root = { dirs: new Map(), files: [] };
  for (const path of files) {
    const parts = path.split('/');
    let node = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index];
      if (!node.dirs.has(name)) node.dirs.set(name, { dirs: new Map(), files: [] });
      node = node.dirs.get(name);
    }
    node.files.push({ name: parts[parts.length - 1], path });
  }
  return root;
}

function renderNode(node, container, depth) {
  const dirs = [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [name, child] of dirs) {
    const item = document.createElement('li');
    const label = document.createElement('div');
    label.className = 'tree-label';

    const caret = document.createElement('span');
    caret.className = 'caret';
    caret.textContent = depth === 0 ? '▾' : '▸';

    const text = document.createElement('span');
    text.className = 'tree-name';
    text.textContent = name;

    label.append(caret, text);

    const ul = document.createElement('ul');
    ul.hidden = depth !== 0;
    renderNode(child, ul, depth + 1);

    label.addEventListener('click', () => {
      ul.hidden = !ul.hidden;
      caret.textContent = ul.hidden ? '▸' : '▾';
    });

    item.append(label, ul);
    container.appendChild(item);
  }

  const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
  for (const file of files) {
    const item = document.createElement('li');
    const label = document.createElement('div');
    label.className = 'tree-file';
    label.textContent = file.name;
    label.title = file.path;
    label.addEventListener('click', () => void openFile(file.path, label));
    item.appendChild(label);
    container.appendChild(item);
  }
}

async function loadTree() {
  try {
    const { files } = await fetchJson('/api/tree');
    const expanded = [...els.tree.querySelectorAll('ul')].map((ul) => !ul.hidden);
    els.tree.innerHTML = '';
    renderNode(buildTree(files), els.tree, 0);

    // 尽量保留用户此前的展开状态
    const uls = [...els.tree.querySelectorAll('ul')];
    uls.forEach((ul, index) => {
      if (expanded[index] !== undefined) ul.hidden = !expanded[index];
    });
  } catch (error) {
    appendNote(`文件列表加载失败：${error.message}`, 'error');
  }
}

async function openFile(path, label) {
  try {
    const data = await fetchJson(`/api/file?path=${encodeURIComponent(path)}`);
    els.editorPath.textContent = path;
    for (const item of els.tree.querySelectorAll('.tree-file.active')) item.classList.remove('active');
    if (label) label.classList.add('active');

    if (monacoEditor) {
      monacoEditor.setValue(data.content);
      const model = monacoEditor.getModel();
      if (model && window.monaco) {
        window.monaco.editor.setModelLanguage(model, languageOf(path));
      }
    } else {
      els.editorFallback.value = data.content;
    }

    // 语言服务需要一点时间产出诊断，稍后再上报一次。
    window.setTimeout(reportEditorContext, 400);
  } catch (error) {
    appendNote(`打开失败：${error.message}`, 'error');
  }
}

/* ---------------- Monaco（CDN，失败降级为 textarea） ---------------- */

function loadMonaco() {
  const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min/vs';
  const script = document.createElement('script');
  script.src = `${base}/loader.js`;

  script.onload = () => {
    try {
      window.require.config({ paths: { vs: base } });
      window.require(['vs/editor/editor.main'], () => {
        monacoEditor = window.monaco.editor.create(els.editor, {
          value: '// 从左侧选择一个文件\n',
          language: 'typescript',
          theme: 'vs-dark',
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 12,
          scrollBeyondLastLine: false,
        });
        els.editorFallback.hidden = true;

        // 光标移动与诊断变化都上报，但要防抖：选区变化是高频事件。
        monacoEditor.onDidChangeCursorSelection(() => scheduleContextReport());
        window.monaco.editor.onDidChangeMarkers(() => scheduleContextReport());
        reportEditorContext();
      });
    } catch {
      useFallbackEditor();
    }
  };

  script.onerror = () => useFallbackEditor();
  document.head.appendChild(script);
}

function useFallbackEditor() {
  monacoEditor = null;
  els.editor.hidden = true;
  els.editorFallback.hidden = false;
  els.editorFallback.placeholder = 'Monaco 加载失败（可能离线），已降级为纯文本编辑器。';
}

/* ---------------- 编辑器上下文上报 ---------------- */

let contextTimer = null;

function scheduleContextReport() {
  if (contextTimer !== null) clearTimeout(contextTimer);
  contextTimer = setTimeout(reportEditorContext, 400);
}

/**
 * 把当前文件、选区与诊断上报给后端。
 *
 * 诊断来自 Monaco 内置的 TypeScript 语言服务。这是 IDE 形态相对 CLI 的核心增益：
 * 模型能直接看到编译错误，不必再调一次工具去跑 tsc。
 */
function reportEditorContext() {
  if (!monacoEditor || !window.monaco) return;
  const model = monacoEditor.getModel();
  if (!model) return;

  const path = els.editorPath.textContent;
  if (!path || path === '未打开文件') return;

  const markers = window.monaco.editor.getModelMarkers({ resource: model.uri });
  const diagnostics = markers.slice(0, 20).map((marker) => {
    const level = marker.severity === 8 ? '错误' : marker.severity === 4 ? '警告' : '提示';
    return `${level} 第 ${marker.startLineNumber} 行: ${marker.message}`;
  });

  const selection = monacoEditor.getSelection();

  void fetch('/api/context', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      activeFile: path,
      diagnostics,
      selection: selection ? { startLine: selection.startLineNumber, endLine: selection.endLineNumber } : null,
    }),
  }).catch(() => undefined);
}

/* ---------------- 变更预览 ---------------- */

function fallbackDiff(original, modified) {
  const before = original.split('\n');
  const after = modified.split('\n');
  const lines = [];
  const max = Math.max(before.length, after.length);
  for (let index = 0; index < max; index += 1) {
    if (before[index] === after[index]) continue;
    if (before[index] !== undefined && before[index] !== '') lines.push(`- ${before[index]}`);
    if (after[index] !== undefined && after[index] !== '') lines.push(`+ ${after[index]}`);
  }
  return lines.length > 0 ? lines.join('\n') : '（无差异）';
}

function disposeDiffModels() {
  if (!diffModels) return;
  diffModels.original.dispose();
  diffModels.modified.dispose();
  diffModels = null;
}

function showDiff(title, original, modified) {
  els.overlay.hidden = false;
  els.overlayTitle.textContent = title;

  if (window.monaco && monacoEditor !== null) {
    els.diffFallback.hidden = true;
    els.diffEditor.hidden = false;

    if (!diffEditor) {
      diffEditor = window.monaco.editor.createDiffEditor(els.diffEditor, {
        theme: 'vs-dark',
        automaticLayout: true,
        readOnly: true,
        renderSideBySide: true,
        fontSize: 12,
        minimap: { enabled: false },
      });
    }

    disposeDiffModels();
    const language = languageOf(title);
    diffModels = {
      original: window.monaco.editor.createModel(original, language),
      modified: window.monaco.editor.createModel(modified, language),
    };
    diffEditor.setModel(diffModels);
    return;
  }

  els.diffEditor.hidden = true;
  els.diffFallback.hidden = false;
  els.diffFallback.textContent = fallbackDiff(original, modified);
}

function closeOverlay() {
  els.overlay.hidden = true;
  if (diffEditor) {
    diffEditor.setModel(null);
    disposeDiffModels();
  }
}

async function previewChange(input) {
  const path = input?.path;
  if (typeof path !== 'string') return;

  let original = '';
  try {
    original = (await fetchJson(`/api/file?path=${encodeURIComponent(path)}`)).content;
  } catch {
    original = '';
  }

  let modified;
  if (typeof input.content === 'string') {
    modified = input.content;
  } else if (typeof input.old_string === 'string') {
    modified = original.includes(input.old_string)
      ? original.replace(input.old_string, input.new_string ?? '')
      : `${original}\n\n// 文件中未找到 old_string，无法预览替换结果`;
  } else {
    return;
  }

  showDiff(path, original, modified);
}

/* ---------------- 事件流 ---------------- */

function connectEvents() {
  const source = new EventSource('/events');
  source.onmessage = (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    handleEvent(payload);
  };
}

function handleEvent(event) {
  switch (event.type) {
    case 'turn.started':
      currentAssistant = null;
      appendNote('开始处理');
      break;

    case 'assistant.delta':
      appendAssistantText(event.text);
      break;

    case 'tool.requested':
      addToolCard(event.call);
      break;

    case 'tool.decided':
      if (event.decision.kind === 'deny') {
        appendNote(`已拒绝：${event.decision.reason}`, 'error');
      }
      break;

    case 'tool.completed':
      completeToolCard(event);
      break;

    case 'context.compacted':
      appendNote(`上下文压缩：${event.beforeTokens} → ${event.afterTokens} tokens`);
      break;

    case 'turn.finished':
      appendNote(`结束：${event.stopReason}，tokens ${event.usage.inputTokens}/${event.usage.outputTokens}`);
      currentAssistant = null;
      break;

    case 'turn.failed':
      appendNote(`失败：${event.error}`, 'error');
      break;

    case 'approval.request':
      renderApproval(event.request);
      break;

    case 'approval.cancelled':
      for (const card of els.approvals.querySelectorAll('.approval')) {
        if (card.dataset.callId === event.callId) card.remove();
      }
      appendNote('中断生效，待确认的操作已取消');
      break;

    case 'turn.idle':
      setRunning(false);
      void loadTree();
      break;

    default:
      break;
  }
}

function appendAssistantText(text) {
  if (!currentAssistant) {
    currentAssistant = document.createElement('div');
    currentAssistant.className = 'msg assistant';
    els.messages.appendChild(currentAssistant);
  }
  currentAssistant.textContent += text;
  scrollToBottom();
}

function addToolCard(call) {
  const card = document.createElement('div');
  card.className = 'tool-card pending';
  card.innerHTML = `
    <div class="tool-head"><span>${esc(call.name)}</span><span>执行中…</span></div>
    <div class="tool-body">${esc(formatInput(call.input))}</div>`;
  els.messages.appendChild(card);
  toolCards.set(call.id, card);
  currentAssistant = null;
  scrollToBottom();
}

function completeToolCard(event) {
  const card = toolCards.get(event.callId);
  if (!card) return;
  card.classList.remove('pending');
  card.classList.add(event.result.isError ? 'fail' : 'ok');
  const head = card.querySelector('.tool-head span:last-child');
  if (head) head.textContent = `${event.result.isError ? '失败' : '完成'} · ${event.durationMs}ms`;
  const body = card.querySelector('.tool-body');
  if (body) body.textContent = event.result.content;
  scrollToBottom();
}

/* ---------------- 审批 ---------------- */

function renderApproval(request) {
  const card = document.createElement('div');
  card.className = 'approval';
  card.dataset.callId = request.callId;

  const canPreview = typeof request.input?.path === 'string';
  card.innerHTML = `
    <div class="approval-head">
      <span>需要确认：${esc(request.toolName)}</span>
      <span class="risk ${esc(request.risk)}">${esc(request.risk)}</span>
    </div>
    <div class="approval-summary">${esc(request.summary)}</div>
    <pre class="approval-detail">${esc(formatInput(request.input))}</pre>
    <div class="approval-actions">
      <button data-act="allow">允许</button>
      <button data-act="deny" class="ghost">拒绝</button>
      ${canPreview ? '<button data-act="diff" class="ghost">查看变更</button>' : ''}
    </div>`;

  const respond = async (allowed) => {
    for (const button of card.querySelectorAll('button')) button.disabled = true;
    try {
      await fetchJson('/api/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ callId: request.callId, allowed }),
      });
      card.remove();
    } catch (error) {
      appendNote(`审批失败：${error.message}`, 'error');
    }
  };

  card.querySelector('[data-act="allow"]').addEventListener('click', () => void respond(true));
  card.querySelector('[data-act="deny"]').addEventListener('click', () => void respond(false));
  card.querySelector('[data-act="diff"]')?.addEventListener('click', () => void previewChange(request.input));

  els.approvals.appendChild(card);
}

/* ---------------- 输入与中断 ---------------- */

els.composer.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = els.input.value.trim();
  if (!text || running) return;

  els.input.value = '';
  const bubble = document.createElement('div');
  bubble.className = 'msg user';
  bubble.textContent = text;
  els.messages.appendChild(bubble);
  scrollToBottom();

  setRunning(true);
  try {
    await fetchJson('/api/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
  } catch (error) {
    appendNote(`提交失败：${error.message}`, 'error');
    setRunning(false);
  }
});

els.abort.addEventListener('click', async () => {
  try {
    await fetchJson('/api/abort', { method: 'POST' });
    appendNote('已请求中断');
  } catch (error) {
    appendNote(`中断失败：${error.message}`, 'error');
  }
});

els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

els.overlayClose.addEventListener('click', closeOverlay);
els.overlay.addEventListener('click', (event) => {
  if (event.target === els.overlay) closeOverlay();
});

void init();
