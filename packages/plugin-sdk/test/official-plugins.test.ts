import test from 'node:test';
import assert from 'node:assert/strict';
import { runPluginConformanceTests, type Plugin } from '@once/plugin-sdk';
import anthropicPlugin from '@once/plugin-provider-anthropic';
import auditPlugin from '@once/plugin-audit-export';
import openaiPlugin from '@once/plugin-provider-openai';
import budgetPlugin, { createContextBudgetPlugin } from '@once/plugin-context-budget';
import policyPlugin from '@once/plugin-policy-default';
import promptPlugin from '@once/plugin-prompt-default';
import storePlugin from '@once/plugin-store-jsonl';
import fsPlugin from '@once/plugin-tools-fs';
import shellPlugin from '@once/plugin-tools-shell';

const plugins: Array<{ name: string; plugin: Plugin }> = [
  { name: 'provider-anthropic', plugin: anthropicPlugin },
  { name: 'provider-openai', plugin: openaiPlugin },
  { name: 'context-budget(default)', plugin: budgetPlugin },
  { name: 'context-budget(custom)', plugin: createContextBudgetPlugin({ maxInputTokens: 100 }) },
  { name: 'policy-default', plugin: policyPlugin },
  { name: 'prompt-default', plugin: promptPlugin },
  { name: 'store-jsonl', plugin: storePlugin },
  { name: 'tools-fs', plugin: fsPlugin },
  { name: 'tools-shell', plugin: shellPlugin },
  { name: 'audit-export', plugin: auditPlugin },
];

test('官方插件全部通过 SDK 一致性测试', async () => {
  for (const { name, plugin } of plugins) {
    const report = await runPluginConformanceTests(plugin, {
      manifest: { apiVersion: 1, main: './dist/index.js' },
      platform: 'darwin',
    });
    const failed = report.cases.filter((item) => !item.passed);
    assert.equal(report.passed, true, `${name}: ${JSON.stringify(failed)}`);
  }
});
