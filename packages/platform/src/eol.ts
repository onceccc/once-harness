import { open } from 'node:fs/promises';

export type Eol = '\n' | '\r\n';

/** 从文本内容推断换行符，默认 LF。 */
export function detectEol(text: string): Eol {
  const crlf = text.indexOf('\r\n');
  if (crlf === -1) return '\n';
  const lf = text.indexOf('\n');
  // 首个换行即为 CRLF 才判定为 CRLF 文件，避免混合换行时误判。
  return lf === crlf + 1 ? '\r\n' : '\n';
}

/** 统一成 LF，便于工具侧做精确匹配。 */
export function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** 写回时恢复原始换行符。 */
export function applyEol(text: string, eol: Eol): string {
  const lfText = toLf(text);
  return eol === '\r\n' ? lfText.replace(/\n/g, '\r\n') : lfText;
}

/**
 * 读取文件头部少量字节推断换行符。
 *
 * 只读前 8KB：大文件全量读取会浪费内存，而换行风格在文件头部即可确定。
 */
export async function detectFileEol(filePath: string): Promise<Eol> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return '\n';
    return detectEol(buffer.subarray(0, bytesRead).toString('utf8'));
  } finally {
    await handle.close();
  }
}
