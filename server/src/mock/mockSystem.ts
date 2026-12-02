// Mock 仿真：内存模拟 1.0 / 2.0 全部接口，保证无真实环境也能演示全链路
import type { HttpResult } from '../types';
import { SAMPLE_FLOW_ID, sampleFlow, SAMPLE_FLOW2_ID, sampleFlow2, SAMPLE_SUBFLOW_ID, sampleSubflow, mockV10ApiConfigs, mockV10Models, mockV20LlmConfigs, mockV20ApiConfigs, mockRunResponse } from './sampleFlow';
import { buildPromptFlows, MockPromptFlow } from './promptSeed';

interface WfState {
  id: string;
  name: string;
  workflowCode: string;
  category: number;
  folderId: string | null;
  visibility: number;
  description: string;
  tagIds: string[];
  draft: any | null;
  published: boolean;
  versions: Array<{ id: string; versionNumber: number }>;
}

let seq = 100;
const nextId = (p: string) => `${p}-${++seq}-${Date.now().toString(36)}`;

/** 仿真「AI 优化需求描述」：规范化整理（真实环境由所选模型改写，Mock 仅演示链路与回填） */
function mockNormalizeNl(text: string): string {
  let t = text
    .replace(/\s+/g, ' ')
    .replace(/^(?:我想|我希望|麻烦|请|帮我|需要)\s*/, '')
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/\s+([，,。；;：:！!？?])/g, '$1')
    .replace(/([，,。；;：:！!？?])\s+/g, '$1')
    .trim();
  if (!/[。！!？?]$/.test(t)) t += '。';
  return t.slice(0, 300);
}

// 占位验证码图片（Mock 模式不校验验证码内容；生成随机 4 位字符的可读 SVG，避免演示时看起来像坏图）
function mockCaptchaDataUrl(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  const lines = Array.from({ length: 5 }, () => {
    const x1 = Math.floor(Math.random() * 120), y1 = Math.floor(Math.random() * 48);
    const x2 = Math.floor(Math.random() * 120), y2 = Math.floor(Math.random() * 48);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#cbd5e1" stroke-width="1"/>`;
  }).join('');
  const dots = Array.from({ length: 18 }, () => `<circle cx="${Math.floor(Math.random() * 120)}" cy="${Math.floor(Math.random() * 48)}" r="1" fill="#e2e8f0"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="48" viewBox="0 0 120 48"><rect width="120" height="48" fill="#f8fafc"/>${lines}${dots}<text x="60" y="33" font-family="Menlo, Consolas, monospace" font-size="26" font-weight="700" letter-spacing="7" text-anchor="middle" fill="#334155">${code}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/** Mock 1.0 流程列表（演示搜索/前缀筛选/最近使用；真实环境由 1.0 接口返回） */
const MOCK_V10_FLOW_LIST = [
  { id: SAMPLE_FLOW_ID, code: 'JC_08_22', name: '刑事案件材料审查', updateTime: '2026-11-08 10:20:00' },
  { id: SAMPLE_FLOW2_ID, code: 'JC_JB_022', name: '案件材料双模式验证', updateTime: '2026-11-09 16:05:00' },
  { id: SAMPLE_SUBFLOW_ID, code: 'JC_HQSS', name: '联合分析子流程', updateTime: '2026-10-28 09:12:00' },
  { id: 'mock-flow-jc-jb-001', code: 'JC_JB_001', name: '案件受理审查', updateTime: '2026-10-12 14:00:00' },
  { id: 'mock-flow-jc-jb-002', code: 'JC_JB_002', name: '案件退回补充侦查', updateTime: '2026-10-15 11:30:00' },
  { id: 'mock-flow-jc-ys-001', code: 'JC_YS_001', name: '一审案件审查', updateTime: '2026-10-18 09:40:00' },
  { id: 'mock-flow-jc-ys-002', code: 'JC_YS_002', name: '一审判决书校对', updateTime: '2026-10-20 15:10:00' },
  { id: 'mock-flow-jc-zx-001', code: 'JC_ZX_001', name: '执行案件文书生成', updateTime: '2026-10-22 10:05:00' },
];

/** 2.0 预置已有工作流（模拟现场已存在内容：子流程按编码复用演示） */
const seededV20Workflows = (): WfState[] => [{
  id: 'wf-sub-wenshu', name: '文书校验（2.0 已有）', workflowCode: 'sub-wenshu-001',
  category: 1, folderId: null, visibility: 0,
  description: 'Mock 预置：模拟 2.0 已存在的子流程工作流', draft: null, published: true, tagIds: [],
  versions: [{ id: 'ver-sub-wenshu-1', versionNumber: 1 }],
}];

/** 2.0 预置文件夹（与真实 /api/folders/tree 结构一致；「2.0 侧新建目录 → 刷新拉取」演示时被追加） */
const SEED_FOLDERS = [
  { id: 'folder-1', name: '检察工作流', category: 1, parentId: null, childFolderCount: 0, workflowCount: 3, directWorkflowCount: 3 },
  { id: 'folder-2', name: '减刑假释', category: 1, parentId: null, childFolderCount: 0, workflowCount: 7, directWorkflowCount: 7 },
  { id: 'folder-3', name: '卷宗材料', category: 1, parentId: null, childFolderCount: 0, workflowCount: 2, directWorkflowCount: 2 },
  { id: 'folder-4', name: '对话应用', category: 2, parentId: null, childFolderCount: 0, workflowCount: 1, directWorkflowCount: 1 },
  { id: 'folder-5', name: '子代理分组', category: 3, parentId: null, childFolderCount: 0, workflowCount: 1, directWorkflowCount: 1 },
];

class MockState {
  v20Workflows: WfState[] = seededV20Workflows();
  /** 提示词版本采集：仿真 2.0 各文件夹工作流与版本 DSL（真实信封形状） */
  promptFlows: MockPromptFlow[] = buildPromptFlows();
  v20ApiConfigs: any[] = mockV20ApiConfigs.map(a => ({ ...a }));
  // 预置 2.0 LLM 配置（固定 id，供模型匹配演示），reset 时恢复为初始集
  v20LlmConfigs: any[] = mockV20LlmConfigs.map(l => ({ ...l }));
  serviceAddresses = [
    { id: '2116503638029217793', name: 'OCR服务', url: 'http://192.168.3.10:8080', host: '192.168.3.10:8080' },
    { id: '2116503638029217794', name: '案件服务', url: 'http://192.168.3.11:8080', host: '192.168.3.11:8080' },
  ];
  // 文件夹（与真实 2.0 /api/folders/tree 结构一致：category 1=workflow 2=chatbot 3=subagent）
  folders = SEED_FOLDERS.map(f => ({ ...f }));
  apiCategories = [{ id: 'cat-1', name: '检察业务' }];
  // 预置标签（与真实 2.0 GET /api/tags 结构一致 {id,name,color}，color 用真实 8 色枚举码）
  tags = [
    { id: 'tag-general', name: '通用任务', color: 'green' },
    { id: 'tag-jcy', name: '检察院', color: 'blue' },
    { id: 'tag-jx', name: '减刑', color: 'purple' },
    { id: 'tag-js', name: '假释', color: 'pink' },
    { id: 'tag-ban', name: '办案任务', color: 'red' },
    { id: 'tag-tj', name: '天津-通用', color: 'cyan' },
    { id: 'tag-xzfx', name: '行刑反向衔接', color: 'orange' },
    { id: 'tag-cdsc', name: '裁定审查', color: 'yellow' },
  ];
}

export const mockState = new MockState();

export function resetMock() {
  mockState.v20Workflows = seededV20Workflows();
  mockState.promptFlows = buildPromptFlows();
  mockState.v20ApiConfigs = mockV20ApiConfigs.map(a => ({ ...a })); // 预置 2.0 API 配置（API 复用候选目标）
  mockState.v20LlmConfigs = mockV20LlmConfigs.map(l => ({ ...l })); // 预置 2.0 LLM 配置（模型匹配目标）
  mockState.folders = SEED_FOLDERS.map(f => ({ ...f })); // 文件夹恢复为初始集（清理「2.0 侧新建目录」演示数据）
}

function ok(body: any): HttpResult {
  return {
    requestId: `mock-${Math.random().toString(36).slice(2, 8)}`,
    method: 'MOCK', url: 'mock://',
    httpStatus: 200, bizCode: 200, body, text: JSON.stringify(body),
    durationMs: Math.floor(Math.random() * 30) + 5, ok: true, error: null,
  };
}
function bizErr(code: number, message: string): HttpResult {
  return {
    requestId: `mock-${Math.random().toString(36).slice(2, 8)}`,
    method: 'MOCK', url: 'mock://',
    httpStatus: 200, bizCode: code, body: { code, message }, text: JSON.stringify({ code, message }),
    durationMs: 5, ok: false, error: `业务错误 code=${code} "${message}"`,
  };
}
function httpErr(status: number, message: string): HttpResult {
  return {
    requestId: `mock-${Math.random().toString(36).slice(2, 8)}`,
    method: 'MOCK', url: 'mock://',
    httpStatus: status, bizCode: null, body: { message }, text: JSON.stringify({ message }),
    durationMs: 5, ok: false, error: `HTTP ${status} ${message}`,
  };
}

const delay = async (ms = 0) => { await new Promise(r => setTimeout(r, ms)); };

export const MockSystem = {
  async handle(kind: 'v10' | 'v20', method: string, fullUrl: string, body: unknown, headers: Record<string, string>, _timeoutMs: number): Promise<HttpResult> {
    await delay(Math.floor(Math.random() * 40) + 10); // 模拟网络延迟，便于观察耗时
    let path: string;
    try {
      const u = new URL(fullUrl);
      path = u.pathname + u.search;
      // 列表接口带分页参数（pageNum/pageSize）时按路径匹配，忽略查询串；
      // 但 /api/workflows 列表需按 category/folderId/name 过滤（提示词版本采集），保留查询串
      if (u.search && /pageNum|pageSize|current|size/.test(u.search) && u.pathname !== '/api/workflows') path = u.pathname;
    } catch {
      path = fullUrl.split('?')[0] || fullUrl;
      if (path.startsWith('http')) path = new URL(path).pathname;
    }
    const bodyObj = (body ?? {}) as any;

    // ---- 运行接口：路径含 run/chat/execute 时返回样例运行响应 ----
    if (/run|chat|execute/i.test(path) && !/workflows\/[^/]+\/(draft|publish|versions)$/.test(path)) {
      const target = path.includes('bpm') ? 'v10' : 'v20';
      return ok(mockRunResponse(target as any, bodyObj));
    }

    if (kind === 'v10') return this.handleV10(method, path, bodyObj, headers);
    return this.handleV20(method, path, bodyObj, headers);
  },

  handleV10(method: string, path: string, body: any, headers: Record<string, string>): HttpResult {
    const authed = (headers['X-Access-Token'] || '').startsWith('mock-token');
    const url = new URL(path, 'http://mock10');
    const p = url.pathname;

    if (method === 'POST' && p === '/sys/login') {
      if (!body?.username || !body?.password) return bizErr(400, '用户名密码不能为空');
      return ok({ result: { token: `mock-token-v10-${Date.now()}` } });
    }
    // 验证码：随机 4 位字符的占位图（Mock 模式不校验验证码，任何输入都可通过登录）
    if (method === 'GET' && p.startsWith('/sys/randomImage/')) {
      return ok({ result: mockCaptchaDataUrl() });
    }
    if (!authed) return httpErr(401, '未认证');

    if (method === 'GET' && p === '/bpm/aiBpmModel/list') {
      const kw = String(url.searchParams.get('keyword') ?? '').trim().toLowerCase();
      const rows = MOCK_V10_FLOW_LIST.filter(f => !kw || f.code.toLowerCase().includes(kw) || f.name.toLowerCase().includes(kw));
      return ok({ result: { records: rows, total: rows.length } });
    }
    if (method === 'GET' && p === '/bpm/aiBpmModel/getInfoById') {
      // 真实接口参数名是 rowId（兼容旧 mock 的 id）
      const id = url.searchParams.get('rowId') ?? url.searchParams.get('id');
      if (id === SAMPLE_FLOW_ID) return ok({ result: { metaInfo: JSON.stringify(sampleFlow) } });
      if (id === SAMPLE_FLOW2_ID) return ok({ result: { metaInfo: JSON.stringify(sampleFlow2) } });
      if (id === SAMPLE_SUBFLOW_ID) return ok({ result: { metaInfo: JSON.stringify(sampleSubflow) } });
      return bizErr(400, `未找到流程 id=${id}（Mock 仅内置 ${SAMPLE_FLOW_ID} / ${SAMPLE_FLOW2_ID} / ${SAMPLE_SUBFLOW_ID}）`);
    }
    // 真实 1.0 API 配置接口：GET /dcp-data-api/allList?status=1 → result[]（Mock 兼容同路径）
    if (method === 'GET' && p === '/dcp-data-api/allList') return ok({ result: mockV10ApiConfigs });
    // 兼容旧路径（早期文档猜测路径，保留无害）
    if (method === 'GET' && p === '/api/api-configs') return ok({ result: mockV10ApiConfigs });
    // 真实 1.0 模型列表：POST /system/aiLlmProvider/grid 分页（body: pages/searchName/supplierCode）
    if (method === 'POST' && p === '/system/aiLlmProvider/grid') {
      const pages = body?.pages ?? {};
      const curPage = Math.max(1, Number(pages.curPage) || 1);
      const pageSize = Math.max(1, Number(pages.pageSize) || 20);
      const searchName = String(body?.searchName ?? '').trim().toLowerCase();
      const supplierCode = String(body?.supplierCode ?? '').trim();
      let rows = mockV10Models;
      if (searchName) rows = rows.filter(m => m.name.toLowerCase().includes(searchName) || m.code.toLowerCase().includes(searchName));
      if (supplierCode) rows = rows.filter(m => m.supplierCode === supplierCode);
      const start = (curPage - 1) * pageSize;
      return ok({ result: rows.slice(start, start + pageSize), total: rows.length });
    }
    if (method === 'GET' && p.startsWith('/api/api-configs/')) {
      const id = decodeURIComponent(p.split('/').pop()!);
      const hit = mockV10ApiConfigs.find(a => a.id === id || a.code === id);
      return hit ? ok({ result: hit }) : bizErr(400, `未找到 API 配置 ${id}`);
    }
    return httpErr(404, `Mock 1.0 未实现: ${method} ${p}`);
  },

  handleV20(method: string, path: string, body: any, headers: Record<string, string>): HttpResult {
    const authed = (headers['Authorization'] || '').startsWith('Bearer mock-token');
    const url = new URL(path, 'http://mock20');
    const p = url.pathname;

    if (method === 'POST' && p === '/api/auth/login') {
      if (!body?.username || !body?.password) return bizErr(400, '用户名密码不能为空');
      return ok({ data: { token: `mock-token-v20-${Date.now()}` } });
    }
    if (!authed) return httpErr(401, '未认证');

    // ---- workflows（列表：真实信封 data.{records,total,size,current,pages}；支持 category/folderId/name 过滤与分页）----
    if (method === 'GET' && p === '/api/workflows') {
      const category = url.searchParams.get('category') != null ? Number(url.searchParams.get('category')) : null;
      const folderId = url.searchParams.get('folderId');
      const name = (url.searchParams.get('name') ?? '').trim().toLowerCase();
      const pageNum = Math.max(1, Number(url.searchParams.get('pageNum') ?? 1));
      const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') ?? 10));
      const wfRecords = mockState.v20Workflows.map(w => ({
        id: w.id, workflowCode: w.workflowCode, name: w.name, description: w.description ?? '',
        icon: 'workflow', iconFileId: null, iconUrl: null, category: w.category, folderId: w.folderId,
        favorite: false, folderPath: null, visibility: w.visibility, status: 1,
        publishedVersion: w.versions.length, createdBy: 1, creatorName: 'admin',
        createdAt: '2026-11-01 10:00:00', updatedAt: '2026-11-18 10:00:00',
        tags: [], abnormalCount: null, lastAbnormalAt: null, lastRunStatus: null, lastRunAt: null,
      }));
      const promptRecords = mockState.promptFlows.map(f => ({
        id: f.id, workflowCode: f.workflowCode, name: f.name, description: f.description,
        icon: f.icon, iconFileId: null, iconUrl: null, category: f.category, folderId: f.folderId,
        favorite: f.favorite, folderPath: f.folderPath, visibility: f.visibility, status: f.status,
        publishedVersion: f.publishedVersion, createdBy: f.createdBy, creatorName: f.creatorName,
        createdAt: f.createdAt, updatedAt: f.updatedAt,
        tags: f.tags, abnormalCount: null, lastAbnormalAt: null, lastRunStatus: null, lastRunAt: null,
      }));
      let all = [...wfRecords, ...promptRecords];
      if (category != null) all = all.filter(w => w.category === category);
      if (folderId === 'null') all = all.filter(w => w.folderId == null);
      else if (folderId != null) all = all.filter(w => w.folderId === folderId);
      if (name) all = all.filter(w => w.name.toLowerCase().includes(name) || w.workflowCode.toLowerCase().includes(name));
      const total = all.length;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const start = (pageNum - 1) * pageSize;
      const records = all.slice(start, start + pageSize);
      return ok({ code: 200, message: 'ok', data: { records, total, size: pageSize, current: pageNum, pages } });
    }
    if (method === 'POST' && p === '/api/workflows') {
      if (!body?.name || !body?.workflowCode) return bizErr(400, 'name/workflowCode 必填');
      if (mockState.v20Workflows.some(w => w.workflowCode === body.workflowCode)) return bizErr(400, `编码 ${body.workflowCode} 已存在`);
      const wf: WfState = {
        id: nextId('wf'), name: body.name, workflowCode: body.workflowCode,
        category: body.category ?? 1, folderId: body.folderId ?? null,
        visibility: body.visibility ?? 0, description: body.description ?? '',
        tagIds: Array.isArray(body.tagIds) ? body.tagIds.map((v: any) => String(v)) : [],
        draft: null, published: false, versions: [],
      };
      mockState.v20Workflows.push(wf);
      return ok({ result: { id: wf.id } });
    }
    // 提示词版本：版本详情（真实信封 data.{...,versionStatus,dslContent}）
    const verDetailMatch = p.match(/^\/api\/workflows\/([^/]+)\/versions\/([^/]+)$/);
    if (verDetailMatch && method === 'GET') {
      const fid = decodeURIComponent(verDetailMatch[1]);
      const vid = decodeURIComponent(verDetailMatch[2]);
      const pf = mockState.promptFlows.find(x => x.id === fid);
      if (pf) {
        const v = pf.versions.find(x => x.id === vid);
        if (!v) return bizErr(400, `版本 ${vid} 不存在`);
        const { dslContent, ...meta } = v;
        return ok({ code: 200, message: 'ok', data: { ...meta, dslContent } });
      }
      const wf2 = mockState.v20Workflows.find(w => w.id === fid);
      if (wf2) {
        const v = wf2.versions.find(x => x.id === vid);
        if (!v) return bizErr(400, `版本 ${vid} 不存在`);
        const dsl = wf2.draft ?? { nodes: [], edges: [], globalVariables: [], metadata: { name: wf2.name } };
        return ok({ code: 200, message: 'ok', data: { id: v.id, versionNumber: v.versionNumber, publishDescription: `版本 ${v.versionNumber}`, createdBy: 1, createdByName: 'admin', createdAt: '2026-11-18 10:00:00', versionStatus: 'published', dslContent: JSON.stringify(dsl) } });
      }
      return bizErr(400, `工作流 ${fid} 不存在`);
    }

    const wfMatch = p.match(/^\/api\/workflows\/([^/]+)(?:\/(draft|publish|versions))?$/);
    if (wfMatch) {
      const id = decodeURIComponent(wfMatch[1]);
      const sub = wfMatch[2];
      // 提示词版本：版本列表（真实信封 data.{records,total,size,current,pages}）
      if (sub === 'versions' && method === 'GET') {
        const pf = mockState.promptFlows.find(x => x.id === id);
        const pageNum = Math.max(1, Number(url.searchParams.get('pageNum') ?? 1));
        const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') ?? 50));
        const wf2 = mockState.v20Workflows.find(w => w.id === id);
        if (pf) {
          const recs = pf.versions.map(v => ({ id: v.id, versionNumber: v.versionNumber, publishDescription: v.publishDescription, createdBy: v.createdBy, createdByName: v.createdByName, createdAt: v.createdAt }));
          const total = recs.length;
          const pages = Math.max(1, Math.ceil(total / pageSize));
          return ok({ code: 200, message: 'ok', data: { records: recs.slice((pageNum - 1) * pageSize, (pageNum - 1) * pageSize + pageSize), total, size: pageSize, current: pageNum, pages } });
        }
        if (!wf2) return bizErr(400, `工作流 ${id} 不存在`);
        const recs = wf2.versions.map(v => ({ id: v.id, versionNumber: v.versionNumber, publishDescription: `版本 ${v.versionNumber}`, createdBy: 1, createdByName: 'admin', createdAt: '2026-11-18 10:00:00' }));
        return ok({ code: 200, message: 'ok', data: { records: recs, total: recs.length, size: pageSize, current: 1, pages: 1 } });
      }
      const wf = mockState.v20Workflows.find(w => w.id === id);
      if (!wf) return bizErr(400, `工作流 ${id} 不存在`);
      if (!sub) {
        if (method === 'GET') return ok({ result: { id: wf.id, name: wf.name, workflowCode: wf.workflowCode, published: wf.published, versionNumber: wf.versions.length, tagIds: wf.tagIds, dsl: wf.draft } });
        return bizErr(400, `不支持的 HTTP 方法 ${method}`);
      }
      if (sub === 'draft' && method === 'PUT') {
        if (typeof body?.dslContent !== 'string') return bizErr(400, 'dslContent 必须是字符串');
        try { wf.draft = JSON.parse(body.dslContent); } catch { return bizErr(400, 'dslContent 不是合法 JSON'); }
        return ok({ code: 200, message: 'ok' });
      }
      if (sub === 'publish' && method === 'POST') {
        wf.published = true;
        const vn = wf.versions.length + 1;
        wf.versions.unshift({ id: nextId('ver'), versionNumber: vn });
        return ok({ code: 200, message: 'published', result: { versionNumber: vn } });
      }
    }

    // ---- api-configs ----
    if (p === '/api/api-configs') {
      if (method === 'GET') return ok({ result: mockState.v20ApiConfigs });
      if (method === 'POST') {
        if (!body?.name) return bizErr(400, 'name 必填');
        const id = nextId('api');
        mockState.v20ApiConfigs.push({ id, ...body });
        return ok({ result: { id } });
      }
    }
    if (method === 'GET' && p.startsWith('/api/api-configs/')) {
      const id = decodeURIComponent(p.split('/').pop()!);
      const hit = mockState.v20ApiConfigs.find(a => a.id === id);
      return hit ? ok({ result: hit }) : bizErr(400, `未找到 API 配置 ${id}`);
    }

    // ---- llm-configs ----
    if (p === '/api/llm-configs') {
      if (method === 'GET') return ok({ result: mockState.v20LlmConfigs });
      if (method === 'POST') {
        if (!body?.name) return bizErr(400, 'name 必填');
        const id = nextId('llm');
        mockState.v20LlmConfigs.push({ id, ...body });
        return ok({ result: { id } });
      }
    }
    if (p.startsWith('/api/llm-configs/')) {
      const rest = decodeURIComponent(p.slice('/api/llm-configs/'.length));
      const [rawId, sub] = rest.split('/');
      const idx = mockState.v20LlmConfigs.findIndex(a => a.id === rawId);
      if (sub === 'test' && method === 'POST') {
        if (idx < 0) return bizErr(400, `未找到 LLM 配置 ${rawId}`);
        const cfg = mockState.v20LlmConfigs[idx];
        const msg = String(body?.message ?? '').trim() || '你好';
        // 需求优化链路（/api/build/optimize-nl 转发）：仿真做规范化整理，真实环境由所选模型改写
        const OPT_MARK = '【需求优化】';
        if (msg.startsWith(OPT_MARK)) {
          const src = msg.slice(OPT_MARK.length).replace(/^[^：:]*[：:]\s*/, '').trim() || msg;
          const optimized = mockNormalizeNl(src);
          const pt = Math.max(6, Math.ceil(msg.length / 2));
          const ct = 20 + (optimized.length % 53);
          return ok({
            result: {
              modelName: cfg.modelName ?? cfg.name ?? '',
              reply: optimized,
              latencyMs: 320 + Math.floor(Math.random() * 380),
              tokenUsage: { prompt: pt, completion: ct, total: pt + ct },
            },
          });
        }
        const promptTokens = Math.max(4, Math.ceil(msg.length / 2));
        const completionTokens = 18 + (msg.length % 47);
        return ok({
          result: {
            modelName: cfg.modelName ?? cfg.name ?? '',
            reply: `【Mock 仿真】${cfg.name}（${cfg.modelName ?? ''}）已收到：「${msg}」。这里是本地仿真回复，用于演示「添加模型 → 调用测试」链路；接入真实 2.0 后将返回模型实际输出。`,
            latencyMs: 260 + Math.floor(Math.random() * 300),
            tokenUsage: { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens },
          },
        });
      }
      if (method === 'PUT') {
        if (idx < 0) return bizErr(400, `未找到 LLM 配置 ${rawId}`);
        mockState.v20LlmConfigs[idx] = { ...mockState.v20LlmConfigs[idx], ...body, id: rawId };
        return ok({ code: 200, message: 'updated', result: { id: rawId } });
      }
      if (method === 'DELETE') {
        if (idx < 0) return bizErr(400, `未找到 LLM 配置 ${rawId}`);
        mockState.v20LlmConfigs.splice(idx, 1);
        return ok({ code: 200, message: 'deleted' });
      }
      if (method === 'GET') {
        const hit = mockState.v20LlmConfigs.find(a => a.id === rawId);
        return hit ? ok({ result: hit }) : bizErr(400, `未找到 LLM 配置 ${rawId}`);
      }
    }

    if (method === 'GET' && p === '/api/service-addresses') return ok({ result: mockState.serviceAddresses });
    // 文件夹树（与真实 2.0 实测一致：GET /api/folders/tree，无参=全部，?category=1|2|3 数字过滤）
    if (method === 'GET' && p === '/api/folders/tree') {
      const cat = Number(url.searchParams.get('category') ?? '0');
      const list = mockState.folders
        .filter(f => !cat || f.category === cat)
        .map(f => ({ ...f, children: [] }));
      return ok({ code: 200, message: '操作成功', data: list });
    }
    if (method === 'GET' && p === '/api/folders') return ok({ result: mockState.folders });
    // 标签（与真实 2.0 bundle 逆向实测一致：GET/POST /api/tags；PUT /api/tags/workflow/{id} body {tagIds}）
    if (p === '/api/tags' && method === 'GET') {
      return ok({ code: 200, message: '操作成功', data: mockState.tags.map(t => ({ ...t })) });
    }
    if (p === '/api/tags' && method === 'POST') {
      const name = String(body?.name ?? '').trim().slice(0, 20);
      const color = String(body?.color ?? 'blue').trim();
      if (!name) return bizErr(400, '标签名不能为空');
      const dup = mockState.tags.find(t => t.name === name);
      if (dup) return ok({ code: 200, message: '操作成功', data: { ...dup } });
      const tag = { id: nextId('tag'), name, color };
      mockState.tags.push(tag);
      return ok({ code: 200, message: '操作成功', data: { ...tag } });
    }
    const tagWfMatch = p.match(/^\/api\/tags\/workflow\/([^/]+)$/);
    if (tagWfMatch && method === 'PUT') {
      const wf = mockState.v20Workflows.find(w => w.id === decodeURIComponent(tagWfMatch[1]));
      if (!wf) return bizErr(400, `工作流 ${tagWfMatch[1]} 不存在`);
      wf.tagIds = Array.isArray(body?.tagIds) ? body.tagIds.map((v: any) => String(v)) : [];
      return ok({ code: 200, message: '操作成功' });
    }
    // 工作流归入文件夹（PUT /api/workflows/{id}/folder，body {folderId}）
    const folderMatch = p.match(/^\/api\/workflows\/([^/]+)\/folder$/);
    if (folderMatch && method === 'PUT') {
      const wf = mockState.v20Workflows.find(w => w.id === decodeURIComponent(folderMatch[1]));
      if (!wf) return bizErr(400, `工作流 ${folderMatch[1]} 不存在`);
      wf.folderId = String(body?.folderId ?? null);
      return ok({ code: 200, message: '操作成功' });
    }
    if (method === 'GET' && p === '/api/api-categories') return ok({ result: mockState.apiCategories });

    return httpErr(404, `Mock 2.0 未实现: ${method} ${p}`);
  },
};
