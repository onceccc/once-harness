/** 最小 semver 范围判断：支持 >= <= > < = ^ ~ 空格 AND 与 ||。 */

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

export function satisfiesVersion(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  const normalized = range.trim();
  if (normalized === '' || normalized === '*') return true;
  for (const alternative of normalized.split('||')) {
    if (satisfiesAll(parsed, alternative.trim())) return true;
  }
  return false;
}

function satisfiesAll(version: ParsedVersion, range: string): boolean {
  if (range === '') return true;
  const tokens = range.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/);
  for (const token of tokens) {
    if (token === '') continue;
    if (!satisfiesToken(version, token)) return false;
  }
  return true;
}

function satisfiesToken(version: ParsedVersion, token: string): boolean {
  if (token === '*' || token === 'x') return true;
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
  if (!match) return false;
  const operator = match[1] ?? '=';
  const target = parseVersion(match[2] ?? '');
  if (!target) return false;

  switch (operator) {
    case '>=':
      return compare(version, target) >= 0;
    case '<=':
      return compare(version, target) <= 0;
    case '>':
      return compare(version, target) > 0;
    case '<':
      return compare(version, target) < 0;
    case '=':
      return compare(version, target) === 0;
    case '^': {
      const upper =
        target.major > 0
          ? { major: target.major + 1, minor: 0, patch: 0 }
          : target.minor > 0
            ? { major: 0, minor: target.minor + 1, patch: 0 }
            : { major: 0, minor: 0, patch: target.patch + 1 };
      return compare(version, target) >= 0 && compare(version, upper) < 0;
    }
    case '~':
      return (
        compare(version, target) >= 0 &&
        compare(version, { major: target.major, minor: target.minor + 1, patch: 0 }) < 0
      );
    default:
      return false;
  }
}

function parseVersion(value: string): ParsedVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compare(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}
