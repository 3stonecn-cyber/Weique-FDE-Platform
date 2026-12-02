---
name: agentflow-builder
description: >-
  编程式构建自研 AgentFlow 平台（http://192.168.1.117:1881）的 WorkFlow / Chatbot / SubAgent 工作流。
  覆盖：需求分析 → 流程设计 → DSL 生成 → 静态校验 → 发布 → 调试验证；并行分项（parallel）/ 聚合（aggregate）/ 多路收尾（condition + 多 end）/ 子流程绑定；转人工判定、交付检查清单与实战复盘。v1.2
  当用户要求「新建 / 修改 / 优化 / 审查 AgentFlow 工作流」「编写文书模板」「调试工作流」时使用本技能。
---

# AgentFlow 工作流构建技能

> 本技能封装了在自研 AgentFlow 平台上**编程式（非 UI 拖拽）**构建工作流的完整方法，
> 由多个真实项目（脱敏、评查、公文撰写、财产刑执行、动火审查、知识图谱、文书优化）沉淀而成。

---

## 1. 何时使用

- 用户要求新建一个 WorkFlow / Chatbot / SubAgent 工作流；
- 用户给了「名称/编号/类型/描述/标签 + 功能要求」这类结构化需求；
- 需要生成文书模板（doc_render 用的 .docx 模板）；
- 需要调试、修复、优化已有工作流；
- 需要把自然语言需求自动转成可发布的 DSL。

### 1.1 什么时候**不要**用 AI 建（转人工）

| 情形 | 原因 | 建议做法 |
|---|---|---|
| 节点 > 30，且 parallel / condition / loop 三类控制流混用 | 结构错误率高，改一处动全身 | 人工在平台画布搭骨架，AI 只补脚本与提示词 |
| N 路并行、N 由业务数据决定（如"19 个审查项各跑一次"） | 当前编译器不产 fanout 结构 | 人工搭 parallel + aggregate，AI 写分支内脚本 |
| 多 end 收尾（N 项各一个 end） | 条件与手柄必须一一对应，极易错位 | 人工搭 |
| 同一子流程多版本并存、需强绑定 | 版本错配会静默跑旧版 | 人工确认版本号，AI 补参数 |
| 依赖平台未支持的节点类型或字段 | 无法静态校验 | 人工 + 平台方确认后再做 |

**判定口诀：线性 / 单分支 → AI 建；多分叉 / 多收尾 → 人工搭架 + AI 填内容。**

---

## 2. 核心方法（四步法）

```
① 创建应用（POST /api/workflows）        → workflowId
② 写入 DSL（PUT /api/workflows/{id}/draft）→ 一次性提交整图
③ 发布（POST /api/workflows/{id}/publish）
④ 验证（POST /api/workflows/debug → SSE；人工节点再 resume）
```

**关键原则**：
- DSL 是**整图覆盖式**提交（PUT draft），非增量编辑；每次修改都要重新提交整份 `dslContent`。
- **LLM 只做语义（写提示词/脚本），结构由代码确定性生成**；不要让模型直接吐 DSL。
- **先校验、后提交；先验证、后交付。**

---

## 3. 平台参考

### 3.1 认证

```http
POST /api/auth/login   {"username":"admin","password":"admin123"}
→ {"code":200,"data":{"token":"<JWT>"}}
```
后续所有请求带 `Authorization: Bearer <token>`；`Content-Type: application/json`。

### 3.2 工作流 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/workflows?pageNo=1&pageSize=100` | 列表，`data.records[]` |
| GET | `/api/workflows/{id}` | 详情，含 `dslContent`(字符串)、`category`、`publishedVersion` |
| GET | `/api/workflows/{id}/versions` | 版本列表 |
| POST | `/api/workflows` | 创建，见下 |
| PUT | `/api/workflows/{id}/draft` | 写 DSL：`{"dslContent":"<JSON字符串>"}` |
| POST | `/api/workflows/{id}/publish` | 发布 `{}` |

**创建 body**：
```json
{
  "name":"材料脱敏",
  "workflowCode":"test03_pxl_1",   // 必须 ^[A-Za-z][A-Za-z0-9_-]{2,63}$
  "category":2,                     // 1=WorkFlow, 2=Chatbot
  "folderId":null,
  "visibility":1,                   // 1=共享
  "description":"Agent自动构建，..."
}
```

### 3.3 文书模板 API

```http
POST /api/doc-templates/parse    (multipart: file + llmConfigId)
→ {templateFileUrl, templateStorageId, variableFields[], jsonSchema}

POST /api/doc-templates/confirm
{name, templateFileUrl, templateStorageId, variableFields, jsonSchema}
→ {"data":{"id":"<templateId>"}}

POST /api/doc-templates/{id}/re-upload/parse    (更新模板)
POST /api/doc-templates/{id}/re-upload/confirm
```
**坑**：multipart 必须带正确 MIME `application/vnd.openxmlformats-officedocument.wordprocessingml.document`，否则报 `content type must not be null`。

### 3.4 标签 API

```http
GET /api/tags                      → data 为纯数组（非 records）
PUT /api/tags/workflow/{id}  {"tagIds":["..."]}
```
注意：标签列表接口返回 `data: []`，而工作流列表返回 `data.records`，**各接口响应结构不一致**，适配时逐接口确认。

### 3.5 调试验证 API

```http
POST /api/workflows/debug  {"workflowId":"...","inputs":{"query":"...","fileIds":[]}}
→ SSE 流（含 workflowRunId）

POST /api/chatbot/conversations/resume
{"workflowRunId":"...","nodeId":"human-xxx","action":"confirm",
 "formData":{...},"executionMode":"debug","workflowId":"..."}
→ SSE 流（后续所有节点）
```

---

## 4. DSL 结构

### 4.1 顶层

```json
{
  "nodes": [ ... ],
  "edges": [ ... ],
  "globalVariables": [],
  "metadata": { "name": "..." }
}
```

### 4.2 节点

```json
{"id":"script-merge","type":"script","name":"合并替换",
 "position":{"x":1200,"y":0}, "data":{...}}
```
`id` 全图唯一，被变量引用使用。

### 4.3 边与句柄

```json
{"id":"e6","source":"human-req","target":"script-regex","sourceHandle":"source-0"}
```
- `condition`：`source-0`(IF) / `source-1`(ELIF) / `source-2`(ELSE)
- `human`：出边**必须显式** `"sourceHandle":"source-0"`，否则续跑停在人工节点
- 普通节点：`source-0` 或省略

### 4.4 变量引用

| 形式 | 含义 |
|---|---|
| `${nodeId.field}` | 引用节点输出字段 |
| `${loopId.loop.item}` | 循环当前项 |
| `${env.userId}` | 环境变量 |
| `${sys.query}` / `${sys.files}` | 系统变量 |

---

## 5. 节点 schema（常用全量）

### start
```json
{"inputs":[{"name":"query","type":"string","required":false},
           {"name":"fileIds","type":"array","required":false},
           {"name":"caseId","type":"string","required":true}]}
```

### end（仅 WorkFlow/SubAgent）
```json
{"outputs":[{"name":"result","type":"string","value":"${script-x.result}"}]}
```

### llm
```json
{
  "model":"2104821940551671809",
  "modelParamValues":{"temperature":{"value":"0.1","enabled":true},
                      "max_tokens":{"value":"16384","enabled":true}},
  "messages":[{"role":"system","content":"..."},{"role":"user","content":"...${script-x.text}..."}],
  "responseFormat":{"type":"json_object"},       // 或 "text"
  "errorStrategy":{"type":"continue"},            // 截断/失败继续，不中断
  "replyMessage":{"enabled":true,"template":"${llm-x.result}"}  // 流式到对话
}
```
**temperature 预设**：抽取类 0.1、写作优化类 0.4。

### script
```json
{
  "inputParams":[{"name":"material","value":"${script-combine.material}"}],
  "outputParams":[{"name":"result","type":"string"}],
  "script":"function main({ material }) { return { result: material }; }"
}
```
**必须 `return { ... }` 内联对象**；`outputParams` 与 return 键一致。

**return 键的精确规则（校验器语义，实测）**

- 校验器只比对 `return { … }` 的**顶层键**与 `outputParams[].name`；
- 值可以是嵌套对象/数组（`result: {}` 合法），**不会**影响判定；
- 支持 ES6 简写（`return { result, code }`）；
- 字符串里出现 `{` `}` `:` 不会干扰（采集时已跳过字符串字面量）；
- **少任何一个顶层键 → `SCRIPT_OUTPUT_MISMATCH`（阻断）**。

**防御性写法（分项脚本/多入参脚本必备）**

```js
function main({ items, config }) {
  function parse(v, label) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { throw new Error(label + ' JSON 格式错误'); } }
    return v;
  }
  function valid(v) { return typeof v === 'string' && v.trim() && !/^(null|undefined)$/i.test(v.trim()); }
  var list = parse(items, '审查项');
  if (!Array.isArray(list) || !list.length) throw new Error('审查项必须为非空数组');
  // …业务…
  return { result: r, code: c, items: list };   // 键必须与 outputParams 完全一致
}
```

**要点**：把"空值/格式/数量不一致"全部显式 throw，让失败停在脚本而不是流到下游产生错位数据。

### api
```json
{"apiType":"system","apiId":"...","apiName":"...","pathOverride":"/xxx",
 "body":"{\"caseId\":\"${start.caseId}\"}"}
```

### loop（循环，常用于附件 OCR）
```json
{
  "loopType":"data","arrayVariableName":"${start.fileIds}","count":1,
  "workflowId":"2110617518405574657","versionId":"...","versionNumber":11,
  "workflowName":"artoo-获取文件ocr","trackLatest":true,
  "inputParams":[{"name":"fileId","type":"string","value":"${loop-ocr.loop.item}"},
                 {"name":"userId","type":"string","value":"${env.userId}"}],
  "outputVars":[{"name":"result","sourceVar":"result","type":"string"}],
  "breakCondition":{"enabled":false,"logic":"and","rules":[]}
}
```

### condition
```json
{"conditions":[
  {"rules":[{"variable":"${script-x.hasMaterial}","operator":"equals","value":"1"}],"logic":"and"},
  {"rules":[],"logic":"and"}   // 末条留空 = ELSE
]}
```

### human（人工交互）
```json
{
  "formItems":[
    {"label":"预览","code":"preview","type":"DISPLAY","defaultValue":"${script-x.preview}"},
    {"label":"强度","code":"strength","type":"SELECT","required":true,
     "staticOptions":[{"label":"标准","value":"standard"}]},
    {"label":"补充","code":"extra","type":"TEXTAREA","required":false}
  ],
  "actions":[{"label":"开始","value":"confirm","variant":"primary"}]
}
```
**SELECT 的 `staticOptions` 必须是 `[{label,value}]` 对象数组**（字符串会导致整个表单渲染为空）。
字段类型：`INPUT/TEXTAREA/SELECT/RADIO/CHECKBOX/FILE_UPLOAD/DISPLAY`。

### doc_render（仅 Chatbot）
```json
{"renderMode":"variable_mapping","templateId":"...",
 "outputFileName":"脱敏后文件",     // 静态字符串，不解析变量
 "fieldMappings":{"title":"...","body":"${script-x.body}"}}
```

### reply（仅 Chatbot）
```json
{"content":"## 标题\n\n${script-x.stats}"}   // 支持 Markdown
```

### sub_workflow
```json
{"workflowId":"...","versionId":"...","inputParams":[...],"outputParams":[...]}
```

---

## 6. 三种应用类型差异

| 维度 | WorkFlow(1) | Chatbot(2) | SubAgent |
|---|---|---|---|
| 终端 | 必须 `end` | 无 end，`reply`/`doc_render` | `end` 输出 |
| 文件上传 | start.fileIds | start.fileIds | 调用方传参 |
| 人机交互 | 少见 | 核心 | 无 |
| doc_render | 不支持 | 支持 | 不支持 |
| 流式 | 无 | `replyMessage`/`reply` | 无 |

---

## 7. 校验规则（提交前必过）

| # | 规则 |
|---|---|
| V1 | 图无环 |
| V2 | 边端点存在 |
| V3 | 非终端节点有出边 |
| V4 | Chatbot 无 end；WorkFlow 有 end |
| V5 | human/condition 出边带 sourceHandle |
| V6 | 变量引用 `${id.field}` 的 id/field 存在 |
| V7 | script.outputParams ↔ return 键一致 |
| V8 | SELECT staticOptions 为 [{label,value}] |
| V9 | loop.workflowId 可查版本 |
| V10 | doc_render.templateId 存在、fieldMappings 覆盖模板字段 |
| V11 | workflowCode 正则 `^[A-Za-z][A-Za-z0-9_-]{2,63}$` |
| V12 | outputFileName 不含 `${` |
| V13 | 条件末条 rules:[] |

---

## 8. 验证方法

```python
# 1) 生成 2-3 个测试用例（文本 / 附件 / 空材料）
# 2) debug → runId
# 3) 对 human 节点自动 resume（SELECT 取首项、INPUT 取空）
# 4) SSE 解析：node_finished / workflow_finished / doc_render_finished
# 5) 断言：workflow_finished.status == success；关键字段非空；文书可下载
```

---

## 9. 避坑清单（14 条）

1. Chatbot 用 `end` → 报错；改 `reply`/`doc_render`
2. 多入边节点 → 引擎不支持
3. 人工节点出边缺 `sourceHandle:"source-0"` → 续跑停在人工节点
4. SELECT `staticOptions` 用字符串 → 表单渲染为空
5. `outputFileName` 用 `${...}` → 文件名变字面量
6. `doc_render` 想局部着色 → 整段同色；每个颜色独立占位符
7. `script` 用 `return variable` → 静态检查报错
8. LLM 输出 JSON 含未转义引号 → 解析失败；改竖线/标记分隔
9. LLM 超 max_tokens → 节点 failed；提高上限 + `errorStrategy:continue`
10. workflowCode 用中文 → 400
11. 模板上传缺 MIME → `content type must not be null`
12. 变量引用拼写/大小写 → 解析为空
13. 条件末条不空 → 无 ELSE
14. loop 子流程 versionId 过期 → 用 `trackLatest:true`
15. `parallel` 出边数与 `branches.length` 不等 → 分支静默丢弃；两者必须相等
16. 多个分支直连同一个 `end` → 多入边不被支持；每个分支用**独立 end**
17. `condition` 条件数 ≠ 出边数 → 第 N 条分支永远走不到；数量必须相等
18. `sub_workflow` 的 `workflowId` 与 `versionId` 不同源 → 线上可能跑错版本
19. 脚本里 `return { result: {}, code: x }` 曾被误报缺键（**已修复**，现在嵌套合法）
20. 带 `format:'wmc-dsl'` 且 nodes 在顶层导入曾丢图（**已修复**，两种形态都兼容）
21. 分项脚本里"数量不一致"未做断言 → 结果与来源错位，溯源全错；必须 throw
22. 清洗脚本只按 `result` 合并、忽略 `sourcedocument` → 前端溯源丢失

---

## 10. 复用模式库

### 10.1 通用骨架：附件 OCR + 条件 + 人工 + LLM + 渲染（脱敏/审查/优化通用）

```
start(query,fileIds)
 → loop-ocr（复用 artoo-获取文件ocr，fileId=${loop.loop.item}, userId=${env.userId}）
 → script-combine（合并 query + OCR → material/hasMaterial/preview）
 → condition（hasMaterial=='1'）
     ├─ source-0 有材料 → human-config（DISPLAY预览 + SELECT参数 + TEXTAREA补充）
     │      → llm（业务处理）
     │      → script-format（整理/汇总）
     │      → reply-summary（小结，Markdown）
     │      → doc-render（文件）
     │      → reply-done
     └─ source-1 无材料 → reply-need-material
```

**两场景输入**：query（文本）+ fileIds（附件）同时支持，合并脚本统一处理。

### 10.2 分级审查模式（动火作业票）

- 审查清单内置到 LLM 提示词（大项+小项+条款）；
- 评价四级：不合格/提醒/合格/无法判断；
- LLM 输出用**竖线分隔行**：`编号|名称|评价|条款|问题|建议`；
- 汇总脚本按评价分级；报告模板给不合格粉底、提醒黄底。

### 10.3 脱敏模式（两级：正则 + LLM）

- 正则预脱敏（身份证/手机/银行卡/车牌等固定格式）；
- LLM 语义识别（姓名/单位/地点等 13 类）；
- 案号保留结构（字母哨兵保护年份，避免 `\d+` 二次遮蔽）。

### 10.4 知识图谱模式（规则 + LLM + 对齐）

- 内置本体（实体字典 + 别名表）；
- 抽取结果与本体对齐（精确/别名/包含/LLM映射/新增）；
- 输出图谱 JSON + 统计 + 版本。

---

## 11. 提示词工程要点

| 场景 | 输出格式 | 说明 |
|---|---|---|
| 长文本非结构化 | 【标记】分隔（如【优化后正文】【修改说明】） | 最稳，规避 JSON 转义 |
| 逐项结构化 | 竖线分隔行 | 每行一条，split('|') 解析 |
| 严格字段 | JSON 数组 | 必须加"不要用英文双引号"约束 + 解析降级 |

- 脚本解析时先 `replace(/```json|```/g,'')` 去围栏，再取片段；
- JSON.parse 失败要降级空数组，不中断；
- 替换类任务按 surface **长度降序**，避免子串误伤。

---

## 12. 安全与规范

- 凭据（token）不落库、不打印；
- 敏感材料内容仅用于处理，不写入日志；
- 每次 publish 记录版本，便于回滚；
- 文档正文字体遵循公文规范（标题二号小标宋、正文三号仿宋、首行缩进 2 字）。

---

## 附：最小可复现清单

```text
1. 登录拿 token
2. 查编号是否占用（GET /api/workflows 遍历）
3. 创建应用（POST /api/workflows）
4. 生成/复用文书模板（parse + confirm）
5. 写 DSL（PUT draft，整图覆盖）
6. 发布（POST publish）
7. 打标签（GET /api/tags + PUT /api/tags/workflow/{id}）
8. 验证（debug + resume + SSE 断言）
```

---

# 附录 B · 并行分项 / 聚合 / 多路收尾（v1.1 新增）

> 适用场景：一份材料按 N 个"审查项/分项/维度"并行处理，最后汇总并按选择收尾。
> 典型实例：证据审查 19 项（parallel 19 路 → 19 个 sub_workflow → aggregate → condition 20 路 → 20 个 end）。

## B.1 parallel（并行分支）

```jsonc
{
  "id": "parallel-1", "type": "parallel", "name": "19项分流",
  "data": { "branches": [ { "name": "2.1 物证审查" }, { "name": "3.1 ..." } ] }  // 仅 name，顺序即手柄顺序
}
```

**硬规则**
1. `branches.length` **必须等于**该节点的出边数量；
2. 出边 `sourceHandle` 从 `source-0` 起**按 branches 顺序**编号，不得跳号；
3. 每条出边只接**一个**下游节点（通常是 `sub_workflow`），分支之间**禁止交叉连线**；
4. 分支末端必须汇入**同一个 `aggregate`**（不能直连 end）。

## B.2 aggregate（聚合）

```jsonc
{ "id": "aggregate-1", "type": "aggregate", "name": "等待19项返回",
  "data": { "strategy": "all" } }   // all=等全部分支；any=任一完成即继续
```

**硬规则**
1. `aggregate` 是**唯一允许多入边**的节点；入边数应等于上游分支数；
2. 出边 `sourceHandle: "source-0"`，接清洗/汇总脚本；
3. `strategy` 用 `all` 时，任一分支失败会阻塞（需在上游子流程内做容错）。

## B.3 condition + 多 end（多路收尾）

```jsonc
{ "id": "cond-1", "type": "condition",
  "data": { "conditions": [ { "rules": [{ "variable": "${script-5.singleCode}", "operator": "equals", "value": "wz" }], "logic": "and" }, ... , { "rules": [], "logic": "and" } ] } }
```

**硬规则**
1. `conditions.length` **必须等于**出边数量；第 i 个条件对应 `sourceHandle: "source-i"`；
2. 每个分支接**独立的 end 节点**（N 个条件 → N 个 end），**不要**让多个分支指向同一个 end（多入边只有 aggregate 支持）；
3. 最后一个"兜底"条件写成 `{ "rules": [], "logic": "and" }`（等价 else），对应"全部/多项结果"的 end；
4. **Chatbot 不允许 end**，多路收尾只能用 `reply` 节点分叉（reply 支持多出边吗？不支持 → Chatbot 场景改为单 reply + 前端按字段判读）。

## B.4 sub_workflow（子流程调用）绑定规范

```jsonc
{
  "id": "sub-wz", "type": "sub_workflow", "name": "2.1 物证审查",
  "data": {
    "workflowId": "2109852930013650946",
    "versionId": "2109853077149835265",
    "versionNumber": 1,
    "trackLatest": true,
    "inputParams": [ { "name": "reviewCode", "type": "string", "value": "2.1" } ],
    "outputVars": [ { "name": "result", "sourceVar": "result", "type": "string" } ]
  }
}
```

**硬规则**
1. `workflowId` / `versionId` / `versionNumber` **三者必须来自同一次真实查询**，不得混用不同版本；
2. `trackLatest: true` 时以平台最新发布版为准，但 `versionNumber` 仍要写成当前真实值；
3. `inputParams[].value` 支持两种：字面量（如 `"2.9"`）或变量引用 `"${nodeId.field}"`；
4. `outputVars[].sourceVar` 是**子流程内部的输出名**，`name` 是**本节点的输出名**，二者可以不同；
5. 同一子流程被 N 个节点调用时，只需保证 `workflowId/versionId` 一致，`reviewCode` 等入参各异。

## B.5 「分项并行」标准骨架（复制即用）

```
start → 校验分项(script, 产出 reviewCodes + chosen_* 标志)
      → 准备检索词(script, 产出 fileName + config)
      → 取材接口(api)
      → 整理材料(script, 按规则归类)
      → 共享前置(loop 子流程, 每文件一次)
      → 解析前置结果(script)
      → parallel(N) → sub_workflow × N → aggregate(all)
      → 清洗汇总(script, 输出 result + singleCode + sources)
      → condition(N+1) → end × N + end(全部)
```

**自检清单**
- [ ] `parallel.branches.length == parallel 出边数 == aggregate 入边数`
- [ ] `condition.conditions.length == condition 出边数 == end 节点数`
- [ ] 每个 `sub_workflow` 的 versionId 能在平台查到对应版本
- [ ] 清洗脚本的 `outputParams` 与 `return {}` 顶层键完全一致（含嵌套对象也算顶层键）
- [ ] 多入边只出现在 `aggregate`；`end` 只有一条入边

---

# 附录 C · 实战复盘：19 项证据审查（复杂结构 → 人工为主）

> 案例规模：**50 节点 / 67 条边**（等价重建实测，校验 **0 阻断**）。
> 结论先行：**这类结构走人工搭架，AI 只写脚本与提示词**（见 §1.1）。

## C.1 结构分解

| 层 | 节点 | 说明 |
|---|---|---|
| 前置（串行 6 节点） | start → 校验审查项(script) → 准备取材名称(script) → 批量材料匹配(api) → 整理文件(script) → 共享 OCR(loop) → 解析 OCR(script) | 一次性准备共享上下文 |
| 主体（并行） | parallel(19 分支) → sub_workflow × 19 → aggregate(all) | 每项一次子流程，入参仅 reviewCode 不同 |
| 收尾 | 清洗汇总(script) → condition(20 路) → end × 19 + end(全部) | 单选只回该项；多选回全部 |

另有一条并行支线：被害人线索初筛 → 逐份模型提取 → 两轮合并 → **引文姓名校正** → **严格复核**（7 节点小流水线）。

## C.2 三个值得抄的脚本设计

**① 把"配置"当数据输出（准备取材名称）**
```
输出仅 2 个：fileName（检索词串） + materialConfig（19 条规则全量）
```
- 好处：下游脚本用同一份配置做"文件名 → 分项归类"，规则改一处全链生效；
- 附带产出 `queryMappings`（原始 pattern → 实际检索 token），解决"括号/空格差异查不到"。

**② 一对多标志位（校验审查项）**
```
输出：reviewCodes(数组) + 19 × chosen_<key>('1' / '')
```
- 好处：下游 sub_workflow 用 `${script.chosen_x}` 做"是否选中"，无需再判断数组包含；
- 手柄规划简单，条件分支直接映射。

**③ 结果与来源成对传递（清洗汇总）**
```
每项输入成对：r_<key>（正文） + s_<key>（来源数组）
输出：result(按项) + singleCode + singleResult + sourcedocument(去重)
```
- 好处：前端可按项溯源；单选时只保留该项，避免多返回。

## C.3 这类结构的坑（都踩过）

| 坑 | 后果 | 规避 |
|---|---|---|
| parallel 分支数 ≠ 出边数 | 分支静默丢弃 | 生成后断言三者相等 |
| 多分支连同一个 end | 多入边不支持 | 每分支独立 end |
| 子流程 versionId 与 workflowId 不同源 | 线上跑错版本 | 同一次查询取值 |
| OCR 返回数量 ≠ 文件数 | 结果与文件错位，溯源全错 | 脚本内 `throw`，不静默继续 |
| 只合并 result 不合并 sourcedocument | 溯源丢失 | 成对处理 |

---

# 附录 D · 交付前检查清单

## D.1 结构
- [ ] Chatbot 无 `end`；WorkFlow/SubAgent 有且仅有结束节点
- [ ] 每条边都有 `sourceHandle`（human/condition/parallel 必填 `source-N`）
- [ ] 多入边**只**出现在 `aggregate`
- [ ] `parallel.branches.length == 出边数 == aggregate 入边数`
- [ ] `condition.conditions.length == 出边数 == end 数`
- [ ] 无环（除 loop 节点的内部循环）

## D.2 脚本
- [ ] `return { … }` 内联，顶层键与 `outputParams` **完全一致**
- [ ] 空值/数量不一致/格式错误都有 `throw`，不静默
- [ ] 不使用 `Date.now()` 等非确定性来源做业务判断

## D.3 变量
- [ ] 所有 `${node.field}` 的 node 存在，field 是该节点真实输出
- [ ] `doc_render.outputFileName` 是**静态字符串**，不含变量
- [ ] loop 内引用用 `${loop-xxx.loop.item}`，循环外不要用

## D.4 平台约束
- [ ] `workflowCode` 符合 `^[A-Za-z][A-Za-z0-9_-]{2,63}$`
- [ ] SELECT 的 `staticOptions` 是**对象数组** `[{label,value}]`
- [ ] `sub_workflow` 的 `workflowId/versionId/versionNumber` 同源且存在
- [ ] LLM 节点 `max_tokens` 足够，长输出配 `errorStrategy:continue`

## D.5 验证
- [ ] 至少 3 个用例：正常文本 / 附件 / 空输入
- [ ] `workflow_finished.status == success`
- [ ] 关键输出字段非空
- [ ] 有文书时 `GET docUrl` 返回 **HTTP 200**
- [ ] 失败时错误信息可定位到节点

---

# 附录 E · 版本记录

| 版本 | 变更 |
|---|---|
| v1.0 | 初版：四步法、节点 schema、校验、验证、避坑 14 条、复用模式 4 类 |
| v1.1 | 新增附录 B（parallel / aggregate / 多 end / sub_workflow 绑定 + 分项并行骨架） |
| v1.2 | 新增 §1.1 转人工判定；补充 script return 精确规则与防御性写法；避坑扩至 22 条；新增附录 C（19 项实战复盘）、附录 D（交付检查清单） |
