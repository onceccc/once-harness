import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Tool } from '@once/plugin-sdk';
import { decodeUtf8Lossy } from '@once/platform';
import {
  displayPath,
  errorMessage,
  fsPath,
  globToRegExp,
  isProbablyBinary,
  resolveReadablePath,
  walkFiles,
  type FsToolsConfig,
  type WalkStats,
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
        if (input.pattern.length > 500) throw new Error('pattern 过长（上限 500 字符）');
        let regex: RegExp;
        try {
          regex = new RegExp(input.pattern, input.case_sensitive === false ? 'i' : '');
        } catch (err) {
          throw new Error(`非法正则: ${errorMessage(err)}`);
        }

        const baseInput = input.path ?? '.';
        const base = await resolveReadablePath(ctx.cwd, baseInput);
        const info = await stat(fsPath(base));
        if (!info.isDirectory()) throw new Error(`不是目录: ${baseInput}`);
        const filter = input.glob ? globToRegExp(input.glob) : undefined;
        const limit = Math.min(
          Math.max(input.max_results ?? config.maxSearchResults, 1),
          config.maxSearchResults,
        );

        const matches: string[] = [];
        let scanned = 0;
        let truncated = false;
        const stats: WalkStats = { scanned: 0, capped: false };

        outer: for await (const rel of walkFiles(base, { maxScanned: config.maxScannedFiles, stats })) {
          if (filter && !filter.test(rel)) continue;
          scanned++;
          if (scanned > config.maxScannedFiles) {
            truncated = true;
            break;
          }
          const abs = join(base, rel);
          let size: number;
          try {
            size = (await stat(fsPath(abs))).size;
          } catch {
            continue;
          }
          if (size > config.maxGrepFileBytes) continue;

          let buffer: Buffer;
          try {
            buffer = await readFile(fsPath(abs));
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
            const shown = line.length > 400 ? `${line.slice(0, 400)}…` : line;
            matches.push(`${displayPath(baseInput, rel)}:${index + 1}: ${shown}`);
          }
        }

        if (stats.capped) truncated = true;
        if (matches.length === 0) {
          return { content: '没有匹配内容', data: { count: 0, scanned, truncated } };
        }
        const note = stats.capped
          ? `\n[... 扫描已达上限 ${config.maxScannedFiles} 个条目]`
          : `\n[... 结果已截断，最多 ${limit} 条]`;
        const content = matches.join('\n') + (truncated ? note : '');
        return { content, data: { count: matches.length, scanned, truncated } };
      } catch (err) {
        return { content: `[grep_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}
