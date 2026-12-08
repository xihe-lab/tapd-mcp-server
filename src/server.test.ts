/**
 * P1-6（迭代 1139814312001000122 · FSD §4）+ 2.2.0 Story A（FSD §3.1–§3.4）：MCP 验收测试。
 *
 * 真实 McpServer + InMemoryTransport 往返，锚定不变量：
 *   1. 默认启动面：tools/list = 默认集工具 + discover 元工具（计数随工具面动态推导，
 *      硬数字锚点由 toolsets.test.ts 与 measure:payload 承担）
 *   2. discover 无参：工具集枚举（id/toolCount/active/isDefault）
 *   3. discover 激活：{toolset} 即注册该域工具（tools/list 立即可见）、幂等、
 *      未知工具集报错并列出合法值
 *   4. 可见性即权限边界：未激活工具直接调用 → isError 结果含 Tool not found
 *   5. TAPD_PERMISSION_MODE=readonly：写工具不可见不可调；discover all 只激活读工具
 *   6. 会话隔离：A 会话激活不影响 B 会话（registered 闭包独立）
 *   7. F1：不带 arguments 键调用 discover / 空 schema 工具正常（SDK ≥1.32.2）
 *   8. F2：instructions 动态生成（默认面/all/readonly/长度上限）
 *   9. F3：discover _meta anthropic/alwaysLoad；其余条目无 _meta
 *   10. F4：结果紧凑 + 去空值；FULL_JSON=1 回退两格缩进；错误结果同通道
 *   11. F5：annotations 四类派生 + idempotentHint 白名单
 *   12. F6：TAPD_STRICT_CONFIRM=1 注入 requiresUserInteraction
 */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  allTools,
  resolveStartupTools,
  resolveWrite,
  resolveWriteCategory,
  TOOLSET_DEFINITIONS,
  ToolRegistry,
} from '@xihe-lab/tapd-core';
import { buildInstructions, createServer, isReadonlyMode, registerTools } from './server.js';

interface ListEntry {
  name: string;
  description: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
  _meta?: Record<string, unknown>;
}

const DEFAULT_TOOLSET_IDS = resolveStartupTools({}).toolsets;
const DEFAULT_TOOL_COUNT = resolveStartupTools({}).tools.length;

/** 起一个真实 server 会话（client ↔ server 经 InMemory 配对传输） */
async function startSession(env: Record<string, string | undefined>): Promise<Client> {
  const server = createServer(env);
  const { warnings } = registerTools(server, allTools, env);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'acceptance-client', version: '0.0.0' });
  await client.connect(clientTransport);
  // 把 warnings 挂到 client 实例上供断言（不污染全局）
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (client as any).__warnings = warnings;
  return client;
}

async function listTools(client: Client): Promise<ListEntry[]> {
  const res = await client.listTools();
  return res.tools as unknown as ListEntry[];
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res: any = await client.callTool({ name, arguments: args });
  // SDK ≥1.x 把 CallTool handler 抛出的 McpError（含 "Tool not found"）转成
  // isError:true 的结果返回（resolve 而非 reject）——断言走结果形态而非异常形态。
  const text = (res.content as { type: string; text: string }[])[0]?.text ?? '';
  return { text, isError: res.isError === true };
}

/** discover 返回载荷的形态（按 handler 的 textResult 分支并集建模） */
interface DiscoverPayload {
  toolsets?: { id: string; label: string; toolCount: number; active: boolean; isDefault: boolean }[];
  hint?: string;
  activated?: string;
  added?: number;
  totalTools?: number;
  error?: string;
  note?: string;
}

async function callDiscover(client: Client, args: Record<string, unknown>): Promise<{ payload: DiscoverPayload; isError: boolean }> {
  const { text, isError } = await callTool(client, 'tapd_discover_tools', args);
  return { payload: JSON.parse(text) as DiscoverPayload, isError };
}

const checks: [string, () => void | Promise<void>][] = [
  [
    'P2-1：isReadonlyMode 仅 TAPD_PERMISSION_MODE=readonly（大小写不敏感）为真',
    () => {
      assert.equal(isReadonlyMode({}), false);
      assert.equal(isReadonlyMode({ TAPD_PERMISSION_MODE: undefined }), false);
      assert.equal(isReadonlyMode({ TAPD_PERMISSION_MODE: 'rw' }), false);
      assert.equal(isReadonlyMode({ TAPD_PERMISSION_MODE: 'readonly' }), true);
      assert.equal(isReadonlyMode({ TAPD_PERMISSION_MODE: ' READONLY ' }), true);
    },
  ],
  [
    'registerTools：env 未知域告警透出（warnings 数组返回给调用方）',
    () => {
      const server = createServer();
      const { warnings } = registerTools(server, allTools, { TAPD_TOOLSETS: 'bogus' });
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /bogus/);
    },
  ],
  [
    '默认启动面：tools/list = 默认集 + discover，含 tapd_get_stories，不含非默认域工具',
    async () => {
      const client = await startSession({});
      const tools = await listTools(client);
      assert.equal(tools.length, DEFAULT_TOOL_COUNT + 1);
      const names = new Set(tools.map((t) => t.name));
      assert.ok(names.has('tapd_discover_tools'));
      assert.ok(names.has('tapd_get_stories'));
      assert.ok(names.has('tapd_md_to_html'));
      assert.ok(!names.has('tapd_get_wikis'));
      assert.ok(!names.has('tapd_create_test_case'));
      await client.close();
    },
  ],
  [
    'discover 无参：工具集全量枚举，默认集 active=true，wiki active=false，hint 在场',
    async () => {
      const client = await startSession({});
      const { payload, isError } = await callDiscover(client, {});
      assert.equal(isError, false);
      const toolsets = payload.toolsets ?? [];
      assert.equal(toolsets.length, TOOLSET_DEFINITIONS.length);
      const wiki = toolsets.find((t) => t.id === 'wiki');
      const story = toolsets.find((t) => t.id === 'story');
      assert.ok(wiki && story, 'wiki 与 story 工具集应出现在枚举中');
      assert.equal(wiki.active, false);
      assert.equal(story.active, true);
      assert.equal(story.isDefault, true);
      assert.equal(wiki.isDefault, false);
      assert.equal(story.toolCount, TOOLSET_DEFINITIONS.find((d) => d.id === 'story')!.tools.length);
      assert.match(payload.hint ?? '', /toolset/);
      await client.close();
    },
  ],
  [
    'discover 激活：{toolset:"wiki"} 后 wiki 工具全部出现在 tools/list（幂等 added=0）',
    async () => {
      const client = await startSession({});
      const wikiDef = TOOLSET_DEFINITIONS.find((d) => d.id === 'wiki')!;
      const base = DEFAULT_TOOL_COUNT + 1;
      const first = await callDiscover(client, { toolset: 'wiki' });
      assert.equal(first.isError, false);
      assert.equal(first.payload.activated, 'wiki');
      assert.ok((first.payload.added ?? 0) >= 1);
      const tools = await listTools(client);
      assert.equal(tools.length, base + wikiDef.tools.length);
      const names = new Set(tools.map((t) => t.name));
      for (const name of wikiDef.tools) assert.ok(names.has(name), `wiki 工具应可见: ${name}`);
      const second = await callDiscover(client, { toolset: 'WIKI' });
      assert.equal(second.payload.added, 0, '重复激活应幂等（大小写不敏感）');
      assert.equal((await listTools(client)).length, base + wikiDef.tools.length);
      await client.close();
    },
  ],
  [
    'discover 未知工具集：isError=true，错误信息列出全部合法 id',
    async () => {
      const client = await startSession({});
      const { payload, isError } = await callDiscover(client, { toolset: 'bogus' });
      assert.equal(isError, true);
      const message = payload.error ?? '';
      assert.match(message, /bogus/);
      for (const def of TOOLSET_DEFINITIONS) {
        assert.ok(message.includes(def.id), `合法 id ${def.id} 应出现在错误提示`);
      }
      await client.close();
    },
  ],
  [
    'discover all：一次性激活全部工具',
    async () => {
      const client = await startSession({});
      const { payload } = await callDiscover(client, { toolset: 'all' });
      assert.equal(payload.totalTools, allTools.length);
      assert.equal((await listTools(client)).length, allTools.length + 1);
      await client.close();
    },
  ],
  [
    '可见性即权限边界：未激活的 tapd_get_wikis 调用 → isError 结果含 Tool not found（不触达真实 handler）',
    async () => {
      const client = await startSession({});
      const res = await callTool(client, 'tapd_get_wikis');
      assert.equal(res.isError, true);
      assert.match(res.text, /not found/i);
      await client.close();
    },
  ],
  [
    'TAPD_TOOLSETS=wiki 启动：wiki 工具免 discover 直接可见',
    async () => {
      const client = await startSession({ TAPD_TOOLSETS: 'wiki' });
      const wikiDef = TOOLSET_DEFINITIONS.find((d) => d.id === 'wiki')!;
      const tools = await listTools(client);
      assert.equal(tools.length, DEFAULT_TOOL_COUNT + 1 + wikiDef.tools.length);
      const names = new Set(tools.map((t) => t.name));
      assert.ok(names.has('tapd_get_wikis'));
      await client.close();
    },
  ],
  [
    'TAPD_TOOLSETS=all 启动：全量工具 + discover',
    async () => {
      const client = await startSession({ TAPD_TOOLSETS: 'all' });
      assert.equal((await listTools(client)).length, allTools.length + 1);
      await client.close();
    },
  ],
  [
    'readonly 档：写工具不可见、不可调（isError + not found）；读工具在场',
    async () => {
      const client = await startSession({ TAPD_PERMISSION_MODE: 'readonly' });
      const names = new Set((await listTools(client)).map((t) => t.name));
      assert.ok(!names.has('tapd_create_story'));
      assert.ok(!names.has('tapd_update_bug'));
      assert.ok(!names.has('tapd_change_workitem_type'), 'EXPLICIT_WRITE 工具（无写动词）也应被过滤');
      assert.ok(names.has('tapd_get_stories'));
      assert.ok(names.has('tapd_discover_tools'));
      const res = await callTool(client, 'tapd_create_story');
      assert.equal(res.isError, true);
      assert.match(res.text, /not found/i);
      await client.close();
    },
  ],
  [
    'readonly 档 discover all：只激活读工具（数量 = registry 视角的非写工具数）',
    async () => {
      // 以 registry 合并 EXPLICIT_WRITE 后的视角计算期望值
      const registry = new ToolRegistry();
      registry.register(allTools);
      const expected = registry.list().filter((t) => !resolveWrite(t)).length;
      const client = await startSession({ TAPD_PERMISSION_MODE: 'readonly' });
      const { payload } = await callDiscover(client, { toolset: 'all' });
      assert.equal(payload.totalTools, expected);
      assert.ok(payload.totalTools < 216);
      const names = new Set((await listTools(client)).map((t) => t.name));
      assert.ok(!names.has('tapd_create_story'));
      await client.close();
    },
  ],
  [
    'readonly 档 discover 单域：test 域只激活读工具，tapd_create_test_case 仍不可调',
    async () => {
      const client = await startSession({ TAPD_PERMISSION_MODE: 'readonly' });
      const testDef = TOOLSET_DEFINITIONS.find((d) => d.id === 'test')!;
      const { payload } = await callDiscover(client, { toolset: 'test' });
      const added = payload.added ?? 0;
      assert.ok(added >= 1);
      assert.ok(added < testDef.tools.length, 'test 域应过滤掉写工具');
      const names = new Set((await listTools(client)).map((t) => t.name));
      assert.ok(names.has('tapd_get_test_cases'));
      assert.ok(!names.has('tapd_create_test_case'));
      const res = await callTool(client, 'tapd_create_test_case');
      assert.equal(res.isError, true);
      assert.match(res.text, /not found/i);
      await client.close();
    },
  ],
  [
    '会话隔离：A 会话激活 wiki 不影响 B 会话（registered 闭包独立）',
    async () => {
      const a = await startSession({});
      await callDiscover(a, { toolset: 'wiki' });
      assert.ok((await listTools(a)).length > DEFAULT_TOOL_COUNT + 1);
      const b = await startSession({});
      const bNames = new Set((await listTools(b)).map((t) => t.name));
      assert.equal(bNames.size, DEFAULT_TOOL_COUNT + 1);
      assert.ok(!bNames.has('tapd_get_wikis'));
      await a.close();
      await b.close();
    },
  ],
  // ---- 2.2.0 Story A（FSD §3.1–§3.4）----
  [
    'F2: buildInstructions 默认面含「8 个域」与 discover 引导句，长度 ≤ 800',
    () => {
      const text = buildInstructions({});
      assert.match(text, /启动时只挂载 8 个域/);
      assert.match(text, /需先调用 tapd_discover_tools 查看并激活/);
      assert.match(text, /所有长 ID 以字符串传递/);
      assert.ok(text.length <= 800, `默认面长度 ${text.length} 应 ≤ 800`);
      assert.equal(resolveStartupTools({}).toolsets.length, 8);
    },
  ],
  [
    'F2: TAPD_TOOLSETS=all 删去「需先激活」句；追加域并入已挂载清单',
    () => {
      const all = buildInstructions({ TAPD_TOOLSETS: 'all' });
      assert.ok(!all.includes('需先调用 tapd_discover_tools'));
      assert.ok(!all.includes('其余域'));
      assert.match(all, new RegExp(`只挂载 ${TOOLSET_DEFINITIONS.length} 个域`));
      const wiki = buildInstructions({ TAPD_TOOLSETS: 'wiki' });
      assert.match(wiki, /启动时只挂载 9 个域/);
      assert.match(wiki, /需先调用 tapd_discover_tools/);
    },
  ],
  [
    'F2: readonly 追加只读提示；最坏组合（全量追加域 + readonly）长度 ≤ 800',
    () => {
      const ro = buildInstructions({ TAPD_PERMISSION_MODE: 'readonly' });
      assert.match(ro, /当前为只读模式，写工具不可用/);
      const nonDefault = TOOLSET_DEFINITIONS.map((d) => d.id).filter((id) => !DEFAULT_TOOLSET_IDS.includes(id));
      const worst = buildInstructions({
        TAPD_TOOLSETS: nonDefault.join(','),
        TAPD_PERMISSION_MODE: 'readonly',
      });
      assert.ok(worst.length <= 800, `最坏组合长度 ${worst.length} 应 ≤ 800`);
      assert.match(worst, /只读模式/);
    },
  ],
  [
    'F2: instructions 经 initialize 抵达客户端（startSession 将 env 传入 createServer）',
    async () => {
      const client = await startSession({});
      const instructions = client.getInstructions();
      assert.ok(instructions?.includes('需先调用 tapd_discover_tools'));
      const roClient = await startSession({ TAPD_PERMISSION_MODE: 'readonly' });
      assert.ok(roClient.getInstructions()?.includes('只读模式'));
      await client.close();
      await roClient.close();
    },
  ],
  [
    'F1: 不带 arguments 键调用 discover 成功；带 arguments: {} 行为不变',
    async () => {
      const client = await startSession({});
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bare: any = await client.callTool({ name: 'tapd_discover_tools' });
      assert.notEqual(bare.isError, true, `不应报参数校验错误: ${bare.content?.[0]?.text ?? bare}`);
      const barePayload = JSON.parse(bare.content[0].text) as DiscoverPayload;
      assert.ok(Array.isArray(barePayload.toolsets));
      const withArgs = await callDiscover(client, {});
      assert.equal(withArgs.isError, false);
      assert.deepEqual(withArgs.payload.toolsets, barePayload.toolsets);
      await client.close();
    },
  ],
  [
    'F1: 空 schema 工具（tapd_get_current_user）不带 arguments 键调用直达 handler（不触发参数校验错误）',
    async () => {
      const client = await startSession({});
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res: any = await client.callTool({ name: 'tapd_get_current_user' });
      const text = (res.content as { type: string; text: string }[])[0]?.text ?? '';
      // 1.32.2 下请求直达 handler：产出为 registry.exec 的 JSON（成功数据或 AUTH_MISSING），
      // 绝不是 "Invalid arguments" 协议错误；成功与否取决于测试机凭证，不在此锚定
      assert.notEqual(res.isError, true, `不应报参数校验错误: ${text}`);
      assert.ok(!/Invalid arguments/i.test(text), `不应是参数校验错误: ${text}`);
      assert.doesNotThrow(() => JSON.parse(text), `应为 JSON 输出: ${text}`);
      await client.close();
    },
  ],
  [
    'F3: tools/list 的 discover 条目带 _meta anthropic/alwaysLoad，其余条目无 _meta',
    async () => {
      const client = await startSession({});
      const tools = await listTools(client);
      const discover = tools.find((t) => t.name === 'tapd_discover_tools');
      assert.equal(discover?._meta?.['anthropic/alwaysLoad'], true);
      const stories = tools.find((t) => t.name === 'tapd_get_stories');
      assert.equal(stories?._meta, undefined);
      await client.close();
    },
  ],
  [
    'F4: discover 默认紧凑输出（无缩进换行）；FULL_JSON=1 恢复两格缩进且载荷语义一致',
    async () => {
      const client = await startSession({});
      const compact = await callTool(client, 'tapd_discover_tools');
      assert.equal(compact.isError, false);
      assert.ok(!compact.text.includes('\n'), '紧凑输出不应含换行');
      await client.close();
      const fullClient = await startSession({ TAPD_MCP_FULL_JSON: '1' });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const full: any = await fullClient.callTool({ name: 'tapd_discover_tools', arguments: {} });
      const fullText = (full.content as { type: string; text: string }[])[0]?.text ?? '';
      assert.equal(fullText, JSON.stringify(JSON.parse(fullText), null, 2), 'FULL_JSON 输出应为两格缩进');
      assert.deepEqual(JSON.parse(fullText), JSON.parse(compact.text), 'FULL_JSON 与紧凑通道载荷语义一致');
      await fullClient.close();
    },
  ],
  [
    'F4: 错误结果同样保持紧凑（isError 文本无换行缩进）',
    async () => {
      const client = await startSession({});
      const res = await callTool(client, 'tapd_get_wikis');
      assert.equal(res.isError, true);
      assert.ok(!res.text.includes('\n'), '错误输出也应紧凑');
      assert.match(res.text, /not found/);
      await client.close();
    },
  ],
  [
    'F5: annotations 四类派生——read readOnly:true / create destructive:false / update·delete-batch destructive:true',
    async () => {
      const client = await startSession({});
      const tools = await listTools(client);
      const byName = new Map(tools.map((t) => [t.name, t]));
      assert.deepEqual(byName.get('tapd_get_stories')!.annotations, { readOnlyHint: true });
      assert.deepEqual(byName.get('tapd_create_story')!.annotations, { destructiveHint: false });
      assert.deepEqual(byName.get('tapd_update_story')!.annotations, { destructiveHint: true });
      assert.deepEqual(byName.get('tapd_batch_update_stories')!.annotations, { destructiveHint: true });
      // §2.3 存量缺陷修复：change_workitem_type 按例外表判 delete-batch，不再误标 readOnly
      assert.deepEqual(byName.get('tapd_change_workitem_type')!.annotations, { destructiveHint: true });
      // G6：注册面 create 类工具全部 destructiveHint:false（计数与分类函数一致）
      const registeredNames = new Set(tools.map((t) => t.name));
      const expectedCreate = allTools.filter(
        (t) => registeredNames.has(t.name) && resolveWriteCategory(t) === 'create',
      ).length;
      const falseCount = tools.filter((t) => t.annotations?.destructiveHint === false).length;
      assert.equal(falseCount, expectedCreate);
      assert.ok(expectedCreate >= 1);
      await client.close();
    },
  ],
  [
    'F5: idempotentHint 白名单（relate_document）生效，普通工具不标',
    async () => {
      const client = await startSession({ TAPD_TOOLSETS: 'attachment' });
      const tools = await listTools(client);
      const relate = tools.find((t) => t.name === 'tapd_relate_document');
      assert.ok(relate, '激活 attachment 域后 relate_document 应可见');
      assert.deepEqual(relate.annotations, { destructiveHint: false, idempotentHint: true });
      assert.equal(tools.find((t) => t.name === 'tapd_update_story')!.annotations?.idempotentHint, undefined);
      await client.close();
    },
  ],
  [
    'F6: TAPD_STRICT_CONFIRM=1 注入 requiresUserInteraction；关闭时输出与 2.1.1 一致',
    async () => {
      const on = await startSession({ TAPD_STRICT_CONFIRM: '1', TAPD_TOOLSETS: 'test' });
      const tools = await listTools(on);
      const del = tools.find((t) => t.name === 'tapd_delete_story_relation');
      assert.equal(del?._meta?.['anthropic/requiresUserInteraction'], true);
      assert.equal(tools.find((t) => t.name === 'tapd_get_stories')?._meta, undefined);
      const discover = tools.find((t) => t.name === 'tapd_discover_tools');
      assert.equal(discover?._meta?.['anthropic/alwaysLoad'], true);
      assert.equal(discover?._meta?.['anthropic/requiresUserInteraction'], undefined);
      await on.close();
      const off = await startSession({ TAPD_TOOLSETS: 'test' });
      const offTools = await listTools(off);
      assert.equal(offTools.find((t) => t.name === 'tapd_delete_story_relation')?._meta, undefined);
      await off.close();
    },
  ],
];

let failed = 0;
for (const [name, check] of checks) {
  try {
    await check();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(err);
  }
}
if (failed > 0) {
  console.error(`---\n${failed}/${checks.length} checks failed`);
  process.exit(1);
}
console.log(`---\nall ${checks.length} checks passed`);
