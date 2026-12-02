// ============================================================
// Graph Patch 协议 + 片段库类型（重构骨架）
// 目标：把「对话产物 = 需求字段补丁」升级为「对话产物 = 图操作」
// 纯类型 + 纯函数，不依赖 IO，便于单测
// ============================================================

/** 与 build.ts 中的 IR 节点/边保持同构 */
export interface IrNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  data: Record<string, any>;
}

export interface IrEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
}

export interface IrGraph {
  nodes: IrNode[];
  edges: IrEdge[];
}

// ---------- 片段 ----------

export type SnippetParamType = 'string' | 'number' | 'boolean' | 'code' | 'json';

export interface SnippetParam {
  name: string;
  type: SnippetParamType;
  required: boolean;
  description?: string;
  default?: any;
}

/** 构建片段时的上下文：用于生成唯一 id、解析上游引用 */
export interface SnippetContext {
  nodes: IrNode[];
  edges: IrEdge[];
  /** 片段入口节点 id（若存在），供连线使用 */
  entryNodeId?: string;
}

export interface SnippetBuildResult {
  nodes: IrNode[];
  edges: IrEdge[];
  /** 片段入口节点 id（其入边由 Applier 接上游） */
  entry: string;
  /** 片段出口节点 id 与出 handle */
  exits: Array<{ nodeId: string; handle: string | null }>;
}

export interface Snippet {
  id: string;
  name: string;
  category: 'input' | 'process' | 'human' | 'output';
  params: SnippetParam[];
  /** 确定性构造：同参数必得同结构 */
  build: (params: Record<string, any>, ctx: SnippetContext) => SnippetBuildResult;
  /** 是否经过现场验收（只有验收过的片段才允许自动组合） */
  validated: boolean;
  version: number;
}

// ---------- Graph Patch ----------

export interface NodeAnchor {
  nodeId: string;
  handle?: string | null;
}

export interface OpAddFragment {
  op: 'add_fragment';
  fragmentId: string;
  params?: Record<string, any>;
  after?: NodeAnchor;
  idPrefix?: string;
}

export interface OpAddNode {
  op: 'add_node';
  node: IrNode;
  after?: NodeAnchor;
}

export interface OpAddEdge {
  op: 'add_edge';
  from: NodeAnchor;
  to: string;
}

export interface OpUpdateNode {
  op: 'update_node';
  nodeId: string;
  patch: Record<string, any>;
}

export interface OpRemoveNode {
  op: 'remove_node';
  nodeId: string;
}

export interface OpInsertBefore {
  op: 'insert_before';
  nodeId: string;
  fragmentId: string;
  params?: Record<string, any>;
}

export interface OpReplaceRegion {
  op: 'replace_region';
  nodeIds: string[];
  fragmentId: string;
  params?: Record<string, any>;
}

export type GraphOp =
  | OpAddFragment
  | OpAddNode
  | OpAddEdge
  | OpUpdateNode
  | OpRemoveNode
  | OpInsertBefore
  | OpReplaceRegion;

export interface GraphPatch {
  ops: GraphOp[];
  /** 给用户看的意图说明，如「在 OCR 后加人工确认」 */
  explanation: string;
  /** 缺失信息，UI 渲染为追问 */
  clarifications: string[];
}

export interface ApplyResult {
  ok: boolean;
  graph: IrGraph;
  applied: number;
  errors: Array<{ opIndex: number; message: string }>;
}
