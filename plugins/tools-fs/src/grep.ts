import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Tool } from '@once/plugin-sdk';
import { decodeUtf8Lossy } from '@once/platform';
import {
  errorMessage,
  globToRegExp,
  isProbablyBinary,
  resolveReadablePath,
  walkFiles,
  type FsToolsConfig,
} from './fs-utils.js';

export function createGrepTool(config: FsToolsConfig): Tool {
  return {
    name: 'grep',
    description: '在文件内容中做正则搜索；可配合 glob 过滤文件，自动跳过二进制与依赖目录',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript 正则表达式' },
        path: { type: 'string', description: '搜索根目录（相对工作目录），默认 .' },
        glob: { type: 'string', description: '可选文件名过滤，例如 **/*.ts' },
        max_results: { type: 'integer', description: '最多返回匹配行数' },
        case_sensitive: { type: 'boolean', description: '默认 true' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
    annotations: { readOnly: true, risk: 'low' },
    async execute(raw, ctx) {
      const input = raw as {
        pattern: string;
        path?: string;
        glob?: string;
        max_results?: number;
        case_sensitive?: boolean;
      };
      try {
        if (input.pattern === '') throw new Error('pattern 不能为空');
        let regex: RegExp;
        try {
          regex = new RegExp(input.pattern, input.case_sensitive === false ? 'i' : '');
        } catch (err) {
          throw new Error(`非法正则: ${errorMessage(err)}`);
        }

        const baseInput = input.path ?? '.';
        const base = await resolveReadablePath(ctx.cwd, baseInput);
        const info = await stat(base);
        if (!info.isDirectory()) throw new Error(`不是目录: ${baseInput}`);
        const filter = input.glob ? globToRegExp(input.glob) : undefined;
        const limit = Math.min(
          Math.max(input.max_results ?? config.maxSearchResults, 1),
          config.maxSearchResults,
        );

        const matches: string[] = [];
        let scanned = 0;
        let truncated = false;

        outer: for await (const rel of walkFiles(base)) {
          if (filter && !filter.test(rel)) continue;
          scanned++;
          if (scanned > config.maxScannedFiles) {
            truncated = true;
            break;
          }
          const abs = join(base, rel);
          let size: number;
          try {
            size = (await stat(abs)).size;
          } catch {
            continue;
          }
          if (size > config.maxGrepFileBytes) continue;

          let buffer: Buffer;
          try {
            buffer = await readFile(abs);
          } catch {
            continue;
          }
          if (isProbablyBinary(buffer)) continue;

          const lines = decodeUtf8Lossy(buffer).split(/\r\n|\r|\n/);
          for (let index = 0; index < lines.length; index++) {
            const line = lines[index] ?? '';
            if (!regex.test(line)) continue;
            if (matches.length >= limit) {
              truncated = true;
              break outer;
            }
            matches.push(`${displayPath(baseInput, rel)}:${index + 1}: ${line}`);
          }
        }

        if (matches.length === 0) {
          return { content: '没有匹配内容', data: { count: 0, scanned, truncated } };
        }
        const content =
          matches.join('\n') + (truncated ? `\n[... 结果已截断，最多 ${limit} 条]` : '');
        return { content, data: { count: matches.length, scanned, truncated } };
      } catch (err) {
        return { content: `[grep_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}

function displayPath(baseInput: string, rel: string): string {
  const normalized = baseInput.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalized === '' || normalized === '.' ? rel : `${normalized}/${rel}`;
}
