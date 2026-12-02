# AgentFlow 构建模块 · 产品与重构文档

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.0 |
| 更新日期 | 2026-11-22 |
| 适用代码 | `workflow-migration-console` 当前主线（`server/src/build*.ts`、`client/src/pages/BuildPage.tsx`） |
| 文档目的 | 说明产品形态、业务流程、核心算法、数据与接口契约；支持在其他机器/其他 2.0 环境完整重构 |
| 读者 | 产品、实施/FDE、后端、前端、测试 |
| 代码基线 | 18 个测试文件、172 项测试全通过；四个场景蓝图均可生成 0 阻断错误 DSL |

> 本文不包含任何账号口令、token、apiKey。现场地址与依赖 ID 只作为示例，换环境后必须重新核对。

---

## 1. 产品定位

### 1.1 要解决的问题

检察机关/政法单位的智能体从 1.0 迁移到 2.0 后，业务人员仍难以直接使用 2.0 画布搭建可运行的工作流：

- 节点类型多、句柄规则细，人工连线容易产生“能保存、不能跑”的图；
- OCR、文书模板、人工确认、大模型提示词等依赖分散，换环境后容易漏绑；
- 直接让大模型生成 DSL 不稳定，容易出现结构残缺、变量引用错误、格式不符合平台契约；
- 发布缺少幂等控制，重试会产生重复工作流或编码冲突；
- “发布成功”不等于“能跑通”，缺少带断言的端到端验证。

### 1.2 产品目标

把“业务语言 → 可运行工作流 → 可验证交付”固化成一条确定性流水线：

1. 业务人员用自然语言或结构化表单描述需求；
2. 系统生成可读计划（IR/op）与完整节点图；
3. 发布前执行平台契约校验与确定性自动修复；
4. 一键写入 2.0 草稿并发布，重复操作不产生重复工作流；
5. 发起真实调试，人工节点自动续跑，按输出字段做断言；
6. 验证通过后交付，并保留版本历史、导出/导入能力。

### 1.3 目标用户

| 角色 | 主要诉求 |
| --- | --- |
| 业务专家（检察官/书记员） | 用业务语言说清楚要做什么，不关心节点和连线 |
| FDE/实施工程师 | 快速产出可运行流程，能审图、改需求、定位校验问题 |
| 平台管理员 | 管理 2.0 地址、账号、模型、标签、文件夹、文书模板 |
| 测试/验收人员 | 有可重复的验证用例、断言、日志和交付报告 |

### 1.4 产品原则（重构时必须保留）

1. **确定性编译优先**：LLM 只负责“需求抽取/对话补丁”，节点图、脚本、提示词由确定性蓝图或模板编译器产出；LLM 不直接生成最终 DSL。
2. **场景蓝图优先**：命中经过现场验收的场景时，直接使用固化蓝图（含脚本、法律条文、OCR 绑定），避免简化线性图。
3. **校验前置**：阻断错误不允许发布；可修复项由确定性修复器处理，最多 3 轮。
4. **不覆盖他人成果**：编码冲突自动换 `_2/_3…`；只有带本任务归属标记的工作流才允许复用更新。
5. **验证才算交付**：发布后必须真实调试跑通并满足断言，才允许点击“交付”。
6. **依赖可替换**：OCR 子流程、文书模板、模型、标签、文件夹均按环境配置，不写死在业务逻辑里。
7. **密钥不落明文、不回显**：设置密码加密落盘；列表只显示掩码；日志与对话不回显 token/apiKey。

### 1.5 非目标

- 不做 2.0 平台的替代画布，不追求任意复杂图的所见即所得编辑；
- 不做 2.0 工作流删除（删除不可逆，必须走迁移模块的勾选流程）；
- 不做提示词版本回滚/批量替换（属于“提示词工场”模块）；
- 不承诺“任意自然语言一次生成任意流程”；未命中场景时走通用线性编译器，复杂流程建议配置场景蓝图。

---

## 2. 核心概念

| 概念 | 说明 | 代码位置 |
| --- | --- | --- |
| Requirement（结构化需求） | 业务需求的权威来源：应用类型、名称、编码、输入、步骤、人工交互、输出、模型、标签、场景、验证期望 | `server/src/types.ts` `BuildRequirement` |
| IR | 节点图中间表示，含节点 `id/type/name/position/data` 与边 | `server/src/build.ts` `generateIr` |
| Plan（op 序列） | 给用户审阅的可读计划：每个节点的类型、操作、输入/输出、预警 | `derivePlan` |
| DSL | 2.0 画布可直接保存的节点/边 JSON | `buildDsl` |
| Scenario（场景蓝图） | 经过现场验收的完整模板，按结构指纹识别 | `server/src/buildScenarios*.ts` |
| Check（校验项） | 平台契约与运行风险的静态检查，分 error/warn | `validateBuild` |
| Repair（自动修复） | 对已知校验项做确定性修复，最多 3 轮 | `buildRepair.ts` |
| Baseline（基线） | 平台导入或上次成功发布的 DSL；未改动时不做本地强校验 | `build_tasks.baseline_dsl` |
| Ownership marker | 写入 2.0 工作流描述的 `[wmc-task:<本地任务id>]`，用于识别本任务创建的工作流 | `buildExecutor.ts` |

### 2.1 分层架构

```text
┌─────────────────────────────────────────────────────────────┐
│ 前端 BuildPage（任务 / 向导 / AI 对话 / 构建规范）           │
│  - 需求表单、对话、节点图、校验面板、发布/验证日志、版本历史 │
└───────────────▲───────────────────────────────▲─────────────┘
                │ REST /api/build/*             │ SSE /api/events
┌───────────────┴───────────────────────────────┴─────────────┐
│ BFF：routes.ts（参数校验、任务持久化、事件、发布编排）       │
├─────────────────────────────────────────────────────────────┤
│ 纯函数引擎（可单测）                                         │
│  buildChat → Requirement → generateIr → buildDsl             │
│  → normalizeChatbotStartInputs → validateBuild → repairLoop  │
│  buildVerify（用例/断言）  buildReleaseNotes（发布说明）     │
├─────────────────────────────────────────────────────────────┤
│ IO 执行器 buildExecutor：2.0 接口链 + debug/resume SSE       │
├─────────────────────────────────────────────────────────────┤
│ SQLite（build_tasks / build_chat_messages / doc_templates）  │
└─────────────────────────────────────────────────────────────┘
```

**关键边界**：`build.ts` / `buildScenarios*.ts` / `buildVerify.ts` / `buildRepair.ts` / `buildReleaseNotes.ts` 为纯函数，不依赖数据库与网络；`buildExecutor.ts` 与 `routes.ts` 才做 IO。重构时保持该边界，测试成本最低。

---

## 3. 产品形态与信息架构

### 3.1 入口

- 前端路由：`#/build`
- 深链：`#/build?task=<任务id>`（打开指定任务）
- 页面顶部四个页签：**任务**、**三步向导**、**AI 对话**、**构建规范**

### 3.2 任务来源

| source | 入口 | 行为 |
| --- | --- | --- |
| `form` | 三步向导新建 | 表单驱动：定义需求 → 审图发布 → 验证交付 |
| `chat` | AI 对话新建 | 左侧对话抽取/修改需求，右侧实时审图、发布、验证 |
| `import` | 上传 `.json` / `.wmc-dsl.json` | 本地建任务，保留原 DSL 为基线；按结构指纹恢复场景/名称/编码 |
| `platform` | “查找平台工作流”导入 | 读取 2.0 当前 DSL 作为迭代基线，发布写回同一工作流形成新版本 |

### 3.3 任务列表

- 按应用类别筛选：全部 / WorkFlow / Chatbot / SubAgent；
- 按 2.0 文件夹筛选；
- 显示状态、编码、2.0 版本号、更新时间、来源；
- 行内操作：打开、导出 DSL、发布（快捷）、删除本地任务；
- 顶部操作：新建任务、导入 DSL、查找平台工作流。

### 3.4 任务详情的工作区

| 页签 | 内容 |
| --- | --- |
| 概览 | 需求摘要、来源、状态、节点/连线数、基线提示、下一步按钮 |
| 审图发布 | 节点图、校验面板（error/warn + 定位）、计划、修复、保存草稿、发布 |
| 验证交付 | 验证按钮、SSE 实时日志、断言明细、交付报告、交付按钮 |
| 版本历史 | 2.0 版本列表、发布说明、自动摘要、版本 DSL 详情 |

### 3.5 新建对话任务前的必录项

AI 对话开始前先确认：

- **模式**：Chatbot / WorkFlow / SubAgent（决定 category 与收尾节点）；
- **名称**：必填；
- **编号（code）**：必填，字母开头，3–64 位，仅字母/数字/下划线/连字符；
- **描述**：可手填，也可“AI 生成”（≤200 字）；
- **标签**：来自 2.0 `GET /api/tags`，支持“+ 新建标签”；
- **分组**：2.0 文件夹。

保存时以 `intro: true` 合并到 `requirement`，任务状态从 `draft` 进入 `confirmed`。

---

## 4. 端到端流程

```text
新建任务
  │
  ├─ 表单 / 对话 / 导入 DSL / 导入平台工作流
  ▼
结构化需求 requirement（权威来源）
  │  detectScenario 命中？
  ├─ 是 → 场景蓝图 buildScenarioIr（固化脚本/提示词/依赖）
  └─ 否 → 通用编译器 generateIr（线性链 + 条件分支 + 收尾）
  ▼
IR 节点图（position + nodes + edges）
  ▼
buildDsl（补 globalVariables/metadata；Chatbot 开始节点补 query+fileIds）
  ▼
validateBuild（error/warn）
  ├─ 有 error → repairLoop ≤3 轮 → 仍失败则人工处理
  └─ 0 error → 可发布
  ▼
publishBuildTask
  ├─ 创建或复用 2.0 工作流（归属标记/编码冲突处理）
  ├─ 归入文件夹、设置标签（失败不阻断）
  ├─ PUT 草稿（整图覆盖）
  └─ POST 发布（可选）→ 读取版本号
  ▼
runBuildVerify
  ├─ 真实 2.0：POST debug SSE → 人工节点自动 resume → 继续读流
  ├─ 断言：执行成功 / 非空 / 包含 / HTTP 200 / 文书地址可访问
  └─ 生成 Markdown 报告
  ▼
验证通过 → 手动交付 → delivered
  ▼
版本历史 / 导出 DSL / 再次迭代发布新版本
```

### 4.1 定义需求

- 表单可编辑：应用类型、输入字段、业务步骤、人工交互点、输出物、能力标签、验证期望；
- 自然语言解析 `parseRequirementLocal` 是**启发式兜底**，结构化表单才是权威；
- AI 对话补丁（`ChatPatch`）只修改需求字段：名称、描述、输入、步骤、交互、输出、能力、验证期望、模型、标签名、场景；
- 对话命中场景时，场景需求覆盖 LLM/规则给出的简化步骤，回复说明将生成完整节点图。

### 4.2 生成

`POST /api/build/tasks/:id/generate`

- 若 body 传入 `dsl`（审图页手工编辑），以传入节点为准，边缺失则重建；
- 否则执行 `generateIr` → `buildDsl`；
- 再执行 `normalizeChatbotStartInputs`（Chatbot 必须有 `fileIds`）；
- 保存 `ir`、`dsl`、`checks`、`plan`，状态置 `drafted`；
- 返回 `errorCount / warnCount / checks / plan`。

### 4.3 审图与修复

- 节点图为只读可视化（按 position 排布，支持定位校验节点）；
- 校验面板按 error/warn 分组，展示标题、详情、修复建议；
- “自动修复”调用 `POST /tasks/:id/repair`，默认应用结果，状态回 `drafted`；
- 用户可通过对话修改需求并重新生成。

### 4.4 发布

`POST /api/build/tasks/:id/publish`，body：

```json
{ "mode": "publish" | "draft", "publishDescription": "可选，≤200 字" }
```

- `mode=draft`：只写 2.0 草稿，不发布；状态 `drafted`；
- `mode=publish`：写草稿后发布，读取版本号；状态 `published`；
- 发布前对 `normalizeChatbotStartInputs` 后的 DSL 做校验；存在 error 时返回 400；
- **基线例外**：任务 DSL 与 `baselineDsl` 完全一致时跳过本地强校验（平台导入的历史图可能使用平台特有能力，本地规则会误报）；一旦修改则恢复严格校验；
- 自动发布说明：未显式传入时，对比上一版本 DSL 生成 ≤200 字摘要；失败不阻断发布；
- 成功后 `baselineDsl = 当前 DSL`（draft 模式保留原基线）。

### 4.5 验证

`POST /api/build/tasks/:id/verify`

- 必须有 `workflowId` 和 DSL；
- 非 Mock 模式下，`drafted`（仅存草稿）不允许验证，必须先发布；
- 用例生成：场景有代表性样本时只跑 1 个；否则标准/长文本/边界 3 个；
- 断言来源：场景 `verifyExpect` + 需求 `expect`；未配置时自动检查文书地址；
- 成功后状态 `verified`；失败 `failed` 并保留日志；
- 报告写入 `report`，可在“验证交付”页展开。

### 4.6 交付

`POST /api/build/tasks/:id/deliver`：仅 `verified` 可交付，状态置 `delivered`。交付只改本地状态，不写 2.0。

### 4.7 版本、导出、导入

- `GET /tasks/:id/versions`：只读 2.0 版本列表；平台无发布说明时生成只读自动摘要；
- `GET /tasks/:id/versions/:versionId`：版本详情 + DSL + 节点/连线数；
- `GET /tasks/:id/export`：导出 `.wmc-dsl.json`（含名称、编码、类型、分类、可见性、描述、标签、DSL）；
- `POST /api/build/import`：multipart `file`，兼容本平台导出格式与 2.0 原生 DSL；
  - 按节点集合 + 连线签名识别场景，恢复场景名称、编码（如 `material_opt`）、结构化需求；
  - 原 DSL 写入 `baselineDsl`，导入即基线；
  - 仅创建本地任务，不发布、不改 2.0。

### 4.8 状态机

```text
draft ──必录项/需求保存──▶ confirmed ──生成──▶ drafted
                                  ▲              │
                                  │              ├─仅存草稿──▶ drafted
                                  │              └─发布成功──▶ published
                                  │                              │
                                  └──对话/审图修改需求───────────┤
                                                                 ▼
                                                            verified ──交付──▶ delivered
                                                                 │
                                                                 └─验证失败──▶ failed
```

- `failed` 可由重新生成、修复或再次发布恢复；
- 平台导入任务：有已发布版本置 `published`，否则 `confirmed`；
- 删除任务只删本地记录，不删 2.0 工作流。

---

## 5. 场景蓝图

### 5.1 场景清单

| 场景 id | 名称 | 需求步骤 | 节点 | 连线 | 关键依赖/输出 |
| --- | --- | --- | ---: | ---: | --- |
| `legal-doc-desense` | 公检法卷宗材料脱敏 | 10 | 12 | 11 | OCR 子流程、脱敏文书模板；输出脱敏文件 + 小结 |
| `prosecution-review` | 起诉书 AI 质量评查 | 10 | 10 | 9 | OCR、评查报告模板、起诉书原文模板；输出两份 docx |
| `interrogation-outline` | 检察院讯问提纲生成 | 17 | 19 | 18 | OCR、提纲模板；输出提纲 docx + 小结 |
| `material-opt` | 材料文书优化 | 11 | 11 | 10 | OCR、材料文书优化模板；输出优化正文/修改说明/docx |

### 5.2 场景识别

两层识别，互为兜底：

1. **文本识别** `detectScenario`：
   - 脱敏 + 公检法/卷宗/法律文书，或个人信息保护法/法释 → 脱敏；
   - 起诉书 + 评查/制作规范/54 条 → 起诉书评查；
   - 讯问 + 提纲/笔录/供述/审查逮捕/检察院 → 讯问提纲；
   - 材料文书优化/文书优化/公文优化/材料优化/写作优化 → 材料优化；
   - 润色/改写/精简/扩写/纠错 + 文书/公文/材料/通知/报告/稿件/写作 → 材料优化。
2. **DSL 结构指纹** `matchScenarioByDsl`：
   - 节点签名：排序后的 `id:type`；
   - 边签名：排序后的 `source>target@sourceHandle`；
   - 忽略布局、metadata、viewport、`sourceHandle:null` 与省略的差异；
   - 与任一场景模板完全一致即命中，用于导入现场 DSL 时恢复场景。

### 5.3 场景配置与覆盖

`BuildRequirement.scenarioConfig` 可覆盖：

| 字段 | 用途 |
| --- | --- |
| `ocrWorkflowId` / `ocrVersionId` / `ocrVersionNumber` / `ocrWorkflowName` | OCR 子流程绑定 |
| `docTemplateId` | 脱敏等通用文书模板 |
| `reportTemplateId` | 起诉书评查报告模板 |
| `originalTemplateId` | 起诉书原文排版模板 |
| `outlineTemplateId` | 讯问提纲模板 |
| `materialOptTemplateId` | 材料优化输出模板 |

覆盖规则：

- loop 节点优先保留模板内已验证的绑定；只有显式传 `scenarioConfig` 时才替换，避免“材料优化”被脱敏默认的 OCR v8 覆盖（材料优化现场为 v11）；
- LLM 节点在 `req.model` 存在时统一绑定该模型；
- `doc_render` 按场景选择对应模板字段；
- 起诉书评查会把“评查范围”传入 LLM 提示词（full/facts）。

### 5.4 材料文书优化（重点样例）

节点顺序：

```text
start-pm
  → loop-ocr（逐附件 OCR，无附件自动跳过）
  → script-combine（合并附件 OCR 与 query，输出 material/available/preview/source）
  → condition-material（材料是否可用）
       ├─ 是 → human-config（优化意图确认）
       │        → llm-optimize（输出【优化后正文】【修改说明】）
       │        → script-format（解析标记，生成正文/说明/统计）
       │        → reply-summary（会话展示）
       │        → doc-render（按模板渲染 docx）
       │        → reply-done（完成提示）
       └─ 否 → reply-need-material（提示上传或直接录入）
```

人工交互字段：

| label | code | 类型 | 说明 |
| --- | --- | --- | --- |
| 材料预览（前200字） | `preview` | DISPLAY | 引用 `${script-combine.preview}` |
| 优化类型 | `optType` | SELECT（必填） | 润色/改写/精简/扩写/公文规范/纠错 |
| 优化风格 | `optStyle` | SELECT | 庄重规范/简洁明了/详实全面 |
| 补充要求 | `extra` | TEXTAREA | 可选 |

关键契约：

- 开始节点输入：`query`（string）+ `fileIds`（array）；
- LLM 输出用【优化后正文】【修改说明】标记分隔，脚本解析比 JSON 更稳；
- `doc-render` 绑定 `materialOptTemplateId`（现场 `2124039233216884737`）；
- 验证期望：`optimizedBody` 非空、`changeNotes` 非空、`stats` 非空；
- 回归 fixture：`server/tests/fixtures/material-opt-final.dsl.json`，要求系统生成结果与现场最终 DSL 在节点数据/连线上逐项一致。

### 5.5 场景模板维护规则

1. 模板只能来自**现场验收通过**的 DSL，不得手工编造脚本或提示词；
2. 修改模板必须同步更新回归测试，并说明与现场 DSL 的差异（只允许布局/metadata 等非功能差异）；
3. 场景默认 ID 属于环境配置；换环境时统一替换 `SCENARIO_DEFAULTS` 或通过 `scenarioConfig` 覆盖；
4. 新增场景时同时更新：常量、默认依赖、`SCENARIOS`、`detectScenario`、`scenarioTemplate`、`applyOverrides`、`scenarioReply`、fixture 与测试。

---

## 6. 生成、校验与修复引擎

### 6.1 模块职责

| 文件 | 职责 | 是否纯函数 |
| --- | --- | --- |
| `build.ts` | 需求模板、自然语言解析、IR 生成、DSL 生成、校验、计划、导入导出、报告 | 是 |
| `buildScenarios.ts` | 四个场景的定义、识别、需求补丁、覆盖、蓝图注册 | 是 |
| `buildScenariosMaterialOpt.ts` 等 | 现场验收蓝图（节点/边/脚本/提示词） | 是 |
| `buildChat.ts` | 对话补丁解析、规则引擎、LLM 提示词、回复归一化 | 是 |
| `buildRepair.ts` | 按校验项做确定性修复，最多 3 轮 | 是 |
| `buildVerify.ts` | 测试用例、样本输入、断言求值 | 是 |
| `buildReleaseNotes.ts` | 版本 DSL 对比生成发布说明 | 是 |
| `buildExecutor.ts` | 发布链、debug/resume SSE、验证编排 | 否（IO） |
| `buildPlatform.ts` | 2.0 工作流元信息 → 需求；类别/类型映射 | 是 |

### 6.2 通用编译器（未命中场景）

- 入口：`start`；若 WorkFlow/SubAgent 的需求步骤含 `webhook`/`cron`，触发器替代 start；
- 步骤映射：见下表；
- 线性连接；`human`/`parallel` 出边必须 `sourceHandle: source-0`；
- `condition`：IF 边 `source-0` 接下一节点；ELSE 边 `source-1` 接独立收尾克隆，避免多入边；
- Chatbot 收尾：`reply`；若输出物含文件/文书/docx/Word，先加 `doc_render`；
- WorkFlow/SubAgent 收尾：`end`，`end.outputs` 按需求输出物生成；
- 变量引用：从链尾向前找最近可引用节点的 `firstOut`，生成 `${nodeId.field}`；
- 校验会拒绝环、多入边（aggregate 除外）、非终止节点无出边、悬空边等。

### 6.3 步骤类型映射

| 需求 kind | 2.0 节点 | 说明 |
| --- | --- | --- |
| `analyze` | `llm` | 大模型分析 |
| `judge` | `condition` | 条件判断 |
| `manual` | `human` | 人工交互 |
| `script` | `script` | 脚本处理 |
| `api` | `api` | 接口调用 |
| `loop` | `loop` | 循环/子流程 |
| `subflow` | `sub_workflow` | 子流程调用 |
| `parallel` | `parallel` | 并行分支 |
| `aggregate` | `aggregate` | 聚合 |
| `intent` | `intent` | 意图分类 |
| `react` | `react` | ReAct |
| `webhook` / `cron` | `webhook` / `cron` | 触发器入口 |
| `reply` | `reply` | 回复输出 |
| `render` | `doc_render` | 文书渲染 |

### 6.4 DSL 契约

必须满足的平台/引擎约定：

1. **Chatbot 开始节点必须含 `fileIds`（array）**，否则保存草稿返回 code=400；系统在生成、发布、修复三处统一补齐 `query` + `fileIds`。
2. **人工/条件/并行出边必须显式 `sourceHandle`**：人工 `source-0`；条件/并行 `source-0/1/2`；否则续跑会停住。
3. **条件末条分支规则为空数组**，作为 ELSE 兜底。
4. **引擎不支持多入边**；每个条件分支独立收尾。
5. **WorkFlow/SubAgent 必须有 `end`**；Chatbot 不允许 `end`，用 `reply`/`doc_render` 收尾。
6. **触发器不能有入边**，且 Chatbot 面板不提供 webhook/cron。
7. **loop 建议 `trackLatest:true`**，避免版本 ID 过期。
8. **doc_render 必须绑定模板**；输出文件名不支持 `${…}` 变量。
9. **LLM 输出建议行分隔/标记格式**；`responseFormat` 不保证 JSON 合法；`max_tokens` 建议 ≥8192。
10. **变量引用必须严格 `${nodeId.field}`**；循环内置变量 `${loopNodeId.loop.item/index}` 例外。
11. **SELECT 选项必须是 `[{label,value}]` 对象数组**。
12. **脚本 `return` 必须是内联对象字面量**，且与 `outputParams` 键一致。

### 6.5 校验项

阻断错误（error）：

| id | 触发条件 | 处理 |
| --- | --- | --- |
| `END_IN_CHATBOT` | Chatbot 出现 end | 改 reply 或删除 |
| `CHATBOT_FILEIDS_MISSING` | 开始节点无 fileIds | 自动补齐 |
| `CODE_INVALID` | 编码不合规 | 按名称生成或人工改 |
| `SCRIPT_RETURN_NOT_INLINE` | 脚本 return 非内联对象 | 改为 `return {…}` |
| `SCRIPT_OUTPUT_MISMATCH` | outputParams 与 return 键不一致 | 补齐/修正键 |
| `HANDLE_MISSING` | 人工/条件/并行出边缺 sourceHandle | 自动补 |
| `OPTIONS_INVALID` | SELECT 选项不是对象数组 | 规范化 |
| `VAR_UNDEFINED:<ref>` | 变量引用找不到定义 | 修引用 |
| `COND_NO_ELSE` | 条件末条规则非空 | 追加空规则分支 |
| `MULTI_IN_EDGE` | 非 aggregate 节点多入边 | 断边/独立收尾 |
| `END_MISSING` | WorkFlow/SubAgent 无 end | 补 end |
| `TRIGGER_IN_EDGE` | 触发器有入边 | 删入边 |
| `EDGE_ENDPOINT` | 边指向不存在节点 | 删悬空边 |
| `EDGE_CYCLE` | 图有环 | 断回边，循环用 loop |
| `NO_OUT_EDGE` | 非终止节点无出边 | 连接或补收尾 |

提醒（warn，不阻断发布）：

| id | 含义 |
| --- | --- |
| `ENTRY_DUP` | start 与触发器并存 |
| `TRIGGER_IN_CHATBOT` | Chatbot 使用了触发器 |
| `CHAT_ONLY_IN_WORKFLOW` | WorkFlow 使用 reply/doc_render/human 等对话节点 |
| `PARALLEL_BRANCHES` | 并行分支不足 |
| `LLM_JSON_RISK` | LLM 要求 JSON 输出，存在解析风险 |
| `MAX_TOKENS` | max_tokens 偏小 |
| `LLM_MODEL_DEFAULT` | 未绑定 2.0 模型配置 |
| `FILENAME_VAR` | 输出文件名含变量 |
| `TEMPLATE_UNSET` | doc_render 未绑定模板 |
| `INTENT_UNSET` | 意图分类未定义分支 |
| `LOOP_VERSION` | loop 未开启 trackLatest |
| `SUBFLOW_UNSET` | loop/sub_workflow 未绑定子流程 |
| `API_UNCONFIGURED` | api 节点未绑定配置 |
| `TEMPLATE_FIELDS` | 模板占位符未完全映射（仅本地登记了占位符时） |

### 6.6 自动修复

`repairLoop(req, dsl, maxRounds=3)`：每轮重新校验，执行可确定性修复的项，返回每轮动作与 before/after。

已覆盖：`CODE_INVALID`、`EDGE_ENDPOINT`、`CHATBOT_FILEIDS_MISSING`、`END_IN_CHATBOT`、`ENTRY_DUP`、`TRIGGER_IN_EDGE`、`MULTI_IN_EDGE`、`HANDLE_MISSING`、`OPTIONS_INVALID`、`COND_NO_ELSE`、`NO_OUT_EDGE`、`END_MISSING`、`LLM_MODEL_DEFAULT`、`MAX_TOKENS`、`FILENAME_VAR`、`TEMPLATE_FIELDS`、`INTENT_UNSET`、`LOOP_VERSION`、`SCRIPT_RETURN_NOT_INLINE`、`SCRIPT_OUTPUT_MISMATCH`。

不可自动修复：`EDGE_CYCLE`、复杂 `VAR_UNDEFINED`、业务语义错误，交人工处理。

### 6.7 计划（Plan）

`derivePlan` 生成 op 序列，字段：`nodeId/type/title/op/input/output`，来源标记 `template`（通用编译）或 `scenario`（场景蓝图），并把校验预警附在计划上，供发布前审阅。

---

## 7. AI 对话构建

### 7.1 模型选择

`POST /api/build/chat` 选择顺序：

1. 请求 `modelId`；
2. 系统设置 `llmDefaultId`（“模型节点”页可设默认）；
3. 模型列表第一个启用项；
4. 均不可用 → 规则引擎，`modelError` 返回原因。

本轮补丁中若提到模型名称，且与某个模型配置同名，则绑定该模型。

### 7.2 提示策略

- 系统提示固定：只输出严格 JSON，不要 Markdown；
- JSON 结构：`{reply, patch:{name,description,inputs,steps,outputs,capabilities,expect},clarifications}`；
- 历史只保留最近 2 轮、每条 200 字；当前用户消息单独最多 600 字并放在最后，避免截断；
- 只填用户明确提到的字段；修改数组必须给完整新数组；缺关键信息才提问；
- 明确说明“文书排版属于 DOCX 模板，本对话不能直接修改”，避免模型虚报已完成；
- 推理型模型预算不足会截断 JSON：先 2048，失败再 4096；两次都失败才回退规则引擎。

### 7.3 场景覆盖与持久化

- 只看**本轮最后一条用户消息**是否命中场景；
- 命中后用场景需求覆盖 LLM/规则的简化步骤，回复改为场景说明，清空澄清问题；
- 持久化只存最后一条用户消息与本轮助手回复；历史由客户端带回，服务端不重复存；
- `GET /tasks/:id/chat` 恢复历史；`DELETE` 清空历史但不影响需求与节点图。

### 7.4 需求描述优化

`POST /api/build/optimize-nl`：调用所选/默认模型，把一句话需求改写得更清晰、结构化；不虚构业务细节；失败返回 502，不静默落盘。

---

## 8. 发布与 2.0 集成

### 8.1 依赖的 2.0 接口

| 用途 | 方法/路径 | 备注 |
| --- | --- | --- |
| 登录 | `POST /api/auth/login` | 返回 `data.token`，使用 `Authorization: Bearer` |
| 创建工作流 | `POST /api/workflows` | body 含 `name/workflowCode/description/category/folderId/visibility/tagIds` |
| 工作流列表 | `GET /api/workflows` | 用于编码预检；`pageSize=500` |
| 工作流详情 | `GET /api/workflows/{id}` | 平台迭代导入读取 DSL |
| 保存草稿 | `PUT /api/workflows/{id}/draft` | 整图覆盖 |
| 发布 | `POST /api/workflows/{id}/publish` | 可带 `publishDescription`（≤200 字） |
| 版本列表 | `GET /api/workflows/{id}/versions` | 读取当前版本号 |
| 版本详情 | `GET /api/workflows/{id}/versions/{versionId}` | 含 `dslContent` |
| 归入文件夹 | `PUT /api/workflows/{id}/folder` | 失败仅告警 |
| 设置标签 | `PUT /api/tags/workflow/{id}` | body `{tagIds}`，失败仅告警 |
| 标签列表/新建 | `GET/POST /api/tags` | 必录项标签 |
| 调试 | `POST /api/workflows/debug` | SSE |
| 人工续跑 | `POST /api/chatbot/conversations/resume` | SSE；body 见验证章节 |
| 模型列表/调用 | `/api/llm-configs`、`/api/llm-configs/{id}/test-connection` | 模型节点与对话构建 |

以上路径集中在 `server/src/constants.ts` 的 `CONTRACTS.v20`，**禁止在业务代码里另写接口路径**。标注“待确认”的接口换现场时要先核对。

### 8.2 发布幂等算法（必须照此实现）

```text
ownerMarker = "[wmc-task:<localTaskId>]"

if task.workflowId 为空:
    index = 拉取 2.0 工作流列表(500)
    owned = index 中 description 含 ownerMarker 的工作流
    if owned: 复用 owned（回写 workflowId）
    else if 编码被其他工作流占用:
        分配 stem_2..stem_99 中第一个空编码
        回写本地 code 与 requirement.code
    创建 workflow:
        body.description = "<业务描述> <ownerMarker>"
        成功后立即回写 workflowId（关键）
        若创建报“已存在/重复”:
            重新拉取索引，能认领则认领
            否则换编码重试一次
else:
    直接更新该 workflowId
```

约束：

- 不允许静默覆盖与本任务无关的工作流；
- 同一个 2.0 工作流不能被两个本地任务关联；
- 编码冲突自动后缀是产品行为，UI 会收到 `onCodeChanged` 事件并更新显示；
- 归属标记写入描述是识别“创建成功但本地回写失败”孤儿工作流的唯一依据。

### 8.3 发布说明

- 显式传入优先；
- 未传入时对比上一版本 DSL：新增/移除/调整节点、连线变化、首个版本概况；
- 生成失败只告警，不阻断；
- 历史版本无发布说明时，列表/详情生成只读自动摘要，不写回 2.0。

---

## 9. 验证

### 9.1 用例生成

`buildTestCases(req)`：

- 场景有 `verifySample`（如材料优化、起诉书评查）→ 只跑 1 个“场景验收用例”，query 使用代表性样本；
- 其他 → 标准 / 长文本 / 边界 3 个用例；
- 数组输入为空数组，数字/布尔按模式取值，文本按字段名识别。

### 9.2 真实 2.0 调试

1. `POST /api/workflows/debug` body `{workflowId, inputs}`，读 SSE；
2. 事件：`workflow_started`、`node_started`、`node_finished`、`workflow_finished`、`doc_render_finished`；
3. 遇到 `human` 节点：取需求中同名交互点字段默认值，`POST /api/chatbot/conversations/resume`：
   ```json
   {
     "workflowRunId": "…",
     "nodeId": "human-config",
     "action": "confirm",
     "formData": { "optType": "润色", "optStyle": "庄重规范", "extra": "测试默认值" },
     "executionMode": "debug",
     "workflowId": "…"
   }
   ```
4. resume 也是 SSE，递归读完剩余节点；
5. 主流程可能提前结束但未收到 `workflow_finished`：最多再发起 8 次 debug 继续观察；
6. 整个 SSE 读取超时 600 秒（复杂评查约 3 分钟）；
7. 收集 outputs，`doc_render_finished.fileUrl` 写入 `docFileUrl`。

### 9.3 断言

- `工作流执行成功`：无 failed 节点且收到 success；
- `输出 key 满足规则`：支持非空 / `>=0` / `包含:xx` / `HTTP 200`；
- `HTTP 200`：GET 文书地址，带 `Range: bytes=0-0`；预签名 URL 不带 Authorization（否则签名不匹配）；
- 无显式期望时，自动探测 `docFileUrl/fileUrl`；
- 结果写入 `verify`（cases/assertions/outputs/durationMs），并生成 Markdown 交付报告。

### 9.4 Mock 模式

`WMC_MOCK=1` 时：

- 发布链走本地仿真，不访问 2.0；
- 验证按节点顺序仿真，补齐脚本输出变量，人工节点自动计数续跑；
- 仅用于开发/自动化测试；**正式环境严禁设置 `WMC_MOCK=1`**。

---

## 10. 数据模型

### 10.1 表结构（逻辑结构；`plan/attempts` 由启动时 `ALTER TABLE` 补齐）

```sql
CREATE TABLE build_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT DEFAULT '',
  app_type TEXT DEFAULT 'chatbot',        -- chatbot / workflow / subagent
  category INTEGER DEFAULT 2,             -- 1 WorkFlow / 2 Chatbot / 3 SubAgent
  folder_id TEXT,                         -- 2.0 文件夹 id
  visibility INTEGER DEFAULT 1,           -- 0 私有 / 1 共享
  description TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',                 -- 2.0 标签 id JSON
  requirement TEXT,                       -- BuildRequirement JSON
  ir TEXT,                                -- { nodes, edges } JSON
  dsl TEXT,                               -- DSL JSON 字符串
  baseline_dsl TEXT,                      -- 导入/上次发布基线
  checks TEXT DEFAULT '[]',               -- BuildCheck[]
  status TEXT NOT NULL DEFAULT 'draft',
  workflow_id TEXT,
  version_id TEXT,
  version_number INTEGER,
  verify_json TEXT,                       -- BuildVerifyRecord
  report TEXT,                            -- Markdown 报告
  source TEXT DEFAULT 'form',             -- form/chat/import/platform
  error TEXT,
  plan TEXT,                              -- BuildPlan（兼容旧库时 ALTER 增加）
  attempts INTEGER DEFAULT 0,             -- 自动修复轮次
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE build_chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  role TEXT NOT NULL,                     -- user / assistant
  content TEXT NOT NULL,
  patch TEXT,                             -- ChatPatch JSON
  clarifications TEXT DEFAULT '[]',
  used_model TEXT,
  engine TEXT DEFAULT 'rules',            -- llm / rules
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE doc_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform_template_id TEXT DEFAULT '',
  placeholders TEXT DEFAULT '[]',
  note TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
```

数据库：`data/wmc.db`（`node:sqlite`）。旧库通过 `ALTER TABLE` 补 `tags/baseline_dsl/plan/attempts`。

### 10.2 关键 JSON 结构

```jsonc
// BuildRequirement（节选）
{
  "appType": "chatbot",
  "name": "材料文书优化",
  "code": "material_opt",
  "description": "",
  "category": 2,
  "folderId": null,
  "visibility": 1,
  "tags": ["2104848852120494082"],
  "model": "2104821940551671809",
  "modelName": "Qwen3.8-27B",
  "inputs": [{ "name": "query", "type": "string", "required": false }],
  "steps": [{ "id": "s1", "title": "用户输入", "kind": "start", "detail": "" }],
  "interactions": [{ "title": "优化意图确认", "fields": [{ "label": "优化类型", "code": "optType", "type": "SELECT", "required": true, "options": [] }] }],
  "outputs": [{ "name": "优化后正文", "description": "" }],
  "capabilities": ["OCR", "人工确认", "文书渲染"],
  "expect": { "optimizedBody": "非空", "changeNotes": "非空" },
  "scenario": "material-opt",
  "scenarioConfig": null
}
```

```jsonc
// BuildCheck
{ "id": "CHATBOT_FILEIDS_MISSING", "level": "error", "nodeId": "start-pm",
  "title": "Chatbot 开始节点缺少 fileIds 参数", "detail": "…", "fix": "…" }
```

```jsonc
// BuildVerifyRecord（节选）
{
  "status": "success",
  "checkedAt": "2026-11-22T…",
  "inputs": { "query": "…", "fileIds": [] },
  "logs": [{ "level": "success", "message": "workflow_finished = success" }],
  "outputs": { "llm-optimize.optimizedBody": "…", "docFileUrl": "http://…" },
  "resumeCount": 1,
  "cases": [{ "name": "场景验收用例（代表性样本）", "status": "success", "assertions": [] }],
  "passedCases": 1,
  "totalCases": 1,
  "durationMs": 18000
}
```

---

## 11. 构建模块 API 清单

统一前缀 `/api/build`；成功响应 `{code:0,data}`，失败 `{code:<非0>,message}`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/templates` | 需求模板、步骤类型、应用类型 |
| GET | `/tasks` | 本地任务列表 |
| POST | `/tasks` | 新建任务（`source`：form/chat/import） |
| GET | `/tasks/:id` | 任务详情 |
| PUT | `/tasks/:id` | 更新基本信息/需求/自然语言；`intro:true` 合并必录项；`chatEdited:true` 回 confirmed |
| DELETE | `/tasks/:id` | 删除本地任务（不动 2.0） |
| GET | `/platform/workflows` | 查询 2.0 工作流（category/name/folderId） |
| POST | `/tasks/from-platform` | 基于 2.0 工作流创建迭代任务 |
| POST | `/chat` | 多轮对话，返回 reply/patch/clarifications/engine/usedModel |
| GET | `/tasks/:id/chat` | 对话历史 |
| DELETE | `/tasks/:id/chat` | 清空历史 |
| POST | `/tasks/:id/plan` | 生成计划预览与校验 |
| POST | `/tasks/:id/repair` | 自动修复（`apply` 默认 true） |
| POST | `/tasks/:id/generate` | 生成 IR/DSL/校验/计划；可传自定义 `dsl` |
| POST | `/tasks/:id/publish` | `mode=draft/publish`；幂等发布 |
| POST | `/tasks/:id/verify` | 真实调试 + 断言 |
| POST | `/tasks/:id/deliver` | 验证通过后交付 |
| GET | `/tasks/:id/versions` | 2.0 版本历史 |
| GET | `/tasks/:id/versions/:versionId` | 版本详情 |
| GET | `/tasks/:id/export` | 导出 `.wmc-dsl.json` |
| POST | `/import` | multipart 上传 DSL 导入 |
| GET | `/tags` | 2.0 标签列表 |
| POST | `/tags` | 新建标签 |
| POST | `/tasks/:id/describe` | AI 生成 ≤200 字描述 |
| POST | `/optimize-nl` | AI 优化需求描述 |
| GET | `/doc-templates` | 本地文书模板列表 |
| POST | `/doc-templates` | 登记模板 id/占位符 |
| DELETE | `/doc-templates/:id` | 删除本地登记 |
| GET | `/api/events` | 全局 SSE；构建事件 channel=`build` |

文件上传通过 `multer` 内存存储，单文件上限 20MB，字段名 `file`。

---

## 12. 前端实现要点

| 区域 | 要点 |
| --- | --- |
| `BuildPage.tsx` | 单页承载任务/向导/对话/帮助；对话工作台右侧实时展示节点图、校验、日志 |
| 节点图 | 只读 SVG/HTML 渲染；按 position 定位；点击校验项可定位节点 |
| 校验面板 | error 红色、warn 黄色；展示 fix 建议；无 DSL 时提示先生成 |
| 日志 | 订阅 `/api/events`，按 `taskId` 过滤 `channel=build`；发布/验证共用 |
| 发布卡片 | 显示阻断错误数、草稿/发布按钮、基线提示；error>0 时禁用发布 |
| 验证卡片 | 显示状态、用例数、耗时、断言明细、报告折叠、交付按钮 |
| 版本历史 | 版本号、发布说明/自动摘要、详情抽屉展示节点/连线与 DSL |
| 导入 | 文件选择或平台工作流选择；导入后打开任务并提示基线 |
| 对话 | 模型选择、快捷建议、补丁摘要、澄清问题、需求变更后提示重新生成 |

视觉约束：深色/浅色主题均需可用；按钮文案使用“调用测试/设为默认/编辑/删除”等业务词；技术 ID 使用等宽小字，不抢占主信息。

---

## 13. 配置、安全与运行

### 13.1 运行参数

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `4780` | 服务端口 |
| `DATA_DIR` | `<cwd>/data` | 数据库与密钥目录 |
| `BASE_PATH` | 空 | 子路径部署，如 `/wmc` |
| `CORS_ORIGIN` | 空 | 跨域白名单，逗号分隔 |
| `FRAME_ANCESTORS` | `*` | iframe 嵌入白名单（CSP） |
| `WMC_MOCK` | 空 | `1` 启用仿真；**正式环境禁止** |

### 13.2 密钥与脱敏

- 设置中的 1.0/2.0 密码使用 AES-256-GCM 加密，密钥文件 `data/.wmc.key`，权限 `0600`；
- 列表/接口只返回掩码；编辑留空表示保持原值；
- `GET /api/llm-configs/{id}/edit` 会返回未掩码 apiKey：**仅服务端直连模型时读取，禁止转发前端、写日志、落盘**；
- 日志、SSE、报表、对话回复统一脱敏 token/password/Authorization/apiKey；
- 备份时必须同时备份 `wmc.db` 与 `.wmc.key`，两者均属机密。

### 13.3 删除与不可逆操作

- 构建任务删除只删本地记录；
- 2.0 工作流删除不可逆，构建模块不调用删除接口；
- 发布只创建新版本，不覆盖历史版本；
- 编码冲突绝不静默覆盖他人工作流。

---

## 14. 在其他机器上重构（Runbook）

### 14.1 前置条件

- Node.js ≥ 22.5（推荐 24.x，内置 `node:sqlite`）；
- 可访问 2.0 平台（默认 4780 本机提供服务）；
- 具备 2.0 管理员账号（用于登录、模型、标签、文件夹、模板）；
- 目标环境已有 OCR 子流程、文书模板、LLM 配置。

### 14.2 复制与启动

```bash
# 1. 复制项目（不要复制 node_modules / dist 之外的临时产物）
cd workflow-migration-console

# 2. 安装依赖
npm install

# 3. 构建（服务端 TS + 前端 Vite）
npm run build

# 4. 启动
PORT=4780 npm start
# 打开 http://127.0.0.1:4780/#/build
```

开发模式：

```bash
npm run dev          # tsx watch + vite
npm test             # 172 项测试
npx tsc -p tsconfig.server.json --noEmit
npx tsc -p tsconfig.client.json --noEmit
```

### 14.3 首次配置

1. **系统配置 → 2.0 地址/账号**：填写地址、账号、密码，测试连接并登录；
2. **模型节点**：确认模型列表可读取；添加/测试模型；设置默认模型；
3. **标签**：读取 2.0 标签，必要时新建；
4. **文件夹**：确认目标文件夹可见；
5. **文书模板**：在本地登记模板 id 与占位符（平台模板解析接口尚未确认，当前为本地登记）；
6. **场景依赖**：核对 OCR 子流程与文书模板 id（见 14.4）。

### 14.4 换环境必须替换的依赖

| 依赖 | 当前样例（现场） | 替换方式 |
| --- | --- | --- |
| OCR 子流程 | `2110617518405574657` | `scenarioConfig.ocrWorkflowId` 或 `SCENARIO_DEFAULTS` |
| OCR 版本（脱敏默认） | v8 `2110909021124288513` | `ocrVersionId/ocrVersionNumber` |
| OCR 版本（材料优化蓝图） | v11 `2120417008307843073` | 蓝图内绑定；显式覆盖需谨慎 |
| 脱敏文书模板 | `2120433317535985665` | `docTemplateId` |
| 评查报告模板 | `2119983899057762306` | `reportTemplateId` |
| 起诉书原文模板 | `2120414260568961025` | `originalTemplateId` |
| 讯问提纲模板 | `2124000566662311937` | `outlineTemplateId` |
| 材料优化模板 | `2124039233216884737` | `materialOptTemplateId` |
| 默认模型 | 模型节点页设置 | `llmDefaultId` |

> 这些 ID 是现场样例，不是产品常量。换环境后先在 2.0 找到对应资源，再更新 `SCENARIO_DEFAULTS` 或任务 `scenarioConfig`。

### 14.5 冒烟与验收清单

| # | 检查 | 期望 |
| --- | --- | --- |
| 1 | `npm test` | 18 文件 / 172 项通过 |
| 2 | 两个 tsconfig typecheck | 无错误 |
| 3 | 打开 `#/build` | 任务列表可加载，无控制台错误 |
| 4 | 系统配置测试连接 | 2.0 登录成功，模型/标签/文件夹可读 |
| 5 | AI 对话输入“材料文书优化” | 识别 `material-opt`，返回 11 节点说明，必录项名称/编码正确 |
| 6 | 生成 | 11 节点/10 连线，0 error，开始节点含 `query+fileIds` |
| 7 | 校验面板 | 无阻断项；warn 有明确修复建议 |
| 8 | 仅存草稿 | 2.0 出现工作流，状态 drafted |
| 9 | 再次发布同一任务 | 复用同一 workflowId，不重复创建 |
| 10 | 构建并发布 | 新版本 v1（或递增），发布说明非空或自动摘要 |
| 11 | 开始验证 | 全流程跑通，人工节点自动续跑，文书地址 HTTP 200 |
| 12 | 交付 | 状态 delivered，报告可下载 |
| 13 | 导入最终 DSL | 识别 material-opt，名称/编码恢复，校验 0 error，基线保存 |
| 14 | 编码冲突 | 自动改用 `_2/_3…`，本地编码同步 |
| 15 | 平台工作流导入 | 读取当前 DSL，发布写回同一工作流形成新版本 |
| 16 | 刷新页面 | 对话历史、任务状态、验证记录可恢复 |

### 14.6 备份与升级

- 备份：`data/wmc.db` + `data/.wmc.key`（缺一不可）；
- 升级：保留 `data/`，替换代码后 `npm install && npm run build`，重启；
- 旧库兼容：启动时自动 `ALTER TABLE` 补列；无需手工迁移；
- 回滚：恢复代码与 `data/` 备份；2.0 侧版本不可删除，发布前确认目标工作流。

---

## 15. 扩展指南

### 15.1 新增场景

1. 在 2.0 手工搭建并验收，导出最终 DSL；
2. 新建 `buildScenariosXxx.ts`，原样保存 nodes/edges/脚本/提示词；
3. 在 `buildScenarios.ts` 注册：常量、默认依赖、`SCENARIOS`、`detectScenario`、`scenarioTemplate`、`applyOverrides`、`scenarioReply`；
4. 增加 fixture 与回归测试：结构指纹识别、生成结果与现场 DSL 深度一致、校验 0 error；
5. 增加一条真实环境 E2E（发布 + 验证 + 文书可访问）；
6. 在帮助页与本文档补充场景说明。

### 15.2 新增校验/修复

1. 在 `validateBuild` 增加 check（明确 id/level/title/detail/fix）；
2. 若能确定性修复，在 `buildRepair` 增加对应分支；
3. 补充单测：触发、修复后 errorCount、幂等；
4. 若属于平台硬契约，同步更新前端 PITFALLS 与帮助文案。

### 15.3 新增节点类型

1. 更新 `CONTRACTS.nodePalette` 与 `nodeAvailability`（真实面板截图为准）；
2. 更新 `STEP_KINDS`、`stepType`、`firstOut`、`CONTRACTS.outputs`；
3. 更新校验（句柄、输出字段、可用面板）；
4. 更新前端节点面板与图标；
5. 增加生成/校验/修复测试。

---

## 16. 已知限制与待确认

| 项 | 现状 | 处理建议 |
| --- | --- | --- |
| 文书模板平台解析/确认接口 | 未确认；当前仅本地登记占位符 | 换环境先人工核对模板；接口确认后替换实现 |
| 模型配置更新/删除接口 | 按 REST 惯例推断 | 现场抓包确认后更新 `constants.ts` |
| SubAgent 节点面板 | 未取得截图，按 WorkFlow 规则处理 | 现场核对后更新 `nodeAvailability` |
| 2.0 工作流删除 | 不调用 | 走迁移模块勾选删除流程 |
| 版本回滚 | 未实现 | 本模块只发布新版本；回滚需在 2.0 侧操作 |
| 非场景化平台工作流重新生成 | 可能丢失自定义提示词/分支 | UI 已警告；先导出备份，复杂流程建议做成场景蓝图 |
| 长耗时验证 | SSE 600 秒上限，最多重发 8 次 debug | 超长流程需在 2.0 侧拆分或调大上限 |
| LLM JSON 输出 | 存在解析失败风险 | 用标记/行分隔格式；max_tokens ≥8192；失败重试一次 |
| 文档模板占位符 | 未登记时不检查 | 建议登记关键模板占位符，启用 `TEMPLATE_FIELDS` |
| 现场 ID 漂移 | 场景默认依赖为样例 | 换环境必须按 14.4 替换并验收 |

---

## 17. 协作边界与责任划分

以下边界用于避免“系统说成功、现场却不可用”的误判。重构与实施时按此分工。

| 边界 | 原因 | 建议协作方式 |
| --- | --- | --- |
| 2.0 平台可达性 | 发布/验证依赖 2.0 地址、账号、OCR 子流程、文书模板、模型配置；现场网络可能间歇不可达 | 联调前确认网络与账号可用；系统先做只读预检（登录、模型/标签/文件夹、工作流列表），再执行写操作 |
| UI 视觉验收 | 系统可自动截图并按布局规则自查，但“好看、符合业务习惯”需人来判断 | 提供截图或文字描述；系统给出改动前后截图，业务方做最终视觉确认 |
| 业务语义正确性 | 法条引用、脚本业务逻辑、场景命名、提示词口径需要业务判断 | 关键场景由业务专家终审；系统只保证结构、契约与可运行性，不替代法律/业务审核 |
| 现场数据与密钥 | `data/wmc.db` 与 `data/.wmc.key` 属机密，包含 2.0 密码的加密数据 | 系统不主动迁移、删除或改写；涉及数据迁移、工作流删除、覆盖发布必须先取得明确授权；备份必须两份一起 |
| 对话建流效果上限 | 受所选 LLM 能力、上下文长度、推理预算影响 | 系统保证结构合法、校验通过、可回退、缺信息追问；不承诺“任意一句话一次成功”。已知业务优先走场景蓝图，减少 LLM 波动 |
| 2.0 写操作不可逆性 | 发布产生新版本、删除工作流不可恢复 | 发布前确认目标工作流与编码；删除只走迁移模块勾选流程；测试环境与正式环境分离，正式环境禁止 `WMC_MOCK=1` |

责任原则：

- **系统负责**：需求结构化、确定性生成、平台契约校验、自动修复、幂等发布、真实调试、断言、报告、可回退的本地状态；
- **业务方负责**：业务语义与法条口径终审、视觉与交互验收、现场网络与账号保障；
- **双方共同确认**：覆盖发布、删除、迁移、密钥与数据操作。

## 附录 A：代码文件地图

| 路径 | 说明 |
| --- | --- |
| `server/src/build.ts` | 引擎核心：模板、解析、IR、DSL、校验、计划、导入导出、报告 |
| `server/src/buildScenarios.ts` | 场景注册、识别、需求补丁、覆盖、回复 |
| `server/src/buildScenariosMaterialOpt.ts` | 材料文书优化现场蓝图 |
| `server/src/buildScenariosProsecution.ts` | 起诉书评查现场蓝图 |
| `server/src/buildScenariosInterrogation.ts` | 讯问提纲现场蓝图 |
| `server/src/buildChat.ts` | 对话补丁、规则引擎、LLM 提示词与解析 |
| `server/src/buildExecutor.ts` | 发布、草稿、版本、debug/resume、验证执行 |
| `server/src/buildRepair.ts` | 确定性修复 |
| `server/src/buildVerify.ts` | 用例与断言 |
| `server/src/buildReleaseNotes.ts` | 发布说明摘要 |
| `server/src/buildVersionSummaries.ts` | 历史版本自动摘要 |
| `server/src/buildPlatform.ts` | 平台工作流 → 需求 |
| `server/src/routes.ts` | 构建 API、任务持久化、SSE 事件 |
| `server/src/db.ts` | 表结构与 DAO |
| `server/src/constants.ts` | 2.0/1.0 接口契约、节点面板、默认设置 |
| `client/src/pages/BuildPage.tsx` | 构建模块前端主页面 |
| `client/src/api.ts` | 前端 API 类型与调用 |
| `server/tests/build*.test.ts` | 构建模块回归测试 |
| `server/tests/fixtures/material-opt-final.dsl.json` | 材料优化最终 DSL 回归 fixture |
| `scripts/build-demo.mjs` | API 级 E2E 演示/自测脚本 |

## 附录 B：测试与证据

- 全量：`npm test` → 18 个文件 / 172 项通过；
- 关键用例：
  - 场景识别与需求补丁；
  - 材料优化 11 节点/10 连线精确连线；
  - 最终 DSL 导入识别、名称/编码/基线恢复；
  - 系统生成 DSL 与现场最终 DSL 深度一致；
  - Chatbot 开始节点 fileIds 自动补齐；
  - 校验/修复幂等；
  - 发布说明摘要；
  - 平台工作流导入与类型映射；
  - SSE 载荷展平与断言解析。
- 现场验收样例（2026-11-21，仅作参考，换环境需重新确认）：
  - 材料优化手工工作流 `2124039233799892994`（`test06_pxl_2`）；
  - 系统发布工作流 `2124047248724766721`（`test06_pxl_3`），v1 `2124047279020224513`；
  - 本地任务 154；验证 18 秒通过，含文书地址 HTTP 200；
  - 材料优化模板 `2124039233216884737`；OCR 子流程 `2110617518405574657`（v11 `2120417008307843073`）。

## 附录 C：故障排查

| 现象 | 根因 | 处理 |
| --- | --- | --- |
| 保存草稿 400：开始节点必须包含 fileIds | Chatbot 契约未满足 | 重新生成/发布会自动补齐；仍失败检查 appType |
| 400：工作流编码已存在 | 2.0 编码全局唯一 | 重试会自动 `_2/_3`；或到需求页改编码 |
| 重复创建多个同名工作流 | 创建后未立即回写 workflowId | 确认 `onWorkflowCreated` 生效；重试会按归属标记认领 |
| 发布 401/403 | 2.0 登录失效 | 系统配置重新测试连接并登录 |
| 模型“调用测试”404 | 接口路径不符 | 核对 `CONTRACTS.v20.llmConfigs.test`（`/test-connection`） |
| 验证停在人工节点 | 未 resume 或 action 不对 | 检查人工节点 actions[0].value；确认 resume SSE 被读取 |
| 验证超时/未收到 workflow_finished | 长流程或人工节点未续跑 | 查看日志最后节点；必要时在 2.0 拆分流程 |
| 文书地址断言失败 | 预签名 URL 带了 Authorization，或跨网不可达 | 预签名时不带鉴权；确认本机可访问 2.0 文件域名 |
| LLM 节点输出解析失败 | JSON 被截断或含未转义引号 | 改标记/行分隔格式；max_tokens≥8192；允许 errorStrategy:continue |
| 平台导入后重新生成丢失提示词 | 非场景化流程走通用编译器 | 先导出 DSL 备份；将流程固化为场景蓝图 |
| 标签/文件夹未生效 | 2.0 接口失败仅告警，不阻断发布 | 到 2.0 侧核对权限与资源 id |
| 导入 DSL 后校验报错 | 导入即基线本应跳过；改动后才严格校验 | 不要先改需求再发布；确需修改时按校验修复 |
| 页面打不开/接口 404 | 子路径部署未设置 BASE_PATH | 设置 `BASE_PATH` 后重新构建启动 |

---

## 附录 D：一页纸产品验收标准

一个可交付的 AgentFlow 构建模块至少满足：

1. 业务人员可在 3 步内完成“需求 → 图 → 发布”；
2. 四个内置场景生成 0 阻断错误，节点数/连线数与现场验收蓝图一致；
3. Chatbot 开始节点始终含 `fileIds`；
4. 同一任务重复发布不产生重复工作流，编码冲突自动后缀；
5. 平台导入任务发布写回原工作流，形成新版本；
6. 验证能自动续跑人工节点，并对至少一个业务输出做断言；
7. 文书类场景的文书地址可访问；
8. 全量单元测试与类型检查通过；
9. 深色/浅色主题、宽屏/窄屏下任务列表与工作区可用；
10. 日志、SSE、报表、对话中不出现密码/token/apiKey。

---

# 17. v2.0 重构说明（片段组合 + 图补丁）

> 本章记录 2026-11-22 的重构：在不改变第 1.4 节产品原则与既有 API/校验契约的前提下，
> 把「生成」从**单一线性编译**升级为**三层确定性生成**，并补齐「对话→结构」的可靠性保障。

## 17.1 生成三层（新的 generateIr 优先级）

```
① 场景蓝图   buildScenarioIr(req)      —— 命中四大场景时，直接用现场验收 DSL
② 片段骨架   pickFallback(req) + buildByFragments —— 命中已验证片段序列时，确定性拼装
③ 通用线性   generateIr 原有逻辑        —— 兜底
```

- 新增文件：`server/src/buildGraph/{types,snippetRegistry,applier,plannerPrompt,graphChat,extract,fallbacks}.ts`
- 片段库当前包含 8 个公共片段：`input-both / ocr-combine / guard-material / human-confirm / llm-process / reply-summary / doc-render / reply-done`
- 已验证：8 个公共片段可精确拼出「材料文书优化」现场结构（11 节点 / 10 边）。

## 17.2 图补丁（GraphPatch）：对话产出结构操作

**新接口**

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/build/tasks/:id/graph-patch` | 对话 → GraphPatch → 图 → DSL → 校验 → 落盘 |
| POST | `/api/build/tasks/:id/reset-graph` | 清空节点图（回到 confirmed） |
| GET | `/api/build/snippets` | 片段目录（代码内置 + snippets 表播种） |
| POST | `/api/build/tasks/:id/extract-fragments` | 现有图 → 片段序列（反编译，用于沉淀场景） |

**op 白名单**：`add_fragment / add_node / add_edge / update_node / remove_node / insert_before / replace_region`

**mode**：`replace`（从空图重建，等同"重新生成"）| 默认 `append`（在现有图上增改）

## 17.3 四项确定性归一化（不信 LLM 编造）

| 归一化 | 作用对象 | 规则 |
|---|---|---|
| `normalizeEnvironment` | llm / doc_render / loop | model 必须是真实模型 id；templateId 必须是真实模板；loop.workflowId/versionId 必须是真实子流程；outputFileName 剥离变量 |
| `normalizeFormItem` | human.formItems | `name→code`、`select→SELECT`、`options→staticOptions[{label,value}]` |
| `normalizeMappings` | doc_render.fieldMappings | `{{node.field}}` → `${node.field}`；裸引用按已知 nodeId 补 `${}` |
| `repairRef` | 变量引用 | 引用不存在的字段时，按语义就近修到真实输出（如 `llm-*.optimizedText` → `script-format.optimizedBody`） |

## 17.4 锚点归一化（Applier）

LLM 常见三类锚点写法，全部兼容：

1. 写节点 id → 直接用；
2. 写**片段 id** → 解析为该片段出口；
3. 写**片段内部节点** → 归一化到该片段出口（避免出现无出边节点）。

## 17.5 确定性回退（LLM 只提案，校验裁决）

`graph-patch` 在校验不通过时，按需求关键词命中 `FALLBACK_SEQUENCES`，用已验证片段序列重建；若错误数下降则采用，并在响应中返回 `fallback` 名称。

**实测**：LLM 提案 7 个错误 → 回退「材料文书优化」骨架 → 0 错误 → 发布 → 验证 3/3 通过。

## 17.6 不变的部分（兼容承诺）

- 第 6.5 节校验项、6.6 自动修复、8.2 发布幂等、第 9 章验证、第 10 章数据模型 **均未修改**；
- 既有 30 个 `/api/build/*` 端点行为不变；
- `generate` 新增可选 `templateId`，并返回 `envFixes`（不传则行为与旧版一致）。

## 17.7 验收基线（v2.0）

| 项 | 结果 |
|---|---|
| `tsc`（server/client） | 0 错误 |
| `vitest` | 19 文件 / 186 项通过（原 172 + 新增 14） |
| 新实例（4795，独立数据副本） | generate → 11 节点/10 边/0 错误 → publish v1 → **verify 3/3** → 文书 HTTP 200 |
| 原实例 4780 | 未改动，持续运行 |
