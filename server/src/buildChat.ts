// ============================================================
// AgentFlow 对话式构建助手（多轮会话 · 纯规则引擎）
//  - 解析用户自然语言 → 结构化需求增量 patch（名称/编码/描述/输入/步骤/输出/类型/模型）
//  - 多轮上下文：每轮携带完整 requirement 快照 + 历史消息，基于最新快照做增量修改
//  - 不依赖任何外部模型：离线可用、可单测；所选模型由路由层解析并记入会话，
//    二期接入真实模型时只需替换本模块实现（接口形状不变）
// 纯函数模块（无 IO）
// ============================================================
import type { BuildRequirement, ReqClarification, ReqField, ReqOutput, ReqStep } from './types';
import { detectScenario, INTERROGATION_OUTLINE_SCENARIO, LEGAL_DESENSE_SCENARIO, PROSECUTION_REVIEW_SCENARIO, scenarioName, scenarioReply, scenarioRequirementPatch } from './buildScenarios';

const KNOWN_SCENARIOS = new Set([LEGAL_DESENSE_SCENARIO, PROSECUTION_REVIEW_SCENARIO, INTERROGATION_OUTLINE_SCENARIO]);

export interface ChatMessage { role: 'user' | 'assistant'; content: string }

export interface ChatTurnInput {
  /** 完整多轮历史（含最新用户消息） */
  messages: ChatMessage[];
  /** 当前需求快照（结构化表单的最新状态） */
  requirement: BuildRequirement | null;
}

/** 需求增量修改：仅包含要改的字段，UI 合并进表单 */
export interface ChatPatch {
  name?: string;
  code?: string;
  description?: string;
  appType?: BuildRequirement['appType'];
  visibility?: number;
  model?: string | null;
  modelName?: string | null;
  /** 标签名列表（模板「标签：…」行；客户端按名称匹配 2.0 标签 id 后落盘） */
  tagNames?: string[];
  inputs?: ReqField[];
  steps?: ReqStep[];
  interactions?: BuildRequirement['interactions'];
  outputs?: ReqOutput[];
  capabilities?: string[];
  expect?: Record<string, string>;
  /** 场景蓝图 id：命中后由场景编译器生成完整节点图（如 legal-doc-desense） */
  scenario?: string | null;
}

export interface ChatReply {
  reply: string;
  patch: ChatPatch | null;
  /** 快捷追问建议（UI 渲染为 chips） */
  suggestions: string[];
  /** 待澄清问题（LLM 识别出关键信息缺失时提出） */
  clarifications?: ReqClarification[];
}

/** 与 build.ts 节点类型一致的可选步骤种类（LLM 输出白名单） */
export const STEP_KINDS = [
  'manual', 'analyze', 'script', 'api', 'reply', 'judge', 'loop', 'subflow',
  'webhook', 'cron', 'parallel', 'aggregate', 'intent', 'react', 'render',
] as const;

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function parseOrdinal(s: string): number | null {
  const t = s.trim();
  if (/^\d+$/.test(t)) { const n = Number(t); return n >= 1 ? n : null; }
  if (/^[一二三四五六七八九十]$/.test(t)) return CN_NUM[t] ?? null;
  return null;
}

/** 步骤类型启发：根据描述关键词推断节点种类 */
function guessKind(text: string): string {
  const t = text.toLowerCase();
  if (/人工|确认|审批|复核/.test(t)) return 'manual';
  if (/判断|条件|是否|分支/.test(t)) return 'judge';
  if (/循环|遍历|重复/.test(t)) return 'loop';
  if (/子流程|子工作流/.test(t)) return 'subflow';
  if (/webhook|回调|HTTP\s*触发/i.test(t)) return 'webhook';
  if (/定时|周期|每天|每小时|每分钟|每个整点|cron/i.test(t)) return 'cron';
  if (/并行|并发|同时/.test(t)) return 'parallel';
  if (/聚合|汇合|汇总|合并分支/.test(t)) return 'aggregate';
  if (/意图|分类路由/.test(t)) return 'intent';
  if (/ReAct|自主推理|工具调用/i.test(t)) return 'react';
  if (/接口|调用|请求|api/.test(t)) return 'api';
  if (/脚本|计算|转换|脱敏/.test(t)) return 'script';
  if (/渲染|文书|word|文档/.test(t)) return 'render';
  if (/回复|输出|返回|生成|报告|结论/.test(t)) return 'reply';
  return 'analyze';
}

/** 清理步骤文本：去首尾空白与标点 */
function tidyStep(s: string): string {
  return s.replace(/^[，,、；;：:.\s]+/, '').replace(/[，,、；;：:.]+$/, '').trim();
}

/** 解析步骤列表：支持 第N步/步骤N 编号、先·再·然后·接着·最后 链式、分号/换行分隔 */
export function parseSteps(text: string): string[] {
  const numbered = text
    .replace(/(?:第\s*[一二三四五六七八九十\d]+步|步骤\s*[一二三四五六七八九十\d]*)[：:.\s]*/g, '|')
    .split(/(?:\||；|;|\n)/)
    .map(tidyStep)
    .filter(Boolean);
  if (numbered.length >= 2) return numbered;
  const chained = text
    .replace(/(?:第\s*[一二三四五六七八九十\d]+步|步骤\s*[一二三四五六七八九十\d]*)[：:.\s]*/g, '')
    .replace(/(?:先|再|然后|接着|最后|其次|首先)[：:，,\s]*/g, '|')
    .split(/(?:\||；|;|\n)/)
    .map(tidyStep)
    .filter(Boolean);
  if (chained.length >= 2) return chained;
  const byPeriod = text.split(/[。]\s*/).map(tidyStep).filter(Boolean);
  if (byPeriod.length >= 2) return byPeriod;
  return [tidyStep(text)].filter(Boolean);
}

/** 解析逗号/顿号分隔的列表项，去掉尾部标点 */
function parseList(text: string): string[] {
  return text
    .split(/[、，,；;\/\n]+/)
    .map(s => s.trim().replace(/[。！!?？]+$/, ''))
    .filter(Boolean);
}

function makeSteps(text: string): ReqStep[] {
  return parseSteps(text).map((t, i) => ({ id: `s${i + 1}`, title: t, kind: guessKind(t), detail: t }));
}

function makeInputs(text: string): ReqField[] {
  return parseList(text).map(item => {
    // 支持「名称（类型）」或「名称: 说明」写法
    const m = item.match(/^([^（(：:]+)[（(]([^）)]+)[）)]/);
    if (m) return { name: m[1].trim(), type: m[2].trim(), required: true };
    const kv = item.match(/^([^：:]+)[：:](.+)/);
    if (kv) return { name: kv[1].trim(), type: 'string', required: true, description: kv[2].trim() };
    return { name: item, type: 'string', required: true };
  });
}

function makeOutputs(text: string): ReqOutput[] {
  return parseList(text).map(item => {
    const kv = item.match(/^([^：:]+)[：:](.+)/);
    return kv ? { name: kv[1].trim(), description: kv[2].trim() } : { name: item };
  });
}

function cleanTail(s: string): string {
  return s.trim().replace(/[。！!?？，,、；;]+$/, '').replace(/^(?:是|为|：|:)[：:\s]*/, '').trim();
}

/** 用户消息意图（顺序即优先级） */
type Intent =
  | 'help' | 'reset'
  | 'template'
  | 'removeStep' | 'modifyStep'
  | 'name' | 'code' | 'appType' | 'model'
  | 'steps' | 'inputs' | 'outputs' | 'description'
  | 'create' | 'fallback';

/** 结构化模板（模式/名称/编号/类型/描述/标签 + 要求）解析；至少命中 2 个字段行才视为模板 */
export function parseTemplate(text: string): { patch: ChatPatch; requirements: string[] } | null {
  const kv: Record<string, string> = {};
  const reqItems: string[] = [];
  let inReq = false;
  for (const raw of text.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(模式|名称|编号|编码|类型|可见性|描述|标签)\s*[：:]\s*(.+)$/);
    if (m) { kv[m[1]] = m[2].trim(); inReq = false; continue; }
    const rm = line.match(/^要求\s*[：:]\s*(.*)$/);
    if (rm) { inReq = true; if (rm[1].trim()) reqItems.push(rm[1].trim()); continue; }
    if (inReq && /^[（(]?\d+\s*[)）、.、：:]\s*/.test(line)) {
      reqItems.push(line.replace(/^[（(]?\d+\s*[)）、.、：:]\s*/, '').trim());
    }
  }
  if (Object.keys(kv).length < 2) return null;
  const patch: ChatPatch = {};
  const mode = (kv['模式'] ?? '').toLowerCase();
  if (/chatbot|对话|聊天/.test(mode)) patch.appType = 'chatbot';
  else if (/workflow|工作流/.test(mode)) patch.appType = 'workflow';
  else if (/subagent|子智能体|子代理|智能体/.test(mode)) patch.appType = 'subagent';
  if (kv['名称']) patch.name = cleanTail(kv['名称']).slice(0, 60);
  const code = (kv['编号'] ?? kv['编码'] ?? '').trim();
  if (code && /^[a-zA-Z_][a-zA-Z0-9_-]{0,40}$/.test(code)) patch.code = code;
  const scope = kv['类型'] ?? kv['可见性'];
  if (scope) {
    if (/共享|公开/.test(scope)) patch.visibility = 1;
    else if (/私有|仅自己|本人/.test(scope)) patch.visibility = 0;
  }
  if (kv['描述']) patch.description = cleanTail(kv['描述']).slice(0, 300);
  if (kv['标签']) patch.tagNames = (kv['标签'] as string).split(/[，,、\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 10);
  return { patch, requirements: reqItems };
}

function appTypeLabel(appType: BuildRequirement['appType']): string {
  return appType === 'workflow' ? 'WorkFlow 工作流' : appType === 'chatbot' ? 'Chatbot 对话式' : 'SubAgent 子智能体';
}

function detectIntent(text: string, req: BuildRequirement | null): Intent {
  if (/^(你好|您好|嗨|哈喽)/.test(text.trim()) || /^(hi|hello)[\s!?。！,，]/.test(text.trim().toLowerCase()) || /^(帮助|怎么用|你能做什么|能做什么|你会做什么|有什么功能|说明)/.test(text.trim())) return 'help';
  if (/重置|重新开始|清空(对话|会话|需求)|从零开始|新建一个/.test(text)) return 'reset';
  if (parseTemplate(text)) return 'template';
  if (/(?:删除|移除|去掉|删掉)\s*第?\s*[一二三四五六七八九十\d]+\s*步/.test(text)) return 'removeStep';
  if (/(?:修改|更改|调整|改成?|把)\s*第?\s*[一二三四五六七八九十\d]+\s*步/.test(text)) return 'modifyStep';
  if (/^(?:名称|名字|叫|标题)|(?:名称|名字)(?:改成|改为|设为|设置成|设定为|是|为|叫做?)/.test(text)) return 'name';
  if (/(?:编码|code)[：:，,\s]*(?:改成|改为|设成|设定为|是|为)?/.test(text) && /[a-zA-Z_][a-zA-Z0-9_-]{0,40}/.test(text)) return 'code';
  if (/^(?:类型|应用类型)[：:，,\s]*/.test(text.trim()) || /(?:应用类型|类型)(?:改成|改为|是|为|换成)/.test(text) || /(?:做成|改为|改成)(?:一个|个|成)?\s*(chatbot|对话|聊天|工作流|workflow|subagent|子代理)/i.test(text)) return 'appType';
  if (/(?:模型|model)\s*(?:换成|改成|改为|用|使用|选)?\s*[^\s，,。！!?？]{1,40}/.test(text) && /模型|model/i.test(text)) return 'model';
  if (/(?:用途|功能|职责|描述|干什么|主要功能)[：:是]?/.test(text)) return 'description';
  if (/(?:我想|帮我|请)(?:做一个|做个|建一个|建个|创建一个|创建个)/.test(text) || (!req?.name && /(?:做一个|做个|创建)/.test(text))) return 'create';
  if (/第\s*[一二三四五六七八九十\d]+步|步骤\s*[一二三四五六七八九十\d]|先.{1,40}(?:再|然后|接着)|执行流程|流程[：:是]/.test(text)) return 'steps';
  if (/(?:输入|入参|参数|需要用户提供)[：:是]?/.test(text)) return 'inputs';
  if (/(?:输出|产出|返回)(?:结果|结论|报告)?[：:是]?/.test(text)) return 'outputs';
  return 'fallback';
}

/** 从「做一个 X」中抽取应用名称 */
function extractCreateName(text: string): string | null {
  const m = text.match(/(?:我想|帮我|请)?(?:做一个|做个|建一个|建个|创建一个|创建个|要一个)\s*([^，。,；;！!?？：:]+)/);
  if (!m) return null;
  return cleanTail(m[1]).slice(0, 50) || null;
}

const DEFAULT_SUGGESTIONS = ['帮我起个名字', '补充用途说明', '添加步骤：调用案件接口', '设置输入参数', '改成工作流类型'];

/**
 * 对话构建核心：基于最新用户消息 + 需求快照，产出回复与增量 patch。
 * 多轮：历史消息仅用于语境；每次修改都基于最新 requirement 快照增量合并。
 */
/** 完整建流需求且信息量足够（附件/文件/渲染或 ≥4 条编号要求）时才启用场景蓝图，
 *  避免把只有一句「材料脱敏 + 找法规」的轻量模板误判为完整验收场景。 */
function isRichScenarioRequest(text: string, scenarioId: string | null): boolean {
  if (!scenarioId) return false;
  if (scenarioId === PROSECUTION_REVIEW_SCENARIO) {
    return text.length >= 200 && /评查/.test(text) && /起诉书/.test(text);
  }
  if (scenarioId === INTERROGATION_OUTLINE_SCENARIO) {
    return text.length >= 200 && /讯问/.test(text) && /提纲/.test(text);
  }
  const numbered = (text.match(/(?:^|\n)\s*\d+[、.．]/g) ?? []).length;
  const rich = /附件|上传|文件|渲染|在线编辑器/.test(text) || numbered >= 4;
  return /(构建|搭建|创建|做一个|新建)/.test(text) && /(模式|名称|编号|要求)/.test(text) && rich;
}

/** 从结构化提示词中抽取名称/编号/描述/标签/模式/权限（兼容「名称：X」与「【名称】X」） */
function scenarioMetaPatch(text: string): ChatPatch {
  const p: ChatPatch = {};
  // 字段值截止到下一个字段标签（支持用户把「模式/名称/编号/…」粘在一行的情况）
  const LABELS = '模式|名称|编号|编码|类型|描述|标签|要求|提醒';
  const pick = (label: string) => {
    const re = new RegExp(`(?:【${label}】|${label}\\s*[：:])[ \\t]*([^\\n【]+?)(?=\\s*【|\\s*(?:${LABELS})\\s*[：:]|$)`);
    return re.exec(text)?.[1]?.trim();
  };
  const name = pick('名称');
  const rawCode = pick('编号') ?? pick('编码');
  const code = rawCode && /^[A-Za-z][A-Za-z0-9_-]*$/.test(rawCode) ? rawCode : undefined;
  const desc = pick('描述');
  const tag = pick('标签');
  if (name) p.name = name.replace(/[，,。；;\s]+$/, '').slice(0, 80);
  if (code) p.code = code.slice(0, 80);
  if (desc) p.description = desc.slice(0, 300);
  if (tag) p.tagNames = tag.split(/[、,，]/).map(t => t.trim()).filter(Boolean).slice(0, 10);
  if (/Chatbot|聊天/i.test(text)) p.appType = 'chatbot';
  if (/共享/.test(text)) p.visibility = 1;
  return p;
}

/** 场景命中：生成可读补丁 + 说明（供 buildChatReply 与路由层共用，保证两条路径一致） */
export function buildScenarioChatReply(text: string, scenarioId: string): { patch: ChatPatch; reply: string } {
  const p: ChatPatch = { ...scenarioRequirementPatch(scenarioId), ...scenarioMetaPatch(text) };
  const rawCode = (/(?:【编号】|编号\s*[：:]|编码\s*[：:])[ \t]*([^\n【]+?)(?=\s*【|\s*(?:模式|名称|编号|编码|类型|描述|标签|要求|提醒)\s*[：:]|$)/.exec(text)?.[1] ?? '').trim();
  const codeTip = rawCode && !p.code
    ? `\n\n注意：「编号」需要是英文（字母开头，可含数字/下划线/中划线），「${rawCode}」暂时没记入。`
    : '';
  return {
    patch: p,
    reply: `已按「${scenarioName(scenarioId)}」场景蓝图补全需求，可在右侧核对后继续生成。\n\n${scenarioReply(scenarioId)}${codeTip}`,
  };
}

export function buildChatReply(input: ChatTurnInput): ChatReply {
  const req = input.requirement ?? null;
  const last = [...input.messages].reverse().find(m => m.role === 'user');
  const text = (last?.content ?? '').trim();
  if (!text) return { reply: '请告诉我你想构建或修改什么，比如「帮我做一个文书审查助手」。', patch: null, suggestions: DEFAULT_SUGGESTIONS };

  // 完整建流需求 + 场景命中：直接走场景蓝图，避免被「描述/要求」等字段意图截断成单字段 patch
  const scenarioId = detectScenario(text);
  if (isRichScenarioRequest(text, scenarioId)) {
    const r = buildScenarioChatReply(text, scenarioId!);
    return {
      reply: r.reply,
      patch: r.patch,
      suggestions: [
        '查看计划预览',
        scenarioId === PROSECUTION_REVIEW_SCENARIO ? '生成两份文书'
          : scenarioId === INTERROGATION_OUTLINE_SCENARIO ? '查看双向梳理表节点' : '补充脱敏强度选项',
        '生成节点图',
      ],
    };
  }

  const intent = detectIntent(text, req);

  switch (intent) {
    case 'help': {
      return {
        reply:
          `我是 AgentFlow 构建助手，可以陪你多轮对话把工作流一步步搭出来。你可以直接对我说：\n\n` +
          `• 新建：「帮我做一个文书审查助手」\n` +
          `• 改需求：「名字改成 XX」「用途是：上传文书并输出审查结论」\n` +
          `• 改流程：「流程：先调用案件接口，再让大模型分析，最后输出结论」「删除第 2 步」「把第 1 步改成人工确认」\n` +
          `• 输入输出：「输入：案件编号」「输出：审查报告」\n` +
          `• 类型与模型：「改成工作流类型」「模型用 DeepSeek-V3」\n\n` +
          `也可以直接发结构化模板（模式/名称/编号/类型/描述/标签 + 要求），点输入框下方「模板」即可填入示例，我会一次解析并填入表单。\n\n` +
          `提醒：意图不明确时我会追问，请补充完善；需要人工把关的环节，说「把第 X 步改成人工确认」即可用人工交互节点。每次修改先落到「定义需求」表单，确认后再点「生成节点图」。`,
        patch: null,
        suggestions: ['帮我做一个文书审查助手', '用模板格式描述需求', '添加步骤：调用案件接口', '输出：审查报告'],
      };
    }
    case 'reset': {
      return {
        reply: '好的，准备重新开始。点上方「重置对话」即可清空会话；如需全新需求，也可以在「构建任务」页新建一个任务。',
        patch: null,
        suggestions: ['帮我做一个公文撰写助手'],
      };
    }
    case 'template': {
      const t = parseTemplate(text)!;
      const p = t.patch;
      const parts: string[] = [];
      if (p.appType) parts.push(appTypeLabel(p.appType));
      if (p.name) parts.push(`名称「${p.name}」`);
      if (p.code) parts.push(`编码 ${p.code}`);
      if (p.visibility != null) parts.push(`共享范围 ${p.visibility === 1 ? '共享' : '私有'}`);
      if (p.description) parts.push('用途说明');
      const rawCode = /(?:编号|编码)\s*[：:]\s*(\S+)/.exec(text)?.[1] ?? '';
      const codeInvalid = !!rawCode && !p.code;
      const reqTips = t.requirements.length
        ? `\n\n「要求」里的 ${t.requirements.length} 条我理解为构建要点，不会直接当作流程步骤。请把具体执行流程告诉我，例如「流程：先上传文件，再脱敏处理，最后输出脱敏小结」。需要人工把关的环节，说「把第 X 步改成人工确认」即可。`
        : '';
      const sug: string[] = [];
      if (t.requirements.length) sug.push('流程：上传文件，再脱敏处理，最后输出脱敏小结');
      sug.push('把第 1 步改成人工确认', '补充输入参数', '输出：脱敏小结');
      return {
        reply:
          `已按结构化模板解析出需求：${parts.length ? parts.join('、') : '（模板字段较少，请补充更多信息）'}。` +
          (codeInvalid ? `\n\n注意：「编号」需要是英文（字母开头，可含数字/下划线/中划线），「${rawCode}」暂时没记入，请再告诉我一个英文编码。` : '') +
          (reqTips || '\n\n若信息齐全，点「应用修改」后即可生成节点图。'),
        patch: p,
        suggestions: codeInvalid ? [`编码 ${(p.name ?? 'my_app').replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]/g, '_').slice(0, 30).toLowerCase() || 'my_app'}`, ...sug] : sug,
      };
    }
    case 'removeStep': {
      const m = text.match(/(?:删除|移除|去掉|删掉)\s*第?\s*([一二三四五六七八九十\d]+)\s*步/);
      const n = m ? parseOrdinal(m[1]) : null;
      if (!n) return { reply: '我没有看懂要删除哪一步，请说「删除第 2 步」这样的格式。', patch: null, suggestions: ['删除第 1 步'] };
      const steps = req?.steps ?? [];
      if (n > steps.length) {
        return { reply: `当前只有 ${steps.length} 步，没有第 ${n} 步可删。`, patch: null, suggestions: steps.length ? ['删除第 1 步'] : DEFAULT_SUGGESTIONS };
      }
      const removed = steps[n - 1];
      const next = steps.filter((_, i) => i !== n - 1).map((s, i) => ({ ...s, id: `s${i + 1}` }));
      return {
        reply: `已删除第 ${n} 步「${removed.title}」。当前流程剩 ${next.length} 步，点「应用修改」后可在表单里核对。`,
        patch: { steps: next },
        suggestions: next.length ? [`把第 ${Math.min(1, next.length)} 步改成人工确认`, '添加步骤：输出结论'] : ['添加步骤：调用案件接口'],
      };
    }
    case 'modifyStep': {
      const m = text.match(/(?:修改|更改|调整|改成?|把)\s*第?\s*([一二三四五六七八九十\d]+)\s*步\s*(?:为|成|改成|：|:)?\s*(.+)/);
      if (!m) return { reply: '我没有看懂要改哪一步，请说「把第 2 步改成调用案件接口」。', patch: null, suggestions: ['把第 1 步改成人工确认'] };
      const n = parseOrdinal(m[1]);
      const newTitle = cleanTail(m[2]).slice(0, 100);
      const steps = req?.steps ?? [];
      if (!n || n > steps.length) {
        return { reply: `当前只有 ${steps.length} 步，请指定 1~${steps.length} 之间的步骤。`, patch: null, suggestions: [] };
      }
      const next = steps.map((s, i) => (i === n - 1 ? { ...s, title: newTitle, kind: guessKind(newTitle), detail: newTitle } : s));
      return {
        reply: `已把第 ${n} 步改为「${newTitle}」（识别为 ${guessKind(newTitle)} 类型节点）。`,
        patch: { steps: next },
        suggestions: ['再添加一步', '输出：审查报告'],
      };
    }
    case 'name': {
      const m =
        text.match(/(?:名称|名字|叫|标题)(?:改成|改为|设为|设置成|设定为|是|为|叫做?)[：:，,\s]*(.+)/) ||
        text.match(/^(?:名称|名字|标题)[：:，,\s]*(.+)/);
      if (!m) return { reply: '我没有听懂新名称，请说「名字改成 XX」。', patch: null, suggestions: ['帮我起个名字'] };
      const name = cleanTail(m[1]).slice(0, 60);
      return {
        reply: `好的，应用名称改为「${name}」。` + (!req?.code ? ` 建议再告诉我一个英文编码（如「${(req?.code || name).replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]/g, '_').slice(0, 30).toLowerCase() || 'my_app'}」），发布时 2.0 需要唯一编码。` : ''),
        patch: { name },
        suggestions: ['补充用途说明', `编码 ${req?.code || 'my_app'}`, '添加步骤：调用案件接口'],
      };
    }
    case 'code': {
      const m = text.match(/(?:编码|code)[：:，,\s]*(?:改成|改为|设成|设定为|是|为)?[：:，,\s]*([a-zA-Z_][a-zA-Z0-9_-]{0,40})/i);
      if (!m) return { reply: '编码需要是英文（字母开头，可含数字、下划线、中划线），如「wenshu_review」。', patch: null, suggestions: [] };
      const code = m[1];
      return {
        reply: `好的，编码设为「${code}」。发布时若提示编码已存在，回来改一个即可。`,
        patch: { code },
        suggestions: ['补充用途说明', '添加步骤：调用案件接口'],
      };
    }
    case 'appType': {
      const m = text.match(/(chatbot|对话|聊天|工作流|workflow|subagent|子代理|子智能体|智能体)/i);
      const kind = (m?.[1] ?? '').toLowerCase();
      const map: Record<string, BuildRequirement['appType']> = { chatbot: 'chatbot', 对话: 'chatbot', 聊天: 'chatbot', workflow: 'workflow', 工作流: 'workflow', subagent: 'subagent', 子代理: 'subagent', 子智能体: 'subagent', 智能体: 'subagent' };
      const appType = map[kind];
      if (!appType) return { reply: '支持三种应用类型：Chatbot（对话式）、WorkFlow（工作流）、SubAgent（子智能体）。请说明要改成哪一种。', patch: null, suggestions: ['改成工作流类型', '改成 Chatbot'] };
      return {
        reply: `已把应用类型改为 ${appTypeLabel(appType)}。`,
        patch: { appType },
        suggestions: ['补充用途说明', '添加步骤：调用案件接口'],
      };
    }
    case 'model': {
      const m = text.match(/(?:模型|model)\s*(?:换成|改成|改为|用|使用|选)?\s*([^\s，,。！!?？]{1,40})/i);
      if (!m) return { reply: '请说明要用哪个模型，例如「模型用 DeepSeek-V3」（候选来自系统配置里的模型节点）。', patch: null, suggestions: ['模型用 DeepSeek-V3'] };
      const modelName = cleanTail(m[1]);
      return {
        reply: `好的，大模型选用「${modelName}」。我会在系统配置的模型节点中查找同名配置；若没找到，会提示你先去添加模型。`,
        patch: { modelName },
        suggestions: ['补充用途说明', '添加步骤：调用案件接口'],
      };
    }
    case 'steps': {
      const steps = makeSteps(text.replace(/^(?:流程|执行流程|怎么做|步骤)[：:是，,\s]*/, ''));
      const lines = steps.map((s, i) => `${i + 1}. ${s.title}（${s.kind}）`).join('\n');
      return {
        reply: `已整理流程为 ${steps.length} 步：\n${lines}\n\n点「应用修改」后可在表单里调整每一步的类型与说明。`,
        patch: { steps },
        suggestions: [`把第 ${Math.min(1, steps.length)} 步改成人工确认`, '设置输入参数', '输出：审查报告'],
      };
    }
    case 'inputs': {
      const m = text.match(/(?:输入|入参|参数|需要用户提供)[：:是]?\s*(.+)/);
      if (!m) return { reply: '请说明输入项，如「输入：案件编号，材料类型」。', patch: null, suggestions: ['输入：案件编号'] };
      const inputs = makeInputs(m[1]);
      return {
        reply: `已设置 ${inputs.length} 个输入项：${inputs.map(i => i.name).join('、')}。`,
        patch: { inputs },
        suggestions: ['添加步骤：调用案件接口', '输出：审查报告'],
      };
    }
    case 'outputs': {
      const m = text.match(/(?:输出|产出|返回)(?:结果|结论|报告)?[：:是]?\s*(.+)/);
      if (!m) return { reply: '请说明输出物，如「输出：审查报告，问题清单」。', patch: null, suggestions: ['输出：审查报告'] };
      const outputs = makeOutputs(m[1]);
      return {
        reply: `已设置 ${outputs.length} 个输出物：${outputs.map(o => o.name).join('、')}。`,
        patch: { outputs },
        suggestions: ['添加步骤：调用案件接口', '改成工作流类型'],
      };
    }
    case 'description': {
      const m = text.match(/(?:用途|功能|职责|描述|做什么|干什么|主要功能)[：:是]?\s*(.+)/);
      if (!m) return { reply: '请说明用途，如「用途：上传文书并输出审查结论」。', patch: null, suggestions: ['用途：上传文书并输出审查结论'] };
      const description = cleanTail(m[1]).slice(0, 300);
      return {
        reply: `已补充用途说明：「${description.slice(0, 60)}${description.length > 60 ? '…' : ''}」。这段描述会写进每个大模型节点的系统提示。`,
        patch: { description },
        suggestions: ['添加步骤：调用案件接口', '设置输入参数'],
      };
    }
    case 'create': {
      const name = extractCreateName(text);
      if (!name) {
        return {
          reply: '我没有听懂要构建什么。可以试着说「帮我做一个文书审查助手」，或直接发结构化模板（点输入框下方「模板」填入：模式/名称/编号/类型/描述 + 要求）。',
          patch: null,
          suggestions: ['帮我做一个文书审查助手', '用模板格式描述需求', '添加步骤：调用案件接口'],
        };
      }
      const patch: ChatPatch = { name };
      // 去掉「做一个XX：」前缀后再拆流程，避免名称混入步骤
      const flowPart = text.replace(/^(?:我想|帮我|请)?(?:做一个|做个|建一个|建个|创建一个|创建个)[^：:]*[：:]\s*/, '');
      if (/先|再|然后|第\s*[一二三四五六七八九十\d]+步/.test(flowPart)) patch.steps = makeSteps(flowPart);
      return {
        reply:
          `好的，我来帮你构建「${name}」${patch.steps ? `，初步拆出 ${patch.steps.length} 步流程` : ''}。已填入「定义需求」表单。\n\n` +
          `为了构建得准，再补充两点：\n` +
          `• 用途说明（会写进每个大模型节点的系统提示），如「用途：上传文书并输出审查结论」\n` +
          `• 英文编码，发布到 2.0 时必需，如「编码 review_assist」\n` +
          (patch.steps ? '' : `• 执行流程，如「流程：先调用案件接口，再让大模型分析」\n`) +
          `\n需要人工把关的环节，随时说「把第 X 步改成人工确认」；意图不明确的地方我会继续追问。`,
        patch,
        suggestions: ['补充用途说明', patch.steps ? '设置输入参数' : '添加步骤：调用案件接口', '输出：审查报告', '设置编码（英文必填）'],
      };
    }
    default: {
      const missing: string[] = [];
      const sug: string[] = [];
      if (!req?.name) { missing.push('应用名称'); sug.push('帮我做一个文书审查助手'); }
      if (!req?.description) { missing.push('用途说明'); sug.push('用途：上传文书并输出审查结论'); }
      if (!req?.steps?.length) { missing.push('执行流程'); sug.push('添加步骤：调用案件接口'); }
      if (missing.length) {
        return {
          reply:
            `我暂时没听懂这句话。为了构建得准确，还需要明确：${missing.join('、')}。\n\n` +
            `可以一条条告诉我，也可以直接发结构化模板（点输入框下方「模板」填入示例），我会一次解析并填入表单；意图不明确时也可以继续问我。`,
          patch: null,
          suggestions: [...sug.slice(0, 3), '用模板格式描述需求'],
        };
      }
      const has = req ? [req.name && '名称', req.code && '编码', req.description && '用途', req.steps.length && `${req.steps.length} 步流程`, req.inputs.length && '输入', req.outputs.length && '输出'].filter(Boolean).join('、') : '';
      return {
        reply:
          `我暂时没听懂这句话，试着换个说法：\n\n` +
          `• 「名字改成 XX」「编码 wenshu_review」\n` +
          `• 「流程：先调用案件接口，再让大模型分析，最后输出结论」\n` +
          `• 「输入：案件编号」「输出：审查报告」「用途：……」\n` +
          (has ? `\n当前需求已填写：${has}。` : `\n当前需求还是空的，可以从「帮我做一个 XX 助手」开始。`),
        patch: null,
        suggestions: ['帮我做一个文书审查助手', '添加步骤：调用案件接口', '设置输入参数'],
      };
    }
  }
}

// ============================================================
// M0：LLM 需求抽取（严格 JSON） + 规则回退
//  - 模型只负责把自然语言转成需求增量；编译器仍为确定性模板编译
//  - 解析失败/超时/输出不合规时由路由层回退到 buildChatReply（engine='rules'）
// ============================================================

const TYPE_ALLOW = new Set(['string', 'number', 'boolean', 'array', 'file', 'object']);
const FORM_TYPE_ALLOW = new Set(['TEXT', 'TEXTAREA', 'NUMBER', 'SELECT', 'DATE', 'DATETIME', 'SWITCH', 'UPLOAD']);

function str(v: unknown, max = 300): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function strList(v: unknown, max = 20): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(x => str(x, 120)).filter(Boolean).slice(0, max);
}

/** 将模型返回的 specPatch 规整为白名单结构，防止注入非预期字段 */
export function normalizeChatPatch(raw: unknown): ChatPatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const p: ChatPatch = {};
  const name = str(r.name, 60);
  if (name) p.name = name;
  const code = str(r.code, 41);
  if (code && /^[a-zA-Z_][a-zA-Z0-9_-]{0,40}$/.test(code)) p.code = code;
  const desc = str(r.description, 300);
  if (desc) p.description = desc;
  const appType = str(r.appType, 20).toLowerCase();
  if (appType === 'workflow' || appType === 'chatbot' || appType === 'subagent') p.appType = appType;
  if (r.visibility === 0 || r.visibility === 1) p.visibility = r.visibility;
  if (r.model === null) p.model = null;
  else { const m = str(r.model, 80); if (m) p.model = m; }
  const modelName = str(r.modelName, 80);
  if (modelName) p.modelName = modelName;
  const tagNames = strList(r.tagNames, 10);
  if (tagNames.length) p.tagNames = tagNames;

  if (Array.isArray(r.inputs)) {
    const inputs: ReqField[] = [];
    for (const it of r.inputs.slice(0, 30)) {
      if (!it || typeof it !== 'object') continue;
      const o = it as Record<string, unknown>;
      const n = str(o.name, 60);
      if (!n) continue;
      const t = str(o.type, 30).toLowerCase();
      inputs.push({ name: n, type: TYPE_ALLOW.has(t) ? t : 'string', required: o.required !== false, description: str(o.description ?? (o as any).desc, 200) || undefined });
    }
    if (inputs.length) p.inputs = inputs;
  }

  if (Array.isArray(r.steps)) {
    const steps: ReqStep[] = [];
    for (const it of r.steps.slice(0, 40)) {
      if (!it || typeof it !== 'object') continue;
      const o = it as Record<string, unknown>;
      const title = str(o.title, 100);
      if (!title) continue;
      const kind = str(o.kind, 20).toLowerCase();
      steps.push({
        id: `s${steps.length + 1}`, title,
        kind: (STEP_KINDS as readonly string[]).includes(kind) ? kind : guessKind(title),
        detail: str(o.detail, 300) || title,
      });
    }
    if (steps.length) p.steps = steps;
  }

  if (Array.isArray(r.interactions)) {
    const interactions: BuildRequirement['interactions'] = [];
    for (const it of r.interactions.slice(0, 10)) {
      if (!it || typeof it !== 'object') continue;
      const o = it as Record<string, unknown>;
      const title = str(o.title, 100);
      if (!title) continue;
      const fields: BuildRequirement['interactions'][number]['fields'] = [];
      if (Array.isArray(o.fields)) {
        for (const f of o.fields.slice(0, 20)) {
          if (!f || typeof f !== 'object') continue;
          const fo = f as Record<string, unknown>;
          const label = str(fo.label, 60);
          if (!label) continue;
          const ft = str(fo.type, 20).toUpperCase();
          const code = str(fo.code, 60).replace(/[^\w.-]/g, '_') || `f_${fields.length + 1}`;
          const options = Array.isArray(fo.options)
            ? fo.options.slice(0, 20).map((op: any) => ({ label: str(op?.label ?? op?.value, 60), value: str(op?.value ?? op?.label, 60) })).filter(x => x.label && x.value)
            : undefined;
          fields.push({ label, code, type: FORM_TYPE_ALLOW.has(ft) ? ft : (options?.length ? 'SELECT' : 'TEXT'), required: fo.required !== false, options });
        }
      }
      if (fields.length) interactions.push({ title, fields });
    }
    if (interactions.length) p.interactions = interactions;
  }

  if (Array.isArray(r.outputs)) {
    const outputs: ReqOutput[] = [];
    for (const it of r.outputs.slice(0, 20)) {
      if (typeof it === 'string') { const n = str(it, 60); if (n) outputs.push({ name: n }); continue; }
      if (!it || typeof it !== 'object') continue;
      const o = it as Record<string, unknown>;
      const n = str(o.name, 60);
      if (n) outputs.push({ name: n, description: str(o.description, 200) || undefined });
    }
    if (outputs.length) p.outputs = outputs;
  }

  const capabilities = strList(r.capabilities, 8);
  if (capabilities.length) p.capabilities = capabilities;
  const scenario = str(r.scenario, 60);
  if (KNOWN_SCENARIOS.has(scenario)) p.scenario = scenario;
  if (r.expect && typeof r.expect === 'object' && !Array.isArray(r.expect)) {
    const expect: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.expect as Record<string, unknown>).slice(0, 10)) {
      const key = str(k, 60);
      const val = str(v, 100);
      if (key && val) expect[key] = val;
    }
    if (Object.keys(expect).length) p.expect = expect;
  }
  return Object.keys(p).length ? p : null;
}

export function normalizeClarifications(raw: unknown): ReqClarification[] {
  if (!Array.isArray(raw)) return [];
  const out: ReqClarification[] = [];
  for (const it of raw.slice(0, 5)) {
    if (typeof it === 'string') {
      const q = str(it, 200);
      if (q) out.push({ id: `c${out.length + 1}`, question: q });
      continue;
    }
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const q = str(o.question ?? o.q, 200);
    if (q) out.push({ id: str(o.id, 20) || `c${out.length + 1}`, question: q });
  }
  return out;
}

/** 从模型文本抽取 JSON（容忍 ```json 围栏、前后解释文字） */
function extractJsonObject(text: string): any | null {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

/** 解析模型回复；不合规返回 null（路由层回退规则引擎） */
export function parseChatModelReply(text: string): ChatReply | null {
  const obj = extractJsonObject(text);
  if (!obj || typeof obj !== 'object') return null;
  const reply = str(obj.reply, 2000);
  const patch = normalizeChatPatch(obj.specPatch ?? obj.patch);
  const clarifications = normalizeClarifications(obj.clarifications);
  const suggestions = strList(obj.suggestions, 5);
  if (!reply && !patch && !clarifications.length) return null;
  return {
    reply: reply || (patch ? '已按你的描述更新需求，请核对右侧表单。' : '需要你补充一些信息后我才能继续。'),
    patch,
    suggestions: suggestions.length ? suggestions : DEFAULT_SUGGESTIONS.slice(0, 3),
    clarifications,
  };
}

/** 构造 LLM 抽取提示词（控制长度：现场小模型上下文有限，但必须保证最后一条用户消息不被截断） */
export function buildLlmChatPrompt(messages: ChatMessage[], requirement: BuildRequirement | null): string {
  const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  // 历史只保留最近 2 轮，且每条 200 字；当前用户消息单独放、最多 800 字并放在最后，避免被整体截断。
  const history = messages.slice(0, -1).slice(-2).map(m => `${m.role === 'user' ? '用户' : '助手'}：${m.content.slice(0, 200)}`).join('\n');
  const snap = requirement ? [
    requirement.appType, requirement.name,
    `输入:${(requirement.inputs ?? []).map(i => i.name).join(',') || '无'}`,
    `步骤:${(requirement.steps ?? []).map(s => s.title).join('/') || '无'}`,
    `输出:${(requirement.outputs ?? []).map(o => o.name).join(',') || '无'}`,
  ].filter(Boolean).join('；').slice(0, 300) : '空';
  const userLine = `用户：${lastUser.slice(0, 600)}`;
  const head = ([
    '你是 AgentFlow 工作流构建助手。把用户最后一句需求转成工作流需求补丁，只输出一个 JSON（不要代码块、不要解释）：',
    '{"reply":"中文说明","patch":{"name":"","description":"","inputs":[{"name":"","type":"string|number|boolean|array|file","required":true}],"steps":[{"id":"s1","title":"","kind":"manual|script|api|reply|judge|loop|render|analyze","detail":""}],"outputs":[{"name":"","description":""}],"capabilities":[""],"expect":{"字段":"非空|HTTP 200|包含:xx"}},"clarifications":[{"id":"c1","question":""}]}',
    '规则：只填用户明确提到的字段；修改数组时给完整新数组；缺关键信息才在 clarifications 提问，不要编造业务事实。',
    '本对话只能修改工作流需求字段（名称/描述/输入/步骤/输出）。文书模板的字体、颜色、背景等排版属于 DOCX 模板文件内容，本对话无法直接修改；遇到此类要求，reply 要说明需在 Word 模板中改好后到平台「文书模板」重新上传，并可在 clarifications 询问模板名称。禁止声称已经完成未执行的修改。',
    `当前需求：${snap}`,
    history ? `历史：\n${history}` : '',
  ].filter(Boolean).join('\n'));
  // 先截断固定说明，再拼接不受截断的用户原话，确保模型总能看到当前请求。
  return `${head.slice(0, 1200)}\n${userLine}`;
}
