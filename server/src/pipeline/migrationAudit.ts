// 双模式迁移结果对比：源 JSON 哈希 / DSL 结构 diff / 依赖 diff / 读回校验 diff
// 目的：把「1.0 接口读取」与「DSL 上传」两种读源方式的一致性固化为可复核的页面能力。
import * as crypto from 'node:crypto';
import type { MigrationRecord, NodeMapping } from '../types';

export interface AuditSideFlow {
  sourceCode: string;
  sourceName: string;
  sourceId: string;
  targetCode: string;
  remark: string;
  sourceMode: string;
}

export interface MigrationAuditSide {
  migrationId: number;
  flowId: number;
  sourceMode: string;
  sourceCode: string;
  targetCode: string;
  targetWorkflowId: string | null;
  versionNumber: number | null;
  status: string;
  updatedAt: string;
}

export interface MigrationAudit {
  a: MigrationAuditSide;
  b: MigrationAuditSide;
  source: {
    sameSourceId: boolean;
    hashA: string;
    hashB: string;
    equal: boolean;
    note: string;
  };
  dsl: {
    available: boolean;
    aNodes: number; bNodes: number; aEdges: number; bEdges: number;
    matchedNodes: number; matchedEdges: number;
    nodesOnlyA: string[]; nodesOnlyB: string[]; edgesOnlyA: string[]; edgesOnlyB: string[];
    equal: boolean;
    note: string;
  };
  deps: {
    apisOnlyA: string[]; apisOnlyB: string[];
    llmsOnlyA: string[]; llmsOnlyB: string[];
    subflowsOnlyA: string[]; subflowsOnlyB: string[];
    equal: boolean;
  };
  verify: {
    available: boolean;
    a: Record<string, unknown> | null;
    b: Record<string, unknown> | null;
    diffs: Array<{ field: string; a: unknown; b: unknown }>;
    equal: boolean;
  };
  consistent: boolean;
}

function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) {
      if (k === '__typename') continue;
      out[k] = canonical(v[k]);
    }
    return out;
  }
  return v;
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
}

function parseJson(s: string | null | undefined): any {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

/** 多重集合：key → 出现次数 */
function multiset(values: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
}

function diffMultiset(a: Map<string, number>, b: Map<string, number>): { onlyA: string[]; onlyB: string[] } {
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const k of keys) {
    const ca = a.get(k) ?? 0;
    const cb = b.get(k) ?? 0;
    if (ca > cb) onlyA.push(cb ? `${k} ×${ca - cb}` : `${k} ×${ca}`);
    if (cb > ca) onlyB.push(ca ? `${k} ×${cb - ca}` : `${k} ×${cb}`);
  }
  return { onlyA: onlyA.sort(), onlyB: onlyB.sort() };
}

function matchedCount(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0;
  for (const [k, ca] of a) n += Math.min(ca, b.get(k) ?? 0);
  return n;
}

interface NodeShape { id: string; type: string; name: string }
function nodeShapes(dsl: any): NodeShape[] {
  const nodes = Array.isArray(dsl?.nodes) ? dsl.nodes : [];
  return nodes.map((n: any) => ({ id: String(n.id), type: String(n.type ?? ''), name: String(n.name ?? n.data?.name ?? n.id) }));
}

/** 节点身份按「类型 + 名称」比较：双模式各自生成 id，直接比 id 会全量不同 */
function nodeKey(n: NodeShape): string {
  return `${n.type}｜${n.name}`;
}

function edgeKeys(dsl: any): string[] {
  const nodes = nodeShapes(dsl);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges: any[] = Array.isArray(dsl?.edges) ? dsl.edges : [];
  return edges.map(e => {
    const s = byId.get(String(e.source));
    const t = byId.get(String(e.target));
    return `${s ? nodeKey(s) : String(e.source)} → ${t ? nodeKey(t) : String(e.target)}`;
  });
}

function depValues(mappings: Array<NodeMapping | any>, kind: 'api' | 'llm' | 'subflow'): string[] {
  const out: string[] = [];
  for (const m of mappings ?? []) {
    let v = m?.[kind];
    if (typeof v === 'string') v = parseJson(v);
    if (!v || typeof v !== 'object') continue;
    const label = v.reuseName || v.reuseId || (v.action === 'create' ? `新建：${m.sourceTitle ?? m.sourceCode ?? m.sourceNodeId}` : null);
    if (label) out.push(String(label));
  }
  return out;
}

function side(m: MigrationRecord, flow: AuditSideFlow | null): MigrationAuditSide {
  return {
    migrationId: m.id,
    flowId: m.flowId,
    sourceMode: flow?.sourceMode ?? 'v10',
    sourceCode: flow?.sourceCode ?? `#${m.flowId}`,
    targetCode: m.targetCodeFinal ?? flow?.targetCode ?? flow?.sourceCode ?? `#${m.flowId}`,
    targetWorkflowId: m.targetWorkflowId,
    versionNumber: m.versionNumber,
    status: m.status,
    updatedAt: m.updatedAt,
  };
}

const VERIFY_FIELDS: Array<[string, (v: any) => unknown]> = [
  ['校验通过', v => v?.ok],
  ['1.0 节点数', v => v?.source?.nodeCount],
  ['1.0 边数', v => v?.source?.edgeCount],
  ['清理不可达节点', v => v?.source?.prunedNodeCount],
  ['2.0 节点数', v => v?.target?.nodeCount],
  ['2.0 边数', v => v?.target?.edgeCount],
  ['残留变量', v => Array.isArray(v?.residual) ? v.residual.length : undefined],
  ['未绑定 API/模型', v => Array.isArray(v?.nullApiIds) ? v.nullApiIds.length : undefined],
];

export function buildMigrationAudit(
  a: MigrationRecord,
  b: MigrationRecord,
  mappingsA: Array<NodeMapping | any>,
  mappingsB: Array<NodeMapping | any>,
  flowA: AuditSideFlow | null,
  flowB: AuditSideFlow | null,
): MigrationAudit {
  // ---------- 源 JSON 哈希（按 key 排序后哈希，避免仅因键顺序不同而误判） ----------
  const srcA = parseJson(a.sourceJson);
  const srcB = parseJson(b.sourceJson);
  const hashA = srcA ? sha256(JSON.stringify(canonical(srcA))) : '—';
  const hashB = srcB ? sha256(JSON.stringify(canonical(srcB))) : '—';
  const sameSourceId = Boolean(flowA?.sourceId && flowA.sourceId === flowB?.sourceId);

  // ---------- DSL 结构 diff（忽略 metadata.name；节点按 类型+名称、边按端点名称） ----------
  const dslA = parseJson(a.dsl);
  const dslB = parseJson(b.dsl);
  const available = Boolean(dslA?.nodes && dslB?.nodes);
  const nA = nodeShapes(dslA);
  const nB = nodeShapes(dslB);
  const nodeDiff = diffMultiset(multiset(nA.map(nodeKey)), multiset(nB.map(nodeKey)));
  const edgeDiff = diffMultiset(multiset(edgeKeys(dslA)), multiset(edgeKeys(dslB)));
  const matchedNodes = matchedCount(multiset(nA.map(nodeKey)), multiset(nB.map(nodeKey)));
  const matchedEdges = matchedCount(multiset(edgeKeys(dslA)), multiset(edgeKeys(dslB)));
  const dslEqual = available && nodeDiff.onlyA.length === 0 && nodeDiff.onlyB.length === 0
    && edgeDiff.onlyA.length === 0 && edgeDiff.onlyB.length === 0;

  // ---------- 依赖 diff（API / LLM / 子流程 的复用目标或新建标记） ----------
  const apiA = multiset(depValues(mappingsA, 'api'));
  const apiB = multiset(depValues(mappingsB, 'api'));
  const llmA = multiset(depValues(mappingsA, 'llm'));
  const llmB = multiset(depValues(mappingsB, 'llm'));
  const subA = multiset(depValues(mappingsA, 'subflow'));
  const subB = multiset(depValues(mappingsB, 'subflow'));
  const apiDiff = diffMultiset(apiA, apiB);
  const llmDiff = diffMultiset(llmA, llmB);
  const subDiff = diffMultiset(subA, subB);
  const depsEqual = apiDiff.onlyA.length === 0 && apiDiff.onlyB.length === 0
    && llmDiff.onlyA.length === 0 && llmDiff.onlyB.length === 0
    && subDiff.onlyA.length === 0 && subDiff.onlyB.length === 0;

  // ---------- 读回校验 diff ----------
  const va = parseJson(a.verifySummary);
  const vb = parseJson(b.verifySummary);
  const diffs: Array<{ field: string; a: unknown; b: unknown }> = [];
  if (va && vb) {
    for (const [field, get] of VERIFY_FIELDS) {
      const x = get(va);
      const y = get(vb);
      if (x !== y) diffs.push({ field, a: x ?? '—', b: y ?? '—' });
    }
  }
  const verifyEqual = Boolean(va && vb) && diffs.length === 0;

  const consistent = sameSourceId && hashA === hashB && (available ? dslEqual : true)
    && depsEqual && (va && vb ? verifyEqual : true);

  return {
    a: side(a, flowA),
    b: side(b, flowB),
    source: {
      sameSourceId,
      hashA, hashB,
      equal: Boolean(srcA && srcB) && hashA === hashB,
      note: sameSourceId
        ? '两条迁移记录指向同一个 1.0 源流程 id，可做一致性对照。'
        : '两条迁移记录的 1.0 源流程 id 不同，对比仅作参考（建议选择同一源流程的两种读源方式）。',
    },
    dsl: {
      available,
      aNodes: nA.length, bNodes: nB.length, aEdges: edgeKeys(dslA).length, bEdges: edgeKeys(dslB).length,
      matchedNodes, matchedEdges,
      nodesOnlyA: nodeDiff.onlyA, nodesOnlyB: nodeDiff.onlyB,
      edgesOnlyA: edgeDiff.onlyA, edgesOnlyB: edgeDiff.onlyB,
      equal: dslEqual,
      note: '按「节点类型 + 名称」「边的两端节点名称」比较，忽略 metadata.name 与各自生成的节点 id / 坐标。',
    },
    deps: {
      apisOnlyA: apiDiff.onlyA, apisOnlyB: apiDiff.onlyB,
      llmsOnlyA: llmDiff.onlyA, llmsOnlyB: llmDiff.onlyB,
      subflowsOnlyA: subDiff.onlyA, subflowsOnlyB: subDiff.onlyB,
      equal: depsEqual,
    },
    verify: { available: Boolean(va && vb), a: va, b: vb, diffs, equal: verifyEqual },
    consistent,
  };
}
