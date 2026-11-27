import type { Tool, ToolSpec } from '@once-harness/core';

/**
 * 工具注册表。
 *
 * 内置工具与 MCP 外部工具在这里完全同构——都只是 Tool 实例，
 * 唯一的差异是来源标识，避免出现两套执行路径。
 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    const name = tool.spec.name;
    if (this.tools.has(name)) {
      throw new Error(`工具重名：${name}`);
    }
    this.tools.set(name, tool);
  }

  registerAll(tools: readonly Tool[]): void {
    for (const tool of tools) this.register(tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  specs(): ToolSpec[] {
    return this.list().map((tool) => tool.spec);
  }

  get size(): number {
    return this.tools.size;
  }
}
