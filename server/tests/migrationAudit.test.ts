// 双模式结果对比：忽略 id/坐标/metadata.name，按类型+名称与连线语义比较
import { describe, it, expect } from 'vitest';
import { buildMigrationAudit } from '../src/pipeline/migrationAudit';
import type { MigrationRecord } from '../src/types';

function migration(over: Partial<MigrationRecord>): MigrationRecord {
  return {
    id: 1, flowId: 1, status: 'published', stage: 'verify', sourceJson: null, parsedSummary: null,
    dsl: null, warnings: '[]', apiMappingSummary: null, targetCodeFinal: 'JC_A', codeSuffixed: 0,
    targetWorkflowId: 'w1', versionId: null, versionNumber: 1, verifySummary: null, lastDryRun: 1,
    error: null, startedAt: '', updatedAt: '',
    ...over,
  };
}

const source = { nodes: [{ id: 's1' }, { id: 's2' }], edges: [{ id: 'e1', sourceNodeId: 's1', targetNodeId: 's2' }] };
const flow = { sourceCode: 'JC_A', sourceName: 'A', sourceId: 'sid-1', targetCode: 'JC_A', remark: '', sourceMode: 'v10' };
const flowDsl = { ...flow, sourceMode: 'dsl' };

const dslA = {
  metadata: { name: 'JC_A' },
  nodes: [
    { id: 'n1', type: 'start', name: '开始', position: { x: 0, y: 0 } },
    { id: 'n2', type: 'script', name: '脚本', position: { x: 100, y: 0 } },
  ],
  edges: [{ id: 'x1', source: 'n1', target: 'n2' }],
};
const dslB = {
  // 键顺序、metadata.name、节点 id、坐标都不同，结构应判为一致
  metadata: { name: 'another-name' },
  nodes: [
    { position: { x: 999, y: 888 }, name: '脚本', type: 'script', id: 'z2' },
    { name: '开始', type: 'start', id: 'z1', position: { x: 1, y: 1 } },
  ],
  edges: [{ source: 'z1', target: 'z2', id: 'y1' }],
};

const verify = { ok: true, source: { nodeCount: 2, edgeCount: 1, prunedNodeCount: 0 }, target: { nodeCount: 2, edgeCount: 1 }, residual: [], nullApiIds: [] };

describe('buildMigrationAudit', () => {
  it('同源、同结构、同依赖、同校验 → 一致（忽略 id/坐标/metadata.name）', () => {
    const a = migration({ id: 1, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslA), verifySummary: JSON.stringify(verify) });
    const b = migration({ id: 2, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslB), verifySummary: JSON.stringify(verify) });
    const r = buildMigrationAudit(a, b, [], [], flow, flowDsl);
    expect(r.source.equal).toBe(true);
    expect(r.dsl.equal).toBe(true);
    expect(r.verify.equal).toBe(true);
    expect(r.consistent).toBe(true);
  });

  it('源 JSON 键顺序不同但内容相同 → 哈希仍相同', () => {
    const reordered = { edges: source.edges, nodes: source.nodes };
    const a = migration({ id: 1, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslA) });
    const b = migration({ id: 2, sourceJson: JSON.stringify(reordered), dsl: JSON.stringify(dslB) });
    const r = buildMigrationAudit(a, b, [], [], flow, flowDsl);
    expect(r.source.hashA).toBe(r.source.hashB);
  });

  it('依赖复用不同 → deps 不一致且总体不一致', () => {
    const a = migration({ id: 1, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslA) });
    const b = migration({ id: 2, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslB) });
    const ma = [{ api: JSON.stringify({ action: 'reuse', reuseId: 'c1', reuseName: 'OCR' }) }];
    const mb = [{ api: JSON.stringify({ action: 'reuse', reuseId: 'c9', reuseName: 'OCR-v2' }) }];
    const r = buildMigrationAudit(a, b, ma, mb, flow, flowDsl);
    expect(r.deps.equal).toBe(false);
    expect(r.deps.apisOnlyA[0]).toContain('OCR');
    expect(r.consistent).toBe(false);
  });

  it('校验数量不同 → 列出差异字段', () => {
    const a = migration({ id: 1, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslA), verifySummary: JSON.stringify(verify) });
    const b = migration({ id: 2, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslB), verifySummary: JSON.stringify({ ...verify, target: { nodeCount: 3, edgeCount: 1 } }) });
    const r = buildMigrationAudit(a, b, [], [], flow, flowDsl);
    expect(r.verify.equal).toBe(false);
    expect(r.verify.diffs.some(d => d.field === '2.0 节点数')).toBe(true);
  });

  it('源流程 id 不同 → 不做一致性结论', () => {
    const a = migration({ id: 1, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslA) });
    const b = migration({ id: 2, sourceJson: JSON.stringify(source), dsl: JSON.stringify(dslB) });
    const other = { ...flowDsl, sourceId: 'sid-2' };
    const r = buildMigrationAudit(a, b, [], [], flow, other);
    expect(r.source.sameSourceId).toBe(false);
    expect(r.consistent).toBe(false);
  });
});
