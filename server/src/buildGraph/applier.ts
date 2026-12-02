// ============================================================
// Graph Patch 应用器（确定性）
// 输入：当前 IR 图 + GraphPatch + 片段库
// 输出：新 IR 图（纯函数，不修改入参）
// ============================================================

import type {
  ApplyResult,
  GraphOp,
  GraphPatch,
  IrEdge,
  IrGraph,
  IrNode,
  NodeAnchor,
  Snippet,
  SnippetBuildResult,
} from './types';
import { SnippetRegistry } from './snippetRegistry';

// ---------- 工具 ----------

function cloneGraph(g: IrGraph): IrGraph {
  return {
    nodes: g.nodes.map(n => ({ ...n, position: { ...n.position }, data: structuredClone(n.data) })),
    edges: g.edges.map(e => ({ ...e })),
  };
}

/** 生成唯一边 id */
function makeEdge(source: string, target: string, sourceHandle: string | null, existing: Set<string>): IrEdge {
  const base = `e-${source}-${target}${sourceHandle ? '-' + sourceHandle : ''}`;
  let id = base;
  let i = 2;
  while (existing.has(id)) {
    id = `${base}-${i++}`;
  }
  existing.add(id);
  return { id, source, target, sourceHandle, targetHandle: null };
}

/** 把片段内的节点 id 换成唯一 id，并同步改写内部引用 */
function renameFragment(built: SnippetBuildResult, existingIds: Set<string>): SnippetBuildResult {
  const remap = new Map<string, string>();
  for (const n of built.nodes) {
    let id = n.id;
    let i = 2;
    while (existingIds.has(id)) {
      id = `${n.id}-${i++}`;
    }
    existingIds.add(id);
    remap.set(n.id, id);
  }

  const rewrite = (s: string): string => {
    let out = s;
    for (const [oldId, newId] of remap) {
      out = out.split(`\${${oldId}.`).join(`\${${newId}.`);
    }
    return out;
  };

  const rewriteDeep = (obj: any): any => {
    if (typeof obj === 'string') return rewrite(obj);
    if (Array.isArray(obj)) return obj.map(rewriteDeep);
    if (obj && typeof obj === 'object') {
      const o: Record<string, any> = {};
      for (const [k, v] of Object.entries(obj)) o[k] = rewriteDeep(v);
      return o;
    }
    return obj;
  };

  const nodes: IrNode[] = built.nodes.map(n => ({
    ...n,
    id: remap.get(n.id) ?? n.id,
    data: rewriteDeep(n.data),
  }));
  const edges: IrEdge[] = built.edges.map(e => {
    const source = remap.get(e.source) ?? e.source;
    const target = remap.get(e.target) ?? e.target;
    return {
      ...e,
      id: `e-${source}-${target}${e.sourceHandle ? '-' + e.sourceHandle : ''}`,
      source,
      target,
    };
  });
  return {
    nodes,
    edges,
    entry: remap.get(built.entry) ?? built.entry,
    exits: built.exits.map(x => ({ nodeId: remap.get(x.nodeId) ?? x.nodeId, handle: x.handle })),
  };
}

function anchorHandle(a: NodeAnchor): string | null {
  return a.handle === undefined ? 'source-0' : a.handle;
}

function findNode(g: IrGraph, id: string): IrNode | undefined {
  return g.nodes.find(n => n.id === id);
}


/** 锚点解析上下文 */
interface AnchorCtx {
  /** 片段 id → 已安装出口节点 id */
  fragmentExits: Map<string, string>;
  /** 节点 id → 所属片段 id */
  fragmentMembers: Map<string, string>;
}

/**
 * 锚点解析（对话产物最常见的三类写法都要兼容）：
 * 1) 写节点 id        → 直接用；
 * 2) 写片段 id        → 解析为该片段出口；
 * 3) 写片段内部节点 id → 归一化到该片段出口（保证链路完整，不出现悬空出边）。
 */
function resolveAnchor(g: IrGraph, anchor: NodeAnchor | undefined, ctx: AnchorCtx): NodeAnchor | undefined {
  if (!anchor) return undefined;
  const id = anchor.nodeId;

  const mappedByFragment = ctx.fragmentExits.get(id);
  if (mappedByFragment) return { nodeId: mappedByFragment, handle: anchor.handle };

  if (findNode(g, id)) {
    const frag = ctx.fragmentMembers.get(id);
    if (frag) {
      const exit = ctx.fragmentExits.get(frag);
      if (exit && exit !== id) return { nodeId: exit, handle: anchor.handle };
    }
    return anchor;
  }
  return anchor; // 交给校验报错
}

/** 单条 op 的结果：图 + 本次插入片段的入口/出口（供链式拼接用） */
interface OpResult {
  graph: IrGraph;
  entry?: string;
  exits?: Array<{ nodeId: string; handle: string | null }>;
}

// ---------- 单条 op ----------

function applyOp(g: IrGraph, op: GraphOp, registry: SnippetRegistry, ctx: AnchorCtx = { fragmentExits: new Map(), fragmentMembers: new Map() }): OpResult {
  const next = cloneGraph(g);
  const existingEdgeIds = new Set(next.edges.map(e => e.id));

  switch (op.op) {
    case 'add_fragment': {
      const snip = requireSnippet(registry, op.fragmentId);
      const built = snip.build(op.params ?? {}, { nodes: next.nodes, edges: next.edges });
      const existingIds = new Set(next.nodes.map(n => n.id));
      const renamed = renameFragment(built, existingIds);
      next.nodes.push(...renamed.nodes);
      next.edges.push(...renamed.edges);
      for (const n of renamed.nodes) ctx.fragmentMembers.set(n.id, op.fragmentId);
      const primaryExit = renamed.exits[0];
      if (primaryExit) ctx.fragmentExits.set(op.fragmentId, primaryExit.nodeId);
      const afterAnchor = resolveAnchor(next, op.after, ctx);
      if (afterAnchor) {
        next.edges.push(makeEdge(afterAnchor.nodeId, renamed.entry, anchorHandle(afterAnchor), existingEdgeIds));
      }
      return { graph: next, entry: renamed.entry, exits: renamed.exits };
    }

    case 'add_node': {
      const existingIds = new Set(next.nodes.map(n => n.id));
      if (existingIds.has(op.node.id)) throw new Error(`节点 id 已存在: ${op.node.id}`);
      next.nodes.push({ ...op.node, position: { ...op.node.position }, data: structuredClone(op.node.data) });
      const afterAnchor = resolveAnchor(next, op.after, ctx);
      if (afterAnchor) {
        next.edges.push(makeEdge(afterAnchor.nodeId, op.node.id, anchorHandle(afterAnchor), existingEdgeIds));
      }
      return { graph: next, entry: op.node.id, exits: [{ nodeId: op.node.id, handle: 'source-0' }] };
    }

    case 'add_edge': {
      if (!findNode(next, op.from.nodeId)) throw new Error(`源节点不存在: ${op.from.nodeId}`);
      if (!findNode(next, op.to)) throw new Error(`目标节点不存在: ${op.to}`);
      next.edges.push(makeEdge(op.from.nodeId, op.to, op.from.handle ?? 'source-0', existingEdgeIds));
      return { graph: next };
    }

    case 'update_node': {
      const n = findNode(next, op.nodeId);
      if (!n) throw new Error(`节点不存在: ${op.nodeId}`);
      n.data = { ...n.data, ...structuredClone(op.patch) };
      return { graph: next };
    }

    case 'remove_node': {
      if (!findNode(next, op.nodeId)) throw new Error(`节点不存在: ${op.nodeId}`);
      next.nodes = next.nodes.filter(n => n.id !== op.nodeId);
      next.edges = next.edges.filter(e => e.source !== op.nodeId && e.target !== op.nodeId);
      return { graph: next };
    }

    case 'insert_before': {
      const target = findNode(next, op.nodeId);
      if (!target) throw new Error(`目标节点不存在: ${op.nodeId}`);
      const snip = requireSnippet(registry, op.fragmentId);
      const built = snip.build(op.params ?? {}, { nodes: next.nodes, edges: next.edges });
      const existingIds = new Set(next.nodes.map(n => n.id));
      const renamed = renameFragment(built, existingIds);

      // 上游入边改接到片段入口
      for (const e of next.edges) {
        if (e.target === op.nodeId) e.target = renamed.entry;
      }

      next.nodes.push(...renamed.nodes);
      next.edges.push(...renamed.edges);
      // 片段出口接回原目标
      const exit = renamed.exits[0];
      next.edges.push(makeEdge(exit.nodeId, op.nodeId, exit.handle, existingEdgeIds));
      return { graph: next, entry: renamed.entry, exits: renamed.exits };
    }

    case 'replace_region': {
      if (op.nodeIds.length === 0) throw new Error('replace_region 需要至少一个节点');
      const keep = new Set(op.nodeIds);
      const missing = op.nodeIds.filter(id => !findNode(next, id));
      if (missing.length) throw new Error(`节点不存在: ${missing.join(',')}`);
      const inFrom = next.edges
        .filter(e => keep.has(e.target) && !keep.has(e.source))
        .map(e => ({ source: e.source, handle: e.sourceHandle }));
      const outTo = next.edges
        .filter(e => keep.has(e.source) && !keep.has(e.target))
        .map(e => ({ target: e.target }));

      next.nodes = next.nodes.filter(n => !keep.has(n.id));
      next.edges = next.edges.filter(e => !keep.has(e.source) && !keep.has(e.target));

      const snip = requireSnippet(registry, op.fragmentId);
      const built = snip.build(op.params ?? {}, { nodes: next.nodes, edges: next.edges });
      const existingIds = new Set(next.nodes.map(n => n.id));
      const renamed = renameFragment(built, existingIds);
      next.nodes.push(...renamed.nodes);
      next.edges.push(...renamed.edges);

      for (const src of inFrom) {
        next.edges.push(makeEdge(src.source, renamed.entry, src.handle ?? 'source-0', existingEdgeIds));
      }
      const exit = renamed.exits[0];
      for (const dst of outTo) {
        next.edges.push(makeEdge(exit.nodeId, dst.target, exit.handle, existingEdgeIds));
      }
      return { graph: next, entry: renamed.entry, exits: renamed.exits };
    }
  }
}

function requireSnippet(registry: SnippetRegistry, id: string): Snippet {
  const s = registry.get(id);
  if (!s) throw new Error(`未知片段: ${id}`);
  return s;
}

// ---------- 公共入口 ----------

/**
 * 应用一个 GraphPatch。
 * 失败不抛异常：逐条执行，收集 errors；外层可据此提示/回退。
 */
export function applyPatch(
  graph: IrGraph,
  patch: GraphPatch,
  registry: SnippetRegistry = new SnippetRegistry(),
): ApplyResult {
  let g: IrGraph = cloneGraph(graph);
  const ctx: AnchorCtx = { fragmentExits: new Map(), fragmentMembers: new Map() };
  const errors: Array<{ opIndex: number; message: string }> = [];
  let applied = 0;

  patch.ops.forEach((op, i) => {
    try {
      const r = applyOp(g, op, registry, ctx);
      g = r.graph;
      applied += 1;
    } catch (e: any) {
      errors.push({ opIndex: i, message: e instanceof Error ? e.message : String(e) });
    }
  });

  return { ok: errors.length === 0, graph: g, applied, errors };
}

/**
 * 按片段顺序拼装（规划器最常用形态）。
 * 自动把每个片段接到上一个片段的**真实出口**（考虑 id 去重后的重命名）。
 */
export function buildByFragments(
  fragmentIds: Array<{ fragmentId: string; params?: Record<string, any> }>,
  registry: SnippetRegistry = new SnippetRegistry(),
): ApplyResult {
  let g: IrGraph = { nodes: [], edges: [] };
  const ctx: AnchorCtx = { fragmentExits: new Map(), fragmentMembers: new Map() };
  const errors: Array<{ opIndex: number; message: string }> = [];
  let applied = 0;
  let lastAnchor: NodeAnchor | null = null;

  fragmentIds.forEach((f, i) => {
    const op: GraphOp = {
      op: 'add_fragment',
      fragmentId: f.fragmentId,
      params: f.params,
      ...(lastAnchor ? { after: lastAnchor } : {}),
    };
    try {
      const r = applyOp(g, op, registry, ctx);
      g = r.graph;
      applied += 1;
      const exit = r.exits && r.exits[0];
      if (exit) lastAnchor = { nodeId: exit.nodeId, handle: exit.handle };
    } catch (e: any) {
      errors.push({ opIndex: i, message: e instanceof Error ? e.message : String(e) });
    }
  });

  return { ok: errors.length === 0, graph: g, applied, errors };
}
