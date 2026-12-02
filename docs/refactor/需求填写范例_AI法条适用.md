# 需求填写范例 · AI 法条适用（对应 DSL：AI法条适用）

> 用途：演示「AI 构建」模块里需求该怎么写——让 DSH 能一次建出多分支 + 并行 + 循环子流程的复杂工作流。
> 写法：**分流条件 → 每路数据来源 → 中间处理 → 子流程调用 → 输出结构 → 红线**，六段说清。

---

## 一、可直接粘贴的需求正文

**一、输入**
1. `query`（必填，string）：用户输入（案件描述或问题）
2. `userId`（选填，string）：用户ID，用于检索接口的鉴权头
3. `caseId`（选填，string）：案件编号，用于召回案件材料
4. `caseWordCode`（选填，string）：案字（如"民初""民终"），用于分流

**二、处理**

1. **按案字分流**（条件节点，三分支）：
   - 含「民初」→ 分支A（一审）
   - 含「民终」→ 分支B（二审）
   - 其余（如刑事）→ 分支C（兜底）

2. **分支A（民初，一审）**
   1. 调接口「根据案件 caseId 召回内容」（系统 API，路径覆写 `/api/external/retrieval/search`），
      请求体：`caseId=输入caseId`、`query="诉讼请求、答辩意见、事实与理由、代理意见、笔录"`、`mode="hybrid"`、`top_k=10`；
      请求头：`userId=输入userId`
   2. **精简**：解析返回（兼容 JSON 字符串、多层嵌套、```json 包裹），逐条取 `filename / content / child_content`；
      若 `child_content` 已被 `content` 完整包含（比较时忽略空白与中英文标点），则把该条 `child_content` 置空；
      输出一个 JSON 字符串（`{query, results[]}`）
   3. **法条匹配**：调大模型（temperature=0，max_tokens=10000），提示词要求：
      - 结合案件信息输出最适用的 **5 条**法条；
      - 无法推断案由时返回空数组 `[]`；
      - **只输出 JSON 字符串数组**，不要 Markdown、不要解释；
      - 每个元素格式为「法规名称 法条内容」，**禁止包含"第几条"等条号**。
   4. **解析**：把模型返回解析成数组（失败则空数组）
   5. **循环取精确法条**：对数组每一项调用子流程「根据内容获取精确法条」，
      入参 `contentTxt=当前项`、`userId=输入userId`
   6. **清洗去重**：对循环返回逐层解析（兼容 JSON 字符串 / 嵌套 / `inputParams` 包装 / ```json），
      取 `data.results[]`，每条取 `metadata` 的
      `law_name / article_label / chapter / validity_status_label / issuing_authority / publish_date / effective_date / expiry_date / effect_level / law_type / province / city`
      与 `filename`；正文优先 `child_content`、缺失时用 `content`；
      按 `"法律名||条号"`（条号缺失时用 `"法律名||正文"`）去重
   7. 输出 `provision`（数组）

3. **分支B（民终，二审）**
   与分支A 相同，仅两处差异：
   - 召回 `query="上诉请求、上诉事实与理由、答辩意见、代理意见、笔录"`
   - 精简阶段额外做**文书类型识别**（起诉状 / 上诉状 / 答辩状 / 代理意见 / 笔录 / 一审判决 / 二审判决），
     识别结果仅用于调试，输出仍只保留 `filename / content / child_content`

4. **分支C（其他，如刑事）**
   1. **三路并行召回**（并行节点，全部分支聚合后再继续）：
      - ① 诉状/申请书：`query="诉状、申请书、事实与理由"`，`top_k=5`
      - ② 庭审/审查笔录：`query="庭审、审查笔录"`，`top_k=5`
      - ③ 量刑建议：`query="量刑建议"`，`top_k=5`
      三路使用同一接口与同一 `userId` 请求头
   2. **聚合**：等待三路全部返回（`strategy=all`）
   3. **合并精简**：三路分别解析、去重 `child_content`，合并成一个 JSON（`query` + 合并后的 `results[]`）
   4. 之后与分支A 的第 3~7 步相同（法条匹配 → 解析 → 循环 → 清洗去重 → 输出）

5. 三个分支各自以独立结束节点输出 `provision`

**三、人工交互**
无。全流程自动执行；材料缺失时返回空数组而不是报错。

**四、输出**
- `provision`（array）：法条对象数组，每项字段：
  `law_name`、`article_label`、`chapter`、`content`、`validity_status_label`、
  `issuing_authority`、`publish_date`、`effective_date`、`expiry_date`、
  `effect_level`、`law_type`、`province`、`city`、`filename`

**五、约束**
1. 法条**只选最适用的 5 条**，不堆砌；
2. 模型**只输出 JSON 字符串数组**，不得包含 Markdown 代码块或解释文字；
3. 法条**按「法律名+条号」去重**，条号缺失时按「法律名+正文」去重；
4. 案件材料缺失、无法推断案由时，**返回空数组 `[]`**，不得编造；
5. 禁止在法条内容里保留"第X条"等条号；
6. 三条分支互不影响，任一路失败不阻断其他分支。

---

## 二、六条写法要点（比正文更重要）

| # | 要点 | 反例 → 正例 |
|---|---|---|
| 1 | **把"分流条件"写死** | ❌ "按案件类型分别处理" → ✅ "案字含「民初」走一审、含「民终」走二审、其余走兜底" |
| 2 | **每路写清数据从哪来** | ❌ "获取案件材料" → ✅ "调「根据案件 caseId 召回内容」接口，query=…、mode=hybrid、top_k=10" |
| 3 | **中间处理规则要可判定** | ❌ "整理一下材料" → ✅ "child_content 被 content 完整包含（忽略空白与标点）时置空" |
| 4 | **子流程要点名入参** | ❌ "再查一次法条" → ✅ "循环调用子流程「根据内容获取精确法条」，入参 contentTxt=当前项、userId=输入userId" |
| 5 | **输出结构列全字段** | ❌ "返回法条" → ✅ 列出 14 个字段名 |
| 6 | **红线单独一条** | ❌ 混在流程里 → ✅ "不得编造 / 只 5 条 / 只输出 JSON / 去重键是什么" |

---

## 三、这份需求会用到的节点能力

| 节点 | 出现位置 |
|---|---|
| start（4 个输入） | 入口 |
| condition（3 分支，含空规则兜底） | 分流 |
| api（系统 API + 路径覆写 + 请求头变量） | 三路召回 |
| parallel（3 分支）+ aggregate(all) | 分支C 并行召回 |
| script（多层 JSON 解析 / 去重 / 精简） | 每路都有 |
| llm（temperature 0、max_tokens 10000） | 法条匹配 |
| loop（数据循环 + 子流程） | 取精确法条 |
| end ×3（各自输出） | 三分支收尾 |

> 注意：这份流程有 **3 个结束节点**、**parallel + aggregate**、**3 个 loop**。
> 按产品边界，这类结构建议由 DSH 构建（AI 构建模块出提示词 + 校验门禁），或人工在 AgentFlow 画布搭骨架。

---

## 四、在 AI 构建模块里怎么填

| 字段 | 填写 |
|---|---|
| 名称 | AI法条适用 |
| 编号 | `ai_provision_match` |
| 类型 | **WorkFlow**（有 3 个 end，不能选 Chatbot） |
| 需求 | 粘贴上面「一、可直接粘贴的需求正文」 |
| 约定来源材料 | 召回接口（apiId `2092183637266055169`，路径覆写 `/api/external/retrieval/search`） |
| 约定要求 | 法条匹配模型（`2095409550811303937`）、子流程「根据内容获取精确法条」（`2049414291209109505` / v2） |
| 生成 | 先「AI 规范化」得到五段结构 → 再「合成完整提示词」→ 交 DSH 构建 |
