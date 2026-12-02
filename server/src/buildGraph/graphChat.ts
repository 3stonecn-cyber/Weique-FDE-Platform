// ============================================================
// 图对话编排：把「自然语言 → GraphPatch → 新图 → DSL」串起来
// 纯函数为主；LLM 调用由路由注入（便于单测与替换模型）
// ============================================================
import type { ChatMessage } from '../buildChat';
import { applyPatch } from './applier';
import { buildPlannerPrompt, parsePlannerOutput } from './plannerPrompt';
import { SnippetRegistry } from './snippetRegistry';
import type { GraphPatch, IrGraph } from './types';

/** 规划器系统提示（短，避免小模型截断） */
export const GRAPH_PLANNER_SYSTEM =
  '你是 AgentFlow 流程编排器。只输出一个 GraphPatch JSON（不要代码块、不要解释）：' +
  '{"ops":[...],"explanation":"...","clarifications":[...]}；只允许使用提示词里列出的片段 id。';

export function emptyGraph(): IrGraph {
  return { nodes: [], edges: [] };
}

/** 从任务记录的 ir（任意形态）解析出图；非法则空图 */
export function parseGraphFromTask(ir: unknown): IrGraph {
  if (ir && typeof ir === 'object') {
    const o = ir as { nodes?: unknown; edges?: unknown };
    if (Array.isArray(o.nodes) && Array.isArray(o.edges)) {
      return { nodes: o.nodes as IrGraph['nodes'], edges: o.edges as IrGraph['edges'] };
    }
  }
  return emptyGraph();
}

export interface PlannerApplyResult {
  ok: boolean;
  patch: GraphPatch | null;
  graph: IrGraph;
  applied: number;
  errors: Array<{ opIndex: number; message: string }>;
  message: string;
}

/** 把模型输出文本应用到图上（不抛异常，失败返回原图 + 错误） */
export function applyPlannerText(
  text: string,
  graph: IrGraph,
  registry: SnippetRegistry = new SnippetRegistry(),
): PlannerApplyResult {
  const patch = parsePlannerOutput(text);
  if (!patch) {
    return {
      ok: false,
      patch: null,
      graph,
      applied: 0,
      errors: [{ opIndex: -1, message: '模型未返回可解析的图补丁' }],
      message: '模型未返回可解析的图补丁',
    };
  }
  const r = applyPatch(graph, patch, registry);
  const msg = r.ok
    ? `已应用 ${r.applied} 个图操作${patch.explanation ? '：' + patch.explanation : ''}`
    : `应用 ${r.applied} 个操作，${r.errors.length} 个失败：${r.errors.map(e => e.message).join('；')}`;
  return { ok: r.ok, patch, graph: r.graph, applied: r.applied, errors: r.errors, message: msg };
}

/** 给前端的一句话摘要（片段 id → 中文名） */
export function describePatch(patch: GraphPatch | null, registry: SnippetRegistry = new SnippetRegistry()): string {
  if (!patch || !patch.ops.length) return '未产生图修改';
  const parts = patch.ops.map(op => {
    switch (op.op) {
      case 'add_fragment': return `新增片段《${registry.get(op.fragmentId)?.name ?? op.fragmentId}》`;
      case 'add_node': return `新增节点 ${op.node.name}`;
      case 'add_edge': return `新增连线 ${op.from.nodeId}→${op.to}`;
      case 'update_node': return `修改节点 ${op.nodeId}`;
      case 'remove_node': return `删除节点 ${op.nodeId}`;
      case 'insert_before': return `在 ${op.nodeId} 前插入《${registry.get(op.fragmentId)?.name ?? op.fragmentId}》`;
      case 'replace_region': return `替换 ${op.nodeIds.length} 个节点为《${registry.get(op.fragmentId)?.name ?? op.fragmentId}》`;
      default: return '未知操作';
    }
  });
  return parts.join('；');
}


/** 图中可用输出变量（nodeId → 字段集合），用于修复 LLM 编造的引用 */
function collectOutputs(graph: IrGraph): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const n of graph.nodes) {
    const outs: string[] = [];
    if (n.type === 'start') for (const i of (n.data?.inputs ?? [])) outs.push(String(i.name));
    else if (n.type === 'script') for (const p2 of (n.data?.outputParams ?? [])) outs.push(String(p2.name));
    else if (n.type === 'llm') outs.push('result');
    else if (n.type === 'loop') for (const o of (n.data?.outputVars ?? [])) outs.push(String(o.name ?? o.sourceVar));
    else if (n.type === 'api') outs.push('body');
    if (outs.length) m.set(n.id, outs);
  }
  return m;
}

/** 按语义把「不存在的字段」就近修到同图里已有字段（确定性，不猜测业务） */
function repairRef(ref: string, outputs: Map<string, string[]>): string | null {
  const mm = ref.match(/^\$\{([A-Za-z0-9_-]+)\.([A-Za-z0-9_]+)\}$/);
  if (!mm) return null;
  const [, nodeId, field] = mm;
  const outs = outputs.get(nodeId);
  if (outs && outs.includes(field)) return null; // 本来就合法
  const hintBody = /optimi|body|content|text|正文/i.test(field);
  const hintNote = /note|change|modif|说明|理由/i.test(field);
  // 先找 script 节点（整理结果更可靠）
  const candidates: Array<{ id: string; field: string; score: number }> = [];
  for (const [id, fields] of outputs) {
    const n = id.match(/^script-/) ? 2 : 1;
    for (const f of fields) {
      if (hintBody && /optimi|body/i.test(f)) candidates.push({ id, field: f, score: 10 + n });
      else if (hintNote && /note|change/i.test(f)) candidates.push({ id, field: f, score: 10 + n });
      else if (f === 'result') candidates.push({ id, field: f, score: 1 + n });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? `\${${candidates[0].id}.${candidates[0].field}}` : null;
}

/**
 * 环境参数归一化（确定性，不依赖 LLM）：
 * - LLM 节点 model 必须是真实 2.0 模型 id（长数字串），否则用环境默认覆盖；
 * - doc_render.templateId 必须是真实模板 id，否则用环境默认覆盖；
 * - outputFileName 不允许变量（{{...}} / ${...}），剥离后回退到静态名；
 * - LLM 节点补 max_tokens≥8192 与 errorStrategy:continue。
 */
export interface EnvDefaults {
  model?: string | null;
  templateId?: string | null;
  outputFileName?: string;
  ocrWorkflowId?: string | null;
  ocrVersionId?: string | null;
  ocrVersionNumber?: number | null;
  ocrWorkflowName?: string | null;
}

export function normalizeEnvironment(
  graph: IrGraph,
  env: EnvDefaults,
): { graph: IrGraph; fixes: string[] } {
  const fixes: string[] = [];
  const isRealId = (v: string) => /^\d{10,}$/.test(v);
  const nodes = graph.nodes.map(n => {
    const data = { ...(n.data ?? {}) };
    if (n.type === 'llm') {
      const m = String(data.model ?? '');
      if (env.model && !isRealId(m)) {
        data.model = env.model;
        fixes.push(`${n.id}.model → ${env.model}`);
      }
      const mt = data.modelParamValues ?? {};
      const mtv = Number(mt.max_tokens?.value ?? 0);
      if (!mtv || mtv < 8192) {
        data.modelParamValues = { ...mt, max_tokens: { value: '8192', enabled: true } };
        fixes.push(`${n.id}.max_tokens → 8192`);
      }
      if (!data.errorStrategy) {
        data.errorStrategy = { type: 'continue' };
        fixes.push(`${n.id}.errorStrategy → continue`);
      }
    }
    if (n.type === 'loop') {
      const wid = String(data.workflowId ?? '');
      if (env.ocrWorkflowId && !isRealId(wid)) {
        data.workflowId = env.ocrWorkflowId;
        fixes.push(`${n.id}.workflowId → ${env.ocrWorkflowId}`);
      }
      const vid = String(data.versionId ?? '');
      if (env.ocrVersionId && !isRealId(vid)) {
        data.versionId = env.ocrVersionId;
        data.versionNumber = env.ocrVersionNumber ?? data.versionNumber;
        fixes.push(`${n.id}.versionId → ${env.ocrVersionId}`);
      }
      if (env.ocrWorkflowName && !String(data.workflowName ?? '').trim()) {
        data.workflowName = env.ocrWorkflowName;
      }
    }
    if (n.type === 'doc_render') {
      const tid = String(data.templateId ?? '');
      if (env.templateId && !isRealId(tid)) {
        data.templateId = env.templateId;
        fixes.push(`${n.id}.templateId → ${env.templateId}`);
      }
      // 修复映射里不存在的变量引用
      const outputs = collectOutputs(graph);
      const maps = data.fieldMappings ?? {};
      const fixedMaps: Record<string, string> = {};
      for (const [k, v] of Object.entries(maps)) {
        const val = String(v);
        const fixed = repairRef(val, outputs);
        fixedMaps[k] = fixed ?? val;
        if (fixed && fixed !== val) fixes.push(`${n.id}.fieldMappings.${k} ${val} → ${fixed}`);
      }
      data.fieldMappings = fixedMaps;
      let fn = String(data.outputFileName ?? '');
      if (/\{\{|\$\{/.test(fn)) {
        fn = fn.replace(/\{\{[^}]*\}\}|\$\{[^}]*\}/g, '').replace(/[\\/:*?"<>|]/g, '').trim();
        data.outputFileName = fn || env.outputFileName || '输出文件';
        fixes.push(`${n.id}.outputFileName → ${data.outputFileName}`);
      }
    }
    return { ...n, data };
  });
  return { graph: { ...graph, nodes }, fixes };
}

/** 供路由组装提示词（保留入口，避免路由直接依赖 plannerPrompt） */
export function buildGraphPrompt(
  messages: ChatMessage[],
  graph: IrGraph,
  registry: SnippetRegistry = new SnippetRegistry(),
): string {
  return buildPlannerPrompt(messages, graph, registry);
}
