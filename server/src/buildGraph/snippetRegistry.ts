// ============================================================
// 片段库：把「易错结构」做成一次验收、处处复用的原子片段
// 每个片段是确定性构造（同参数必得同结构），Applier 负责去重/连边
// ============================================================
import type { IrEdge, IrNode, Snippet, SnippetBuildResult, SnippetContext } from './types';

// ---------- 默认脚本（与现场验收版一致） ----------

export const DEFAULT_COMBINE_SCRIPT = `function main({ ocrResults, query }) {
  var arr = Array.isArray(ocrResults) ? ocrResults : (ocrResults ? [ocrResults] : []);
  var parts = [];
  for (var i = 0; i < arr.length; i++) {
    var r = arr[i];
    var t = (r && typeof r === 'object' && r.result !== undefined) ? r.result : r;
    if (typeof t === 'string' && t.trim()) parts.push('【附件' + (i + 1) + '】\\n' + t.trim());
  }
  var q = String(query || '').trim();
  if (q) parts.push('【录入内容】\\n' + q);
  var material = parts.join('\\n\\n');
  return { material: material, hasMaterial: material ? '1' : '0',
           preview: material.slice(0, 200), source: arr.length ? ('附件 ' + arr.length + ' 个') : '文字录入' };
}`;

export const DEFAULT_FORMAT_SCRIPT = `function main({ llmOut }) {
  var t = String(llmOut || '').replace(/\`\`\`/g, '');
  var body = '', notes = '';
  var bi = t.indexOf('【优化后正文】');
  var ni = t.indexOf('【修改说明】');
  if (bi >= 0) {
    body = (ni > bi ? t.slice(bi + 7, ni) : t.slice(bi + 7)).trim();
    if (ni >= 0) notes = t.slice(ni + 7).trim();
  } else {
    body = t.trim();
  }
  body = body.replace(/^[：:]\\s*/, '');
  var changed = (notes && notes.trim()) ? notes.split('\\n').filter(function(x){return x.trim();}).length : 0;
  var stats = '优化完成：正文 ' + body.length + ' 字' + (changed ? '，修改说明 ' + changed + ' 条。' : '。');
  return { optimizedBody: body || '（未生成）', changeNotes: notes || '（无）', stats: stats };
}`;

// ---------- 工具 ----------

/** 片段内的边：source 固定、target 固定、handle 可选 */
function edge(source: string, target: string, sourceHandle: string | null = null): IrEdge {
  return {
    id: `e-${source}-${target}${sourceHandle ? '-' + sourceHandle : ''}`,
    source,
    target,
    sourceHandle,
    targetHandle: null,
  };
}

function node(id: string, type: string, name: string, data: Record<string, any>, x = 0, y = 0): IrNode {
  return { id, type, name, position: { x, y }, data };
}

/** 读取参数并做类型兜底 */
function p(params: Record<string, any>, key: string, fallback: any): any {
  const v = params[key];
  return v === undefined || v === null || v === '' ? fallback : v;
}


// ---------- 平台 schema 归一化（不信 LLM 编造的字段结构）----------

const FORM_TYPE_MAP: Record<string, string> = {
  select: 'SELECT', dropdown: 'SELECT', input: 'INPUT', text: 'INPUT', string: 'INPUT',
  textarea: 'TEXTAREA', radio: 'RADIO', checkbox: 'CHECKBOX', display: 'DISPLAY',
  file: 'FILE_UPLOAD', upload: 'FILE_UPLOAD', number: 'INPUT',
};

/** 把任意形态的字段描述归一化为平台 human.formItems 结构（code/type/staticOptions） */
export function normalizeFormItem(raw: any, idx: number): Record<string, any> {
  const f = raw ?? {};
  const code = String(f.code ?? f.name ?? f.key ?? f.variable ?? `field${idx + 1}`);
  const type = FORM_TYPE_MAP[String(f.type ?? 'INPUT').toLowerCase()] ?? 'INPUT';
  const rawOpts = f.staticOptions ?? f.options ?? [];
  const staticOptions = Array.isArray(rawOpts)
    ? rawOpts.map((o: any) => (typeof o === 'string'
        ? { label: o, value: o }
        : { label: String(o?.label ?? o?.value ?? ''), value: String(o?.value ?? o?.label ?? '') }))
    : [];
  const item: Record<string, any> = {
    label: String(f.label ?? code),
    code,
    type,
    required: Boolean(f.required),
  };
  if (staticOptions.length) item.staticOptions = staticOptions;
  if (f.defaultValue !== undefined && f.defaultValue !== null) item.defaultValue = String(f.defaultValue);
  return item;
}

/**
 * 字段映射归一化：
 * 1) {{node.field}} → ${node.field}
 * 2) 裸引用 node.field → ${node.field}（仅当前缀是已知节点 id，避免误伤普通文本）
 */
export function normalizeMappings(raw: any, nodeIds?: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    let str = String(v).replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, '${$1}');
    if (nodeIds && !str.includes('${')) {
      const head = str.split('.')[0];
      if (str.includes('.') && nodeIds.has(head)) str = '${' + str + '}';
    }
    out[String(k)] = str;
  }
  return out;
}

// ---------- 片段定义 ----------

/** 输入入口：同时支持文字录入与附件上传（Chatbot 必须含 fileIds） */
const INPUT_BOTH: Snippet = {
  id: 'input-both',
  name: '开始（文本+附件）',
  category: 'input',
  params: [
    { name: 'queryLabel', type: 'string', required: false, default: '直接录入的内容' },
    { name: 'fileLabel', type: 'string', required: false, default: '上传的附件' },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const n = node('start-pm', 'start', '开始', {
      inputs: [
        { name: 'query', type: 'string', required: false, description: p(params, 'queryLabel', '直接录入的内容') },
        { name: 'fileIds', type: 'array', required: false, description: p(params, 'fileLabel', '上传的附件') },
      ],
    });
    return { nodes: [n], edges: [], entry: 'start-pm', exits: [{ nodeId: 'start-pm', handle: 'source-0' }] };
  },
  validated: true,
  version: 1,
};

/** 逐附件 OCR + 合并材料：最易错的结构，一次验收复用 */
const OCR_COMBINE: Snippet = {
  id: 'ocr-combine',
  name: '逐附件OCR并合并',
  category: 'process',
  params: [
    { name: 'ocrWorkflowId', type: 'string', required: true },
    { name: 'ocrVersionId', type: 'string', required: false },
    { name: 'ocrVersionNumber', type: 'number', required: false },
    { name: 'ocrWorkflowName', type: 'string', required: false, default: 'artoo-获取文件ocr' },
    { name: 'combineScript', type: 'code', required: false, default: DEFAULT_COMBINE_SCRIPT },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const loop = node('loop-ocr', 'loop', '逐附件读取OCR', {
      loopType: 'data',
      arrayVariableName: '${start-pm.fileIds}',
      count: 1,
      workflowId: p(params, 'ocrWorkflowId', ''),
      versionId: p(params, 'ocrVersionId', ''),
      versionNumber: p(params, 'ocrVersionNumber', 1),
      workflowName: p(params, 'ocrWorkflowName', 'artoo-获取文件ocr'),
      trackLatest: true,
      inputParams: [
        { name: 'fileId', type: 'string', value: '${loop-ocr.loop.item}' },
        { name: 'userId', type: 'string', value: '${env.userId}' },
      ],
      outputVars: [{ name: 'result', sourceVar: 'result', type: 'string' }],
      breakCondition: { enabled: false, logic: 'and', rules: [] },
    }, 300, 0);
    const combine = node('script-combine', 'script', '合并材料', {
      inputParams: [
        { name: 'ocrResults', value: '${loop-ocr.result}' },
        { name: 'query', value: '${start-pm.query}' },
      ],
      outputParams: [
        { name: 'material', type: 'string' },
        { name: 'hasMaterial', type: 'string' },
        { name: 'preview', type: 'string' },
        { name: 'source', type: 'string' },
      ],
      script: p(params, 'combineScript', DEFAULT_COMBINE_SCRIPT),
    }, 600, 0);
    return {
      nodes: [loop, combine],
      edges: [edge('loop-ocr', 'script-combine')],
      entry: 'loop-ocr',
      exits: [{ nodeId: 'script-combine', handle: 'source-0' }],
    };
  },
  validated: true,
  version: 1,
};

/** 材料校验分流：condition + 缺料提示（ELSE 独立收尾，规避多入边） */
const GUARD_MATERIAL: Snippet = {
  id: 'guard-material',
  name: '材料是否可用（分流）',
  category: 'process',
  params: [
    { name: 'sourceRef', type: 'string', required: false, default: '${script-combine.hasMaterial}' },
    { name: 'missTip', type: 'string', required: false, default: '请先上传材料，或直接在提问中输入内容。' },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const cond = node('condition-material', 'condition', '材料是否可用', {
      conditions: [
        { rules: [{ variable: p(params, 'sourceRef', '${script-combine.hasMaterial}'), operator: 'equals', value: '1' }], logic: 'and' },
        { rules: [], logic: 'and' },
      ],
    }, 900, 0);
    const miss = node('reply-need-material', 'reply', '缺少材料提示', {
      content: p(params, 'missTip', '请先上传材料，或直接在提问中输入内容。'),
    }, 900, 400);
    return {
      nodes: [cond, miss],
      edges: [edge('condition-material', 'reply-need-material', 'source-1')],
      entry: 'condition-material',
      exits: [
        { nodeId: 'condition-material', handle: 'source-0' },
        { nodeId: 'reply-need-material', handle: 'source-0' },
      ],
    };
  },
  validated: true,
  version: 1,
};

/** 人工意图确认：DISPLAY 预览 + SELECT + TEXTAREA（可参数化字段） */
const HUMAN_CONFIRM: Snippet = {
  id: 'human-confirm',
  name: '人工意图确认',
  category: 'human',
  params: [
    { name: 'title', type: 'string', required: false, default: '意图确认' },
    { name: 'previewRef', type: 'string', required: false, default: '${script-combine.preview}' },
    { name: 'fields', type: 'json', required: false },
    { name: 'actionLabel', type: 'string', required: false, default: '开始处理' },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const formItems: any[] = [
      { label: '材料预览（前200字）', code: 'preview', type: 'DISPLAY', defaultValue: p(params, 'previewRef', '${script-combine.preview}') },
    ];
    const extra = p(params, 'fields', null);
    if (Array.isArray(extra)) {
      extra.forEach((f: any, i: number) => {
        const it = normalizeFormItem(f, i);
        if (it.code !== 'preview') formItems.push(it);
      });
    }
    const n = node('human-config', 'human', p(params, 'title', '意图确认'), {
      formItems,
      actions: [{ label: p(params, 'actionLabel', '开始处理'), value: 'confirm', variant: 'primary' }],
    }, 1200, 0);
    return { nodes: [n], edges: [], entry: 'human-config', exits: [{ nodeId: 'human-config', handle: 'source-0' }] };
  },
  validated: true,
  version: 1,
};

/** LLM 处理 + 脚本整理（标记格式输出，比 JSON 稳） */
const LLM_PROCESS: Snippet = {
  id: 'llm-process',
  name: 'LLM处理+整理',
  category: 'process',
  params: [
    { name: 'nodeId', type: 'string', required: false, default: 'llm-process' },
    { name: 'name', type: 'string', required: false, default: '大模型处理' },
    { name: 'systemPrompt', type: 'string', required: true },
    { name: 'userPrompt', type: 'string', required: true },
    { name: 'model', type: 'string', required: false },
    { name: 'temperature', type: 'number', required: false, default: 0.4 },
    { name: 'maxTokens', type: 'number', required: false, default: 8192 },
    { name: 'formatScript', type: 'code', required: false, default: DEFAULT_FORMAT_SCRIPT },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const llmId = p(params, 'nodeId', 'llm-process');
    const llm = node(llmId, 'llm', p(params, 'name', '大模型处理'), {
      model: p(params, 'model', ''),
      messages: [
        { role: 'system', content: p(params, 'systemPrompt', '') },
        { role: 'user', content: p(params, 'userPrompt', '') },
      ],
      modelParamValues: {
        temperature: { value: String(p(params, 'temperature', 0.4)), enabled: true },
        max_tokens: { value: String(p(params, 'maxTokens', 8192)), enabled: true },
      },
      responseFormat: { type: 'text' },
      errorStrategy: { type: 'continue' },
      replyMessage: { enabled: false },
    }, 1500, 0);
    const fmt = node('script-format', 'script', '整理结果', {
      inputParams: [{ name: 'llmOut', value: `\${${llmId}.result}` }],
      outputParams: [
        { name: 'optimizedBody', type: 'string' },
        { name: 'changeNotes', type: 'string' },
        { name: 'stats', type: 'string' },
      ],
      script: p(params, 'formatScript', DEFAULT_FORMAT_SCRIPT),
    }, 1800, 0);
    return {
      nodes: [llm, fmt],
      edges: [edge(llmId, 'script-format')],
      entry: llmId,
      exits: [{ nodeId: 'script-format', handle: 'source-0' }],
    };
  },
  validated: true,
  version: 1,
};

/** 会话小结（Markdown） */
const REPLY_SUMMARY: Snippet = {
  id: 'reply-summary',
  name: '会话小结',
  category: 'output',
  params: [
    { name: 'nodeId', type: 'string', required: false, default: 'reply-summary' },
    { name: 'content', type: 'string', required: true },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const id = p(params, 'nodeId', 'reply-summary');
    const n = node(id, 'reply', '小结', { content: p(params, 'content', '') }, 2100, 0);
    return { nodes: [n], edges: [], entry: id, exits: [{ nodeId: id, handle: 'source-0' }] };
  },
  validated: true,
  version: 1,
};

/** 文书渲染（Chatbot 专属；outputFileName 必须静态） */
const DOC_RENDER: Snippet = {
  id: 'doc-render',
  name: '文书渲染',
  category: 'output',
  params: [
    { name: 'nodeId', type: 'string', required: false, default: 'doc-render' },
    { name: 'templateId', type: 'string', required: true },
    { name: 'outputFileName', type: 'string', required: true },
    { name: 'fieldMappings', type: 'json', required: true },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const id = p(params, 'nodeId', 'doc-render');
    const n = node(id, 'doc_render', '渲染文件', {
      renderMode: 'variable_mapping',
      templateId: p(params, 'templateId', ''),
      outputFileName: p(params, 'outputFileName', '输出文件'),
      fieldMappings: normalizeMappings(p(params, 'fieldMappings', {}), new Set((_ctx.nodes ?? []).map(n => n.id))),
    }, 2400, 0);
    return { nodes: [n], edges: [], entry: id, exits: [{ nodeId: id, handle: 'source-0' }] };
  },
  validated: true,
  version: 1,
};

/** 完成提示 */
const REPLY_DONE: Snippet = {
  id: 'reply-done',
  name: '完成提示',
  category: 'output',
  params: [
    { name: 'nodeId', type: 'string', required: false, default: 'reply-done' },
    { name: 'content', type: 'string', required: true },
  ],
  build: (params, _ctx: SnippetContext): SnippetBuildResult => {
    const id = p(params, 'nodeId', 'reply-done');
    const n = node(id, 'reply', '完成提示', { content: p(params, 'content', '') }, 2700, 0);
    return { nodes: [n], edges: [], entry: id, exits: [{ nodeId: id, handle: 'source-0' }] };
  },
  validated: true,
  version: 1,
};

// ---------- 注册表 ----------

export const SNIPPETS: Snippet[] = [
  INPUT_BOTH,
  OCR_COMBINE,
  GUARD_MATERIAL,
  HUMAN_CONFIRM,
  LLM_PROCESS,
  REPLY_SUMMARY,
  DOC_RENDER,
  REPLY_DONE,
];

export class SnippetRegistry {
  private map = new Map<string, Snippet>();

  constructor(snippets: Snippet[] = SNIPPETS) {
    for (const s of snippets) this.map.set(s.id, s);
  }

  get(id: string): Snippet | undefined {
    return this.map.get(id);
  }

  has(id: string): boolean {
    return this.map.has(id);
  }

  /** 供规划器提示词使用的 id 列表（只允许选这些） */
  ids(): string[] {
    return [...this.map.keys()];
  }

  /** 已验证片段 */
  validatedIds(): string[] {
    return [...this.map.values()].filter(s => s.validated).map(s => s.id);
  }

  list(): Snippet[] {
    return [...this.map.values()];
  }
}
