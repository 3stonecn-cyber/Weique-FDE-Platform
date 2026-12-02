// 依赖规划器：API/LLM/子流程定义抽取、服务地址匹配、2.0 去重、降级占位
import type { FlowNode10, FlowJSON10, DepKind } from '../types';
import { DepPlan, DroppedParam, stripEditCtrl } from '../converter/engine';
import { getSettings, getDepByKey } from '../db';
import { listApiConfigs, getApiConfig, readFlowById } from '../api10';
import { listApiConfigs20, listLlmConfigs20, listServiceAddresses, listWorkflows, getWorkflow, ApiConfig20, LlmConfig20, ServiceAddress20 } from '../api20';
import { buildLoopBody, LoopBodyInfo } from '../converter/loopSplitter';
import { LlmParamDef } from '../converter/mappers';
import { scoreLlmCandidates, LLM_AUTO_THRESHOLD } from './llmMatch';

/** 2.0 已有 API 配置候选（带相似度分数与命中理由，供映射预览选择复用） */
export interface ApiCandidate20 {
  id: string;
  name: string;
  method: string;
  path: string;
  url: string;
  score: number;
  reason: string;
}

export interface ApiDef {
  key: string;
  name: string;
  method: string;
  path: string;
  url: string;
  headers: unknown;
  body: unknown;
  authType: string | null;
  isAuthApi: number;
  categoryId: string | null;
  host: string | null;
  serviceAddressId: string | null;
  serviceAddressName: string | null;
  missingFields: string[];
  status: 'mapped' | 'degraded' | 'failed';
  registeredId: string | null;
}

const LLM_PARAMS_TEMPLATE = JSON.stringify({
  paramDefs: [{
    name: 'temperature', paramType: 'number', widgetType: 'input', defaultValue: '0.7',
    minValue: '0', maxValue: '2', enumOptions: '', enabled: true,
  }],
});

/** 解析 2.0 LLM 配置的 modelParams JSON → paramDefs 列表（无效时返回 null） */
function parseParamDefs(l: LlmConfig20 | undefined | null): LlmParamDef[] | null {
  if (!l?.modelParams) return null;
  try {
    const j = JSON.parse(String(l.modelParams));
    const defs = Array.isArray(j?.paramDefs) ? j.paramDefs : null;
    if (!defs) return null;
    return defs
      .map((d: any) => ({
        name: String(d.name ?? ''),
        paramType: d.paramType,
        defaultValue: d.defaultValue,
        minValue: d.minValue,
        maxValue: d.maxValue,
      }))
      .filter((d: any) => d.name);
  } catch { return null; }
}

/** 1.0 模型 params（{model, temperature, top_p, ...}）→ 2.0 paramDefs 格式（剔除内部字段 model） */
function paramsToParamDefs(params: unknown): LlmParamDef[] {
  if (!params || typeof params !== 'object') return [];
  return Object.entries(params as Record<string, unknown>)
    .filter(([k, v]) => k !== 'model' && v !== undefined && v !== null)
    .map(([k, v]) => ({
      name: k,
      paramType: typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) ? 'number' : 'string',
      defaultValue: String(v),
      minValue: '',
      maxValue: '',
    }));
}

/** 1.0 模型参数中会被 2.0 配置丢弃/替代的项（供映射预览追溯） */
function collectDroppedParams(params: unknown, defs: LlmParamDef[] | null): DroppedParam[] {
  if (!params || typeof params !== 'object') return [];
  const allowed = defs ? new Set(defs.map(d => d.name)) : null;
  const out: DroppedParam[] = [];
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    if (k === 'model') {
      out.push({ name: k, value: String(v), reason: '1.0 内部字段：模型由 2.0 配置决定，不写入节点运行参数' });
      continue;
    }
    if (allowed && !allowed.has(k)) {
      out.push({ name: k, value: String(v), reason: '复用的 2.0 模型配置未定义该参数，运行时会被丢弃' });
    }
  }
  return out;
}

/** 复用的 2.0 工作流检查结果（占位/发布状态） */
export interface WorkflowInspection {
  nodeCount: number | null;
  edgeCount: number | null;
  published: boolean | null;
  placeholder: boolean;
  placeholderReason: string | null;
  name: string;
  workflowCode: string;
}

function parseWorkflowDsl(body: any): { nodes: any[]; edges: any[] } {
  const raw = body?.dslContent ?? body?.dsl ?? null;
  let parsed: any = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const nodes = Array.isArray(parsed?.nodes) ? parsed.nodes : (Array.isArray(body?.nodes) ? body.nodes : []);
  const edges = Array.isArray(parsed?.edges) ? parsed.edges : (Array.isArray(body?.edges) ? body.edges : []);
  return { nodes, edges };
}

function hostOf(url: string): string | null {
  try { return new URL(url).host; } catch { return null; }
}
function pathOf(url: string): string {
  try { return new URL(url).pathname; } catch { return ''; }
}
function normUrl(u: string): string { return u.replace(/\/+$/, ''); }

function apiPlanStatus(def: ApiDef, missing: string[]): DepPlan['status'] {
  return def.status === 'failed' ? 'failed' : (missing.length ? 'degraded' : 'mapped');
}

/** 为 1.0 API 定义在 2.0 已有配置中打分（供预览人工复用；标题参与匹配以适配 DSL 模式无内联定义场景） */
function scoreApiCandidates(def: Pick<ApiDef, 'method' | 'path' | 'url' | 'name' | 'key'>, v20Configs: ApiConfig20[], limit = 30): ApiCandidate20[] {
  const defHost = hostOf(def.url);
  const defName = String(def.name ?? '').replace(/\[待补全\]/g, '').trim().toLowerCase();
  // 分词（剔除通用动词/名词，避免「获取」「信息」等泛词造成误配）
  const STOP = new Set(['获取', '查询', '新增', '修改', '删除', '列表', '详情', '信息', '数据', '接口', '服务', '请求', '上传', '下载', '保存', '提交']);
  const defTokens = (defName.match(/[a-z]+|\d+|[\u4e00-\u9fa5]+/g) ?? [])
    .filter(t => (t.length >= 3 && /^[a-z\d]+$/.test(t)) || (/[\u4e00-\u9fa5]/.test(t) && t.length >= 2 && !STOP.has(t)));
  const regCode = def.key.startsWith('api|registered|') ? def.key.slice('api|registered|'.length) : '';
  const out: ApiCandidate20[] = [];
  for (const a of v20Configs) {
    const name = String(a.name ?? '');
    const nameLower = name.toLowerCase();
    const method = String(a.method ?? '').toUpperCase();
    const path = String(a.path ?? '');
    const url = String(a.url ?? '');
    const host = hostOf(url);
    let score = 0; let reason = '';
    if (regCode && (String(a.apiCode ?? '') === regCode || String(a.code ?? '') === regCode || a.id === regCode)) {
      score = 100; reason = '1.0 apiCode/apiId 一致';
    } else if (def.method && method === def.method && def.url && normUrl(url) === normUrl(def.url)) {
      score = 100; reason = 'method+url 完全一致（自动复用）';
    } else if (def.path && path && (path === def.path || path === `/${def.path}`)) {
      score = 75; reason = 'path 一致';
    } else if (defName && nameLower === defName) {
      score = 70; reason = '名称一致';
    } else if (defName && name && (nameLower.includes(defName) || defName.includes(nameLower)) && defName.length >= 2) {
      score = 60; reason = '名称包含';
    } else if (defTokens.length && defTokens.some(t => nameLower.includes(t))) {
      const matched = defTokens.filter(t => nameLower.includes(t)).length;
      score = Math.min(84, 50 + 10 * matched);
      reason = '名称部分重合';
    } else if (defHost && host && host === defHost) {
      score = 50; reason = '服务地址相同';
    } else if (def.method && method === def.method && def.path && path && path.includes(String(def.path).replace(/^\/+|\/+$/g, '')) && String(def.path).length >= 4) {
      score = 45; reason = 'method 一致且 path 包含';
    }
    if (score > 0) out.push({ id: String(a.id ?? a.apiConfigId ?? ''), name, method, path, url, score, reason });
  }
  out.sort((x, y) => (y.score - x.score) || (x.name.length - y.name.length));
  return out.slice(0, limit);
}

export class DepPlanner {
  private v10ApiCache: any[] | null = null;
  private v20ApiCache: ApiConfig20[] | null = null;
  private v20LlmCache: LlmConfig20[] | null = null;
  private v20Addrs: ServiceAddress20[] | null = null;
  private plansByKey = new Map<string, DepPlan>();
  /** 节点级编辑（映射预览人工确认），key = 1.0 节点 id */
  edits: Map<string, Record<string, unknown>> = new Map();
  private depth = 0;
  /** 2.0 工作流详情检查缓存（同一子流程被多个节点引用时只读一次） */
  private wfInspectCache = new Map<string, Promise<WorkflowInspection>>();

  /** 读取并检查复用的 2.0 工作流：是否占位空壳 / 是否已发布 */
  private inspectWorkflow(id: string, displayName: string): Promise<WorkflowInspection> {
    const hit = this.wfInspectCache.get(id);
    if (hit) return hit;
    const p = (async (): Promise<WorkflowInspection> => {
      try {
        const { body } = await getWorkflow(id);
        const { nodes, edges } = parseWorkflowDsl(body);
        const published = body?.publishedVersion != null
          || body?.published?.id != null
          || body?.publishVersion != null
          || body?.status === 1 || body?.status === '1' || body?.status === 'published';
        const businessNodes = nodes.filter(n => !['start', 'end'].includes(String(n?.type ?? '').toLowerCase()));
        let placeholderReason: string | null = null;
        const wfName = String(body?.name ?? displayName);
        if (/\[待补全\]/.test(wfName) || /\[待补全\]/.test(displayName)) {
          placeholderReason = '2.0 工作流名称带 [待补全] 标记';
        } else if (nodes.length === 0) {
          placeholderReason = '2.0 工作流没有可读节点（可能尚未保存画布）';
        } else if (businessNodes.length === 0) {
          placeholderReason = `仅包含 ${nodes.map(n => n?.type ?? '?').join(' / ')} 节点，没有业务节点`;
        }
        return {
          nodeCount: nodes.length,
          edgeCount: edges.length,
          published,
          placeholder: !!placeholderReason,
          placeholderReason,
          name: wfName,
          workflowCode: String(body?.workflowCode ?? body?.code ?? ''),
        };
      } catch {
        // 详情不可读不阻断迁移：发布状态标记为未知，不做占位判定
        return {
          nodeCount: null, edgeCount: null, published: null, placeholder: false, placeholderReason: null,
          name: displayName, workflowCode: '',
        };
      }
    })();
    this.wfInspectCache.set(id, p);
    return p;
  }

  setEdits(m: Map<string, Record<string, unknown>>) {
    this.edits = m;
    // 编辑可能影响 API/LLM 计划（payload 合并、复用选择），清空计划缓存重新规划
    this.plansByKey.clear();
  }

  async plan(kind: DepKind, node: FlowNode10, extra?: { loopBody?: LoopBodyInfo }): Promise<DepPlan> {
    switch (kind) {
      case 'api': return this.planApi(node);
      case 'llm': return this.planLlm(node);
      case 'subflow': return this.planSubflow(node);
      case 'loopbody': return this.planLoopBody(node, extra);
    }
  }

  private cached(key: string, make: () => Promise<DepPlan>): Promise<DepPlan> {
    const hit = this.plansByKey.get(key);
    if (hit) return Promise.resolve(hit);
    return make().then(p => { this.plansByKey.set(key, p); return p; });
  }

  // ---------- API ----------
  // 复用优先级：预览人工指定（__api.reuseId/forceNew）> 本地登记表 > 2.0 method+url 去重 > 新建（候选供预览改选）
  private async planApi(node: FlowNode10): Promise<DepPlan> {
    const def = await this.extractApiDef(node);

    const edits = this.edits.get(node.id) ?? {};
    const ctrl = (edits.__api ?? {}) as { reuseId?: string; forceNew?: boolean };

    const ensureCache = async (): Promise<ApiConfig20[]> => {
      if (!this.v20ApiCache) {
        try { this.v20ApiCache = await listApiConfigs20(); } catch { this.v20ApiCache = []; }
      }
      return this.v20ApiCache;
    };
    const candidates = async (): Promise<ApiCandidate20[]> => scoreApiCandidates(def, await ensureCache());
    const reusePlan = (hit: ApiConfig20, from: 'manual' | 'auto', cands?: ApiCandidate20[]): DepPlan => ({
      kind: 'api', key: def.key, name: def.name, status: 'mapped', missingFields: [],
      reuseId: hit.id, matchedFrom: from, matchedV20Name: hit.name ?? '', apiCandidates: cands,
    });

    // 0) 预览人工指定：复用某个 2.0 已有配置（覆盖一切自动逻辑，保证生产可控）
    if (typeof ctrl.reuseId === 'string' && ctrl.reuseId) {
      const cache = await ensureCache();
      const hit = cache.find(a => String(a.id) === ctrl.reuseId);
      if (hit) return reusePlan(hit, 'manual', await candidates());
      const { plan, missing } = await this.apiPayloadFromDef(def, node);
      missing.push(`人工指定复用的 2.0 API 配置 ${ctrl.reuseId} 不存在，改按新建（待确认）`);
      return { kind: 'api', key: def.key, name: def.name, status: apiPlanStatus(def, missing), missingFields: missing, payload: plan, apiCandidates: await candidates() };
    }
    if (ctrl.forceNew === true) {
      const { plan, missing } = await this.apiPayloadFromDef(def, node);
      return { kind: 'api', key: def.key, name: def.name, status: apiPlanStatus(def, missing), missingFields: missing, payload: plan, apiCandidates: await candidates() };
    }

    return this.cached(def.key, async () => {
      const cache = await ensureCache();
      const cands = await candidates();
      // 1) 本地依赖表去重（跨批次复用；补全 2.0 名称供预览展示）
      const local = getDepByKey('api', def.key);
      if (local?.targetId) {
        const cfg = cache.find(a => String(a.id ?? a.apiConfigId ?? '') === local.targetId);
        return {
          kind: 'api', key: def.key, name: def.name, status: 'mapped', missingFields: [], payload: undefined,
          reuseId: local.targetId, matchedFrom: 'auto', matchedV20Name: cfg ? String(cfg.name ?? '') : undefined,
          apiCandidates: cands,
        };
      }
      // 2) 2.0 现有配置去重：method+url 匹配（或 apiCode）
      const hit = cache.find(a => {
        const sameMethod = (a.method ?? '').toUpperCase() === def.method;
        const sameUrl = normUrl(String(a.url ?? '')) === normUrl(def.url);
        return sameMethod && sameUrl && def.url !== '';
      });
      if (hit) return reusePlan(hit, 'auto', cands);
      // 2.5) 无 1.0 定义（DSL 模式注册引用解析失败）时，按名称相似自动复用 2.0 已有配置
      // （仅限 failed：无内联定义且 1.0 配置不可达；名称重合 ≥55 分才触发，避免误配）
      if (def.status === 'failed') {
        const best = cands[0];
        if (best && best.score >= 55 && best.reason.startsWith('名称')) {
          const cfg = cache.find(a => String(a.id ?? a.apiConfigId ?? '') === best.id);
          if (cfg) {
            return {
              kind: 'api', key: def.key, name: def.name, status: 'mapped',
              missingFields: [`无 1.0 定义，按名称相似自动复用 2.0「${best.name}」（${best.reason} ${best.score}%，预览可改选/新建）`],
              reuseId: cfg.id, matchedFrom: 'auto', matchedV20Name: best.name, apiCandidates: cands,
            };
          }
        }
      }
      // 3) 无匹配 → 新建（候选列表供预览改选）
      const { plan, missing } = await this.apiPayloadFromDef(def, node);
      return { kind: 'api', key: def.key, name: def.name, status: apiPlanStatus(def, missing), missingFields: missing, payload: plan, apiCandidates: cands };
    });
  }

  async extractApiDef(node: FlowNode10): Promise<ApiDef> {
    const option = node.properties?.option ?? {};
    const title = node.properties?.nodeBase?.title ?? node.code;
    const missing: string[] = [];
    const hasInline = option.method !== undefined || option.path !== undefined || option.url !== undefined;
    let src: Record<string, any> = {};
    let registeredId: string | null = null;

    if (hasInline) {
      src = { method: option.method ?? option.requestType, path: option.path, url: option.url, headers: option.headers, body: option.body ?? option.paramJson, authType: option.authType, categoryId: option.categoryId ?? null };
    } else if (option.apiId || option.apiCode) {
      // 引用已注册：回调 1.0 配置
      registeredId = String(option.apiId ?? '');
      let cfg: any = null;
      try { cfg = await getApiConfig(String(option.apiId)); } catch { cfg = null; }
      if (!cfg) {
        try {
          if (!this.v10ApiCache) this.v10ApiCache = await listApiConfigs();
          cfg = this.v10ApiCache.find(c => c.id === String(option.apiId) || c.code === String(option.apiCode ?? option.apiId));
        } catch { cfg = null; }
      }
      if (cfg) {
        src = { method: cfg.method, path: cfg.path, url: cfg.url, headers: cfg.headers, body: cfg.body, authType: cfg.authType, categoryId: cfg.categoryId ?? null };
        src.__name = cfg.name;
      } else {
        // 完全拿不到 → 占位
        const name = `${title} [待补全]`;
        return {
          key: `api|registered|${registeredId}`, name,
          method: 'GET', path: '/placeholder/api', url: '', headers: [], body: '', authType: null, isAuthApi: 0,
          categoryId: null, host: null, serviceAddressId: null, serviceAddressName: null,
          missingFields: ['1.0 已注册 API 定义未获取到（api-configs 接口无返回）'],
          status: 'failed', registeredId,
        };
      }
    } else {
      return {
        key: `api|placeholder|${node.id}`, name: `${title} [待补全]`,
        method: 'GET', path: '/placeholder/api', url: '', headers: [], body: '', authType: null, isAuthApi: 0,
        categoryId: null, host: null, serviceAddressId: null, serviceAddressName: null,
        missingFields: ['节点无内联定义且无 apiId/apiCode'],
        status: 'failed', registeredId: null,
      };
    }

    const method = String(src.method ?? '').toUpperCase();
    if (!method) missing.push('method 缺失，默认 GET');
    if (!/^(GET|POST|PUT|DELETE|PATCH|HEAD)$/.test(method)) missing.push(`method=${method} 待确认`);

    let url = String(src.url ?? '');
    let path = String(src.path ?? '');
    if (!path || !path.startsWith('/')) {
      const fromUrl = pathOf(url);
      if (fromUrl) { path = fromUrl; missing.push('path 缺失，已从 url 解析'); }
      else missing.push('path 缺失');
    }
    const host = hostOf(url);
    if (!url) missing.push('url 缺失');
    if (!host) missing.push('host 未知（无法匹配服务地址）');
    if (src.authType === undefined || src.authType === null || src.authType === '') missing.push('authType 缺失，按 NONE 处理（待确认）');

    const settings = getSettings();
    const addr = host ? await this.matchAddress(host) : null;
    if (host && !addr) missing.push(`服务地址未匹配（host=${host}），需新建或补全`);

    const status: ApiDef['status'] = (missing.length === 0 || (missing.length <= 2 && method && path && url)) ? (missing.length === 0 ? 'mapped' : 'degraded') : 'degraded';
    const name = src.__name || title;

    return {
      key: `api|${method}|${normUrl(url || path)}`, name,
      method: method || 'GET', path: path.startsWith('/') ? path : `/${path}`, url, headers: src.headers ?? [],
      body: src.body ?? '', authType: src.authType ?? null, isAuthApi: src.authType ? 1 : 0,
      categoryId: src.categoryId ?? null, host,
      serviceAddressId: addr?.id ?? null, serviceAddressName: addr?.name ?? null,
      missingFields: missing, status, registeredId,
    };
  }

  async matchAddress(host: string): Promise<ServiceAddress20 | null> {
    if (!this.v20Addrs) {
      try { this.v20Addrs = await listServiceAddresses(); } catch { this.v20Addrs = []; }
    }
    const hit = this.v20Addrs.find(a => {
      if (a.host && a.host === host) return true;
      if (a.url) {
        try {
          const u = new URL(a.url.startsWith('http') ? a.url : `http://${a.url}`);
          if (u.host === host) return true;
        } catch { return false; }
      }
      return false;
    });
    return hit ?? null;
  }

  /** 构造 2.0 API 配置 payload（新建场景，合并节点级人工编辑，剔除控制键与节点 data 字段） */
  private async apiPayloadFromDef(def: ApiDef, node: FlowNode10): Promise<{ plan: Record<string, unknown>; missing: string[] }> {
    const settings = getSettings();
    let addrId = def.serviceAddressId;
    let addrName = def.serviceAddressName;
    const missing = [...def.missingFields];
    if (!addrId && def.host) {
      if (settings.sys20.defaultServiceAddressId) {
        addrId = settings.sys20.defaultServiceAddressId;
        missing.push(`服务地址未匹配，暂用默认 ${settings.sys20.defaultServiceAddressId}（待补全）`);
      } else {
        missing.push('serviceAddressId 缺失且未配置默认服务地址');
      }
    }
    if (!addrId && !def.host && settings.sys20.defaultServiceAddressId) {
      addrId = settings.sys20.defaultServiceAddressId;
      missing.push('host 未知，使用默认服务地址（待补全）');
    }
    // 仅允许人工编辑覆盖 2.0 API 配置字段，避免节点 data（apiId/apiName 等）污染创建请求
    const edits = stripEditCtrl(this.edits.get(node.id) ?? {});
    const allowed = ['name', 'categoryId', 'method', 'path', 'url', 'serviceAddressId', 'serviceAddressName', 'headers', 'bodyTemplate', 'authType', 'isAuthApi'];
    const apiEdits: Record<string, unknown> = {};
    for (const k of allowed) if (k in edits) apiEdits[k] = edits[k];
    // 失败降级：构造合法占位 payload（name 带 [待补全]，path /placeholder/*）
    let url = def.url;
    let path = def.path.startsWith('/') ? def.path : `/${def.path}`;
    if (def.status === 'failed') {
      const defAddr = this.v20Addrs?.find(a => a.id === settings.sys20.defaultServiceAddressId);
      const hostPart = defAddr?.url ? new URL(defAddr.url.startsWith('http') ? defAddr.url : `http://${defAddr.url}`).host : '127.0.0.1:8080';
      url = `http://${hostPart}/placeholder/api`;
      path = '/placeholder/api';
      addrId = addrId ?? settings.sys20.defaultServiceAddressId ?? null;
    }
    const plan = {
      name: def.name,
      categoryId: def.categoryId ?? null,
      method: def.method || 'GET',
      path,
      url,
      serviceAddressId: addrId,
      serviceAddressName: addrName ?? '',
      headers: def.headers ?? [],
      bodyTemplate: typeof def.body === 'string' ? def.body : JSON.stringify(def.body ?? {}),
      authType: def.authType ?? 'NONE',
      isAuthApi: def.authType ? 1 : 0,
      ...apiEdits,
    };
    return { plan, missing };
  }

  // ---------- LLM ----------
  // 复用优先级：预览人工指定（__llm.reuseId/forceNew）> 系统配置「模型匹配」llmMap > 本地登记表 > 相似度自动匹配 ≥ 85 分 > 新建
  private async planLlm(node: FlowNode10): Promise<DepPlan> {
    const option = node.properties?.option ?? {};
    const modelCode = String(option.modelCode ?? '');
    const modelName = String(option.modelCode ?? option.modelName ?? option.model ?? '');
    const title = node.properties?.nodeBase?.title ?? node.code;
    const key = `llm|${modelName || node.id}`;

    const edits = this.edits.get(node.id) ?? {};
    const ctrl = (edits.__llm ?? {}) as { reuseId?: string; forceNew?: boolean };

    const ensureCache = async (): Promise<LlmConfig20[]> => {
      if (!this.v20LlmCache) {
        try { this.v20LlmCache = await listLlmConfigs20(); } catch { this.v20LlmCache = []; }
      }
      return this.v20LlmCache;
    };
    const candidates = async (): Promise<DepPlan['llmCandidates']> =>
      scoreLlmCandidates(modelName || modelCode, await ensureCache());
    const reusePlan = (hit: LlmConfig20 | undefined, from: DepPlan['matchedFrom'], missing: string[] = [], cands?: DepPlan['llmCandidates']): DepPlan => {
      const defs = parseParamDefs(hit);
      return {
        kind: 'llm', key, name: modelName, status: 'mapped', missingFields: missing,
        reuseId: hit?.id ?? '', matchedFrom: from, matchedV20Name: hit ? (hit.name ?? hit.modelName ?? '') : '', llmCandidates: cands,
        llmParamDefs: defs,
        droppedLlmParams: collectDroppedParams(option.params, defs),
      };
    };

    // 0) 预览人工指定：选择复用某个 2.0 已有配置（覆盖一切自动逻辑，保证生产可控）
    if (typeof ctrl.reuseId === 'string' && ctrl.reuseId) {
      const cache = await ensureCache();
      const hit = cache.find(l => l.id === ctrl.reuseId);
      if (hit) return reusePlan(hit, 'manual', [], await candidates());
      const { payload, missing, paramDefs } = this.buildLlmPayload(node, modelName, title, option);
      missing.push(`人工指定复用的 2.0 配置 ${ctrl.reuseId} 不存在，改按新建（待确认）`);
      return { kind: 'llm', key, name: modelName, status: 'degraded', missingFields: missing, payload, llmCandidates: await candidates(), llmParamDefs: paramDefs, droppedLlmParams: collectDroppedParams(option.params, paramDefs) };
    }
    if (ctrl.forceNew === true) {
      const { payload, missing, paramDefs } = this.buildLlmPayload(node, modelName, title, option);
      return { kind: 'llm', key, name: modelName || title, status: missing.length ? 'degraded' : 'mapped', missingFields: missing, payload, llmCandidates: await candidates(), llmParamDefs: paramDefs, droppedLlmParams: collectDroppedParams(option.params, paramDefs) };
    }

    // 1) 系统配置「模型匹配」：命中后直接替换为 2.0 对应模型，不新建。
    // 放在计划缓存之前，配置变更后无需重启即可生效。
    const settings = getSettings();
    const entry = (settings.llmMap ?? []).find(e =>
      (e.v10Code && (e.v10Code === modelCode || e.v10Code === modelName)) ||
      (e.v10Name && (e.v10Name === modelName || e.v10Name === title))
    );
    if (entry) {
      if (entry.v20Id) {
        const cache = await ensureCache();
        const hit = cache.find(l => l.id === entry.v20Id);
        if (hit) return reusePlan(hit, 'llmMap', [], await candidates());
        const { payload, missing, paramDefs } = this.buildLlmPayload(node, modelName, title, option);
        missing.push(`模型匹配指向的 2.0 模型 id「${entry.v20Id}」未找到，按 1.0 模型新建占位配置（待回填）`);
        return { kind: 'llm', key, name: modelName, status: 'degraded', missingFields: missing, payload, llmCandidates: await candidates(), llmParamDefs: paramDefs, droppedLlmParams: collectDroppedParams(option.params, paramDefs) };
      }
      if (entry.v20Name) {
        const cache = await ensureCache();
        const hit = cache.find(l => (l.modelName && l.modelName === entry.v20Name) || l.name === entry.v20Name);
        if (hit) {
          return reusePlan(hit, 'llmMap', [], await candidates());
        }
        // 指向的 2.0 模型不存在：降级为新建占位配置并告警待回填
        const { payload, missing, paramDefs } = this.buildLlmPayload(node, modelName, title, option);
        missing.push(`模型匹配指向的 2.0 模型「${entry.v20Name}」未找到，按 1.0 模型新建占位配置（待回填）`);
        return { kind: 'llm', key, name: modelName, status: 'degraded', missingFields: missing, payload, llmCandidates: await candidates(), llmParamDefs: paramDefs, droppedLlmParams: collectDroppedParams(option.params, paramDefs) };
      }
    }

    return this.cached(key, async () => {
      const cache = await ensureCache();
      const local = getDepByKey('llm', key);
      if (local?.targetId) {
        const cfg = cache.find(l => l.id === local.targetId);
        return reusePlan(cfg, 'auto');
      }
      // 2) 相似度自动匹配（精确 / 包含，≥85 分）→ 直接复用 2.0 已有配置
      const cands = scoreLlmCandidates(modelName || modelCode, cache);
      const best = cands.find(c => c.score >= LLM_AUTO_THRESHOLD);
      if (best) {
        const cfg = cache.find(l => l.id === best.id);
        return reusePlan(cfg ?? ({ id: best.id, name: best.name, modelName: best.modelName } as LlmConfig20), 'auto', [], cands);
      }
      // 3) 无匹配 → 新建 2.0 配置（候选列表供预览改选）
      const { payload, missing, paramDefs } = this.buildLlmPayload(node, modelName, title, option);
      return { kind: 'llm', key, name: modelName || title, status: missing.length ? 'degraded' : 'mapped', missingFields: missing, payload, llmCandidates: cands, llmParamDefs: paramDefs, droppedLlmParams: collectDroppedParams(option.params, paramDefs) };
    });
  }

  /** 构造 2.0 LLM 配置 payload（新建场景，合并节点级人工编辑，剔除控制键与节点 data 字段） */
  private buildLlmPayload(node: FlowNode10, modelName: string, title: string, option: Record<string, any>): { payload: Record<string, unknown>; missing: string[]; paramDefs: LlmParamDef[] } {
    const endpoint = option.endpoint ?? option.baseUrl ?? '';
    const missing: string[] = [];
    if (!modelName) missing.push('modelName 缺失');
    if (!endpoint) missing.push('endpoint 缺失（使用占位地址，待补全）');
    // 1.0 params（{model, temperature, ...}）→ 2.0 paramDefs（剔除内部字段 model）
    const paramDefs = paramsToParamDefs(option.params);
    // 仅允许人工编辑覆盖 2.0 LLM 配置字段，避免节点 data（model/messages 等）污染创建请求
    const edits = stripEditCtrl(this.edits.get(node.id) ?? {});
    const allowed = ['name', 'endpoint', 'modelName', 'apiKey', 'modelParams', 'status', 'visionEnabled', 'toolCallEnabled', 'responseFormatSupport', 'responseTransform'];
    const llmEdits: Record<string, unknown> = {};
    for (const k of allowed) if (k in edits) llmEdits[k] = edits[k];
    return {
      payload: {
        name: modelName || `${title} [待补全]`,
        endpoint: endpoint || 'http://127.0.0.1:8080/v1/chat/completions',
        modelName: modelName || 'unknown',
        modelParams: JSON.stringify({
          paramDefs: paramDefs.length
            ? paramDefs.map(d => ({ ...d, widgetType: 'input', enumOptions: '', enabled: true }))
            : (JSON.parse(LLM_PARAMS_TEMPLATE).paramDefs),
        }),
        apiKey: '',
        status: 1,
        visionEnabled: 0,
        toolCallEnabled: 0,
        responseFormatSupport: 'none',
        responseTransform: '',
        ...llmEdits,
      },
      missing,
      paramDefs,
    };
  }

  // ---------- 子流程 ----------
  // 复用优先级：本地登记表 > 2.0 已有工作流按 workflowCode===subProcessId 复用（trackLatest，无 versionId）> 1.0 读取迁移
  private async planSubflow(node: FlowNode10): Promise<DepPlan> {
    const option = node.properties?.option ?? {};
    const subId = String(option.subProcessId ?? '');
    const name = String(option.subProcessName ?? node.properties?.nodeBase?.title ?? '子流程');
    const key = `subflow|${subId || node.id}`;
    return this.cached(key, async () => {
      const local = getDepByKey('subflow', key);
      if (local?.targetId) {
        // 已登记复用：仍检查 2.0 工作流是否占位/未发布，避免历史登记掩盖空壳
        const info = await this.inspectWorkflow(local.targetId, name);
        return this.subflowReusePlan(key, name, local.targetId, info);
      }
      if (!subId) {
        return { kind: 'subflow', key, name: `${name} [待补全]`, status: 'failed', missingFields: ['subProcessId 缺失'], payload: undefined, sourceFlow: emptySubflow(name) };
      }
      // 2.0 已有工作流按编码复用（与生产手工迁移一致：trackLatest=true，不写 versionId）
      try {
        const wfs = await listWorkflows();
        const hit = wfs.find(w => String(w.workflowCode ?? w.code ?? '') === subId);
        if (hit) {
          const info = await this.inspectWorkflow(String(hit.id), String(hit.name ?? name));
          return this.subflowReusePlan(key, name, String(hit.id), info);
        }
      } catch (e: any) {
        // 2.0 列表不可用不阻断：回落 1.0 读取迁移
      }
      return this.subflowFromV10(subId, name, key);
    });
  }

  /** 复用 2.0 子流程的计划（带占位/发布状态检查） */
  private subflowReusePlan(key: string, name: string, reuseId: string, info: WorkflowInspection): DepPlan {
    return {
      kind: 'subflow', key,
      name: info.name || name,
      status: info.placeholder ? 'degraded' : 'mapped',
      missingFields: info.placeholder ? [`复用的 2.0 子流程疑似占位：${info.placeholderReason}`] : [],
      reuseId, reuseVersionId: null, matchedFrom: 'code', matchedV20Name: info.name || name,
      placeholder: info.placeholder,
      placeholderReason: info.placeholderReason ?? undefined,
      reusePublished: info.published,
      reuseNodeCount: info.nodeCount,
    };
  }

  private async subflowFromV10(subId: string, name: string, key: string): Promise<DepPlan> {
    try {
      const { flow } = await readFlowById(subId);
      return { kind: 'subflow', key, name, status: 'mapped', missingFields: [], sourceFlow: flow };
    } catch (e: any) {
      return {
        kind: 'subflow', key, name: `${name} [待补全]`, status: 'degraded',
        missingFields: [`子流程 ${subId} 读取失败: ${e?.message ?? e}`],
        sourceFlow: emptySubflow(`${name} [待补全]`),
      };
    }
  }

  // ---------- 循环体 ----------
  private async planLoopBody(node: FlowNode10, extra?: { loopBody?: LoopBodyInfo }): Promise<DepPlan> {
    const info = extra?.loopBody ?? buildLoopBody(node);
    const key = info?.key ?? `loopbody|${node.id}`;
    const option = node.properties?.option ?? {};
    const inline = option.method !== undefined || option.path !== undefined || option.url !== undefined || option.apiId !== undefined || option.apiCode !== undefined;

    // 循环体内 API 的复用决策：每次规划都评估（planApi 按 def.key 缓存，人工指定在缓存外即时生效）
    let loopApi: DepPlan['loopApi'];
    if (inline) {
      const apiPlan = await this.planApi(node);
      loopApi = {
        action: apiPlan.reuseId ? 'reuse' : 'create',
        reuseId: apiPlan.reuseId ?? null,
        reuseName: apiPlan.matchedV20Name ?? null,
        matchedFrom: apiPlan.matchedFrom === 'manual' || apiPlan.matchedFrom === 'auto' ? apiPlan.matchedFrom : null,
        candidates: apiPlan.apiCandidates ?? [],
      };
      // 预览人工指定同样作用于循环体：复制 edits 到体内 api 副本节点（loopSplitter 约定 id = {node.id}-bodyapi）
      const edit = this.edits.get(node.id);
      if (edit) this.edits.set(`${node.id}-bodyapi`, edit);
    }

    const base = await this.cached(key, async () => {
      const local = getDepByKey('loopbody', key);
      if (local?.targetId && local?.versionId) {
        return { kind: 'loopbody', key, name: info?.bodyName ?? '循环体', status: 'mapped', missingFields: [], reuseId: local.targetId, reuseVersionId: local.versionId };
      }
      if (!info) {
        return { kind: 'loopbody', key, name: '循环体 [待补全]', status: 'failed', missingFields: ['循环体构造失败'], sourceFlow: emptySubflow('循环体 [待补全]') };
      }
      return {
        kind: 'loopbody', key, name: info.bodyName,
        status: inline ? 'mapped' : 'degraded',
        missingFields: inline ? [] : ['循环体内 API 无定义（待补全）'],
        sourceFlow: info.bodyFlow,
      };
    });
    return { ...base, loopApi };
  }
}

function emptySubflow(name: string): FlowJSON10 {
  return {
    nodes: [
      { id: 'es-1', code: 'StartNode_es', x: 80, y: 100, type: 'StartNode', properties: { nodeBase: { code: 'StartNode_es', title: '开始' }, option: { paramList: [{ name: 'input', key: 'input', type: 'string' }] } } },
      { id: 'es-2', code: 'EndNode_es', x: 320, y: 100, type: 'EndNode', properties: { nodeBase: { code: 'EndNode_es', title: '结束' }, option: { paramList: [{ key: 'result', value: '${svcVars.StartNode_es.response}' }] } } },
    ],
    edges: [{ id: 'es-e1', sourceNodeId: 'es-1', targetNodeId: 'es-2' }],
  };
}
