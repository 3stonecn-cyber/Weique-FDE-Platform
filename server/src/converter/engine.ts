// 转换引擎：节点映射 → 变量重写 → 脚本接线 → 循环拆分 → DSL 组装 → 告警清单
import { CONTRACTS } from '../constants';
import type { FlowJSON10, FlowNode10, FlowEdge10, Dsl, DslNode, DslEdge, DepKind, ApiMappingSummary } from '../types';
import { buildIdMap } from './idMapping';
import { rewriteDeep, rewriteText, RewriteEnv, outputOfType, scanResidual } from './variableRewrite';
import { buildLoopBody, LoopBodyInfo } from './loopSplitter';
import { mappers, MapperCtx, scriptParamSources, LlmParamDef, conditionBranchOrder } from './mappers';
import { pruneUnreachableNodes, rewriteGatewayNodes } from './graphRules';
import type { LlmCandidate20 } from '../deps/llmMatch';
import type { ApiCandidate20 } from '../deps/planner';

/** 预览人工编辑中的控制键（不进入节点 data / 配置 payload） */
export const EDIT_CTRL_KEYS = ['__llm', '__api', 'reuseId', 'forceNew'] as const;
export function stripEditCtrl(edits: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(edits)) if (!(EDIT_CTRL_KEYS as readonly string[]).includes(k)) out[k] = v;
  return out;
}

export interface DepPlan {
  kind: DepKind;
  key: string;
  name: string;
  status: 'mapped' | 'degraded' | 'failed';
  missingFields: string[];
  /** 待创建的 2.0 配置 payload（api/llm） */
  payload?: Record<string, unknown>;
  /** 2.0 已存在配置 id（复用） */
  reuseId?: string | null;
  /** 子流程/循环体复用时的 versionId */
  reuseVersionId?: string | null;
  /** 子流程/循环体需要迁移的源流程 */
  sourceFlow?: FlowJSON10;
  /** 复用来源标记：llmMap = 系统配置「模型匹配」；auto = 自动匹配；manual = 预览人工指定；code = 2.0 工作流编码匹配 */
  matchedFrom?: 'llmMap' | 'auto' | 'manual' | 'code';
  matchedV20Name?: string;
  /** 2.0 已有 LLM 配置候选（带相似度分数，供映射预览选择/覆盖） */
  llmCandidates?: LlmCandidate20[];
  /** 2.0 已有 API 配置候选（带相似度分数与命中理由，供映射预览选择复用） */
  apiCandidates?: ApiCandidate20[];
  /** 循环节点：循环体内 API 的复用/新建信息（预览展示与人工指定复用入口） */
  loopApi?: {
    action: 'reuse' | 'create';
    reuseId: string | null;
    reuseName: string | null;
    matchedFrom: 'auto' | 'manual' | null;
    candidates: ApiCandidate20[];
  };
  /** 匹配到的 2.0 LLM 配置参数定义（过滤模型运行参数 modelParamValues 用） */
  llmParamDefs?: LlmParamDef[] | null;
  /** 1.0 模型参数中未被 2.0 配置接收、会被丢弃的参数（可追溯） */
  droppedLlmParams?: DroppedParam[];
  /** 复用的 2.0 子流程是否为占位空壳（仅 start/end 或名称带 [待补全]） */
  placeholder?: boolean;
  placeholderReason?: string;
  /** 复用的 2.0 子流程是否已发布（null=未知） */
  reusePublished?: boolean | null;
  /** 复用的 2.0 子流程节点数（便于预览判断） */
  reuseNodeCount?: number | null;
}

/** 被丢弃/替代的 1.0 参数（用于映射预览追溯） */
export interface DroppedParam {
  name: string;
  value: string;
  reason: string;
}

export type DepPlannerFn = (kind: DepKind, node: FlowNode10, extra?: { loopBody?: LoopBodyInfo }) => Promise<DepPlan>;

export interface MappingInfo {
  sourceNodeId: string;
  sourceCode: string;
  sourceType: string;
  sourceTitle: string;
  targetNodeId: string;
  targetType: string;
  apiStatus: 'none' | 'mapped' | 'degraded' | 'failed';
  missingFields: string[];
  /** 大模型节点：2.0 已有配置复用/新建信息 + 候选列表 */
  llm?: {
    action: 'reuse' | 'create';
    reuseId: string | null;
    reuseName: string | null;
    matchedFrom: 'llmMap' | 'auto' | 'manual' | null;
    candidates: LlmCandidate20[];
    /** 被丢弃的 1.0 运行参数（如复用的 2.0 配置未定义 stop/top_k） */
    droppedParams?: DroppedParam[];
  } | null;
  /** API/循环节点：2.0 已有配置复用/新建信息 + 候选列表 */
  api?: {
    action: 'reuse' | 'create';
    reuseId: string | null;
    reuseName: string | null;
    matchedFrom: 'auto' | 'manual' | null;
    candidates: ApiCandidate20[];
  } | null;
  /** 子流程节点：2.0 已有工作流复用信息 + 占位/发布状态 */
  subflow?: {
    action: 'reuse' | 'create';
    reuseId: string | null;
    reuseName: string | null;
    matchedFrom: 'code' | null;
    placeholder: boolean;
    placeholderReason: string | null;
    published: boolean | null;
    nodeCount: number | null;
  } | null;
}

export interface ConversionResult {
  dsl: Dsl;                       // 依赖引用为标记（{$dep:...}），resolveDsl 后回填
  warnings: string[];
  mappings: MappingInfo[];
  apiStatuses: ApiMappingSummary;
  depRefs: Array<{ kind: DepKind; key: string }>;
  loopBodies: Map<string, LoopBodyInfo>; // key → 循环体
}

interface LoopSynthetic extends FlowNode10 { __loopOf?: FlowNode10; __loopInfo?: LoopBodyInfo }

/** 主转换入口 */
export async function convertFlow(flow: FlowJSON10, planDep: DepPlannerFn, opts?: { edits?: Map<string, Record<string, unknown>>; name?: string }): Promise<ConversionResult> {
  const warnings: string[] = [];
  let nodes: LoopSynthetic[] = [...flow.nodes];
  let edges: FlowEdge10[] = [...flow.edges];
  const loopBodies = new Map<string, LoopBodyInfo>();

  // 1) 循环拆分：loop ApiNode → 合成 loop 节点（保留原 id，边自动衔接）
  const codeToNode = new Map<string, FlowNode10>();
  for (const n of flow.nodes) {
    codeToNode.set(n.properties?.nodeBase?.code ?? n.code, n);
    codeToNode.set(n.code, n);
  }
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type === 'ApiNode' && n.properties?.option?.loop === true) {
      const info = buildLoopBody(n);
      if (info) {
        loopBodies.set(info.key, info);
        nodes[i] = {
          ...n,
          type: 'loop',
          properties: {
            nodeBase: n.properties?.nodeBase,
            option: { ...(n.properties?.option ?? {}), __loopOf: n },
          },
          __loopOf: n,
          __loopInfo: info,
        } as LoopSynthetic;
      } else {
        warnings.push(`节点 ${n.code} 循环拆分失败，按普通 api 处理`);
        nodes[i] = { ...n, properties: { ...n.properties, option: { ...n.properties?.option, loop: false } } };
      }
    }
  }

  // 1.5) 图结构规则：清理 1.0 非闭环历史节点；网关 → 并行 + 聚合
  {
    const pruned = pruneUnreachableNodes(nodes, edges, warnings);
    nodes = pruned.nodes as LoopSynthetic[];
    edges = pruned.edges;
    const gw = rewriteGatewayNodes(nodes, edges, warnings);
    nodes = gw.nodes as LoopSynthetic[];
    edges = gw.edges;
  }

  // 2) id 映射
  const idMap = buildIdMap(nodes);
  const byCode = new Map<string, { id: string; type: string }>();
  for (const n of nodes) {
    const tid = idMap.get(n.id)!;
    byCode.set(n.properties?.nodeBase?.code ?? n.code, { id: tid, type: CONTRACTS.nodeMap[n.type] ?? n.type });
    byCode.set(n.code, { id: tid, type: CONTRACTS.nodeMap[n.type] ?? n.type });
  }

  const startNode = nodes.find(n => n.type === 'StartNode');
  const startId = startNode ? idMap.get(startNode.id)! : null;

  const env: RewriteEnv = {
    targetIdOf: (code) => byCode.get(code)?.id ?? null,
    outputOf: outputOfType,
    startId,
  };
  const rewrite = (t: string) => rewriteText(t, env, warnings);
  const rewriteD = (o: unknown) => rewriteDeep(o, env, warnings);

  const sourceOutputExpr = (sourceNodeId: string): string | null => {
    const tid = idMap.get(sourceNodeId);
    if (!tid) return null;
    const type = CONTRACTS.nodeMap[nodes.find(n => n.id === sourceNodeId)?.type ?? ''] ?? '';
    const field = outputOfType(type);
    return `\${${tid}.${field}}`;
  };

  // 2.5) 变量引用数据边补全：真实 1.0 大量节点靠 option 内 ${svcVars.X} 引用取数（无控制边），
  // 2.0 需要显式边才能驱动节点执行。生产实测（JC_08_22）：人工迁移为每个引用补了边 X→T。
  const REF_RE = /\$\{svcVars\.([^.}]+)(?:\.[^}]*)?\}/g;
  const dataEdges: FlowEdge10[] = [];
  const edgeKey = (s: string, t: string) => `${s}|${t}`;
  const existingEdgeKeys = new Set(edges.map(e => edgeKey(e.sourceNodeId, e.targetNodeId)));

  // 聚合节点的上游/下游集合：上游 → 聚合 → 下游。
  // 数据依赖边若同时跨过聚合节点两端，会绕过聚合造成提前执行，需要丢弃。
  const aggregateBypass = buildAggregateBypass(nodes, edges);
  let bypassRemoved = 0;
  const isBypassingAggregate = (sourceId: string, targetId: string): boolean => {
    if (sourceId === targetId) return false;
    return aggregateBypass.some(g =>
      g.aggregateId !== sourceId && g.aggregateId !== targetId &&
      g.upstream.has(sourceId) && g.downstream.has(targetId));
  };

  for (const n of nodes) {
    if (!['ApiNode', 'ModelNode', 'ScriptNode', 'SubProcessNode', 'EndNode', 'loop'].includes(n.type)) continue;
    const src = (n as LoopSynthetic).__loopOf ?? n;
    const text = JSON.stringify(src.properties?.option ?? {});
    const refCodes = new Set<string>();
    for (const m of text.matchAll(REF_RE)) refCodes.add(m[1]);
    for (const refCode of refCodes) {
      const sid = codeToNode.get(refCode);
      if (!sid || sid.id === n.id) continue;
      if (!idMap.has(sid.id) || !idMap.has(n.id)) continue;
      if (existingEdgeKeys.has(edgeKey(sid.id, n.id))) continue;
      if (isBypassingAggregate(sid.id, n.id)) { bypassRemoved++; continue; }
      dataEdges.push({ id: `dep-${sid.id}->${n.id}`, sourceNodeId: sid.id, targetNodeId: n.id, type: 'data' });
      existingEdgeKeys.add(edgeKey(sid.id, n.id));
    }
  }
  if (bypassRemoved > 0) {
    warnings.push(`已移除 ${bypassRemoved} 条绕过聚合节点的数据依赖边（改由「聚合节点 → 下游」统一驱动，避免并行分支提前汇合）`);
  }
  const allEdges: FlowEdge10[] = [...edges, ...dataEdges];

  // 3) 依赖规划（api/llm/subflow/loopbody）
  const plans = new Map<string, DepPlan>(); // nodeId → plan
  const depRefs = new Map<string, { kind: DepKind; key: string }>();
  for (const n of nodes) {
    const kind: DepKind | null =
      n.type === 'ApiNode' ? 'api' :
      n.type === 'ModelNode' ? 'llm' :
      n.type === 'SubProcessNode' ? 'subflow' :
      n.type === 'loop' ? 'loopbody' : null;
    if (!kind) continue;
    const src = (n as LoopSynthetic).__loopOf ?? n;
    const plan = await planDep(kind, src, { loopBody: (n as LoopSynthetic).__loopInfo });
    plans.set(n.id, plan);
    depRefs.set(`${kind}|${plan.key}`, { kind, key: plan.key });
  }

  // 4) 脚本接线：真实 1.0 以 option.inputParams（JSON 字符串，含 ${svcVars.X} value）为权威；
  // 缺省时回退：参数命中 start 输入 → 直连 start 字段；否则显式边优先、数据依赖边其次
  const scriptWiring = new Map<string, Array<{ name: string; value: string }>>(); // nodeId → 参数接线
  const startInputKeys = new Set<string>();
  if (startNode) {
    const list = (startNode.properties?.option?.paramList ?? []).concat(startNode.properties?.option?.systemParamList ?? []);
    for (const p of list as any[]) {
      const k = p?.key ?? p?.name;
      if (k) startInputKeys.add(String(k));
    }
  }
  const parseInputParams = (v: unknown): Array<{ name?: unknown; value?: unknown }> => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch { return []; }
    }
    return [];
  };
  for (const n of nodes) {
    if (n.type !== 'ScriptNode') continue;
    const wiring: Array<{ name: string; value: string }> = [];
    const rawInputs = parseInputParams(n.properties?.option?.inputParams);
    if (rawInputs.length > 0) {
      for (const p of rawInputs) {
        const name = String(p?.name ?? '');
        if (!name) continue;
        let value = rewrite(String(p?.value ?? ''));
        if (!value && startId && startInputKeys.has(name)) value = `\${${startId}.${name}}`;
        if (!value) warnings.push(`脚本 ${n.code} 参数 ${name} 未接线（value 为空且无同名 start 入参）`);
        wiring.push({ name, value });
      }
    } else {
      const { params } = scriptParamSources(n, []);
      if (params.length === 0) { scriptWiring.set(n.id, []); continue; }
      const incoming = allEdges.filter(e => e.targetNodeId === n.id);
      // 显式（控制）边优先，其次数据依赖边
      const ordered: FlowEdge10[] = [
        ...incoming.filter(e => e.type !== 'data'),
        ...incoming.filter(e => e.type === 'data'),
      ];
      const sources: string[] = [];
      for (const e of ordered) if (!sources.includes(e.sourceNodeId)) sources.push(e.sourceNodeId);
      let srcIdx = 0;
      for (const p of params) {
        if (startId && startInputKeys.has(p)) {
          wiring.push({ name: p, value: `\${${startId}.${p}}` });
          continue;
        }
        const srcId = sources[srcIdx++];
        if (!srcId) {
          warnings.push(`脚本 ${n.code} 参数 ${p} 未找到上游来源，未接线（请人工核对）`);
          wiring.push({ name: p, value: '' });
          continue;
        }
        const expr = sourceOutputExpr(srcId);
        if (!expr) {
          warnings.push(`脚本 ${n.code} 参数 ${p} 的上游节点输出未知，未接线（请人工核对）`);
          wiring.push({ name: p, value: '' });
          continue;
        }
        wiring.push({ name: p, value: expr });
      }
      // 未消费的上游来源告警（start 节点除外：其字段已按参数名匹配接线）
      const used = new Set(wiring.map(w => w.value).filter(Boolean));
      for (const s of sources.slice(srcIdx)) {
        if (s === startNode?.id) continue;
        const expr = sourceOutputExpr(s);
        if (!expr || !used.has(expr)) {
          warnings.push(`脚本 ${n.code} 存在未接线的上游来源（节点 ${s}）`);
        }
      }
    }
    scriptWiring.set(n.id, wiring);
  }

  // 5) 节点映射
  const dslNodes: DslNode[] = [];
  const mappings: MappingInfo[] = [];
  const apiStatuses: ApiMappingSummary = { mapped: 0, degraded: 0, failed: 0 };

  for (const n of nodes) {
    const tid = idMap.get(n.id)!;
    const t20 = CONTRACTS.nodeMap[n.type] ?? n.type;
    const plan = plans.get(n.id);
    const mapper: (node: FlowNode10, ctx: MapperCtx, warnings: string[]) => Record<string, any> =
      mappers[n.type] ?? mappers.unknown;

    const edgesIn = allEdges.filter(e => e.targetNodeId === n.id);
    const edgesOut = allEdges.filter(e => e.sourceNodeId === n.id);

    const ctx: MapperCtx = {
      rewrite,
      rewriteDeep: rewriteD,
      depMark: (kind, key) => ({ $dep: { kind, key } }),
      depVersionMark: (kind, key) => ({ $depVersion: { kind, key } }),
      depKey: (kind) => (plan && plan.kind === kind ? plan.key : null),
      depName: plan?.name ?? null,
      incoming: edgesIn,
      outgoing: edgesOut,
      sourceOutputExpr,
      selfTargetId: tid,
      startId,
      loopBody: (n as LoopSynthetic).__loopInfo ?? null,
      llmParamDefs: plan?.kind === 'llm' ? (plan.llmParamDefs ?? null) : null,
      edits: opts?.edits?.get(n.id),
      paramWiring: scriptWiring.get(n.id),
    };

    let data: Record<string, any>;
    try {
      data = mapper(n, ctx, warnings);
    } catch (e: any) {
      warnings.push(`节点 ${n.code} 映射失败: ${e?.message}`);
      data = { config: rewriteD(n.properties?.option ?? {}) };
    }
    if (ctx.edits && typeof ctx.edits === 'object') {
      data = { ...data, ...stripEditCtrl(ctx.edits) };
    }

    const title = n.properties?.nodeBase?.title ?? n.code;
    dslNodes.push({
      id: tid,
      type: t20,
      name: title,
      position: { x: n.x, y: n.y },
      data,
    });

    // 映射表 + API/LLM 状态统计
    let apiStatus: MappingInfo['apiStatus'] = 'none';
    let missingFields: string[] = [];
    if (plan && (n.type === 'ApiNode' || n.type === 'loop')) {
      apiStatus = plan.status;
      missingFields = plan.missingFields;
      if (plan.status === 'mapped') apiStatuses.mapped++;
      else if (plan.status === 'degraded') apiStatuses.degraded++;
      else apiStatuses.failed++;
    }
    let api: MappingInfo['api'] = null;
    if (plan && (n.type === 'ApiNode' || n.type === 'loop')) {
      // 循环节点展示循环体内 API 的复用信息（loopApi 由 planLoopBody 附带，
      // 字段为 reuseName/candidates，与 DepPlan 的 matchedV20Name/apiCandidates 不同）
      const la = n.type === 'loop' ? plan.loopApi : undefined;
      api = {
        action: (la?.reuseId ?? plan.reuseId) ? 'reuse' : 'create',
        reuseId: la?.reuseId ?? plan.reuseId ?? null,
        reuseName: la?.reuseName ?? plan.matchedV20Name ?? null,
        matchedFrom: (la?.matchedFrom === 'manual' || la?.matchedFrom === 'auto') ? la!.matchedFrom
          : (plan.matchedFrom === 'manual' || plan.matchedFrom === 'auto') ? plan.matchedFrom : null,
        candidates: la?.candidates ?? plan.apiCandidates ?? [],
      };
    }
    let llm: MappingInfo['llm'] = null;
    if (plan && n.type === 'ModelNode' && plan.kind === 'llm') {
      apiStatus = plan.status;
      missingFields = plan.missingFields;
      llm = {
        action: plan.reuseId ? 'reuse' : 'create',
        reuseId: plan.reuseId ?? null,
        reuseName: plan.matchedV20Name ?? null,
        matchedFrom: plan.matchedFrom && plan.matchedFrom !== 'code' ? plan.matchedFrom : null,
        candidates: plan.llmCandidates ?? [],
        droppedParams: plan.droppedLlmParams ?? [],
      };
      if (plan.droppedLlmParams?.length) {
        warnings.push(`节点 ${n.code} 的 1.0 模型参数被丢弃/替代：${plan.droppedLlmParams.map(d => `${d.name}（${d.reason}）`).join('、')}`);
      }
    }
    let subflow: MappingInfo['subflow'] = null;
    if (plan && n.type === 'SubProcessNode' && plan.kind === 'subflow') {
      // 占位子流程：状态标为 degraded（预览标黄/红），并在缺失字段中写明原因，要求人工确认
      apiStatus = plan.placeholder ? 'degraded' : plan.status;
      missingFields = plan.placeholder
        ? [...plan.missingFields, plan.placeholderReason ?? '复用的 2.0 子流程疑似占位']
        : plan.missingFields;
      if (plan.placeholder) apiStatuses.degraded++;
      else if (plan.status === 'mapped') apiStatuses.mapped++;
      else if (plan.status === 'degraded') apiStatuses.degraded++;
      else apiStatuses.failed++;
      subflow = {
        action: plan.reuseId ? 'reuse' : 'create',
        reuseId: plan.reuseId ?? null,
        reuseName: plan.matchedV20Name ?? null,
        matchedFrom: plan.matchedFrom === 'code' ? 'code' : null,
        placeholder: !!plan.placeholder,
        placeholderReason: plan.placeholderReason ?? null,
        published: plan.reusePublished ?? null,
        nodeCount: plan.reuseNodeCount ?? null,
      };
      if (subflow.placeholder) {
        warnings.push(`子流程「${subflow.reuseName ?? title}」复用 2.0 工作流 ${subflow.reuseId} 疑似占位：${subflow.placeholderReason ?? '内容为空'}（请先在 2.0 补全该子流程或人工确认）`);
      }
      if (subflow.published === false) {
        warnings.push(`子流程「${subflow.reuseName ?? title}」对应的 2.0 工作流 ${subflow.reuseId} 尚未发布，运行时可能取不到可用版本`);
      }
    }
    mappings.push({
      sourceNodeId: n.id,
      sourceCode: n.properties?.nodeBase?.code ?? n.code,
      sourceType: n.type,
      sourceTitle: title,
      targetNodeId: tid,
      targetType: t20,
      apiStatus,
      missingFields,
      api,
      llm,
      subflow,
    });
  }

  // 6) 边映射（变量引用数据边 + 原始控制边均进入 DSL；生产实测 2.0 需要显式边驱动节点）
  const dslEdges: DslEdge[] = [];
  const usedEdgeIds = new Set<string>();
  for (const e of allEdges) {
    const s = idMap.get(e.sourceNodeId);
    const t = idMap.get(e.targetNodeId);
    if (!s || !t) continue;
    const srcNode = nodes.find(n => n.id === e.sourceNodeId);
    const tgtNode = nodes.find(n => n.id === e.targetNodeId);
    const srcType = CONTRACTS.nodeMap[srcNode?.type ?? ''] ?? srcNode?.type ?? '';
    const tgtType = CONTRACTS.nodeMap[tgtNode?.type ?? ''] ?? tgtNode?.type ?? '';
    let eid = e.id || `${s}->${t}`;
    if (usedEdgeIds.has(eid)) eid = `${eid}-${usedEdgeIds.size}`;
    usedEdgeIds.add(eid);
    // 并行节点：出边按顺序标 source-0/1/2...，2.0 靠它区分分支
    let sourceHandle: string | null = null;
    if (srcType === 'condition') {
      // 2.0 条件节点用 source-0/1/2... 标识分支，必须与 conditions[] 下标一致
      const branchKey = String((e as any).properties?.branchKey ?? (e as any).branchKey ?? e.type ?? e.label ?? '');
      const order = srcNode ? conditionBranchOrder(srcNode) : [];
      const idx = order.indexOf(branchKey);
      if (idx >= 0) sourceHandle = `source-${idx}`;
      else {
        const outs = allEdges.filter(x => x.sourceNodeId === e.sourceNodeId);
        sourceHandle = `source-${Math.max(0, outs.indexOf(e))}`;
        warnings.push(`判断节点 ${srcNode?.code ?? e.sourceNodeId} 的出边分支标识「${branchKey || '空'}」未在 ifBranchList 中找到，已按出边顺序分配 ${sourceHandle}（请人工复核）`);
      }
    } else if (srcType === 'parallel') {
      const outs = allEdges.filter(x => x.sourceNodeId === e.sourceNodeId);
      sourceHandle = `source-${Math.max(0, outs.indexOf(e))}`;
    } else if (srcType === 'aggregate' || (tgtType === 'aggregate' && srcType !== 'start')) sourceHandle = 'source-0';
    const gatewayEdge = srcType === 'parallel' || srcType === 'aggregate' || tgtType === 'parallel' || tgtType === 'aggregate';
    const targetHandle = gatewayEdge ? 'target-0' : null;
    dslEdges.push({
      id: eid,
      source: s,
      target: t,
      sourceHandle,
      targetHandle,
    });
  }

  // 7) 死节点检测（非 start/end，无任何入边且无出边；变量引用数据边同样视为连线）
  for (const n of nodes) {
    if (n.type === 'StartNode' || n.type === 'EndNode') continue;
    const hasIn = allEdges.some(e => e.targetNodeId === n.id);
    const hasOut = allEdges.some(e => e.sourceNodeId === n.id);
    if (!hasIn && !hasOut) warnings.push(`疑似死节点: ${n.code}（${n.properties?.nodeBase?.title ?? ''}）无任何连线`);
  }

  // 8) 残留旧变量扫描
  const dsl: Dsl = {
    nodes: dslNodes,
    edges: dslEdges,
    globalVariables: [],
    metadata: { name: opts?.name ?? 'migrated' },
  };
  const residual = scanResidual(dsl);
  for (const r of residual) warnings.push(`残留旧变量引用: ${r}`);
  const leftover = residual.length > 0;

  if (leftover) warnings.push(`检测到 ${residual.length} 处残留 ${'${bizVars./${svcVars.}'} 旧格式变量引用`);

  return {
    dsl,
    warnings,
    mappings,
    apiStatuses,
    depRefs: [...depRefs.values()],
    loopBodies,
  };
}

/** 聚合节点的上游/下游集合（用于识别绕过聚合的数据边） */
function buildAggregateBypass(
  nodes: FlowNode10[],
  edges: FlowEdge10[],
): Array<{ aggregateId: string; upstream: Set<string>; downstream: Set<string> }> {
  const aggregates = nodes.filter(n => n.type === 'aggregate');
  if (aggregates.length === 0) return [];
  const fwd = new Map<string, string[]>();
  const rev = new Map<string, string[]>();
  for (const e of edges) {
    if (!fwd.has(e.sourceNodeId)) fwd.set(e.sourceNodeId, []);
    fwd.get(e.sourceNodeId)!.push(e.targetNodeId);
    if (!rev.has(e.targetNodeId)) rev.set(e.targetNodeId, []);
    rev.get(e.targetNodeId)!.push(e.sourceNodeId);
  }
  const collect = (start: string, adj: Map<string, string[]>): Set<string> => {
    const seen = new Set<string>();
    const queue = [...(adj.get(start) ?? [])];
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of adj.get(id) ?? []) if (!seen.has(next)) queue.push(next);
    }
    return seen;
  };
  return aggregates.map(a => ({
    aggregateId: a.id,
    upstream: collect(a.id, rev),
    downstream: collect(a.id, fwd),
  }));
}

/** 将 DSL 中的依赖标记回填为真实 id */
export function resolveDsl(dsl: Dsl, depMap: Map<string, { id: string | null; versionId?: string | null }>): { dsl: Dsl; warnings: string[] } {
  const warnings: string[] = [];
  const resolve = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === 'object') {
      const o = v as Record<string, any>;
      if (o.$dep && o.$dep.kind && o.$dep.key) {
        const hit = depMap.get(`${o.$dep.kind}|${o.$dep.key}`);
        if (!hit || !hit.id) {
          warnings.push(`依赖未回填: ${o.$dep.kind} 键=${o.$dep.key}（无可用 id）`);
          return null;
        }
        return hit.id;
      }
      if (o.$depVersion && o.$depVersion.kind && o.$depVersion.key) {
        const hit = depMap.get(`${o.$depVersion.kind}|${o.$depVersion.key}`);
        if (!hit || !hit.versionId) {
          warnings.push(`依赖版本未回填: ${o.$depVersion.kind} 键=${o.$depVersion.key}（无 versionId）`);
          return null;
        }
        return hit.versionId;
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(o)) out[k] = resolve(val);
      return out;
    }
    return v;
  };
  const out = resolve(dsl) as Dsl;
  return { dsl: out, warnings };
}

/** 依赖标记探测：DSL 中是否还存在未回填标记 */
export function hasUnresolvedDeps(dsl: Dsl): boolean {
  return JSON.stringify(dsl).includes('"$dep"') || JSON.stringify(dsl).includes('"$depVersion"');
}
