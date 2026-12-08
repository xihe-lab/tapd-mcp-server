/**
 * @ai-generated 鲁班（TAPD MCP 2.2.0 A-7 / F18；交互体验优化测试同步）
 * @ai-validated 需测试验证（tsx src/init.test.ts 全绿）
 * @developer-review 需人工审核
 */

/**
 * init 单元测试：配置生成 / 命令与片段组装 / 敏感字段脱敏 / ANSI 配色与 NO_COLOR
 * 降级 / raw 方向键选择（↑/↓、j/k、Ctrl+C、重绘、rawMode 恢复）/ raw 隐藏输入
 * （回显 *、退格、粘贴、不泄明文）/ 非 TTY 降级 / 交互全流程（注入脚本化输入流 +
 * 免网络 verify + 免落盘 writeFile + select/readSecret 桩）
 * 运行：tsx src/init.test.ts
 */

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type { Writable } from 'node:stream';
import type {
  CredentialInput,
  InitAnswers,
  RunInitDeps,
  Style,
  VerifyResult,
} from './init.js';
import {
  buildClaudeAddArgs,
  buildClaudeAddCommand,
  buildClaudeRemoveArgs,
  buildMcpEnv,
  buildMcpJsonSnippet,
  createStyles,
  DEFAULT_SERVER_NAME,
  isValidServerName,
  maskSecret,
  mergeMcpJson,
  readSecret,
  resolveColorEnabled,
  runInit,
  selectOption,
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

/** 模拟可 rawMode 的 TTY 输入流（selectOption/readSecret raw 路径用） */
class FakeTty extends PassThrough {
  isRaw = false;
  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    return this;
  }
}

/** 写入按键序列（emitKeypressEvents 同步解析派发）后让出事件循环 */
async function pressKeys(tty: FakeTty, keys: string): Promise<void> {
  tty.write(keys);
  await new Promise<void>((resolve) => setImmediate(resolve));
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
    assert.deepEqual(parsed.mcpServers.tapd.args, ['-y', '@xihe-lab/tapd-mcp-server@latest']);
    assert.deepEqual(parsed.mcpServers.tapd.env, { TAPD_ACCESS_TOKEN: 't1' });
  }],
  ['buildClaudeAddArgs: 头尾结构固定，env 以 -e K=V 逐项注入', () => {
    const args = buildClaudeAddArgs({ TAPD_ACCESS_TOKEN: 't1', TAPD_NICK_NAME: 'nick' });
    assert.deepEqual(args.slice(0, 3), ['mcp', 'add', 'tapd']);
    assert.deepEqual(args.slice(-3), ['npx', '-y', '@xihe-lab/tapd-mcp-server@latest']);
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
      'claude mcp add tapd -e TAPD_ACCESS_TOKEN=abc-123 -- npx -y @xihe-lab/tapd-mcp-server@latest',
    );
    assert.equal(
      buildClaudeAddCommand({ TAPD_API_PASSWORD: 'p w' }),
      `claude mcp add tapd -e TAPD_API_PASSWORD='p w' -- npx -y @xihe-lab/tapd-mcp-server@latest`,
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
      ['-y', '@xihe-lab/tapd-mcp-server@latest'],
    );
  }],
  ['mergeMcpJson: 已有内容非法 JSON 时抛错（不静默丢弃用户配置）', () => {
    assert.throws(() => mergeMcpJson('not json {{{', {}));
  }],

  // ---- MCP 服务名称（默认 tapd，可换名并存） ----
  ['isValidServerName: 合法名放行，非法名拒绝', () => {
    assert.equal(DEFAULT_SERVER_NAME, 'tapd');
    for (const ok of ['tapd', 'tapd-rc', 'tapd_2', 'T7']) assert.ok(isValidServerName(ok), ok);
    for (const bad of ['', '-tapd', 'tap d', 'tapd/name', '名', 'a'.repeat(65)]) {
      assert.ok(!isValidServerName(bad), JSON.stringify(bad));
    }
  }],
  ['serverName: 未传时所有产物沿用 tapd（与旧行为逐字节一致）', () => {
    assert.equal(buildClaudeAddCommand({ TAPD_ACCESS_TOKEN: 't' }, 'user'), 'claude mcp add -s user tapd -e TAPD_ACCESS_TOKEN=t -- npx -y @xihe-lab/tapd-mcp-server@latest');
    assert.deepEqual(buildClaudeRemoveArgs('user'), ['mcp', 'remove', '-s', 'user', 'tapd']);
    assert.deepEqual(buildClaudeRemoveArgs('local'), ['mcp', 'remove', 'tapd']);
    assert.ok(buildMcpJsonSnippet({ TAPD_ACCESS_TOKEN: 't' }).includes('"tapd": {'));
  }],
  ['serverName: 自定义名贯穿片段 / add / remove / merge，不覆盖已有 tapd', () => {
    const spec = { serverName: 'tapd-rc', versionTag: 'rc' };
    const snippet = JSON.parse(buildMcpJsonSnippet({ TAPD_ACCESS_TOKEN: 't' }, spec)) as { mcpServers: Record<string, { args: string[] }> };
    assert.deepEqual(Object.keys(snippet.mcpServers), ['tapd-rc']);
    assert.deepEqual(snippet.mcpServers['tapd-rc'].args, ['-y', '@xihe-lab/tapd-mcp-server@rc']);
    assert.equal(
      buildClaudeAddCommand({ TAPD_ACCESS_TOKEN: 't' }, 'project', spec),
      "claude mcp add -s project tapd-rc -e TAPD_ACCESS_TOKEN=t -- npx -y @xihe-lab/tapd-mcp-server@rc",
    );
    assert.deepEqual(buildClaudeAddArgs({ TAPD_ACCESS_TOKEN: 't' }, 'project', spec).slice(0, 6), ['mcp', 'add', '-s', 'project', 'tapd-rc', '-e']);
    assert.deepEqual(buildClaudeRemoveArgs('project', spec), ['mcp', 'remove', '-s', 'project', 'tapd-rc']);
    // 已有 tapd 与 other 时，换名写入应三者并存
    const existing = JSON.stringify({ mcpServers: { tapd: { command: 'x' }, other: { command: 'y' } } });
    const merged = JSON.parse(mergeMcpJson(existing, { TAPD_ACCESS_TOKEN: 't' }, spec)) as { mcpServers: Record<string, unknown> };
    assert.deepEqual(Object.keys(merged.mcpServers).sort(), ['other', 'tapd', 'tapd-rc']);
    assert.deepEqual(merged.mcpServers.tapd, { command: 'x' });
  }],

  // ---- ANSI 配色与降级 ----
  ['createStyles: color=false 全部恒等（无 ANSI 转义）', () => {
    const styles: Style[] = Object.values(createStyles(false));
    for (const style of styles) assert.equal(style('x'), 'x');
  }],
  ['createStyles: color=true 输出对应 ANSI 编码（层次主次分明）', () => {
    const styles = createStyles(true);
    assert.equal(styles.title('T'), '\x1b[1;36mT\x1b[0m', '标题青色粗体');
    assert.equal(styles.step('S'), '\x1b[1;34mS\x1b[0m', '步骤号蓝色粗体');
    assert.equal(styles.dim('d'), '\x1b[2md\x1b[0m', '次要说明灰暗');
    assert.equal(styles.selected('❯ A'), '\x1b[1;36m❯ A\x1b[0m', '选中项青色粗体');
    assert.equal(styles.success('✓'), '\x1b[32m✓\x1b[0m', '成功绿色');
    assert.equal(styles.error('✗'), '\x1b[31m✗\x1b[0m', '失败红色');
    assert.equal(styles.warn('⚠'), '\x1b[33m⚠\x1b[0m', '警告黄色');
    assert.equal(styles.key('K'), '\x1b[36mK\x1b[0m', '汇总 key 青色');
    assert.equal(styles.secret('sk****90'), '\x1b[33msk****90\x1b[0m', '脱敏值黄色');
  }],
  ['resolveColorEnabled: NO_COLOR 存在即禁用（含空值），输出流需 isTTY', () => {
    const ttyOutput = { isTTY: true } as unknown as Writable;
    const pipeOutput = { isTTY: false } as unknown as Writable;
    const prev = process.env.NO_COLOR;
    try {
      delete process.env.NO_COLOR;
      assert.equal(resolveColorEnabled(ttyOutput), true);
      assert.equal(resolveColorEnabled(pipeOutput), false);
      process.env.NO_COLOR = '';
      assert.equal(resolveColorEnabled(ttyOutput), false, 'NO_COLOR 空串也应禁用');
    } finally {
      if (prev === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = prev;
    }
  }],

  // ---- selectOption：raw 方向键选择 ----
  ['selectOption: ↓↓ 移动后回车选中第 3 项，退出恢复 rawMode', async () => {
    const tty = new FakeTty();
    const { output, text } = captureOutput();
    const pending = selectOption('选择：', ['A', 'B', 'C'], 0, { input: tty, output, color: false });
    await pressKeys(tty, '\x1b[B\x1b[B');
    await pressKeys(tty, '\r');
    assert.equal(await pending, 2);
    assert.equal(tty.isRaw, false, '结束后应关闭 rawMode');
    assert.ok(text().includes('❯'), '应渲染选中指针');
  }],
  ['selectOption: ↑ 在首项回环到末项', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = selectOption('p', ['A', 'B'], 0, { input: tty, output, color: false });
    await pressKeys(tty, '\x1b[A');
    await pressKeys(tty, '\r');
    assert.equal(await pending, 1);
  }],
  ['selectOption: j/k vim 风格移动', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = selectOption('p', ['A', 'B', 'C'], 0, { input: tty, output, color: false });
    await pressKeys(tty, 'jjk');
    await pressKeys(tty, '\r');
    assert.equal(await pending, 1);
  }],
  ['selectOption: 默认索引直接回车即选中', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = selectOption('p', ['A', 'B'], 1, { input: tty, output, color: false });
    await pressKeys(tty, '\r');
    assert.equal(await pending, 1);
  }],
  ['selectOption: Ctrl+C 以 AbortError 退出并恢复 rawMode', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = selectOption('p', ['A', 'B'], 0, { input: tty, output, color: false });
    tty.write('\x03');
    await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
    assert.equal(tty.isRaw, false);
  }],
  ['selectOption: 选中项青色粗体 ❯、未选中 dim、重绘上移清除', async () => {
    const tty = new FakeTty();
    const { output, text } = captureOutput();
    const pending = selectOption('选择：', ['A', 'B'], 0, { input: tty, output, color: true });
    await pressKeys(tty, '\x1b[B');
    await pressKeys(tty, '\r');
    assert.equal(await pending, 1);
    const out = text();
    assert.ok(out.includes('\x1b[1;36m❯ A'), '选中项青色粗体');
    assert.ok(out.includes('\x1b[2m  B'), '未选中项灰暗');
    assert.ok(out.includes('\x1b[4A'), '重绘应上移 4 行（prompt + 2 选项 + 提示行）');
    assert.ok(out.includes('\x1b[J'), '重绘前清除到底');
  }],
  ['selectOption/readSecret: 非 raw 输入流直接拒绝（需交互终端）', async () => {
    const { output } = captureOutput();
    await assert.rejects(
      selectOption('p', ['A'], 0, { input: new PassThrough(), output, color: false }),
      /rawMode/,
    );
    await assert.rejects(
      readSecret('p', { input: new PassThrough(), output, color: false }),
      /rawMode/,
    );
  }],

  // ---- readSecret：隐藏输入 ----
  ['readSecret: 逐字符回显 *，退格删除，回车结束，全程不泄露明文', async () => {
    const tty = new FakeTty();
    const { output, text } = captureOutput();
    const pending = readSecret('token: ', { input: tty, output, color: false });
    await pressKeys(tty, 'ab');
    await pressKeys(tty, '\x7f');
    await pressKeys(tty, 'c');
    await pressKeys(tty, '\r');
    assert.equal(await pending, 'ac');
    const out = text();
    assert.ok(out.includes('token: '));
    assert.ok(!out.includes('ab'), '不得回显明文字符');
    assert.ok(out.includes('*'), '应回显掩码星号');
    assert.ok(out.includes('\b \b'), '退格应回擦星号');
    assert.equal(tty.isRaw, false);
  }],
  ['readSecret: 粘贴多字符一次写入完整收集', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = readSecret('p: ', { input: tty, output, color: false });
    await pressKeys(tty, 'paste123\r');
    assert.equal(await pending, 'paste123');
  }],
  ['readSecret: 直接回车返回空串', async () => {
    const tty = new FakeTty();
    const { output } = captureOutput();
    const pending = readSecret('p: ', { input: tty, output, color: false });
    await pressKeys(tty, '\r');
    assert.equal(await pending, '');
  }],
  ['readSecret: Ctrl+C 以 AbortError 退出且不泄露已输入内容', async () => {
    const tty = new FakeTty();
    const { output, text } = captureOutput();
    const pending = readSecret('p: ', { input: tty, output, color: false });
    await pressKeys(tty, 'secret-part');
    tty.write('\x03');
    await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
    assert.equal(tty.isRaw, false);
    assert.ok(!text().includes('secret-part'), '取消时也不得回显明文');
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

  // ---- 交互全流程（脚本化输入流 → 编号选择降级路径） ----
  ['E2E token/json：非法选项提示 → 校验回填昵称 → 汇总脱敏 → 片段含明文', async () => {
    const { input, output, text, feed } = scriptIo();
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'robertyang' }),
    });
    await feed(['9', '3', '1', 'sk-tok-1234567890', '', '39814312', 'y', '8', '']);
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
    // 客户端 claude / basic / 用户 / 密码 / 重试 / 昵称 / 项目 / 只读 / 工时 / 版本 / 名称(默认) / 级别 user(1) / 仅打印(2)
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['1', '2', 'dev', 'secret pass', '1', '', '', 'n', '', '', '', '1', '2']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(calls.length, 2, '重试应再次校验（相同凭据）');
    assert.equal(calls[1].authMode, 'basic');
    assert.ok(out.includes('✗ 校验失败：401 Unauthorized'));
    assert.ok(out.includes('TAPD_NICK_NAME=dev-user'));
    assert.ok(
      out.includes(
        `claude mcp add -s user tapd -e TAPD_API_USER=dev -e TAPD_API_PASSWORD='secret pass' ` +
          `-e TAPD_NICK_NAME=dev-user -- npx -y @xihe-lab/tapd-mcp-server@latest`,
      ),
      '打印命令需含 shell 转义的明文凭据',
    );
  }],
  ['E2E claude/自定义名称直接执行：先 remove 同名旧条目再 add，名称贯穿两步', async () => {
    const { input, output, text, feed } = scriptIo();
    const calls: string[][] = [];
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'dev-user' }),
      execClaudeAdd: (args) => {
        calls.push([...args]);
        return Promise.resolve(0);
      },
    });
    // 客户端 claude / token / 项目(回车) / 只读 n / 工时(回车) / 版本(回车) / 名称 tapd-rc / 级别 local(3) / 执行方式 直接执行(1)
    // 先让出事件循环等首个问句注册，否则首行被 readline 丢弃导致后续行错位挂起
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['1', '1', 'tok-abcdef123456', '', '', 'n', '', '', 'tapd-rc', '3', '1']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(calls.length, 2, '直接执行应先 remove 再 add');
    assert.deepEqual(calls[0], ['mcp', 'remove', 'tapd-rc'], 'local 级别 remove 不带 -s');
    assert.equal(calls[1][0], 'mcp');
    assert.equal(calls[1][1], 'add');
    assert.equal(calls[1][2], 'tapd-rc', 'add 命令使用自定义名称');
    assert.ok(out.includes('MCP_NAME=tapd-rc'), '汇总展示自定义名称');
    assert.ok(out.includes('已注册到 Claude Code（当前目录 local scope'));
  }],
  ['E2E 非法服务名称提示重输，回车回落默认 tapd', async () => {
    const { input, output, text, feed } = scriptIo();
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'dev-user' }),
    });
    // 客户端 claude / token / 项目 / 只读 / 工时 / 版本 / 名称非法 "tap d" → 重输回车 / 级别 user(1) / 执行方式 仅打印(2)
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['1', '1', 'tok-abcdef123456', '', '', 'n', '', '', 'tap d', '', '1', '2']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.ok(out.includes('服务名称只能包含字母、数字'), '非法名应给出明确提示');
    assert.ok(out.includes('claude mcp add -s user tapd '), '回车后回落默认名 tapd');
    assert.ok(!out.includes('MCP_NAME='), '默认名不额外展示 MCP_NAME 行');
  }],
  ['E2E claude/local 级别仅生成配置片段：打印命令不带 -s，且不写文件', async () => {
    const { input, output, text, feed } = scriptIo();
    const writes: string[] = [];
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'dev-user' }),
      writeFile: (path) => {
        writes.push(path);
        return Promise.resolve();
      },
    });
    // 客户端 claude / token / 项目 / 只读 / 工时 / 版本 / 名称(默认) / 级别 local(3) / 执行方式 仅打印(2)
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['1', '1', 'tok-abcdef123456', '', '', 'n', '', '', '', '3', '2']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(writes.length, 0, 'local 级别仅打印命令不落盘');
    assert.ok(
      out.includes('claude mcp add tapd -e TAPD_ACCESS_TOKEN=tok-abcdef123456'),
      'local 级别命令不带 -s 参数',
    );
    assert.ok(!out.includes('-s user'), 'local 级别不应出现 -s user');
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
    // 客户端 claude / token / 项目 / 只读 / 工时 / 版本 / 名称(默认) / 级别 project(2) / 直接写入 .mcp.json(3)
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['1', '1', 'tok-abcdef123456', '', '', 'n', '', '', '', '2', '3']);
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

  // ---- 交互全流程：select / readSecret 注入桩 ----
  ['E2E 注入 select/readSecret 桩：接管全部选择与隐藏输入', async () => {
    const { input, output, text, feed } = scriptIo();
    const picks: string[][] = [];
    const secretPrompts: string[] = [];
    let verifyCalls = 0;
    const session = runInit({
      isTty: () => true,
      input,
      output,
      select: (_prompt, options, defaultIndex) => {
        picks.push([...options]);
        return Promise.resolve(defaultIndex);
      },
      readSecret: (prompt) => {
        secretPrompts.push(prompt);
        return Promise.resolve('tok-stub-123456');
      },
      verify: (): Promise<VerifyResult> => {
        verifyCalls += 1;
        return Promise.resolve({ ok: true, nick: 'stub-nick' });
      },
      execClaudeAdd: () => Promise.resolve(0),
    });
    // 桩让 client/auth/token 三问不消费输入行：先让出事件循环跑完桩链，
    // 等昵称问注册后再喂行，否则首行被 readline 丢弃导致后续行错位挂起
    // （claude 路径：昵称 / 项目 / 只读 / 工时 / 版本 / 服务名称 六行均走 ask）
    await new Promise<void>((resolve) => setImmediate(resolve));
    await feed(['', '', '', '', '', '']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.equal(verifyCalls, 1);
    assert.equal(picks.length, 4, '客户端/鉴权/安装级别/执行方式四处选择均走桩');
    assert.ok(picks[0][0].includes('Claude Code'));
    assert.ok(picks[1][0].includes('TAPD_ACCESS_TOKEN'));
    assert.ok(picks[2][0].includes('全局'), '第三处为安装级别');
    assert.ok(picks[3][0].includes('claude mcp add'), '第四处为执行方式');
    assert.equal(secretPrompts.length, 1);
    assert.ok(secretPrompts[0].includes('TAPD_ACCESS_TOKEN'));
    assert.ok(out.includes('TAPD_ACCESS_TOKEN=to****56'), '桩返回值照常脱敏展示');
    assert.ok(out.includes('TAPD_NICK_NAME=stub-nick'));
  }],
  ['E2E color=true：输出含 ANSI 层次（标题青粗 / 汇总 key 青 / 脱敏值黄）', async () => {
    const { input, output, text, feed } = scriptIo();
    const session = runInit({
      isTty: () => true,
      input,
      output,
      color: true,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'robertyang' }),
    });
    await feed(['3', '1', 'tok-abcdef123456', '', '', '', '', '']);
    const code = await session;
    const out = text();
    assert.equal(code, 0);
    assert.ok(out.includes('\x1b[1;36m'), '标题/选中项青色粗体 ANSI');
    assert.ok(out.includes('\x1b[1;34m'), '步骤号蓝色粗体 ANSI');
    assert.ok(out.includes('\x1b[32m'), '成功绿色 ANSI');
    assert.ok(out.includes('\x1b[36mTAPD_ACCESS_TOKEN'), '汇总 key 青色');
    assert.ok(out.includes('\x1b[33mto****56'), '脱敏值黄色');
    assert.ok(out.includes('\x1b[36mTAPD_NICK_NAME'), '普通 key 亦为青色');
  }],
  ['E2E 默认配色判定：注入流非 TTY 时自动无色（纯文本可断言）', async () => {
    const { input, output, text, feed } = scriptIo();
    const session = runInit({
      isTty: () => true,
      input,
      output,
      verify: (): Promise<VerifyResult> => Promise.resolve({ ok: true, nick: 'n' }),
    });
    await feed(['3', '1', 'tok-abcdef123456', '', '', '', '', '']);
    const code = await session;
    assert.equal(code, 0);
    assert.ok(!text().includes('\x1b['), '非 TTY 输出流应自动降级为纯文本');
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
