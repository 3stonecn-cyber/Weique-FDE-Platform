// 边对照审计：匹配 / 新增 / 移除 三类边必须可区分
import { describe, it, expect } from 'vitest';
import { buildEdgeAudit } from '../src/pipeline/edgeAudit';

const source = {
  nodes: [
    { id: 's1', properties: { nodeBase: { title: '开始', code: 'start_1' } } },
    { id: 's2', properties: { nodeBase: { title: '脚本', code: 'script_1' } } },
    { id: 's3', properties: { nodeBase: { title: '历史节点', code: 'old_1' } } },
    { id: 's4', properties: { nodeBase: { title: '结束', code: 'end_1' } } },
  ],
  edges: [
    { id: 'e1', sourceNodeId: 's1', targetNodeId: 's2' },
    { id: 'e2', sourceNodeId: 's2', targetNodeId: 's4' },
    { id: 'e3', sourceNodeId: 's3', targetNodeId: 's4' },
  ],
};

const dsl = {
  nodes: [
    { id: 't1', type: 'start', name: '开始' },
    { id: 't2', type: 'script', name: '脚本' },
    { id: 't3', type: 'parallel', name: '并行' },
    { id: 't4', type: 'end', name: '结束' },
  ],
  edges: [
    { id: 'te1', source: 't1', target: 't2' },
    { id: 'te2', source: 't2', target: 't3' },
    { id: 'te3', source: 't3', target: 't4' },
  ],
};

const mappings = [
  { sourceNodeId: 's1', targetNodeId: 't1' },
  { sourceNodeId: 's2', targetNodeId: 't2' },
  { sourceNodeId: 's4', targetNodeId: 't4' },
];

describe('buildEdgeAudit', () => {
  it('完整映射且目标边存在 → matched；未映射端点 → removed；多余目标边 → added', () => {
    const a = buildEdgeAudit(source, dsl, mappings);
    expect(a.sourceEdgeCount).toBe(3);
    expect(a.targetEdgeCount).toBe(3);
    expect(a.matched).toBe(1);       // s1→s2
    expect(a.removed).toBe(2);       // s2→s4 目标无直接边；s3→s4 端点未映射
    expect(a.added).toBe(2);         // t2→t3、t3→t4
    expect(a.rows.find(r => r.kind === 'matched')?.sourceEdgeId).toBe('e1');
    expect(a.rows.some(r => r.kind === 'added' && r.note.includes('网关展开'))).toBe(true);
    expect(a.rows.some(r => r.kind === 'removed' && r.note.includes('端点未映射'))).toBe(true);
  });

  it('支持 sourceJson 为 JSON 字符串', () => {
    const a = buildEdgeAudit(JSON.stringify(source), dsl, mappings);
    expect(a.sourceEdgeCount).toBe(3);
  });

  it('空数据不抛错', () => {
    const a = buildEdgeAudit(null, null, []);
    expect(a.sourceEdgeCount).toBe(0);
    expect(a.rows).toEqual([]);
  });
});
