/**
 * @ai-generated 鲁班（TAPD MCP 2.2.0 A-7 / F18）
 * @ai-validated 需测试验证（init.test.ts 17/17，含 pty 真机冒烟）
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
 *  - 零额外依赖：问答用 Node 原生 node:readline/promises；连通性校验复用
 *    core 的 TapdClient（GET /users/info，尊重 TAPD_API_BASE_URL），成功时
 *    自动提取 nick 作为 TAPD_NICK_NAME 默认值；失败提示原因，可重试或跳过。
 *  - 非 TTY（管道 / CI）不进入问答，给出清晰提示后以退出码 1 结束。
 *  - 配置生成是纯函数（buildMcpEnv / buildMcpJsonSnippet / buildClaudeAddArgs /
 *    mergeMcpJson / maskSecret / shellQuote），init.test.ts 直接覆盖。
 *  - 交互与副作用全部可注入（RunInitDeps）：单测用脚本化输入流驱动完整会话，
 *    不触真实网络与文件系统。
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as readline from 'node:readline/promises';
import { dirname, join } from 'node:path';
import { stdin, stdout } from 'node:process';
import type { Readable, Writable } from 'node:stream';
import { TapdClient } from '@xihe-lab/tapd-core';

const SERVER_PACKAGE = '@xihe-lab/tapd-mcp-server';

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

/** mcpServers.tapd 条目（.mcp.json / .cursor/mcp.json / 粘贴片段同构） */
function buildTapdEntry(env: Record<string, string>): Record<string, unknown> {
  return { command: 'npx', args: ['-y', SERVER_PACKAGE], env };
}

/** 标准配置片段（可直接粘贴到支持 mcpServers 的客户端配置中） */
export function buildMcpJsonSnippet(env: Record<string, string>): string {
  return JSON.stringify({ mcpServers: { tapd: buildTapdEntry(env) } }, null, 2);
}

/** `claude mcp add` 的参数序列（spawn 无 shell 执行，值不做转义） */
export function buildClaudeAddArgs(env: Record<string, string>): string[] {
  const args = ['mcp', 'add', 'tapd'];
  for (const [key, value] of Object.entries(env)) args.push('-e', `${key}=${value}`);
  args.push('--', 'npx', '-y', SERVER_PACKAGE);
  return args;
}

/** shell 元字符白名单外的值加单引号（仅用于打印给人复制的命令行） */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** 打印用完整命令（含明文凭据，调用方需提示终端历史风险） */
export function buildClaudeAddCommand(env: Record<string, string>): string {
  const parts = ['claude', 'mcp', 'add', 'tapd'];
  for (const [key, value] of Object.entries(env)) parts.push('-e', `${key}=${shellQuote(value)}`);
  parts.push('--', 'npx', '-y', SERVER_PACKAGE);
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
 * 只新增/覆盖 mcpServers.tapd。existing 不是合法 JSON 时抛错，由调用方
 * 提示用户确认覆盖（绝不静默丢弃用户已有配置）。
 */
export function mergeMcpJson(existing: string | null, env: Record<string, string>): string {
  if (existing === null || existing.trim() === '') {
    return `${JSON.stringify({ mcpServers: { tapd: buildTapdEntry(env) } }, null, 2)}\n`;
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
  servers.tapd = buildTapdEntry(env);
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
// 交互式引导
// ---------------------------------------------------------------------------

export interface RunInitDeps {
  /** 是否交互式终端，默认 process.stdin.isTTY === true（测试注入） */
  isTty?: () => boolean;
  /** readline 输入流，默认 process.stdin（测试注入脚本化会话用） */
  input?: Readable;
  /** readline 输出流，默认 process.stdout（测试捕获断言用） */
  output?: Writable;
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
  const say = (line: string): void => {
    output.write(`${line}\n`);
  };

  if (!(deps.isTty ?? (() => stdin.isTTY === true))()) {
    say('[tapd-mcp-server init] 交互式引导需要终端（TTY）环境，当前标准输入不是终端（管道 / CI 场景）。');
    say('请在终端中直接运行：npx @xihe-lab/tapd-mcp-server init');
    say('手动配置可参考 README 的环境变量说明（https://www.npmjs.com/package/@xihe-lab/tapd-mcp-server）。');
    return 1;
  }

  const rl = readline.createInterface({ input: deps.input ?? stdin, output });
  const ask = async (question: string): Promise<string> => (await rl.question(question)).trim();
  const askChoice = async (question: string, optionCount: number, fallbackIndex: number): Promise<number> => {
    for (;;) {
      const raw = await ask(question);
      if (raw === '') return fallbackIndex;
      const picked = Number(raw);
      if (Number.isInteger(picked) && picked >= 1 && picked <= optionCount) return picked - 1;
      say(`请输入 1-${optionCount} 之间的数字。`);
    }
  };
  const askYesNo = async (question: string, fallback: boolean): Promise<boolean> => {
    for (;;) {
      const raw = await ask(`${question}${fallback ? '（回车=y）' : '（回车=N）'}：`);
      if (raw === '') return fallback;
      const lower = raw.toLowerCase();
      if (lower === 'y' || lower === 'yes') return true;
      if (lower === 'n' || lower === 'no') return false;
      say('请输入 y 或 n。');
    }
  };
  const askWorkspaceId = async (): Promise<string | undefined> => {
    for (;;) {
      const raw = await ask('默认项目 ID TAPD_DEFAULT_WORKSPACE_ID（回车跳过）：');
      if (raw === '') return undefined;
      if (/^\d+$/.test(raw)) return raw;
      say('项目 ID 是纯数字（长 ID 请原样粘贴，勿丢精度）。');
    }
  };
  const askPositiveNumber = async (question: string): Promise<string | undefined> => {
    for (;;) {
      const raw = await ask(question);
      if (raw === '') return undefined;
      if (/^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0) return raw;
      say('请输入正数（如 8 或 7.5），或回车不设限。');
    }
  };

  try {
    const verify = deps.verify ?? verifyCredentials;

    say('TAPD MCP 交互式引导安装（@xihe-lab/tapd-mcp-server init）');
    say('随时 Ctrl+C 退出；直接回车采用括号内默认值。');

    // 步骤 1：目标客户端
    say('');
    say('步骤 1/5 · 选择目标客户端：');
    say('  1) Claude Code（执行 claude mcp add，或写入当前目录 .mcp.json）');
    say('  2) Cursor（打印配置片段，可选写入 .cursor/mcp.json）');
    say('  3) 仅输出 JSON 配置片段');
    const clientIndex = await askChoice('请选择 [1-3]（回车=1）：', 3, 0);
    const client: TargetClient = (['claude', 'cursor', 'json'] as const)[clientIndex];

    // 步骤 2：鉴权方式与凭据
    say('');
    say('步骤 2/5 · 选择鉴权方式：');
    say('  1) 个人令牌 TAPD_ACCESS_TOKEN（推荐，支持读写）');
    say('  2) Basic Auth（TAPD_API_USER + TAPD_API_PASSWORD，仅只读）');
    const authIndex = await askChoice('请选择 [1-2]（回车=1）：', 2, 0);
    const authMode: AuthMode = authIndex === 1 ? 'basic' : 'token';
    const credentials: CredentialInput = { authMode };

    // 步骤 3：连通性校验 + 昵称回填（校验失败可重试 / 重输 / 跳过）
    say('');
    say('步骤 3/5 · 连通性校验（GET /users/info）：');
    let verified: VerifyResult | null = null;
    let skippedVerify = false;
    credentialsLoop: for (;;) {
      if (authMode === 'token') {
        const token = await ask('请输入 TAPD_ACCESS_TOKEN：');
        if (token === '') {
          say('令牌不能为空。');
          continue;
        }
        credentials.accessToken = token;
      } else {
        const apiUser = await ask('请输入 TAPD_API_USER：');
        const apiPassword = await ask('请输入 TAPD_API_PASSWORD：');
        if (apiUser === '' || apiPassword === '') {
          say('API 用户与密码不能为空。');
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
          say(result.nick ? `✓ 校验通过，当前身份：${result.nick}` : '✓ 校验通过。');
          break credentialsLoop;
        }
        say(`✗ 校验失败：${result.error ?? '未知错误'}`);
        const action = await askChoice(
          '  [1] 重试校验（相同凭据） [2] 重新输入凭据 [3] 跳过校验继续（回车=1）：',
          3,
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
    const nickQuestion = defaultNick
      ? `昵称 TAPD_NICK_NAME（回车=${defaultNick}）：`
      : `昵称 TAPD_NICK_NAME（${skippedVerify ? '校验已跳过，' : ''}回车留空）：`;
    const nickAnswer = await ask(nickQuestion);
    const nickName = nickAnswer !== '' ? nickAnswer : defaultNick;

    // 步骤 4：默认项目（可选）
    say('');
    say('步骤 4/5 · 默认项目（可选）：');
    const defaultWorkspaceId = await askWorkspaceId();

    // 步骤 5：只读模式与每日工时上限（可选）
    say('');
    say('步骤 5/5 · 行为配置（可选）：');
    const readonlyMode = await askYesNo('启用只读模式（TAPD_PERMISSION_MODE=readonly，禁用全部写工具）', false);
    const maxDailyEffort = await askPositiveNumber('每日工时上限 TAPD_MAX_DAILY_EFFORT（小时，回车不设限）：');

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
    say('—— 配置汇总 ——');
    for (const [key, value] of Object.entries(env)) {
      const shown = key === 'TAPD_ACCESS_TOKEN' || key === 'TAPD_API_PASSWORD' ? maskSecret(value) : value;
      say(`  ${key}=${shown}`);
    }

    /** 写 .mcp.json / .cursor/mcp.json：保留已有其他配置，只覆盖 mcpServers.tapd */
    const writeConfigFile = async (relativePath: string): Promise<number> => {
      const filePath = join(deps.cwd ?? process.cwd(), relativePath);
      const doRead = deps.readFile ?? defaultReadFile;
      const doWrite = deps.writeFile ?? defaultWriteFile;
      let existing: string | null;
      try {
        existing = await doRead(filePath);
      } catch (error) {
        say(`✗ 读取已有配置失败：${error instanceof Error ? error.message : String(error)}`);
        say('可手动粘贴以下配置：');
        say(buildMcpJsonSnippet(env));
        return 1;
      }
      let content: string;
      if (existing !== null && existing.trim() !== '') {
        try {
          content = mergeMcpJson(existing, env);
        } catch {
          say(`⚠ ${relativePath} 已存在但不是合法 JSON，写入将无法保留原有内容。`);
          if (!(await askYesNo('  仍要覆盖该文件吗', false))) {
            say('已取消写入。可手动粘贴以下配置：');
            say(buildMcpJsonSnippet(env));
            return 1;
          }
          content = mergeMcpJson(null, env);
        }
      } else {
        content = mergeMcpJson(null, env);
      }
      try {
        await doWrite(filePath, content);
      } catch (error) {
        say(`✗ 写入 ${relativePath} 失败：${error instanceof Error ? error.message : String(error)}`);
        say('可手动粘贴以下配置：');
        say(buildMcpJsonSnippet(env));
        return 1;
      }
      say(`✓ 已写入 ${filePath}`);
      return 0;
    };

    if (client === 'claude') {
      say('');
      say('目标客户端：Claude Code');
      const action = await askChoice(
        '  [1] 直接执行 claude mcp add [2] 仅打印命令 [3] 写入当前目录 .mcp.json（回车=1）：',
        3,
        0,
      );
      if (action === 0) {
        say('');
        say(`正在执行：${buildClaudeAddCommand(env)}`);
        const code = await (deps.execClaudeAdd ?? execClaudeAddDefault)(buildClaudeAddArgs(env));
        if (code === 0) {
          say('✓ 已注册到 Claude Code（当前目录 local scope，claude mcp list 可查看）。');
          return 0;
        }
        say(code === -1 ? '✗ 未找到 claude 命令或无法启动。' : `✗ claude mcp add 退出码 ${code}。`);
        say('可手动执行以下命令（含明文凭据，注意终端历史记录）：');
        say(`  ${buildClaudeAddCommand(env)}`);
        return code > 0 ? code : 1;
      }
      if (action === 1) {
        say('');
        say(buildClaudeAddCommand(env));
        say('（命令含明文凭据，注意终端历史记录）');
        return 0;
      }
      return await writeConfigFile('.mcp.json');
    }

    if (client === 'cursor') {
      say('');
      say('目标客户端：Cursor');
      say('');
      say(buildMcpJsonSnippet(env));
      if (await askYesNo('写入 .cursor/mcp.json', false)) {
        return await writeConfigFile(join('.cursor', 'mcp.json'));
      }
      return 0;
    }

    say('');
    say('配置片段（粘贴到客户端配置的 mcpServers 中）：');
    say('');
    say(buildMcpJsonSnippet(env));
    return 0;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      say('');
      say('已取消，未写入任何配置。');
      return 1;
    }
    say('');
    say(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    rl.close();
  }
}
