// ============================================================
// AgentFlow 构建 · 平台既有工作流迭代
//  - 把 2.0 已发布工作流的 DSL 还原为结构化需求（用于对话修改后重新生成）
//  - 命中场景蓝图时，以场景的确定性需求为准（脚本/长提示词/法律条文不丢）
//  - 仅做纯数据转换，平台读写由 routes.ts + api20.ts 完成
// ============================================================
import { detectScenario, scenarioRequirementPatch } from './buildScenarios';
import type { BuildRequirement, ReqField, ReqStep, ReqInteraction, ReqOutput } from './types';

export interface PlatformWorkflowLike {
  id: string;
  name?: string;
  workflowCode?: string;
  code?: string;
  description?: string;
  category?: number | string;
  folderId?: string | null;
  visibility?: number | string;
  tags?: unknown;
  folderPath?: string;
  publishedVersion?: number | string | null;
}

export function appTypeOfCategory(category: number | string | null | undefined): BuildRequirement['appType'] {
  const n = Number(category);
  if (n === 1) return 'workflow';
  if (n === 3) return 'subagent';
  return 'chatbot';
}

export function categoryOfAppType(appType: string | null | undefined): number {
  if (appType === 'workflow') return 1;
  if (appType === 'subagent') return 3;
  return 2;
}

const STEP_KIND_BY_TYPE: Record<string, string> = {
  llm: 'analyze', condition: 'judge', human: 'manual', script: 'script', api: 'api',
  loop: 'loop', sub_workflow: 'subflow', parallel: 'parallel', aggregate: 'aggregate',
  intent: 'intent', react: 'react', webhook: 'webhook', cron: 'cron',
  // 平台已有但构建模板没有独立步骤类型：按分析节点处理
  knowledge: 'analyze', toolset: 'analyze',
};

const TERMINAL_TYPES = new Set(['start', 'end', 'reply', 'doc_render']);

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map(x => String(x)).filter(Boolean) : [];
}

/** 提示词文本（用于场景识别；截断，避免超大上下文） */
function promptTextOf(nodes: any[]): string {
  const bits: string[] = [];
  for (const n of nodes.slice(0, 80)) {
    const msgs = Array.isArray(n?.data?.messages) ? n.data.messages : [];
    for (const m of msgs) {
      const c = typeof m?.content === 'string' ? m.content : '';
      if (c) bits.push(c);
    }
    if (bits.join('').length > 12000) break;
  }
  return bits.join('\n').slice(0, 12000);
}

/** 按连线顺序遍历节点（分支按 sourceHandle 顺序展开；环/多入边做 visited 去重） */
function orderedNodes(dsl: any): any[] {
  const nodes: any[] = Array.isArray(dsl?.nodes) ? dsl.nodes : [];
  const edges: any[] = Array.isArray(dsl?.edges) ? dsl.edges : [];
  const byId = new Map<string, any>(nodes.map(n => [String(n?.id ?? ''), n]));
  const outgoing = new Map<string, any[]>();
  for (const e of edges) {
    const s = String(e?.source ?? '');
    const arr = outgoing.get(s) ?? [];
    arr.push(e);
    outgoing.set(s, arr);
  }
  for (const arr of outgoing.values()) {
    arr.sort((a, b) => String(a?.sourceHandle ?? '').localeCompare(String(b?.sourceHandle ?? '')));
  }
  const incoming = new Set(edges.map(e => String(e?.target ?? '')));
  const entry = nodes.find(n => ['start', 'webhook', 'cron'].includes(String(n?.type ?? '')))
    ?? nodes.find(n => !incoming.has(String(n?.id ?? '')))
    ?? nodes[0];
  const out: any[] = [];
  const visited = new Set<string>();
  const walk = (id: string) => {
    if (!id || visited.has(id)) return;
    visited.add(id);
    const n = byId.get(id);
    if (n) out.push(n);
    for (const e of outgoing.get(id) ?? []) walk(String(e?.target ?? ''));
  };
  if (entry) walk(String(entry.id));
  // 未连通的节点追加在末尾（保留平台草稿中的孤立节点，便于用户看到）
  for (const n of nodes) walk(String(n?.id ?? ''));
  return out;
}

function nodeTitle(n: any): string {
  return String(n?.name ?? n?.title ?? n?.id ?? '未命名节点');
}

function formFieldsOf(n: any): ReqInteraction['fields'] {
  const items: any[] = Array.isArray(n?.data?.formItems) ? n.data.formItems : [];
  const fields = items.map((f: any) => {
    const options = Array.isArray(f?.staticOptions)
      ? f.staticOptions.map((o: any) => ({ label: String(o?.label ?? o?.value ?? ''), value: String(o?.value ?? o?.label ?? '') }))
      : Array.isArray(f?.options)
        ? f.options.map((o: any) => ({ label: String(o?.label ?? o?.value ?? ''), value: String(o?.value ?? o?.label ?? '') }))
        : undefined;
    return {
      label: String(f?.label ?? f?.code ?? '确认'),
      code: String(f?.code ?? 'confirm'),
      type: String(f?.type ?? 'TEXT_INPUT'),
      required: !!f?.required,
      ...(options && options.length ? { options } : {}),
    };
  });
  return fields.length ? fields : [{ label: '确认', code: 'confirm', type: 'SELECT', required: true, options: [{ label: '确认', value: 'confirm' }] }];
}

/**
 * 平台 DSL → 结构化需求。
 * 说明：普通工作流按节点顺序还原为线性步骤，重新生成会丢失原有分支与自定义提示词；
 * 命中场景蓝图的（脱敏/起诉书/讯问提纲）则以场景确定性需求为准，重新生成可完整还原。
 */
export function requirementFromPlatform(input: {
  name: string;
  code: string;
  description: string;
  appType: BuildRequirement['appType'];
  category: number;
  folderId: string | null;
  visibility: number;
  tags: string[];
  dsl: any;
}): { requirement: BuildRequirement; scenario: string | null; nodeCount: number; edgeCount: number } {
  const dsl = input.dsl ?? {};
  const nodes = Array.isArray(dsl?.nodes) ? dsl.nodes : [];
  const edges = Array.isArray(dsl?.edges) ? dsl.edges : [];
  const ordered = orderedNodes(dsl);

  const start = ordered.find(n => n?.type === 'start') ?? nodes.find((n: any) => n?.type === 'start');
  const rawInputs: any[] = Array.isArray(start?.data?.inputs) ? start.data.inputs : [];
  const inputs: ReqField[] = rawInputs.length
    ? rawInputs.map((i: any) => ({
      name: String(i?.name ?? 'query'),
      type: String(i?.type ?? 'string'),
      required: !!i?.required,
      description: String(i?.description ?? ''),
    }))
    : [{ name: 'query', type: 'string', required: true, description: '文本输入' }];

  const steps: ReqStep[] = [];
  const interactions: ReqInteraction[] = [];
  for (const n of ordered) {
    const type = String(n?.type ?? '');
    if (TERMINAL_TYPES.has(type)) continue;
    const kind = STEP_KIND_BY_TYPE[type];
    if (!kind) continue;
    const title = nodeTitle(n);
    steps.push({ id: `p${steps.length + 1}`, title, kind, detail: title });
    if (type === 'human') {
      interactions.push({ title, fields: formFieldsOf(n) });
    }
  }

  const outputs: ReqOutput[] = [];
  const end = nodes.find((n: any) => n?.type === 'end');
  if (end) {
    for (const o of Array.isArray(end?.data?.outputs) ? end.data.outputs : []) {
      if (o?.name) outputs.push({ name: String(o.name), description: String(o.description ?? '') });
    }
  }
  if (nodes.some((n: any) => n?.type === 'doc_render')) {
    outputs.push({ name: 'file', description: '渲染文书文件' });
  }
  if (!outputs.length) outputs.push({ name: 'result', description: '流程输出' });

  let requirement: BuildRequirement = {
    appType: input.appType,
    category: input.category,
    name: input.name,
    code: input.code,
    description: input.description,
    folderId: input.folderId,
    visibility: input.visibility,
    tags: input.tags,
    model: null,
    modelName: null,
    inputs,
    steps,
    interactions,
    outputs,
    capabilities: [...new Set(ordered.map(n => String(n?.type ?? '')).filter(Boolean))],
  };

  // 场景识别：名称/描述 + LLM 提示词，命中后使用经过现场验证的确定性需求
  const text = [
    input.name, input.description,
    ...ordered.slice(0, 40).map(nodeTitle),
    promptTextOf(nodes),
  ].join('\n');
  const scenario = detectScenario(text);
  if (scenario) {
    requirement = {
      ...requirement,
      ...scenarioRequirementPatch(scenario),
      // 元信息以平台工作流为准
      appType: input.appType,
      category: input.category,
      name: input.name,
      code: input.code,
      description: input.description,
      folderId: input.folderId,
      visibility: input.visibility,
      tags: input.tags,
    };
  }

  return { requirement, scenario, nodeCount: nodes.length, edgeCount: edges.length };
}

/** 平台工作流列表项规整（兼容不同字段名） */
export function normalizePlatformWorkflow(w: any): PlatformWorkflowLike & { tagIds: string[]; tagNames: string[] } {
  const tags = Array.isArray(w?.tags) ? w.tags : [];
  return {
    id: String(w?.id ?? w?.workflowId ?? ''),
    name: String(w?.name ?? ''),
    workflowCode: String(w?.workflowCode ?? w?.code ?? ''),
    code: String(w?.workflowCode ?? w?.code ?? ''),
    description: String(w?.description ?? ''),
    category: Number(w?.category ?? 2),
    folderId: w?.folderId == null ? null : String(w.folderId),
    visibility: Number(w?.visibility ?? 1),
    tags: w?.tags,
    folderPath: String(w?.folderPath ?? ''),
    publishedVersion: w?.publishedVersion ?? null,
    tagIds: tags.map((t: any) => String(t?.id ?? '')).filter(Boolean),
    tagNames: tags.map((t: any) => String(t?.name ?? '')).filter(Boolean),
  };
}

/** 仅用于测试/调试：暴露步骤顺序函数 */
export function __orderedNodesForTest(dsl: any): any[] {
  return orderedNodes(dsl);
}

export { asStringArray };
