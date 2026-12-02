# AI 对话构建必录项（模式/名称/编号/类型/描述/标签）_交付报告

日期：2026-11-21
范围：AgentFlow 构建模块 · AI 对话模式的必录项表单与 2.0 标签接入
需求来源（用户原话，对照真实 AgentFlow 2.0「创建工作流」弹窗截图）：

> AI构建先填写必录项：模式：Chatbot /Workflow/Sub Agent 三先这一；名称：材料脱敏；编号：test03_pxl_1；类型：共享/私有；描述：Agent自动构建，适用公检法卷宗材料脱敏 （可等定义后AI生成）；标签：通用任务。以上要参考图。然后中再录入对话，定义需求

## 一、真实环境实测：标签接口契约（不臆造接口）

- 从真实 2.0 前端 bundle（`/assets/index-BL0uvwQa.js`，2.8MB）逆向提取**标签 4 接口 + 8 色枚举 + 创建工作流 payload**：
  - **`GET /api/tags`**：返回标签数组 `{id, name, color}`；color 为 8 色枚举 `blue/green/red/yellow/purple/pink/orange/cyan`（对应真实十六进制色值）；
  - **`POST /api/tags`** body `{name, color}`（同名复用已有标签）；
  - **`PUT /api/tags/{id}` / `DELETE /api/tags/{id}`**（维护契约）；
  - **`PUT /api/tags/workflow/{workflowId}`** body `{tagIds: [...]}`：把工作流与标签绑定；
  - **`POST /api/workflows`** 创建 payload 完整字段：`{name, workflowCode, description(≤200), icon, iconFileId, category, folderId, tagIds, visibility}`；`visibility` 1=共享、0=私有。
- 以上均已在 `server/src/constants.ts` 集中更新并标注「bundle 逆向实测」来源与日期，未臆造任何接口。

## 二、AI 对话先填必录项（参考真实「创建工作流」弹窗）

AI 对话任务**先弹出必录项表单**，保存后才进入对话定义需求。表单与真实 2.0 弹窗布局对齐：

- **模式（必选，三选一卡片）**：Chatbot（对话式应用）/ WorkFlow（按编码被外部系统调用）/ Sub Agent（供其他智能体调用）→ 映射 2.0 category 2/1/3；
- **名称（必选）**、**编号（必选）**：英文下划线开头（如 `test03_pxl_1`），提示「跨环境稳定的对外唯一标识，外部系统可用它替代工作流 ID 调用」；
- **类型（必选，两卡片）**：私有（锁图标，仅自己可编辑和查看）/ 共享（地球图标，他人只读查看）→ `visibility` 0/1；
- **描述（可选 · 可等定义后 AI 生成）**：textarea ≤200 字实时计数 + 「AI 生成」按钮（调用所选模型生成，无模型时规则兜底）；
- **分组（可选）**：来自 2.0 真实文件夹树（按 工作流/Chatbot/子代理 optgroup 分组，随模式联动过滤）；
- **标签（可选，chips 多选）**：来自 2.0 真实标签（8 色圆点），支持「+ 新建标签」行内创建（≤20 字 + 8 色选择，Enter 快捷）；
- 底部提示「必录项同步到三步向导 → 定义需求；发布时写入 2.0（模式/类型/标签/分组）」。

**保存机制**：`PUT /api/build/tasks/:id` 带 `intro: true`，任务级字段与结构化需求 requirement **同步合并**（发布链路以 requirement 为权威来源），状态由草稿推进为「需求已确认」。未填编号的 chat 任务进入时自动弹出；保存后可随时点「必录项」回改。

## 三、发布链路：标签/类型/描述随工作流落 2.0

- `POST /api/workflows` 创建时即带 `tagIds` + `visibility` + `description`（与真实弹窗同构）；
- 创建/更新后调用 `PUT /api/tags/workflow/{id}` 绑定标签，**失败仅告警不阻断**发布（与文件夹归入策略一致）；
- 对话模板「标签：通用任务」行按**名称匹配** 2.0 标签 id 后落盘；不存在的标签提示到必录项新建（不臆造标签 id）；
- DSL 导出/导入闭环补全：`exportDslPayload` 带 `tags`，`importDslPayload` 还原 `requirement.tags`（导入任务级与需求级同步），异网迁移不丢标签。

## 四、AI 对话界面衔接

- 快照条新增**共享/私有 chip** 与**标签 chips**（色点，来自 2.0 真实标签），与名称/编码/模式 chip 同排展示；
- 帮助引导首条更新为「基本信息在必录项里填写：模式、名称、英文编号、类型（共享/私有）、标签；描述可稍后点 AI 生成」。

## 五、接口与文件清单

| 文件 | 变更 |
| --- | --- |
| `server/src/constants.ts` | 新增 2.0 标签契约块（list/create/update/delete/setWorkflowTags）+ 创建工作流 payload 字段注释（标注 bundle 逆向来源） |
| `server/src/api20.ts` | 新增 `Tag20` 类型、`listTags20()`（容错 404→[]）、`createTag20()`、`setWorkflowTags()`；`createWorkflow` payload 支持 `tagIds` |
| `server/src/mock/mockSystem.ts` | Mock 预置 8 真实标签（8 色）；`GET/POST /api/tags`、`PUT /api/tags/workflow/{id}`；创建工作流记录 tagIds；详情读回 tagIds |
| `server/src/types.ts` / `db.ts` | `BuildRequirement.tags` / `BuildTask.tags` 落库（`tags TEXT DEFAULT '[]'` + 迁移） |
| `server/src/routes.ts` | `PUT /build/tasks/:id` 支持 `tags` 与 `intro:true` 必录项合并；新增 BFF `GET /build/tags`、`POST /build/tags`、`POST /build/tasks/:id/describe`（AI 生成描述）；导出/导入 DSL 带 tags |
| `server/src/build.ts` | `emptyRequirement` 加 tags；`exportDslPayload`/`importDslPayload` tags 往返保留 |
| `server/src/buildExecutor.ts` | 发布链路创建带 tagIds，发布后 `setWorkflowTags`（非阻断） |
| `server/src/buildChat.ts` | 模板「标签：…」解析为 `tagNames`（客户端按名称匹配 2.0 标签 id） |
| `client/src/api.ts` | `BuildRequirement/BuildTask.tags`、`BuildTag` 类型、`ChatPatch.tagNames/visibility` |
| `client/src/pages/BuildPage.tsx` | `ChatIntroForm` 必录项表单（模式 3 卡/名称/编号/类型 2 卡/描述+AI 生成/分组/标签 chips+新建标签）；ChatTab 入口判断与「必录项」按钮；快照条 共享/私有+标签 chips；applyPatch 标签名→id 匹配 |
| `client/src/styles-build.css` / `styles-theme.css` | 必录项表单/模式卡/类型卡/标签 chips/新建标签行/快照条标签样式 + 深色主题全覆盖 |
| `scripts/chat-intro-demo.mjs`（新增） | Phase 4 专项 E2E（24 项） |
| `server/tests/mockTags.test.ts`（新增） | Mock 标签接口单测（4 项） |

## 六、验证结果

- **单测**：91/91 全绿（9 个测试文件；新增 mockTags 4 项、buildChat 3 项，build DSL 往返新增 tags/visibility 断言）。
- **E2E**：新增 chat-intro-demo **24/24**；回归 folders-demo 17/17、llm-chat-demo 45/45、build-demo 39/39、demo 53/53，全部通过。
  - 专项覆盖：标签列表 8 预置 + 新建去重；chat 任务编号为空；`intro:true` 任务级 + requirement 同步合并（编号/标签/类型/分组）、状态→confirmed；AI 生成描述 ≤200 字；对话定义需求 → 生成 5 节点 → 发布读回 **v1 → 再发布 v2 递增**；导出 DSL 含 tags/visibility → 导入还原（任务级 + 需求级）。
- **构建**：服务端 tsc + vite 构建通过；客户端 tsc 无错误。
- **截图核验**（浅/深主题各一套，`data/shots/`）：
  - `p4-intro-light.png` / `p4-intro-dark.png`：必录项表单（模式 3 卡选中态、名称/编号、私有/共享卡、描述计数 + AI 生成、分组）；
  - `p4-intro-tags-light.png` / `p4-intro-tags-dark.png`：标签 chips（8 预置色点）+「+ 新建标签」行内创建（8 色选择 + 创建）+ 底部操作按钮；
  - `p4-chat-light.png` / `p4-chat-dark.png`：保存必录项后的 AI 对话页——快照条含 名称/编号/Chatbot/共享 chips 与「通用任务」「检察院」彩色标签 chips。

## 七、说明与待现场确认

- 标签接口与 8 色枚举均为真实 bundle 逆向实测；`PUT /api/tags/{id}` / `DELETE /api/tags/{id}` 暂未接入 UI（当前只需列表 + 新建 + 绑定），契约已留待后续维护功能使用。
- 必录项描述支持「可等定义后 AI 生成」：现场接入真实模型后 `/describe` 走所选模型；未配置模型时规则兜底不阻断保存。
- 正式环境严禁 `WMC_MOCK=1`；密码/密钥继续 AES-256-GCM 落盘，全程未输出任何明文凭据。
