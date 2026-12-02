// 提示词版本采集器：从 2.0 拉取工作流各版本 LLM 节点的 System/User 提示词并归档
// 真实契约（2026-11-21 scripts/probe-versions.ts 实测 192.168.1.117:1881）：
//   GET /api/workflows?pageNum&pageSize&category(1=workflow 2=chatbot 3=subagent) → data.{records,total,size,current,pages}
//   GET /api/workflows/{id}/versions?pageNum&pageSize → data.{records,total,size,current,pages}，记录 {id,versionNumber,publishDescription,createdAt}
//   GET /api/workflows/{id}/versions/{versionId} → data.{...,versionStatus,dslContent(JSON 字符串)}
//   DSL llm 节点：data.messages = [{role:'system'|'user', content}], data.model = 模型配置 id
import { createHash } from 'node:crypto';
import { requestWithAuth } from './auth';
import { getSettings, createPwCollect, updatePwCollect, upsertPwWorkflow, upsertPwVersion, replacePwPrompts, listPwVersionIds, deletePwData, listPwWorkflows, listPwVersions, listPwPrompts, listPwPromptsByWorkflow, getPwWorkflow, setPwCollectOperator, updatePwVersionAuthor } from './db';
import { bus } from './pipeline/events';

export const PW_MODE_LABEL: Record<string, string> = { workflow: 'WorkFlow', chatbot: 'ChatBot' };
const MODE_CATEGORY: Record<string, number> = { workflow: 1, chatbot: 2 };

export interface CollectStats {
  folders: number; workflows: number; versions: number; llmNodes: number; prompts: number;
  skippedVersions: number; errors: Array<{ id: string; name: string; message: string }>;
}

const emptyStats = (): CollectStats => ({ folders: 0, workflows: 0, versions: 0, llmNodes: 0, prompts: 0, skippedVersions: 0, errors: [] });

// ---------- 运行状态（进程内） ----------
const running = new Map<number, { mode: string; cancelled: boolean }>();

export function isCollectRunning(mode?: string): boolean {
  for (const [, v] of running) if (!mode || v.mode === mode) return true;
  return false;
}

export function startPromptCollect(mode: 'workflow' | 'chatbot', opts: { folderIds?: string[]; full?: boolean; operator?: string } = {}): number {
  if (isCollectRunning()) throw new Error('已有采集任务在执行，请稍后重试');
  const s = getSettings();
  const sourceUrl = String(s.sys20?.url ?? '');
  const incremental = !opts.full && listPwWorkflows(mode).length > 0;
  const collectId = createPwCollect(mode, incremental, sourceUrl);
  if (opts.operator) { try { setPwCollectOperator(collectId, opts.operator); } catch { /* ignore */ } }
  running.set(collectId, { mode, cancelled: false });
  // 后台执行，不阻塞 HTTP 响应
  setImmediate(() => {
    runCollect(collectId, mode, { folderIds: opts.folderIds ?? [], full: !!opts.full }).catch(e => {
      updatePwCollect(collectId, { status: 'failed', error: String(e?.message ?? e), statsJson: JSON.stringify(emptyStats()), finishedAt: localNow() });
      bus.emit('prompts', { event: 'prompts', type: 'error', collectId, mode, message: String(e?.message ?? e) });
      running.delete(collectId);
    });
  });
  return collectId;
}

export function cancelPromptCollect(collectId: number): boolean {
  const r = running.get(collectId);
  if (!r) return false;
  r.cancelled = true;
  return true;
}

function localNow(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function emit(collectId: number, mode: string, e: Record<string, unknown>) {
  bus.emit('prompts', { event: 'prompts', collectId, mode, ...e });
}

// ---------- 2.0 拉取 ----------
/** 分页拉取工作流列表（真实分页信封 data.{records,total,pages}） */
async function fetchWorkflowPages(mode: string, onPage?: (rows: any[]) => void): Promise<any[]> {
  const category = MODE_CATEGORY[mode];
  const out: any[] = [];
  let pageNum = 1;
  for (;;) {
    const res = await requestWithAuth('v20', `/api/workflows?pageNum=${pageNum}&pageSize=100&category=${category}`, { method: 'GET' });
    if (!res.ok) throw new Error(`拉取工作流列表失败: ${res.error}`);
    const data = res.body?.data ?? res.body ?? {};
    const records: any[] = Array.isArray(data.records) ? data.records : [];
    out.push(...records);
    onPage?.(records);
    const pages = Number(data.pages ?? 1);
    if (records.length === 0 || pageNum >= pages) break;
    pageNum += 1;
  }
  return out;
}

/** 分页拉取版本列表 */
async function fetchVersionPages(workflowId: string): Promise<any[]> {
  const out: any[] = [];
  let pageNum = 1;
  for (;;) {
    const res = await requestWithAuth('v20', `/api/workflows/${workflowId}/versions?pageNum=${pageNum}&pageSize=50`, { method: 'GET' });
    if (!res.ok) throw new Error(`拉取版本列表失败: ${res.error}`);
    const data = res.body?.data ?? res.body ?? {};
    const records: any[] = Array.isArray(data.records) ? data.records : [];
    out.push(...records);
    const pages = Number(data.pages ?? 1);
    if (records.length === 0 || pageNum >= pages) break;
    pageNum += 1;
  }
  return out;
}

/** 拉取单个版本详情并解析 llm 节点提示词 */
async function fetchVersionDetail(workflowId: string, versionId: string): Promise<{ detail: any; rows: PromptRow[] }> {
  const res = await requestWithAuth('v20', `/api/workflows/${workflowId}/versions/${versionId}`, { method: 'GET' });
  if (!res.ok) throw new Error(`拉取版本详情失败: ${res.error}`);
  const detail = res.body?.data ?? res.body ?? {};
  const dslText = typeof detail.dslContent === 'string' ? detail.dslContent : JSON.stringify(detail.dslContent ?? null);
  let dsl: any = null;
  try {
    dsl = JSON.parse(dslText);
    // 兼容 dslContent 被二次序列化的情况
    if (typeof dsl === 'string') dsl = JSON.parse(dsl);
  } catch { /* 非 JSON：无提示词可抽取 */ }
  if (dsl && !Array.isArray(dsl.nodes) && Array.isArray(dsl.data?.nodes)) dsl = { ...dsl, ...dsl.data };
  const rows = dsl ? extractLlmRows(dsl) : [];
  return { detail, rows };
}

export interface PromptRow { nodeId: string; nodeName: string; nodeType: string; role: string; content: string; contentHash: string; contentLen: number; model: string | null }

/** messages 可能被平台存成 JSON 字符串、或挂在 config/llm 子对象下；统一取数组 */
function messagesOf(n: any): any[] {
  const candidates = [n?.data?.messages, n?.data?.config?.messages, n?.data?.llm?.messages, n?.data?.modelConfig?.messages, n?.messages];
  for (const raw of candidates) {
    let v: any = raw;
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch { continue; }
    }
    if (v && !Array.isArray(v) && Array.isArray(v.messages)) v = v.messages;
    if (Array.isArray(v) && v.length) return v;
  }
  return [];
}

/** 多模态 content（[{type:'text',text}]）压平成文本；对象保持 JSON 形态便于比对 */
function contentToText(c: any): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map(p => {
      if (typeof p === 'string') return p;
      if (p && typeof p === 'object') return String(p.text ?? p.content ?? JSON.stringify(p));
      return String(p ?? '');
    }).join('');
  }
  if (c && typeof c === 'object') return String(c.text ?? c.content ?? JSON.stringify(c));
  return String(c ?? '');
}

/** 显式提示词字段兜底：systemPrompt / userPrompt / instructions / prompt:{system,user} */
function explicitPrompts(n: any): Array<{ role: 'system' | 'user'; content: string }> {
  const d = n?.data ?? {};
  const out: Array<{ role: 'system' | 'user'; content: string }> = [];
  const sys = d.systemPrompt ?? d.instructions ?? (d.prompt && typeof d.prompt === 'object' ? d.prompt.system : undefined);
  const usr = d.userPrompt ?? (d.prompt && typeof d.prompt === 'object' ? d.prompt.user : undefined);
  if (typeof sys === 'string' && sys.trim()) out.push({ role: 'system', content: sys });
  if (typeof usr === 'string' && usr.trim()) out.push({ role: 'user', content: usr });
  return out;
}

/** 从 DSL 抽取 llm 节点（含带 messages 的 intent/react）的 system/user 提示词 */
export function extractLlmRows(dsl: any): PromptRow[] {
  const nodes: any[] = Array.isArray(dsl?.nodes) ? dsl.nodes : [];
  const out: PromptRow[] = [];
  for (const n of nodes) {
    const nodeId = String(n.id ?? n.nodeId ?? '');
    const base = {
      nodeId,
      nodeName: String(n.name ?? n.title ?? n.id ?? ''),
      nodeType: String(n.type ?? 'llm'),
      model: n?.data?.model != null ? String(n.data.model) : null,
    };
    // 同一节点内按 role+content 去重（messages 与显式字段可能重复）
    const seen = new Set<string>();
    const push = (role: 'system' | 'user', content: string) => {
      if (!content) return;
      const key = `${role}\u0000${content}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...base, role, content, contentHash: hashContent(content), contentLen: content.length });
    };

    const msgs = messagesOf(n);
    for (const m of msgs) {
      const rawRole = String(m?.role ?? '').toLowerCase();
      // human 是部分 DSL 对 user 的写法；assistant/tool 不算采集目标
      const role = rawRole === 'human' ? 'user' : rawRole;
      if (role !== 'system' && role !== 'user') continue;
      push(role, contentToText(m?.content));
    }
    if (!msgs.length) {
      for (const p of explicitPrompts(n)) push(p.role, p.content);
    }
  }
  return out;
}

function hashContent(content: string): string {
  return createHash('sha1').update(content, 'utf8').digest('hex').slice(0, 16);
}

// ---------- 采集执行 ----------
async function runCollect(collectId: number, mode: 'workflow' | 'chatbot', opts: { folderIds: string[]; full: boolean }) {
  const state = running.get(collectId);
  if (!state) return;
  const stats = emptyStats();
  const updateStats = () => updatePwCollect(collectId, { statsJson: JSON.stringify(stats) });
  const cancelled = () => state.cancelled;

  emit(collectId, mode, { type: 'progress', stage: 'prepare', message: '准备采集（读取 2.0 工作流）…', done: 0, total: 0, stats });

  try {
    // 全量模式：先清空本模式既有数据
    if (opts.full) {
      deletePwData(mode);
      emit(collectId, mode, { type: 'progress', stage: 'prepare', message: '全量模式：已清空既有采集数据', done: 0, total: 0, stats });
    }

    // 1) 文件夹树（用于 folderPath 与数量展示；失败不阻断，folderPath 留空）
    let folderPathMap = new Map<string, string>();
    try {
      const cat = MODE_CATEGORY[mode];
      const res = await requestWithAuth('v20', `/api/folders/tree?category=${cat}`, { method: 'GET' });
      const tree: any[] = Array.isArray(res.body?.data) ? res.body.data : Array.isArray(res.body?.result) ? res.body.result : Array.isArray(res.body) ? res.body : [];
      const walk = (nodes: any[], prefix: string) => {
        for (const f of nodes) {
          const p = prefix ? `${prefix} / ${f.name}` : String(f.name ?? '');
          folderPathMap.set(String(f.id), p);
          stats.folders += 1;
          if (Array.isArray(f.children)) walk(f.children, p);
        }
      };
      walk(tree, '');
    } catch (e: any) {
      stats.errors.push({ id: '(folders)', name: '文件夹树', message: String(e?.message ?? e) });
    }

    // 2) 工作流列表（分页）
    const workflows = await fetchWorkflowPages(mode);
    const wfTotal = workflows.length;
    stats.workflows = wfTotal;
    updateStats();
    emit(collectId, mode, { type: 'progress', stage: 'workflows', message: `发现 ${wfTotal} 个工作流，开始拉取版本…`, done: 0, total: wfTotal, stats });

    // 3) 逐工作流：版本列表 + 版本详情（并发池）
    const concurrency = clamp(Number(getSettings().general?.concurrency ?? 4), 1, 8);
    let wfDone = 0;
    let detailTotal = 0;
    let detailDone = 0;

    const poolRun = async (tasks: Array<() => Promise<void>>) => {
      let idx = 0;
      const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
        for (;;) {
          const i = idx++;
          if (i >= tasks.length || cancelled()) break;
          try { await tasks[i](); } catch { /* 单任务错误已内部记录 */ }
        }
      });
      await Promise.all(workers);
    };

    for (const wf of workflows) {
      if (cancelled()) break;
      const wfId = String(wf.id ?? '');
      const wfName = String(wf.name ?? wfId);
      const folderId = wf.folderId != null ? String(wf.folderId) : null;
      if (opts.folderIds.length && (!folderId || !opts.folderIds.includes(folderId))) { wfDone += 1; continue; }

      let versions: any[] = [];
      try {
        versions = await fetchVersionPages(wfId);
      } catch (e: any) {
        stats.errors.push({ id: wfId, name: wfName, message: `版本列表: ${String(e?.message ?? e)}` });
        wfDone += 1;
        emit(collectId, mode, { type: 'progress', stage: 'workflows', message: wfName, done: wfDone, total: wfTotal, stats });
        continue;
      }

      // 已归档版本（增量模式跳过）
      const knownIds = new Set(opts.full ? [] : listPwVersionIds(wfId));
      const newVersions = versions.filter(v => !knownIds.has(String(v.id)));
      stats.skippedVersions += versions.length - newVersions.length;

      // 增量跳过已有版本时，仍回填作者名（版本列表接口才有 createdByName）
      if (!opts.full) {
        for (const v of versions) {
          const vid = String(v.id ?? '');
          if (!vid || !knownIds.has(vid)) continue;
          const name = String((v as any)?.createdByName ?? '').trim();
          if (name) { try { updatePwVersionAuthor(vid, name); } catch { /* ignore */ } }
        }
      }

      upsertPwWorkflow({
        id: wfId, mode, category: MODE_CATEGORY[mode], folderId,
        folderPath: folderId ? (folderPathMap.get(folderId) ?? null) : null,
        name: wfName, code: String(wf.workflowCode ?? ''), description: String(wf.description ?? ''),
        publishedVersion: Number(wf.publishedVersion ?? 0), lastCollectId: collectId,
        updatedAt: wf.updatedAt != null ? String(wf.updatedAt) : null,
      });

      // 版本详情任务
      const tasks = newVersions.map(v => async () => {
        if (cancelled()) return;
        const vid = String(v.id ?? '');
        try {
          const { detail, rows } = await fetchVersionDetail(wfId, vid);
          const nodeIds = [...new Set(rows.map(r => r.nodeId))];
          upsertPwVersion({
            id: vid, workflowId: wfId, versionNumber: Number(detail.versionNumber ?? v.versionNumber ?? 0),
            publishDescription: detail.publishDescription != null ? String(detail.publishDescription) : null,
            versionStatus: detail.versionStatus != null ? String(detail.versionStatus) : null,
            createdAt: detail.createdAt != null ? String(detail.createdAt) : null,
            llmNodeCount: nodeIds.length, promptCount: rows.length,
          });
          replacePwPrompts(collectId, wfId, vid, rows);
          stats.versions += 1;
          stats.llmNodes += nodeIds.length;
          stats.prompts += rows.length;
        } catch (e: any) {
          stats.errors.push({ id: vid, name: `${wfName} v${v.versionNumber ?? '?'}`, message: String(e?.message ?? e) });
        } finally {
          detailDone += 1;
        }
      });
      detailTotal += tasks.length;
      await poolRun(tasks);

      wfDone += 1;
      stats.workflows = wfTotal;
      updateStats();
      emit(collectId, mode, { type: 'progress', stage: 'versions', message: `${wfName}（已归档 ${stats.versions} 个版本 / ${stats.prompts} 条提示词）`, done: detailDone, total: detailTotal, stats });
      if (cancelled()) break;
    }

    if (cancelled()) {
      updatePwCollect(collectId, { status: 'cancelled', statsJson: JSON.stringify(stats), finishedAt: localNow() });
      emit(collectId, mode, { type: 'cancelled', stats });
    } else {
      updatePwCollect(collectId, { status: 'done', statsJson: JSON.stringify(stats), finishedAt: localNow() });
      emit(collectId, mode, { type: 'done', stats });
    }
  } catch (e: any) {
    updatePwCollect(collectId, { status: 'failed', error: String(e?.message ?? e), statsJson: JSON.stringify(stats), finishedAt: localNow() });
    emit(collectId, mode, { type: 'error', message: String(e?.message ?? e), stats });
  } finally {
    running.delete(collectId);
  }
}

function clamp(n: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, n)); }

// ---------- 单个工作流重采 / 平台画布诊断 ----------
/** 解析平台工作流当前 DSL（GET /api/workflows/{id}.dslContent，兼容二次序列化） */
async function fetchCurrentDsl(workflowId: string): Promise<{ wf: any; dsl: any }> {
  const res = await requestWithAuth('v20', `/api/workflows/${workflowId}`, { method: 'GET' });
  if (!res.ok) throw new Error(`读取平台工作流失败: ${res.error}`);
  const wf: any = res.body?.data ?? res.body ?? {};
  let dsl: any = null;
  if (wf?.dslContent != null) {
    try {
      dsl = typeof wf.dslContent === 'string' ? JSON.parse(wf.dslContent) : wf.dslContent;
      if (typeof dsl === 'string') dsl = JSON.parse(dsl);
    } catch { dsl = null; }
  } else if (Array.isArray(wf?.nodes)) {
    dsl = { nodes: wf.nodes, edges: Array.isArray(wf.edges) ? wf.edges : [] };
  }
  if (dsl && !Array.isArray(dsl.nodes) && Array.isArray(dsl.data?.nodes)) dsl = { ...dsl, ...dsl.data };
  return { wf, dsl };
}

/** 诊断平台当前画布：节点数、LLM 节点及可抽取的提示词内容（只读，不修改平台） */
export async function inspectPlatformPrompts(workflowId: string): Promise<{
  workflowId: string; name: string; nodeCount: number; edgeCount: number;
  llmNodes: Array<{ id: string; name: string; type: string; model: string | null; prompts: Array<{ role: string; content: string }> }>;
  promptCount: number;
}> {
  const { wf, dsl } = await fetchCurrentDsl(workflowId);
  const nodes: any[] = Array.isArray(dsl?.nodes) ? dsl.nodes : [];
  const rows = dsl ? extractLlmRows(dsl) : [];
  const byNode = new Map<string, { id: string; name: string; type: string; model: string | null; prompts: Array<{ role: string; content: string }> }>();
  for (const r of rows) {
    const cur = byNode.get(r.nodeId) ?? { id: r.nodeId, name: r.nodeName, type: r.nodeType, model: r.model, prompts: [] };
    cur.model = cur.model ?? r.model;
    cur.prompts.push({ role: r.role, content: r.content });
    byNode.set(r.nodeId, cur);
  }
  return {
    workflowId,
    name: String(wf?.name ?? ''),
    nodeCount: nodes.length,
    edgeCount: Array.isArray(dsl?.edges) ? dsl.edges.length : 0,
    llmNodes: [...byNode.values()],
    promptCount: rows.length,
  };
}

/** 重新采集单个工作流（忽略增量标记，强制刷新其全部已发布版本） */
export async function recollectPromptWorkflow(workflowId: string, mode: 'workflow' | 'chatbot'): Promise<{
  workflowId: string; name: string; versions: number; llmNodes: number; prompts: number;
}> {
  if (isCollectRunning()) throw new Error('已有采集任务在执行，请稍后重试');
  const { wf } = await fetchCurrentDsl(workflowId);
  const existing = getPwWorkflow(workflowId);
  const name = String(wf?.name ?? existing?.name ?? workflowId);
  const versions = await fetchVersionPages(workflowId);
  const folderId = wf?.folderId != null ? String(wf.folderId) : (existing?.folderId ?? null);
  const collectId = Number(existing?.lastCollectId ?? 0);
  upsertPwWorkflow({
    id: workflowId, mode, category: MODE_CATEGORY[mode], folderId,
    folderPath: String(wf?.folderPath ?? '') || existing?.folderPath || null,
    name, code: String(wf?.workflowCode ?? existing?.code ?? ''),
    description: String(wf?.description ?? existing?.description ?? ''),
    publishedVersion: Number(wf?.publishedVersion ?? existing?.publishedVersion ?? 0),
    lastCollectId: collectId,
    updatedAt: wf?.updatedAt != null ? String(wf.updatedAt) : (existing?.updatedAt ?? null),
  });
  let llmNodeIds = new Set<string>();
  let prompts = 0;
  for (const v of versions) {
    const vid = String(v.id ?? '');
    if (!vid) continue;
    const { detail, rows } = await fetchVersionDetail(workflowId, vid);
    const nodeIds = [...new Set(rows.map(r => r.nodeId))];
    upsertPwVersion({
      id: vid, workflowId,
      versionNumber: Number(detail.versionNumber ?? v.versionNumber ?? 0),
      publishDescription: detail.publishDescription != null ? String(detail.publishDescription) : null,
      versionStatus: detail.versionStatus != null ? String(detail.versionStatus) : null,
      createdAt: detail.createdAt != null ? String(detail.createdAt) : null,
      llmNodeCount: nodeIds.length, promptCount: rows.length,
      // 作者名只在版本列表接口返回（详情接口为 null），必须从列表项取
      createdByName: String((v as any)?.createdByName ?? detail.createdByName ?? ''),
    });
    replacePwPrompts(collectId, workflowId, vid, rows);
    for (const id of nodeIds) llmNodeIds.add(id);
    prompts += rows.length;
  }
  return { workflowId, name, versions: versions.length, llmNodes: llmNodeIds.size, prompts };
}

// ---------- 行级 diff（LCS） ----------
export interface DiffLine { type: 'same' | 'added' | 'removed'; text: string; fromLn?: number | null; toLn?: number | null }

export function lineDiff(a: string, b: string): DiffLine[] {
  const A = a.split('\n');
  const B = b.split('\n');
  const n = A.length, m = B.length;
  // LCS DP
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  // 行号：fromLn 为基准版本行号，toLn 为目标版本行号（缺失侧为 null），便于定位
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ type: 'same', text: A[i], fromLn: i + 1, toLn: j + 1 }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'removed', text: A[i], fromLn: i + 1, toLn: null }); i++; }
    else { out.push({ type: 'added', text: B[j], fromLn: null, toLn: j + 1 }); j++; }
  }
  while (i < n) { out.push({ type: 'removed', text: A[i], fromLn: i + 1, toLn: null }); i++; }
  while (j < m) { out.push({ type: 'added', text: B[j], fromLn: null, toLn: j + 1 }); j++; }
  return out;
}

// ---------- 版本对比 / 节点历史（读取侧推导） ----------
export interface NodeDiff {
  key: string;          // nodeId + '/' + role
  nodeId: string; nodeName: string; role: string; model: string | null;
  status: 'unchanged' | 'modified' | 'added' | 'removed';
  contentFrom: string | null; contentTo: string | null;
  diff?: DiffLine[];
  sameCount?: number; addedCount?: number; removedCount?: number;
}

/** 两版本间按「节点+角色」粒度对比提示词 */
export function buildVersionDiff(workflowId: string, fromVersionId: string, toVersionId: string): NodeDiff[] {
  const from = listPwPrompts(fromVersionId);
  const to = listPwPrompts(toVersionId);
  const fromMap = new Map(from.map(p => [`${p.nodeId}/${p.role}`, p]));
  const toMap = new Map(to.map(p => [`${p.nodeId}/${p.role}`, p]));
  const out: NodeDiff[] = [];
  const allKeys = [...new Set([...fromMap.keys(), ...toMap.keys()])];
  for (const key of allKeys) {
    const f = fromMap.get(key);
    const t = toMap.get(key);
    const nodeId = (t ?? f)!.nodeId;
    const nodeName = (t ?? f)!.nodeName;
    const role = (t ?? f)!.role;
    const model = (t ?? f)!.model;
    if (!f && t) {
      out.push({ key, nodeId, nodeName, role, model, status: 'added', contentFrom: null, contentTo: t.content });
    } else if (f && !t) {
      out.push({ key, nodeId, nodeName, role, model, status: 'removed', contentFrom: f.content, contentTo: null });
    } else if (f!.content === t!.content) {
      out.push({ key, nodeId, nodeName, role, model, status: 'unchanged', contentFrom: f!.content, contentTo: t!.content });
    } else {
      const diff = lineDiff(f!.content, t!.content);
      const sameCount = diff.filter(d => d.type === 'same').length;
      const addedCount = diff.filter(d => d.type === 'added').length;
      const removedCount = diff.filter(d => d.type === 'removed').length;
      out.push({ key, nodeId, nodeName, role, model, status: 'modified', contentFrom: f!.content, contentTo: t!.content, diff, sameCount, addedCount, removedCount });
    }
  }
  return out;
}

/** 与前一版本对比的变更状态（版本详情页展示用）；null=无法判定，'first'=首版本 */
export function versionChangeStatus(workflowId: string, versionId: string): 'unchanged' | 'modified' | 'first' | null {
  const vers = listPwVersions(workflowId).sort((a, b) => a.versionNumber - b.versionNumber);
  const idx = vers.findIndex(v => v.id === versionId);
  if (idx < 0) return null;
  if (idx === 0) return 'first';
  const diffs = buildVersionDiff(workflowId, vers[idx - 1].id, versionId);
  return diffs.some(d => d.status !== 'unchanged') ? 'modified' : 'unchanged';
}

// ---------- 版本卡片变更摘要 ----------
export interface VersionChangeItem { nodeId: string; nodeName: string; role: string; status: 'new' | 'modified' | 'removed' }
export interface VersionChangeSummary {
  status: 'first' | 'unchanged' | 'modified';
  modified: number; added: number; removed: number; changed: number;
  /** 发生变化的 System / User 提示词项数（卡片上用 S/U 徽标区分） */
  systemCount: number; userCount: number;
  /** 该版本实际存在的 System / User 提示词项数（卡片逐行展示用） */
  systemTotal: number; userTotal: number;
  /** 本次变更涉及的 LLM 节点数（多节点变更时卡片提示） */
  changedNodeCount: number;
  items: VersionChangeItem[];
}

/** 每个版本相对上一版本的变化摘要（供版本时间线卡片可视化；首版本为初版） */
export function buildVersionChanges(workflowId: string): Record<string, VersionChangeSummary> {
  const versions = listPwVersions(workflowId).slice().sort((a, b) => a.versionNumber - b.versionNumber);
  const out: Record<string, VersionChangeSummary> = {};
  let prev: Map<string, PwPromptLike> | null = null;
  for (const v of versions) {
    const cur = new Map<string, PwPromptLike>(listPwPrompts(v.id).map(p => [`${p.nodeId}/${p.role}`, p] as [string, PwPromptLike]));
    const systemTotal = [...cur.values()].filter(p => p.role === 'system').length;
    const userTotal = [...cur.values()].filter(p => p.role === 'user').length;
    if (!prev) {
      out[v.id] = { status: 'first', modified: 0, added: cur.size, removed: 0, changed: 0, systemCount: 0, userCount: 0, systemTotal, userTotal, changedNodeCount: 0, items: [] };
      prev = cur;
      continue;
    }
    const items: VersionChangeItem[] = [];
    let modified = 0, added = 0, removed = 0;
    for (const [key, p] of cur) {
      const f = prev.get(key);
      if (!f) { added += 1; items.push({ nodeId: p.nodeId, nodeName: p.nodeName, role: p.role, status: 'new' }); }
      else if (f.contentHash !== p.contentHash) { modified += 1; items.push({ nodeId: p.nodeId, nodeName: p.nodeName, role: p.role, status: 'modified' }); }
    }
    for (const [key, f] of prev) {
      if (!cur.has(key)) { removed += 1; items.push({ nodeId: f.nodeId, nodeName: f.nodeName, role: f.role, status: 'removed' }); }
    }
    const changed = modified + added + removed;
    out[v.id] = {
      status: changed ? 'modified' : 'unchanged',
      modified, added, removed, changed,
      systemCount: items.filter(i => i.role === 'system').length,
      userCount: items.filter(i => i.role === 'user').length,
      systemTotal, userTotal,
      changedNodeCount: new Set(items.map(i => i.nodeId)).size,
      items,
    };
    prev = cur;
  }
  return out;
}

/** 节点提示词演化历史：每个「节点+角色」在各版本的内容与变更 */
export interface NodeHistoryEntry {
  nodeId: string; nodeName: string; role: string;
  versions: Array<{ versionId: string; versionNumber: number; content: string; contentHash: string; status: 'new' | 'unchanged' | 'modified' | 'removed'; model: string | null }>;
}

export function buildNodeHistory(workflowId: string): NodeHistoryEntry[] {
  const rows = listPwPromptsByWorkflow(workflowId);
  const nodes = new Map<string, NodeHistoryEntry>();
  const versions = listPwVersions(workflowId).sort((a, b) => a.versionNumber - b.versionNumber);
  // 按版本分组
  const perVersion = new Map<string, Map<string, PwPromptLike>>();
  for (const r of rows) {
    if (!perVersion.has(r.versionId)) perVersion.set(r.versionId, new Map());
    perVersion.get(r.versionId)!.set(`${r.nodeId}/${r.role}`, r);
  }
  for (const v of versions) {
    const prompts = perVersion.get(v.id) ?? new Map();
    const prevVer = versions.filter(x => x.versionNumber < v.versionNumber).pop();
    for (const key of prompts.keys()) {
      const p = prompts.get(key)!;
      const entry = nodes.get(key) ?? { nodeId: p.nodeId, nodeName: p.nodeName, role: p.role, versions: [] as NodeHistoryEntry['versions'] };
      let prev: PwPromptLike | undefined;
      if (prevVer) prev = perVersion.get(prevVer.id)?.get(key);
      const status: 'new' | 'unchanged' | 'modified' = !prev ? 'new' : prev.content === p.content ? 'unchanged' : 'modified';
      entry.versions.push({ versionId: v.id, versionNumber: v.versionNumber, content: p.content, contentHash: p.contentHash, status, model: p.model });
      nodes.set(key, entry);
    }
  }
  // 标记 removed：某版本缺失但曾出现过
  for (const [, entry] of nodes) {
    const present = new Set(entry.versions.map(x => x.versionNumber));
    for (const v of versions) {
      if (!present.has(v.versionNumber) && entry.versions.some(x => x.versionNumber < v.versionNumber)) {
        entry.versions.push({ versionId: v.id, versionNumber: v.versionNumber, content: '', contentHash: '', status: 'removed', model: null });
      }
    }
    entry.versions.sort((a, b) => a.versionNumber - b.versionNumber);
  }
  return [...nodes.values()].sort((a, b) => a.nodeName.localeCompare(b.nodeName) || a.role.localeCompare(b.role));
}

interface PwPromptLike { nodeId: string; nodeName: string; role: string; content: string; contentHash: string; model: string | null }
