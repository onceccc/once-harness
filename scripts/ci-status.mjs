#!/usr/bin/env node
/**
 * 查询 GitHub Actions 运行状态。
 *
 * 为什么需要它：私有仓库的 Actions API 不支持匿名访问，SSH key 只对 git 协议有效，
 * 必须用 token 才能读取。本脚本从环境变量或文件读取 token，避免 token 出现在命令历史里。
 *
 * 用法：
 *   node scripts/ci-status.mjs                    # 默认 onceccc/once-harness
 *   node scripts/ci-status.mjs owner/repo         # 指定仓库
 *   GH_TOKEN=xxx node scripts/ci-status.mjs
 *
 * Token 要求（fine-grained，只读即可）：
 *   Repository access -> 选中目标仓库
 *   Permissions -> Actions: Read-only, Contents: Read-only
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const repo = process.argv[2] ?? 'onceccc/once-harness';
const TOKEN_FILE = process.env.GH_TOKEN_FILE ?? join(homedir(), '.config/once-harness/gh-token');

async function loadToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();

  try {
    const raw = await readFile(TOKEN_FILE, 'utf8');
    const token = raw.trim();
    if (token.length > 0) return token;
  } catch {
    // 落到下面的统一报错
  }

  console.error(`未找到 token。
请任选一种方式提供：
  1) export GH_TOKEN=<你的 token>
  2) printf '%s' '<你的 token>' > ${TOKEN_FILE} && chmod 600 ${TOKEN_FILE}

Token 创建地址（fine-grained，只读即可）：
  https://github.com/settings/personal-access-tokens/new
  权限：Actions = Read-only，Contents = Read-only`);
  process.exit(1);
}

async function api(path, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'once-harness-ci-status',
    },
  });

  if (!response.ok) {
    const body = await response.text();
    const hint =
      response.status === 404
        ? '\n提示：404 通常表示 token 没有该仓库权限，或仓库名写错。'
        : response.status === 401
          ? '\n提示：token 无效或已过期。'
          : '';
    throw new Error(`API ${response.status} ${path}\n${body.slice(0, 300)}${hint}`);
  }

  return response.json();
}

async function fetchJobLogTail(repoFullName, jobId, token, maxLines = 40) {
  const response = await fetch(`https://api.github.com/repos/${repoFullName}/actions/jobs/${jobId}/logs`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'once-harness-ci-status',
    },
    redirect: 'follow',
  });

  if (!response.ok) return `（无法获取日志：HTTP ${response.status}）`;

  const text = await response.text();
  const lines = text.split('\n').filter((line) => line.length > 0);
  return lines.slice(-maxLines).join('\n');
}

const ICON = { success: '✅', failure: '❌', cancelled: '⚪', skipped: '⏭', null: '⏳' };

function icon(conclusion) {
  return ICON[conclusion] ?? '⏳';
}

async function main() {
  const token = await loadToken();

  const runs = await api(`/repos/${repo}/actions/runs?per_page=5`, token);

  if (!runs.workflow_runs || runs.workflow_runs.length === 0) {
    console.log('没有任何运行记录。');
    console.log('可能原因：Actions 未启用，或推送未触发 workflow。');
    console.log(`检查：https://github.com/${repo}/settings/actions`);
    return;
  }

  console.log(`仓库 ${repo}，最近 ${runs.workflow_runs.length} 次运行：\n`);

  for (const run of runs.workflow_runs) {
    const created = new Date(run.created_at).toLocaleString('zh-CN');
    console.log(`${icon(run.conclusion)} #${run.run_number} ${run.name} (${run.head_branch}) ${created}`);
  }

  const latest = runs.workflow_runs[0];
  console.log(`\n${'='.repeat(60)}`);
  console.log(`最新一次 #${latest.run_number}：${latest.html_url}\n`);

  const jobs = await api(`/repos/${repo}/actions/runs/${latest.id}/jobs`, token);

  for (const job of jobs.jobs ?? []) {
    console.log(`${icon(job.conclusion)} ${job.name} — ${job.status}${job.conclusion ? ` / ${job.conclusion}` : ''}`);

    if (job.conclusion === 'failure' && job.steps) {
      const failed = job.steps.filter((step) => step.conclusion === 'failure');
      for (const step of failed) {
        console.log(`   失败步骤：${step.name}`);
      }
      console.log(`\n---- ${job.name} 日志尾部 ----`);
      console.log(await fetchJobLogTail(repo, job.id, token));
      console.log('---- 日志结束 ----\n');
    }
  }
}

main().catch((error) => {
  console.error(`查询失败：${error.message}`);
  process.exitCode = 1;
});
