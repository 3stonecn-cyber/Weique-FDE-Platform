// ============ 共享类型定义 ============

export interface Sys10Config {
  frontendUrl: string;
  backendUrl: string;
  username: string;
  password: string; // 落盘时为密文
}

export interface Sys20Config {
  url: string;
  username: string;
  password: string;
  defaultServiceAddressId: string;
}

export interface RunTemplate {
  method: string;        // POST
  pathTemplate: string;  // 如 /api/workflows/${workflowId}/run
  bodyTemplate: string;  // JSON 字符串，含占位变量
  headersTemplate: string; // 可选额外请求头 JSON
  responsePath: string;  // 如 data.result
}

export interface GeneralConfig {
  timeoutMs: number;   // 单请求超时
  retries: number;     // 重试次数
  concurrency: number; // 批量并发
  compareSequential: boolean; // 对比测试顺序执行（避免干扰）
}

/** 1.0 模型 → 2.0 模型匹配（迁移时 LLM 节点自动替换） */
export interface LlmMapEntry {
  v10Code: string;   // 1.0 模型编码（匹配键，对应 ModelNode option.modelCode）
  v10Name: string;   // 1.0 模型名称（展示）
  v20Id: string;     // 2.0 LLM 配置 id（替换目标；为空时按 v20Name 回查）
  v20Name: string;   // 2.0 模型名称（展示/回查）
}

export interface AppSettings {
  envLabel: string;
  sys10: Sys10Config;
  sys20: Sys20Config;
  run10: RunTemplate;
  run20: RunTemplate;
  general: GeneralConfig;
  llmMap: LlmMapEntry[];
  /** 默认模型（2.0 LLM 配置 id）：AgentFlow 对话构建默认选择 */
  llmDefaultId: string;
}

// ============ 流程清单 ============
export interface FlowRow {
  id: number;
  sourceCode: string;
  sourceName: string;
  sourceId: string;
  targetCode: string;
  targetName: string;
  targetFolder: string;
  visibility: number; // 0 私有 / 1 共享
  remark: string;
  /** 读源模式：v10 = 1.0 接口读取（需 token）；dsl = 上传 1.0 导出 JSON（免 token/验证码） */
  sourceMode: 'v10' | 'dsl';
  /** DSL 模式上传的 1.0 导出 JSON */
  sourceJson: string | null;
  /** DSL 模式上传文件名 */
  sourceJsonName: string | null;
  createdAt: string;
}

// ============ 1.0 流程 JSON ============
export interface NodeBase10 { code: string; title: string; version?: string; [k: string]: unknown }
export interface FlowNode10 {
  id: string;
  code: string;
  x: number;
  y: number;
  type: string;
  properties: { nodeBase?: NodeBase10; option?: Record<string, any> };
}
export interface FlowEdge10 {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  type?: string; // condition 边可能带标签
  label?: string;
}
export interface FlowJSON10 { nodes: FlowNode10[]; edges: FlowEdge10[] }

// ============ 2.0 DSL ============
export interface DslNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  data: Record<string, any>;
}
export interface DslEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
}
export interface Dsl {
  nodes: DslNode[];
  edges: DslEdge[];
  globalVariables: any[];
  metadata: { name: string };
}

// ============ 迁移记录 ============
export type MigrationStatus =
  | 'not_started'    // 未开始
  | 'read_ok'        // 读取成功
  | 'mapped'         // 映射完成
  | 'deps_ready'     // 占位/依赖完成
  | 'written'        // 已写入
  | 'published'      // 已发布
  | 'failed';        // 失败

export const STAGES = [
  'read_source',     // 读取源
  'parse',           // 解析
  'extract_deps',    // API/LLM 抽取映射
  'match_address',   // 服务地址匹配
  'create_deps',     // 依赖创建
  'create_workflow', // 建工作流
  'save_draft',      // 存 draft
  'publish',         // 发布
  'verify',          // 读回校验
] as const;
export type StageName = typeof STAGES[number];

export interface ParsedSummary {
  nodeCount: number;
  edgeCount: number;
  typeDist: Record<string, number>;
  apis: string[];      // API 引用清单
  llms: string[];      // 大模型清单
  subflows: string[];  // 子流程清单
  unknownTypes: string[];
}

export interface ApiMappingSummary { mapped: number; degraded: number; failed: number }

export interface MigrationRecord {
  id: number;
  flowId: number;
  status: MigrationStatus;
  stage: string | null;
  sourceJson: string | null;
  parsedSummary: string | null;
  dsl: string | null;
  warnings: string;           // JSON string[]
  apiMappingSummary: string | null;
  targetCodeFinal: string | null; // 冲突处理后最终编码
  codeSuffixed: number;          // 0/1
  targetWorkflowId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  verifySummary: string | null;
  lastDryRun: number;
  /** 1=人为标记的测试产物（仅本地标记，用于治理；不代表 2.0 实际状态） */
  isTest?: number;
  error: string | null;
  startedAt: string;
  updatedAt: string;
  /** 软删除（普通模式“删除结果”仅标记，历史页仍可查） */
  deletedAt?: string | null;
  deletedScope?: 'local' | 'remote' | null;
  deletedBy?: string | null;
}

export interface MigrationLog {
  id: number;
  migrationId: number;
  stage: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  httpStatus: number | null;
  bizCode: number | null;
  durationMs: number | null;
  requestSummary: string | null;
  responsePreview: string | null;
  raw: string | null;
  createdAt: string;
}

// ============ 依赖登记 ============
export type DepKind = 'api' | 'llm' | 'subflow' | 'loopbody';
export type DepStatus = 'planned' | 'mapped' | 'degraded' | 'failed' | 'created' | 'reused';

export interface DepRecord {
  id: number;
  kind: DepKind;
  key: string;          // 去重键
  name: string;
  source: string;       // 来源描述（1.0 节点/流程）
  targetId: string | null;   // 2.0 配置 id / 工作流 id
  versionId: string | null;  // 子流程/循环体 versionId
  status: DepStatus;
  missingFields: string; // JSON string[]
  toFill: number;        // 1 = 待回填
  createdAt: string;
  updatedAt: string;
}

// ============ 节点映射 ============
export interface NodeMapping {
  id: number;
  migrationId: number;
  sourceNodeId: string;
  sourceCode: string;
  sourceType: string;
  sourceTitle: string;
  targetNodeId: string;
  targetType: string;
  apiStatus: 'none' | 'mapped' | 'degraded' | 'failed';
  missingFields: string;
  llm: string | null; // JSON：2.0 已有 LLM 复用/候选信息
  api: string | null; // JSON：2.0 已有 API 配置复用/候选信息
  subflow: string | null; // JSON：2.0 已有子流程复用信息（含占位/发布状态）
  confirmed: number;
  edits: string | null; // 用户编辑的 JSON
  createdAt: string;
}

// ============ 测试用例 / 对比记录 ============
export interface TestCase { id: number; name: string; inputsText: string; createdAt: string }

export interface RunResult {
  system: 'v10' | 'v20';
  requestMethod: string;
  requestPath: string;
  requestBody: unknown;
  httpStatus: number | null;
  bizCode: number | null;
  durationMs: number | null;
  response: unknown;
  responseRaw: string;
  error: string | null;
  tokenUsage: unknown | null;
}

export type CompareVerdict = '' | '一致' | '预期差异' | '需修复';

export interface CompareRecord {
  id: number;
  flowId: number;
  testCaseId: number | null;
  inputsText: string;
  result10: string;   // JSON RunResult
  result20: string;
  diffJson: string;
  verdict: CompareVerdict;
  note: string;
  operator: string;
  createdAt: string;
}

// ============ 导入会话 ============
export type RowStatus = '通过' | '警告' | '失败' | '已导入' | '跳过';

export interface ImportRow {
  rowNo: number;       // Excel 原行号
  fields: Record<string, string>;
  status: RowStatus;
  issues: string[];
}

export interface ImportSession {
  id: string;
  fileName: string;
  total: number;
  rows: ImportRow[];
  headerOk: boolean;
  headerIssues: string[];
  createdAt: string;
  committed: number;
}

// ============ HTTP 结果 ============
export interface HttpResult {
  requestId: string;
  method: string;
  url: string;
  httpStatus: number;
  bizCode: number | null;
  body: any;
  text: string;
  durationMs: number;
  ok: boolean;         // HTTP 2xx 且业务 code 合法
  error: string | null;
}

// ============ AgentFlow 构建模块 ============
/** 需求输入字段 */
export interface ReqField { name: string; type: string; required: boolean; description?: string }
/** 业务步骤（需求层） */
export interface ReqStep { id: string; title: string; kind: string; detail?: string }
/** 人机交互表单字段 */
export interface ReqFormField { label: string; code: string; type: string; required: boolean; options?: Array<{ label: string; value: string }>; defaultValue?: string }
/** 人机交互点 */
export interface ReqInteraction { title: string; fields: ReqFormField[] }
/** 输出物定义 */
export interface ReqOutput { name: string; description?: string }
/** 待澄清问题（LLM 识别出缺失信息时提出） */
export interface ReqClarification { id: string; question: string; answer?: string }

/** 结构化需求（定义需求步骤的产物） */
export interface BuildRequirement {
  appType: 'workflow' | 'chatbot' | 'subagent';
  name: string;
  code: string;
  description: string;
  category: number;        // 1=WorkFlow 2=Chatbot 3=SubAgent（与 2.0 文件夹 category 一致）
  folderId: string | null;
  visibility: number;      // 0 私有 / 1 共享（2.0 真实语义：1=共享，bundle 实测）
  tags: string[];          // 2.0 标签 id 列表（GET /api/tags）
  model: string | null;    // 2.0 LLM 配置 id
  modelName: string | null;
  inputs: ReqField[];
  steps: ReqStep[];
  interactions: ReqInteraction[];
  outputs: ReqOutput[];
  /** 能力标签（如 文档生成/人工确认/接口调用），用于计划提示与校验提醒 */
  capabilities?: string[];
  /** 待澄清问题（LLM 对话轮次中累积，答复后记录 answer） */
  clarifications?: ReqClarification[];
  /** 验证期望（如 { "result": "非空", "docFileUrl": "HTTP 200" }） */
  expect?: Record<string, string>;
  /** 场景蓝图 id（命中后由场景编译器生成完整节点图，如 legal-doc-desense） */
  scenario?: string | null;
  /** 场景依赖覆盖（OCR 子流程/文书模板；缺省用现场已验收默认值） */
  scenarioConfig?: {
    ocrWorkflowId?: string | null;
    ocrVersionId?: string | null;
    ocrVersionNumber?: number | null;
    ocrWorkflowName?: string | null;
    /** 脱敏：文书模板；起诉书评查：评查报告模板 */
    docTemplateId?: string | null;
    /** 起诉书评查：评查报告模板（优先于 docTemplateId） */
    reportTemplateId?: string | null;
    /** 起诉书评查：起诉书原文排版模板 */
    originalTemplateId?: string | null;
    /** 讯问提纲：提纲文书模板 */
    outlineTemplateId?: string | null;
  } | null;
}

/** 中间表示计划（可读的 op 序列，编译器据此落 DSL） */
export interface BuildPlanOp {
  nodeId: string;
  type: string;
  title: string;
  op: string;
  input: string[];
  output: string[];
}
export interface BuildPlan {
  createdAt: string;
  entry: string;             // start / webhook / cron
  ops: BuildPlanOp[];
  warnings: string[];
  source: 'template' | 'scenario'; // 确定性模板编译 / 场景蓝图编译（LLM 仅参与需求抽取）
}

/** 对话消息（build_chat_messages 行） */
export interface BuildChatMessage {
  id: number;
  taskId: number;
  role: 'user' | 'assistant';
  content: string;
  patch: Record<string, unknown> | null;
  clarifications: ReqClarification[];
  usedModel: string | null;
  engine: 'llm' | 'rules';
  createdAt: string;
}

/** 本地文书模板登记（平台解析/确认接口【待确认】，当前仅本地维护占位符映射） */
export interface DocTemplate {
  id: string;
  name: string;
  platformTemplateId: string;
  placeholders: string[];
  note: string;
  createdAt: string;
}

/** 构建任务（build_tasks 行） */
export interface BuildTask {
  id: number;
  name: string;
  code: string;
  appType: string;
  category: number;
  folderId: string | null;
  visibility: number;
  description: string;
  tags: string[];                          // 2.0 标签 id 列表（必录项选择；发布时同步到 2.0）
  requirement: BuildRequirement | null;   // JSON
  ir: { nodes: any[]; edges: any[] } | null;  // 节点图快照（含 position）
  dsl: string | null;                     // DSL JSON 字符串
  baselineDsl: string | null;             // 平台导入的原始 DSL（未重新生成前发布不做强校验）
  checks: BuildCheck[];                   // 校验结果
  status: 'draft' | 'confirmed' | 'drafted' | 'published' | 'verified' | 'delivered' | 'failed';
  workflowId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  verify: BuildVerifyRecord | null;
  report: string | null;                  // Markdown 报告
  source: 'form' | 'chat' | 'import' | 'platform';   // 构建模式：form=三步向导，chat=AI 对话，import=DSL 导入，platform=平台既有工作流迭代
  plan: BuildPlan | null;                 // 最近一次计划（op 序列，可预览确认）
  attempts: number;                       // 自动修复轮次（≤3）
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 校验项（14 坑清单自动化） */
export interface BuildCheck {
  id: string;
  level: 'error' | 'warn';   // error=阻断发布
  nodeId: string | null;
  title: string;
  detail: string;
  fix?: string;
}

/** 验证断言 */
export interface VerifyAssertion {
  name: string;
  passed: boolean;
  expected?: string;
  actual?: string;
}
/** 单个验证用例 */
export interface VerifyCase {
  name: string;
  inputs: Record<string, unknown>;
  status: 'success' | 'failed';
  resumeCount: number;
  workflowRunId?: string | null;
  assertions: VerifyAssertion[];
  outputs: Record<string, unknown>;
  error?: string | null;
  durationMs?: number;
}

/** 验证记录 */
export interface BuildVerifyRecord {
  status: 'success' | 'failed';
  checkedAt: string;
  inputs: Record<string, unknown>;
  workflowRunId?: string | null;
  logs: Array<{ level: string; message: string; nodeId?: string | null; time?: string }>;
  outputs: Record<string, unknown>;
  resumeCount: number;
  /** 多用例验证（M2）：串行执行 2–3 个代表用例，逐项断言 */
  cases?: VerifyCase[];
  passedCases?: number;
  totalCases?: number;
  durationMs?: number;
  error?: string | null;
}
