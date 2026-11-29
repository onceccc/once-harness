/**
 * JSONL 会话存储：每个会话一个 append-only 文件；每个数据目录一个单写者锁。
 * 事件按宿主调用顺序串行写入；load 容忍最后一行崩溃残留。
 */

import { randomUUID } from 'node:crypto';
import { appendFile, link, mkdir, open, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isProcessAlive } from '@once/platform';
import type { HarnessEvent, Logger, SessionStore, SessionSummary } from '@once/plugin-sdk';

interface LockInfo {
  pid: number;
  token: string;
  startedAt: number;
}

export interface JsonlStoreOptions {
  root: string;
  logger?: Logger;
}

export class StoreLockedError extends Error {
  readonly code = 'store_locked';

  constructor(message: string) {
    super(message);
    this.name = 'StoreLockedError';
  }
}

export class SessionNotFoundError extends Error {
  readonly code = 'session_not_found';

  constructor(sessionId: string) {
    super(`会话不存在: ${sessionId}`);
    this.name = 'SessionNotFoundError';
  }
}

export class JsonlSessionStore implements SessionStore {
  private readonly rootDir: string;
  private readonly sessionsDir: string;
  private readonly runDir: string;
  private readonly lockPath: string;
  private readonly takeoverPath: string;
  private readonly logger?: Logger;
  private lock: LockInfo | undefined;
  private closing = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: JsonlStoreOptions) {
    this.rootDir = resolve(options.root);
    this.sessionsDir = join(this.rootDir, 'sessions');
    this.runDir = join(this.rootDir, 'run');
    this.lockPath = join(this.runDir, 'store.lock');
    this.takeoverPath = join(this.runDir, 'store.lock.takeover');
    this.logger = options.logger;
  }

  async init(): Promise<void> {
    if (this.lock) return;
    this.closing = false;
    await mkdir(this.sessionsDir, { recursive: true });
    await mkdir(this.runDir, { recursive: true });

    const info: LockInfo = {
      pid: process.pid,
      token: randomUUID(),
      startedAt: Math.round(Date.now() - process.uptime() * 1000),
    };

    for (let attempt = 0; attempt < 40; attempt++) {
      if (await this.tryCreateLock(info)) {
        this.lock = info;
        return;
      }
      const current = await readLock(this.lockPath);
      if (current && current.pid === process.pid) {
        throw new StoreLockedError(`同一进程已有存储写者占用: ${this.rootDir}`);
      }
      if (current && isProcessAlive(current.pid)) {
        throw new StoreLockedError(`数据目录已被 pid ${current.pid} 占用: ${this.rootDir}`);
      }
      await this.clearStaleLock();
      await delay(20 + Math.min(attempt, 10) * 10);
    }
    throw new StoreLockedError(`无法获取存储写锁: ${this.rootDir}`);
  }

  append(sessionId: string, events: ReadonlyArray<HarnessEvent>): Promise<void> {
    if (!this.lock || this.closing) {
      return Promise.reject(new Error('JsonlSessionStore 尚未 init 或正在关闭'));
    }
    try {
      assertSafeSessionId(sessionId);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    if (events.length === 0) return Promise.resolve();
    const payload = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
    const file = this.eventsPath(sessionId);

    const task = this.queue.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      await appendText(file, payload);
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  async load(sessionId: string): Promise<HarnessEvent[]> {
    this.assertReady();
    assertSafeSessionId(sessionId);
    await this.waitForWrites();
    let text: string;
    try {
      text = await readFile(this.eventsPath(sessionId), 'utf8');
    } catch (err) {
      if (isCode(err, 'ENOENT')) throw new SessionNotFoundError(sessionId);
      throw err;
    }
    return parseLines(text, (message) => this.logger?.warn(message));
  }

  async list(): Promise<SessionSummary[]> {
    this.assertReady();
    await this.waitForWrites();
    let entries;
    try {
      entries = await readdir(this.sessionsDir, { withFileTypes: true });
    } catch (err) {
      if (isCode(err, 'ENOENT')) return [];
      throw err;
    }

    const summaries: SessionSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = join(this.sessionsDir, entry.name, 'events.jsonl');
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue;
      }
      const events = parseLines(text, () => undefined);
      const created = events.find((event) => event.type === 'session.created') as
        | (HarnessEvent & { type: 'session.created' })
        | undefined;
      if (!created) continue;
      let updatedAt = created.at;
      let model = created.model;
      for (const event of events) {
        updatedAt = Math.max(updatedAt, event.at);
        if (event.type === 'session.model.changed') {
          const changed = event as HarnessEvent & { type: 'session.model.changed' };
          if (typeof changed.model === 'string' && changed.model !== '') model = changed.model;
        }
      }
      summaries.push({
        id: created.sessionId,
        cwd: created.cwd,
        model,
        createdAt: created.at,
        updatedAt,
      });
    }
    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  }

  /** 插件卸载时调用：先等写入完成，再仅在 token 匹配时释放锁。 */
  async close(): Promise<void> {
    this.closing = true;
    await this.waitForWrites();
    const lock = this.lock;
    this.lock = undefined;
    if (!lock) return;
    const current = await readLock(this.lockPath);
    if (current?.token === lock.token) {
      await unlink(this.lockPath).catch((err: unknown) => {
        if (!isCode(err, 'ENOENT')) this.logger?.warn(`释放存储锁失败: ${String(err)}`);
      });
    } else {
      this.logger?.warn('存储锁已被其他写者接管，跳过释放');
    }
  }

  get lockFile(): string {
    return this.lockPath;
  }

  private assertReady(): void {
    if (!this.lock) throw new Error('JsonlSessionStore 尚未 init');
  }

  private eventsPath(sessionId: string): string {
    return join(this.sessionsDir, sessionId, 'events.jsonl');
  }

  private async waitForWrites(): Promise<void> {
    await this.queue.catch(() => undefined);
  }

  /**
   * 先写临时文件再硬链接到 lockPath：link 原子失败于 EEXIST，
   * 且读到的锁内容一定是完整的，避免“空锁文件被误判为 stale”。
   */
  private async tryCreateLock(info: LockInfo): Promise<boolean> {
    const temp = join(this.runDir, `.store.lock.${process.pid}.${info.token}.tmp`);
    await writeFile(temp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
    try {
      await link(temp, this.lockPath);
      return true;
    } catch (err) {
      if (isCode(err, 'EEXIST')) return false;
      throw err;
    } finally {
      await rm(temp, { force: true });
    }
  }

  /**
   * stale 接管用 takeover 边车互斥，避免两个进程同时删除对方刚创建的新锁。
   */
  private async clearStaleLock(): Promise<void> {
    const guard: LockInfo = {
      pid: process.pid,
      token: randomUUID(),
      startedAt: Math.round(Date.now() - process.uptime() * 1000),
    };
    if (!(await this.tryCreateTakeover(guard))) {
      const holder = await readLock(this.takeoverPath);
      if (holder && !isProcessAlive(holder.pid)) {
        await unlink(this.takeoverPath).catch(() => undefined);
      }
      return;
    }

    try {
      const current = await readLock(this.lockPath);
      if (current && isProcessAlive(current.pid)) return;
      if (current && current.pid === process.pid) return;
      await unlink(this.lockPath).catch((err: unknown) => {
        if (!isCode(err, 'ENOENT')) throw err;
      });
    } finally {
      await unlink(this.takeoverPath).catch(() => undefined);
    }
  }

  private async tryCreateTakeover(info: LockInfo): Promise<boolean> {
    const temp = join(this.runDir, `.store.takeover.${process.pid}.${info.token}.tmp`);
    await writeFile(temp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
    try {
      await link(temp, this.takeoverPath);
      return true;
    } catch (err) {
      if (isCode(err, 'EEXIST')) return false;
      throw err;
    } finally {
      await rm(temp, { force: true });
    }
  }
}

export function assertSafeSessionId(sessionId: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(sessionId)) {
    throw new Error(`非法会话 id: ${sessionId}`);
  }
}

function parseLines(text: string, warn: (message: string) => void): HarnessEvent[] {
  const lines = text.split('\n');
  const events: HarnessEvent[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line || line.trim() === '') continue;
    try {
      events.push(JSON.parse(line) as HarnessEvent);
    } catch {
      warn(`忽略无法解析的 JSONL 行（第 ${index + 1} 行），可能是崩溃残留`);
    }
  }
  return events;
}

async function readLock(path: string): Promise<LockInfo | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as LockInfo).pid === 'number' &&
      typeof (parsed as LockInfo).token === 'string'
    ) {
      return parsed as LockInfo;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function appendText(file: string, text: string): Promise<void> {
  await appendFile(file, text, { encoding: 'utf8', mode: 0o666 });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}
