/** 换行保留：编辑文件时按原文件 EOL 写回，避免整文件 diff。 */

export type Eol = '\n' | '\r\n';

/** 以第一个换行符为准；没有换行时默认 LF。 */
export function detectEol(text: string): Eol {
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '\n') {
      return index > 0 && text[index - 1] === '\r' ? '\r\n' : '\n';
    }
  }
  return '\n';
}

/** 把 CRLF、孤立 CR、LF 统一为目标 EOL。 */
export function normalizeToEol(text: string, eol: Eol): string {
  return text.replace(/\r\n|\r|\n/g, eol);
}

/** 让新内容沿用原内容的 EOL。 */
export function preserveEol(original: string, next: string): string {
  return normalizeToEol(next, detectEol(original));
}
