# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.0] - 2026-12-08

迭代 1139814312001000142（专项：MCP 宿主适配、结果瘦身与 TAPD 能力对齐）。工具面 216 → 227 工具 / 27 → 30 工具集；默认面 8 域 87 工具（user 域 +3 待办、story 域 -1 story_steps 迁出）。

### Added

- **server instructions**（F2）：`createServer` 按实际生效配置动态生成——默认集、`TAPD_TOOLSETS` 追加域、readonly 档如实反映，Claude Code 会话启动即知分级挂载与激活方式；800 字符硬上限（超限时域清单折叠降级）
- **discover 直载**（F3）：`tapd_discover_tools` 带 `_meta: {"anthropic/alwaysLoad": true}`，Claude Code 工具搜索开启时会话首轮即可直接调用，无需先搜索；其他客户端忽略该字段无副作用
- **交互式引导安装**（F18）：`npx @xihe-lab/tapd-mcp-server init` 分步引导（目标客户端 / 鉴权方式与凭据 / 自动调 `/users/info` 校验连通性并回填昵称 / 默认项目 / 只读档、每日工时上限、安装版本与 MCP 服务名称），选项用方向键或 `j`/`k` 选择、令牌与密码隐藏输入、ANSI 配色区分主次（遵循 `NO_COLOR`）；Claude Code 先选安装级别（`user` 全局 / `project` 写 `.mcp.json` / `local` 当前目录）再选执行方式，直接执行前先 `claude mcp remove` 同名旧条目避免 already exists 中断；安装版本默认 `@latest`，服务名称默认 `tapd`（可换名与已有配置并存）；非交互终端不支持向导；无参数启动 stdio server 行为不变
- **我的待办三工具**（F7，user 域 4→7，默认集）：`tapd_get_todo_stories` / `tapd_get_todo_bugs` / `tapd_get_todo_tasks`；仅支持用户态凭证（个人令牌 / OAuth），Basic 凭证前置拦截返回 `TAPD_USER_CONTEXT_REQUIRED` 指引（不发网络请求）
- **story-step / checklist / company 三个新工具集 + 关联文档**（F8/F9/F10/F13）：story-step（需求节点查询 / 推进 `tapd_update_story_step_status` / 重置 `tapd_reset_story_steps`）；checklist（检查清单增查改删，需项目开通检查清单应用，未开通 422 明确指引）；attachment 域新增 `tapd_relate_document`（幂等关联项目文档，重复关联返回既有关联 ID）；company 新域 `tapd_get_license_info`（企业授权信息）
- **个人令牌配额感知**（F14）：oauth GET 请求自动带 `with_usage=1`，剩余额度低于上限 20% 时结果追加提醒；`TAPD_MCP_USAGE_HINT=off` 关闭；非个人令牌不出现任何配额信息
- **TAPD_STRICT_CONFIRM=1**（F6）：14 个不可逆操作（批量更新 3 / 类型转换 1 / 删除移除 8 / 迭代锁定解锁 2，与 tapd-pm skill L2/L3 对齐）输出 `anthropic/requiresUserInteraction`，Claude Code auto 模式下仍强制弹人工确认；默认关闭，开启前行为与 2.1.1 一致
- **TAPD_MAX_DAILY_EFFORT**（F17）：配置每日标准工时上限（小时）后，`tapd_create_timesheet` / `tapd_update_timesheet` 写入前校验「当日已填 + 本次填报」（更新先扣原记录额度）；超限返回 `TAPD_EFFORT_LIMIT` 并要求模型以选项形式向用户确认是否为加班工时，用户确认后带 `confirm_over_limit: true` 重新提交即放行，核减至当日剩余额度以内直接通过；未经用户选择不得自行放行或放弃；未配置行为不变
- README 增「个人令牌须知」「从 2.1 升级到 2.2」章节、init 引导安装说明与环境变量表 4 个新变量；WORKFLOWS.md 增「我的待办处理」「检查清单核对」场景，域速查更新至 30 域

### Changed

- **【行为变更】工具结果紧凑序列化 + 去空值**（F4）：递归删除 `''`/`null`/`undefined` 键后紧凑输出——默认 30 条需求结果实测 241,768 字符 → 约 4 万，模型直接读到数据而非被客户端存盘的大文件；`0`/`'0'`/`false`/`[]`/`{}` 保留，非空字段语义等价（单测锚定）；成功与 `isError:true` 一视同仁；**回退开关 `TAPD_MCP_FULL_JSON=1` 与 2.1.x 输出逐字节一致**
- **【行为变更】annotations 四类细化**（F5）：31 个新增类工具（create/add/copy/upload 等）`destructiveHint` true → false（按 MCP 规范语义修正，非行为放宽）；更新类保持 destructiveHint、幂等白名单（初版仅 relate_document）加标 `idempotentHint`；顺带修复 `tapd_change_workitem_type` 在 tools/list 被误标 readOnlyHint 的标注缺陷
- **【行为变更】`tapd_get_story_steps` 修正**（F9）：路径 `/stories/steps` → `/stories/get_story_step_list`（原自造路径实测 403），参数收敛为 `workspace_id` + `story_id`（原 `limit`/`page`/`fields` 官方端点不支持、本就无效），并移出默认集转入 story-step 域——兜底 `TAPD_TOOLSETS=story-step` 或 `TAPD_TOOLSETS=all`
- **【行为变更】游标翻页返回结构**（F12）：6 个列表工具满页时返回 `{data, next_cursor, hint}`、不满页仍为数组（双形态）；不传 `cursor` 即旧行为
- MCP SDK 下限 `^1.0.4` → `^1.32.2`（F1）：修复客户端省略 `arguments` 键调用 discover 等全可省参数工具报 `Invalid arguments …: Required`
- update-check 升级提示：升级目标 ≥ 2.2.0 时附 2.2 行为变更预告（结果瘦身 / annotations / story-step 迁移 / init 引导安装）；2.0.x → 2.1.x 用户仍收分级挂载预告
- `tapd_get_user_projects` 的 `company_id` 改为可选（F14 顺带）：缺省经 `/users/info` 自动回填 `current_company_id`；Basic 凭证下仍必填

## [2.1.1] - 2026-10-07

### Fixed

- 版本前进对齐内核补丁：SDK 错误详情透传 + Basic 凭证写请求前置拦截（外部团队「配了 OAuth 仍写操作 403」issue：实际为 token 未注入进程回落 Basic；修复后该场景错误直接自诊断）
- README FAQ：403 条目重写为按 `code` 分诊（TAPD_AUTH_METHOD_MISMATCH / TAPD_HTTP_403 + tapdMessage）；Basic Auth 条目补只读约束与优先级说明

## [2.1.0] - 2026-09-24

### GA 正式版

- rc.1 全量内容：分级挂载 + `tapd_discover_tools` 元工具、TAPD_PERMISSION_MODE=readonly 档、WORKFLOWS.md 手册、README 分级章节（迭代 1139814312001000122 P1/P2）
- **默认 tools/list 载荷 86 工具 / 68,020 字符 ≈ 17k token，较 2.0.x 全量基线（216 工具 / 166,334 字符）降 59.1%**；rc.1 真机验收：可见性=权限边界、discover 激活幂等且 list_changed 同轮生效、TAPD_TOOLSETS=all 恢复 217 全量、readonly 启动面 58 全只读且 discover 只激活读工具
- **serverInfo.version 改读 package.json**——此前硬编码 1.0.0，客户端面板版本显示与实际脱节
- **latest dist-tag 自本版归位**（2.1.0 接替 2.0.2 成为默认安装版）；2.0.x 用户重启 MCP 会话将收到升级提示（含分级挂载行为变更预告）

## [2.1.0-rc.1] - 2026-09-24

### Added

- **分级挂载 + tapd_discover_tools 元工具**（P1-3/P1-4）：启动按 resolveStartupTools 只注册「默认集 ∪ env 指定」（工作台 8 域 85 工具）；discover 无参列出 27 域（id/label/toolCount/active/isDefault + 引导 hint），{"toolset":"<id>"} 激活即注册并发出 notifications/tools/list_changed（幂等）；TAPD_TOOLSETS=all 恢复 2.0 全量挂载
- **TAPD_PERMISSION_MODE=readonly**（P2-1）：写工具不注册（写资格按 registry 解析视图判定，含 EXPLICIT_WRITE 类），discover 也只激活读工具
- WORKFLOWS.md 典型工作流手册（P2-2）：需求交付闭环 / 迭代日报周报 / 测试计划执行 / 发布评审与知识沉淀 4 场景，工具按 [默认]/[discover] 标注
- README 增「工具集分级」章节、TAPD_TOOLSETS/TAPD_TOOLS/readonly 配置说明与升级 FAQ

### Changed

- update-check 升级提示：升级目标 ≥ 2.1.0-rc.0 时附分级挂载行为变更预告（tapd_discover_tools 按需激活 / TAPD_TOOLSETS=all 恢复旧行为）（P1-7）
- capabilities 增补 tools.listChanged；默认 tools/list 载荷实测 86 工具 / 68,020 字符 ≈ 17,005 token，较 2.0.2 基线降 59.1%（P1-6）

## [2.0.2] - 2026-09-24

### Fixed

- **update-check 探测 latest 与 rc 双 dist-tag 取更高**——GA 后新版本发在 latest 而 rc tag 停留旧 rc，原探针只看 @rc 致 2.0.1 发布后用户无升级提示

## [2.0.1] - 2026-09-24

### Added

- **tools/list 载荷瘦身 -12.7%**（166,334 → 145,292 字符，迭代 1139814312001000122 P0）：
  - `slimJsonSchema`——递归剥 $schema 与 additionalProperties（服务端 zod 校验行为不变，客户端侧校验更宽松）
  - 长 ID 警告压缩（291 处，47→4 字符；运行时防御层不变）
  - **annotations 注入**——readOnlyHint/destructiveHint 从 resolveWrite 派生，客户端可对写操作弹确认（省默认值：readOnlyHint:false / destructiveHint:false 不序列化）
  - `buildToolsListPayload` core 导出——MCP ListTools 覆写与 exportSchemas 字节级一致
  - 测量脚本 `pnpm measure:payload` 入库（每版出数，基线 166,334）

### Changed

- mcp ListTools 处理器覆写——SDK 内部 zod→JSON 转换不可注入 slim，改由 core 一体产出；CallTool 路由不受影响

## [2.0.0] - 2026-09-13

### GA 正式版

- rc 线（rc.1 ~ rc.8）全量内容；发布资产定稿（tarball 瘦身、exports/CHANGELOG 全覆盖、README 客户端配置含 WorkBuddy 专节）
- GA 前六层验证全绿（验收计划 1139814312001000019、报告 wiki 1139814312001000094）
- **latest dist-tag 自本版归位**（2.x 线接替 1.4.4 成为默认安装版）

## [2.0.0-rc.8] - 2026-09-13

### Fixed

- 版本前进对齐内核 rc.8：P0 端点参数错配修复（测试模块全链路 + 报表/代码提交/发布评审簇，bugs 0104-0108）

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0-rc.7] - 2026-09-13

### Changed

- 版本前进对齐内核 rc.7：读侧无损投影（GFM 不可表达标签行内保留，`TAPD_RICHTEXT_LOSSLESS=0` 可回退有损）——智能体现在能「看见」并保真编辑 sub/sup/mark 等样式内容；HTML 旁路启发式修复（bug 0111）

## [2.0.0-rc.5] - 2026-09-13

### Fixed

- lockstep 发布管道修复后的干净首发：内部依赖精确 pin 经 `dep_pins` 通道注入子仓发布（rc.4 曾因依赖残留 caret 范围被发布后断言拦截）；无功能变化

## [2.0.0-rc.6] - 2026-09-13

### Changed

- 版本前进对齐内核 rc.6：写路径 mention 成员校验守卫（bug 0103）随内核生效——正文 `@短语` 不再误转 at-who 角标
- 发布资产体检修复：tarball 剔除测试产物（23→15 文件）、移除指向 bin 入口的误导 `main`、LICENSE 补齐标准 APPENDIX

## [2.0.0-rc.4] - 2026-09-13

### Added

- **启动版本自检**：连接后异步比对 registry @rc dist-tags，有新版经 MCP logging notification 提示「重启 MCP 会话即可更新」（TAPD_MCP_UPDATE_CHECK=off 可关；断网/镜像静默跳过）

### Changed

- 版本前进对齐家族 lockstep rc.4；依赖 @xihe-lab/tapd-core ^2.0.0-rc.4
- 发布管道升级：lockstep 原子发版 + 内部依赖精确 pin + dep_pins 注入通道

## [2.0.0-rc.3] - 2026-09-13

### Changed

- 版本前进对齐内核 rc.3：错误降级详情（智能体可直接读 hint/takeover 人工接管信息）、工具描述优化（210 工具选择更准）、只读 TTL 缓存；依赖 @xihe-lab/tapd-core ^2.0.0-rc.3

### Note

- 2.0.0-rc.2 因发布管道事故未上架 npm（mcp 包版本序列 rc.1 → rc.3），其内容（富媒体协作四件套等）均已随 rc.1/本版本可用

## [2.0.0-rc.2] - 2026-09-12

### Added

- **pm 管理语义层**（软考高项知识域 × 人机协作）：`tapd pm` 命令组八域 15 场景（整合/范围/进度/成本/质量/风险/沟通/干系人），模板即 pipeline，写场景统一闸门（TAPD 1539-1545）
- **pipeline 研发流编排引擎**：`tapd pipeline run/validate/record`，波次并发、事件流、dry-run（TAPD 1539）
- **advisor 域轴 + 角色轴**：`--persona dev|qa|pm` 意图路由，高项知识域关键词索引（TAPD 1545）
- **附件协作闭环**：`tapd_upload_attachment`（实体绑定+embed_html）/ `tapd_download_attachment`（/attachments/down 签名 URL + sha1 落盘）/ `tapd_attach_external_file`；评论与描述内嵌文件（data 五件套锚点）（TAPD 1546）
- **图片闭环**：`tapd_upload_image` + `tapd_md_to_html --upload-images` 本地图自动上传（/tfl/ 读写双向）（TAPD 1547）
- **@ 提及与保真管道**：`@昵称` md 语法 ↔ at-who 角标（服务端通知实证）、`[📎 name](attach:ws/id)` 附件引用、写工具 `raw_html` 直发旁路（TAPD 1548）
- **GitHub 自动化体系**：CI 场景路由（core/cli/mcp/meta 路径触发）、CD 三包 Trusted Publishing（OIDC 免令牌 + prerelease dist-tag 防护）、labeler/triage/stale/dependabot

### Changed

- **仓库形态**：瘦身为 mcp 单包源码仓并并入 [tapd-node](https://github.com/xihe-lab/tapd-node) 父仓聚合体系——core/cli 独立成仓以 submodule 挂载，构建/测试/发布统一在父仓流水线；本仓移除 monorepo 工具链与 CI/CD 配置（TAPD 1537 收口）

### Fixed

- pipeline `unwrap` 模板级解包 TAPD 包裹形态（{Story:{...}} 拍平，真机 L2 冒烟发现）
- 显式 `--dry-run` 豁免写闸门（预览即结果 exit 0）
- risk-scan 两路改 opt-in 门控（tcase_result/time_relative 需实体级参数）
- 1.x 附件下载 OAuth 403 回流修复（/attachments/documents_down → /attachments/down，另见 v1.4.4）

## [2.0.0-rc.1] - 2026-09-04

### Fixed

- 移植 1.4.3（feature/1.x）长 ID 精度丢失修复（TAPD 1410）：
  - 全部 260 处长 ID 参数（`id`/`story_id`/`bug_id`/`iteration_id` 等，含 optional 字段）描述追加「必须以字符串（带引号）传递」引导，从源头避免 LLM 按直觉生成 JSON 数值
  - `ToolRegistry` 注册期统一为字符串型 ID 参数包装 `z.preprocess` 防御层（MCP 与 CLI 双入口共用）：安全整数范围内的数值自动转字符串救回；超出安全范围的数值返回明确错误「请以字符串（带引号）重传」，optional/nullable 包裹形态均覆盖
  - 全量 210 工具 schema 校验：`type:"string"` 输出与 required 语义零变化，`workspace_id` 等数值型短 ID 参数行为不变

## [1.4.4] - 2026-09-11

### Fixed

- `tapd_get_attachment_download_url` 改走 `/attachments/down`——修复 OAuth 凭证下 403（原 `/attachments/documents_down` 端点需额外授权）

## [1.4.3] - 2026-09-04

### Fixed

- **长 ID 精度丢失修复（TAPD 1410）**：长 ID 参数描述追加「以字符串传递」引导 + 服务端统一预处理防御层（安全整数范围内数值自动转字符串；超范围返回明确错误），防御层覆盖 optional/nullable 包裹形态

## [1.4.1] - 2026-05-19

### Documentation

- README 更新工具数量与 `@latest` 版本号

> 1.4.2 仅含 ESLint/TypeScript 修复，发布未上架（npm 版本序列 1.4.1 → 1.4.3）

## [1.4.0] - 2026-05-19

### Added

- `tapd_create_story` 新增 `workitem_type_id` 参数，支持通过 Story API 创建 TASK 类型工作项（适合仅有 `stories::create` 权限而无 `tasks::create` 权限的场景）
- `TapdClient` 新增 `getDefaultStoryWorkitemTypeId()` 和 `getDefaultTaskWorkitemTypeId()` 静态方法，支持从环境变量读取默认 workitem_type_id
- `workitem_type_id` 自动获取逻辑：未提供时依次从用户参数 → 环境变量 → API 查询 `/workitem_types` 获取

### Environment Variables

- `TAPD_DEFAULT_STORY_WORKITEM_TYPE_ID` - 默认 STORY 工作项类型 ID（可选）
- `TAPD_DEFAULT_TASK_WORKITEM_TYPE_ID` - 默认 TASK 工作项类型 ID（可选）

## [1.3.0] - 2026-04-27

### Added

- `tapd_get_workflow_step_map` - 获取需求类别工作流节点信息 (新增 API 端点)

### Fixed

基于官方 TAPD API 文档，修正了以下 API 端点定义：

- **Workflow API**:
  - `tapd_get_workflow_status_map`: 添加必填参数 `system` (取值 'bug' 或 'story')
  - `tapd_get_workflow_status_map`: 参数 `workitem_type_id` 改为可选 (获取需求状态时必传)
- **Wiki API**:
  - `tapd_get_wiki_followers_count`: 端点路径修正 `/tapd_wikis/followers_count` → `/tapd_wikis_followers/count`
- **User API**:
  - `tapd_get_personal_setting`: 端点路径修正 `/users/personal_setting` → `/users/get_personal_setting`
  - `tapd_get_personal_setting`: 添加必填参数 `nick` (用户唯一标识)
  - `tapd_get_roles`: 端点路径修正 `/users/roles` → `/roles`
- **Workspace API**:
  - `tapd_get_workspace_users`: 端点路径修正 `/workspaces/get_workspace_users` → `/users`
  - `tapd_get_workspace_users`: 添加可选参数 `fields` (需要查的字段值)
- **Settings API**:
  - `tapd_get_modules`: 端点路径修正 `/settings/modules` → `/modules`
  - `tapd_get_modules`: 补充完整参数定义 (id, name, description, owner, created, limit, page, order, fields)
  - `tapd_get_versions`: 端点路径修正 `/settings/versions` → `/versions`
  - `tapd_get_versions`: 补充完整参数定义 (id, owner, creator, name, created, status, limit, page, fields)
  - `tapd_get_features`: 端点路径修正 `/settings/features` → `/features`
  - `tapd_get_features`: 补充完整参数定义 (id, name, description, owner, created, limit, page, order, fields)

### Documentation

- 同步更新 Postman Collection (Basic Auth 和 Bearer Token 版本)
- 同步更新 TAPD Wiki 文档 (ID: 1139814312001000025)

## [1.1.1] - 2026-04-24

### Fixed

- **Wiki API endpoint**: Changed GET Wiki endpoint from `/wikis` to `/tapd_wikis` to match TAPD API documentation and be consistent with POST endpoint

## [1.1.0] - 2026-04-23

### Added

- **Mini workspace tools** for TAPD 轻协作功能:
  - `tapd_mini_get_items` - 获取轻协作工作项列表
  - `tapd_mini_get_item_count` - 获取工作项数量
  - `tapd_mini_create_item` - 创建新工作项
  - `tapd_mini_update_item` - 更新工作项
  - `tapd_mini_get_comments` - 获取工作项评论
  - `tapd_mini_get_comment_count` - 获取评论数量
  - `tapd_mini_create_comment` - 创建评论
  - `tapd_mini_get_changes` - 获取工作项变更历史
  - `tapd_mini_get_categories` - 获取工作项分类
  - `tapd_mini_get_attachments` - 获取附件列表
  - `tapd_mini_get_attachment_download_url` - 获取附件下载链接
  - `tapd_mini_get_workspace_info` - 获取轻协作空间信息
  - `tapd_mini_get_workspace_users` - 获取空间成员列表
  - `tapd_mini_get_user_projects` - 获取用户参与的轻协作项目
- `tapd_create_test_plan` - 创建测试计划
- `tapd_get_test_plan_count` - 获取测试计划数量

### Changed

- Improved CI/CD pipeline with releases branch trigger workflow
- Version management now manual in package.json instead of auto-bump
- Server version updated to match package.json version

### Fixed

- Use nullish coalescing operator (`??=`) in getTapdClient function for better code style

## [1.0.6] - 2026-04-22

### Fixed

- Various CI/CD improvements and bug fixes

## [1.0.4] - 2026-04-22

### Fixed

- **ID precision loss**: Changed all ID parameter schemas from `z.number()` to `z.string()` to prevent JavaScript precision loss for large TAPD IDs (> MAX_SAFE_INTEGER)
  - Affected fields: `story_id`, `iteration_id`, `parent_id`, `ancestor_id`, `children_id`, `category_id`, `release_id`, `template_id`, `workitem_type_id`, `plan_app_id`
- **Creator default value**: Added default value for creator/reporter fields to use `TAPD_NICK_NAME` environment variable instead of token identifier (`tapd_my_token`)
  - `tapd_create_task`: Added `creator` default value
  - `tapd_create_story`: Added `creator` field and default value
  - `tapd_create_bug`: Added `reporter` default value
- **Rich text rendering**: Added newline escape handling in POST request body serialization for proper TAPD rich text format

### Added

- `tapd_batch_update_tasks`: New tool for batch updating multiple tasks (supports updating `story_id`)

## [1.0.1] - 2026-04-21

早期预发布版本（CHANGELOG 自 1.0.3 起开始记录）。

## [1.0.0] - 2026-04-21

首个 npm 发布（预发布形态，功能基线见 1.0.3 条目）。

## [1.0.3] - 2026-04-21

### Added

- Initial MCP server implementation with core TAPD API tools:
  - Stories: `tapd_get_stories`, `tapd_create_story`, `tapd_update_story`, `tapd_get_story_count`
  - Tasks: `tapd_get_tasks`, `tapd_create_task`, `tapd_update_task`, `tapd_get_task_count`
  - Bugs: `tapd_get_bugs`, `tapd_create_bug`, `tapd_update_bug`, `tapd_get_bug_count`
  - Iterations: `tapd_get_iterations`, `tapd_create_iteration`, `tapd_update_iteration`, `tapd_get_iteration_count`
  - Comments: `tapd_get_comments`, `tapd_create_comment`
  - Timesheets: `tapd_get_timesheets`, `tapd_create_timesheet`, `tapd_get_timesheet_count`
  - Test cases: `tapd_get_test_cases`
  - Test plans: `tapd_get_test_plans`
  - Wiki: `tapd_get_wikis`
  - Releases: `tapd_get_releases`
  - Workflows: `tapd_get_workflows`, `tapd_get_workflow_status_map`
  - Settings: `tapd_get_workspace_info`, `tapd_get_workspace_users`, `tapd_get_modules`, `tapd_get_features`, `tapd_get_versions`, `tapd_get_roles`, `tapd_get_personal_setting`

### Documentation

- Added README.md with installation and usage instructions
- Added CONTRIBUTING.md with development guidelines
- Added PR template for GitHub