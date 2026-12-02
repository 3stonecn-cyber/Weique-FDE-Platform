# 需求录入增强、AI 优化描述与深空主题_交付报告

日期：2026-11-21
范围：AgentFlow 构建模块 + FDE 平台外壳 + 系统配置（模型节点）
需求来源（用户原话）：

> 用一句话描述需求（解析为结构化需求）
> 1、录入框太小
> 2、加个按钮，AI优化描述，可选择已配置的模型，利用AI模型进行优化需求。
>
> 顶部与背景太白了，改为 与 LOGO 深空蓝到靛紫相同风格，增加可视化。
> 添加深色界面，白色界面和深色界面可切换。

三项需求均已在交付前确认「未做过」，本次按要求全部实现。

## 一、需求录入框加大

- 「定义需求」第一步「② 用一句话描述需求」录入框由单行输入升级为大号多行文本框：
  - `client/src/pages/BuildPage.tsx`：`<textarea className="bd-nl-box" rows={5}>`，可垂直拖拽调整高度；
  - `client/src/styles-build.css`：`.bd-nl-box { min-height: 96px; line-height: 1.75; resize: vertical; }`。

## 二、AI 优化描述按钮（可选择已配置模型）

### 服务端（BFF）

- 新增 `POST /api/build/optimize-nl`（server/src/routes.ts）：
  - 入参 `{ text, modelId? }`；`text` 为空返回业务错误 400「请先输入需求描述」；
  - 模型解析：请求指定 `modelId` > 系统默认模型（`llmDefaultId`）> 首个启用配置；无任何模型时 400 提示到「系统配置 → 模型节点」添加；
  - 转发 2.0 模型「调用测试」接口（`CONTRACTS.v20.llmConfigs.test`【待确认】路径），系统提示词以 `【需求优化】` 开头并要求结构化改写、不虚构业务细节；
  - 返回 `{ optimized, modelId, modelName, latencyMs, engine: 'llm' }`；模型无有效返回时 502；
  - 全程复用既有密钥掩码/脱敏链路，回复不含任何密钥明文。

### Mock 仿真（无真实环境也可演示）

- `server/src/mock/mockSystem.ts`：LLM 调用测试处理器识别 `【需求优化】` 标记，用规则引擎做规范化整理（去「我想/我希望/请/帮我」等填充词、合并冗余标点、补句号、截 300 字），返回模型名、耗时与 token 用量，链路形态与真实调用一致。

### 客户端

- `client/src/pages/BuildPage.tsx`：
  - 录入框旁新增「AI 优化描述」渐变按钮（sparkle 图标，调用中显示 spinner 并禁用）；
  - 新增模型下拉（数据来自 `/api/llm/configs`，默认选中系统默认模型，留空即用默认），提示文案说明模型来自「系统配置 → 模型节点」；
  - 优化成功后自动回填优化文本并**自动重新解析**，toast 展示所用模型与耗时；失败 toast 展示原因；
  - 提示文案更新：「自然语言只是辅助：结构化表单才是最终依据……『AI 优化』调用所选模型改写描述并自动重新解析」。

## 三、深空蓝→靛紫顶栏与背景可视化（亮色升级）

新建 `client/src/styles-theme.css`（亮色段）：

- 平台顶栏 `.pf-topbar`：与 LOGO 同源的 `linear-gradient(100deg, #0e1a4d → #1c2567 → #3b1d7a → #5720a8 → #6d28d9)`，叠加两层辉光与星点装饰（纯 CSS，不引入图片）；面包屑/搜索框/状态徽章/头像全部适配为深底浅字；
- 二级导航 `.pf-nav`：同风格渐深一档，激活项白色 + 淡紫下划线；
- 模块条 `.pf-modbar`：淡紫云雾底，激活子页签渐变紫；
- 内容背景：`body` 多层 radial-gradient 柔光（靛紫/蓝），fixed 不随滚动；
- 嵌入模式旧顶栏 `.topbar`、侧边栏 `.sidebar`、普通模式顶栏 `.s-topbar` 统一同风格。

## 四、深色主题与深浅切换

- 主题机制：CSS 变量 + `html[data-theme='dark']` 全量覆盖（约 190 条深色规则），覆盖五个样式文件的全部面板/表格/弹窗/气泡/徽章/日志/对话气泡/向导页；
- 防闪烁：`client/index.html` 内联脚本首帧前读 `localStorage('wmc-theme')` 设置 `data-theme`；
- 切换入口（不用 emoji，均为 SVG 图标）：
  - 平台顶栏右侧：月亮（当前亮色，点击切深）/ 太阳（当前深色，点击切亮）；
  - 嵌入模式顶栏、普通模式顶栏同样有切换按钮；
  - `App.tsx` 与 `SimplePage.tsx` 共用同一 localStorage key，任意入口切换全站生效；
- 深色下顶栏保持深空渐变（稍作加深），所有卡片转为深底浅字，紫色主题色贯穿。

## 五、验证记录

### 静态检查

- `npx tsc -p tsconfig.server.json`：0 错误
- `npx tsc -p tsconfig.client.json --noEmit`：0 错误
- `npx vite build`：成功（52 模块，CSS 111KB / JS 399KB）

### E2E 回归（WMC_MOCK=1，端口 4780）

| 套件 | 结果 |
| --- | --- |
| scripts/llm-chat-demo.mjs（模型节点 + 对话构建 + 新增 D 段优化描述） | 40/40 |
| scripts/build-demo.mjs（构建模块） | 39/39 |
| scripts/demo.mjs（迁移全链路） | 53/53 |

D 段新增 6 项检查：

- 默认模型返回优化文本；
- Mock 规范化生效（去「我想」前缀、补句号）；
- 返回 modelId/modelName/latencyMs/engine 字段；
- 响应无密钥明文；
- 指定模型生效（llm-qwen → 通义千问）；
- 空文本拒绝（400）。

### 界面截图核验（data/shots/）

| 截图 | 核验结论 |
| --- | --- |
| theme-workbench-light.png | 亮色顶栏深空渐变 + 星点，工作台布局正常 |
| theme-workbench-dark.png | 深色全站生效，卡片/面板深底浅字 |
| theme-build-light.png | 加大录入框 + 模型下拉 + AI 优化渐变按钮齐全 |
| theme-build-dark.png | 深色构建页渲染正常 |
| theme-build-ai-dark.png | **端到端**：填入一句话 → 点「AI 优化描述」→ toast「AI 已优化描述（DeepSeek-V3 · 29ms），并自动解析」→ 回填优化文本（去「我想」+ 补句号）→ 名称/输入字段/业务步骤自动生成 |
| theme-settings-light.png / theme-settings-dark.png | 模型节点页双主题正常，密钥列掩码 |

## 六、约束遵守确认

- 无新增臆造接口：`/build/optimize-nl` 为内部 BFF 新端点，模型调用仍走既有 2.0 契约 `llmConfigs.test`【待确认】；
- 密钥脱敏：优化链路复用掩码/剥离机制，E2E 断言无 `sk-*` 明文外泄；
- Mock 仅限 WMC_MOCK=1 开发环境，正式环境行为不变；
- 主题切换无副作用：localStorage 写入失败静默忽略，不阻断页面。

## 七、交付物

- `client/src/styles-theme.css`（新建，主题系统核心）
- `client/src/pages/BuildPage.tsx`（录入框 + 模型下拉 + AI 优化按钮）
- `client/src/App.tsx`（主题切换按钮 ×2 外壳）
- `client/src/simple/SimplePage.tsx`（普通模式主题切换）
- `client/src/main.tsx` / `client/index.html`（导入与防闪烁）
- `server/src/routes.ts`（/build/optimize-nl）
- `server/src/mock/mockSystem.ts`（优化链路仿真）
- `scripts/llm-chat-demo.mjs`（+6 项检查）、`scripts/shot.mjs`（WMC_THEME / fill= 支持）
