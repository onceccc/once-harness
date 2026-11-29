import test from 'node:test';
import assert from 'node:assert/strict';
import { pluginDescription } from '@once/plugin-ui-default';

const builtinIds = [
  '@once/plugin-context-budget',
  '@once/plugin-demo-mock-provider',
  '@once/plugin-demo-tools',
  '@once/plugin-demo-policy',
  '@once/plugin-demo-prompt',
  '@once/plugin-policy-default',
  '@once/plugin-prompt-default',
  '@once/plugin-provider-anthropic',
  '@once/plugin-provider-openai',
  '@once/plugin-store-jsonl',
  '@once/plugin-tools-fs',
  '@once/plugin-tools-shell',
  '@once/plugin-mcp-bridge',
  '@once/plugin-audit-export',
  '@once/plugin-sidecar',
];

test('内置插件都有功能描述，第三方插件回退为 undefined', () => {
  for (const id of builtinIds) {
    const text = pluginDescription(id);
    assert.ok(text !== undefined && text.length > 0, `缺少描述: ${id}`);
  }
  assert.equal(pluginDescription('some-community-plugin'), undefined);
});
