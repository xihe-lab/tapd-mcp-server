# TAPD MCP Server

[![npm version](https://img.shields.io/npm/v/@xihe-lab/tapd-mcp-server.svg)](https://www.npmjs.com/package/@xihe-lab/tapd-mcp-server)
[![license](https://img.shields.io/npm/l/@xihe-lab/tapd-mcp-server.svg)](https://github.com/xihe-lab/tapd-mcp-server/blob/main/LICENSE)
[![Node.js](https://img.shields.io/node/v/@xihe-lab/tapd-mcp-server.svg)](https://www.npmjs.com/package/@xihe-lab/tapd-mcp-server)

TAPD 是腾讯敏捷研发管理平台。本 server 通过 [MCP](https://modelcontextprotocol.io/) 把 TAPD 接入 Claude、Cursor 等 AI 助手，用自然语言管理需求、缺陷、任务、迭代、测试与知识库。

**227 个工具 · 30 个工具集 · 默认只挂载 8 个常用域（约 18k token）· 结果自动瘦身不落盘**

> 📖 **产品介绍、使用场景、设计决策、性能数据与常见问题，请访问官网：[xihe-lab.com/products/tapd-mcp](https://www.xihe-lab.com/products/tapd-mcp/)**
> 本 README 只保留安装、配置参考与排障所需内容。

## 系统要求

- Node.js >= 20
- TAPD 个人访问令牌（推荐）或 API 账号密码

## 一键引导安装（推荐）

```bash
npx @xihe-lab/tapd-mcp-server init
```

向导分 5 步引导：选客户端（Claude Code / Cursor / 仅输出 JSON）→ 选鉴权方式并输入凭据（不回显明文）→ 自动校验连通性并回填昵称 → 默认项目 → 可选只读模式 / 每日工时上限 / 安装版本（默认 `latest`）。选项用 `↑`/`↓` 移动、回车确认，`Ctrl+C` 退出。

Claude Code 会先选安装级别（`user` 全局 / `project` 写 `.mcp.json` / `local` 仅当前目录），再选执行方式；直接执行前自动清理同名旧配置。MCP 服务名称默认 `tapd`，同名已存在时可换名并存（如 `tapd-rc`）。生成的配置统一指向 `@latest`，后续新版自动生效。非交互终端不支持向导，请用下方手动方式。

## 手动安装

### 1. 获取凭证

- **个人访问令牌（推荐）**：TAPD → 我的设置 → 个人访问令牌 → 创建（只显示一次）
- **API 账号密码**：公司管理 → API 账号管理（仅支持读接口，写操作必须用个人令牌）

### 2. 注册到客户端

**Claude Code**（`-s user` 全局生效，改 `-s project` 仅当前项目）：

```bash
claude mcp add -s user tapd \
  --env TAPD_ACCESS_TOKEN=your_access_token \
  --env TAPD_DEFAULT_WORKSPACE_ID=your_workspace_id \
  --env TAPD_NICK_NAME=your_nick_name \
  -- npx -y "@xihe-lab/tapd-mcp-server@latest"
```

**Claude Desktop / Cursor / VS Code / WorkBuddy**：在对应配置文件中添加 `mcpServers` 条目。

| 客户端 | 配置文件 |
|---|---|
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Cursor / VS Code | 项目根目录 `.cursor/mcp.json` 或 `.vscode/mcp.json` |
| WorkBuddy | `~/.workbuddy/mcp.json`（用户级）或 `<项目>/.workbuddy/mcp.json`；侧边栏 **插件 → MCP 服务器 → 配置 MCP** |

```json
{
  "mcpServers": {
    "tapd": {
      "command": "npx",
      "args": ["-y", "@xihe-lab/tapd-mcp-server@latest"],
      "env": {
        "TAPD_ACCESS_TOKEN": "your_access_token",
        "TAPD_DEFAULT_WORKSPACE_ID": "your_workspace_id",
        "TAPD_NICK_NAME": "your_nick_name"
      }
    }
  }
}
```

> 项目级配置含凭证，请将 `.workbuddy/`、`.cursor/`、`.mcp.json` 加入 `.gitignore`。

### 3. 开始使用

重启客户端后直接对话：

> 查看我的待办需求
> 创建一个高优先级缺陷：登录页面报 500 错误
> 当前迭代的进度怎么样

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `TAPD_ACCESS_TOKEN` | 二选一 | 个人访问令牌（推荐） |
| `TAPD_API_USER` + `TAPD_API_PASSWORD` | 二选一 | API 账号 + 密钥（仅读） |
| `TAPD_DEFAULT_WORKSPACE_ID` | 否 | 默认项目 ID |
| `TAPD_NICK_NAME` | 否 | 用户昵称，作为 owner/creator 默认值 |
| `TAPD_API_BASE_URL` | 否 | API 地址，默认 `https://api.tapd.cn` |
| `TAPD_TOOLSETS` | 否 | 启动时追加挂载的域（逗号分隔）；`all` = 全量 227 工具 |
| `TAPD_TOOLS` | 否 | 工具白名单回补（逗号分隔，与默认集并集） |
| `TAPD_PERMISSION_MODE` | 否 | `readonly` 进入只读档，写工具不挂载 |
| `TAPD_STRICT_CONFIRM` | 否 | `1` 时 14 个不可逆操作在支持的客户端每次强制人工确认 |
| `TAPD_MAX_DAILY_EFFORT` | 否 | 每日工时上限（小时）；超限返回确认提示，用户确认加班后带 `confirm_over_limit: true` 放行 |
| `TAPD_MCP_FULL_JSON` | 否 | `1` 恢复两格缩进、不去空值的旧结果格式 |
| `TAPD_MCP_USAGE_HINT` | 否 | `off` 关闭个人令牌配额感知（默认读请求透出 `personal_token_usage`，低于 20% 提醒） |
| `TAPD_DEFAULT_STORY_WORKITEM_TYPE_ID` | 否 | 默认 STORY 工作项类型 ID |
| `TAPD_DEFAULT_TASK_WORKITEM_TYPE_ID` | 否 | 默认 TASK 工作项类型 ID |

## 工具集分级

默认只挂载工作台 8 域（87 工具）+ `tapd_discover_tools`，其余 22 域按需激活、无需重启：

```text
AI 助手：tapd_discover_tools()                        → 列出 30 个域及激活状态
AI 助手：tapd_discover_tools({"toolset": "wiki"})     → wiki 域 11 个工具立即可用
```

| 默认集（启动即挂载） | 工具数 | 2.2.0 新增域（discover 激活） | 工具数 |
|---|---|---|---|
| `workspace` 工作空间 | 9 | `story-step` 需求节点 | 3 |
| `iteration` 迭代 | 7 | `checklist` 检查清单（需项目开通应用） | 4 |
| `user` 用户与待办 | 7 | `company` 企业授权 | 1 |
| `story` 需求 | 27 | | |
| `bug` 缺陷 | 20 | 其余非默认域：工时、工作流、项目设置、测试、知识库、发布计划、附件、轻协作、变更历史、自定义字段、需求关系、看板、代码提交、项目集、报表、图片、媒体 | |
| `task` 任务 | 7 | | |
| `comment` 评论 | 4 | | |
| `utility` 工具箱 | 6 | | |

全量 30 域 227 工具的逐项清单见[官网「工具集分布与按需激活」](https://www.xihe-lab.com/products/tapd-mcp/)。

## 个人令牌须知

- **每日配额**：个人令牌有每日调用上限（因企业而异）。配额感知默认开启，`personal_token_usage: {limit, remaining}` 随读结果返回
- **操作人即令牌归属人**：AI 代他人填报时权限与审计均归属令牌所有者
- **公司级校验开关**：管理员开启「工作项状态流转校验」等开关后，参数传 0 也无法跳过，需补齐必填字段
- **仅用户态接口**：我的待办、企业自动回填等必须用个人令牌或 OAuth，Basic Auth 返回 `TAPD_USER_CONTEXT_REQUIRED`
- **scope 需自行申请**：删除工时（`timesheets::delete`）、项目文档（`workspaces::documents`）等接口默认未授权，去 TAPD 开放平台 → API 权限管理申请

## 常见问题

**工具清单变短了 / 调用报 Tool not found**
默认只挂载 8 域，其他域先 `tapd_discover_tools({"toolset": "<id>"})` 激活；要全量挂载设 `TAPD_TOOLSETS=all`。

**返回 403**
按错误 `code` 分诊：`TAPD_AUTH_METHOD_MISMATCH` → 当前是 Basic Auth，写操作改配 `TAPD_ACCESS_TOKEN`；`TAPD_USER_CONTEXT_REQUIRED` → 该接口需用户态凭证；`TAPD_HTTP_403` → 读 `tapdMessage`，`company does not match workspace` 为 token 与项目企业不匹配，其余去开放平台检查 API 权限。改配置后必须重连 MCP。

**创建任务 403**
OAuth 缺 `tasks::create` 时，用 `tapd_create_story` 传 TASK 类型的 `workitem_type_id` 创建（先 `tapd_get_workitem_types` 查 ID）。

**ID 超出 JS 安全整数**
TAPD 长 ID 为 19–20 位，必须以字符串传递（带引号）。

**没有识别到工具**
确认 Node.js >= 20、`npx` 可执行，改配置后重启客户端。

## 更新与版本

配置指向 `@latest` 时 npx 自动拉取新版；npx 缓存陈旧可 `npx clear-npx-cache` 或 `rm -rf ~/.npm/_npx`。查看版本：`npm view @xihe-lab/tapd-mcp-server version`。各版本变更见 [CHANGELOG.md](CHANGELOG.md)。

### 从 2.1 升级到 2.2 的行为变更

| 变更 | 回退 |
|---|---|
| 结果改为紧凑序列化 + 去空值（非空字段值不变） | `TAPD_MCP_FULL_JSON=1` |
| 31 个新增类工具 `destructiveHint` 改为 `false`（按 MCP 规范语义修正） | 无 |
| `tapd_get_story_steps` 修正为官方端点，参数收敛为 `workspace_id` + `story_id`，移入 `story-step` 域 | `TAPD_TOOLSETS=story-step` 或 `all` |
| 6 个列表工具新增 `cursor`，满页返回 `{data, next_cursor, hint}`、不满页仍为数组 | 不传 `cursor` |
| `tapd_get_user_projects` 的 `company_id` 改为可选 | — |

## 本地开发

本仓为 MCP 入口层（stdio server 接线 + `init` 向导），工具内核在同组织包 `@xihe-lab/tapd-core`，CLI 为 `@xihe-lab/tapd-cli`，三包 lockstep 同版发布。开发与发布流程见 [tapd-node](https://github.com/xihe-lab/tapd-node) 基座。

## 许可证

Apache-2.0
