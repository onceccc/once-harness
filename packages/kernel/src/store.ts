/** 会话存储契约：宿主选定唯一 store，内核只产生事件。 */

import type { HarnessEvent } from './events.js';

export interface SessionSummary {
  id: string;
  cwd: string;
  model: string;
  createdAt: number;
  updatedAt: number;
}

export interface SessionStore {
  init(): Promise<void>;
  append(sessionId: string, events: ReadonlyArray<HarnessEvent>): Promise<void>;
  load(sessionId: string): Promise<HarnessEvent[]>;
  list(): Promise<SessionSummary[]>;
}
