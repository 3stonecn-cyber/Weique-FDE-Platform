// 迁移前完整性检查：占位子流程 / 依赖缺口 / 丢弃参数 / 未回填依赖
import { describe, it, expect } from 'vitest';
import { buildPreflight } from '../src/pipeline/preflight';
import type { DepPlan, MappingInfo } from '../src/converter/engine';

describe('buildPreflight（plans 路径）', () => {
  it('占位子流程 → 阻断项且需人工确认', () => {
    const plans: DepPlan[] = [{
      kind: 'subflow', key: 'subflow|JC_HQSS', name: '联合分析', status: 'degraded',
      missingFields: ['复用的 2.0 子流程疑似占位：仅包含 start / end 节点，没有业务节点'],
      reuseId: 'w1', matchedFrom: 'code', matchedV20Name: '联合分析子流程',
      placeholder: true, placeholderReason: '仅包含 start / end 节点，没有业务节点',
      reusePublished: true, reuseNodeCount: 2,
    }];
    const pf = buildPreflight({ plans, warnings: [], dsl: { nodes: [], edges: [] } });
    expect(pf.ok).toBe(false);
    expect(pf.errorCount).toBe(1);
    const item = pf.checks.find(c => c.id === 'subflow-placeholder-w1');
    expect(item?.requiresConfirm).toBe(true);
    expect(item?.detail).toContain('仅包含 start / end');
  });

  it('未发布子流程 → 提醒项', () => {
    const plans: DepPlan[] = [{
      kind: 'subflow', key: 'subflow|X', name: '子流程X', status: 'mapped', missingFields: [],
      reuseId: 'w2', matchedFrom: 'code', reusePublished: false, placeholder: false,
    }];
    const pf = buildPreflight({ plans, warnings: [] });
    expect(pf.errorCount).toBe(0);
    expect(pf.warnCount).toBe(1);
    expect(pf.checks[0].title).toContain('未发布');
  });

  it('模型参数丢弃 + API 占位 → 提醒项', () => {
    const plans: DepPlan[] = [
      {
        kind: 'llm', key: 'llm|deepseek', name: 'deepseek', status: 'mapped', missingFields: [],
        reuseId: 'l1', matchedFrom: 'llmMap',
        droppedLlmParams: [{ name: 'stop', value: '["[END]"]', reason: '复用的 2.0 模型配置未定义该参数，运行时会被丢弃' }],
      },
      {
        kind: 'api', key: 'api|GET|/placeholder/api', name: '获取内容', status: 'degraded',
        missingFields: ['url 缺失'], payload: { path: '/placeholder/api', url: '' },
      },
    ];
    const pf = buildPreflight({ plans, warnings: [] });
    expect(pf.ok).toBe(true);
    expect(pf.checks.some(c => c.id === 'llm-dropped-llm|deepseek' && c.level === 'warn')).toBe(true);
    expect(pf.checks.some(c => c.id === 'api-placeholder-api|GET|/placeholder/api')).toBe(true);
  });
});

describe('buildPreflight（mappings 路径：预览）', () => {
  it('从持久化 JSON 字符串识别占位子流程与丢弃参数', () => {
    const mappings: any[] = [{
      sourceNodeId: 'n1', sourceCode: 'SubProcessNode_1', sourceType: 'SubProcessNode', sourceTitle: '联合分析',
      targetNodeId: 'sub_workflow-1', targetType: 'sub_workflow', apiStatus: 'degraded',
      missingFields: JSON.stringify(['复用的 2.0 子流程疑似占位']),
      subflow: JSON.stringify({
        action: 'reuse', reuseId: 'w1', reuseName: '联合分析子流程', matchedFrom: 'code',
        placeholder: true, placeholderReason: '仅包含 start / end 节点，没有业务节点', published: true, nodeCount: 2,
      }),
      llm: null,
    }, {
      sourceNodeId: 'n2', sourceCode: 'ModelNode_2', sourceType: 'ModelNode', sourceTitle: '材料分析',
      targetNodeId: 'llm-2', targetType: 'llm', apiStatus: 'mapped', missingFields: '[]',
      llm: JSON.stringify({
        action: 'reuse', reuseId: 'l1', reuseName: 'Qwen', matchedFrom: 'llmMap', candidates: [],
        droppedParams: [{ name: 'top_k', value: '5', reason: '复用的 2.0 模型配置未定义该参数，运行时会被丢弃' }],
      }),
      subflow: null,
    }];
    const pf = buildPreflight({ mappings, warnings: [], dsl: { nodes: [], edges: [] } });
    expect(pf.errorCount).toBe(1);
    expect(pf.checks.find(c => c.id === 'subflow-placeholder-w1')?.nodeId).toBe('n1');
    expect(pf.checks.find(c => c.id === 'llm-dropped-l1')?.detail).toContain('top_k=5');
  });

  it('预览 DSL 的 $dep 标记不算错误，空 apiId 才阻断', () => {
    const pf = buildPreflight({
      mappings: [],
      dsl: {
        nodes: [
          { id: 'api-1', type: 'api', data: { apiId: { $dep: { kind: 'api', key: 'x' } } } },
          { id: 'api-2', type: 'api', data: { apiId: null } },
        ],
        edges: [],
      },
    });
    expect(pf.ok).toBe(false);
    // 依赖标记由 resolveDsl 回填，预览阶段不应误报
    expect(pf.checks.some(c => c.id === 'dsl-unresolved')).toBe(false);
    expect(pf.checks.some(c => c.id === 'dsl-null-api')).toBe(true);
  });

  it('无问题时 ok=true', () => {
    const pf = buildPreflight({ plans: [], warnings: [], dsl: { nodes: [{ id: 'a', type: 'start', data: {} }], edges: [] } });
    expect(pf.ok).toBe(true);
    expect(pf.errorCount).toBe(0);
  });
});
