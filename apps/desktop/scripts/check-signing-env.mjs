#!/usr/bin/env node
/** 签名构建前置检查：缺少证书/公证凭据时尽早失败并给出明确提示。 */

const target = process.argv[2];
const optional = process.argv.includes('--optional');
if (target !== 'mac' && target !== 'win') {
  console.error('用法: check-signing-env.mjs <mac|win> [--optional]');
  process.exit(2);
}

const env = process.env;
const appleIdFlow = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
const apiKeyFlow = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
const signingVars =
  target === 'mac'
    ? ['CSC_LINK', 'CSC_KEY_PASSWORD', ...appleIdFlow, ...apiKeyFlow]
    : ['CSC_LINK', 'CSC_KEY_PASSWORD'];
const anyConfigured = signingVars.some((name) => Boolean(env[name]));

if (!anyConfigured && optional) {
  console.log(`signing env: ${target} 未配置签名凭据，将生成 unsigned 降级产物`);
  process.exit(0);
}

const missing = [];
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD']) {
  if (!env[name]) missing.push(name);
}

if (target === 'mac') {
  const hasAppleId = appleIdFlow.every((name) => Boolean(env[name]));
  const hasApiKey = apiKeyFlow.every((name) => Boolean(env[name]));
  if (!hasAppleId && !hasApiKey) {
    missing.push('APPLE_ID+APPLE_APP_SPECIFIC_PASSWORD+APPLE_TEAM_ID 或 APPLE_API_KEY+APPLE_API_KEY_ID+APPLE_API_ISSUER');
  }
}

if (missing.length > 0) {
  console.error(`签名构建缺少环境变量/CI secrets：\n  - ${missing.join('\n  - ')}`);
  console.error('配置方法见 docs/knowledge/signing.md；未配置时 CI 只生成 unsigned 降级产物。');
  process.exit(1);
}
console.log(`signing env: ${target} 凭据齐全`);
