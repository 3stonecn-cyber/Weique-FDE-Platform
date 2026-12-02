# 「AI 构建」模块 交付说明（提示词驱动 · Agent 建+验 · FDE 登记）

> 定位：FDE **只产出完整提示词**；由 Agent（DSH / WorkBuddy / Qoder…）在 AgentFlow 平台上**构建并验证**；再把回传 JSON **登记**到 FDE。
> 端口：新实例 `http://127.0.0.1:4795`（独立数据副本）；原 4780 未改动。

## 一、三步闭环

```
① FDE 录基本信息 + 写需求（可 AI 优化）
② FDE 合成「完整提示词」（含建+发布+验证+输出 JSON 的硬要求）→ 复制/下载
③ Agent 执行 → 回传 JSON
④ FDE 粘贴/上传 JSON → schema 校验 + 平台交叉核验 → 工作任务登记
```

## 二、提示词里写死了什么（关键）

合成提示词包含 5 段，其中第 4、5 段是**强约束**：

1. 基本信息（名称/编号/类型/权限/描述/标签）
2. 需求正文
3. 环境依赖（模型 id / OCR 子流程 / 文书模板，禁止编造）
4. **交付要求（逐条）**：创建 → 写草稿（0 阻断）→ 发布 → debug + 人工节点自动续跑至 `workflow_finished = success` → 断言输出非空/文书 HTTP 200 → 失败重试 ≤3 轮，**不得谎报完成**
5. **唯一输出物**：`aibuild-report@1` JSON（workflowId / versionNumber / nodeCount / edgeCount / verify{status,passedCases,docUrl} / summary / questions）

## 三、接口（`/api/aibuild`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/optimize` | 用模型优化需求描述（失败原样返回，不阻塞） |
| POST | `/prompt` | 合成完整提示词，并留一条 `status=prompt` 记录 |
| POST | `/register` | 粘贴（`body.report`）或上传（multipart `file`）JSON → 校验 + 交叉核验 + 登记（按 workflowId 幂等） |
| GET | `/tasks` | 登记列表 |
| GET | `/tasks/:id` | 详情（提示词快照 + 原始 JSON + 核验结果） |

## 四、登记门禁（防虚报）

| 检查 | 说明 |
|---|---|
| schema | 必须有 `status`；非 `needs_input` 时必须有 `workflowId` |
| 平台交叉核验 | 用 `workflowId` 调 2.0 读工作流：是否存在、`publishedVersion` 是否等于回传 `versionNumber` |
| 状态判定 | `verified`（验证成功且工作流存在）/ `failed` / `needs_input` / `suspicious`（工作流不存在） |
| 幂等 | 同一 `workflowId` 重复登记 → 更新原记录，不新增 |

## 五、数据表 `aibuild_tasks`

`name / code / app_type / agent / status / verify_status / work_status / requirement / prompt / report_json / workflow_id / version_number / node_count / edge_count / doc_url / summary / cross_check`

## 六、前端（`#/aibuild`）

四段式卡片：① 基本信息 ② 需求（含「AI 优化需求」）③ 提示词（复制 / 下载 .md）④ 登记（粘贴或上传 + 核验结果回显）；下方为工作任务登记表 + 详情抽屉（提示词快照 / 原始 JSON / 平台核验）。

## 七、实测（4795）

| 步骤 | 结果 |
|---|---|
| 需求优化 | ✅ `engine=llm`，输出结构化需求（输入/处理/人工交互） |
| 合成提示词 | ✅ 1329 字，含「交付要求 / workflow_finished = success / aibuild-report@1 / 不得谎报完成」 |
| 文件上传登记 | ✅ `status=verified`；核验 `exists=true, publishedVersion=1, versionMatch=true` |
| 粘贴登记（同 workflowId） | ✅ 幂等更新为记录 #2 |
| 回归 | tsc 双端 0 错误；186 项测试全过；build 成功 |

## 八、边界与下一步

| 项 | 说明 |
|---|---|
| Agent 自动调用 | 仍为"复制提示词 → 人工执行"；若 Agent 提供 API/CLI 可升级为全自动（FDE 只是把提示词 POST 过去） |
| needs_input 回流 | 回传 `status=needs_input` 时登记为"待补充"，可在详情看 `questions`，补完需求再合成新提示词 |
| 与「AgentFlow 构建」关系 | 本模块只管"出提示词 + 登记结果"；若要继续改图/发布新版本，可去「AgentFlow 构建」用同一 workflowId 迭代 |
