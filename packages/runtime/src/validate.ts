import type { InputSchema, SchemaProperty } from '@once-harness/core';

export interface ValidationSuccess {
  ok: true;
  value: Record<string, unknown>;
}

export interface ValidationFailure {
  ok: false;
  errors: string[];
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

/**
 * 按工具声明的 schema 子集校验模型给出的参数。
 *
 * 不引入 AJV 的理由：内核只支持有限的 schema 子集，自己实现约百行即可，
 * 既避免第三方依赖，也让错误信息更贴近模型可理解的表述（便于自我纠正）。
 */
export function validateInput(schema: InputSchema, input: unknown): ValidationResult {
  const errors: string[] = [];

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: ['参数必须是 JSON 对象'] };
  }

  const record = input as Record<string, unknown>;
  const properties = schema.properties ?? {};

  for (const required of schema.required ?? []) {
    if (record[required] === undefined) {
      errors.push(`缺少必填参数：${required}`);
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const property = properties[key];
    if (!property) {
      if (schema.additionalProperties === false) {
        errors.push(`不支持的参数：${key}`);
      }
      continue;
    }
    errors.push(...checkProperty(key, property, value));
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: record };
}

function checkProperty(name: string, property: SchemaProperty, value: unknown): string[] {
  const errors: string[] = [];

  if (property.enum && !property.enum.includes(value)) {
    errors.push(`参数 ${name} 必须是以下之一：${property.enum.map(String).join(', ')}`);
    return errors;
  }

  switch (property.type) {
    case 'string':
      if (typeof value !== 'string') errors.push(`参数 ${name} 应为字符串`);
      break;
    case 'number':
      if (typeof value !== 'number' || Number.isNaN(value)) errors.push(`参数 ${name} 应为数字`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`参数 ${name} 应为布尔值`);
      break;
    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`参数 ${name} 应为数组`);
      } else if (property.items) {
        value.forEach((item, index) => {
          errors.push(...checkProperty(`${name}[${index}]`, property.items as SchemaProperty, item));
        });
      }
      break;
    case 'object':
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        errors.push(`参数 ${name} 应为对象`);
      }
      break;
  }

  return errors;
}
