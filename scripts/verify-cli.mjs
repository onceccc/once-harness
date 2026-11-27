#!/usr/bin/env node
/**
 * CLI 能力端到端验证。
 *
 * 覆盖 CI 此前缺失的两条链路：
 * 1. MCP 外部工具接入 —— 启动真实 MCP 服务子进程，确认工具被注册进执行链路。
 * 2. 会话恢复 —— 从检查点还原并沿用同一 sessionId。
 *
 * 这两项此前只在 macOS 上手工跑过，没有进入双平台回归。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const log = (message) => console.log(`[verify-cli] ${message}`);

function runCli(args, timeoutMs = 90_000) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/cli/src/main.ts', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI 执行超时（${timeoutMs}ms）\n${output.slice(-3000)}`));
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, output });
    });
  });
}

async function main() {
  const workdir = await mkdtemp(join(tmpdir(), 'oh-verify-cli-'));
  const dataDir = join(workdir, 'state');
  const mcpFixture = resolve('packages/runtime/test/fixtures/mcp-server.mjs');

  try {
    // ---- 1. MCP 接入 ----
    const first = await runCli([
      '--cwd',
      workdir,
      '--task',
      'MCP 接入验证',
      '--yes',
      '--data-dir',
      dataDir,
      '--mcp',
      `node ${mcpFixture}`,
    ]);

    assert.equal(first.code, 0, `CLI 退出码非零\n${first.output.slice(-2000)}`);
    assert.match(first.output, /MCP: node 提供 1 个工具/, 'MCP 工具未被列出');

    // echo 必须和内置工具并列出现在注册表里，证明它们走同一条执行路径
    const toolLine = first.output.split('\n').find((line) => line.startsWith('工具:'));
    assert.ok(toolLine, '未打印工具列表');
    assert.ok(toolLine.includes('echo'), `MCP 工具未注册：${toolLine}`);
    assert.ok(toolLine.includes('read_file'), `内置工具丢失：${toolLine}`);
    log(`MCP 接入正常：${toolLine.trim()}`);

    // ---- 2. 会话恢复 ----
    const sessionMatch = first.output.match(/会话\s+(ses_[a-z0-9]+)\s+完成/);
    assert.ok(sessionMatch, '未从输出中解析到 sessionId');
    const sessionId = sessionMatch[1];
    log(`首次会话：${sessionId}`);

    const second = await runCli([
      '--resume',
      sessionId,
      '--task',
      '继续',
      '--yes',
      '--data-dir',
      dataDir,
    ]);

    assert.equal(second.code, 0, `恢复会话退出码非零\n${second.output.slice(-2000)}`);
    assert.match(second.output, /已从检查点恢复/, '未进入恢复模式');
    assert.ok(second.output.includes(sessionId), '恢复后的 sessionId 与原来不一致');
    assert.match(second.output, /stop=end_turn/, '恢复后的轮次未正常结束');
    log(`会话恢复正常：${sessionId}`);

    // ---- 3. 恢复不存在的会话必须失败 ----
    const missing = await runCli(['--resume', 'ses_not_exist', '--task', 'x', '--yes', '--data-dir', dataDir]);
    assert.notEqual(missing.code, 0, '恢复不存在的会话应当以非零码退出');
    assert.match(missing.output, /找不到会话检查点/, '缺少明确的错误信息');
    log('不存在的会话被正确拒绝');

    log('全部断言通过');
  } catch (error) {
    console.error(`\n[verify-cli] 断言失败：${error.message}`);
    throw error;
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

main().catch(() => {
  process.exitCode = 1;
});
