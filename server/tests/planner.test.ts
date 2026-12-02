// 依赖规划器测试：子流程按编码复用、API 人工复用/名称自动复用/去重/强制新建
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FlowNode10 } from '../src/types';
import { subflowCode } from '../src/deps/registry';

const mocks = vi.hoisted(() => ({
  getDepByKey: vi.fn(),
  getSettings: vi.fn(),
  getApiConfig: vi.fn(),
  listApiConfigs: vi.fn(),
  readFlowById: vi.fn(),
  listApiConfigs20: vi.fn(),
  listLlmConfigs20: vi.fn(),
  listServiceAddresses: vi.fn(),
  listWorkflows: vi.fn(),
  getWorkflow: vi.fn(),
}));

vi.mock('../src/db', () => ({
  getSettings: mocks.getSettings,
  getDepByKey: mocks.getDepByKey,
}));
vi.mock('../src/api10', () => ({
  listApiConfigs: mocks.listApiConfigs,
  getApiConfig: mocks.getApiConfig,
  readFlowById: mocks.readFlowById,
}));
vi.mock('../src/api20', () => ({
  listApiConfigs20: mocks.listApiConfigs20,
  listLlmConfigs20: mocks.listLlmConfigs20,
  listServiceAddresses: mocks.listServiceAddresses,
  listWorkflows: mocks.listWorkflows,
  getWorkflow: mocks.getWorkflow,
}));

import { DepPlanner } from '../src/deps/planner';

function node(type: string, option: Record<string, any>, title = '节点'): FlowNode10 {
  return {
    id: 'n1', code: `${type}_c1`, x: 0, y: 0, type,
    properties: { nodeBase: { code: `${type}_c1`, title }, option },
  };
}

const apiNodes = (option: Record<string, any>, title = '获取OCR内容'): FlowNode10 => node('ApiNode', option, title);
const subflowNode = (option: Record<string, any>): FlowNode10 => node('SubProcessNode', option, '联合分析');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSettings.mockReturnValue({ sys20: { defaultServiceAddressId: 'sa-1' }, llmMap: [] });
  mocks.getDepByKey.mockReturnValue(undefined);
  mocks.listServiceAddresses.mockResolvedValue([]);
  mocks.listLlmConfigs20.mockResolvedValue([]);
  mocks.listWorkflows.mockResolvedValue([]);
  // 2.0 工作流详情：默认内容正常且已发布（占位/未发布由具体用例覆盖）
  mocks.getWorkflow.mockResolvedValue({
    body: {
      name: '联合分析子流程', workflowCode: 'JC_HQSS', publishedVersion: 2, status: 1,
      dslContent: JSON.stringify({ nodes: [{ type: 'start' }, { type: 'api' }], edges: [] }),
    },
  });
  mocks.readFlowById.mockRejectedValue(new Error('1.0 不可达'));
  // 1.0 配置不可达（DSL 模式典型场景）
  mocks.getApiConfig.mockRejectedValue(new Error('不可达'));
  mocks.listApiConfigs.mockRejectedValue(new Error('不可达'));
});

describe('planSubflow：2.0 按 workflowCode 复用', () => {
  it('2.0 存在同编码工作流 → 复用且不带 versionId（trackLatest）', async () => {
    mocks.listWorkflows.mockResolvedValue([{ id: 'w1', workflowCode: 'JC_HQSS', name: '联合分析子流程' }]);
    const p = await new DepPlanner().plan('subflow', subflowNode({ subProcessId: 'JC_HQSS', subProcessName: '联合分析' }));
    expect(p.reuseId).toBe('w1');
    expect(p.reuseVersionId).toBeNull();
    expect(p.matchedFrom).toBe('code');
    expect(p.status).toBe('mapped');
    expect(p.sourceFlow).toBeUndefined();
  });

  it('2.0 无同编码工作流 → 回落 1.0 读取（失败则占位降级）', async () => {
    mocks.listWorkflows.mockResolvedValue([{ id: 'w9', workflowCode: 'OTHER' }]);
    const p = await new DepPlanner().plan('subflow', subflowNode({ subProcessId: 'JC_HQSS', subProcessName: '联合分析' }));
    expect(p.reuseId).toBeUndefined();
    expect(p.status).toBe('degraded');
    expect(p.sourceFlow?.nodes.length).toBeGreaterThan(0);
  });

  it('1.0 可读取 → 直接迁移源流程', async () => {
    mocks.readFlowById.mockResolvedValue({ flow: { nodes: [], edges: [] } });
    const p = await new DepPlanner().plan('subflow', subflowNode({ subProcessId: 'JC_HQSS', subProcessName: '联合分析' }));
    expect(p.sourceFlow).toEqual({ nodes: [], edges: [] });
    expect(p.status).toBe('mapped');
  });
});

describe('planApi：复用优先级与候选', () => {
  const v20Configs = [
    { id: 'c1', name: 'JC_08_22_OCR内容', method: 'POST', path: '/placeholder/ocr', url: 'http://192.168.1.117:1880/placeholder/ocr' },
    { id: 'c2', name: '获取案件信息', method: 'GET', path: '/case/info', url: 'http://192.168.3.11:8080/case/info' },
  ];

  it('人工指定 __api.reuseId → 复用（覆盖一切自动逻辑）', async () => {
    mocks.listApiConfigs20.mockResolvedValue(v20Configs);
    const planner = new DepPlanner();
    planner.setEdits(new Map([['n1', { __api: { reuseId: 'c1' } }]]));
    const p = await planner.plan('api', apiNodes({ apiId: 'reg-1' }));
    expect(p.reuseId).toBe('c1');
    expect(p.matchedFrom).toBe('manual');
    expect(p.apiCandidates?.some(c => c.id === 'c1')).toBe(true);
  });

  it('__api.forceNew → 跳过去重直接新建（degraded：host 未知）', async () => {
    mocks.listApiConfigs20.mockResolvedValue(v20Configs);
    const planner = new DepPlanner();
    planner.setEdits(new Map([['n1', { __api: { forceNew: true } }]]));
    const p = await planner.plan('api', apiNodes({ method: 'GET', path: '/case/info', url: 'http://192.168.3.11:8080/case/info' }, '获取案件信息'));
    expect(p.reuseId).toBeUndefined();
    expect(p.payload).toBeTruthy();
    expect(p.apiCandidates?.length).toBeGreaterThan(0);
  });

  it('method+url 完全一致 → 自动去重复用', async () => {
    mocks.listApiConfigs20.mockResolvedValue(v20Configs);
    const p = await new DepPlanner().plan('api', apiNodes({ method: 'GET', path: '/case/info', url: 'http://192.168.3.11:8080/case/info' }, '获取案件信息'));
    expect(p.reuseId).toBe('c2');
    expect(p.matchedFrom).toBe('auto');
    expect(p.status).toBe('mapped');
  });

  it('DSL 模式注册引用解析失败 + 名称重合 → 按名称相似自动复用（告警可改选）', async () => {
    mocks.listApiConfigs20.mockResolvedValue(v20Configs);
    const p = await new DepPlanner().plan('api', apiNodes({ apiId: '0af5abab0fc3bccd9e0f8ff3b5760a2d' }));
    expect(p.reuseId).toBe('c1');
    expect(p.matchedFrom).toBe('auto');
    expect(p.missingFields[0]).toContain('名称相似自动复用');
    expect(p.apiCandidates?.some(c => c.id === 'c1' && c.reason.includes('名称'))).toBe(true);
  });

  it('无任何匹配 → 新建占位（failed 时 path=/placeholder/api）', async () => {
    mocks.listApiConfigs20.mockResolvedValue([{ id: 'cx', name: '不相关接口', method: 'GET', path: '/x', url: 'http://h/x' }]);
    const p = await new DepPlanner().plan('api', apiNodes({ apiId: 'reg-none' }));
    expect(p.reuseId).toBeUndefined();
    expect(p.status).toBe('failed');
    expect(p.payload?.path).toBe('/placeholder/api');
    expect(p.apiCandidates).toBeDefined();
  });
});

describe('子流程/循环体工作流编码生成（2.0 实测约束回归）', () => {
  it('中文名称 → ASCII 安全编码（字母开头、仅字母数字下划线连字符、长度 3-64）', () => {
    const code = subflowCode('发破案经过--ocr内容循环体', 'loopbody');
    expect(code).toMatch(/^[A-Za-z][A-Za-z0-9_-]{2,63}$/);
    expect(code.startsWith('ocr_')).toBe(true);
  });

  it('ASCII 名称保留可读前缀（JC_HQSS）', () => {
    const code = subflowCode('获取对应罪名的事实_JC_HQSS', 'subflow');
    expect(code).toMatch(/^JC_HQSS_[a-z0-9]+$/);
  });
});

describe('planSubflow：占位/发布状态检查', () => {
  beforeEach(() => {
    mocks.listWorkflows.mockResolvedValue([{ id: 'w1', workflowCode: 'JC_HQSS', name: '联合分析子流程' }]);
  });

  it('2.0 子流程只有 start/end → 标记占位并降级', async () => {
    mocks.getWorkflow.mockResolvedValue({
      body: {
        name: '联合分析子流程', workflowCode: 'JC_HQSS', publishedVersion: 1, status: 1,
        dslContent: JSON.stringify({ nodes: [{ type: 'start' }, { type: 'end' }], edges: [] }),
      },
    });
    const p = await new DepPlanner().plan('subflow', subflowNode({ subProcessId: 'JC_HQSS', subProcessName: '联合分析' }));
    expect(p.reuseId).toBe('w1');
    expect(p.placeholder).toBe(true);
    expect(p.placeholderReason).toContain('没有业务节点');
    expect(p.status).toBe('degraded');
    expect(p.reusePublished).toBe(true);
    expect(p.reuseNodeCount).toBe(2);
  });

  it('2.0 子流程无已发布版本 → reusePublished=false（preflight 提醒）', async () => {
    mocks.getWorkflow.mockResolvedValue({
      body: {
        name: '联合分析子流程', workflowCode: 'JC_HQSS', status: 0,
        dslContent: JSON.stringify({ nodes: [{ type: 'start' }, { type: 'api' }], edges: [] }),
      },
    });
    const p = await new DepPlanner().plan('subflow', subflowNode({ subProcessId: 'JC_HQSS', subProcessName: '联合分析' }));
    expect(p.placeholder).toBe(false);
    expect(p.reusePublished).toBe(false);
    expect(p.status).toBe('mapped');
  });
});

describe('planLlm：丢弃参数可追溯', () => {
  it('复用 2.0 配置未定义的参数（stop/top_k）→ droppedLlmParams 记录原因', async () => {
    mocks.getSettings.mockReturnValue({
      sys20: { defaultServiceAddressId: 'sa-1' },
      llmMap: [{ v10Code: 'deepseek-chat', v10Name: 'DeepSeek', v20Id: 'l1', v20Name: 'Qwen' }],
    });
    mocks.listLlmConfigs20.mockResolvedValue([{
      id: 'l1', name: 'Qwen3', modelName: 'qwen3',
      modelParams: JSON.stringify({ paramDefs: [{ name: 'temperature' }, { name: 'top_p' }] }),
    }]);
    const n = node('ModelNode', {
      modelCode: 'deepseek-chat',
      params: { model: 'deepseek-chat', temperature: 0.7, top_p: 0.9, stop: ['[END]'], top_k: 5 },
    }, '材料分析');
    const p = await new DepPlanner().plan('llm', n);
    expect(p.reuseId).toBe('l1');
    const names = (p.droppedLlmParams ?? []).map(d => d.name);
    expect(names).toContain('model');
    expect(names).toContain('stop');
    expect(names).toContain('top_k');
    expect(names).not.toContain('temperature');
    expect(p.droppedLlmParams?.find(d => d.name === 'stop')?.reason).toContain('未定义');
  });
});
