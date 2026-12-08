/**
 * @ai-generated 鲁班（TAPD MCP 2.2.0 A-7 / F18；交互体验优化：方向键选择 / ANSI 配色 / 隐藏输入）
 * @ai-validated 需测试验证（init.test.ts 全绿，含 raw 选择 / secret / NO_COLOR 单测）
 * @developer-review 需人工审核
 */

/**
 * F18（2.2.0 PRD）：npx 交互式引导安装（init 子命令）。
 *
 * `npx @xihe-lab/tapd-mcp-server init` 分步引导生成客户端配置，替代手动拼接
 * 一长串环境变量安装命令；bin 入口仅在 argv[2] === 'init' 时进入本模块，
 * 无参数启动 stdio MCP server 的路径完全不受影响（向后兼容）。
 *
 * 设计约束：
 *  - 零额外依赖：选项用 node:readline 的 emitKeypressEvents + setRawMode 实现
 *    方向键选择（↑/↓ 或 j/k 移动，回车确认，Ctrl+C 优雅退出，ANSI 清除重绘）；
 *    Token/密码用 rawMode 隐藏输入（回显 *，支持退格与粘贴，不落明文）；
 *    连通性校验复用 core 的 TapdClient（GET /users/info，尊重 TAPD_API_BASE_URL），
 *    成功时自动提取 nick 作为 TAPD_NICK_NAME 默认值；失败提示原因，可重试或跳过。
 *  - ANSI 配色遵循 NO_COLOR 环境变量与输出流 isTTY 自动降级为纯文本；
 *    deps.color 可强制开/关（测试注入）。
 *  - 非 TTY（管道 / CI）不进入问答，给出清晰提示后以退出码 1 结束。
 *  - 配置生成是纯函数（buildMcpEnv / buildMcpJsonSnippet / buildClaudeAddArgs /
 *    mergeMcpJson / maskSecret / shellQuote），init.test.ts 直接覆盖。
 *  - 交互与副作用全部可注入（RunInitDeps：select / readSecret / verify 等）；
 *    注入的输入流不支持 setRawMode 时平滑降级为编号选择与明文行输入，
 *    单测用脚本化输入流驱动完整会话，不触真实网络与文件系统。
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { emitKeypressEvents, type Key } from 'node:readline';
import * as readline from 'node:readline/promises';
import { dirname, join } from 'node:path';
import { stdin, stdout } from 'node:process';
import type { Readable, Writable } from 'node:stream';
import { TapdClient } from '@xihe-lab/tapd-core';

const SERVER_PACKAGE = '@xihe-lab/tapd-mcp-server';
const DEFAULT_VERSION_TAG = 'latest';
const SECRET_KEYS: ReadonlySet<string> = new Set(['TAPD_ACCESS_TOKEN', 'TAPD_API_PASSWORD']);

function packageSpec(versionTag = DEFAULT_VERSION_TAG): string {
  const tag = versionTag.trim() || DEFAULT_VERSION_TAG;
  return `${SERVER_PACKAGE}@${tag}`;
}

export type TargetClient = 'claude' | 'cursor' | 'json';
export type AuthMode = 'token' | 'basic';

export interface InitAnswers {
  client: TargetClient;
  authMode: AuthMode;
  accessToken?: string;
  apiUser?: string;
  apiPassword?: string;
  nickName?: string;
  defaultWorkspaceId?: string;
  readonlyMode: boolean;
  maxDailyEffort?: string;
}

export interface CredentialInput {
  authMode: AuthMode;
  accessToken?: string;
  apiUser?: string;
  apiPassword?: string;
}

export interface VerifyResult {
  ok: boolean;
  nick?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// 纯函数：配置生成
// ---------------------------------------------------------------------------

/**
 * 由引导答案组装 MCP server 的环境变量。
 * 字段语义互不冒充：basic 模式绝不携带 accessToken，反之亦然；空值一律省略。
 */
export function buildMcpEnv(answers: InitAnswers): Record<string, string> {
  const env: Record<string, string> = {};
  if (answers.authMode === 'token') {
    if (answers.accessToken) env.TAPD_ACCESS_TOKEN = answers.accessToken;
  } else {
    if (answers.apiUser) env.TAPD_API_USER = answers.apiUser;
    if (answers.apiPassword) env.TAPD_API_PASSWORD = answers.apiPassword;
  }
  if (answers.nickName) env.TAPD_NICK_NAME = answers.nickName;
  if (answers.defaultWorkspaceId) env.TAPD_DEFAULT_WORKSPACE_ID = answers.defaultWorkspaceId;
  if (answers.readonlyMode) env.TAPD_PERMISSION_MODE = 'readonly';
  if (answers.maxDailyEffort) env.TAPD_MAX_DAILY_EFFORT = answers.maxDailyEffort;
  return env;
}

export const DEFAULT_SERVER_NAME = 'tapd';

/** MCP 服务名：mcpServers 键与 claude mcp add/remove 的 server 名 */
const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function isValidServerName(name: string): boolean {
  return SERVER_NAME_RE.test(name) && name.length <= 64;
}

/** 配置生成公共参数：serverName 为 mcpServers 键；versionTag 为安装版本 */
export interface SpecOptions {
  serverName?: string;
  versionTag?: string;
}

function resolveName(serverName?: string): string {
  return serverName ?? DEFAULT_SERVER_NAME;
}

/** mcpServers.<name> 条目（.mcp.json / .cursor/mcp.json / 粘贴片段同构） */
function buildTapdEntry(env: Record<string, string>, versionTag = DEFAULT_VERSION_TAG): Record<string, unknown> {
  return { command: 'npx', args: ['-y', packageSpec(versionTag)], env };
}

/** 标准配置片段（可直接粘贴到支持 mcpServers 的客户端配置中） */
export function buildMcpJsonSnippet(env: Record<string, string>, options: SpecOptions = {}): string {
  const name = resolveName(options.serverName);
  return JSON.stringify({ mcpServers: { [name]: buildTapdEntry(env, options.versionTag) } }, null, 2);
}

/** `claude mcp add` 的参数序列（spawn 无 shell 执行，值不做转义） */
export function buildClaudeAddArgs(
  env: Record<string, string>,
  scope?: 'local' | 'user' | 'project',
  options: SpecOptions = {},
): string[] {
  const args = ['mcp', 'add'];
  if (scope !== undefined && scope !== 'local') args.push('-s', scope);
  args.push(resolveName(options.serverName));
  for (const [key, value] of Object.entries(env)) args.push('-e', `${key}=${value}`);
  args.push('--', 'npx', '-y', packageSpec(options.versionTag));
  return args;
}

/** `claude mcp remove` 参数：直接 add 前先清掉同 scope 同名旧条目，避免 already exists 中断 */
export function buildClaudeRemoveArgs(scope?: 'local' | 'user' | 'project', options: SpecOptions = {}): string[] {
  const args = ['mcp', 'remove'];
  if (scope !== undefined && scope !== 'local') args.push('-s', scope);
  args.push(resolveName(options.serverName));
  return args;
}

/** shell 元字符白名单外的值加单引号（仅用于打印给人复制的命令行） */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** 打印用完整命令（含明文凭据，调用方需提示终端历史风险） */
export function buildClaudeAddCommand(
  env: Record<string, string>,
  scope?: 'local' | 'user' | 'project',
  options: SpecOptions = {},
): string {
  const parts = ['claude', 'mcp', 'add'];
  if (scope !== undefined && scope !== 'local') parts.push('-s', scope);
  parts.push(resolveName(options.serverName));
  for (const [key, value] of Object.entries(env)) parts.push('-e', `${key}=${shellQuote(value)}`);
  parts.push('--', 'npx', '-y', packageSpec(options.versionTag));
  return parts.join(' ');
}

/**
 * 敏感字段展示脱敏（仅日志/汇总显示；落盘与命令必须保留原值才能生效）。
 */
export function maskSecret(value: string): string {
  if (value.length <= 4) return '****';
  return `${value.slice(0, 2)}****${value.slice(-2)}`;
}

/**
 * 生成写入 .mcp.json / .cursor/mcp.json 的内容：保留文件里已有的其他配置，
 * 只新增/覆盖 mcpServers.<name>。existing 不是合法 JSON 时抛错，由调用方
 * 提示用户确认覆盖（绝不静默丢弃用户已有配置）。
 */
export function mergeMcpJson(
  existing: string | null,
  env: Record<string, string>,
  options: SpecOptions = {},
): string {
  const name = resolveName(options.serverName);
  const entry = buildTapdEntry(env, options.versionTag);
  if (existing === null || existing.trim() === '') {
    return `${JSON.stringify({ mcpServers: { [name]: entry } }, null, 2)}\n`;
  }
  const parsed: unknown = JSON.parse(existing);
  const root =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const rawServers = root.mcpServers;
  const servers =
    typeof rawServers === 'object' && rawServers !== null && !Array.isArray(rawServers)
      ? { ...(rawServers as Record<string, unknown>) }
      : {};
  servers[name] = entry;
  return `${JSON.stringify({ ...root, mcpServers: servers }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// 凭证校验（复用 core TapdClient，尊重 TAPD_API_BASE_URL）
// ---------------------------------------------------------------------------

export async function verifyCredentials(credentials: CredentialInput): Promise<VerifyResult> {
  try {
    const client =
      credentials.authMode === 'token'
        ? TapdClient.fromAccessToken(credentials.accessToken ?? '')
        : TapdClient.fromBasicAuth(credentials.apiUser ?? '', credentials.apiPassword ?? '');
    const info = await client.get<{ nick?: string }>('/users/info');
    const nick = typeof info?.nick === 'string' && info.nick !== '' ? info.nick : undefined;
    return { ok: true, nick };
  } catch (error) {
    // TapdError.message 常带多行详情/接管清单，引导界面只保留首行原因
    const message = (error instanceof Error ? error.message : String(error)).split('\n')[0].trim();
    return { ok: false, error: message };
  }
}

// ---------------------------------------------------------------------------
// 终端交互原语：ANSI 样式 / 方向键选择 / 隐藏输入（零外部依赖）
// ---------------------------------------------------------------------------

export type Style = (text: string) => string;

export interface AnsiStyles {
  /** 标题/欢迎横幅：青色粗体 */
  title: Style;
  /** 步骤号：蓝色粗体 */
  step: Style;
  /** 副标题/默认值/次要说明：灰暗 */
  dim: Style;
  /** 当前选中项：青色粗体 */
  selected: Style;
  /** 成功 ✓：绿色 */
  success: Style;
  /** 失败 ✗：红色 */
  error: Style;
  /** 警告/提示 ⚠：黄色 */
  warn: Style;
  /** 配置汇总 key：青色 */
  key: Style;
  /** 脱敏后的敏感值：黄色 */
  secret: Style;
}

const wrap = (code: string): Style => {
  return (text: string) => `\x1b[${code}m${text}\x1b[0m`;
};
const plain: Style = (text) => text;

/**
 * 配色启用判定：NO_COLOR 存在（任意值，含空串）即禁用；否则要求输出流为 TTY。
 */
export function resolveColorEnabled(output: Writable, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined) return false;
  return (output as { isTTY?: boolean | undefined }).isTTY === true;
}

export function createStyles(color: boolean): AnsiStyles {
  if (!color) {
    return {
      title: plain,
      step: plain,
      dim: plain,
      selected: plain,
      success: plain,
      error: plain,
      warn: plain,
      key: plain,
      secret: plain,
    };
  }
  return {
    title: wrap('1;36'),
    step: wrap('1;34'),
    dim: wrap('2'),
    selected: wrap('1;36'),
    success: wrap('32'),
    error: wrap('31'),
    warn: wrap('33'),
    key: wrap('36'),
    secret: wrap('33'),
  };
}

interface RawCapable extends Readable {
  setRawMode(mode: boolean): this;
  readonly isRaw?: boolean | undefined;
}

function asRawCapable(input: Readable): RawCapable | null {
  return typeof (input as Partial<RawCapable>).setRawMode === 'function'
    ? (input as RawCapable)
    : null;
}

/** rawMode 下 Ctrl+C 不产生 SIGINT，统一转 AbortError 由 runInit 的取消分支处理 */
function abortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

export interface TermIo {
  input: Readable;
  output: Writable;
  /** 缺省按 resolveColorEnabled 自动判定 */
  color?: boolean;
}

function enterRaw(io: TermIo): { raw: RawCapable; resumeRaw: boolean } {
  const raw = asRawCapable(io.input);
  if (!raw) throw new Error('当前输入流不支持 rawMode（需要交互式终端）');
  emitKeypressEvents(raw);
  const resumeRaw = raw.isRaw === true;
  raw.setRawMode(true);
  raw.resume();
  return { raw, resumeRaw };
}

/**
 * rawMode 方向键选择：↑/↓ 或 j/k 循环移动，回车确认，Ctrl+C 以 AbortError 退出。
 * 重绘用「上移 N 行 + 清除到底」保持界面干净；需要 setRawMode 能力的输入流。
 */
export async function selectOption(
  prompt: string,
  options: readonly string[],
  defaultIndex: number,
  io: TermIo,
): Promise<number> {
  if (options.length === 0) throw new Error('选项列表不能为空');
  const styles = createStyles(io.color ?? resolveColorEnabled(io.output));
  const { raw, resumeRaw } = enterRaw(io);
  let index = Math.min(Math.max(defaultIndex, 0), options.length - 1);
  const render = (first: boolean): void => {
    if (!first) io.output.write(`\x1b[${options.length + 2}A\r\x1b[J`);
    io.output.write(`${prompt}\n`);
    options.forEach((option, i) => {
      io.output.write(i === index ? `${styles.selected(`❯ ${option}`)}\n` : `${styles.dim(`  ${option}`)}\n`);
    });
    io.output.write(`${styles.dim('（↑/↓ 或 j/k 移动，回车确认）')}\n`);
  };
  render(true);
  return new Promise<number>((resolve, reject) => {
    const cleanup = (): void => {
      raw.off('keypress', onKey);
      if (!resumeRaw) raw.setRawMode(false);
    };
    const onKey = (_char: string, key: Key | undefined): void => {
      if (key !== undefined && key.ctrl && key.name === 'c') {
        cleanup();
        io.output.write('\n');
        reject(abortError());
        return;
      }
      if (key?.name === 'up' || key?.name === 'k') {
        index = (index + options.length - 1) % options.length;
        render(false);
        return;
      }
      if (key?.name === 'down' || key?.name === 'j') {
        index = (index + 1) % options.length;
        render(false);
        return;
      }
      if (key?.name === 'return' || key?.name === 'enter') {
        cleanup();
        resolve(index);
      }
    };
    raw.on('keypress', onKey);
  });
}

/**
 * rawMode 隐藏输入：逐字符读取，回显 *（退格回擦），回车结束，Ctrl+C 退出。
 * 全程不向输出流写任何明文字符；需要 setRawMode 能力的输入流。
 */
export async function readSecret(prompt: string, io: TermIo): Promise<string> {
  const { raw, resumeRaw } = enterRaw(io);
  io.output.write(prompt);
  return new Promise<string>((resolve, reject) => {
    let value = '';
    const cleanup = (): void => {
      raw.off('keypress', onKey);
      if (!resumeRaw) raw.setRawMode(false);
    };
    const onKey = (_char: string, key: Key | undefined): void => {
      if (key !== undefined && key.ctrl && key.name === 'c') {
        cleanup();
        io.output.write('\n');
        reject(abortError());
        return;
      }
      if (key?.name === 'return' || key?.name === 'enter' || key?.sequence === '\n') {
        cleanup();
        io.output.write('\n');
        resolve(value);
        return;
      }
      if (key?.name === 'backspace') {
        if (value.length > 0) {
          value = value.slice(0, -1);
          io.output.write('\b \b');
        }
        return;
      }
      if (key?.ctrl === true || key?.meta === true) return;
      const seq = key?.sequence;
      if (seq === undefined || seq === '' || seq.includes('\x1b')) return;
      value += seq;
      io.output.write('*');
    };
    raw.on('keypress', onKey);
  });
}

// ---------------------------------------------------------------------------
// 交互式引导
// ---------------------------------------------------------------------------

export interface RunInitDeps {
  /** 是否交互式终端，默认 process.stdin.isTTY === true（测试注入） */
  isTty?: () => boolean;
  /** readline 输入流，默认 process.stdin（测试注入脚本化会话用） */
  input?: Readable;
  /** readline 输出流，默认 process.stdout（测试捕获断言用） */
  output?: Writable;
  /** 强制开/关 ANSI 配色；缺省按 output.isTTY 与 NO_COLOR 自动判定 */
  color?: boolean;
  /** 选项选择器，默认 selectOption（raw 方向键）；测试桩注入 */
  select?: (prompt: string, options: readonly string[], defaultIndex: number) => Promise<number>;
  /** 隐藏输入，默认 readSecret（raw 不回显）；测试桩注入 */
  readSecret?: (prompt: string) => Promise<string>;
  /** 凭证校验，默认 verifyCredentials（测试注入免网络） */
  verify?: (credentials: CredentialInput) => Promise<VerifyResult>;
  /** claude mcp add 执行器，默认 spawn('claude')（测试注入） */
  execClaudeAdd?: (args: string[]) => Promise<number>;
  /** 读目标配置文件，缺省返回 null（默认实现 ENOENT → null） */
  readFile?: (filePath: string) => Promise<string | null>;
  /** 写目标配置文件（默认实现自动创建父目录） */
  writeFile?: (filePath: string, content: string) => Promise<void>;
  /** 配置文件写入基准目录，默认 process.cwd() */
  cwd?: string;
}

/** 默认 claude mcp add 执行：spawn 无 shell，stdio 直通；无法启动返回 -1 */
function execClaudeAddDefault(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('claude', args, { stdio: 'inherit' });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function defaultReadFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function defaultWriteFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
}

/**
 * 引导入口：5 步问答（客户端 / 鉴权凭据 / 连通性校验与昵称回填 / 默认项目 /
 * 只读与工时上限）→ 配置汇总 → 按目标客户端落盘或输出。
 * 返回进程退出码：0 成功；非 0 失败或取消。
 */
export async function runInit(deps: RunInitDeps = {}): Promise<number> {
  const output = deps.output ?? stdout;
  const styles = createStyles(deps.color ?? resolveColorEnabled(output));
  const say = (line: string): void => {
    output.write(`${line}\n`);
  };
  const ok = (message: string): void => {
    say(`${styles.success('✓')} ${message}`);
  };
  const fail = (message: string): void => {
    say(`${styles.error('✗')} ${message}`);
  };
  const warn = (message: string): void => {
    say(`${styles.warn('⚠')} ${message}`);
  };
  const step = (n: number, label: string): void => {
    say('');
    say(`${styles.step(`步骤 ${n}/5`)} ${styles.dim(`· ${label}`)}`);
  };

  if (!(deps.isTty ?? (() => stdin.isTTY === true))()) {
    say('[tapd-mcp-server init] 交互式引导需要终端（TTY）环境，当前标准输入不是终端（管道 / CI 场景）。');
    say('请在终端中直接运行：npx @xihe-lab/tapd-mcp-server init');
    say('手动配置可参考 README 的环境变量说明（https://www.npmjs.com/package/@xihe-lab/tapd-mcp-server）。');
    return 1;
  }

  const input = deps.input ?? stdin;
  let rl = readline.createInterface({ input, output });
  const ask = async (question: string): Promise<string> => (await rl.question(question)).trim();

  /** 进 rawMode 前必须 close 而非 pause：pause 不卸载 readline 的 keypress 回显监听，会导致明文泄露 */
  const withRawTurn = async <T>(fn: () => Promise<T>): Promise<T> => {
    rl.close();
    try {
      return await fn();
    } finally {
      rl = readline.createInterface({ input, output });
    }
  };

  /** raw 输入流走方向键选择；否则降级编号列表 + 数字输入（测试/脚本化会话） */
  const choose = async (prompt: string, options: readonly string[], fallbackIndex: number): Promise<number> => {
    if (deps.select) return deps.select(prompt, options, fallbackIndex);
    if (asRawCapable(input)) {
      return withRawTurn(() => selectOption(prompt, options, fallbackIndex, { input, output, color: deps.color }));
    }
    options.forEach((option, i) => {
      say(i === fallbackIndex ? `  ${i + 1}) ${option} ${styles.dim('（默认）')}` : `  ${i + 1}) ${option}`);
    });
    for (;;) {
      const answer = await ask(`请选择 [1-${options.length}]（回车=${fallbackIndex + 1}）：`);
      if (answer === '') return fallbackIndex;
      const picked = Number(answer);
      if (Number.isInteger(picked) && picked >= 1 && picked <= options.length) return picked - 1;
      warn(`请输入 1-${options.length} 之间的数字。`);
    }
  };

  /** Token/密码隐藏输入（raw 下不回显明文）；无法 raw 时降级普通行输入 */
  const secret = async (prompt: string): Promise<string> => {
    let value: string;
    if (deps.readSecret) {
      value = await deps.readSecret(prompt);
    } else if (asRawCapable(input)) {
      value = await withRawTurn(() => readSecret(prompt, { input, output, color: deps.color }));
    } else {
      value = await ask(prompt);
    }
    return value.trim();
  };

  const askYesNo = async (question: string, fallback: boolean): Promise<boolean> => {
    for (;;) {
      const suffix = fallback ? styles.dim('（回车=y）') : styles.dim('（回车=N）');
      const answer = await ask(`${question}${suffix}：`);
      if (answer === '') return fallback;
      const lower = answer.toLowerCase();
      if (lower === 'y' || lower === 'yes') return true;
      if (lower === 'n' || lower === 'no') return false;
      warn('请输入 y 或 n。');
    }
  };
  const askWorkspaceId = async (): Promise<string | undefined> => {
    for (;;) {
      const answer = await ask('默认项目 ID TAPD_DEFAULT_WORKSPACE_ID（回车跳过）：');
      if (answer === '') return undefined;
      if (/^\d+$/.test(answer)) return answer;
      warn('项目 ID 是纯数字（长 ID 请原样粘贴，勿丢精度）。');
    }
  };
  const askPositiveNumber = async (question: string): Promise<string | undefined> => {
    for (;;) {
      const answer = await ask(question);
      if (answer === '') return undefined;
      if (/^\d+(\.\d+)?$/.test(answer) && Number(answer) > 0) return answer;
      warn('请输入正数（如 8 或 7.5），或回车不设限。');
    }
  };

  try {
    const verify = deps.verify ?? verifyCredentials;

    say('');
    say(styles.title('TAPD MCP 交互式引导安装'));
    say(styles.dim('@xihe-lab/tapd-mcp-server init · Ctrl+C 随时退出 · ↑/↓ 或 j/k 选择，回车确认'));

    // 步骤 1：目标客户端
    step(1, '选择目标客户端');
    const clientIndex = await choose(
      '请选择目标客户端：',
      [
        'Claude Code（选安装级别后执行 claude mcp add，或生成配置片段）',
        'Cursor（打印配置片段，可选写入 .cursor/mcp.json）',
        '仅输出 JSON 配置片段',
      ],
      0,
    );
    const client: TargetClient = (['claude', 'cursor', 'json'] as const)[clientIndex];

    // 步骤 2：鉴权方式与凭据
    step(2, '选择鉴权方式');
    const authIndex = await choose(
      '请选择鉴权方式：',
      [
        '个人令牌 TAPD_ACCESS_TOKEN（推荐，支持读写）',
        'Basic Auth：TAPD_API_USER + TAPD_API_PASSWORD（仅只读）',
      ],
      0,
    );
    const authMode: AuthMode = authIndex === 1 ? 'basic' : 'token';
    const credentials: CredentialInput = { authMode };

    // 步骤 3：连通性校验 + 昵称回填（校验失败可重试 / 重输 / 跳过）
    step(3, '连通性校验（GET /users/info）');
    let verified: VerifyResult | null = null;
    let skippedVerify = false;
    credentialsLoop: for (;;) {
      if (authMode === 'token') {
        const token = await secret('请输入 TAPD_ACCESS_TOKEN（输入不回显）：');
        if (token === '') {
          warn('令牌不能为空。');
          continue;
        }
        credentials.accessToken = token;
      } else {
        const apiUser = await ask('请输入 TAPD_API_USER：');
        const apiPassword = await secret('请输入 TAPD_API_PASSWORD（输入不回显）：');
        if (apiUser === '' || apiPassword === '') {
          warn('API 用户与密码不能为空。');
          continue;
        }
        credentials.apiUser = apiUser;
        credentials.apiPassword = apiPassword;
      }
      verifyLoop: for (;;) {
        say('正在校验...');
        const result = await verify(credentials);
        if (result.ok) {
          verified = result;
          ok(result.nick ? `校验通过，当前身份：${result.nick}` : '校验通过。');
          break credentialsLoop;
        }
        fail(`校验失败：${result.error ?? '未知错误'}`);
        const action = await choose(
          '校验失败，下一步：',
          ['重试校验（相同凭据）', '重新输入凭据', '跳过校验继续'],
          0,
        );
        if (action === 0) continue verifyLoop;
        if (action === 2) {
          skippedVerify = true;
          break credentialsLoop;
        }
        continue credentialsLoop;
      }
    }

    const defaultNick = verified?.nick;
    const nickHint = defaultNick
      ? styles.dim(`（回车=${defaultNick}）`)
      : styles.dim(`（${skippedVerify ? '校验已跳过，' : ''}回车留空）`);
    const nickAnswer = await ask(`昵称 TAPD_NICK_NAME${nickHint}：`);
    const nickName = nickAnswer !== '' ? nickAnswer : defaultNick;

    // 步骤 4：默认项目（可选）
    step(4, '默认项目（可选）');
    const defaultWorkspaceId = await askWorkspaceId();

    // 步骤 5：只读模式、每日工时上限与安装版本（可选）
    step(5, '行为配置（可选）');
    const readonlyMode = await askYesNo('启用只读模式（TAPD_PERMISSION_MODE=readonly，禁用全部写工具）', false);
    const maxDailyEffort = await askPositiveNumber('每日工时上限 TAPD_MAX_DAILY_EFFORT（小时，回车不设限）：');
    const versionInput = await ask(`安装版本（回车=${DEFAULT_VERSION_TAG}，可填 rc 或具体版本号）：`);
    const versionTag = versionInput !== '' ? versionInput : DEFAULT_VERSION_TAG;
    const spec: SpecOptions = { versionTag };

    if (client !== 'json') {
      for (;;) {
        const nameInput = await ask(`MCP 服务名称（回车=${DEFAULT_SERVER_NAME}；同名已存在可换名并存）：`);
        if (nameInput === '') break;
        if (isValidServerName(nameInput)) {
          spec.serverName = nameInput;
          break;
        }
        warn('服务名称只能包含字母、数字、- 和 _，且以字母或数字开头（最长 64）。');
      }
    }

    const answers: InitAnswers = {
      client,
      authMode,
      accessToken: credentials.accessToken,
      apiUser: credentials.apiUser,
      apiPassword: credentials.apiPassword,
      nickName,
      defaultWorkspaceId,
      readonlyMode,
      maxDailyEffort,
    };
    const env = buildMcpEnv(answers);

    say('');
    say(styles.step('—— 配置汇总 ——'));
    say(`  ${styles.key('PACKAGE')}=${packageSpec(versionTag)}`);
    if (spec.serverName !== undefined) say(`  ${styles.key('MCP_NAME')}=${spec.serverName}`);
    for (const [key, value] of Object.entries(env)) {
      const shown = SECRET_KEYS.has(key) ? styles.secret(maskSecret(value)) : value;
      say(`  ${styles.key(key)}=${shown}`);
    }

    /** 写 .mcp.json / .cursor/mcp.json：保留已有其他配置，只覆盖 mcpServers.<name> */
    const writeConfigFile = async (relativePath: string): Promise<number> => {
      const filePath = join(deps.cwd ?? process.cwd(), relativePath);
      const doRead = deps.readFile ?? defaultReadFile;
      const doWrite = deps.writeFile ?? defaultWriteFile;
      let existing: string | null;
      try {
        existing = await doRead(filePath);
      } catch (error) {
        fail(`读取已有配置失败：${error instanceof Error ? error.message : String(error)}`);
        say('可手动粘贴以下配置：');
        say(buildMcpJsonSnippet(env, spec));
        return 1;
      }
      let content: string;
      if (existing !== null && existing.trim() !== '') {
        try {
          content = mergeMcpJson(existing, env, spec);
        } catch {
          warn(`${relativePath} 已存在但不是合法 JSON，写入将无法保留原有内容。`);
          if (!(await askYesNo('仍要覆盖该文件吗', false))) {
            say('已取消写入。可手动粘贴以下配置：');
            say(buildMcpJsonSnippet(env, spec));
            return 1;
          }
          content = mergeMcpJson(null, env, spec);
        }
      } else {
        content = mergeMcpJson(null, env, spec);
      }
      try {
        await doWrite(filePath, content);
      } catch (error) {
        fail(`写入 ${relativePath} 失败：${error instanceof Error ? error.message : String(error)}`);
        say('可手动粘贴以下配置：');
        say(buildMcpJsonSnippet(env, spec));
        return 1;
      }
      ok(`已写入 ${filePath}`);
      return 0;
    };

    if (client === 'claude') {
      say('');
      say(`目标客户端：${styles.step('Claude Code')}`);
      const scopeIndex = await choose(
        '安装级别：',
        [
          'user（全局，所有项目生效，默认）',
          'project（当前项目，写入 .mcp.json 可提交到仓库）',
          'local（仅当前目录，写 ~/.claude.json）',
        ],
        0,
      );
      const scope = (['user', 'project', 'local'] as const)[scopeIndex];
      const action = await choose(
        '执行方式：',
        scope === 'project'
          ? ['直接执行 claude mcp add -s project（写入当前目录 .mcp.json）', '仅打印命令', '直接写入当前目录 .mcp.json']
          : ['直接执行 claude mcp add', '仅打印命令', '仅生成配置片段'],
        0,
      );
      if (action === 0 || (scope === 'project' && action === 2)) {
        if (scope === 'project' && action === 2) return await writeConfigFile('.mcp.json');
        const maskedEnv = Object.fromEntries(
          Object.entries(env).map(([k, v]) => [k, SECRET_KEYS.has(k) ? maskSecret(v) : v]),
        );
        say('');
        say(`正在执行：${buildClaudeAddCommand(maskedEnv, scope, spec)}`);
        // claude mcp add 对已存在同名 server 直接报错不覆盖：先 remove 同 scope 旧条目（不存在时 claude 会提示 No MCP server，属正常）
        say(styles.dim('  先清理同 scope 同名旧配置（不存在则跳过）...'));
        await (deps.execClaudeAdd ?? execClaudeAddDefault)(buildClaudeRemoveArgs(scope, spec));
        const code = await (deps.execClaudeAdd ?? execClaudeAddDefault)(buildClaudeAddArgs(env, scope, spec));
        if (code === 0) {
          const scopeLabel = scope === 'user' ? '全局 user scope' : scope === 'project' ? '项目 project scope' : '当前目录 local scope';
          ok(`已注册到 Claude Code（${scopeLabel}，claude mcp list 可查看）。`);
          return 0;
        }
        fail(code === -1 ? '未找到 claude 命令或无法启动。' : `claude mcp add 退出码 ${code}。`);
        say('可手动执行以下命令（含明文凭据，注意终端历史记录）：');
        say(`  ${buildClaudeAddCommand(env, scope, spec)}`);
        return code > 0 ? code : 1;
      }
      if (action === 1) {
        say('');
        say(buildClaudeAddCommand(env, scope, spec));
        say('（命令含明文凭据，注意终端历史记录）');
        return 0;
      }
      say('');
      say(buildMcpJsonSnippet(env, spec));
      return 0;
    }

    if (client === 'cursor') {
      say('');
      say(`目标客户端：${styles.step('Cursor')}`);
      say('');
      say(buildMcpJsonSnippet(env, spec));
      if (await askYesNo('写入 .cursor/mcp.json', false)) {
        return await writeConfigFile(join('.cursor', 'mcp.json'));
      }
      return 0;
    }

    say('');
    say('配置片段（粘贴到客户端配置的 mcpServers 中）：');
    say('');
    say(buildMcpJsonSnippet(env, spec));
    return 0;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      say('');
      say('已取消，未写入任何配置。');
      return 1;
    }
    say('');
    fail(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    rl.close();
  }
}
