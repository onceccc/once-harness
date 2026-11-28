import { stat } from 'node:fs/promises';
import type { Tool } from '@once/plugin-sdk';
import {
  errorMessage,
  globToRegExp,
  resolveReadablePath,
  walkFiles,
  type FsToolsConfig,
} from './fs-utils.js';

export function createGlobTool(config: FsToolsConfig): Tool {
  return {
    name: 'glob',
    description: '按 glob 模式查找文件；支持 *、**、?、[abc]，自动跳过 .git/node_modules',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '相对 glob 模式，例如 **/*.ts' },
        path: { type: 'string', description: '搜索根目录（相对工作目录），默认 .' },
        max_results: { type: 'integer', description: '最多返回条数' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
    annotations: { readOnly: true, risk: 'low' },
    async execute(raw, ctx) {
      const input = raw as { pattern: string; path?: string; max_results?: number };
      try {
        const baseInput = input.path ?? '.';
        const base = await resolveReadablePath(ctx.cwd, baseInput);
        const info = await stat(base);
        if (!info.isDirectory()) throw new Error(`不是目录: ${baseInput}`);
        const matcher = globToRegExp(input.pattern);
        const limit = Math.min(
          Math.max(input.max_results ?? config.maxSearchResults, 1),
          config.maxSearchResults,
        );

        const results: string[] = [];
        let truncated = false;
        for await (const rel of walkFiles(base)) {
          if (!matcher.test(rel)) continue;
          if (results.length >= limit) {
            truncated = true;
            break;
          }
          results.push(displayPath(baseInput, rel));
        }
        results.sort();
        if (results.length === 0) {
          return { content: '没有匹配文件', data: { count: 0, truncated } };
        }
        const content =
          results.join('\n') + (truncated ? `\n[... 结果已截断，最多 ${limit} 条]` : '');
        return { content, data: { count: results.length, truncated } };
      } catch (err) {
        return { content: `[glob_failed] ${errorMessage(err)}`, isError: true };
      }
    },
  };
}

function displayPath(baseInput: string, rel: string): string {
  const normalized = baseInput.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalized === '' || normalized === '.' ? rel : `${normalized}/${rel}`;
}
