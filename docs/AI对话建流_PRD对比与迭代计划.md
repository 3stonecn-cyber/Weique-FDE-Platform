# AI 对话式建流：PRD 对比与迭代计划

| 项 | 内容 |
|---|---|
| 对比对象 | 《PRD：AgentFlow AI 对话式建流系统 v0.1》（`PRD_AgentFlow_AI建流系统.md`） |
| 现状系统 | FDE 平台 · AgentFlow 构建模块（`client/src/pages/BuildPage.tsx`、`server/src/build.ts`、`server/src/buildChat.ts`、`server/src/buildExecutor.ts`） |
| 运行环境 | 真实 2.0（http://192.168.1.117:1881），Node 24 + Express + node:sqlite，当前服务 4780 |
| 结论日期 | 2026-11-21 |

---

## 一、结论摘要

1. **现状不是"对话式建流系统"，而是"表单驱动的确定性编译 + 规则式对话助手"。** 对话内核 `buildChatReply` 是纯规则引擎（接口返回 `engine: 'rules'`），只做意图识别与字段增量 patch；LLM 仅用于「AI 优化描述」与绑定节点模型，不参与需求理解与规划。
2. **PRD 的核心命题"需求 → IR → DSL 的类型化映射 + 强校验 + 自动验证闭环"，目前只完成了"DSL + 静态校验 + 发布 + 跑通验证"三段**；缺 IR 层、缺 LLM 语义层、缺断言式验证、缺修复层。
3. **现有资产明显优于 PRD 的部分不应推翻**：17 种真实节点类型、"14 坑"静态校验（已覆盖 PRD V4/V5/V6/V7/V8/V11/V12/V13）、发布链路（create/draft/publish/folder/tags）、debug + 人工节点自动 resume、DSL 导入导出、双主题 UI。
4. **差距集中在 5 处**：① 对话未接 LLM（P0）；② 无 IR/类型化规划（P0）；③ 校验缺 V1/V2/V3/V9/V10（P0）；④ 验证只判定 success/failed、无用例与断言（P1）；⑤ 无修复层与文书模板自动生成（P1/P2）。
5. **建议路线**：在现有模块上"加层"而非重写——M0 对话 LLM 化与持久化（0.5–1 周）→ M1 IR + 编译器 + 校验补齐（1–2 周）→ M2 断言式验证（1 周）→ M3 修复层（1 周）→ M4 模板生成（1 周，接口待确认）→ M5 澄清/预览/报告 UI（1 周）。单人估算 5–7 周。
6. **技术栈建议沿用 Node**，不按 PRD 改为 Python/FastAPI/PostgreSQL：发布、SSE、SQLite、鉴权、脱敏链路都在现有 BFF 内，改栈的收益低于成本；PRD 的分层原则（LLM 只做语义、代码做结构）与语言无关。

---

## 二、对比总表

优先级：**P0** = 阻塞 PRD 核心命题；**P1** = 影响"可发布、可验证"质量；**P2** = 体验/增强。

| # | 能力域 | PRD 要求 | 当前实现（证据） | 差距 | 优先级 |
|---|---|---|---|---|---|
| 1 | 总体架构 | Orchestrator 状态机：intake→clarify→plan→compile→validate→deploy→verify→repair | 任务制（`build_tasks`）+ 前端三步向导（定义需求/审图发布/验证交付）；无服务端状态机、无会话实体 | 中：流程分散在页面与接口，缺显式状态与"暂停/继续" | P0 |
| 2 | 输入形态 | 自然语言单入口 | AI 对话 + 结构化表单双入口，表单为权威来源 | **现状更优**（可核对、可回退），建议保留双入口 | P2 |
| 3 | 需求理解 | `RequirementSpec`：appType/name/code/inputs/**capabilities**/**knowledge**/**clarifications**/outputs | `BuildRequirement`：appType/name/code/description/category/folderId/visibility/tags/model/inputs/steps/interactions/outputs | 缺能力标签、知识依据、澄清清单；steps 是业务步骤而非类型化需求 | P0 |
| 4 | LLM 语义层 | LLM 抽取 + 规则兜底 + 结构化 JSON | 对话为规则引擎；LLM 仅 `/build/optimize-nl` 改写描述、`/build/tasks/:id/describe` 生成描述 | **核心差距**：自然语言理解能力受限于关键词规则 | P0 |
| 5 | 多轮澄清 | `clarifications` 结构化，最多 2 轮 | 文本追问 + 建议 chips；无澄清项状态、无答案落库、无澄清卡片 | 中：追问不可追踪，易漏项 | P1 |
| 6 | 规划/IR | IR 节点图：op 白名单、in/out 类型、edges、约束（Chatbot 终端/WorkFlow end/非终端出边/循环限制） | `generateIr` 按 steps 线性生成节点；kind 为关键词猜测；无 IR、无类型、无边语义 | **核心差距**：结构由"步骤顺序"直接落节点，无法表达分支/汇合/类型校验 | P0 |
| 7 | 编译器 | 纯代码 + 节点模板库（TEMPLATE）+ 变量绑定 + ID 规则 | `buildDsl` 纯代码组装；变量 `${nodeId.field}` 绑定已有（校验 V6 覆盖） | 部分：无节点模板 registry、无字段级模板校验 | P1 |
| 8 | 节点覆盖 | MVP 11 类（start/end/llm/script/api/loop/condition/human/doc_render/reply/sub_workflow） | 17 类，2026-11-21 按真实 2.0 面板/bundle 对齐（并行/聚合/意图/ReAct/Webhook/定时） | **现状超出 PRD**；IR op 映射需覆盖扩展类型 | P2 |
| 9 | 静态校验 | V1–V13，逐条 `ruleId/nodeId/message/fixHint` | 约 24 项检查：已覆盖 V4/V5/V6/V7/V8/V11/V12/V13 + 面板级/LLM 参数提醒；**缺 V1 环、V2 边端点存在、V3 非终端出边、V9 子流程存在性、V10 fieldMappings 覆盖** | 中：骨架可用，规则不全，缺统一 fixHint 与 IR 联动 | P0 |
| 10 | 部署 | create → put draft → publish → tag；模板 MIME；指数退避重试 ≤3 | 已实现 create/update + saveDraft + publish + folder + tags；失败仅提示，无自动重试 | **现状基本达标**；补重试与幂等即可 | P2 |
| 11 | 运行时验证 | 生成 2–3 用例 → debug → auto resume → SSE 采集 → 断言（success/字段非空/文书可下载）→ 报告 | 1 组默认输入（`测试文本`/空数组）→ debug SSE → 人工节点默认值 resume → 仅判 `workflow_finished` 成功与 node failed → Markdown 报告 | 中：有执行、无"用例 + 断言"；通过率不可度量 | P1 |
| 12 | 修复层 | 错误分类 → 确定性修复 → 最多 3 轮 → 人工介入报告 | 无。校验错误只展示、发布 400 只追加提示 | 大：生成失败后全靠人工改表单/DSL | P1 |
| 13 | 文书模板自动生成 | 上传 docx → 解析占位符/排版 → 确认 → templateId | `doc_render` 无模板时仅警告；模板需到 2.0 手工创建绑定 | 大：公文/脱敏类场景最后一公里 | P2 |
| 14 | 数据模型 | `workflow_build(spec/ir/dsl/attempt/validation/verification)` + `node_template` + `doc_template` | `build_tasks(requirement/ir/dsl/checks/verify_json/report/status…)` + `build_events` | 中：缺 attempt、结构化 validation/verification、模板表 | P1 |
| 15 | 接口 | 8 个 sessions 接口（创建/澄清/plan/compile/validate/deploy/verify/查询） | `/build/tasks` CRUD + `/chat`、`/optimize-nl`、`/generate`、`/publish`、`/verify`、`/deliver`、`/export`、`/import` | 功能可映射，但非会话资源模型；前端状态靠页面 | P2 |
| 16 | 提示词工程 | 规划器 Prompt、脚本生成 Prompt、业务提示词 Prompt | 无规划器 Prompt；LLM 节点 system 直接取 description；script 为 TODO 模板；无业务提示词生成 | 大：节点质量依赖人工事后在 2.0 补 | P0 |
| 17 | 对话交互 | 澄清 → IR 预览 → 确认 → 生成 → 发布 → 验证 → 报告 | patch 以原始 JSON 展示，点「应用此修改」；生成后跳三步向导审图；无内嵌预览、无确认卡、无报告页 | 中：过程可控但"黑盒感"强，patch 难读 | P1 |
| 18 | 模型治理 | 复用平台已接模型（Qwen/豆包）或独立网关 | 已有模型选择器、默认模型、LLM 节点绑定（系统配置→模型节点） | **现状达标**，可直接复用 | P2 |
| 19 | 非功能 | 幂等缓存（spec+ir 哈希）、并发≥5、traceId、耗时、安全 | 无缓存/无 trace/无并发度量；密码加密、日志脱敏已达标 | 单机阶段可接受，需补埋点 | P2 |
| 20 | 成功指标 | ≤3 轮、首次验证 ≥80%、≤10 分钟 | 无埋点、无统计 | 大：无法证明产品目标达成 | P1 |

---

## 三、关键差距详述

### 3.1 对话内核未接模型（P0）

现在用户说「做一个材料脱敏的机器人，先选强度，再按标准/严格脱敏，最后输出小结和文件」，规则引擎能拆出名称与若干步骤，但：不确定项无法结构化追问；不会生成 `capabilities`；不会产出可确认的 plan；同义表述容易落空；patch 以 JSON 形式呈现（`buildChat.ts` 的 `ChatPatch` 直接 `JSON.stringify` 展示）。

PRD 的定位是"LLM 做语义、代码做结构"。现状恰好相反：语义也由规则做，导致"对话"只是表单的快捷输入方式。

### 3.2 缺 IR 层（P0）

`generateIr()` 是"步骤 → 节点"的线性翻译，`stepType()` 由关键词猜节点类型；条件分支靠"克隆收尾节点"规避多入边；变量从"链尾最近可引用节点"取值。这能保证"跑得起来"，但无法表达 PRD 要求的：

- 能力标签到 op 的类型化映射（ocr_loop/combine/condition/human/script/llm/reply/doc_render/sub_workflow）；
- in/out 类型与变量引用合法性（IR 级校验，而非 DSL 字符串扫描）；
- 分支/汇合的语义约束（Chatbot 终端、WorkFlow end、循环仅允许附件 OCR）；
- 同一需求稳定重编译（幂等）。

### 3.3 静态校验能复用但规则不全（P0）

已实现的硬规则（可保留并纳入 V 编号）：Chatbot 禁 end、WorkFlow 必须 end、human/condition/parallel 出边 sourceHandle、SELECT 选项对象格式、`${id.field}` 可解析、script return 内联对象与 outputParams 一致、condition 末条 ELSE、编码正则、文件名禁变量、触发器无入边、面板可用性（Chatbot 无触发器、WorkFlow 无对话类节点）、多入边限制（aggregate 除外）。

缺口：**V1 无环检测、V2 边端点存在性、V3 非终端节点必须有出边、V9 loop/sub_workflow 目标存在且版本可查（需调 2.0）、V10 doc_render.fieldMappings 覆盖模板字段（需模板元数据）**。此外错误结构虽有 `fix` 文案，但未与"自动修复"打通。

### 3.4 验证只是"跑通"，不是"可断言"（P1）

`buildExecutor.runVerifyReal()` 已具备 debug SSE、人工节点自动 resume（`defaultFormData` 取首选项/空值）、输出采集与 `docFileUrl` 捕获——这是很好的底座。但：

- 只造 1 组默认输入，无法覆盖"附件/空材料"等关键路径；
- 断言只有 `workflow_finished.status`，不校验 `cleanText`、`stats` 等业务字段；
- 文书只记录 URL，不校验 HTTP 200 / docx 可解析；
- 报告是给人看的 Markdown，不是可统计的 `VerificationReport` 结构。

### 3.5 无修复层（P1）

PRD 的价值在于"失败自动收敛"。当前一旦校验/发布/验证失败，用户要自己回到表单或 DSL 编辑器改，缺：

- 错误分类（校验/平台 400/节点 failed/断言失败）；
- 按 fixHint 的确定性修复（如补 sourceHandle、改 SELECT 选项、提高 max_tokens、修正变量）；
- 修复前后 diff 与轮次上限（3 轮）；
- 不可自动修复时的人工介入报告（定位到 nodeId/字段/接口响应）。

### 3.6 文书模板与提示词生成缺位（P1/P2）

- `doc_render` 目前只提示"未绑定模板"，无法在构建链路内把公文/脱敏文件的版式做完；PRD M4 要求上传解析→占位符→确认→模板 ID。**平台侧的解析/确认接口未验证，标注【待确认】**。
- LLM 节点提示词直接复用 description，脚本节点是 TODO 模板；PRD 8.2/8.3 的"脚本生成/业务提示词生成"是提升首次验证通过率的关键。

### 3.7 现状可直接复用、无需重做的能力

| 能力 | 文件 | 结论 |
|---|---|---|
| 17 类节点面板知识与 DSL 结构 | `build.ts` / `BuildPage.tsx` 帮助页 | 超出 PRD，保留 |
| 发布链路（创建/草稿/发布/分组/标签/版本读回） | `buildExecutor.publishBuildTask` | 保留，加幂等/重试 |
| debug SSE + 人工节点自动 resume | `buildExecutor.runVerifyReal` | 保留，扩展多用例/断言 |
| "14 坑"校验骨架与分类（阻断/提醒） | `build.ts.validateBuild` | 保留，补 V1/V2/V3/V9/V10 |
| DSL 导入导出、异网迁移 | `/build/*/export` `/build/import` | 保留，作为修复层产物载体 |
| 模型选择/默认模型/模型绑定 | `ModelPicker`、`/api/llm/configs` | 保留，作为对话与规划的推理模型 |
| 敏感信息治理（密码加密、日志脱敏） | `crypto.ts`、`httpClient.ts` | 保留，新链路沿用 |

---

## 四、目标架构（在现有模块上增量）

```
对话输入（NL + 表单快照）
   │  M0：LLM 语义层（结构化 JSON + 规则兜底）
   ▼
RequirementSpec（含 capabilities / clarifications / expect）
   │  M1：规划器（LLM + op 白名单 + 拓扑/类型约束）
   ▼
IR（nodes/edges/in-out 类型）───► 计划预览 + 用户确认（M5）
   │  M1：编译器（纯代码，节点模板 registry，变量绑定）
   ▼
DSL ──► 静态校验 V1–V13（纯函数，fixHint）
   │  修复层（M3：分类 → 自动改 → ≤3 轮 diff → 人工报告）
   ▼
2.0 部署（create/draft/publish/folder/tags；重试与幂等）
   │
   ▼
自动验证（M2：2–3 用例 → debug/resume → 断言 → VerificationReport）
   │
   ▼
交付报告 / 模板生成（M4）/ 会话轨迹（M5）
```

数据模型增补（SQLite 即可）：

- `build_tasks` 增列：`spec JSON`、`plan JSON`（IR）、`attempt INT`、`validation JSON`、`verification JSON`；`ir` 列继续复用为首版 IR，避免迁移成本。
- 新表 `build_chat_messages(task_id, role, content, patch, used_model, created_at)`：对话持久化。
- 新表 `node_template(op, platform_type, data_template, required_keys, validators, version)`：编译器模板 registry。
- 新表 `doc_template(id, name, placeholder, platform_id, style, version)`：文书模板（M4）。

接口层建议：**不新增一套 `/sessions`**，在现有 `build_tasks` 资源上补 `clarify/plan/validate/repair` 子动作即可；对外文档可保留 PRD 的 sessions 语义映射，避免双份状态。

---

## 五、迭代建议与计划

> 周期为单名后端+前端工程师估算，不含现场联调等待；与 PRD 的 M1–M5 对应但顺序按现状调整（验证已有底座，提前到 M2）。

### M0 · 对话内核 LLM 化与持久化（0.5–1 周，P0）

| 项 | 内容 |
|---|---|
| 变更 | `POST /api/build/chat` 接入系统配置模型（复用 `listLlmConfigs20/testLlmConfig20` 或平台对话接口【待确认】），输出强约束 JSON：`{reply, specPatch, clarifications[], suggestions[], planHints}`；JSON 解析失败自动一次重试，仍失败降级规则引擎；响应保留 `engine: 'llm' \| 'rules'` |
| 前端 | patch 改为"字段级 diff"卡片（名称/编码/步骤增删改/输入输出），保留"应用修改"；显示模型与耗时；对话消息落库、刷新可恢复；"重置对话"只清消息不删需求 |
| 埋点 | 轮次、每轮耗时、token（若可得）、应用率 |
| DoD | 材料脱敏 / 公文撰写 / 数据抽取 3 条样例均 ≤3 轮完成 spec；断网或模型异常自动降级且 UI 明示；对话刷新不丢 |

### M1 · RequirementSpec + IR + 编译器 + 校验补齐（1–2 周，P0）

| 项 | 内容 |
|---|---|
| Spec | 增 `capabilities: string[]`、`clarifications: {id, question, answered?, answer?}`、`expect`（断言声明）；可复用现有 inputs/steps/interactions/outputs（steps 降级为"规划线索"） |
| 规划器 | op 白名单（PRD 11 类 + 现有 17 类的受控子集）；LLM 产出 IR，规则层做拓扑/类型/约束校验；规划失败给出可修改的 `clarifications` 回问 |
| 编译器 | `TEMPLATE[op].build(node, idMap)`；ID 规则 `{op}-{seq}` 或沿用可读 id；变量 `${id.field}` 沿用；编译纯函数、可单测 |
| 校验 | 新增 V1 环检测、V2 边端点、V3 非终端出边、V9 子流程存在性（调 2.0，失败降级 warn）、V10 fieldMappings 覆盖（依赖模板元数据，可先 warn）；输出统一 `{ruleId,nodeId,message,fixHint}`，保留现有阻断/提醒分级 |
| UI | 对话内嵌"计划预览"（复用 `NodeGraph`）与确认按钮；澄清卡（单选/多选/文本）；审图页展示 IR 与 DSL 两层 |
| DoD | 3 条样例需求均生成通过全量校验的 IR/DSL；每条新规则有单测；旧 DSL 导入仍可校验 |

### M2 · 断言式验证（1 周，P1）

| 项 | 内容 |
|---|---|
| 用例 | 依 spec.inputs 生成 2–3 组：常规文本 / 附件（空数组与样例文件 ID）/ 空材料；保留现有人工节点自动 resume |
| 断言 | `workflow_finished=success`；`expect` 声明字段非空/≥0；doc_render 产物 HTTP 200 且可解析 docx；失败输出断言差异 |
| 报告 | `VerificationReport{passed, cases[], assertions[], durationMs, runIds[]}` 入库并在 UI 汇总；交付报告引用该结构 |
| DoD | 3 条样例按能力范围统计首次通过率；无用例时空输入给明确提示；验证不再只看"跑完" |

### M3 · 修复层（1 周，P1）

| 项 | 内容 |
|---|---|
| 分类 | 静态校验失败 / 平台 400 / 节点 failed / 断言失败 |
| 修复 | fixHint 确定性修复（sourceHandle、SELECT 选项、变量引用、max_tokens、编码重生成）；LLM 修复限定在"脚本/提示词/绑定"且必须过校验；最多 3 轮，每轮前后 diff 落库 |
| 兜底 | 超轮次输出人工介入报告（nodeId、错误原文、建议操作） |
| DoD | 构造 5 类可修错误，≥4 类自动修复；不可修时报告可直接定位；修复日志可在 UI 回放 |

### M4 · 文书模板自动生成（1 周，P2，接口【待确认】）

| 项 | 内容 |
|---|---|
| 流程 | 上传 docx → 平台解析占位符/样式 → 用户确认字段映射 → 创建模板 → 回填 `doc_render.templateId` 与 `fieldMappings`（满足 V10） |
| 风险 | 2.0 解析/确认模板接口未实测；若不可用，降级为"手工模板 ID + 字段映射表单"，不阻断主链路 |
| DoD | 公文撰写样例可端到端下载版式正确的 docx；接口不可用时给出明确人工步骤 |

### M5 · 澄清/预览/报告 UI 打磨（1 周，P1）

| 项 | 内容 |
|---|---|
| 会话 | 显式步骤轨迹（理解→澄清→计划→生成→校验→发布→验证→修复），可回看每步产物 |
| 交互 | 澄清卡、计划确认、发布前摘要（节点数/编码/文件夹/标签/风险项）、失败一键重试/修复 |
| 报告 | 验证报告页（用例、断言、耗时、runId、下载文书），交付记录可导出 |
| DoD | 新用户按引导可在 3 轮内完成一次构建；所有失败都有"下一步做什么"的明确入口 |

### 里程碑总览

| 阶段 | 周期 | 交付物 | 依赖 |
|---|---|---|---|
| M0 | 0.5–1 周 | LLM 对话 + 持久化 + diff 卡 | 模型网关可用 |
| M1 | 1–2 周 | Spec/IR/编译器 + V1–V13 + 计划预览 | M0；模板元数据（V10 可降级） |
| M2 | 1 周 | 多用例 + 断言 + 验证报告 | M1；debug 事件字段确认（已基本验证） |
| M3 | 1 周 | 自动修复 ≤3 轮 + 人工报告 | M1/M2 |
| M4 | 1 周 | 文书模板生成 | 平台模板接口【待确认】 |
| M5 | 1 周 | 轨迹/澄清/预览/报告 UI | M0–M3 |

---

## 六、验收标准与测试策略

1. **单测（服务端纯函数）**：V1–V13 每条规则 ≥1 正例/1 反例；IR 规划约束（终端类型、出边、循环）；脚本 return 解析；变量绑定；修复器每类错误 ≥1 例。
2. **E2E（Mock + 真实两套）**：3 条代表需求（材料脱敏 / 公文撰写 / 数据抽取）走完 对话→应用→计划→生成→校验→发布→验证→报告；断言用例数与通过率；导出/导入回归。
3. **质量门禁**：阻断错误为 0 才能发布；修复轮次 ≤3；对话 ≤3 轮完成 spec 的比例可统计；验证报告必须含用例清单。
4. **回归保护**：现有构建模块 106 项单测全绿；17 类节点生成/校验/导入导出不回退；发布链路与敏感信息脱敏不变。

---

## 七、风险与待确认项

| 风险/待确认 | 影响 | 建议 |
|---|---|---|
| 2.0 是否有"模板解析/确认"接口及 MIME 要求 | M4 无法闭环 | 现场抓包确认；未确认前做手工映射降级，不臆造接口 |
| 对话规划用哪个模型能力（是否支持结构化输出/JSON mode） | M0/M1 稳定性 | 先做 JSON 容错解析 + 字段白名单校验；模型切换时可降级 |
| debug SSE 的断言字段是否稳定（doc_render_finished、outputs 结构） | M2 断言 | 以现网 3 条流程实测字段为准，缺失字段降级为 warn |
| 2.0 子流程/接口/模板存在性查询接口 | V9/V10 | 已有工作流列表可按编码查；模板/接口查询【待确认】 |
| PRD 技术栈为 Python/FastAPI/PostgreSQL | 双栈维护成本 | 建议沿用 Node + SQLite；若组织要求 Python，则以 sidecar 方式只承载规划/修复，不复制发布链路 |
| 自动修复误改 | 业务风险 | 每轮 diff + 上限 3 轮 + 人工确认开关；关键字段（编码/端节点）不自动改 |

---

## 八、建议的下一步

1. 先做 **M0**：把对话真正交给模型，并把 patch 变成人可读 diff——这是投入产出比最高、且不依赖任何未确认接口的一步。
2. **M1 与 M2 可并行排期**：IR/编译器与验证用例/断言互不强依赖，但共用 spec；建议同一人先定 spec schema，再分头实现。
3. **M4 暂缓到接口确认后**：不被模板生成阻塞主线；先在 M1 的 V10 中以 warn 呈现，保留降级路径。
4. 产品交互按 M5 最终形态设计（澄清卡 + 计划确认 + 报告页），避免中途返工。

> 说明：本文所有"现状"结论均来自当前代码与接口实现（`buildChat.ts`、`build.ts`、`buildExecutor.ts`、`BuildPage.tsx`、`routes.ts`）；"待确认"项为 2.0 平台接口，未做任何臆造或写入。

---

## 九、M0–M5 实施状态（2026-11-21）

| 里程碑 | 状态 | 落地要点 | 验证 |
|---|---|---|---|
| M0 大模型对话 | 已完成 | `/build/chat` 优先调用「模型节点」中已配置模型做严格 JSON 抽取，失败自动回退规则引擎；对话历史服务端持久化（`build_chat_messages`）；前端展示引擎徽标、可读 diff、澄清卡 | 真实模型（Qwen3.8-27B）返回 8 项补丁；刷新后历史恢复；清空接口可用 |
| M1 计划与校验 | 已完成 | `derivePlan` 输出 op 序列（节点/类型/输入引用/输出）；计划预览弹窗与确认；新增 EDGE_ENDPOINT、EDGE_CYCLE、NO_OUT_EDGE、TEMPLATE_FIELDS 等校验 | 计划 6–7 个 op 正常；构造悬空边/断边分别触发 2 类阻断错误 |
| M2 多用例验证 | 已完成 | 标准/长文本/边界 2–3 用例；断言支持非空、数值、包含、HTTP 200、文书 URL 可访问；结构化 `cases` 报告 | Mock E2E：3/3 用例通过，人工节点自动续跑 3 处；报告含逐用例断言 |
| M3 自动修复 | 已完成 | 确定性修复 ≤3 轮（句柄/选项/编码/end 误用/缺出边/缺模板映射等），逐轮留痕，语义绑定不臆造 | 构造 2 项阻断错误，1 轮修复为 0，并输出修复明细 |
| M4 文书模板 | 部分完成（降级） | 本地模板登记（名称/2.0 模板 ID/占位符），绑定到 `doc_render` 并生成 `fieldMappings`；平台解析/确认接口【待确认】，未调用 | 登记「结果告知书」并绑定成功；模板缺失/未映射由校验提示 |
| M5 交互与轨迹 | 已完成 | 流水线轨迹（需求→计划→校验→发布→验证→交付，含修复附加信息）、计划预览、澄清卡、可读 diff、修复日志、验证用例/断言手风琴、模板绑定卡；亮/暗主题适配 | 亮/暗截图核验；空校验提示、修复后状态均已修正 |

**已知限制**：现场模型为推理型且上下文较小，提示词已压缩至 700 字符、输出预算 768 并以 `enable_thinking:false` 规避 502；若更换模型需回归一次 JSON 抽取。2.0 无公开“按配置推理”接口，服务端按配置的 OpenAI 兼容 endpoint 直连（密钥不返回前端、不写日志）。模板解析/确认、文书真实下载鉴权仍为【待确认】。

**回归**：`npm test` 11 个文件 116 项全绿；服务端/客户端 `tsc --noEmit` 通过；`npm run build` 通过。详细交付见《M0-M5对话建流增强_交付报告.md》。
