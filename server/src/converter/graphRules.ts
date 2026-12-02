// 1.0 图结构规则：
//  1) 清理不可达/非闭环历史节点（1.0 允许，2.0 发布校验会阻断）
//  2) 网关节点 → 并行节点 + 聚合节点（2.0 没有 GatewayNode）
import type { FlowNode10, FlowEdge10 } from '../types';

const REF_RE = /\$\{svcVars\.([^.}]+)(?:\.[^}]*)?\}/g;

export interface GraphRewriteResult {
  nodes: FlowNode10[];
  edges: FlowEdge10[];
  /** 被清理的不可达节点（用于迁移说明/日志） */
  pruned: Array<{ code: string; title: string; type: string }>;
  /** 网关转换说明 */
  gatewayNotes: string[];
}

/**
 * 删除从开始节点不可达的节点。
 * 可达性同时考虑控制边和 ${svcVars.X} 变量引用（变量引用也算"在用"），
 * 因此只会清掉真正孤立的 1.0 历史节点（例如没有任何连线的结束节点）。
 */
export function pruneUnreachableNodes(
  nodes: FlowNode10[],
  edges: FlowEdge10[],
  warnings: string[],
): { nodes: FlowNode10[]; edges: FlowEdge10[]; pruned: GraphRewriteResult['pruned'] } {
  const starts = nodes.filter(n => n.type === 'StartNode');
  if (starts.length === 0) return { nodes, edges, pruned: [] };

  const codeToNode = new Map<string, FlowNode10>();
  for (const n of nodes) {
    codeToNode.set(n.properties?.nodeBase?.code ?? n.code, n);
    codeToNode.set(n.code, n);
  }

  const adj = new Map<string, Set<string>>();
  const link = (s: string, t: string) => {
    if (!adj.has(s)) adj.set(s, new Set());
    adj.get(s)!.add(t);
  };
  for (const e of edges) link(e.sourceNodeId, e.targetNodeId);
  // 变量引用隐式依赖：被 ${svcVars.X} 引用的节点视为"在用"。
  // 双向连接可保证「引用方可达 → 被引用节点也保留」，避免误删仅靠变量引用工作的节点。
  for (const n of nodes) {
    const text = JSON.stringify(n.properties?.option ?? {});
    for (const m of text.matchAll(REF_RE)) {
      const src = codeToNode.get(m[1]);
      if (src) {
        link(src.id, n.id);
        link(n.id, src.id);
      }
    }
  }

  const reachable = new Set<string>();
  const queue = starts.map(n => n.id);
  while (queue.length) {
    const id = queue.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const next of adj.get(id) ?? []) if (!reachable.has(next)) queue.push(next);
  }

  const pruned: GraphRewriteResult['pruned'] = [];
  const kept: FlowNode10[] = [];
  for (const n of nodes) {
    if (reachable.has(n.id) || n.type === 'StartNode') {
      kept.push(n);
    } else {
      pruned.push({
        code: n.properties?.nodeBase?.code ?? n.code,
        title: n.properties?.nodeBase?.title ?? '',
        type: n.type,
      });
    }
  }
  if (pruned.length === 0) return { nodes, edges, pruned };

  for (const p of pruned) {
    warnings.push(
      `已删除不可达节点: ${p.code}${p.title ? `（${p.title}）` : ''} [${p.type}] —— ` +
      `1.0 允许非闭环流程，该节点没有可用连线，2.0 发布校验会阻断；已按历史节点清理（详见迁移说明）`,
    );
  }
  const keptIds = new Set(kept.map(n => n.id));
  return {
    nodes: kept,
    edges: edges.filter(e => keptIds.has(e.sourceNodeId) && keptIds.has(e.targetNodeId)),
    pruned,
  };
}

/**
 * 网关转换：
 *  - 出度>1、入度<=1 → 并行节点（branches 数量 = 出边数）
 *  - 入度>1、出度<=1 → 聚合节点（strategy=all）
 *  - 入度>1 且 出度>1 → 拆成「聚合 + 并行」
 *  - 单进单出 → 折叠（删除网关，前后直连）
 *  - 无入无出 → 删除（通常已被不可达清理）
 */
export function rewriteGatewayNodes(
  nodes: FlowNode10[],
  edges: FlowEdge10[],
  warnings: string[],
): { nodes: FlowNode10[]; edges: FlowEdge10[]; notes: string[] } {
  const notes: string[] = [];
  let workingNodes = [...nodes];
  let workingEdges = [...edges];
  const gateways = workingNodes.filter(n => n.type === 'GatewayNode');
  if (gateways.length === 0) return { nodes: workingNodes, edges: workingEdges, notes };

  for (const gw of gateways) {
    const code = gw.properties?.nodeBase?.code ?? gw.code;
    const ins = workingEdges.filter(e => e.targetNodeId === gw.id);
    const outs = workingEdges.filter(e => e.sourceNodeId === gw.id);
    const inDeg = ins.length;
    const outDeg = outs.length;

    if (inDeg === 0 && outDeg === 0) {
      workingNodes = workingNodes.filter(n => n.id !== gw.id);
      notes.push(`网关 ${code}: 无任何连线，已删除`);
      continue;
    }
    if (inDeg <= 1 && outDeg <= 1) {
      // 折叠单进单出网关：前驱 → 后继
      const srcs = ins.map(e => e.sourceNodeId);
      const tgts = outs.map(e => e.targetNodeId);
      workingNodes = workingNodes.filter(n => n.id !== gw.id);
      workingEdges = workingEdges.filter(e => e.sourceNodeId !== gw.id && e.targetNodeId !== gw.id);
      for (const s of srcs) {
        for (const t of tgts) {
          if (s === t) continue;
          if (workingEdges.some(e => e.sourceNodeId === s && e.targetNodeId === t)) continue;
          workingEdges.push({ id: `gw-fold-${s}-${t}`, sourceNodeId: s, targetNodeId: t });
        }
      }
      notes.push(`网关 ${code}: 单进单出，已折叠删除（前驱直连后继）`);
      continue;
    }

    const fanIn = inDeg > 1;
    const fanOut = outDeg > 1;

    if (fanOut && !fanIn) {
      const parallel = asParallel(gw, outDeg);
      workingNodes = workingNodes.map(n => (n.id === gw.id ? parallel : n));
      notes.push(`网关 ${code}: 出度 ${outDeg} → 并行节点（${outDeg} 条分支）`);
      continue;
    }
    if (fanIn && !fanOut) {
      const aggregate = asAggregate(gw);
      workingNodes = workingNodes.map(n => (n.id === gw.id ? aggregate : n));
      notes.push(`网关 ${code}: 入度 ${inDeg} → 聚合节点（strategy=all）`);
      continue;
    }

    // 同时扇入 + 扇出：原节点改为聚合，另建并行节点承接出边
    const aggregate = asAggregate(gw);
    const parallel: FlowNode10 = {
      ...asParallel(gw, outDeg),
      id: `${gw.id}__fanout`,
      code: `${code}_FANOUT`,
      x: (gw.x ?? 0) + 160,
      properties: {
        nodeBase: { ...(gw.properties?.nodeBase ?? { code }), code: `${code}_FANOUT`, title: `并行 ${outDeg}` },
        option: { __gatewayOriginal: code, branches: branchList(outDeg) },
      },
    };
    workingNodes = workingNodes.map(n => (n.id === gw.id ? aggregate : n)).concat(parallel);
    workingEdges = workingEdges.map(e => (e.sourceNodeId === gw.id ? { ...e, sourceNodeId: parallel.id } : e));
    workingEdges.push({ id: `gw-split-${gw.id}`, sourceNodeId: gw.id, targetNodeId: parallel.id });
    notes.push(`网关 ${code}: 入度 ${inDeg} / 出度 ${outDeg} → 聚合 + 并行（${outDeg} 条分支）`);
  }

  for (const note of notes) warnings.push(note);
  return { nodes: workingNodes, edges: workingEdges, notes };
}

function branchList(n: number): Array<{ name: string }> {
  return Array.from({ length: n }, (_, i) => ({ name: `分支${i + 1}` }));
}

function asParallel(gw: FlowNode10, outDeg: number): FlowNode10 {
  return {
    ...gw,
    type: 'parallel',
    properties: {
      ...(gw.properties ?? {}),
      nodeBase: { ...(gw.properties?.nodeBase ?? { code: gw.code }), title: `并行 ${outDeg}` },
      option: { ...(gw.properties?.option ?? {}), __gatewayOriginal: gw.properties?.nodeBase?.code ?? gw.code, branches: branchList(outDeg) },
    },
  };
}

function asAggregate(gw: FlowNode10): FlowNode10 {
  return {
    ...gw,
    type: 'aggregate',
    properties: {
      ...(gw.properties ?? {}),
      nodeBase: { ...(gw.properties?.nodeBase ?? { code: gw.code }), title: '聚合' },
      option: { ...(gw.properties?.option ?? {}), __gatewayOriginal: gw.properties?.nodeBase?.code ?? gw.code, strategy: 'all' },
    },
  };
}
