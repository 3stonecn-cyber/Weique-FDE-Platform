import { describe, it, expect } from 'vitest';
import {
  appTypeOfCategory,
  categoryOfAppType,
  requirementFromPlatform,
  normalizePlatformWorkflow,
  __orderedNodesForTest,
} from '../src/buildPlatform';
import { INTERROGATION_OUTLINE_SCENARIO } from '../src/buildScenarios';

function platformDsl() {
  return {
    nodes: [
      { id: 'end-1', type: 'end', name: '结束', data: { outputs: [{ name: 'reportUrl', description: '报告地址' }] } },
      { id: 'llm-1', type: 'llm', name: '要点分析', data: { messages: [{ role: 'user', content: '请分析案卷要点' }] } },
      { id: 'start-1', type: 'start', name: '开始', data: { inputs: [{ name: 'caseText', type: 'string', required: true, description: '案情文本' }] } },
      { id: 'reply-1', type: 'reply', name: '提示补充', data: {} },
      { id: 'human-1', type: 'human', name: '确认材料', data: { formItems: [{ label: '是否确认', code: 'confirm', type: 'SELECT', required: true, staticOptions: [{ label: '确认', value: 'yes' }] }] } },
      { id: 'cond-1', type: 'condition', name: '材料是否完整', data: {} },
    ],
    edges: [
      { source: 'cond-1', sourceHandle: 'source-1', target: 'reply-1' },
      { source: 'start-1', target: 'cond-1' },
      { source: 'human-1', target: 'llm-1' },
      { source: 'cond-1', sourceHandle: 'source-0', target: 'human-1' },
      { source: 'llm-1', target: 'end-1' },
    ],
  };
}

describe('buildPlatform：平台工作流还原为构建需求', () => {
  it('按连线顺序展开，分支按 sourceHandle 排序，孤立节点追加末尾', () => {
    const dsl = platformDsl();
    dsl.nodes.push({ id: 'orphan-1', type: 'script', name: '孤立脚本', data: {} });
    const ids = __orderedNodesForTest(dsl).map((n: any) => n.id);
    expect(ids).toEqual(['start-1', 'cond-1', 'human-1', 'llm-1', 'end-1', 'reply-1', 'orphan-1']);
  });

  it('开始节点输入、人工交互表单、端节点输出被还原', () => {
    const { requirement } = requirementFromPlatform({
      name: '普通案件分析', code: 'test_platform_1', description: '从平台导入',
      appType: 'chatbot', category: 2, folderId: 'f1', visibility: 1, tags: ['t1'], dsl: platformDsl(),
    });
    expect(requirement.inputs).toEqual([{ name: 'caseText', type: 'string', required: true, description: '案情文本' }]);
    expect(requirement.steps.map(s => s.kind)).toEqual(['judge', 'manual', 'analyze']);
    expect(requirement.steps.every(s => !['start', 'end', 'reply'].includes(s.kind))).toBe(true);
    expect(requirement.interactions).toHaveLength(1);
    expect(requirement.interactions[0].fields[0]).toMatchObject({ code: 'confirm', required: true });
    expect(requirement.interactions[0].fields[0].options).toEqual([{ label: '确认', value: 'yes' }]);
    expect(requirement.outputs).toEqual([{ name: 'reportUrl', description: '报告地址' }]);
    expect(requirement.capabilities).toEqual(expect.arrayContaining(['start', 'condition', 'human', 'llm', 'end', 'reply']));
  });

  it('命中讯问提纲场景时采用场景确定性需求，且保留平台元信息', () => {
    const dsl = platformDsl();
    dsl.nodes[1].name = '讯问问题生成';
    const { requirement, scenario } = requirementFromPlatform({
      name: '检察院讯问提纲生成', code: 'test04_pxl_2', description: '适用审查起诉阶段',
      appType: 'chatbot', category: 2, folderId: 'folder-x', visibility: 0, tags: ['tag-a'], dsl,
    });
    expect(scenario).toBe(INTERROGATION_OUTLINE_SCENARIO);
    // 场景蓝图覆盖步骤（不再是平台原图的 3 步）
    expect(requirement.steps.length).toBeGreaterThan(3);
    // 元信息仍以平台为准
    expect(requirement.name).toBe('检察院讯问提纲生成');
    expect(requirement.code).toBe('test04_pxl_2');
    expect(requirement.folderId).toBe('folder-x');
    expect(requirement.visibility).toBe(0);
    expect(requirement.tags).toEqual(['tag-a']);
    expect(requirement.appType).toBe('chatbot');
  });

  it('空 DSL 也能给出最小可用需求', () => {
    const { requirement, nodeCount, edgeCount } = requirementFromPlatform({
      name: '空流程', code: 'empty_1', description: '',
      appType: 'workflow', category: 1, folderId: null, visibility: 1, tags: [], dsl: {},
    });
    expect(nodeCount).toBe(0);
    expect(edgeCount).toBe(0);
    expect(requirement.inputs).toHaveLength(1);
    expect(requirement.outputs).toHaveLength(1);
    expect(requirement.steps).toHaveLength(0);
  });

  it('应用类型与分类互转', () => {
    expect(appTypeOfCategory(1)).toBe('workflow');
    expect(appTypeOfCategory(2)).toBe('chatbot');
    expect(appTypeOfCategory(3)).toBe('subagent');
    expect(appTypeOfCategory('3')).toBe('subagent');
    expect(appTypeOfCategory(null)).toBe('chatbot');
    expect(categoryOfAppType('workflow')).toBe(1);
    expect(categoryOfAppType('subagent')).toBe(3);
    expect(categoryOfAppType('chatbot')).toBe(2);
    expect(categoryOfAppType(undefined)).toBe(2);
  });

  it('平台列表项字段规整兼容别名与标签', () => {
    const w = normalizePlatformWorkflow({
      workflowId: 'w1', name: '讯问提纲', code: 'c1', category: '1', folderId: 12,
      visibility: '0', publishedVersion: 6, folderPath: '/A/B',
      tags: [{ id: 't1', name: '通用任务' }, { id: '', name: '忽略' }],
    });
    expect(w).toMatchObject({
      id: 'w1', name: '讯问提纲', workflowCode: 'c1', code: 'c1', category: 1,
      folderId: '12', visibility: 0, publishedVersion: 6, folderPath: '/A/B',
    });
    expect(w.tagIds).toEqual(['t1']);
    expect(w.tagNames).toEqual(['通用任务', '忽略']);
  });
});
