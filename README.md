# 智能体 1.0 → 2.0 工作流迁移控制台

将「智能体 1.0」的 BPM 流程（ApiNode / ModelNode / ScriptNode / 子流程 / 循环等）批量迁移为「智能体 2.0」工作流（start / api / llm / script / sub_workflow / loop / condition 等）的可视化控制台产品。支持清单化管理、试运行（Dry-Run）预演、断点续跑、读回校验、新旧系统对比测试与六类报表导出。界面面向基础一般的操作者做了通俗化设计（术语速查、逐项说明、下一步提示），并支持子路径部署与 iframe 嵌入平台管理系统。

## 能力总览

- **双系统配置**：1.0 / 2.0 地址、账号、密码分别配置，连通性一键测试（含耗时 / 验证码登录）；密码本地加密落盘、接口返回掩码，日志全量脱敏
- **Excel 清单**：模板导出 → 填写上传 → 表头校验 → 逐行校验（通过 / 警告 / 失败）→ 预览确认 → 部分导入，非法行不阻断并产出「导入错误报告.xlsx」
- **1.0 流程选择器**：流程清单页「从 1.0 选择流程」支持按编码/名称/id 搜索、按编码前缀筛选、最近使用（本地记忆 8 条）、粘贴流程 id 直接读取校验（显示节点/边数与未知类型），一键加入清单
- **源流程读取（双模式）**：迁移前选择读源模式——**原有模式**走 1.0 接口按流程 id 读取（`GET /bpm/aiBpmModel/getInfoById?rowId=...`，参数名必须是 `rowId`，需 1.0 token/验证码）；**DSL 模式**直接上传 1.0 工作流「导出JSON」得到的 flowData 文件（`{nodes, edges}`），免 1.0 登录。切换回原有模式会清空已上传 JSON，可随时重传
- **转换引擎**：节点类型映射（StartNode→start、EndNode→end、ApiNode→api、ModelNode→llm、ScriptNode→script、SubProcessNode→sub_workflow、loop→loop+循环体子流程、JudgeNode→condition、KnowledgeNode→knowledge、PluginNode→toolset）；id 规则 `{2.0type}-{1.0code 去类型前缀}`；变量重写（bizVars / svcVars / 残留变量告警）；输出名约定 script→response、api→body、llm→result、sub_workflow→result、loop→result；脚本 `function main({...})` + inputParams 接线（start 输入按 key 命中，其余显式边优先、数据依赖边其次，未接线告警），并自动把 `return 表达式` 包装为 `return { response: ... }`，满足 2.0 输出参数校验
- **2.0 图结构适配**：2.0 没有网关节点，转换时按入度/出度自动改写——扇出网关 → **并行节点**（`branches` 数量与分支数一致，出边带 `source-0/1/2...`），扇入网关 → **聚合节点**（`strategy: all`），单进单出网关折叠直连；同时删除绕过聚合节点的数据依赖边，避免并行分支提前汇合
- **历史节点清理**：1.0 允许非闭环流程，常残留没有连线的结束节点/孤立节点，2.0 发布校验会阻断。转换时从开始节点做可达性分析（变量引用视为在用），清理不可达节点并在告警与迁移说明中逐条注明
- **重新生成已发布工作流**：已发布流程可点「重新生成并发布（覆盖已发布画布）」，按最新转换规则重算并覆盖草稿、发布新版本；2.0 工作流与原版本历史保留，不删除工作流
- **依赖真实映射**：API/LLM/子流程/循环体定义抽取（内联或引用 1.0 已注册配置）；服务地址按 host 分别匹配、禁止共用；method+url 去重复用；拿不到定义降级为 `[待补全]` 占位；映射预览支持人工确认/编辑待写字段；创建后读回校验（method/path/url/serviceAddressId 等）
- **2.0 LLM 直接复用**：LLM 节点优先接取 2.0 已存在的 LLM 配置（生产环境可用，不盲目新建）。优先级：映射预览人工指定（「2.0 大模型」下拉改选/强制新建）> 系统配置「模型匹配」> 本地依赖登记表 > 相似度自动匹配（名称精确/包含 ≥85 分）> 新建占位（列入待回填）
- **写入流水线 9 阶段**：read_source → parse → extract_deps → match_address → create_deps → create_workflow → save_draft → publish → verify，SSE 实时推送，阶段时间线含耗时 / HTTP / 业务 code / 原始响应预览
- **迁移前完整性检查（Preflight）**：把复用的 2.0 子流程占位（节点数 ≤2、名称带 `[待补全]`、仅 start/end）、子流程未发布、LLM/API 占位与字段缺失、1.0 模型参数被丢弃、DSL 未回填依赖、空 apiId/model、残留变量等集中为「阻断 / 提醒 / 信息」清单；占位子流程在映射预览下方标红，正式写入前需二次确认
- **丢弃参数可追溯**：1.0 模型参数（如 `stop`、`top_k`）未被 2.0 配置接收时，在映射预览的「迁移前检查」逐条列出参数名/值/原因，并写入转换告警
- **边展开审计**：映射预览提供「1.0 源边 ↔ 2.0 目标边」对照（匹配 / 新增 / 移除），网关改写、数据边绕行、不可达节点清理后可逐条核对分支语义，支持复制对照文本
- **双模式结果对比页**：对同一源流程的 1.0 读取产物与 DSL 产物做固化对比——源 JSON 哈希、2.0 画布节点/边多重集 diff、API/LLM/子流程依赖 diff、读回校验字段 diff（默认忽略 metadata.name 与节点 id/坐标），给出「一致 / 有差异」结论
- **测试产物治理**：按源流程聚合迁移记录，标记 2.0 工作流是否为测试产物（`is_test`），列出同一源流程的多个目标编码/工作流 id，并可复制清理清单；系统不会自动删除 2.0 工作流
- **试运行（Dry-Run）**：完整走查转换与依赖计划、零副作用（不创建任何 2.0 资源）
- **断点续跑**：失败后从对应阶段恢复（依赖已创建时从登记表回填），目标编码冲突自动加 `v2` 后缀
- **批量 SOP**：先读取全部源流程 → 统一重建依赖（跨流程去重）→ 逐条写入发布
- **对比测试**：运行接口模板可配置（`${workflowId}` / `${workflowCode}` / `${inputs}` / `${versionId}` 占位），未配置时禁用按钮（不臆造接口）；同输入双系统运行、响应并排、结构化 diff（新增/删除/变更/类型变化+相似度）、人工判定（一致 / 预期差异 / 需修复）+ 备注、历史留存可再跑、批量对比与一致率
- **报表导出**：流程清单、迁移结果、占位汇总、待回填清单、残留问题、对比记录六类 × XLSX / CSV（带 BOM）/ Markdown，文件名含生成时间与环境标识
- **生产直连**：默认连接真实 1.0 / 2.0 系统，界面不提供任何演示开关；仅开发/自动化测试可通过 `WMC_MOCK=1` 启动内置仿真

## 快速开始

> 第一次在新环境部署：先看 [docs/部署与首次配置.md](docs/部署与首次配置.md)（环境要求 → 启动 → 数据/密钥 → 首次配置 5 步 → 常见问题）。

```bash
# 要求 Node.js >= 22.5（内置 node:sqlite）
./start.sh          # 首次运行自动安装依赖、构建并启动，访问 http://127.0.0.1:4780
./start.sh demo     # 开发仿真模式启动并执行 E2E 自测（53 项检查，含 DSL 模式全链路，仅限测试）
./start.sh dev      # 开发模式（tsx watch + vite 热更新）
./start.sh rebuild  # 强制重新构建
```

自测产物输出在 `data/demo-out/`：流程清单模板.xlsx、导入错误报告.xlsx、六类报表.xlsx。

## 部署包（Windows / macOS / Linux）

打包一个**免安装离线包**（含构建产物与生产依赖，目标机器只需 Node ≥ 22.5）：

```bash
npm run package          # 输出 release/weique-fde-<版本>-universal.zip 与 .tar.gz
```

包内自带三平台启动脚本：`start.cmd`（Windows）、`start.command`（macOS 双击）、`start.sh`（Linux/macOS）。
三系统的解压、启动、后台常驻（systemd / launchd / NSSM）、HTTPS 反代与升级步骤见：
[docs/部署包使用说明.md](docs/部署包使用说明.md)。

## 部署与嵌入平台

控制台默认独立运行在 `http://127.0.0.1:4780/`，同时支持作为子应用挂到平台管理系统的子路径或 iframe 中。全部通过环境变量控制，无需改代码：

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` | `4780` | 监听端口 |
| `DATA_DIR` | `./data` | 数据库、密钥与导出文件目录（多实例部署时各自独立） |
| `BASE_PATH` | 空（根路径） | 子路径前缀，如 `/wmc`。访问 `http://host:4780/wmc/`；根路径 `/api` 仍保留兼容 |
| `CORS_ORIGIN` | 空（不发送 CORS 头） | 允许跨域调用的平台来源，多个用英文逗号分隔，`*` 表示全部 |
| `FRAME_ANCESTORS` | `*` | 允许嵌入本系统的 iframe 父页面来源（CSP `frame-ancestors`），生产建议填平台域名 |
| `WMC_MOCK` | 空 | **仅开发自测**：设为 `1` 时使用内置仿真，不连接真实系统；生产环境严禁设置 |

示例（部署到 `/wmc` 子路径，只允许平台 `http://portal.example.com` 嵌入与跨域）：

```bash
PORT=4780 BASE_PATH=/wmc \
CORS_ORIGIN=http://portal.example.com \
FRAME_ANCESTORS=http://portal.example.com \
./start.sh
```

宿主平台嵌入示例：

```html
<!-- 平台页面中嵌入；?embed=1 会隐藏左侧导航，只保留顶部导航，适合放在平台内容区 -->
<iframe
  src="http://migration-host:4780/wmc/?embed=1#/migrate"
  style="width:100%;height:720px;border:0"
  title="工作流迁移控制台"
></iframe>
```

嵌入模式说明：

- `?embed=1`：隐藏左侧栏与页面路径面包屑，只保留顶部导航，避免与平台导航重复；也可由宿主在页面加载前设置 `window.__WMC_CONFIG__ = { embed: true }`
- `window.__WMC_CONFIG__ = { apiBase: '/wmc' }`：当平台把前后端分离部署（前端静态资源在别处、API 在另一域名）时，用于指定 API 根路径；服务端在子路径部署时会自动注入，无需手工配置
- 前端资源使用相对路径（`./assets/...`），因此子路径、反向代理与 iframe 内均可正常加载；路由采用 hash（`#/migrate`），不需要服务端 rewrite 规则

## 目录结构

```
workflow-migration-console/
├── start.sh                    # 一键启动脚本
├── package.json
├── client/                     # React 18 + Vite 5 + TS 前端（无 UI 库，自定义 CSS）
│   ├── public/logo.svg         # 系统 LOGO / 浏览器图标
│   └── src/
│       ├── api.ts              # 接口封装与类型定义
│       ├── pages/              # Settings / Flows / Migration / Results / Compare / Audit 六页
│       └── components/         # ui.tsx（弹窗/提示/时间线）、Logo.tsx（品牌标识）
├── server/
│   ├── src/
│   │   ├── index.ts            # Express BFF 入口（端口 4780，静态前端 + SSE）
│   │   ├── routes.ts           # 全部 HTTP 路由
│   │   ├── constants.ts        # ★ 接口契约集中定义（现场替换点）
│   │   ├── auth.ts             # 登录 / token（仅内存）/ 401 自动重登重试 / 脱敏
│   │   ├── httpClient.ts       # 超时 / 指数退避重试 / 2.0 业务 code 解析
│   │   ├── db.ts               # SQLite（node:sqlite）持久化
│   │   ├── crypto.ts           # AES-256-GCM 密码加密（data/.wmc.key，权限 600）
│   │   ├── api10.ts / api20.ts # 1.0 读侧 / 2.0 写侧客户端
│   │   ├── converter/          # 转换引擎（mappers 策略 / engine / loopSplitter）
│   │   ├── deps/               # 依赖规划器（planner）+ 注册表（registry）
│   │   ├── pipeline/           # 9 阶段执行器 / 断点续跑 / 事件总线 / 预检 / 边审计 / 结果对比
│   │   ├── compare/            # 对比测试适配器 / diff / 相似度
│   │   ├── excel.ts / export.ts# 模板 / 导入校验 / 六类报表
│   │   ├── mock/               # 开发仿真系统（仅 WMC_MOCK=1 时启用）
│   │   └── tests/              # 转换引擎 / 图结构 / 脚本 / 规划器 / 预检 / 边审计 / 结果对比（57 项）
├── scripts/demo.mjs            # 开发仿真端到端自测脚本（53 项检查，含 DSL 模式全链路）
└── docs/操作手册.md            # 面向操作人员的分步手册
```

## 配置说明

首次进入「系统设置」页：

1. **环境标签**：报告文件名中的环境标识
2. **1.0 系统**：前端 / 后端地址、账号、密码（密码保存后仅显示掩码）
3. **2.0 系统**：服务地址、账号、密码、默认服务地址 id（未匹配到 host 的 API 占位时使用）
4. **模型匹配**：1.0 模型（如 `deepseek-chat`）↔ 2.0 LLM 配置（如 `DeepSeek-32B`）。点击「拉取模型列表」从两套系统读取候选（1.0 `POST /system/aiLlmProvider/grid`、2.0 `/api/llm-configs`），1.0 模型以**下拉框**选择（含名称/编码/分类），也可点「自动建议」按名称/编码相似度批量配对。迁移时 LLM 节点**直接复用** 2.0 已有 LLM 配置：命中「模型匹配」按映射替换；未配置匹配时按相似度自动匹配（≥85 分）；都不命中才新建占位并列入待回填报表。每个 LLM 节点还可在「映射预览」的「2.0 大模型」下拉中**人工改选**任一 2.0 已有配置或强制新建（覆盖一切自动逻辑，生产环境可控）
5. **运行接口模板**：对比测试所需的 1.0 / 2.0 运行接口（方法 / 路径模板 / 请求体模板 / 响应路径）。**未配置时对比测试按钮禁用**，绝不臆造接口
6. **通用**：超时 / 重试 / 并发 / 顺序对比开关

凭据存储：密码经 AES-256-GCM 加密写入 `data/wmc.db`（密钥 `data/.wmc.key`，权限 600）；登录 token 仅存内存，HTTP 401 时自动重登重试一次；所有日志输出经 `redact()` 脱敏，不打印 token / 密码。

## 硬契约（不可改写，见 server/src/constants.ts）

| 项目 | 约定 |
| --- | --- |
| 1.0 验证码 | `GET /sys/randomImage/{checkKey}` → `result` 为 `data:image` dataURL；登录 body 携带 `captcha` / `checkKey` |
| 1.0 登录 | `POST /sys/login`，token 取 `result.token` |
| 1.0 鉴权头 | `X-Access-Token`（业务请求另带 `X-Sign` / `X-TIMESTAMP` 签名，见下） |
| 1.0 签名 | `X-Sign` = MD5(按键排序的 query+body JSON 串 + signSecret).toUpperCase()，`signSecret` 复刻自 1.0 前端 JS（constants.ts 可改） |
| 2.0 登录 | `POST /api/auth/login`，token 取 `data.token` |
| 2.0 鉴权头 | `Authorization: Bearer <token>` |
| 2.0 建流 | `POST /api/workflows`，body: name / workflowCode / category=1 / folderId=null / visibility=0 / description |
| 2.0 存画布 | `PUT /api/workflows/{id}/draft`，body `{"dslContent":"<字符串化 DSL>"}` |
| 2.0 发布 | `POST /api/workflows/{id}/publish` |
| 2.0 版本 | `GET /api/workflows/{id}/versions` → `records[0].id` |
| 2.0 错误判定 | **业务错误也返回 HTTP 200，必须解析 body.code（200 / 400 / 999 / 401）** |

### 【待确认】接口清单（现场核对后改 constants.ts 即可，无需动业务代码）

| 接口 | 当前占位 | 说明 |
| --- | --- | --- |
| 1.0 API 配置列表 / 详情 | `GET /api/api-configs`、`/api/api-configs/{id}` | 用于回读 1.0「已注册 API」定义 |
| 2.0 API 配置创建 / 列表 | `POST|GET /api/api-configs` | 迁移时创建 API 依赖 |
| 2.0 LLM 配置创建 / 列表 | `POST|GET /api/llm-configs` | 迁移时创建 LLM 依赖；模型匹配候选来源 |
| 2.0 服务地址列表 | `GET /api/service-addresses` | host 匹配依赖此接口字段（id/name/url/host） |
| 2.0 文件夹 / API 分类 | `GET /api/folders`、`/api/api-categories` | 可选 |
| 1.0 / 2.0 运行接口 | 无默认值（禁用） | 在设置页按现场实际接口配置模板 |

> 已现场逆向确认：1.0 模型列表 = `POST /system/aiLlmProvider/grid`（body `{pages:{curPage,pageSize},searchName,supplierCode}`，响应 `result` 数组 / `total`），1.0 登录需验证码，业务请求需 `X-Sign` / `X-TIMESTAMP` 签名——均已按 1.0 前端 JS 复刻实现（见 server/src/sign.ts），无需改动。
>
> 已在真实 2.0 环境（192.168.1.117:1881）确认列表响应形状：`/api/workflows`、`/api/api-configs`、`/api/llm-configs` 为分页结构 `data.records`；`/api/service-addresses` 为 `data` 数组；`/api/api-categories` 为 `data.categories`。`pickList()`（server/src/api20.ts）已兼容以上形状。2.0 LLM 配置行字段：`{id, name, endpoint, modelName, modelParams, apiKey, status, ...}`。
>
> 已用真实 JC_08_22（flowData 1.0.json，43 节点 / 33 边）在真实 2.0 环境完成**全链路写入验证**：登录 → 建流 `POST /api/workflows`（响应 `{code:200, data:"<id 字符串>"}`，已兼容）→ 存草稿 `PUT /api/workflows/{id}/draft` → 发布 → 版本读取 → 读回校验（43/43 节点，边 56/33 含变量引用数据边）全部成功。11 个 API 依赖全部复用 2.0 已有配置（材料匹配×5 / OCR×5 / 罪名事实×1）、3 个 LLM 全部复用 DeepSeek-32B、子流程按编码复用、循环体子流程自动创建并发布。测试产物 `JC_08_22_TEST`（描述=迁移系统测试建立用）。

## 核心操作流

1. 「系统设置」→ 填地址账号密码 → 连通性测试
2. 「流程清单」→ 导出模板 → 填写上传 → 预览校验 → 确认入库（非法行看错误报告）
3. 「迁移执行」→ 工作流卡片选流程（卡片带状态/目标/2.0 id/版本/阶段/进度与区分色）→ 选择读源模式（原有模式 / DSL 模式，DSL 模式先上传 1.0「导出JSON」文件）→ ① 读取并转换（查看节点映射 / API 映射统计 / 告警；映射表与画布均带工作流身份条）→ 映射预览人工确认（LLM 节点可在「2.0 大模型」下拉改选 2.0 已有配置或强制新建）→ ② 试运行（不写入）→ ③ 正式迁移并发布 → 读回校验 + 阶段时间线 + 日志。已发布流程可点 ③ 下方的「重新生成并发布（覆盖已发布画布）」用最新规则重算并发布新版本。页面常驻，登录问题可在页内弹窗就地处理；批量执行有逐条队列，点击即可切换查看
4. 「结果与报表」→ 六类报表导出（占位 / 待回填 / 残留问题用于人工补全）
5. 「对比测试」→ 配置运行接口 → 输入 JSON → 运行对比 → 结构化 diff → 人工判定 + 备注 → 批量对比看一致率
6. 「结果对比」→ 选同一源流程的两条迁移（如 1.0 读取 / DSL）→ 查看源哈希、画布/依赖/校验差异 → 确认双模式一致
7. 「系统配置 → 测试产物治理」→ 查看同一源流程的多条迁移与 2.0 产物，标记/取消测试标记，复制清理清单；正式清理 2.0 工作流需另行人工确认
8. 修正后再测：修改 2.0 工作流或回填依赖后重新对比；断点续跑按钮用于执行中断的流程

> 界面左上角「? 使用指南」提供 5 步上手路径与 19 条术语速查；各页面中的「?」图标可点开查看当前概念/字段的通俗解释；每个操作区底部有「下一步」提示，不确定时先点「② 试运行」。

详见 [docs/操作手册.md](docs/操作手册.md)。

## 开发仿真（仅测试）

正式运行始终连接真实 1.0 / 2.0，界面与接口都不提供演示开关。仅当进程以 `WMC_MOCK=1` 启动时，请求才会路由到内存仿真系统（内置 `JC_08_22` 材料OCR流程与 2.0 仿真），用于无现场环境的开发与自动化测试。`POST /api/mock/reset` 仅在仿真模式下开放，用于重置测试数据。

> 切勿在生产服务器上设置 `WMC_MOCK=1`，否则会使用模拟数据而非真实系统。

## 测试

```bash
npm test                        # vitest：转换引擎 / 图结构 / 脚本 / 规划器 / 预检 / 边审计 / 结果对比（57 项）
WMC_MOCK=1 npm start            # 另开终端，以开发仿真模式启动
node scripts/demo.mjs           # 端到端自测（含 DSL 模式全链路，任一失败退出码 1）
./start.sh demo                 # 一步到位（自动设置 WMC_MOCK=1）
```

## API 一览（/api 前缀）

- 设置与连通性：`GET|PUT /settings`、`POST /test/connect`（body 含 `captcha`）、`GET /test/captcha`（1.0 登录验证码图片 + checkKey）
- 清单：`GET|POST /flows`、`PUT|DELETE /flows/:id`、`GET /export/template`、`POST /import/preview`、`POST /import/commit`、`GET /import/session/:id`、`GET /export/import-errors/:sessionId`
- 源读取：`PUT /flows/:id/source-mode`（v10 | dsl）、`POST /flows/:id/source-json`（multipart 上传 1.0 导出 JSON）、`POST /source/read`、`POST /source/upload`
- 迁移：`POST /migrate/prepare`、`GET /migrate/preview/:flowId`、`POST /migrate/confirm`、`POST /migrate/run`（dryRun / batch）、`POST /migrate/resume`、`GET /migrate/list`、`GET /migrate/by-flow/:flowId`、`GET /migrate/:id`、`GET /migrate/logs/:id`、`GET /deps`
- 对比：`GET|POST|DELETE /testcases`、`POST /compare/run`、`POST /compare/batch`、`GET /compare/records(/:id)`、`POST /compare/verdict`
- 1.0 流程选择：`GET /v10/flows`（编码/名称/分页）、`POST /source/read-by-id`（粘贴 id 探测）
- 结果审计：`GET /audit/candidates`、`GET /audit/migrations/compare?a=&b=`（源哈希 / 画布 / 依赖 / 校验 diff）
- 治理与运维：`GET /governance/duplicates`、`POST /governance/mark-test`、`GET /security/status`（密钥 / 密码存储 / 会话状态）
- 报表：`GET /export/:kind?fmt=xlsx|csv|md`（kind: flows / results / placeholders / to-fill / residual / compare）
- 其他：`GET /health`、`GET /events`（SSE）；开发仿真专用 `GET /mock/sample-flow`、`POST /mock/reset`（仅 `WMC_MOCK=1` 时可用）

## 安全说明

- 密码不明文落盘（AES-256-GCM + 密钥文件权限 600）；`GET /api/settings` 仅返回掩码
- 系统设置页「安全与密钥运维」直接展示密码存储形态（加密/明文/空）、密钥文件路径/权限/大小/指纹/创建时间、1.0 与 2.0 登录会话状态，并内置备份与轮换说明
- 日志 / SSE / 报表全文脱敏：token、password、Authorization 值一律替换为掩码；读源失败时保存的响应摘要同样脱敏，可一键复制诊断信息
- 真实环境请仅在内网使用，注意 `data/` 目录与导出报表的访问控制

## 已知限制与 TODO

1. 【待确认】接口（见上表）中 1.0 API 配置列表/详情与 1.0/2.0 运行接口仍未在真实环境确认；2.0 侧工作流/草稿/发布/版本/删除已真实验证。其余占位以文档约定实现，现场接入后按实际响应字段微调 `constants.ts` 与对应 `pickList` 取值路径
2. 2.0 DSL 的边 / 节点完整字段集（如条件分支的 case 结构、循环 items 表达式）按迁移提示词推断实现，并已用真实 JC_08_22 发布产物读回校准（43 节点 / 56 边，类型分布 start/llm/script/api/loop/sub_workflow/end 与 2.0 一致）；网关节点按「并行 + 聚合」转换后已用真实 JC_JB_022 验证（10 节点 / 12 边，并行 4 分支，聚合 strategy=all）
3. 转换引擎仅覆盖提示词列出的节点类型；未知类型节点降级为占位节点并告警（不丢失信息，在「残留问题」报表中列出）
4. 服务地址「禁止共用」策略：按 1.0 url 的 host 严格匹配 2.0 服务地址；未匹配时使用默认服务地址并置 `[待补全]` 告警，未做端口级合并规则
5. 对比测试的「一致」判定：长文本相似度 > 60% 辅助人工判定，最终以人工判定为准（产品要求，不自动下结论）
6. 子流程递归深度上限 3 层，超出终止并告警；1.0 子流程依赖 `subProcessId` 可读，读不到时降级为空占位子流程
7. 运行接口按模板直连适配；若现场有签名 / 时间戳等鉴权要求，需在 `server/src/compare/adapter.ts` 扩展
8. 前端为管理控制台形态（桌面浏览器优先），已适配 1000px / 720px 窄屏（侧栏收窄、表单与卡片纵向堆叠）；手机端仅保证可操作，不追求完整移动体验
9. 已知固定值：1.0 流程读取用 `getInfoById?rowId=...` 的 `metaInfo` 字段反序列化流程 JSON（传 `id=` 会返回 `result:null`，已按 1.0 前端 flowDesign 的实际参数修正）；如现场返回字段不同，改 `api10.ts` 即可
