// 1.0 系统客户端（读取侧）
import { CONTRACTS } from './constants';
import { requestWithAuth, extractPath } from './auth';
import { redact, truncate } from './httpClient';
import type { FlowJSON10, HttpResult } from './types';

export interface ApiConfig10 {
  id: string;
  code?: string;
  name?: string;
  method?: string;
  path?: string;
  url?: string;
  headers?: unknown;
  body?: unknown;
  authType?: string;
  categoryId?: string | null;
  [k: string]: unknown;
}

/** 1.0 读源失败诊断（脱敏：不包含 token/密码/完整响应体） */
export interface ReadFlowDiagnostics {
  request: string;
  httpStatus: number | null;
  bizCode: number | null;
  durationMs: number | null;
  success: boolean | null;
  code: string | number | null;
  message: string | null;
  resultIsNull: boolean;
  metaInfoPresent: boolean;
  bodyKeys: string[];
  resultKeys: string[];
  hint: string;
  summary: string;
}

function bodyShape(body: any): { success: boolean | null; code: string | number | null; message: string | null; keys: string[]; resultIsNull: boolean; resultKeys: string[] } {
  const okBody = body && typeof body === 'object';
  const result = okBody ? body.result : null;
  return {
    success: typeof body?.success === 'boolean' ? body.success : null,
    code: body?.code ?? null,
    message: body?.message != null ? String(body.message) : null,
    keys: okBody ? Object.keys(body).slice(0, 20) : [],
    resultIsNull: result === null || result === undefined,
    resultKeys: result && typeof result === 'object' ? Object.keys(result).slice(0, 20) : [],
  };
}

/** 构造脱敏诊断（只保留状态、业务码、message 与键名，不保存 result 内容） */
export function readFlowDiagnostics(res: HttpResult, extra?: { resultIsNull?: boolean; metaInfoPresent?: boolean; hint?: string }): ReadFlowDiagnostics {
  const shape = bodyShape(res.body);
  const resultIsNull = extra?.resultIsNull ?? shape.resultIsNull;
  const metaInfoPresent = extra?.metaInfoPresent ?? false;
  const hint = extra?.hint
    ?? (resultIsNull
      ? '1.0 返回 result=null：常见原因是请求参数不是 rowId、流程 id 不存在，或当前账号无该流程权限。'
      : !metaInfoPresent
        ? '响应中没有 result.metaInfo：请确认该 id 是「流程」id（不是某个节点/模型 id），且 1.0 版本支持导出流程 JSON。'
        : '');
  const request = redact(`${res.method} ${res.url}`);
  const msg = shape.message ? redact(truncate(shape.message, 300)) : null;
  const summary = [
    `${request} → HTTP ${res.httpStatus}`,
    `code=${shape.code ?? '—'}`,
    `success=${shape.success ?? '—'}`,
    `result=${resultIsNull ? 'null' : '有值'}`,
    `metaInfo=${metaInfoPresent ? '有' : '无'}`,
    `bodyKeys=[${shape.keys.join(',')}]`,
    shape.resultKeys.length ? `resultKeys=[${shape.resultKeys.join(',')}]` : '',
    msg ? `message=${msg}` : '',
    hint ? `提示：${hint}` : '',
  ].filter(Boolean).join('；');
  return {
    request, httpStatus: res.httpStatus, bizCode: res.bizCode, durationMs: res.durationMs,
    success: shape.success, code: shape.code, message: msg,
    resultIsNull, metaInfoPresent, bodyKeys: shape.keys, resultKeys: shape.resultKeys,
    hint, summary,
  };
}

/**
 * 读源流程：GET /bpm/aiBpmModel/getInfoById?rowId= → result.metaInfo（JSON 字符串）
 * 注意：1.0 流程设计器实际传的参数名是 rowId（见前端 flowDesign 的 getFlowData），
 * 传 id= 时接口仍返回 success:true，但 result 为 null，容易被误判成"流程不存在"。
 * 失败时在 Error 上附带 `diagnostics`（脱敏），供日志与“一键复制诊断”使用。
 */
export async function readFlowById(sourceId: string): Promise<{ flow: FlowJSON10; raw: HttpResult }> {
  const res = await requestWithAuth('v10', `${CONTRACTS.v10.getInfoById.path}?rowId=${encodeURIComponent(sourceId)}`, {
    method: CONTRACTS.v10.getInfoById.method,
  });
  if (!res.ok) {
    const diag = readFlowDiagnostics(res, { hint: `请求未成功：${redact(res.error ?? `HTTP ${res.httpStatus}`)}` });
    const err: any = new Error(`读取源流程失败（id=${sourceId}）：${res.error ?? `HTTP ${res.httpStatus}`}。诊断：${diag.summary}`);
    err.diagnostics = diag;
    throw err;
  }
  const metaInfo = extractPath(res.body, CONTRACTS.v10.getInfoById.metaPath);
  if (!metaInfo) {
    const diag = readFlowDiagnostics(res, { metaInfoPresent: !!metaInfo });
    const err: any = new Error(`读取源流程失败（id=${sourceId}）：响应中未找到 result.metaInfo。诊断：${diag.summary}`);
    err.diagnostics = diag;
    throw err;
  }
  let flow: FlowJSON10;
  try {
    flow = typeof metaInfo === 'string' ? JSON.parse(metaInfo) : metaInfo;
  } catch {
    const diag = readFlowDiagnostics(res, { metaInfoPresent: true, hint: 'result.metaInfo 不是合法 JSON（可能是 HTML 错误页或权限拦截页）。' });
    const err: any = new Error(`读取源流程失败（id=${sourceId}）：result.metaInfo 不是合法 JSON。诊断：${diag.summary}`);
    err.diagnostics = diag;
    throw err;
  }
  if (!flow || !Array.isArray(flow.nodes) || !Array.isArray(flow.edges)) {
    const diag = readFlowDiagnostics(res, { metaInfoPresent: true, hint: 'metaInfo 缺少 nodes/edges，可能不是工作流画布数据。' });
    const err: any = new Error(`读取源流程失败（id=${sourceId}）：源流程 JSON 结构异常（缺少 nodes/edges）。诊断：${diag.summary}`);
    err.diagnostics = diag;
    throw err;
  }
  return { flow, raw: res };
}

/**
 * 1.0 流程列表（供“从 1.0 选择流程”）。
 * 现场列表接口若与默认路径不同，只需修改 constants.ts 的 v10.flowList；不可用时前端自动回退为“粘贴 id 直接读取”。
 */
export async function listFlows10(_keyword?: string): Promise<{ flows: Array<{ id: string; code: string; name: string; updatedAt: string }>; raw: HttpResult }> {
  const cfg = CONTRACTS.v10.flowList;
  // getSimpleModels 返回完整数组，不支持分页/关键字参数；关键字在前端过滤
  const res = await requestWithAuth('v10', cfg.path, { method: cfg.method });
  if (!res.ok) throw new Error(`拉取 1.0 流程列表失败: ${res.error ?? `HTTP ${res.httpStatus}`}`);
  const rawList = res.body?.result?.records ?? res.body?.result?.list ?? res.body?.result
    ?? res.body?.data?.records ?? res.body?.data?.list ?? res.body?.data ?? res.body?.records ?? [];
  const rows = Array.isArray(rawList) ? rawList : [];
  const flows = rows.map((f: any) => ({
    id: String(f.id ?? f.rowId ?? f.flowId ?? f.modelId ?? ''),
    code: String(f.code ?? f.flowCode ?? f.modelCode ?? f.modelKey ?? f.name ?? ''),
    name: String(f.name ?? f.flowName ?? f.modelName ?? f.title ?? f.code ?? ''),
    updatedAt: String(f.updateTime ?? f.updatedAt ?? f.createTime ?? f.createdAt ?? ''),
  })).filter(f => f.id);
  return { flows, raw: res };
}

/** 拉取 1.0 API 配置列表（真实接口：GET /dcp-data-api/allList?status=1 → result[]） */
export async function listApiConfigs(): Promise<ApiConfig10[]> {
  const res = await requestWithAuth('v10', CONTRACTS.v10.apiConfigs.list.path, {
    method: CONTRACTS.v10.apiConfigs.list.method,
  });
  if (!res.ok) throw new Error(`拉取 1.0 API 配置列表失败: ${res.error ?? `HTTP ${res.httpStatus}`}`);
  const data = Array.isArray(res.body) ? res.body : res.body?.result ?? res.body?.data ?? res.body?.records ?? [];
  return (Array.isArray(data) ? data : []).map(normalizeApiConfig);
}

/** 拉取 1.0 API 配置详情（真实环境无详情接口：列表按 id 过滤） */
export async function getApiConfig(id: string): Promise<ApiConfig10 | null> {
  const list = await listApiConfigs();
  return list.find(c => c.id === id) ?? null;
}

/** 1.0 真实字段映射：id/name/code/path(完整URL)/requestMethod/requestType/requestBody/headers/prevApi */
export function normalizeApiConfig(c: any): ApiConfig10 {
  const rawUrl = String(c.path ?? c.url ?? c.apiUrl ?? '');
  let pathPart = String(c.apiPath ?? '');
  if (!pathPart && rawUrl) {
    try { pathPart = new URL(rawUrl).pathname; } catch { pathPart = rawUrl; }
  }
  return {
    id: String(c.id ?? c.apiId ?? ''),
    code: c.code ?? c.apiCode ?? '',
    name: c.name ?? c.apiName ?? '',
    method: String(c.method ?? c.requestMethod ?? '').toUpperCase() || (c.requestType === 'GET' ? 'GET' : ''),
    path: pathPart,
    url: rawUrl,
    headers: c.headers,
    body: c.body ?? c.requestBody ?? c.paramJson,
    authType: c.authType,
    categoryId: c.categoryId ?? c.dcgId ?? null,
    raw: c,
  };
}

export interface Model10 {
  code: string;
  name: string;
  category?: string;
  url?: string;
  params?: unknown;
}

/** 拉取 1.0 模型配置列表（POST /system/aiLlmProvider/grid，已从 1.0 前端逆向确认） */
export async function listModels10(): Promise<Model10[]> {
  const res = await requestWithAuth('v10', CONTRACTS.v10.models.list.path, {
    method: CONTRACTS.v10.models.list.method,
    body: { pages: { curPage: 1, pageSize: 50 }, searchName: undefined, supplierCode: undefined },
  });
  if (!res.ok) throw new Error(`拉取 1.0 模型列表失败: ${res.error ?? `HTTP ${res.httpStatus}`}`);
  const data = Array.isArray(res.body?.result) ? res.body.result : res.body?.result?.records ?? [];
  return (Array.isArray(data) ? data : []).map((m: any) => ({
    code: String(m.code ?? m.modelCode ?? m.name ?? m.id ?? '').trim(),
    name: String(m.name ?? m.modelName ?? m.code ?? '').trim(),
    category: m.supplierCode_dictText ?? m.supplierCode ?? m.modelCategory ?? undefined,
    url: m.url ?? undefined,
    params: parseModelProps(m.modelProps),
  })).filter(m => m.code);
}

/** modelProps 为 JSON 字符串：解析为参数数组（[{name,code,dataType,min,max,value,...}]） */
function parseModelProps(modelProps: unknown): unknown {
  if (typeof modelProps !== 'string' || !modelProps) return undefined;
  try { return JSON.parse(modelProps); } catch { return undefined; }
}

export function apiConfigSummary(res: HttpResult): string {
  return redact(truncate(`${res.method} ${res.url} → HTTP ${res.httpStatus}${res.bizCode !== null ? ` code=${res.bizCode}` : ''} ${res.ok ? '' : `错误:${res.error}`}`));
}
