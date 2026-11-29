/**
 * 极简 Markdown 渲染：标题、段落、列表、代码块、表格与行内代码/粗体。
 * 只创建 DOM 节点并用 textContent 写入，不解析 HTML。
 */

export function renderMarkdown(container: HTMLElement, markdown: string): void {
  container.textContent = '';
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }

    if (/^```/.test(line)) {
      index = appendCode(container, lines, index);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const element = document.createElement(`h${Math.min((heading[1] ?? '#').length, 3)}`);
      appendInline(element, heading[2] ?? '');
      container.append(element);
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      index = appendTable(container, lines, index);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const list = document.createElement('ul');
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? '')) {
        const item = document.createElement('li');
        appendInline(item, (lines[index] ?? '').replace(/^\s*[-*]\s+/, ''));
        list.append(item);
        index += 1;
      }
      container.append(list);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const list = document.createElement('ol');
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index] ?? '')) {
        const item = document.createElement('li');
        appendInline(item, (lines[index] ?? '').replace(/^\s*\d+\.\s+/, ''));
        list.append(item);
        index += 1;
      }
      container.append(list);
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && !isBlockStart(lines, index)) {
      paragraph.push((lines[index] ?? '').trim());
      index += 1;
    }
    const element = document.createElement('p');
    appendInline(element, paragraph.join(' '));
    container.append(element);
  }
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  return (
    line.trim() === '' ||
    /^```/.test(line) ||
    /^#{1,6}\s/.test(line) ||
    /^\s*[-*]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    isTableStart(lines, index)
  );
}

function appendCode(container: HTMLElement, lines: readonly string[], index: number): number {
  const code: string[] = [];
  index += 1;
  while (index < lines.length && !/^```\s*$/.test(lines[index] ?? '')) {
    code.push(lines[index] ?? '');
    index += 1;
  }
  const pre = document.createElement('pre');
  const element = document.createElement('code');
  element.textContent = code.join('\n');
  pre.append(element);
  container.append(pre);
  return index + 1;
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index] ?? '';
  const separator = lines[index + 1] ?? '';
  return /^\s*\|/.test(header) && /^\s*\|?\s*:?-{3,}/.test(separator);
}

function appendTable(container: HTMLElement, lines: readonly string[], index: number): number {
  const rows: string[][] = [splitRow(lines[index] ?? '')];
  index += 2;
  while (index < lines.length && /^\s*\|/.test(lines[index] ?? '')) {
    rows.push(splitRow(lines[index] ?? ''));
    index += 1;
  }
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const cell of rows[0] ?? []) {
    const th = document.createElement('th');
    appendInline(th, cell);
    headRow.append(th);
  }
  head.append(headRow);
  table.append(head);
  const body = document.createElement('tbody');
  for (const row of rows.slice(1)) {
    const tr = document.createElement('tr');
    for (const cell of row) {
      const td = document.createElement('td');
      appendInline(td, cell);
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(body);
  container.append(table);
  return index;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function appendInline(parent: Node, text: string): void {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    }
    const token = match[0];
    if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    }
    last = match.index + token.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
