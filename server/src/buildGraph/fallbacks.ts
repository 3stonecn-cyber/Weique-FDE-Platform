// ============================================================
// 确定性回退：当 LLM 图补丁校验不通过时，回退到「已验证片段序列」
// 原则：LLM 只提案，校验裁决；不通过就用固化骨架，保证"总能出可发布的图"
// ============================================================
import type { SnippetParam } from './types';

export interface FragmentStep {
  fragmentId: string;
  params?: Record<string, any>;
}

export interface FallbackSequence {
  id: string;
  name: string;
  /** 命中条件：需求自然语言/场景名包含任一关键词 */
  keywords: string[];
  steps: FragmentStep[];
}

/** 材料文书优化：8 个公共片段（现场验收结构，11 节点 / 10 边） */
const MATERIAL_OPT: FallbackSequence = {
  id: 'material-opt',
  name: '材料文书优化',
  keywords: ['材料文书优化', '文书优化', '写作优化', '润色', '改写', '精简', '扩写', '纠错'],
  steps: [
    { fragmentId: 'input-both' },
    {
      fragmentId: 'ocr-combine',
      params: { ocrWorkflowId: '2110617518405574657', ocrVersionId: '2108458688972316673', ocrVersionNumber: 11 },
    },
    { fragmentId: 'guard-material' },
    {
      fragmentId: 'human-confirm',
      params: {
        title: '优化意图确认',
        fields: [
          { label: '优化类型', code: 'optType', type: 'SELECT', required: true,
            staticOptions: ['润色', '改写', '精简', '扩写', '公文规范', '纠错'].map(v => ({ label: v, value: v })) },
          { label: '优化风格', code: 'optStyle', type: 'SELECT', required: false,
            staticOptions: ['庄重规范', '简洁明了', '详实全面'].map(v => ({ label: v, value: v })) },
          { label: '补充要求（可选）', code: 'extra', type: 'TEXTAREA', required: false },
        ],
        actionLabel: '开始优化',
      },
    },
    {
      fragmentId: 'llm-process',
      params: {
        nodeId: 'llm-optimize',
        name: '文书优化',
        systemPrompt: '你是机关公文与法律文书写作优化专家。根据优化类型、风格和补充要求优化材料：保持原意与事实不变，不增删事实、不编造数据。',
        userPrompt: '【待优化材料】\n${script-combine.material}\n\n【优化类型】${human-config.optType}\n【优化风格】${human-config.optStyle}\n【补充要求】${human-config.extra}\n\n【输出格式】\n【优化后正文】\n（完整正文）\n【修改说明】\n1. …',
        temperature: 0.4,
      },
    },
    { fragmentId: 'reply-summary', params: { content: '## 文书优化结果\n\n**${script-format.stats}**\n\n### 优化后正文\n${script-format.optimizedBody}\n\n### 修改说明\n${script-format.changeNotes}' } },
    {
      fragmentId: 'doc-render',
      params: {
        nodeId: 'doc-render',
        templateId: '2124039233216884737',
        outputFileName: '材料文书优化结果',
        fieldMappings: {
          title: '材料文书优化结果',
          optimizedBody: '${script-format.optimizedBody}',
          changeNotes: '${script-format.changeNotes}',
        },
      },
    },
    { fragmentId: 'reply-done', params: { content: '✅ 优化完成，已生成《材料文书优化结果》文件，可下载留存。' } },
  ],
};

/** 文书/材料审查类（通用骨架，可后续扩展为专用序列） */
const REVIEW_LIKE: FallbackSequence = {
  id: 'review-like',
  name: '文书审查（通用骨架）',
  keywords: ['审查', '评查', '检查', '核对'],
  steps: [
    { fragmentId: 'input-both' },
    { fragmentId: 'ocr-combine', params: { ocrWorkflowId: '2110617518405574657', ocrVersionId: '2108458688972316673', ocrVersionNumber: 11 } },
    { fragmentId: 'guard-material' },
    { fragmentId: 'human-confirm', params: { title: '审查意图确认', fields: [
      { label: '审查范围', code: 'scope', type: 'SELECT', required: true, staticOptions: ['全部', '重点条款'].map(v => ({ label: v, value: v })) },
      { label: '补充要求（可选）', code: 'extra', type: 'TEXTAREA', required: false },
    ] } },
    { fragmentId: 'llm-process', params: { nodeId: 'llm-review', name: '文书审查', systemPrompt: '你是文书审查专家。逐项审查材料，指出问题并给出条款依据。', userPrompt: '【材料】\n${script-combine.material}\n\n【审查范围】${human-confirm.scope}\n\n【输出格式】\n【审查结论】\n【问题清单】' } },
    { fragmentId: 'reply-summary', params: { content: '## 审查结果\n\n${script-format.stats}\n\n${script-format.optimizedBody}' } },
    { fragmentId: 'reply-done', params: { content: '✅ 审查完成。' } },
  ],
};

export const FALLBACK_SEQUENCES: FallbackSequence[] = [MATERIAL_OPT, REVIEW_LIKE];

/** 按需求文本选回退骨架（关键词命中，最后一个命中的优先） */
export function pickFallback(text: string): FallbackSequence | null {
  const t = String(text || '');
  let hit: FallbackSequence | null = null;
  for (const seq of FALLBACK_SEQUENCES) {
    if (seq.keywords.some(k => t.includes(k))) hit = seq;
  }
  return hit;
}
