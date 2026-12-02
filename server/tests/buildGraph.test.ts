import { describe, it, expect } from 'vitest';
import { SnippetRegistry, normalizeFormItem, normalizeMappings } from '../src/buildGraph/snippetRegistry';
import { applyPatch, buildByFragments } from '../src/buildGraph/applier';
import { applyPlannerText, describePatch, parseGraphFromTask, emptyGraph } from '../src/buildGraph/graphChat';
import { extractFragmentSequence } from '../src/buildGraph/extract';
import type { GraphPatch, IrGraph } from '../src/buildGraph/types';

const reg = new SnippetRegistry();

function edgeSig(g: IrGraph) {
  return g.edges.map(e => `${e.source}${e.sourceHandle ? '[' + e.sourceHandle + ']' : ''}->${e.target}`).sort();
}

describe('片段库 + 图补丁', () => {
  it('8 个公共片段可拼出材料文书优化结构（11 节点 / 10 边）', () => {
    const r = buildByFragments([
      { fragmentId: 'input-both' },
      { fragmentId: 'ocr-combine', params: { ocrWorkflowId: 'ocr', ocrVersionId: 'v', ocrVersionNumber: 11 } },
      { fragmentId: 'guard-material' },
      { fragmentId: 'human-confirm', params: { fields: [] } },
      { fragmentId: 'llm-process', params: { nodeId: 'llm-optimize', systemPrompt: 'S', userPrompt: 'U' } },
      { fragmentId: 'reply-summary', params: { content: 'C' } },
      { fragmentId: 'doc-render', params: { templateId: 't', outputFileName: 'f', fieldMappings: {} } },
      { fragmentId: 'reply-done', params: { content: 'D' } },
    ], reg);

    expect(r.ok).toBe(true);
    expect(r.graph.nodes.length).toBe(11);
    expect(r.graph.edges.length).toBe(10);
    const ids = r.graph.nodes.map(n => n.id);
    expect(ids).toEqual([
      'start-pm', 'loop-ocr', 'script-combine', 'condition-material', 'reply-need-material',
      'human-config', 'llm-optimize', 'script-format', 'reply-summary', 'doc-render', 'reply-done',
    ]);
    // 条件分流句柄正确
    expect(edgeSig(r.graph)).toContain('condition-material[source-1]->reply-need-material');
    expect(edgeSig(r.graph)).toContain('condition-material[source-0]->human-config');
  });

  it('片段 id 冲突时自动改名，并同步改写内部 ${id. 引用', () => {
    const g: IrGraph = {
      nodes: [{ id: 'loop-ocr', type: 'loop', name: '已有', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    };
    const r = applyPatch(g, {
      ops: [{ op: 'add_fragment', fragmentId: 'ocr-combine', params: { ocrWorkflowId: 'ocr' } }],
      explanation: '', clarifications: [],
    }, reg);

    expect(r.ok).toBe(true);
    const loopIds = r.graph.nodes.filter(n => n.type === 'loop').map(n => n.id);
    expect(loopIds).toContain('loop-ocr-2');
    const combine = r.graph.nodes.find(n => n.type === 'script');
    // 片段的内部引用应指向改名后的 loop-ocr-2
    expect(JSON.stringify(combine?.data)).toContain('${loop-ocr-2.result}');
    expect(JSON.stringify(combine?.data)).not.toContain('${loop-ocr.result}');
  });

  it('insert_before 把上游入边改接到片段入口，再接回原目标', () => {
    const base: IrGraph = {
      nodes: [
        { id: 'a', type: 'reply', name: 'A', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'doc_render', name: 'B', position: { x: 100, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e1', source: 'a', target: 'b', sourceHandle: 'source-0', targetHandle: null }],
    };
    const r = applyPatch(base, {
      ops: [{ op: 'insert_before', nodeId: 'b', fragmentId: 'reply-summary', params: { nodeId: 'reply-summary-x', content: 'X' } }],
      explanation: '', clarifications: [],
    }, reg);

    expect(r.ok).toBe(true);
    const sig = edgeSig(r.graph);
    expect(sig).toContain('a[source-0]->reply-summary-x');
    expect(sig).toContain('reply-summary-x[source-0]->b');
    expect(sig).not.toContain('a[source-0]->b');
  });

  it('replace_region 替换节点但保留区域外连边', () => {
    const base: IrGraph = {
      nodes: [
        { id: 'a', type: 'reply', name: 'A', position: { x: 0, y: 0 }, data: {} },
        { id: 'old', type: 'script', name: 'Old', position: { x: 100, y: 0 }, data: {} },
        { id: 'b', type: 'doc_render', name: 'B', position: { x: 200, y: 0 }, data: {} },
      ],
      edges: [
        { id: 'e1', source: 'a', target: 'old', sourceHandle: 'source-0', targetHandle: null },
        { id: 'e2', source: 'old', target: 'b', sourceHandle: 'source-0', targetHandle: null },
      ],
    };
    const r = applyPatch(base, {
      ops: [{ op: 'replace_region', nodeIds: ['old'], fragmentId: 'llm-process', params: { nodeId: 'llm-x', systemPrompt: 'S', userPrompt: 'U' } }],
      explanation: '', clarifications: [],
    }, reg);

    expect(r.ok).toBe(true);
    expect(r.graph.nodes.find(n => n.id === 'old')).toBeUndefined();
    const sig = edgeSig(r.graph);
    expect(sig).toContain('a[source-0]->llm-x');      // 原入边保留并接到新入口
    expect(sig).toContain('script-format[source-0]->b'); // 原出边保留并接到新出口
  });

  it('after 写成片段 id 时，自动解析为该片段已安装的出口节点（回归：LLM 常见写法）', () => {
    const r = applyPatch(emptyGraph(), {
      ops: [
        { op: 'add_fragment', fragmentId: 'input-both' },
        { op: 'add_fragment', fragmentId: 'human-confirm', params: { fields: [] }, after: { nodeId: 'input-both', handle: 'source-0' } },
        { op: 'add_fragment', fragmentId: 'llm-process', params: { systemPrompt: 'S', userPrompt: 'U' }, after: { nodeId: 'human-confirm', handle: 'source-0' } },
      ],
      explanation: '', clarifications: [],
    }, reg);
    expect(r.ok).toBe(true);
    const sig = edgeSig(r.graph);
    expect(sig).toContain('start-pm[source-0]->human-config');
    expect(sig).toContain('human-config[source-0]->llm-process');
  });

  it('after 写成片段内部节点时，归一化到该片段出口（回归：LLM 锚到 llm 节点）', () => {
    const r = applyPatch(emptyGraph(), {
      ops: [
        { op: 'add_fragment', fragmentId: 'llm-process', params: { nodeId: 'llm-x', systemPrompt: 'S', userPrompt: 'U' } },
        { op: 'add_fragment', fragmentId: 'doc-render', params: { templateId: 't', outputFileName: 'f', fieldMappings: {} }, after: { nodeId: 'llm-x', handle: 'source-0' } },
      ],
      explanation: '', clarifications: [],
    }, reg);
    expect(r.ok).toBe(true);
    expect(edgeSig(r.graph)).toContain('script-format[source-0]->doc-render');
  });

  it('DSL → 片段序列：material-opt 图可反编译回 8 个片段', () => {
    const built = buildByFragments([
      { fragmentId: 'input-both' },
      { fragmentId: 'ocr-combine', params: { ocrWorkflowId: 'ocr', ocrVersionId: 'v', ocrVersionNumber: 11 } },
      { fragmentId: 'guard-material' },
      { fragmentId: 'human-confirm', params: { fields: [] } },
      { fragmentId: 'llm-process', params: { nodeId: 'llm-optimize', systemPrompt: 'S', userPrompt: 'U' } },
      { fragmentId: 'reply-summary', params: { content: 'C' } },
      { fragmentId: 'doc-render', params: { templateId: 't', outputFileName: 'f', fieldMappings: {} } },
      { fragmentId: 'reply-done', params: { content: 'D' } },
    ], reg);
    const ex = extractFragmentSequence(built.graph);
    expect(ex.fragments.map(f => f.fragmentId)).toEqual([
      'input-both', 'ocr-combine', 'guard-material', 'human-confirm',
      'llm-process', 'doc-render', 'reply-summary', 'reply-done',
    ]);
    expect(ex.uncovered).toEqual([]);
  });

  it('human 表单归一化：name→code、select→SELECT、options→staticOptions', () => {
    const it = normalizeFormItem({ name: 'optType', label: '优化类型', type: 'select', options: ['润色', '精简'] }, 0);
    expect(it.code).toBe('optType');
    expect(it.type).toBe('SELECT');
    expect(it.staticOptions).toEqual([{ label: '润色', value: '润色' }, { label: '精简', value: '精简' }]);
  });

  it('doc_render 映射归一化：{{node.field}} → ${node.field}', () => {
    const m = normalizeMappings({ content: '{{llm-x.result}}', plain: '常量' });
    expect(m.content).toBe('${llm-x.result}');
    expect(m.plain).toBe('常量');
  });

  it('human-confirm 片段：LLM 的错误字段结构被归一化后可用', () => {
    const r = buildByFragments([{ fragmentId: 'human-confirm', params: {
      fields: [{ name: 'style', label: '风格', type: 'select', options: ['正式'] }],
    } }], reg);
    const human = r.graph.nodes.find(n => n.type === 'human')!;
    const items = human.data.formItems as any[];
    expect(items[0].type).toBe('DISPLAY');
    expect(items[1].code).toBe('style');
    expect(items[1].type).toBe('SELECT');
    expect(items[1].staticOptions.length).toBe(1);
    expect(human.data.actions[0].value).toBe('confirm');
  });

  it('applyPlannerText 能解析模型输出并落到图上', () => {
    const text = '```json\n' + JSON.stringify({
      ops: [
        { op: 'add_fragment', fragmentId: 'input-both' },
        { op: 'add_fragment', fragmentId: 'doc-render', params: { templateId: 't', outputFileName: 'f', fieldMappings: {} }, after: { nodeId: 'start-pm', handle: 'source-0' } },
      ],
      explanation: '先建入口再出文件',
      clarifications: [],
    }) + '\n```';
    const r = applyPlannerText(text, emptyGraph(), reg);
    expect(r.ok).toBe(true);
    expect(r.patch?.ops.length).toBe(2);
    expect(r.graph.nodes.length).toBe(2);
    expect(r.graph.edges.length).toBe(1);
  });

  it('applyPlannerText 对非法输出不抛异常，返回原图', () => {
    const g = emptyGraph();
    const r = applyPlannerText('这不是 JSON', g, reg);
    expect(r.ok).toBe(false);
    expect(r.patch).toBeNull();
    expect(r.graph).toBe(g);
  });

  it('describePatch 输出可读摘要', () => {
    const patch: GraphPatch = {
      ops: [{ op: 'add_fragment', fragmentId: 'ocr-combine', params: { ocrWorkflowId: 'x' } }],
      explanation: '', clarifications: [],
    };
    expect(describePatch(patch, reg)).toContain('逐附件OCR并合并');
  });

  it('parseGraphFromTask 兼容任务记录的 ir 形态', () => {
    expect(parseGraphFromTask(null).nodes.length).toBe(0);
    expect(parseGraphFromTask({ nodes: [], edges: [] }).nodes.length).toBe(0);
    expect(parseGraphFromTask({ foo: 1 }).nodes.length).toBe(0);
  });
});
