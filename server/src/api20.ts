// 2.0 系统客户端（写入侧）
import { CONTRACTS } from './constants';
import { requestWithAuth, extractPath } from './auth';
import { redact, truncate } from './httpClient';
import type { Dsl, HttpResult } from './types';

export interface Workflow20 { id: string; name?: string; workflowCode?: string; code?: string; [k: string]: unknown }
export interface ApiConfig20 { id: string; name?: string; method?: string; path?: string; url?: string; apiCode?: string; [k: string]: unknown }
export interface LlmConfig20 { id: string; name?: string; modelName?: string; modelParams?: string; [k: string]: unknown }
export interface ServiceAddress20 { id: string; name?: string; url?: string; baseUrl?: string; host?: string; [k: string]: unknown }
export interface Folder20 { id: string; name?: string; [k: string]: unknown }
export interface Category20 { id: string; name?: string; [k: string]: unknown }
/** 2.0 标签（真实 bundle 实测 GET /api/tags：{id,name,color}，color 为 8 色枚举码） */
export interface Tag20 { id: string; name?: string; color?: string; [k: string]: unknown }

function pickList(res: HttpResult): any[] {
  const b = res.body;
  // 真实 2.0 分页列表在 data.records（/api/workflows、/api/api-configs、/api/llm-configs）；
  // 服务地址在 data 数组；分类在 data.categories；Mock 在 result 数组
  const d = b?.result ?? b?.data?.records ?? b?.data?.categories ?? b?.data ?? b?.records ?? b?.list ?? b;
  return Array.isArray(d) ? d : [];
}

export async function listWorkflows(opts?: { category?: number; name?: string; folderId?: string; pageSize?: number }): Promise<Workflow20[]> {
  // 真实 2.0 分页默认 10 条（实测 272 个流程），显式取大页避免遗漏；
  // category/name/folderId/includeDescendants 为 2026-11-21 实测查询参数（见 constants.ts）
  const pageSize = opts?.pageSize ?? 500;
  const qs = new URLSearchParams({ pageNum: '1', pageSize: String(pageSize) });
  if (opts?.category != null) qs.set('category', String(opts.category));
  if (opts?.name) qs.set('name', opts.name);
  if (opts?.folderId) { qs.set('folderId', opts.folderId); qs.set('includeDescendants', 'true'); }
  const res = await requestWithAuth('v20', `${CONTRACTS.v20.listWorkflows.path}?${qs.toString()}`, { method: CONTRACTS.v20.listWorkflows.method });
  if (!res.ok) throw new Error(`查询 2.0 工作流列表失败: ${res.error}`);
  return pickList(res);
}

/** 版本列表（分页）：GET /api/workflows/{id}/versions → data.{records,...} */
export async function listWorkflowVersions(id: string): Promise<any[]> {
  const out: any[] = [];
  const seen = new Set<string>();
  for (let pageNum = 1; pageNum <= 10; pageNum++) {
    const res = await requestWithAuth('v20', `${CONTRACTS.v20.versions.path.replace('{id}', id)}?pageNum=${pageNum}&pageSize=50`, { method: CONTRACTS.v20.versions.method });
    if (!res.ok) throw new Error(`获取版本列表失败: ${res.error}`);
    const data = res.body?.data ?? res.body ?? {};
    const records: any[] = Array.isArray(data.records) ? data.records : [];
    let added = 0;
    for (const r of records) {
      const vid = String(r?.id ?? '');
      if (!vid || seen.has(vid)) continue;
      seen.add(vid);
      out.push(r);
      added++;
    }
    const pages = Number(data.pages ?? 1);
    if (records.length === 0 || added === 0 || pageNum >= pages) break;
  }
  return out;
}

/** 版本详情：GET /api/workflows/{id}/versions/{versionId} → data.{...,dslContent} */
export async function getWorkflowVersionDetail(id: string, versionId: string): Promise<any> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.versionDetail.path.replace('{id}', id).replace('{versionId}', versionId), { method: CONTRACTS.v20.versionDetail.method });
  if (!res.ok) throw new Error(`获取版本详情失败: ${res.error}`);
  return res.body?.data ?? res.body ?? {};
}

export async function getWorkflow(id: string): Promise<{ body: any; raw: HttpResult }> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.getWorkflow.path.replace('{id}', id), { method: CONTRACTS.v20.getWorkflow.method });
  if (!res.ok) throw new Error(`读回工作流失败: ${res.error}`);
  return { body: res.body?.result ?? res.body?.data ?? res.body, raw: res };
}

/** 从 2.0 创建类接口响应中提取 id（实测工作流创建返回 { code, data: "<id 字符串>" }） */
function extractId(body: any): string | null {
  if (body == null) return null;
  const v = body?.result?.id ?? body?.data?.id ?? body?.id
    ?? (typeof body?.data === 'string' || typeof body?.data === 'number' ? body.data : null)
    ?? (typeof body?.result === 'string' || typeof body?.result === 'number' ? body.result : null);
  return v == null ? null : String(v);
}

export async function createWorkflow(payload: { name: string; workflowCode: string; category: number; folderId: string | null; visibility: number; description: string; tagIds?: string[] }): Promise<{ id: string; raw: HttpResult }> {
  // 请求体字段与真实前端 bundle 一致（2026-11-21 逆向）：name/workflowCode/description/category/folderId/tagIds/visibility
  const body: Record<string, unknown> = { ...payload, tagIds: payload.tagIds && payload.tagIds.length ? payload.tagIds : undefined };
  const res = await requestWithAuth('v20', CONTRACTS.v20.createWorkflow.path, { method: CONTRACTS.v20.createWorkflow.method, body });
  if (!res.ok) throw new Error(`创建工作流失败: ${res.error}`);
  const id = extractId(res.body);
  if (!id) throw new Error('创建工作流响应中未找到 id');
  return { id, raw: res };
}

// ---------- 标签（2026-11-21 真实 bundle 逆向实测契约） ----------

/** 标签列表：GET /api/tags（容错：接口不可用时返回空数组，不阻断必录项表单） */
export async function listTags20(): Promise<Tag20[]> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.tags.list.path, { method: CONTRACTS.v20.tags.list.method });
  if (!res.ok) return [];
  const d = res.body?.data ?? res.body?.result ?? res.body;
  return Array.isArray(d) ? d : [];
}

/** 新建标签：POST /api/tags body {name,color}，返回新标签对象 */
export async function createTag20(name: string, color: string): Promise<Tag20> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.tags.create.path, { method: CONTRACTS.v20.tags.create.method, body: { name, color } });
  if (!res.ok) throw new Error(`新建标签失败: ${res.error}`);
  const d = res.body?.data ?? res.body?.result ?? res.body;
  return (d && typeof d === 'object' ? d : { name, color }) as Tag20;
}

/** 设置工作流标签：PUT /api/tags/workflow/{workflowId} body {tagIds:[...]} */
export async function setWorkflowTags(workflowId: string, tagIds: string[]): Promise<HttpResult> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.tags.setWorkflowTags.path.replace('{id}', workflowId), {
    method: CONTRACTS.v20.tags.setWorkflowTags.method,
    body: { tagIds },
  });
  if (!res.ok) throw new Error(`设置工作流标签失败: ${res.error}`);
  return res;
}

export async function saveDraft(id: string, dsl: Dsl): Promise<HttpResult> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.saveDraft.path.replace('{id}', id), {
    method: CONTRACTS.v20.saveDraft.method,
    body: { dslContent: JSON.stringify(dsl) },
  });
  if (!res.ok) throw new Error(`保存画布失败: ${res.error}`);
  return res;
}

/** 发布工作流：POST /api/workflows/{id}/publish body {publishDescription?}（真实前端 bundle 逆向实测） */
export async function publishWorkflow(id: string, publishDescription?: string): Promise<HttpResult> {
  const desc = String(publishDescription ?? '').trim().slice(0, 200);
  const res = await requestWithAuth('v20', CONTRACTS.v20.publish.path.replace('{id}', id), {
    method: CONTRACTS.v20.publish.method,
    body: desc ? { publishDescription: desc } : {},
  });
  if (!res.ok) throw new Error(`发布失败: ${res.error}`);
  return res;
}

export async function getVersions(id: string): Promise<{ versionId: string; versionNumber: number; raw: HttpResult }> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.versions.path.replace('{id}', id), { method: CONTRACTS.v20.versions.method });
  if (!res.ok) throw new Error(`获取版本失败: ${res.error}`);
  const records = res.body?.result ?? res.body?.data?.records ?? res.body?.data ?? res.body?.records ?? [];
  const recs = Array.isArray(records) ? records : [];
  if (!recs.length) throw new Error('版本列表为空（请确认工作流已发布）');
  return {
    versionId: String(recs[0].id),
    versionNumber: Number(recs[0].versionNumber ?? recs[0].version ?? 1),
    raw: res,
  };
}

/** 删除 2.0 工作流（普通模式“删除结果”勾选时调用；接口路径见 constants，失败向上抛错由路由层转译） */
export async function deleteWorkflow(id: string): Promise<HttpResult> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.deleteWorkflow.path.replace('{id}', id), { method: CONTRACTS.v20.deleteWorkflow.method });
  if (!res.ok) throw new Error(`删除 2.0 工作流失败: ${res.error}`);
  return res;
}

export async function listApiConfigs20(): Promise<ApiConfig20[]> {
  // 真实 2.0 分页参数 pageNum/pageSize（实测默认仅 10 条，共 58 条）
  const res = await requestWithAuth('v20', `${CONTRACTS.v20.apiConfigs.list.path}?pageNum=1&pageSize=100`, { method: CONTRACTS.v20.apiConfigs.list.method });
  if (!res.ok) throw new Error(`查询 2.0 API 配置列表失败: ${res.error}`);
  // 保留全部字段（serviceAddressId 等供读回校验/去重使用）
  return pickList(res).map(a => ({ ...a, id: String(a.id ?? a.apiConfigId), name: a.name, method: a.method, path: a.path, url: a.url, apiCode: a.code ?? a.apiCode }));
}

export async function createApiConfig20(payload: Record<string, unknown>): Promise<{ id: string; raw: HttpResult }> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.apiConfigs.create.path, { method: CONTRACTS.v20.apiConfigs.create.method, body: payload });
  if (!res.ok) throw new Error(`创建 API 配置失败: ${res.error}`);
  const id = extractId(res.body);
  if (!id) throw new Error('创建 API 配置响应中未找到 id');
  return { id, raw: res };
}

export async function listLlmConfigs20(): Promise<LlmConfig20[]> {
  // 真实 2.0 分页参数 pageNum/pageSize：2.0 自身页面用 200/999。
  // 这里取大页 + 按 total 循环兜底，避免现场配置较多时只拿到第一页（曾用 100 导致列表不全）。
  const path = CONTRACTS.v20.llmConfigs.list.path;
  const pageSize = 999;
  const rows: any[] = [];
  const seen = new Set<string>();
  for (let pageNum = 1; pageNum <= 20; pageNum++) {
    const res = await requestWithAuth('v20', `${path}?pageNum=${pageNum}&pageSize=${pageSize}`, { method: CONTRACTS.v20.llmConfigs.list.method });
    if (!res.ok) throw new Error(`查询 2.0 LLM 配置列表失败: ${res.error}`);
    const pageRows = pickList(res);
    let added = 0;
    for (const l of pageRows) {
      const id = String(l?.id ?? l?.llmConfigId ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      rows.push(l);
      added++;
    }
    const total = Number(res.body?.data?.total ?? res.body?.total ?? res.body?.data?.totalCount ?? NaN);
    if (Number.isFinite(total)) {
      if (rows.length >= total) break;
    } else if (pageRows.length < pageSize || added === 0) {
      break; // 服务端不分页（如 Mock）或已到最后一页
    }
  }
  return rows.map(l => ({
    ...l,
    id: String(l.id ?? l.llmConfigId),
    name: l.name ?? '',
    modelName: l.modelName ?? l.model ?? l.name ?? '',
  }));
}

export async function createLlmConfig20(payload: Record<string, unknown>): Promise<{ id: string; raw: HttpResult }> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.create.path, { method: CONTRACTS.v20.llmConfigs.create.method, body: payload });
  if (!res.ok) throw new Error(`创建 LLM 配置失败: ${res.error}`);
  const id = extractId(res.body);
  if (!id) throw new Error('创建 LLM 配置响应中未找到 id');
  return { id, raw: res };
}

/** 更新 2.0 LLM 配置（契约【待确认】：PUT /api/llm-configs/{id}） */
export async function updateLlmConfig20(id: string, payload: Record<string, unknown>): Promise<HttpResult> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.update.path.replace('{id}', id), {
    method: CONTRACTS.v20.llmConfigs.update.method,
    body: payload,
  });
  if (!res.ok) throw new Error(`更新 LLM 配置失败: ${res.error}`);
  return res;
}

/** 删除 2.0 LLM 配置（契约【待确认】：DELETE /api/llm-configs/{id}）；删除不可逆，仅在前端明确确认后调用 */
export async function deleteLlmConfig20(id: string): Promise<HttpResult> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.delete.path.replace('{id}', id), {
    method: CONTRACTS.v20.llmConfigs.delete.method,
  });
  if (!res.ok) throw new Error(`删除 LLM 配置失败: ${res.error}`);
  return res;
}

/** 连通测试 2.0 LLM 配置（2026-11-21 bundle 逆向实测：POST /api/llm-configs/{id}/test-connection，无请求体） */
export async function testLlmConfig20(id: string, _message?: string): Promise<{ body: any; raw: HttpResult }> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.test.path.replace('{id}', id), {
    method: CONTRACTS.v20.llmConfigs.test.method,
  });
  if (!res.ok) throw new Error(`调用模型失败: ${res.error}`);
  return { body: res.body?.result ?? res.body?.data ?? res.body, raw: res };
}

function parseModelDefaults(modelParams: unknown): Record<string, unknown> {
  try {
    const raw = typeof modelParams === 'string' ? JSON.parse(modelParams) : modelParams;
    const defs = Array.isArray((raw as any)?.paramDefs) ? (raw as any).paramDefs : [];
    const out: Record<string, unknown> = {};
    for (const d of defs) {
      if (!d?.name || d.enabled === false) continue;
      let v = d.defaultValue;
      if (v === '' || v == null) continue;
      if (d.paramType === 'number') { const n = Number(v); if (Number.isFinite(n)) v = n; }
      if (d.paramType === 'boolean') v = v === true || v === 'true';
      out[String(d.name)] = v;
    }
    return out;
  } catch { return {}; }
}

/**
 * 直接调用 2.0 已配置模型（OpenAI 兼容 /v1/chat/completions）。
 * 说明：2.0 平台只提供配置管理与连通测试，没有“按配置发起推理”的公开接口（bundle 实测），
 * 因此这里读取配置的 endpoint/modelName/modelParams 直连模型服务；apiKey 不落日志、不返回前端。
 */
export async function invokeLlmConfig20(id: string, systemPrompt: string, userPrompt: string, opts?: { timeoutMs?: number; maxTokens?: number }): Promise<string> {
  // 列表/详情接口会把 apiKey 掩码（•••），直连模型会 401。
  // 编辑回显接口 /edit 返回未掩码密钥，仅在本函数内使用，绝不返回前端或写日志。
  let res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.edit.path.replace('{id}', id), { method: CONTRACTS.v20.llmConfigs.edit.method });
  if (!res.ok) {
    res = await requestWithAuth('v20', CONTRACTS.v20.llmConfigs.get.path.replace('{id}', id), { method: CONTRACTS.v20.llmConfigs.get.method });
    if (!res.ok) throw new Error(`读取 LLM 配置失败: ${res.error}`);
  }
  const cfg: any = res.body?.result ?? res.body?.data ?? res.body;
  const endpoint = String(cfg?.endpoint ?? '').trim();
  const model = String(cfg?.modelName ?? '').trim();
  if (!endpoint || !model) throw new Error('LLM 配置缺少 endpoint 或 modelName');
  const params = parseModelDefaults(cfg?.modelParams);
  const key = String(cfg?.apiKey ?? '').trim();
  const usableKey = key && !key.includes('*') && key.length > 8 ? key : '';
  // 推理型模型（Qwen/Turing 等 vLLM 部署）默认会先输出 thinking，挤占输出预算甚至触发服务 502；
  // 对这类模型显式关闭思考，只取最终 JSON。其他供应商不传该字段。
  const isThinkingModel = /qwen|turing/i.test(model) || 'chat_template_kwargs' in params;
  const requested = opts?.maxTokens ?? Math.min(2048, Math.max(512, Number(params.max_tokens) || 1024));
  // 推理型模型（DeepSeek/Qwen 等）会先消耗大量 reasoning token：预算不足时 content 为空。
  // 因此重试方向是“加预算”而不是降预算（降预算只会让 content 更拿不到）。
  const budgets = Array.from(new Set([requested, Math.max(requested * 2, 2048), 4096])).filter(n => n > 0);
  let lastErr: Error | null = null;
  for (const maxTokens of budgets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 90000);
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(usableKey ? { Authorization: `Bearer ${usableKey}` } : {}) },
        body: JSON.stringify({
          model,
          messages: [ { role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt } ],
          max_tokens: maxTokens,
          temperature: Number(params.temperature ?? 0.1),
          ...(isThinkingModel ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        }),
        signal: controller.signal,
      });
      if (!r.ok) {
        lastErr = new Error(`模型服务 HTTP ${r.status}`);
        if (r.status >= 500) continue; // 5xx 多为推理输出异常/过载：换预算重试
        throw lastErr;
      }
      const body: any = await r.json();
      const msg = body?.choices?.[0]?.message ?? {};
      // 注意 content 可能为空字符串，不能只做 ?? 兜底；reasoning_content 为 DeepSeek 思考字段。
      const text = String(msg.content || msg.reasoning_content || msg.reasoning || '').trim();
      if (text) return text;
      lastErr = new Error('模型未返回内容（可能 max_tokens 不足或仅返回 reasoning）');
    } catch (e: any) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (!/HTTP 5\d\d/.test(lastErr.message)) throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('模型调用失败');
}

export async function listServiceAddresses(): Promise<ServiceAddress20[]> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.serviceAddresses.list.path, { method: CONTRACTS.v20.serviceAddresses.list.method });
  if (!res.ok) throw new Error(`查询服务地址列表失败: ${res.error}`);
  // 真实 2.0 字段为 baseUrl（实测），兼容 url/address/host
  return pickList(res).map(a => ({ ...a, id: String(a.id ?? a.serviceAddressId), name: a.name, url: a.url ?? a.baseUrl ?? a.address ?? a.host, baseUrl: a.baseUrl, host: a.host }));
}

export async function listFolders(): Promise<Folder20[]> {
  // 实测真实接口为 GET /api/folders/tree（无参返回全部）；旧 /api/folders 已废弃（现场返回 999）
  const tree = await listFolderTree20();
  if (tree.length === 0) return [];
  // 迁移模块的文件夹仅关心工作流类（category=1）；扁平化 + 递归子级，全部可选
  const out: Folder20[] = [];
  const walk = (nodes: FolderTreeNode20[]) => {
    for (const n of nodes) { out.push({ id: n.id, name: n.name }); if (n.children?.length) walk(n.children); }
  };
  walk(tree.filter(n => n.category === 1));
  return out;
}

/** 文件夹树节点（真实 2.0 /api/folders/tree 返回结构，实测 2026-11-21） */
export interface FolderTreeNode20 {
  id: string; name: string; category: number;
  parentId: string | null; childFolderCount: number;
  workflowCount: number; directWorkflowCount: number;
  children: FolderTreeNode20[];
}

function mapFolderNode(f: any): FolderTreeNode20 {
  return {
    id: String(f.id ?? f.folderId ?? ''),
    name: String(f.name ?? ''),
    category: Number(f.category ?? 1),
    parentId: f.parentId == null ? null : String(f.parentId),
    childFolderCount: Number(f.childFolderCount ?? 0),
    workflowCount: Number(f.workflowCount ?? 0),
    directWorkflowCount: Number(f.directWorkflowCount ?? 0),
    children: Array.isArray(f.children) ? f.children.map(mapFolderNode) : [],
  };
}

export async function listFolderTree20(): Promise<FolderTreeNode20[]> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.folders.tree.path, { method: CONTRACTS.v20.folders.tree.method });
  // 容错：404 或业务码 999（历史现场）→ 空树，不阻断构建流程
  if (!res.ok) {
    if (res.httpStatus === 404 || res.bizCode === 999) return [];
    throw new Error(`查询文件夹树失败: ${res.error}`);
  }
  const d = res.body?.data ?? res.body?.result ?? res.body?.records ?? res.body;
  if (!Array.isArray(d)) return [];
  return d.map(mapFolderNode);
}

/** 把工作流移入文件夹（PUT /api/workflows/{id}/folder，body {folderId}；来源：真实前端 bundle 逆向） */
export async function setWorkflowFolder(workflowId: string, folderId: string): Promise<void> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.setWorkflowFolder.path.replace('{id}', workflowId), {
    method: CONTRACTS.v20.setWorkflowFolder.method,
    body: { folderId },
  });
  if (!res.ok) throw new Error(`工作流归入文件夹失败: ${res.error}`);
}

export async function listApiCategories(): Promise<Category20[]> {
  const res = await requestWithAuth('v20', CONTRACTS.v20.apiCategories.list.path, { method: CONTRACTS.v20.apiCategories.list.method });
  if (!res.ok) throw new Error(`查询 API 分类失败: ${res.error}`);
  return pickList(res).map(c => ({ id: String(c.id ?? c.categoryId), name: c.name }));
}

export function resultSummary(res: HttpResult): string {
  return redact(truncate(`${res.method} ${res.url} → HTTP ${res.httpStatus}${res.bizCode !== null ? ` code=${res.bizCode}` : ''} ${res.ok ? '' : `错误:${res.error}`}`));
}
