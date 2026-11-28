/**
 * 插件安装边界：只允许 npm 包说明符，以参数数组调用 npm，安装到 <dataDir>/plugins。
 * 安装目录自带 package.json + package-lock.json；项目配置不能触发这里。
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Logger } from '@once/kernel';

export type NpmRunner = (args: readonly string[], cwd: string) => Promise<void>;

export interface PluginInstallerOptions {
  dataDir: string;
  logger: Logger;
  installDir?: string;
  npmRunner?: NpmRunner;
}

export interface InstalledPackage {
  name: string;
  version: string;
  directory: string;
}

export class InstallError extends Error {
  readonly code = 'install_error';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'InstallError';
  }
}

const PACKAGE_SPEC = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~*xX+-]+)?$/;

export class PluginInstaller {
  readonly installDir: string;
  private readonly npmRunner: NpmRunner;

  constructor(private readonly options: PluginInstallerOptions) {
    this.installDir = resolve(options.installDir ?? join(resolve(options.dataDir), 'plugins'));
    this.npmRunner = options.npmRunner ?? defaultNpmRunner;
  }

  static parsePackageName(spec: string): string {
    if (!PACKAGE_SPEC.test(spec)) {
      throw new InstallError(
        `非法插件说明符: ${spec}（只允许 npm 包名，可带 @version；本地路径请用 --plugin）`,
      );
    }
    const at = spec.lastIndexOf('@');
    if (at > 0) return spec.slice(0, at);
    return spec;
  }

  async install(spec: string): Promise<InstalledPackage> {
    const name = PluginInstaller.parsePackageName(spec);
    await this.ensureProject();
    this.options.logger.info(`安装插件: ${spec}`);
    try {
      await this.npmRunner(
        ['install', spec, '--save-exact', '--no-audit', '--no-fund'],
        this.installDir,
      );
    } catch (err) {
      throw new InstallError(`npm install ${spec} 失败: ${errorMessage(err)}`, { cause: err });
    }
    return this.readInstalled(name);
  }

  async remove(name: string): Promise<void> {
    await this.ensureProject();
    try {
      await this.npmRunner(['uninstall', name, '--no-audit', '--no-fund'], this.installDir);
    } catch (err) {
      throw new InstallError(`npm uninstall ${name} 失败: ${errorMessage(err)}`, { cause: err });
    }
  }

  async readInstalled(name: string): Promise<InstalledPackage> {
    const directory = join(this.installDir, 'node_modules', name);
    let text: string;
    try {
      text = await readFile(join(directory, 'package.json'), 'utf8');
    } catch (err) {
      throw new InstallError(`插件未安装成功: ${name}`, { cause: err });
    }
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new InstallError(`插件 package.json 不是合法 JSON: ${name}`);
    }
    if (!isRecord(json)) throw new InstallError(`插件 package.json 不是对象: ${name}`);
    const installedName = json['name'];
    const version = json['version'];
    if (typeof installedName !== 'string' || installedName !== name) {
      throw new InstallError(`安装结果与包名不一致: 期望 ${name}，实际 ${String(installedName)}`);
    }
    return {
      name,
      version: typeof version === 'string' ? version : '0.0.0',
      directory,
    };
  }

  async isInstalled(name: string): Promise<boolean> {
    try {
      await this.readInstalled(name);
      return true;
    } catch {
      return false;
    }
  }

  private async ensureProject(): Promise<void> {
    await mkdir(this.installDir, { recursive: true });
    const path = join(this.installDir, 'package.json');
    try {
      await readFile(path, 'utf8');
    } catch (err) {
      if (!isCode(err, 'ENOENT')) throw err;
      await writeFile(
        path,
        `${JSON.stringify(
          {
            name: 'once-installed-plugins',
            private: true,
            type: 'module',
            dependencies: {},
          },
          null,
          2,
        )}\n`,
      );
    }
  }
}

/** 优先复用当前 npm 的 JS 入口，避免 Windows 上 .cmd 与 shell 问题。 */
const defaultNpmRunner: NpmRunner = async (args, cwd) => {
  const execPath = process.env['npm_execpath'];
  const command = execPath && execPath.endsWith('.js') ? process.execPath : 'npm';
  const commandArgs = execPath && execPath.endsWith('.js') ? [execPath, ...args] : [...args];
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new InstallError(`npm 退出码 ${code ?? 'unknown'}: ${stderr.trim()}`));
    });
  });
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
