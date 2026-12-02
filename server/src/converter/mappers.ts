// 1.0 节点 option → 2.0 节点 data 映射（策略模式，按节点类型拆分）
import type { FlowNode10, FlowEdge10, DepKind } from '../types';
import { toMainFunction, tryNormalizeScript, ensureObjectReturn } from './scriptRewriter';
import { parseLoopVariable, LoopBodyInfo } from './loopSplitter';

/** 2.0 LLM 配置模型参数定义（paramDefs 条目） */
export interface LlmParamDef {
  name: string;
  paramType?: string;
  defaultValue?: string;
  minValue?: string;
  maxValue?: string;
}

export interface MapperCtx {
  rewrite: (text: string) => string;
  rewriteDeep: (obj: unknown) => unknown;
  /** 依赖标记：resolveDsl 阶段替换为真实 id */
  depMark: (kind: DepKind, key: string) => unknown;
  depVersionMark: (kind: DepKind, key: string) => unknown;
  depKey: (kind: DepKind) => string | null;      // 该节点对应依赖的去重键（由 planner 生成）
  depName: string | null;
  incoming: FlowEdge10[];
  outgoing: FlowEdge10[];
  /** 源节点 id → ${目标id.输出字段} 表达式（脚本接线用） */
  sourceOutputExpr: (sourceNodeId: string) => string | null;
  /** 该节点自身目标 id（loop 节点 inputParams 用） */
  selfTargetId: string;
  /** 目标 start 节点 id（loop 节点非循环项入参接线用） */
  startId: string | null;
  /** 循环节点对应的循环体信息（由 loopSplitter 生成） */
  loopBody: LoopBodyInfo | null;
  /** 匹配到的 2.0 LLM 配置参数定义（过滤 modelParamValues 用，新建时来自 1.0 params 转 paramDefs） */
  llmParamDefs: LlmParamDef[] | null;
  edits?: Record<string, unknown>;
  /** 引擎预计算的脚本参数接线 */
  paramWiring?: Array<{ name: string; value: string }>;
}

export type NodeMapper = (node: FlowNode10, ctx: MapperCtx, warnings: string[]) => Record<string, any>;

function baseInputs(node: FlowNode10): any[] {
  const option = node.properties?.option ?? {};
  const list = (option.paramList ?? []).concat(option.systemParamList ?? []);
  return list.map((p: any) => {
    const type = p.type ?? 'string';
    const item: Record<string, any> = {
      name: p.key ?? p.name ?? '',
      type,
      required: false,
      description: p.name ?? p.title ?? '',
    };
    // 1.0 开始节点可配默认值，2.0 输入项同样支持 defaultValue（调试表单会预填），
    // 非空才搬运；类型不匹配（如 array 却给了空字符串）跳过，避免发布校验报错。
    const dv = p.defaultValue;
    if (dv !== undefined && dv !== null && dv !== '') {
      if (type === 'array' ? Array.isArray(dv) : type === 'object' ? (typeof dv === 'object' && !Array.isArray(dv)) : typeof dv !== 'object') {
        item.defaultValue = dv;
      }
    }
    return item;
  }).filter((p: any) => p.name);
}

function baseOutputs(node: FlowNode10, ctx: MapperCtx): any[] {
  const option = node.properties?.option ?? {};
  return (option.paramList ?? []).map((p: any) => ({
    name: p.key ?? p.name ?? 'result',
    type: 'string',
    value: ctx.rewrite(String(p.value ?? '')),
    description: '',
  }));
}

function parseMaybeJson(s: unknown): unknown {
  if (typeof s !== 'string') return s ?? {};
  const t = s.trim();
  if (!t) return {};
  try { return JSON.parse(t); } catch { return t; }
}

/** 按 2.0 配置 paramDefs 过滤/转换 1.0 模型运行参数（'model' 为 1.0 内部字段，剔除）
 *  2.0 真实 DSL 的 modelParamValues 结构为 { 参数名: { value: '字符串', enabled: boolean } }，
 *  直接写裸值（temperature: 0.01）虽能通过发布，但运行时不会生效。 */
function buildModelParamValues(params: Record<string, unknown>, defs: LlmParamDef[] | null, node: FlowNode10, warnings: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const defNames = defs ? new Set(defs.map(d => d.name)) : null;
  for (const [k, v] of Object.entries(params)) {
    if (k === 'model') continue;
    if (defNames && !defNames.has(k)) {
      warnings.push(`节点 ${node.code} 模型参数 ${k} 不在 2.0 配置参数表中，已丢弃`);
      continue;
    }
    out[k] = { value: String(v ?? ''), enabled: true };
  }
  return out;
}

// ============ 判断节点（1.0 ifBranchList → 2.0 conditions[]） ============
interface JudgeRule10 { inputVar?: string; judgeType?: string; outputVar?: unknown }
interface NormalizedJudgeBranch { key: string; name: string; rules: JudgeRule10[]; logic: 'and' | 'or'; isDefault: boolean }

const JUDGE_OPERATOR_MAP: Record<string, string> = {
  equal: 'equals', equals: 'equals',
  not_equal: 'not_equals', notEqual: 'not_equals', not_equals: 'not_equals',
  contains: 'contains', not_contains: 'not_contains', notContains: 'not_contains',
  greater: 'greater_than', gt: 'greater_than', greater_than: 'greater_than',
  less: 'less_than', lt: 'less_than', less_than: 'less_than',
  empty: 'is_empty', isEmpty: 'is_empty', is_empty: 'is_empty',
  not_empty: 'is_not_empty', notEmpty: 'is_not_empty', is_not_empty: 'is_not_empty',
};

function mapJudgeOperator(type: unknown, node: FlowNode10, warnings: string[]): string {
  const raw = String(type ?? 'equal');
  const op = JUDGE_OPERATOR_MAP[raw];
  if (!op) {
    warnings.push(`判断节点 ${node.code} 的条件运算符「${raw}」未识别，已按 equals 处理（请人工复核）`);
    return 'equals';
  }
  return op;
}

/** 按 2.0 的分支顺序整理 1.0 分支：普通分支在前、默认分支最后（2.0 默认分支 rules=[] 且排最后） */
export function normalizeJudgeBranches(node: FlowNode10, warnings: string[] = []): NormalizedJudgeBranch[] {
  const list: any[] = node.properties?.option?.ifBranchList ?? [];
  const mapped: NormalizedJudgeBranch[] = list.map((b: any) => {
    const groups: any[] = Array.isArray(b?.orBranchList) ? b.orBranchList : [];
    const isDefault = String(b?.key ?? '') === 'IF_DEFAULT' || groups.length === 0;
    const rules: JudgeRule10[] = [];
    for (const g of groups) {
      for (const r of (Array.isArray(g?.andBranchList) ? g.andBranchList : [])) rules.push(r);
    }
    let logic: 'and' | 'or' = 'and';
    if (groups.length > 1) {
      logic = 'or';
      warnings.push(`判断节点 ${node.code} 的分支「${b?.name ?? b?.key ?? ''}」包含多个 AND 条件组，2.0 仅支持单一逻辑，已按 OR 展平（请人工复核）`);
    }
    return {
      key: String(b?.key ?? ''),
      name: String(b?.name ?? b?.key ?? ''),
      rules: isDefault ? [] : rules,
      logic,
      isDefault,
    };
  });
  return [...mapped.filter(b => !b.isDefault), ...mapped.filter(b => b.isDefault)];
}

/** 出边 sourceHandle 的分支顺序（与 normalizeJudgeBranches 一致） */
export function conditionBranchOrder(node: FlowNode10): string[] {
  const option = node.properties?.option ?? {};
  if (Array.isArray(option.ifBranchList) && option.ifBranchList.length) {
    return normalizeJudgeBranches(node).map(b => b.key);
  }
  const conds = option.conditions ?? option.judgeList ?? option.branches;
  return Array.isArray(conds) ? conds.map((c: any, i: number) => String(c?.key ?? c?.label ?? c?.id ?? i)) : [];
}

export const mappers: Record<string, NodeMapper> = {
  StartNode: (node) => ({ inputs: baseInputs(node) }),

  EndNode: (node, ctx) => ({ outputs: baseOutputs(node, ctx) }),

  ApiNode: (node, ctx, warnings) => {
    const option = node.properties?.option ?? {};
    const key = ctx.depKey('api');
    const bodyRaw = option.paramJson ?? option.body ?? '{}';
    const body = ctx.rewriteDeep(parseMaybeJson(bodyRaw));
    const data: Record<string, any> = {
      apiType: 'system',
      apiId: key ? ctx.depMark('api', key) : null,
      apiName: ctx.depName ?? node.properties?.nodeBase?.title ?? node.code,
      body,
      pathOverride: '',
    };
    if (!key) {
      warnings.push(`节点 ${node.code} 未提取到 API 定义，apiId 置空（占位）`);
      data.apiId = null;
    }
    if (option.pathOverride !== undefined) data.pathOverride = option.pathOverride;
    return data;
  },

  ModelNode: (node, ctx, warnings) => {
    const option = node.properties?.option ?? {};
    const key = ctx.depKey('llm');
    const data: Record<string, any> = {
      model: key ? ctx.depMark('llm', key) : null,
      messages: [],
    };
    if (Array.isArray(option.messages)) {
      data.messages = option.messages.map((m: any) => ({ role: m.role ?? 'system', content: ctx.rewrite(String(m.content ?? '')) }));
    } else {
      data.messages = [{ role: 'system', content: ctx.rewrite(String(option.prompt ?? '')) }];
    }
    if (option.params && typeof option.params === 'object') {
      const vals = buildModelParamValues(option.params as Record<string, unknown>, ctx.llmParamDefs, node, warnings);
      if (Object.keys(vals).length > 0) data.modelParamValues = vals;
    }
    if (!key) warnings.push(`节点 ${node.code} 未提取到大模型配置，model 置空（占位）`);
    return data;
  },

  ScriptNode: (node, ctx, warnings) => {
    const option = node.properties?.option ?? {};
    const raw = String(option.scriptContent ?? '');
    const normalized = tryNormalizeScript(raw);
    if (!normalized) {
      warnings.push(`脚本 ${node.code} 无法解析函数签名，已整体包裹为 main({})`);
    }
    const params = normalized?.params ?? [];
    const scriptBody = normalized?.script ?? `function main({}){${raw}}`;
    // 2.0 输出契约：main 必须 return 对象，且包含 outputParams 中的 response
    const wrapped = ensureObjectReturn(ctx.rewrite(scriptBody), 'response');
    if (wrapped.returns === 0) {
      warnings.push(`脚本 ${node.code} 未找到 return，未能自动补全 response（请人工核对）`);
    } else if (wrapped.wrapped > 0) {
      warnings.push(`脚本 ${node.code} 的 return 已按 2.0 输出契约包装为 { response: ... }（${wrapped.wrapped} 处）`);
    }
    const script = wrapped.script;

    // 入参接线：优先使用引擎预计算的 paramWiring（inputParams/显式边/数据依赖边）
    let inputParams: Array<{ name: string; value: string }>;
    if (ctx.paramWiring && ctx.paramWiring.length > 0) {
      inputParams = ctx.paramWiring.map(w => ({ name: w.name, value: w.value }));
    } else if (ctx.paramWiring && ctx.paramWiring.length === 0 && params.length > 0) {
      // 引擎明确接出空数组（无 inputParams 且无上游来源）→ 保留参数名、值置空
      inputParams = params.map(p => ({ name: p, value: '' }));
    } else {
      const sources: string[] = [];
      for (const e of ctx.incoming) if (!sources.includes(e.sourceNodeId)) sources.push(e.sourceNodeId);
      inputParams = params.map((p, i) => {
        const srcId = sources[i];
        if (!srcId) {
          warnings.push(`脚本 ${node.code} 参数 ${p} 未找到上游来源，value 置空`);
          return { name: p, value: '' };
        }
        const expr = ctx.sourceOutputExpr(srcId);
        if (!expr) {
          warnings.push(`脚本 ${node.code} 参数 ${p} 的上游节点 ${srcId} 输出未知`);
          return { name: p, value: '' };
        }
        return { name: p, value: expr };
      });
    }
    if (params.length === 0 && ctx.incoming.length > 0) {
      warnings.push(`脚本 ${node.code} 无显式参数，上游 ${ctx.incoming.length} 个来源未接线（请人工核对）`);
    }
    return {
      inputParams,
      outputParams: [{ name: 'response', type: 'string' }],
      script,
    };
  },

  SubProcessNode: (node, ctx, warnings) => {
    const option = node.properties?.option ?? {};
    const key = ctx.depKey('subflow');
    // 真实 1.0：{field(参数键), name(中文标签), from, type, value}；field 优先于 name
    const inputParams = (option.inputParams ?? []).map((p: any) => ({
      name: p.field ?? p.name ?? 'input',
      type: p.type ?? 'string',
      value: ctx.rewrite(String(p.value ?? '')),
    }));
    if (!key) warnings.push(`节点 ${node.code} 子流程定义缺失，workflowId 置空（占位）`);
    return {
      workflowId: key ? ctx.depMark('subflow', key) : null,
      workflowName: option.subProcessName ?? ctx.depName ?? node.properties?.nodeBase?.title ?? '',
      trackLatest: true,
      inputParams,
      outputVars: [{ name: 'result', type: 'string' }],
    };
  },

  loop: (node, ctx, warnings) => {
    const option = node.properties?.option ?? {};
    const key = ctx.depKey('loopbody');
    // 列表来源：loopVariable.value（真实 {value,key} 结构）→ loopList（旧）→ 上游边 → 告警
    const { value: lvValue } = parseLoopVariable(option);
    let arrayVariableName = lvValue ? ctx.rewrite(lvValue) : '';
    if (!arrayVariableName && option.loopList) arrayVariableName = ctx.rewrite(String(option.loopList));
    if (!arrayVariableName) {
      const firstIn = ctx.incoming[0];
      if (firstIn) arrayVariableName = ctx.sourceOutputExpr(firstIn.sourceNodeId) ?? '';
    }
    if (!arrayVariableName) {
      arrayVariableName = '${loop.source}';
      warnings.push(`循环 ${node.code} 无法确定列表来源（arrayVariableName），请人工确认`);
    }
    // 入参接线：passName ← ${自身.loop.item}；其他 bizVars ← ${start.xxx}
    const passName = ctx.loopBody?.passName ?? 'item';
    const passParams = ctx.loopBody?.passParams?.length ? ctx.loopBody.passParams : [passName];
    const inputParams = passParams.map(p => ({
      name: p,
      type: 'string',
      value: p === passName ? `\${${ctx.selfTargetId}.loop.item}` : (ctx.startId ? `\${${ctx.startId}.${p}}` : ''),
    }));
    if (!key) warnings.push(`循环 ${node.code} 未生成循环体子流程依赖`);
    return {
      loopType: 'data',
      count: 1,
      arrayVariableName,
      workflowId: key ? ctx.depMark('loopbody', key) : null,
      versionId: key ? ctx.depVersionMark('loopbody', key) : null,
      versionNumber: 1,
      workflowName: ctx.depName ?? `${node.properties?.nodeBase?.title ?? node.code}循环体`,
      trackLatest: true,
      inputParams,
      outputVars: [{ name: 'result', type: 'array' }],
    };
  },

  // 2.0 没有网关节点：graphRules 已按入/出度改为 parallel / aggregate
  parallel: (node, ctx) => {
    const option = node.properties?.option ?? {};
    const branches = Array.isArray(option.branches) && option.branches.length > 0
      ? option.branches.map((b: any) => ({ name: String(b?.name ?? '分支') }))
      : Array.from({ length: Math.max(1, ctx.outgoing.length) }, (_, i) => ({ name: `分支${i + 1}` }));
    return { branches };
  },

  aggregate: (node) => {
    const option = node.properties?.option ?? {};
    return { strategy: option.strategy === 'any' ? 'any' : 'all' };
  },

  GatewayNode: () => ({}),

  JudgeNode: (node, ctx, warnings) => {
    // 1.0 真实导出使用 ifBranchList（key/name/orBranchList.andBranchList），2.0 使用 conditions[]，
    // 且分支序号与出边 sourceHandle(source-0/1/...) 一一对应。默认分支固定放最后（rules=[]）。
    const option = node.properties?.option ?? {};
    if (Array.isArray(option.ifBranchList) && option.ifBranchList.length) {
      const branches = normalizeJudgeBranches(node, warnings);
      return {
        conditions: branches.map(b => ({
          rules: b.rules.map(r => ({
            variable: ctx.rewrite(String(r.inputVar ?? '')),
            operator: mapJudgeOperator(r.judgeType, node, warnings),
            value: ctx.rewrite(String(r.outputVar ?? '')),
          })),
          logic: b.logic,
        })),
      };
    }
    // 兼容旧导出/样例中的 conditions/judgeList 结构（原样透传并提示复核）
    const conds = option.conditions ?? option.judgeList ?? option.branches ?? [];
    if (Array.isArray(conds) && conds.length) {
      warnings.push(`判断节点 ${node.code} 使用旧版 conditions 结构，已原样透传，请在 2.0 画布确认分支条件`);
    }
    return { conditions: ctx.rewriteDeep(conds) };
  },

  KnowledgeNode: (node, ctx, warnings) => {
    warnings.push(`节点 ${node.code} KnowledgeNode 的 2.0 data 字段待确认，已原样透传 option`);
    const option = node.properties?.option ?? {};
    return { config: ctx.rewriteDeep(option) };
  },

  PluginNode: (node, ctx, warnings) => {
    warnings.push(`节点 ${node.code} PluginNode→toolset 的 2.0 data 字段待确认，已原样透传 option`);
    const option = node.properties?.option ?? {};
    return { config: ctx.rewriteDeep(option) };
  },

  unknown: (node, ctx, warnings) => {
    warnings.push(`未知节点类型 ${node.type}（${node.code}），无法映射，已透传原始 option`);
    const option = node.properties?.option ?? {};
    return { _1x0_type: node.type, config: ctx.rewriteDeep(option) };
  },
};

/** 脚本参数映射：显式边优先（engine 在调用 mapper 前把数据依赖边并入 incoming） */
export function scriptParamSources(node: FlowNode10, incoming: FlowEdge10[]): { params: string[]; sources: string[] } {
  const option = node.properties?.option ?? {};
  const raw = String(option.scriptContent ?? '');
  const parsed = toMainFunction(raw);
  const params = parsed?.params ?? [];
  const sources: string[] = [];
  for (const e of incoming) if (!sources.includes(e.sourceNodeId)) sources.push(e.sourceNodeId);
  return { params, sources };
}
