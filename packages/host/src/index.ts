export * from './config.js';
export * from './logger.js';
export * from './host.js';
export * from './installer.js';
export * from './plugin-lifecycle.js';
export * from './plugin-loader.js';
export * from './version.js';

/**
 * 客户端需要的公共契约由宿主转出，客户端不直接依赖 @once/kernel。
 * 只导出类型，避免把内核实现暴露给客户端运行时。
 */
export type {
  ApprovalHandler,
  ApprovalRequest,
  ApprovalResponse,
  ContentBlock,
  Decision,
  HarnessEvent,
  Logger,
  Message,
  Plugin,
  Provider,
  SessionHandle,
  SessionSummary,
  SessionView,
  Tool,
  ToolResult,
  TurnResult,
  UserInput,
  Usage,
} from '@once/kernel';
