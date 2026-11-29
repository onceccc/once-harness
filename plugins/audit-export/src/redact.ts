/** 审计导出脱敏：按字段名与常见凭据形态把值替换为 [redacted]。 */

export const REDACTED = '[redacted]';

/**
 * 字段名归一化后判断，避免把 maxInputTokens 之类的普通配置误伤。
 * 与协议层 config.get 的脱敏规则保持一致。
 */
export function isSecretKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[-_]/g, '');
  return (
    name === 'token' ||
    name.endsWith('token') ||
    name === 'secret' ||
    name.endsWith('secret') ||
    name === 'password' ||
    name.endsWith('password') ||
    name === 'credential' ||
    name === 'credentials' ||
    name === 'authorization' ||
    name === 'apikey' ||
    name.endsWith('apikey') ||
    name === 'accesskey' ||
    name.endsWith('accesskey') ||
    name === 'privatekey' ||
    name.endsWith('privatekey')
  );
}

/** 常见凭据形态：私钥块、Bearer、供应商前缀 token、AWS Access Key。 */
const PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

export function redactText(text: string): string {
  let result = text;
  for (const pattern of PATTERNS) result = result.replace(pattern, REDACTED);
  return result;
}

/** 递归脱敏：字段名命中直接替换；字符串可选按凭据形态替换。 */
export function redactValue(value: unknown, redactPatterns = true): unknown {
  if (typeof value === 'string') return redactPatterns ? redactText(value) : value;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, redactPatterns));
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = isSecretKey(key) ? REDACTED : redactValue(item, redactPatterns);
    }
    return result;
  }
  return value;
}
