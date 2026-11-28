/** JSON Schema 子集：type / properties / required / enum / items / additionalProperties。 */

export type JsonSchemaType =
  | 'object'
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'array'
  | 'null';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonSchema {
  type?: JsonSchemaType | readonly JsonSchemaType[];
  description?: string;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  enum?: readonly JsonValue[];
  items?: JsonSchema;
  additionalProperties?: boolean;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export function validateValue(schema: JsonSchema, value: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  walk(schema, value, '$', issues);
  return issues;
}

function walk(schema: JsonSchema, value: unknown, path: string, issues: ValidationIssue[]): void {
  if (schema.enum && !schema.enum.some((item) => jsonEqual(item, value))) {
    issues.push({ path, message: `值必须是枚举之一: ${schema.enum.map(String).join(', ')}` });
    return;
  }
  if (schema.type !== undefined && !matchesType(schema.type, value)) {
    issues.push({ path, message: `类型应为 ${formatType(schema.type)}，实际为 ${describe(value)}` });
    return;
  }
  if (isObject(value) && schema.properties) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) {
        issues.push({ path: `${path}.${key}`, message: '缺少必填字段' });
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (key in value) {
        walk(child, value[key], `${path}.${key}`, issues);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) {
          issues.push({ path: `${path}.${key}`, message: '不允许的额外字段' });
        }
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => walk(schema.items as JsonSchema, item, `${path}[${index}]`, issues));
  }
}

function matchesType(type: JsonSchemaType | readonly JsonSchemaType[], value: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((item) => matchesSingleType(item, value));
}

function matchesSingleType(type: JsonSchemaType, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

function formatType(type: JsonSchemaType | readonly JsonSchemaType[]): string {
  return typeof type === 'string' ? type : type.join(' | ');
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => jsonEqual(a[key], b[key]));
  }
  return false;
}
