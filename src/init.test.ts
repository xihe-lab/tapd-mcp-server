/**
 * @ai-generated 鲁班（TAPD MCP 2.2.0 A-7 / F18）
 * @ai-validated 需测试验证（tsx src/init.test.ts 17/17）
 * @developer-review 需人工审核
 */

/**
 * init 单元测试：配置生成 / 命令与片段组装 / 敏感字段脱敏 / 非 TTY 降级 /
 * 交互全流程（注入脚本化输入流 + 免网络 verify + 免落盘 writeFile）
 * 运行：tsx src/init.test.ts
 */

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type {
  CredentialInput,
  InitAnswers,
  RunInitDeps,
  VerifyResult,
} from './init.js';
import {
  buildClaudeAddArgs,
  buildClaudeAddCommand,
  buildMcpEnv,
  buildMcpJsonSnippet,
  maskSecret,
  mergeMcpJson,
  runInit,
  shellQuote,
} from './init.js';

function answers(overrides: Partial<InitAnswers> = {}): InitAnswers {
  return { client: 'json', authMode: 'token', readonlyMode: false, ...overrides };
}

/** 脚本化交互会话：input 喂答案行，output 捕获全部输出文本 */
function scriptIo(): {
  input: PassThrough;
  output: PassThrough;
  text: () => string;
  feed: (lines: string[]) => Promise<void>;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk));
  // readline 只把到达时已有挂起 question 的行派发给该 question——必须逐行喂入，
  // 行间让出事件循环，等下一问注册后再写下一行，否则后续行被丢弃导致会话挂起
  const feed = async (lines: string[]): Promise<void> => {
    for (const line of lines) {
      input.write(`${line}\n`);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  return {
    input,
    output,
    text: () => Buffer.concat(chunks).toString('utf8'),
    feed,
  };
}

function captureOutput(): { output: PassThrough; text: () => string } {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk));
  return { output, text: () => Buffer.concat(chunks).toString('utf8') };
}

const checks: [string, () => Promise<void> | void][] = [
  // ---- 配置生成：buildMcpEnv ----
  ['buildMcpEnv: 个人令牌模式只携带 TAPD_ACCESS_TOKEN', () => {
    assert.deepEqual(buildMcpEnv(answers({ accessToken: 'sk-token-abc' })), {
      TAPD_ACCESS_TOKEN: 'sk-token-abc',
    });
  }],
  ['buildMcpEnv: Basic 模式携带 user+password，绝不含 token（字段语义不串）', () => {
    assert.deepEqual(
      buildMcpEnv(answers({ authMode: 'basic', apiUser: 'dev', apiPassword: 'pw', accessToken: 'ignored' })),
      { TAPD_API_USER: 'dev', TAPD_API_PASSWORD: 'pw' },
    );
  }],
  ['buildMcpEnv: 可选项空值/未填一律省略', () => {
    assert.deepEqual(buildMcpEnv(answers({ nickName: '', defaultWorkspaceId: '', maxDailyEffort: '' })), {});
  }],
  ['buildMcpEnv: 只读模式与工时上限透传', () => {
    const env = buildMcpEnv(answers({ readonlyMode: true, maxDailyEffort: '8', nickName: 'robertyang' }));
    assert.equal(env.TAPD_PERMISSION_MODE, 'readonly');
    assert.equal(env.TAPD_MAX_DAILY_EFFORT, '8');
    assert.equal(env.TAPD_NICK_NAME, 'robertyang');
  }],

  // ---- 敏感字段 ----
  ['maskSecret: 长值首尾保留中间掩码', () => {
    assert.equal(maskSecret('sk-tok-1234567890'), 'sk****90');
    assert.equal(maskSecret('ab'), '****');
  }],
  ['敏感字段：落盘环境变量保留原值，展示层才脱敏', () => {
    const env = buildMcpEnv(answers({ authMode: 'basic', apiUser: 'dev', apiPassword: 'p@ss word 123' }));
    assert.equal(env.TAPD_API_PASSWORD, 'p@ss word 123');
    assert.notEqual(maskSecret(env.TAPD_API_PASSWORD), env.TAPD_API_PASSWORD);
  }],

  // ---- 片段与命令组装 ----
  ['buildMcpJsonSnippet: 标准 mcpServers.tapd 结构（npx -y + env）', () => {
    const parsed = JSON.parse(buildMcpJsonSnippet({ TAPD_ACCESS_TOKEN: 't1' })) as {
      mcpServers: { tapd: { command: string; args: string[]; env: Record<string, string> } };
    };
    assert.equal(parsed.mcpServers.tapd.command, 'npx');
    assert.deepEqual(parsed.mcpServers.tapd.args, ['-y', '@xihe-lab/tapd-mcp-server']);
    assert.deepEqual(parsed.mcpServers.tapd.env, { TAPD_ACCESS_TOKEN: 't1' });
  }],
  ['buildClaudeAddArgs: 头尾结构固定，env 以 -e K=V 逐项注入', () => {
    const args = buildClaudeAddArgs({ TAPD_ACCESS_TOKEN: 't1', TAPD_NICK_NAME: 'nick' });
    assert.deepEqual(args.slice(0, 3), ['mcp', 'add', 'tapd']);
    assert.deepEqual(args.slice(-3), ['npx', '-y', '@xihe-lab/tapd-mcp-server']);
    assert.deepEqual(args.slice(3, -3), [
      '-e',
      'TAPD_ACCESS_TOKEN=t1',
      '-e',
      'TAPD_NICK_NAME=nick',
      '--',
    ]);
  }],
  ['shellQuote: 白名单字符不加引号，空格与单引号正确转义', () => {
    assert.equal(shellQuote('abc-123'), 'abc-123');
    assert.equal(shellQuote('a b'), "'a b'");
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
  }],
  ['buildClaudeAddCommand: 打印命令含 shell 转义', () => {
    assert.equal(
      buildClaudeAddCommand({ TAPD_ACCESS_TOKEN: 'abc-123' }),
      'claude mcp add tapd -e TAPD_ACCESS_TOKEN=abc-123 -- npx -y @xihe-lab/tapd-mcp-server',
    );
    assert.equal(
      buildClaudeAddCommand({ TAPD_API_PASSWORD: 'p w' }),
      `claude mcp add tapd -e TAPD_API_PASSWORD='p w' -- npx -y @xihe-lab/tapd-mcp-server`,
    );
  }],

  // ---- .mcp.json 合并 ----
  ['mergeMcpJson: 空文件生成全新片段（带换行结尾）', () => {
    const content = mergeMcpJson(null, { TAPD_ACCESS_TOKEN: 't1' });
    assert.ok(content.endsWith('\n'));
    const parsed = JSON.parse(content) as { mcpServers: Record<string, { env: Record<string, string> }> };
    assert.deepEqual(Object.keys(parsed.mcpServers), ['tapd']);
    assert.equal(parsed.mcpServers.tapd.env.TAPD_ACCESS_TOKEN, 't1');
  }],
  ['mergeMcpJson: 保留已有其他 server，只新增/覆盖 tapd', () => {
    const existing = JSON.stringify({ mcpServers: { other: { command: 'foo' } } });
    const parsed = JSON.parse(mergeMcpJson(existing, {})) as {
      mcpServers: Record<string, unknown>;
    };
    assert.deepEqual(parsed.mcpServers.other, { command: 'foo' });
    assert.deepEqual(
      (parsed.mcpServers.tapd as { args: string[] }).args,
      ['-y', '@xihe-lab/tapd-mcp-server'],
    );
  }],
  ['mergeMcpJson: 已有内容非法 JSON 时抛错（不静默丢弃用户配置）', () => {
    assert.throws(() => mergeMcpJson('not json {{{', {}));
  }],

  // ---- 非 TTY 降级 ----
  ['非 TTY：直接提示并以退出码 1 结束，不进入问答（verify 零调用）', async () => {
    const { output, text } = captureOutput();
    let verifyCalls = 0;
    const code = await runInit({
      isTty: () => false,
      output,
      verify: () => {
        verifyCalls += 1;
        return Promise.resolve({ ok: true });
      },
    });
    assert.equal(code, 1);
    assert.equal(verifyCalls, 0);
    assert.ok(text().includes('TTY'));
    assert.ok(text().includes('npx @xihe-lab/tapd-mcp-server init'));
  }],

  // ---- 交互全流程 ----
  ['E2E token/json：非法选项提示 → 校验回填昵称 → 汇总脱敏 → 片段含明文', async () => {
    const { input, output, text, feed } = scriptIo();
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'robertyang' }),
    });
    await feed(['9', '3', '1', 'sk-tok-1234567890', '', '39814312', 'y', '8']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.ok(out.includes('请输入 1-3 之间的数字'), '非法选项应提示重选');
    assert.ok(out.includes('✓ 校验通过，当前身份：robertyang'));
    assert.ok(out.includes('TAPD_NICK_NAME=robertyang'), '回车应采用校验回填的昵称');
    assert.ok(out.includes('TAPD_DEFAULT_WORKSPACE_ID=39814312'));
    assert.ok(out.includes('TAPD_PERMISSION_MODE=readonly'));
    assert.ok(out.includes('TAPD_MAX_DAILY_EFFORT=8'));
    assert.ok(out.includes('TAPD_ACCESS_TOKEN=sk****90'), '汇总中敏感字段脱敏');
    assert.ok(out.includes('"TAPD_ACCESS_TOKEN": "sk-tok-1234567890"'), '片段保留明文才能生效');
    assert.ok(out.includes('"mcpServers"'));
  }],
  ['E2E basic/claude：校验失败可重试 → 成功后打印含转义的 claude mcp add 命令', async () => {
    const { input, output, text, feed } = scriptIo();
    const calls: CredentialInput[] = [];
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (credentials) => {
        calls.push(credentials);
        return Promise.resolve(
          calls.length === 1 ? { ok: false, error: '401 Unauthorized' } : { ok: true, nick: 'dev-user' },
        );
      },
    });
    await feed(['1', '2', 'dev', 'secret pass', '1', '', '', 'n', '', '2']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(calls.length, 2, '重试应再次校验（相同凭据）');
    assert.equal(calls[1].authMode, 'basic');
    assert.ok(out.includes('✗ 校验失败：401 Unauthorized'));
    assert.ok(out.includes('TAPD_NICK_NAME=dev-user'));
    assert.ok(
      out.includes(
        `claude mcp add tapd -e TAPD_API_USER=dev -e TAPD_API_PASSWORD='secret pass' ` +
          `-e TAPD_NICK_NAME=dev-user -- npx -y @xihe-lab/tapd-mcp-server`,
      ),
      '打印命令需含 shell 转义的明文凭据',
    );
  }],
  ['E2E claude/写入 .mcp.json：合并保留已有 server，敏感字段原样落盘', async () => {
    const { input, output, text, feed } = scriptIo();
    const writes: { path: string; content: string }[] = [];
    const deps: RunInitDeps = {
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'robertyang' }),
      readFile: () => Promise.resolve('{"mcpServers":{"other":{"command":"foo"}}}'),
      writeFile: (path, content) => {
        writes.push({ path, content });
        return Promise.resolve();
      },
      cwd: '/tmp/fake-project',
    };
    const session = runInit(deps);
    await feed(['1', '1', 'tok-abcdef123456', '', '', 'n', '', '3']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(writes.length, 1);
    assert.ok(writes[0].path.endsWith('.mcp.json'));
    const parsed = JSON.parse(writes[0].content) as {
      mcpServers: Record<string, { command?: string; env?: Record<string, string> }>;
    };
    assert.deepEqual(parsed.mcpServers.other, { command: 'foo' });
    assert.equal(parsed.mcpServers.tapd.env?.TAPD_ACCESS_TOKEN, 'tok-abcdef123456');
    assert.ok(out.includes('✓ 已写入'));
  }],
];

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`✗ ${name}`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed}/${checks.length} failed`);
  process.exitCode = 1;
} else {
  console.log(`\n${checks.length}/${checks.length} passed`);
}
