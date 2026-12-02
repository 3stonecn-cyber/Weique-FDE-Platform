// ============================================================
// DSL → 片段序列（反编译）
// 用途：把现场验收过的节点图切成「片段 + 参数」，沉淀为新片段模板
// 原则：只做结构识别，不猜测业务语义；识别不到的节点归入 uncovered
// ============================================================
import type { IrGraph, IrNode } from './types';

export interface ExtractedFragment {
  fragmentId: string;
  params: Record<string, any>;
  nodeIds: string[];
}

export interface ExtractResult {
  fragments: ExtractedFragment[];
  /** 未能归入任何片段的节点 id */
  uncovered: string[];
}

function nameHas(n: IrNode, re: RegExp): boolean {
  return re.test(String(n.name || ''));
}

/**
 * 按「节点类型 + 名称语义 + 连通关系」识别片段序列。
 * 顺序即片段出现顺序（按节点在图中的位置/拓扑）。
 */
export function extractFragmentSequence(graph: IrGraph): ExtractResult {
  const used = new Set<string>();
  const fragments: ExtractedFragment[] = [];
  const byType = (t: string) => graph.nodes.filter(n => n.type === t && !used.has(n.id));

  // 1) 入口
  const start = graph.nodes.find(n => n.type === 'start');
  if (start) {
    const hasFiles = JSON.stringify(start.data?.inputs ?? []).includes('fileIds');
    fragments.push({ fragmentId: 'input-both', params: hasFiles ? {} : {}, nodeIds: [start.id] });
    used.add(start.id);
  }

  // 2) OCR + 合并
  const loop = byType('loop')[0];
  if (loop) {
    const combine = byType('script').find(s => nameHas(s, /合并|combine/i)) ?? byType('script')[0];
    const ids = [loop.id];
    if (combine) ids.push(combine.id);
    fragments.push({
      fragmentId: 'ocr-combine',
      params: {
        ocrWorkflowId: loop.data?.workflowId,
        ocrVersionId: loop.data?.versionId,
        ocrVersionNumber: loop.data?.versionNumber,
        ocrWorkflowName: loop.data?.workflowName,
      },
      nodeIds: ids,
    });
    ids.forEach(id => used.add(id));
  }

  // 3) 材料校验分流（condition + 缺料提示 reply）
  const cond = byType('condition')[0];
  if (cond) {
    const miss = byType('reply').find(r => nameHas(r, /缺|不足|上传|need|miss/i));
    const ids = [cond.id];
    if (miss) ids.push(miss.id);
    fragments.push({ fragmentId: 'guard-material', params: {}, nodeIds: ids });
    ids.forEach(id => used.add(id));
  }

  // 4) 人工确认
  const human = byType('human')[0];
  if (human) {
    fragments.push({
      fragmentId: 'human-confirm',
      params: {
        title: human.name,
        fields: (human.data?.formItems ?? []).filter((f: any) => f.type !== 'DISPLAY'),
        actionLabel: human.data?.actions?.[0]?.label,
      },
      nodeIds: [human.id],
    });
    used.add(human.id);
  }

  // 5) LLM + 整理脚本
  const llm = byType('llm')[0];
  if (llm) {
    const fmt = byType('script')[0];
    const ids = [llm.id];
    if (fmt) ids.push(fmt.id);
    fragments.push({
      fragmentId: 'llm-process',
      params: {
        nodeId: llm.id,
        name: llm.name,
        systemPrompt: (llm.data?.messages ?? []).find((m: any) => m.role === 'system')?.content,
        userPrompt: (llm.data?.messages ?? []).find((m: any) => m.role === 'user')?.content,
        model: llm.data?.model,
      },
      nodeIds: ids,
    });
    ids.forEach(id => used.add(id));
  }

  // 6) 文书渲染
  for (const dr of byType('doc_render')) {
    fragments.push({
      fragmentId: 'doc-render',
      params: {
        nodeId: dr.id,
        templateId: dr.data?.templateId,
        outputFileName: dr.data?.outputFileName,
        fieldMappings: dr.data?.fieldMappings,
      },
      nodeIds: [dr.id],
    });
    used.add(dr.id);
  }

  // 7) 其余 reply：小结 / 完成提示
  for (const rp of byType('reply')) {
    const isDone = nameHas(rp, /完成|done/i);
    fragments.push({
      fragmentId: isDone ? 'reply-done' : 'reply-summary',
      params: { nodeId: rp.id, content: rp.data?.content },
      nodeIds: [rp.id],
    });
    used.add(rp.id);
  }

  const uncovered = graph.nodes.filter(n => !used.has(n.id)).map(n => n.id);
  return { fragments, uncovered };
}
