// ============================================================
// AgentFlow 构建模块核心引擎（三步流水线：定义需求 → 审图发布 → 验证交付）
//  - 本地规则需求解析（AI 解析二期接入现场大模型）
//  - 需求 → IR 节点图 → DSL 构建（自动生成图为「引擎可运行」形态）
//  - 14 项坑清单静态校验（错误阻断发布 / 提醒可放行）
//  - DSL 文件导出/导入（问题修正、异网迁移）
// 纯函数模块（无 IO，可单测）；发布/验证等 IO 在 buildExecutor.ts
// 设计依据：《AgentFlow 构建方法总结》（现场实测）
// ============================================================
import { CONTRACTS } from './constants';
import { bus } from './pipeline/events';
import { buildScenarioIr, detectScenario, matchScenarioByDsl, scenarioName, scenarioRequirementPatch } from './buildScenarios';
import { buildByFragments } from './buildGraph/applier';
import { pickFallback } from './buildGraph/fallbacks';
import type { BuildRequirement, BuildCheck, BuildVerifyRecord, BuildPlan, BuildPlanOp, ReqField, ReqStep } from './types';

export interface Dsl { nodes: any[]; edges: any[]; globalVariables: any[]; metadata: { name: string } }

export const APP_TYPE_LABEL: Record<string, string> = { workflow: 'WorkFlow', chatbot: 'Chatbot', subagent: 'SubAgent' };
export const STEP_KINDS: Array<{ value: string; label: string }> = [
  { value: 'analyze', label: '大模型分析（llm）' },
  { value: 'judge', label: '条件判断（condition）' },
  { value: 'manual', label: '人工确认（human）' },
  { value: 'script', label: '脚本处理（script）' },
  { value: 'api', label: '调用接口（api）' },
  { value: 'loop', label: '循环/子流程（loop）' },
  { value: 'subflow', label: '子流程调用（sub_workflow）' },
  { value: 'parallel', label: '并行分支（parallel）' },
  { value: 'aggregate', label: '聚合（aggregate）' },
  { value: 'intent', label: '意图分类（intent）' },
  { value: 'react', label: 'ReAct 推理（react）' },
  { value: 'webhook', label: 'Webhook 触发（webhook）' },
  { value: 'cron', label: '定时触发（cron）' },
  { value: 'reply', label: '回复输出（reply）' },
  { value: 'render', label: '文书渲染（doc_render）' },
];

/** 需求模板：选模板即带入结构化表单骨架（FDE 工程师常用场景） */
export const REQUIREMENT_TEMPLATES: Array<{ id: string; name: string; appType: BuildRequirement['appType']; code: string; description: string; nl: string }> = [
  {
    id: 'wenshu-review', name: '文书智能审查', appType: 'chatbot', code: 'wenshu_review',
    description: '用户上传文书，按规则清单逐项审查，输出问题清单与审查结论',
    nl: '做一个文书智能审查助手：用户上传文书文件，系统按审查规则逐项检查，发现问题列出问题清单和依据，最后输出审查结论；需要人工确认审查范围。',
  },
  {
    id: 'tm-desense', name: '材料脱敏', appType: 'chatbot', code: 'material_desense',
    description: '对上传材料做两级脱敏（标准/严格），输出脱敏结果小结与文件',
    nl: '做一个材料脱敏助手：用户上传材料，先人工选择脱敏强度和需保留词，系统执行脱敏，最后输出脱敏小结和结果文件。',
  },
  {
    id: 'gw-write', name: '公文撰写', appType: 'chatbot', code: 'gongwen_write',
    description: '根据要素生成公文（红头/普通双版式），渲染成 Word 文书',
    nl: '做一个公文撰写助手：用户描述公文要素（标题、主送、正文要点），系统生成红头和普通两个版式的公文，并渲染成 Word 文书供下载。',
  },
  {
    id: 'data-extract', name: '数据抽取（工作流）', appType: 'workflow', code: 'data_extract',
    description: '从案件数据中抽取结构化字段，供外部系统按接口取用',
    nl: '做一个数据抽取工作流：输入案件编号，调用案件服务接口取材料，用大模型抽取关键字段，输出结构化结果。',
  },
];

/** 空需求骨架（新建构建任务默认） */
export function emptyRequirement(): BuildRequirement {
  return {
    appType: 'chatbot', name: '', code: '', description: '',
    category: 2, folderId: null, visibility: 1, tags: [],
    model: null, modelName: null,
    inputs: [{ name: 'query', type: 'string', required: true, description: '文本输入' }],
    steps: [], interactions: [], outputs: [],
  };
}

/** 从模板构建需求骨架（保留用户可改） */
export function requirementFromTemplate(id: string, name: string): BuildRequirement {
  const t = REQUIREMENT_TEMPLATES.find(x => x.id === id);
  const req = emptyRequirement();
  if (t) {
    req.appType = t.appType;
    req.category = t.appType === 'workflow' ? 1 : 2;
    req.name = name || t.name;
    req.code = t.code;
    req.description = t.description;
    // 「材料脱敏」模板使用现场验收过的完整场景蓝图（含 OCR/条件/人工/规则/LLM/渲染）
    if (t.id === 'tm-desense') Object.assign(req, scenarioRequirementPatch());
  } else {
    req.name = name;
  }
  return req;
}

/** 本地规则解析自然语言（启发式；结构化表单才是权威，界面会提示核对） */
export function parseRequirementLocal(nl: string, base: BuildRequirement): BuildRequirement {
  const req: BuildRequirement = structuredClone(base);
  // 防御不完整的需求对象（表单可能只提交了部分字段）
  req.inputs = req.inputs ?? [];
  req.steps = req.steps ?? [];
  req.interactions = req.interactions ?? [];
  req.outputs = req.outputs ?? [];
  const text = String(nl ?? '').trim();
  if (!text) return req;
  if (!req.name) {
    const m = text.match(/(?:做一个|建一个|搭建|创建)([^，。；,;]+?)(?:助手|系统|流程|机器人|工作流)/);
    if (m) req.name = m[1].trim();
  }
  // 应用类型推断
  if (/工作流|接口输出|被调用|子代理/.test(text) && !/对话|聊天/.test(text)) {
    req.appType = 'workflow'; req.category = 1;
  }
  // 输入字段
  if (/案件编号|案号/.test(text)) ensureInput(req, 'caseId', 'string', true, '案件ID');
  if (/上传|附件|文件|文书/.test(text)) ensureInput(req, 'fileIds', 'array', false, '附件ID列表');
  // 业务步骤（按连接词/标点拆分，每个分句生成一步）
  const clauses = text.split(/[，。；;]|然后|接着|之后|最后|再/).map(s => s.trim()).filter(s => s.length >= 4);
  const kinds: Array<[RegExp, ReqStep['kind']]> = [
    [/人工|确认|选择|勾选/, 'manual'],
    [/webhook|回调|HTTP\s*触发/i, 'webhook'],
    [/定时|周期|每天|每小时|每分钟|Cron/, 'cron'],
    [/判断|是否|如果|条件/, 'judge'],
    [/并行|并发|同时/, 'parallel'],
    [/循环|遍历|逐个|每条/, 'loop'],
    [/聚合|汇合|汇总|合并分支/, 'aggregate'],
    [/子流程|OCR|子代理/, 'subflow'],
    [/意图|分类路由/, 'intent'],
    [/ReAct|自主推理|工具调用/i, 'react'],
    [/调用.*接口|调用.*服务/, 'api'],
    [/脱敏|合并|计算|格式|处理|转换/, 'script'],
    [/渲染|Word|文书生成|公文生成/, 'render'],
    [/回复|输出结论|输出小结|结论|清单/, 'reply'],
    [/分析|抽取|提取|审查|评查|撰写|生成|识别/, 'analyze'],
  ];
  const newSteps: ReqStep[] = [];
  clauses.forEach((c, i) => {
    const kind = kinds.find(([re]) => re.test(c))?.[1] ?? 'analyze';
    newSteps.push({ id: `s${i + 1}`, title: c.slice(0, 24), kind, detail: c });
  });
  if (newSteps.length) req.steps = newSteps;
  // 输出物
  if (/Word|文书|报告/.test(text) && req.appType === 'chatbot' && !req.outputs.some(o => o.name === 'file')) {
    req.outputs.push({ name: 'file', description: '渲染文书文件' });
  }
  // 场景蓝图命中：以场景的结构化步骤/交互为准（长脚本与法律条文由场景编译器固化）
  const scenarioId = detectScenario(text);
  if (scenarioId) Object.assign(req, scenarioRequirementPatch(scenarioId));
  return req;
}

function ensureInput(req: BuildRequirement, name: string, type: string, required: boolean, description: string) {
  if (!req.inputs.some(i => i.name === name)) req.inputs.push({ name, type, required, description });
}

// ============ IR 节点图生成 ============
// 自动生成的图保证「引擎可运行」：
//  - 线性链顺序连接；human 出边带 source-0
//  - condition 走分支：IF(source-0) 接后一节点，ELSE(source-1) 接独立收尾克隆（避免多入边）
//  - 收尾按应用类型：Chatbot → reply（+可选 doc_render）；WorkFlow/SubAgent → end
const NODE_W = 200, GAP_X = 250;

export function generateIr(req: BuildRequirement): { nodes: any[]; edges: any[] } {
  // 场景蓝图优先：命中后直接产出经过现场验收的完整节点图（可运行、非示意线性图）
  const scenarioIr = buildScenarioIr(req);
  if (scenarioIr) return scenarioIr;

  // 片段库（第三层）：需求命中已验证骨架时，用「片段组合」确定性拼装
  // 顺序：场景蓝图 → 片段骨架 → 通用线性编译器
  const fallbackSeq = pickFallback([req.name, req.description, ...(req.steps ?? []).map(s => s.title)].filter(Boolean).join(' '));
  if (fallbackSeq) {
    const built = buildByFragments(fallbackSeq.steps);
    if (built.ok && built.graph.nodes.length) return { nodes: built.graph.nodes, edges: built.graph.edges };
  }

  const nodes: any[] = [];
  let x = 40;
  const addNode = (id: string, type: string, name: string, data: any) => {
    nodes.push({ id, type, name, position: { x, y: 40 }, data });
    x += GAP_X;
  };
  void NODE_W;

  // start（触发器步骤存在时不生成：webhook/cron 替代开始节点作为入口，与真实帮助文档一致）
  const hasTriggerEntry = (req.appType === 'workflow' || req.appType === 'subagent')
    && (req.steps ?? []).some(s => TRIGGER_KINDS.includes(s.kind));
  if (!hasTriggerEntry) {
    const startInputs = (req.inputs?.length ? req.inputs : [{ name: 'query', type: 'string', required: true, description: '文本输入' }])
      .map((i: ReqField) => ({ name: i.name, type: i.type, required: !!i.required, description: i.description ?? '' }));
    addNode('start', 'start', '开始', { inputs: startInputs });
  }

  // 业务步骤 → 节点
  for (const step of req.steps ?? []) {
    const id = `node-${step.id}`;
    addNode(id, stepType(step.kind), step.title, stepData(step, req, refOf(nodes[nodes.length - 1], nodes)));
  }

  // 交互点（需求里声明、步骤中未体现的人工确认，补在链尾）
  for (const it of req.interactions ?? []) {
    if ((req.steps ?? []).some(s => s.kind === 'manual' && s.title === it.title)) continue;
    const id = 'human-' + String(it.title || 'confirm').replace(/[^A-Za-z0-9_-]/g, '-');
    addNode(id, 'human', it.title || '人工确认', {
      formItems: it.fields.map(f => ({
        label: f.label, code: f.code, type: f.type, required: !!f.required,
        staticOptions: f.options?.length ? f.options : undefined,
      })),
      actions: [{ label: '确认', value: 'confirm', variant: 'primary' }],
    });
  }

  // 收尾节点
  const hasRender = req.appType === 'chatbot' && (req.outputs ?? []).some(o => /文件|文书|docx|Word/i.test(o.name + (o.description ?? '')));
  let termId = '';
  let termType = '';
  const lastRef = refOf(nodes[nodes.length - 1], nodes);
  if (req.appType === 'chatbot') {
    if (hasRender) addNode('render-1', 'doc_render', '文书渲染', {
      renderMode: 'variable_mapping', templateId: '', outputFileName: '输出文书',
      fieldMappings: {},
    });
    termType = 'reply';
    termId = 'reply-1';
    addNode(termId, 'reply', '回复输出', { content: replyContent(req, lastRef) });
  } else {
    termType = 'end';
    termId = 'end';
    addNode(termId, 'end', '结束', {
      outputs: (req.outputs ?? []).map(o => ({
        name: o.name, type: 'string',
        value: lastRef ?? '（流程结束）', description: o.description ?? '',
      })),
    });
  }

  // ---- 边：线性链 + human 句柄 ----
  const edges: any[] = [];
  const link = (from: string, to: string, sourceHandle: string | null) => {
    edges.push({ id: `e-${from}-${to}-${edges.length}`, source: from, target: to, sourceHandle, targetHandle: null });
  };
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i], b = nodes[i + 1];
    if (a.type === 'condition') continue; // 分支边单独处理
    link(a.id, b.id, (a.type === 'human' || a.type === 'parallel') ? 'source-0' : null);
  }

  // ---- condition 分支：IF → 后一节点；ELSE → 独立收尾克隆 ----
  for (let i = 0; i < nodes.length; i++) {
    const c = nodes[i];
    if (c.type !== 'condition') continue;
    const next = nodes[i + 1];
    if (next) link(c.id, next.id, 'source-0');
    const term = nodes.find(n => n.id === termId)!;
    const elseId = `${termId}-else-${c.id}`;
    const elseData = JSON.parse(JSON.stringify(term.data));
    if (termType === 'reply') {
      elseData.content = '条件不满足：流程在此分支结束。';
    } else {
      elseData.outputs = (elseData.outputs ?? []).map((o: any) => ({ ...o, value: '（条件不满足分支）' }));
    }
    nodes.push({
      id: elseId, type: termType, name: `${term.name}（不满足分支）`,
      position: { x: 40, y: 260 + nodes.length * 24 }, data: elseData,
    });
    link(c.id, elseId, 'source-1');
  }

  return { nodes, edges };
}

function stepType(kind: string): string {
  switch (kind) {
    case 'judge': return 'condition';
    case 'manual': return 'human';
    case 'script': return 'script';
    case 'api': return 'api';
    case 'loop': return 'loop';
    case 'subflow': return 'sub_workflow';
    case 'parallel': return 'parallel';
    case 'aggregate': return 'aggregate';
    case 'intent': return 'intent';
    case 'react': return 'react';
    case 'webhook': return 'webhook';
    case 'cron': return 'cron';
    case 'reply': return 'reply';
    case 'render': return 'doc_render';
    default: return 'llm';
  }
}

/** 触发器步骤（webhook/cron 为入口节点，替代 start；真实 2.0 面板仅 WorkFlow 提供） */
const TRIGGER_KINDS = ['webhook', 'cron'];

/** 节点可引用的输出字段名；condition/doc_render 无稳定输出字段返回 null（执行器仿真同用） */
export function firstOut(node: any): string | null {
  const t = node?.type;
  if (!node || t === 'condition' || t === 'doc_render') return null;
  if (t === 'start') return node.data?.inputs?.[0]?.name ?? 'query';
  if (t === 'webhook' || t === 'cron') return node.data?.inputParams?.[0]?.name ?? null;
  if (t === 'human') return node.data?.formItems?.[0]?.code ?? null;
  return CONTRACTS.outputs[t] ?? node.data?.outputParams?.[0]?.name ?? null;
}

/** 从链尾向前找最近可引用节点，返回 ${nodeId.field}；找不到返回 null */
function refOf(_last: any, nodes: any[]): string | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const f = firstOut(nodes[i]);
    if (f) return `\${${nodes[i].id}.${f}}`;
  }
  return null;
}

function replyContent(req: BuildRequirement, lastRef: string | null): string {
  const heads = (req.outputs ?? []).map(o => `## ${o.name}\n`).join('');
  if (lastRef) return heads + lastRef;
  return heads || '流程已完成。';
}

function stepData(step: ReqStep, req: BuildRequirement, prevRef: string | null): any {
  const detail = step.detail ?? step.title;
  switch (step.kind) {
    case 'judge':
      return {
        conditions: [
          { rules: [{ variable: prevRef ?? '${start.query}', operator: 'equals', value: '1' }], logic: 'and' },
          { rules: [], logic: 'and' }, // ELSE（末条 rules 必须为空）
        ],
      };
    case 'manual': {
      const it = req.interactions?.find(x => x.title === step.title);
      const fields = it?.fields?.length ? it.fields : [{ label: step.title, code: 'confirm', type: 'SELECT', required: true, staticOptions: [{ label: '确认', value: 'confirm' }] }];
      return {
        formItems: fields.map(f => ({
          label: f.label, code: f.code, type: f.type, required: !!f.required,
          staticOptions: (f as any).options?.length ? (f as any).options : undefined,
        })),
        actions: [{ label: '确认', value: 'confirm', variant: 'primary' }],
      };
    }
    case 'script':
      return {
        inputParams: prevRef ? [{ name: 'input', value: prevRef }] : [],
        outputParams: [{ name: 'response', type: 'string' }], // 与 CONTRACTS.outputs.script 一致
        script: `function main({ input }) {\n  // TODO: 编写业务处理逻辑\n  const text = String(input ?? '');\n  return { response: text };\n}`,
      };
    case 'api':
      return {
        apiType: 'system', apiId: '', apiName: detail.slice(0, 40),
        pathOverride: '', body: '{}', extraHeaders: [],
      };
    case 'loop':
      return {
        loopType: 'data', arrayVariableName: '${start.fileIds}', count: 1,
        workflowId: '', versionId: null, versionNumber: null, workflowName: detail.slice(0, 40),
        trackLatest: true,
        inputParams: [], outputVars: [{ name: 'result', sourceVar: 'result', type: 'string' }],
        breakCondition: { enabled: false, logic: 'and', rules: [] },
      };
    case 'sub_workflow':
      return {
        workflowId: '', versionId: null,
        inputParams: [], outputParams: [{ name: 'result', value: 'result' }],
      };
    case 'reply':
      return { content: detail };
    case 'render':
      return { renderMode: 'variable_mapping', templateId: '', outputFileName: '输出文书', fieldMappings: {} };
    // ---- 2.0 节点面板新增六类型（真实 bundle 逆向实测类型串；data 字段名按帮助文档文案构造，未经抓包【待确认】，发布后需在 2.0 画布核对） ----
    case 'parallel':
      // 帮助文档：并行分支 + 聚合策略 ALL（等待所有分支）/ANY（任一完成即继续）；分支靠出边 source-0/1/2 展开
      return {
        strategy: 'ALL',
        inputParams: prevRef ? [{ name: 'input', value: prevRef }] : [],
      };
    case 'aggregate':
      // 帮助文档：等待多上游分支完成后合并输出，是唯一天然支持多入边的节点
      return {
        inputParams: [],
        outputParams: [{ name: 'result', type: 'string' }],
      };
    case 'intent':
      // 帮助文档：模型选择 + 意图类别定义（名称/描述）+ 输入变量，将对话路由到对应分支
      return {
        model: req.model || 'default',
        intents: [{ name: '默认意图', description: detail.slice(0, 40) }],
        inputVariable: prevRef ?? null,
      };
    case 'react':
      // 帮助文档：ReAct 推理（思考→行动→观察循环），模型选择 + 目标描述
      return {
        model: req.model || 'default',
        goal: detail.slice(0, 80),
        maxSteps: 5,
        inputParams: prevRef ? [{ name: 'input', value: prevRef }] : [],
      };
    case 'webhook':
      // 帮助文档：外部 HTTP POST 触发入口，系统生成唯一 URL；Content-Type 支持 json/form-urlencoded/multipart
      return {
        contentType: 'application/json',
        inputParams: [],
      };
    case 'cron':
      // 帮助文档：预设频率（每分钟/每小时/每天/每周/每月）或 5 位 Cron 表达式 + 时区
      return {
        mode: 'preset', preset: 'daily', time: '09:00',
        cronExpression: '0 9 * * *', timezone: 'Asia/Shanghai',
        inputParams: [],
      };
    default: { // llm
      const modelId = req.model ?? '';
      const userContent = prevRef ? `${detail}\n\n输入内容：${prevRef}` : detail;
      return {
        model: modelId || 'default',
        modelParamValues: {
          temperature: { value: '0.3', enabled: true },
          max_tokens: { value: '16384', enabled: true },
        },
        messages: [
          { role: 'system', content: req.description || '你是业务助手，按要求处理输入。' },
          { role: 'user', content: userContent },
        ],
        responseFormat: { type: 'text' },
        errorStrategy: { type: 'continue' },
      };
    }
  }
}

// ============ IR 计划（可读 op 序列，M1） ============
const OP_BY_TYPE: Record<string, string> = {
  start: 'start', end: 'end', reply: 'reply', human: 'human_confirm', condition: 'branch',
  script: 'script', api: 'api_call', llm: 'llm_extract', doc_render: 'doc_render',
  loop: 'loop', sub_workflow: 'subflow', parallel: 'parallel', aggregate: 'aggregate',
  intent: 'intent', react: 'react', webhook: 'trigger', cron: 'trigger',
};

/** 从生成的 IR 派生可读计划；当前由确定性模板编译（source='template'） */
export function derivePlan(req: BuildRequirement, ir: { nodes: any[]; edges: any[] }, checks: BuildCheck[] = []): BuildPlan {
  const nodeIds = new Set(ir.nodes.map(n => n.id));
  const ops: BuildPlanOp[] = ir.nodes.map(n => {
    const text = JSON.stringify(n.data ?? {});
    const refs = [...new Set([...text.matchAll(/\$\{([^}]+)\}/g)].map(m => m[1]).filter(r => nodeIds.has(r.split('.')[0])))].slice(0, 6);
    const out: string[] = [];
    const fo = firstOut(n);
    if (fo) out.push(fo);
    for (const o of n.data?.outputs ?? []) if (o?.name) out.push(String(o.name));
    return {
      nodeId: n.id,
      type: n.type,
      title: n.name,
      op: OP_BY_TYPE[n.type] ?? n.type,
      input: refs,
      output: [...new Set(out)],
    };
  });
  const entryNode = ir.nodes.find(n => n.type === 'webhook' || n.type === 'cron' || n.type === 'start');
  const isScenario = !!buildScenarioIr(req);
  return {
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    entry: entryNode?.type ?? 'start',
    ops,
    warnings: checks.filter(c => c.level === 'warn').map(c => `${c.title}：${c.detail}`).slice(0, 12),
    source: isScenario ? 'scenario' : 'template',
  };
}

// ============ DSL 构建 ============
/**
 * Chatbot 开始节点参数归一化（2.0 平台硬校验，现场实测 code=400）：
 * 「Chatbot 工作流开始节点必须包含 fileIds 参数」。
 * 无论需求是否声明附件输入，都补齐 query + fileIds(array)，避免表单/对话/导入重生成等入口
 * 产出被平台拒收的 DSL；fileIds 保留用户已有类型，不改其必填语义。
 */
export function normalizeChatbotStartInputs(dsl: Dsl, appType: string | null | undefined): Dsl {
  if (appType !== 'chatbot') return dsl;
  const start: any = (dsl.nodes ?? []).find((n: any) => n?.type === 'start');
  if (!start) return dsl;
  const inputs: any[] = Array.isArray(start.data?.inputs) ? [...start.data.inputs] : [];
  const ensure = (name: string, type: string, required: boolean, description: string) => {
    const found = inputs.find((i: any) => i?.name === name);
    if (found) {
      if (!found.type) found.type = type;
      return;
    }
    inputs.push({ name, type, required, description });
  };
  ensure('query', 'string', true, '文本输入（可直接粘贴需要处理的内容）');
  ensure('fileIds', 'array', false, '附件文件 ID 列表（通过附件上传时使用；无附件传空数组）');
  start.data = { ...(start.data ?? {}), inputs };
  return dsl;
}

export function buildDsl(req: BuildRequirement, ir: { nodes: any[]; edges: any[] }): Dsl {
  const dsl: Dsl = {
    nodes: ir.nodes.map(n => {
      const { position, sourceHandle: _s, branches: _b, ...rest } = n;
      return { ...rest, position };
    }),
    edges: ir.edges.map(e => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null })),
    globalVariables: [],
    metadata: { name: req.name || '未命名工作流' },
  };
  return normalizeChatbotStartInputs(dsl, req.appType);
}

// ============ 14 项坑清单静态校验 ============
const VAR_DEFINABLE = /^(env|sys|loop)\./;

/**
 * 从脚本源码中提取 `return { … }` 的**顶层键名**。
 * 旧实现用 /return\s*\{([^}]*)\}/，遇到嵌套对象字面量（如 `result: {}`）会提前截断，
 * 导致后续键被误报 SCRIPT_OUTPUT_MISMATCH。此处按括号配平扫描，并跳过字符串字面量。
 * 支持 key: value 与 ES6 简写 key。
 */
function extractReturnKeys(src: string): string[] | null {
  const at = src.lastIndexOf('return');
  if (at < 0) return null;
  const start = src.indexOf('{', at);
  if (start < 0) return null;
  const keys: string[] = [];
  let depth = 0;
  let quote = '';
  let word = '';
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === quote && src[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; word = ''; continue; }
    if (ch === '{' || ch === '[' || ch === '(') { depth += 1; word = ''; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth -= 1; if (depth < 0) break; word = ''; continue; }
    if (depth === 0) {
      if (/[A-Za-z_$]/.test(ch) || (word && /[\w$]/.test(ch))) { word += ch; continue; }
      if (word) {
        if (ch === ':' || ch === ',' || ch === '}') { keys.push(word); word = ''; if (ch === '}') break; continue; }
        if (/\s/.test(ch)) continue; // 简写键与 }/ 之间可能有空白，保留已收集的键名
        word = '';
        continue;
      }
      continue;
    }
    word = '';
  }
  if (word) keys.push(word);
  return Array.from(new Set(keys));
}

/**
 * 文书字段映射 vs 模板占位符比对（P1-5）
 * - fieldMappings 的键在模板里不存在 → warn（渲染时该字段会被忽略）
 * - 模板占位符未被映射 → info（文书上会留空）
 * 模板信息来自「系统配置 → 文书模板」的 placeholders 字段。
 */
export function checkDocTemplateFields(
  dsl: { nodes?: any[] },
  templates: Array<{ platformTemplateId: string; name: string; placeholders: string[] }>,
): Array<{ id: string; level: 'error' | 'warn'; nodeId: string | null; title: string; detail: string; fix?: string }> {
  const out: Array<{ id: string; level: 'error' | 'warn'; nodeId: string | null; title: string; detail: string; fix?: string }> = [];
  const byPlatformId = new Map(templates.filter(t => t.platformTemplateId).map(t => [t.platformTemplateId, t]));
  for (const n of (dsl.nodes ?? []).filter(x => x?.type === 'doc_render')) {
    const tid = String(n?.data?.templateId ?? '').trim();
    if (!tid) continue;
    const tpl = byPlatformId.get(tid);
    if (!tpl) {
      out.push({
        id: 'DOC_TPL_UNKNOWN', level: 'warn', nodeId: n.id,
        title: `${n.name}：模板未在系统配置中登记`,
        detail: `模板 ${tid} 未登记占位符，无法校验字段映射。建议到「系统配置 → 文书模板」补登记。`,
      });
      continue;
    }
    const known = new Set((tpl.placeholders ?? []).map(p => String(p)));
    if (!known.size) continue;
    const keys = Object.keys(n?.data?.fieldMappings ?? {});
    const extra = keys.filter(k => !known.has(k));
    const missing = [...known].filter(k => !keys.includes(k));
    if (extra.length) {
      out.push({
        id: 'DOC_FIELD_UNKNOWN', level: 'warn', nodeId: n.id,
        title: `${n.name}：映射字段在模板中不存在`,
        detail: `模板「${tpl.name}」无这些占位符：${extra.slice(0, 8).join('、')}${extra.length > 8 ? '…' : ''}`,
        fix: '按模板实际占位符改名，或先在模板中补充占位符。',
      });
    }
    if (missing.length) {
      out.push({
        id: 'DOC_FIELD_MISSING', level: 'warn', nodeId: n.id,
        title: `${n.name}：模板占位符未映射`,
        detail: `这些占位符没有取值，文书上会留空：${missing.slice(0, 8).join('、')}${missing.length > 8 ? '…' : ''}`,
        fix: '如需要，补上对应字段映射。',
      });
    }
  }
  return out;
}

export function validateBuild(req: BuildRequirement, dsl: Dsl): { errorCount: number; warnCount: number; checks: BuildCheck[] } {
  const checks: BuildCheck[] = [];
  const nodes = dsl?.nodes ?? [];
  const edges = dsl?.edges ?? [];
  const byId = new Map<string, any>(nodes.map(n => [n.id, n]));

  // 1. Chatbot 误用 end
  if (req.appType === 'chatbot' && nodes.some(n => n.type === 'end')) {
    checks.push({ id: 'END_IN_CHATBOT', level: 'error', nodeId: nodes.find(n => n.type === 'end')?.id ?? null, title: 'Chatbot 不能使用 end 节点', detail: 'Chatbot 应用必须用 reply 或 doc_render 收尾，请删除 end 节点。', fix: '删除 end 节点，改用「回复输出」或「文书渲染」。' });
  }
  // 1.1 Chatbot 开始节点必须包含 fileIds（2.0 服务端硬校验；本地提前拦截，避免发布 400）
  if (req.appType === 'chatbot') {
    const startNode: any = nodes.find(n => n.type === 'start');
    const startInputs: any[] = Array.isArray(startNode?.data?.inputs) ? startNode.data.inputs : [];
    if (startNode && !startInputs.some(i => i?.name === 'fileIds')) {
      checks.push({ id: 'CHATBOT_FILEIDS_MISSING', level: 'error', nodeId: startNode.id, title: 'Chatbot 开始节点缺少 fileIds 参数', detail: '2.0 平台校验：Chatbot 工作流开始节点必须包含 fileIds 参数，否则保存草稿返回 code=400。', fix: '在开始节点新增参数 fileIds（数组类型，可传空数组）；本系统生成/发布时会自动补齐。' });
    }
  }
  // 2. 编码非法
  if (!/^[A-Za-z][A-Za-z0-9_-]{2,63}$/.test(req.code ?? '')) {
    checks.push({ id: 'CODE_INVALID', level: 'error', nodeId: null, title: '工作流编码不合法', detail: '编码必须字母开头，仅字母/数字/下划线/连字符，3-64 位。', fix: '在「定义需求」步骤修改编码。' });
  }
  // 3. script return 非内联对象字面量 / 输出键一致
  for (const n of nodes.filter(x => x.type === 'script')) {
    const src = String(n.data?.script ?? '');
    if (/return\s+[A-Za-z_$][\w$]*\s*;?\s*$/.test(src)) {
      checks.push({ id: 'SCRIPT_RETURN_NOT_INLINE', level: 'error', nodeId: n.id, title: `${n.name}：return 必须是内联对象字面量`, detail: '静态检查器无法解析 return 变量，请改为 return { … }。', fix: '把脚本改为 return { response: … } 形式。' });
    }
    const keys = (n.data?.outputParams ?? []).map((o: any) => o.name);
    const returnKeys = extractReturnKeys(src);
    if (returnKeys && returnKeys.length && keys.length) {
      for (const k of keys) if (!returnKeys.includes(k)) {
        checks.push({ id: 'SCRIPT_OUTPUT_MISMATCH', level: 'error', nodeId: n.id, title: `${n.name}：outputParams 与 return 键不一致`, detail: `输出参数 ${k} 在 return 对象中不存在。`, fix: '保持 outputParams 与 return 的键完全一致。' });
      }
    }
  }
  // 4. 人工/条件/并行节点出边缺 sourceHandle
  for (const e of edges) {
    const src = byId.get(e.source);
    if (src && (src.type === 'human' || src.type === 'condition' || src.type === 'parallel') && !e.sourceHandle) {
      checks.push({ id: 'HANDLE_MISSING', level: 'error', nodeId: e.source, title: `${src.name}：出边缺少 sourceHandle`, detail: '人工/条件/并行节点的出边必须显式写 sourceHandle（人工 source-0；条件/并行 source-0/1/2），否则续跑会停在该节点。', fix: '为出边补 sourceHandle。' });
    }
  }
  // 5. SELECT staticOptions 非对象数组
  for (const n of nodes.filter(x => x.type === 'human')) {
    for (const f of n.data?.formItems ?? []) {
      if (f.type === 'SELECT' && f.staticOptions !== undefined && (!Array.isArray(f.staticOptions) || f.staticOptions.some((o: any) => typeof o !== 'object' || !o?.label || !o?.value))) {
        checks.push({ id: 'OPTIONS_INVALID', level: 'error', nodeId: n.id, title: `${n.name}：SELECT 选项格式错误`, detail: 'staticOptions 必须是 [{label,value}] 对象数组，否则表单渲染为空。', fix: '把选项改为对象数组。' });
      }
    }
  }
  // 6. 变量引用找不到定义
  const defs = new Set<string>();
  for (const n of nodes) {
    defs.add(n.id);
    for (const o of n.data?.outputParams ?? []) defs.add(`${n.id}.${o.name}`);
    for (const o of n.data?.outputVars ?? []) defs.add(`${n.id}.${o.name}`);
    const out = CONTRACTS.outputs[n.type];
    if (out) defs.add(`${n.id}.${out}`);
    for (const i of n.data?.inputs ?? []) defs.add(`${n.id}.${i.name}`);
    for (const o of n.data?.outputs ?? []) defs.add(`${n.id}.${o.name}`);
    for (const f of n.data?.formItems ?? []) if (f.code) defs.add(`${n.id}.${f.code}`);
  }
  const walked = new Set<object>();
  const walk = (obj: any, nodeId: string, key: string) => {
    if (!obj || (typeof obj === 'object' && walked.has(obj))) return;
    if (typeof obj === 'string') {
      if (key === 'script') return; // 脚本源码内的 ${…} 模板串不参与校验
      for (const m of obj.matchAll(/\$\{([^}]+)\}/g)) {
        const ref = m[1];
        if (VAR_DEFINABLE.test(ref)) continue;
        // 循环节点内置变量：${<loopNodeId>.loop.item / .index}（2.0 真实工作流约定，如 test03_pxl_1 v6）
        if (/\.loop\.(item|index)$/.test(ref)) continue;
        if (!defs.has(ref)) {
          const ck = `VAR_UNDEFINED:${ref}`;
          if (!checks.some(c => c.id === ck)) {
            checks.push({ id: ck, level: 'error', nodeId, title: `变量 ${ref} 找不到定义`, detail: '引用的节点或字段在图中不存在，运行时会解析为空。', fix: '修正变量引用（严格 ${nodeId.field}）。' });
          }
        }
      }
    } else if (Array.isArray(obj)) {
      for (const x of obj) walk(x, nodeId, key);
    } else if (typeof obj === 'object') {
      walked.add(obj);
      for (const [k, v] of Object.entries(obj)) walk(v, nodeId, k);
    }
  };
  for (const n of nodes) walk(n.data, n.id, 'data');
  // 7. condition 末条必须留空 ELSE
  for (const n of nodes.filter(x => x.type === 'condition')) {
    const conds = n.data?.conditions ?? [];
    if (conds.length && Array.isArray(conds[conds.length - 1].rules) && conds[conds.length - 1].rules.length > 0) {
      checks.push({ id: 'COND_NO_ELSE', level: 'error', nodeId: n.id, title: `${n.name}：条件末条需留空作为 ELSE`, detail: '最后一条分支 rules 必须为空数组，否则没有兜底分支。', fix: '末条分支 rules 置为 []。' });
    }
  }
  // 8. 多入边节点（引擎不支持；aggregate 除外）
  const inCount = new Map<string, number>();
  for (const e of edges) inCount.set(e.target, (inCount.get(e.target) ?? 0) + 1);
  for (const [id, cnt] of inCount) {
    const n = byId.get(id);
    if (cnt > 1 && n && n.type !== 'aggregate') {
      checks.push({ id: 'MULTI_IN_EDGE', level: 'error', nodeId: id, title: `${n.name}：存在多条入边`, detail: '引擎不支持多入边节点，每个分支需独立收尾。', fix: '调整图结构，避免多条边指向同一节点。' });
    }
  }
  // 9. WorkFlow/SubAgent 必须有 end
  if ((req.appType === 'workflow' || req.appType === 'subagent') && !nodes.some(n => n.type === 'end')) {
    checks.push({ id: 'END_MISSING', level: 'error', nodeId: null, title: 'WorkFlow/SubAgent 必须有 end 节点', detail: '以 end.outputs 定义输出参数。', fix: '在末尾补 end 节点。' });
  }
  // 9.5 触发器不能有入边（真实契约 targetHandles=0，webhook/cron 是工作流入口）
  for (const e of edges) {
    const tgt = byId.get(e.target);
    if (tgt && (tgt.type === 'webhook' || tgt.type === 'cron')) {
      checks.push({ id: 'TRIGGER_IN_EDGE', level: 'error', nodeId: tgt.id, title: `${tgt.name}：触发器不能有入边`, detail: 'webhook/cron 是工作流入口（targetHandles=0），必须作为第一个节点。', fix: '把触发器移到流程最前，删除指向它的边。' });
    }
  }
  // 9.6 入口唯一：start 与触发器并存（触发器替代开始节点）
  const hasStart = nodes.some(n => n.type === 'start');
  const hasTrigger = nodes.some(n => n.type === 'webhook' || n.type === 'cron');
  if (hasStart && hasTrigger) {
    checks.push({ id: 'ENTRY_DUP', level: 'warn', nodeId: null, title: 'start 与触发器并存', detail: 'webhook/cron 会替代开始节点作为入口，并存可能造成双入口。', fix: '删除 start 或触发器之一。' });
  }
  // 9.7 面板可用性（与真实 2.0 节点面板截图对照，2026-11-21）
  if (req.appType === 'chatbot' && hasTrigger) {
    checks.push({ id: 'TRIGGER_IN_CHATBOT', level: 'warn', nodeId: null, title: 'Chatbot 面板无触发器节点', detail: '真实 2.0 Chatbot 节点面板只有「开始」入口，webhook/cron 仅 WorkFlow 面板提供。', fix: '应用类型改为 WorkFlow，或改用开始节点。' });
  }
  const chatOnly = nodes.filter(n => ['human', 'doc_render', 'reply'].includes(n.type));
  if ((req.appType === 'workflow' || req.appType === 'subagent') && chatOnly.length) {
    checks.push({ id: 'CHAT_ONLY_IN_WORKFLOW', level: 'warn', nodeId: chatOnly[0].id, title: 'WorkFlow 面板无对话类节点', detail: `真实 2.0 WorkFlow 面板的集成节点只有 API/脚本；${chatOnly.map(n => n.name).join('、')} 属于 Chatbot 面板节点。`, fix: '改用 script/end 输出，或把应用类型改为 Chatbot。' });
  }
  // 9.8 并行节点分支数（生成器默认只连一条主分支，需在 2.0 画布补充）
  for (const n of nodes.filter(x => x.type === 'parallel')) {
    const outs = edges.filter(e => e.source === n.id).length;
    if (outs < 2) {
      checks.push({ id: 'PARALLEL_BRANCHES', level: 'warn', nodeId: n.id, title: `${n.name}：并行节点分支不足`, detail: '并行节点需要至少两条分支（source-0/1/2）才有并行意义。', fix: '在 2.0 画布补充分支，或改用串行节点。' });
    }
  }

  // ---- 提醒（可勾选放行）----
  // 10. LLM 类节点（llm/intent/react）：JSON 输出转义风险 / max_tokens 偏小 / 默认模型
  for (const n of nodes.filter(x => x.type === 'llm' || x.type === 'intent' || x.type === 'react')) {
    if (n.data?.responseFormat?.type === 'json_object') {
      checks.push({ id: 'LLM_JSON_RISK', level: 'warn', nodeId: n.id, title: `${n.name}：JSON 输出建议改用行分隔格式`, detail: 'responseFormat 只约束对象不保证 JSON 合法，未转义引号会导致解析失败。', fix: '输出改为「字段: 值」行分隔格式（现场实测最稳）。' });
    }
    const mt = Number(n.data?.modelParamValues?.max_tokens?.value ?? 0);
    if (mt > 0 && mt < 8192) {
      checks.push({ id: 'MAX_TOKENS', level: 'warn', nodeId: n.id, title: `${n.name}：max_tokens 偏小`, detail: '长输出可能被截断导致节点 failed，建议 ≥ 8192 并保持 errorStrategy:continue。', fix: '提高 max_tokens 上限。' });
    }
    if (!n.data?.model || n.data?.model === 'default') {
      checks.push({ id: 'LLM_MODEL_DEFAULT', level: 'warn', nodeId: n.id, title: `${n.name}：使用默认模型`, detail: '未绑定 2.0 LLM 配置，将使用系统默认模型。', fix: '在「定义需求」或节点参数中选择模型配置。' });
    }
  }
  // 11. doc_render 文件名用变量 / 未绑定模板
  for (const n of nodes.filter(x => x.type === 'doc_render')) {
    if (/\$\{/.test(String(n.data?.outputFileName ?? ''))) {
      checks.push({ id: 'FILENAME_VAR', level: 'warn', nodeId: n.id, title: `${n.name}：输出文件名不支持变量`, detail: 'outputFileName 会被当作字面量，不解析 ${…}。', fix: '使用静态文件名。' });
    }
    if (!n.data?.templateId) {
      checks.push({ id: 'TEMPLATE_UNSET', level: 'warn', nodeId: n.id, title: `${n.name}：未绑定文书模板`, detail: '发布后可运行，但渲染将无模板可依，需在 2.0 绑定模板或重新构建。', fix: '绑定 2.0 文书模板 templateId。' });
    }
  }
  // 12. intent 未定义意图类别
  for (const n of nodes.filter(x => x.type === 'intent')) {
    if (!Array.isArray(n.data?.intents) || n.data.intents.length === 0) {
      checks.push({ id: 'INTENT_UNSET', level: 'warn', nodeId: n.id, title: `${n.name}：未定义意图类别`, detail: '意图分类节点需要配置多个意图分支（名称/描述）用于路由。', fix: '在 2.0 画布配置意图类别，或在意图前改用条件节点。' });
    }
  }
  // 13. loop / sub_workflow 子流程绑定
  for (const n of nodes.filter(x => x.type === 'loop')) {
    if (n.data?.workflowId && !n.data?.trackLatest) {
      checks.push({ id: 'LOOP_VERSION', level: 'warn', nodeId: n.id, title: `${n.name}：建议启用 trackLatest`, detail: 'versionId 过期会导致调用失败。', fix: '设置 trackLatest:true 或使用最新版本 ID。' });
    }
    if (!n.data?.workflowId) {
      checks.push({ id: 'SUBFLOW_UNSET', level: 'warn', nodeId: n.id, title: `${n.name}：未绑定子流程`, detail: 'loop 需要指定目标工作流 workflowId。', fix: '绑定 2.0 已有子流程工作流。' });
    }
  }
  for (const n of nodes.filter(x => x.type === 'sub_workflow')) {
    if (!n.data?.workflowId) {
      checks.push({ id: 'SUBFLOW_UNSET', level: 'warn', nodeId: n.id, title: `${n.name}：未绑定子流程`, detail: 'sub_workflow 需要指定目标工作流 workflowId。', fix: '绑定 2.0 已有子流程工作流。' });
    }
  }
  // 13. api 未配置
  for (const n of nodes.filter(x => x.type === 'api')) {
    if (!n.data?.apiId) {
      checks.push({ id: 'API_UNCONFIGURED', level: 'warn', nodeId: n.id, title: `${n.name}：接口未配置`, detail: 'api 节点未绑定 2.0 API 配置（apiId 为空）。', fix: '绑定 2.0 已有 API 配置。' });
    }
  }

  // ============ V1–V3 图结构校验（PRD） ============
  // V2 边端点必须存在
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) {
      checks.push({ id: 'EDGE_ENDPOINT', level: 'error', nodeId: byId.has(e.source) ? e.source : null, title: '连线端点不存在', detail: `边 ${e.id} 指向不存在的节点（${!byId.has(e.source) ? e.source : e.target}）。`, fix: '删除悬空连线或恢复节点。' });
    }
  }
  // V1 禁止环（DFS 三色标记）
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    const list = adj.get(e.source) ?? [];
    list.push(e.target);
    adj.set(e.source, list);
  }
  const color = new Map<string, 0 | 1 | 2>();
  const cycleNodes = new Set<string>();
  const dfs = (id: string): boolean => {
    color.set(id, 1);
    for (const nxt of adj.get(id) ?? []) {
      const c = color.get(nxt) ?? 0;
      if (c === 1) { cycleNodes.add(id); cycleNodes.add(nxt); return true; }
      if (c === 0 && dfs(nxt)) { cycleNodes.add(id); return true; }
    }
    color.set(id, 2);
    return false;
  };
  for (const n of nodes) if ((color.get(n.id) ?? 0) === 0) dfs(n.id);
  if (cycleNodes.size) {
    const first = [...cycleNodes][0];
    checks.push({ id: 'EDGE_CYCLE', level: 'error', nodeId: first, title: '节点图存在环', detail: `检测到环路（涉及 ${cycleNodes.size} 个节点），引擎无法确定执行顺序。`, fix: '断开回边；循环请用 loop 节点实现。' });
  }
  // V3 非终止节点必须有出边
  const TERMINAL = new Set(['end', 'reply', 'doc_render']);
  const outCount = new Map<string, number>();
  for (const e of edges) outCount.set(e.source, (outCount.get(e.source) ?? 0) + 1);
  for (const n of nodes) {
    if (TERMINAL.has(n.type)) continue;
    if ((outCount.get(n.id) ?? 0) === 0) {
      checks.push({ id: 'NO_OUT_EDGE', level: 'error', nodeId: n.id, title: `${n.name}：非终止节点缺少出边`, detail: '流程会停在该节点，后续节点不会执行。', fix: '连接下一节点或改用收尾节点。' });
    }
  }
  // V10 文书模板占位符覆盖（仅当本地已登记模板占位符时检查，平台解析接口【待确认】）
  for (const n of nodes.filter(x => x.type === 'doc_render')) {
    const ph: string[] = Array.isArray(n.data?.templatePlaceholders) ? n.data.templatePlaceholders : [];
    if (!ph.length) continue;
    const mapped = Object.keys(n.data?.fieldMappings ?? {});
    const missing = ph.filter(p => !mapped.includes(p));
    if (missing.length) {
      checks.push({ id: 'TEMPLATE_FIELDS', level: 'warn', nodeId: n.id, title: `${n.name}：模板占位符未完全映射`, detail: `占位符 ${missing.join('、')} 未配置 fieldMappings，渲染时将为空。`, fix: '补齐占位符与输出字段映射。' });
    }
  }

  return {
    errorCount: checks.filter(c => c.level === 'error').length,
    warnCount: checks.filter(c => c.level === 'warn').length,
    checks,
  };
}

/** 2.0 SSE 事件载荷为 {event, workflowRunId, nodeId, data:{nodeType,status,outputs,...}}；
 *  这里把 data 展平到顶层，兼容早期把字段直接放顶层的版本（真实 debug/resume 实测 2026-11-21）。 */
export function flattenSsePayload(raw: any): any {
  if (!raw || typeof raw !== 'object') return {};
  const inner = raw.data;
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? { ...raw, ...inner } : raw;
}

/** 人工节点默认填值（自动 resume 用，纯函数供执行器与测试复用） */
/** 人工节点续跑动作：取 DSL 里配置的 actions[0].value（不同工作流可能是 confirm/start/approve） */
export function humanActionValue(dslText: string, nodeId: string): string {
  try {
    const dsl = JSON.parse(dslText);
    const node = (dsl?.nodes ?? []).find((n: any) => n?.id === nodeId);
    return String(node?.data?.actions?.[0]?.value ?? 'confirm') || 'confirm';
  } catch { return 'confirm'; }
}

export function defaultFormData(req: BuildRequirement, nodeName: string): Record<string, any> {
  const it = req.interactions?.find(x => x.title === nodeName) ?? req.interactions?.[0];
  const fd: Record<string, any> = {};
  for (const f of it?.fields ?? []) {
    const opts = (f as any).options as Array<{ label: string; value: string }> | undefined;
    const preset = (f as any).defaultValue;
    if (f.type === 'DISPLAY') { /* 只读，不填 */ }
    else if (preset !== undefined && preset !== null && String(preset) !== '') fd[f.code] = preset;
    else if (f.type === 'SELECT' || f.type === 'RADIO') fd[f.code] = opts?.[0]?.value ?? '默认';
    else if (f.type === 'CHECKBOX') fd[f.code] = opts?.[0]?.value ? [opts[0].value] : [];
    else if (f.type === 'FILE_UPLOAD') fd[f.code] = [];
    else fd[f.code] = '测试默认值';
  }
  return fd;
}

// 发布/验证（api20 接口链 + debug/resume SSE）在 buildExecutor.ts 实现，本模块保持纯函数可单测

// ============ DSL 文件导出 / 导入（问题修正、异网迁移） ============
export const DSL_FORMAT = 'wmc-dsl';
export const DSL_FORMAT_VERSION = 1;

export function exportDslPayload(task: { name: string; code: string; appType: string; category: number; visibility: number; description: string; tags?: string[]; dsl: string | null }) {
  return {
    format: DSL_FORMAT,
    version: DSL_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    exportedBy: 'FDE 平台 · AgentFlow 构建模块',
    name: task.name,
    workflowCode: task.code,
    appType: task.appType,
    category: task.category,
    visibility: task.visibility,
    description: task.description,
    tags: task.tags ?? [],
    dsl: task.dsl ? JSON.parse(task.dsl) : { nodes: [], edges: [], globalVariables: [], metadata: { name: task.name } },
  };
}

export function exportDslFileName(code: string): string {
  return `${code || 'workflow'}.wmc-dsl.json`;
}

/** 导入 DSL 文件（兼容本平台导出格式与 2.0 原生 DSL） */
export function importDslPayload(data: any): { requirement: BuildRequirement; ir: { nodes: any[]; edges: any[] } | null; dsl: string; source: 'import'; name: string; code: string } {
  const isWmc = data?.format === DSL_FORMAT;
  // 兼容两种导出形态：官方导出把图放在 data.dsl；（真实 2.0 DSL 手加 format 标记时）图在顶层
  const dslObj: any = isWmc
    ? (data.dsl ?? (Array.isArray(data.nodes) ? data : { nodes: [], edges: [] }))
    : data;
  if (!dslObj || typeof dslObj !== 'object' || !Array.isArray(dslObj?.nodes)) {
    throw new Error('不是有效的 DSL 文件（缺少 nodes 数组，且非本平台导出格式）');
  }
  const nodes: any[] = dslObj.nodes;
  const edges: any[] = Array.isArray(dslObj?.edges) ? dslObj.edges : [];
  const rawName = String(isWmc ? (data.name ?? '') : (dslObj?.metadata?.name ?? '')).trim();
  const name = rawName || '导入的工作流';
  const code = String(isWmc ? (data.workflowCode ?? '') : '').trim();
  const appType: BuildRequirement['appType'] = isWmc && data.appType ? data.appType : (nodes.some(n => n.type === 'end') ? 'workflow' : 'chatbot');
  // 场景蓝图识别：现场验收 DSL 通常不含名称/编码（在平台记录里），
  // 通过节点集合+连线指纹恢复场景，避免导入后退化成通用需求、丢失能力。
  const scenarioId = matchScenarioByDsl(dslObj);

  const startNode = nodes.find(n => n.type === 'start');
  const endNode = nodes.find(n => n.type === 'end');
  const req = emptyRequirement();
  req.appType = appType;
  req.name = name;
  req.code = code;
  req.category = isWmc && typeof data.category === 'number' ? data.category : (appType === 'workflow' ? 1 : 2);
  req.visibility = isWmc && typeof data.visibility === 'number' ? data.visibility : 1;
  req.description = String(isWmc ? (data.description ?? '') : '').trim();
  req.tags = isWmc && Array.isArray(data.tags) ? data.tags.map((v: any) => String(v)).slice(0, 50) : [];
  req.inputs = (startNode?.data?.inputs ?? []).map((i: any) => ({ name: i.name, type: i.type ?? 'string', required: !!i.required, description: i.description ?? '' }));
  req.outputs = (endNode?.data?.outputs ?? []).map((o: any) => ({ name: o.name, description: o.description ?? '' }));
  req.steps = nodes.filter(n => !['start', 'end', 'webhook', 'cron'].includes(n.type)).map((n, i) => ({
    id: `imp${i + 1}`, title: n.name ?? n.type, kind: kindFromType(n.type), detail: n.name ?? '',
  }));
  const humans = nodes.filter(n => n.type === 'human');
  req.interactions = humans.map((n, i) => ({
    title: n.name ?? `人工确认${i + 1}`,
    fields: (n.data?.formItems ?? []).map((f: any) => ({
      label: f.label, code: f.code, type: f.type, required: !!f.required,
      options: Array.isArray(f.staticOptions) ? f.staticOptions : undefined,
    })),
  }));

  if (scenarioId) {
    // 命中现场验收蓝图：以场景的结构化需求为准（步骤/交互/输出/能力），
    // 恢复名称与可用编码，便于直接再生成/发布；DSL 本身保持原样不被改写。
    Object.assign(req, scenarioRequirementPatch(scenarioId), { scenario: scenarioId, appType: 'chatbot', category: 2 });
    if (!rawName) req.name = scenarioName(scenarioId);
    if (!req.code) req.code = scenarioId.replace(/-/g, '_');
    if (!req.description) req.description = `按「${scenarioName(scenarioId)}」现场验收蓝图导入`;
  }

  // IR：按节点 position 恢复（缺失则自动排布）
  const laid = nodes.map((n: any, i: number) => ({
    ...n,
    position: n.position && typeof n.position.x === 'number' ? n.position : { x: 40 + (i % 4) * 250, y: 40 + Math.floor(i / 4) * 110 },
  }));
  return { requirement: req, ir: { nodes: laid, edges }, dsl: JSON.stringify(dslObj), source: 'import', name: req.name, code: req.code };
}

function kindFromType(t: string): string {
  switch (t) {
    case 'condition': return 'judge';
    case 'human': return 'manual';
    case 'script': return 'script';
    case 'api': return 'api';
    case 'loop': return 'loop';
    case 'sub_workflow': return 'subflow';
    case 'reply': return 'reply';
    case 'doc_render': return 'render';
    case 'parallel': return 'parallel';
    case 'aggregate': return 'aggregate';
    case 'intent': return 'intent';
    case 'react': return 'react';
    case 'webhook': return 'webhook';
    case 'cron': return 'cron';
    default: return 'analyze';
  }
}

// ============ 验证报告（Markdown） ============
export function buildReport(task: { name: string; code: string; appType: string; workflowId: string | null; versionNumber: number | null; createdAt: string }, verify: BuildVerifyRecord): string {
  const lines: string[] = [];
  lines.push(`# ${task.name} · 构建交付报告`);
  lines.push('');
  lines.push(`- 应用类型：${APP_TYPE_LABEL[task.appType] ?? task.appType}`);
  lines.push(`- 工作流编码：${task.code || '—'}`);
  lines.push(`- 2.0 工作流 ID：${task.workflowId ?? '—'}`);
  lines.push(`- 版本：${task.versionNumber != null ? `v${task.versionNumber}` : '—'}`);
  lines.push(`- 验证时间：${verify.checkedAt}`);
  lines.push('');
  lines.push('## 验证结论');
  lines.push(verify.status === 'success' ? '✅ 验证通过：debug 全流程跑通，关键节点输出已采集。' : '❌ 验证未通过，请查看运行日志与断言明细定位问题。');
  if (verify.totalCases != null) {
    lines.push(`- 用例通过：${verify.passedCases ?? 0}/${verify.totalCases}${verify.durationMs ? `（用时 ${Math.round(verify.durationMs / 1000)}s）` : ''}`);
  }
  if (verify.resumeCount > 0) lines.push(`- 人工节点：${verify.resumeCount} 处，已按默认值自动续跑（人工默认值可在「定义需求」交互点中维护）。`);
  if (verify.cases?.length) {
    lines.push('');
    lines.push('## 验证用例与断言');
    for (const c of verify.cases) {
      lines.push(`### ${c.name} · ${c.status === 'success' ? '通过' : '未通过'}`);
      lines.push('```json');
      lines.push(JSON.stringify(c.inputs, null, 2));
      lines.push('```');
      for (const a of c.assertions) {
        lines.push(`- ${a.passed ? '✅' : '❌'} ${a.name}（期望：${a.expected ?? '—'}；实际：${a.actual ?? '—'}）`);
      }
      if (c.error) lines.push(`- 错误：${c.error}`);
    }
  } else {
    lines.push('');
    lines.push('## 测试输入');
    lines.push('```json');
    lines.push(JSON.stringify(verify.inputs, null, 2));
    lines.push('```');
  }
  if (Object.keys(verify.outputs ?? {}).length) {
    lines.push('');
    lines.push('## 关键节点输出');
    for (const [k, v] of Object.entries(verify.outputs)) {
      lines.push(`- **${k}**：${String(v).slice(0, 200)}`);
    }
  }
  lines.push('');
  lines.push('## 说明');
  lines.push('- 本报告由 FDE 平台构建模块自动生成；');
  lines.push('- 文书类输出请在 2.0 侧下载核对内容；');
  lines.push('- 需要修正时可在本平台修改后重新生成/发布，或导出 DSL 文件到异网环境导入发布。');
  return lines.join('\n');
}

/** 构建模块事件广播（专用 build 通道，前端按 channel 过滤） */
export function emitBuildEvent(taskId: number, e: { level?: string; message: string; nodeId?: string | null; status?: string }) {
  bus.emit('build', { event: 'build', taskId, level: e.level ?? 'info', message: e.message, nodeId: e.nodeId ?? null, status: e.status ?? null });
}
