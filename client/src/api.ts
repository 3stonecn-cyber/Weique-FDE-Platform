// 前端 API 封装：统一错误处理与类型定义

// 嵌入平台运行时配置：宿主可在 index.html 中注入 window.__WMC_CONFIG__
// 例：window.__WMC_CONFIG__ = { apiBase: '/wmc', embed: true }
declare global {
  interface Window {
    __WMC_CONFIG__?: { apiBase?: string; embed?: boolean };
  }
}

const runtimeCfg = typeof window !== 'undefined' ? window.__WMC_CONFIG__ : undefined;

/** API 根路径（默认同源；嵌入平台/子路径部署时由宿主注入，如 '/wmc'） */
export const API_BASE = String(runtimeCfg?.apiBase ?? '').replace(/\/+$/, '');

/** 拼接业务接口地址（统一走 API_BASE） */
export function apiUrl(path: string): string {
  if (!path.startsWith('/')) path = '/' + path;
  return `${API_BASE}${path}`;
}

export async function api<T = any>(path: string, opts?: { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal }): Promise<T> {
  const init: RequestInit = { method: opts?.method ?? 'GET' };
  if (opts?.signal) init.signal = opts.signal;
  if (opts?.form) {
    init.body = opts.form;
  } else if (opts?.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(apiUrl(path), init);
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    throw new Error((data && typeof data === 'object' && (data as any).message) || `HTTP ${res.status}`);
  }
  if (data && typeof data === 'object' && 'code' in data && (data as any).code !== 0) {
    throw new Error((data as any).message || `业务错误 code=${(data as any).code}`);
  }
  return (data && typeof data === 'object' && 'data' in data ? (data as any).data : data) as T;
}

export function downloadUrl(path: string) {
  window.open(apiUrl(path), '_blank');
}

// ============ 类型 ============
export interface RunTemplate {
  method: string;
  pathTemplate: string;
  bodyTemplate: string;
  headersTemplate: string;
  responsePath: string;
}

/** 模型匹配：1.0 模型 → 2.0 LLM 配置（迁移时 LLM 节点自动替换） */
export interface LlmMapEntry {
  v10Code: string;  // 1.0 模型编码（匹配键）
  v10Name: string;  // 1.0 模型名称（展示）
  v20Id: string;    // 2.0 LLM 配置 id（替换目标；为空时按 v20Name 回查）
  v20Name: string;  // 2.0 模型名称（展示/回查）
}

export interface LlmCandidates {
  v10: Array<{ code: string; name: string; category?: string; url?: string }>;
  v20: Array<{ id: string; name: string; modelName: string; endpoint?: string; status?: unknown }>;
  v10Error: string | null;
  v20Error: string | null;
  /** 2.0 候选数据来源地址 */
  v20Url?: string;
  /** 服务端拉取时间 ISO 字符串 */
  fetchedAt?: string;
}

/** 1.0 流程列表项（「从 1.0 选择流程」） */
export interface V10FlowItem { id: string; code: string; name: string; updatedAt: string }

export interface V10FlowList {
  available: boolean;
  flows: V10FlowItem[];
  total: number;
  error?: string;
  hint?: string;
  httpStatus?: number;
  durationMs?: number;
  fetchedAt?: string;
}

/** 粘贴 1.0 流程 id 直接读取的结果 */
export interface SourceReadResult {
  sourceId: string;
  sourceJson: unknown;
  parsedSummary: { nodeCount: number; edgeCount: number; typeDist: Record<string, number>; apis: string[]; llms: string[]; subflows: string[]; unknownTypes: string[] };
  diagnostics?: {
    request: string; httpStatus: number | null; bizCode: number | null; durationMs: number | null;
    success: boolean | null; code: string | number | null; message: string | null;
    resultIsNull: boolean; metaInfoPresent: boolean; bodyKeys: string[]; resultKeys: string[]; hint: string; summary: string;
  };
}

/** 1.0 登录验证码（GET /api/test/captcha） */
export interface V10Captcha {
  system: 'v10';
  image: string;   // data:image/...;base64
  checkKey: string;
  /** 开发仿真模式：图片为占位图，任意验证码均可登录 */
  mock?: boolean;
}

/** 会话与密钥运维状态（GET /api/security/status，不含密钥内容/token） */
export interface SecurityStatus {
  encryption: { algorithm: string; storage: string; plaintextOnDisk: boolean; logsRedacted: boolean };
  key: {
    path: string; exists: boolean; mode: string | null; size: number | null;
    createdAt: string | null; algorithm: string; keyId: string | null;
  };
  passwords: { v10: string; v20: string };
  sessions: {
    v10: { loggedIn: boolean; loginAt: string | null };
    v20: { loggedIn: boolean; loginAt: string | null };
  };
  backupHint: string;
  rotateHint: string;
}

/** 测试工作流治理（GET /api/governance/duplicates，本地指纹检测） */
export interface DuplicateEntry {
  migrationId: number; flowId: number; status: string; stage: string | null;
  targetCode: string; targetWorkflowId: string | null; versionNumber: number | null;
  updatedAt: string; error: string | null; isTest: number; remark: string;
}
export interface DuplicateGroup {
  key: string; sourceCode: string; sourceName: string; sourceId: string; targetCodes: string[];
  entries: DuplicateEntry[]; workflowIds: string[]; duplicate: boolean; testCount: number;
}
export interface GovernanceReport {
  checkedAt: string; totalMigrations: number; duplicateGroups: number; testMarked: number;
  groups: DuplicateGroup[];
}

export interface SettingsShape {
  envLabel: string;
  sys10: { frontendUrl: string; backendUrl: string; username: string; password: string };
  sys20: { url: string; username: string; password: string; defaultServiceAddressId: string };
  run10: RunTemplate;
  run20: RunTemplate;
  general: { timeoutMs: number; retries: number; concurrency: number; compareSequential: boolean };
  runPlaceholders: string[];
  llmMap: LlmMapEntry[];
  /** 默认模型（2.0 LLM 配置 id）：AgentFlow 对话构建默认选择 */
  llmDefaultId: string;
}

// ============ 模型节点（2.0 LLM 配置管理） ============
/** 一行模型配置（密钥字段始终为掩码，绝不回传明文） */
export interface LlmConfigRow {
  id: string;
  name: string;
  modelName: string;
  endpoint?: string;
  status?: unknown;
  apiKey?: string;          // 掩码（•••••••）或空
  has_apiKey?: boolean;
  apiSecret?: string;
  has_apiSecret?: boolean;
  modelParams?: string;
  [k: string]: unknown;
}

export interface LlmConfigList {
  rows: LlmConfigRow[];
  defaultId: string;
  fetchedAt?: string;
}

export interface LlmTestResult {
  ok: boolean;
  reply: string;
  modelName: string;
  latencyMs: number | null;
  tokenUsage: { prompt: number; completion: number; total: number } | null;
  rawPreview?: string;
}

// ============ AgentFlow 对话构建 ============
export interface ChatMsg { role: 'user' | 'assistant'; content: string }

/** 对话产生的需求增量修改（合并进「定义需求」表单） */
export interface ChatPatch {
  name?: string;
  code?: string;
  description?: string;
  appType?: 'workflow' | 'chatbot' | 'subagent';
  visibility?: number;
  model?: string | null;
  modelName?: string | null;
  tagNames?: string[];   // 模板「标签：…」解析出的标签名，客户端按名称匹配 2.0 标签 id
  inputs?: BuildReqField[];
  steps?: BuildReqStep[];
  interactions?: BuildReqInteraction[];
  outputs?: BuildReqOutput[];
  capabilities?: string[];
  expect?: Record<string, string>;
  scenario?: string | null;
}

export interface BuildClarification { id: string; question: string; answer?: string }

export interface BuildChatResult {
  reply: string;
  patch: ChatPatch | null;
  suggestions: string[];
  clarifications?: BuildClarification[];
  usedModel: { id: string; name: string } | null;
  engine: string;
  /** 模型调用失败原因（已脱敏）；为空表示大模型调用成功或未启用模型 */
  modelError?: string | null;
  messages?: { user?: BuildChatMessage; assistant?: BuildChatMessage };
}

export interface BuildChatMessage {
  id: number; taskId: number; role: 'user' | 'assistant'; content: string;
  patch: ChatPatch | null; clarifications: BuildClarification[];
  usedModel: string | null; engine: 'llm' | 'rules'; createdAt: string;
}

export interface FlowRow {
  id: number;
  sourceCode: string;
  sourceName: string;
  sourceId: string;
  targetCode: string;
  targetName: string;
  targetFolder: string;
  visibility: number;
  remark: string;
  createdAt: string;
  sourceMode: 'v10' | 'dsl';
  sourceJsonName: string | null;
  migration: null | { id: number; status: string; stage: string | null; targetWorkflowId: string | null; versionNumber: number | null; error: string | null };
}

/** 迁移预览中携带的工作流身份（不含源 JSON） */
export type FlowBrief = Pick<FlowRow, 'id' | 'sourceCode' | 'sourceName' | 'sourceId' | 'targetCode' | 'targetName' | 'sourceMode' | 'sourceJsonName' | 'createdAt'>;

/** 1.0 / 2.0 连接与登录状态（迁移执行页内直接查看，不用跳系统配置） */
export interface ConnectionStatus {
  v10: { label: string; configured: boolean; loggedIn: boolean; address: string; username: string; needsCaptcha: boolean };
  v20: { label: string; configured: boolean; loggedIn: boolean; address: string; username: string; needsCaptcha: boolean };
  envLabel: string;
  checkedAt: string;
}

/** 当前运行中的迁移任务 */
export interface RuntimeStatus {
  running: number[];
  batchRunning: boolean;
}

export interface MigrationRecord {
  id: number;
  flowId: number;
  status: string;
  stage: string | null;
  sourceJson: string | null;
  parsedSummary: string | null;
  dsl: string | null;
  warnings: string;
  apiMappingSummary: string | null;
  targetCodeFinal: string | null;
  codeSuffixed: number;
  targetWorkflowId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  verifySummary: string | null;
  lastDryRun: number;
  error: string | null;
  startedAt: string;
  updatedAt: string;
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
  /** 大模型节点：2.0 已有配置复用/新建信息 + 候选列表（JSON 字符串） */
  llm: string | null;
  /** API/循环节点：2.0 已有 API 配置复用/新建信息 + 候选列表（JSON 字符串） */
  api: string | null;
  /** 子流程节点：2.0 已有工作流复用信息 + 占位/发布状态（JSON 字符串） */
  subflow: string | null;
  confirmed: number;
  edits: string | null;
  createdAt: string;
}

export interface DroppedParam { name: string; value: string; reason: string }

export interface LlmNodeInfo {
  action: 'reuse' | 'create';
  reuseId: string | null;
  reuseName: string | null;
  matchedFrom: 'llmMap' | 'auto' | 'manual' | null;
  candidates: Array<{ id: string; name: string; modelName: string; score: number }>;
  /** 被丢弃/替代的 1.0 运行参数（如复用的 2.0 配置未定义 stop/top_k） */
  droppedParams?: DroppedParam[];
}

/** 子流程节点：2.0 工作流复用信息与占位检查 */
export interface SubflowNodeInfo {
  action: 'reuse' | 'create';
  reuseId: string | null;
  reuseName: string | null;
  matchedFrom: 'code' | null;
  placeholder: boolean;
  placeholderReason: string | null;
  published: boolean | null;
  nodeCount: number | null;
}

/** 迁移前完整性检查项 */
export interface PreflightCheck {
  id: string;
  level: 'error' | 'warn' | 'info';
  title: string;
  detail: string;
  nodeId?: string | null;
  requiresConfirm?: boolean;
}

export interface PreflightResult {
  ok: boolean;
  errorCount: number;
  warnCount: number;
  checks: PreflightCheck[];
  generatedAt: string;
}

export interface ApiNodeInfo {
  action: 'reuse' | 'create';
  reuseId: string | null;
  reuseName: string | null;
  matchedFrom: 'auto' | 'manual' | null;
  candidates: Array<{ id: string; name: string; method: string; path: string; url: string; score: number; reason: string }>;
}

export interface PreviewPayload {
  migration: MigrationRecord;
  /** 所属工作流（预览/映射/画布始终标明属于哪条工作流） */
  flow: FlowBrief | null;
  mappings: NodeMapping[];
  warnings: string[];
  dsl: { nodes: any[]; edges: any[] } | null;
  apiMappingSummary: { mapped: number; degraded: number; failed: number } | null;
  parsedSummary: { nodeCount: number; edgeCount: number; typeDist: Record<string, number>; apis: string[]; llms: string[]; subflows: string[]; unknownTypes: string[] } | null;
  /** 迁移前完整性检查（占位子流程 / 依赖缺口 / 丢弃参数 / 未回填依赖） */
  preflight?: PreflightResult | null;
  /** 源边 ↔ 目标边对照（发布前确认分支语义） */
  edgeAudit?: EdgeAudit | null;
  runConfigured: boolean;
}

/** 边展开审计：匹配 / 新增 / 移除 */
export interface EdgeAuditRow {
  kind: 'matched' | 'added' | 'removed';
  sourceEdgeId: string | null;
  sourceEdge: string | null;
  targetEdgeId: string | null;
  targetEdge: string | null;
  note: string;
}

export interface EdgeAudit {
  sourceEdgeCount: number;
  targetEdgeCount: number;
  matched: number;
  added: number;
  removed: number;
  rows: EdgeAuditRow[];
  truncated: boolean;
}

export interface ImportRow {
  rowNo: number;
  fields: Record<string, string>;
  status: '通过' | '警告' | '失败' | '已导入' | '跳过';
  issues: string[];
}

export interface ImportPreview {
  sessionId: string;
  fileName: string;
  total: number;
  headerOk: boolean;
  headerIssues: string[];
  rows: ImportRow[];
}

export interface DepRecord {
  id: number;
  kind: string;
  key: string;
  name: string;
  source: string;
  targetId: string | null;
  versionId: string | null;
  status: string;
  missingFields: string;
  toFill: number;
  createdAt: string;
  updatedAt: string;
}

export interface TestCase { id: number; name: string; inputsText: string; createdAt: string }

export interface DiffItem {
  path: string;
  type: 'added' | 'removed' | 'changed' | 'typeChanged';
  oldValue?: unknown;
  newValue?: unknown;
  similarity?: number;
}

export interface RunResultShape {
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

export interface CompareRecord {
  id: number;
  flowId: number;
  testCaseId: number | null;
  inputsText: string;
  result10: string;
  result20: string;
  diffJson: string;
  verdict: '' | '一致' | '预期差异' | '需修复';
  note: string;
  operator: string;
  createdAt: string;
}

export interface CompareRunResult {
  recordId: number;
  inputs: unknown;
  r10: RunResultShape;
  r20: RunResultShape;
  diff: DiffItem[];
}

// ============ 双模式迁移结果对比 ============
export interface AuditCandidate {
  migrationId: number; flowId: number; status: string; stage: string | null;
  sourceCode: string; sourceId: string; sourceMode: string; targetCode: string;
  targetWorkflowId: string | null; versionNumber: number | null;
  hasSource: boolean; hasDsl: boolean; hasVerify: boolean; updatedAt: string; isTest: number;
}

export interface MigrationAuditSide {
  migrationId: number; flowId: number; sourceMode: string; sourceCode: string; targetCode: string;
  targetWorkflowId: string | null; versionNumber: number | null; status: string; updatedAt: string;
}

export interface MigrationAudit {
  a: MigrationAuditSide;
  b: MigrationAuditSide;
  source: { sameSourceId: boolean; hashA: string; hashB: string; equal: boolean; note: string };
  dsl: {
    available: boolean; aNodes: number; bNodes: number; aEdges: number; bEdges: number;
    matchedNodes: number; matchedEdges: number;
    nodesOnlyA: string[]; nodesOnlyB: string[]; edgesOnlyA: string[]; edgesOnlyB: string[];
    equal: boolean; note: string;
  };
  deps: {
    apisOnlyA: string[]; apisOnlyB: string[]; llmsOnlyA: string[]; llmsOnlyB: string[];
    subflowsOnlyA: string[]; subflowsOnlyB: string[]; equal: boolean;
  };
  verify: {
    available: boolean;
    a: Record<string, unknown> | null;
    b: Record<string, unknown> | null;
    diffs: Array<{ field: string; a: unknown; b: unknown }>;
    equal: boolean;
  };
  consistent: boolean;
}

export const STATUS_LABEL: Record<string, string> = {
  not_started: '未开始', read_ok: '读取成功', mapped: '映射完成', deps_ready: '占位完成',
  written: '已写入', published: '已发布', failed: '失败',
};

// ============ AgentFlow 构建模块 ============
export interface BuildReqField { name: string; type: string; required: boolean; description?: string }
export interface BuildReqStep { id: string; title: string; kind: string; detail?: string }
export interface BuildReqFormField { label: string; code: string; type: string; required: boolean; options?: Array<{ label: string; value: string }> }
export interface BuildReqInteraction { title: string; fields: BuildReqFormField[] }
export interface BuildReqOutput { name: string; description?: string }
export interface BuildRequirement {
  appType: 'workflow' | 'chatbot' | 'subagent';
  name: string; code: string; description: string;
  category: number; folderId: string | null; visibility: number;
  tags: string[];   // 2.0 标签 id 列表
  model: string | null; modelName: string | null;
  inputs: BuildReqField[]; steps: BuildReqStep[]; interactions: BuildReqInteraction[]; outputs: BuildReqOutput[];
  capabilities?: string[];
  clarifications?: BuildClarification[];
  expect?: Record<string, string>;
  scenario?: string | null;
  scenarioConfig?: {
    ocrWorkflowId?: string | null; ocrVersionId?: string | null; ocrVersionNumber?: number | null;
    ocrWorkflowName?: string | null; docTemplateId?: string | null;
    reportTemplateId?: string | null; originalTemplateId?: string | null; outlineTemplateId?: string | null;
  } | null;
}
export interface BuildCheck {
  id: string; level: 'error' | 'warn'; nodeId: string | null; title: string; detail: string; fix?: string;
}
export interface BuildAssertion { name: string; passed: boolean; expected?: string; actual?: string }
export interface BuildVerifyCase {
  name: string; inputs: Record<string, unknown>; status: 'success' | 'failed';
  resumeCount: number; workflowRunId?: string | null;
  assertions: BuildAssertion[]; outputs: Record<string, unknown>;
  error?: string | null; durationMs?: number;
}
export interface BuildVerifyRecord {
  status: 'success' | 'failed'; checkedAt: string; inputs: Record<string, unknown>;
  workflowRunId?: string | null;
  logs: Array<{ level: string; message: string; nodeId?: string | null }>;
  outputs: Record<string, unknown>; resumeCount: number;
  cases?: BuildVerifyCase[]; passedCases?: number; totalCases?: number; durationMs?: number;
  error?: string | null;
}
export interface BuildPlanOp { nodeId: string; type: string; title: string; op: string; input: string[]; output: string[] }
export interface BuildPlan { createdAt: string; entry: string; ops: BuildPlanOp[]; warnings: string[]; source: string }
export interface BuildRepairFix { round: number; checkId: string; nodeId: string | null; action: string }
export interface BuildRepairResult {
  requirement: BuildRequirement; dsl: any; fixes: BuildRepairFix[];
  rounds: Array<{ round: number; fixes: BuildRepairFix[]; errorCount: number; warnCount: number }>;
  before: { errorCount: number; warnCount: number };
  after: { errorCount: number; warnCount: number };
  remaining: BuildCheck[]; exhausted: boolean; applied: boolean; task?: BuildTask;
}
export interface BuildDocTemplate {
  id: string; name: string; platformTemplateId: string; placeholders: string[]; note: string; createdAt: string;
}
export interface BuildTask {
  id: number; name: string; code: string; appType: string;
  category: number; folderId: string | null; visibility: number; description: string;
  tags: string[];
  requirement: BuildRequirement | null;
  ir: { nodes: any[]; edges: any[] } | null;
  dsl: string | null;
  checks: BuildCheck[];
  status: string;
  workflowId: string | null; versionId: string | null; versionNumber: number | null;
  verify: BuildVerifyRecord | null; report: string | null;
  source: 'form' | 'chat' | 'import' | 'platform';
  /** 平台导入的原始 DSL：未修改时发布不做本地强校验；发布成功后更新为新基线 */
  baselineDsl?: string | null;
  error: string | null;
  plan?: BuildPlan | null; attempts?: number;
  createdAt: string; updatedAt: string;
}

/** 平台（AgentWork 2.0）既有工作流，用于「查找并迭代」 */
export interface PlatformWorkflow {
  id: string; name: string; workflowCode: string; code: string;
  description: string; category: number; folderId: string | null;
  visibility: number; folderPath: string; publishedVersion: number | null;
  tagIds: string[]; tagNames: string[];
}
export interface PlatformWorkflowImportInfo {
  workflowId: string; scenario: string | null;
  nodeCount: number; edgeCount: number; versionNumber: number | null;
}
export interface BuildVersionRow {
  id: string; versionNumber: number | null; publishDescription: string;
  /** 平台未填写发布说明时，按版本 DSL 对比自动生成的只读摘要 */
  autoDescription?: string;
  createdBy: string; createdByName: string; createdAt: string; versionStatus: string;
}
export interface BuildVersionDetail extends BuildVersionRow {
  dsl: any; nodeCount: number | null; edgeCount: number | null;
}

/** 2.0 文件夹树节点（GET /api/folders，真实接口 /api/folders/tree） */
export interface FolderNode {
  id: string; name: string; category: number;
  parentId: string | null; childFolderCount: number;
  workflowCount: number; directWorkflowCount: number;
  children: FolderNode[];
}
/** 2.0 标签（真实接口 GET /api/tags：{id,name,color}，color 为 8 色枚举码） */
export interface BuildTag { id: string; name: string; color: string }
export interface BuildTemplates {
  templates: Array<{ id: string; name: string; appType: string; code: string; description: string; nl: string }>;
  stepKinds: Array<{ value: string; label: string }>;
  appTypes: Array<{ value: string; label: string; category: number; hint: string }>;
}
export interface BuildGenerateResult {
  ir: { nodes: any[]; edges: any[] }; dsl: { nodes: any[]; edges: any[] };
  checks: BuildCheck[]; errorCount: number; warnCount: number; task: BuildTask;
}

export const BUILD_STATUS_LABEL: Record<string, string> = {
  draft: '草稿', confirmed: '需求已确认', drafted: '已生成待发布',
  published: '已发布', verified: '验证通过', delivered: '已交付', failed: '失败',
};

export function buildApi<T = any>(path: string, opts?: { method?: string; body?: unknown; form?: FormData }): Promise<T> {
  return api<T>(`/api/build${path}`, opts);
}

export const STAGE_LABEL: Record<string, string> = {
  read_source: '读取源', parse: '解析', extract_deps: 'API/LLM 抽取映射', match_address: '服务地址匹配',
  create_deps: '依赖创建', create_workflow: '建工作流', save_draft: '存 draft', publish: '发布', verify: '读回校验',
};

export const STAGE_ORDER = ['read_source', 'parse', 'extract_deps', 'match_address', 'create_deps', 'create_workflow', 'save_draft', 'publish', 'verify'];
