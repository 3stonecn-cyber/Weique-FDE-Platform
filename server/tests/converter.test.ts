import { describe, it, expect } from 'vitest';
import { rewriteText, RewriteEnv, scanResidual, outputOfType } from '../src/converter/variableRewrite';
import { targetNodeId, stripTypePrefix } from '../src/converter/idMapping';
import { toMainFunction, ensureObjectReturn } from '../src/converter/scriptRewriter';
import { buildLoopBody } from '../src/converter/loopSplitter';
import { convertFlow, resolveDsl } from '../src/converter/engine';
import { sampleFlow } from '../src/mock/sampleFlow';
import { llmScore, scoreLlmCandidates, LLM_AUTO_THRESHOLD } from '../src/deps/llmMatch';
import type { FlowJSON10 } from '../src/types';

function env(overrides?: Partial<RewriteEnv>): RewriteEnv {
  return {
    targetIdOf: (code) => ({ StartNode_abc123: 'start-abc123', ApiNode_ocr001: 'loop-ocr001', ScriptNode_9DK9K9: 'script-9DK9K9', ModelNode_llm001: 'llm-llm001', SubProcessNode_sub001: 'sub_workflow-sub001', ScriptNode_check01: 'script-check01' } as Record<string, string>)[code] ?? null,
    outputOf: outputOfType,
    startId: 'start-abc123',
    ...overrides,
  };
}

describe('变量重写', () => {
  it('bizVars → start 节点字段', () => {
    const warnings: string[] = [];
    expect(rewriteText('${bizVars.fileId}', env(), warnings)).toBe('${start-abc123.fileId}');
    expect(warnings).toHaveLength(0);
  });

  it('systemVars → start 节点字段（2.0 无 systemVars 命名空间）', () => {
    const warnings: string[] = [];
    expect(rewriteText('## 待翻译文本：${systemVars.context}', env(), warnings))
      .toBe('## 待翻译文本：${start-abc123.context}');
    expect(warnings).toHaveLength(0);
  });

  it('svcVars.NODE.response.FIELD → 映射id.FIELD', () => {
    const warnings: string[] = [];
    expect(rewriteText('${svcVars.SubProcessNode_sub001.response.ok} == true', env(), warnings))
      .toBe('${sub_workflow-sub001.ok} == true');
    expect(warnings).toHaveLength(0);
  });

  it('svcVars.NODE.response → 映射id.输出名（script→response）', () => {
    const warnings: string[] = [];
    expect(rewriteText('${svcVars.ScriptNode_9DK9K9.response}', env(), warnings)).toBe('${script-9DK9K9.response}');
  });

  it('循环拆分的 api 输出改为 result', () => {
    const warnings: string[] = [];
    expect(rewriteText('${svcVars.ApiNode_ocr001.response}', env(), warnings)).toBe('${loop-ocr001.result}');
  });

  it('未知节点保留原样并告警', () => {
    const warnings: string[] = [];
    const out = rewriteText('${svcVars.NoSuchNode.response.x}', env(), warnings);
    expect(out).toContain('NoSuchNode');
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('无 StartNode 时 bizVars 告警', () => {
    const warnings: string[] = [];
    const e = env({ startId: null });
    expect(rewriteText('${bizVars.x}', e, warnings)).toBe('${bizVars.x}');
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('残留扫描', () => {
    expect(scanResidual({ a: '${bizVars.x}', b: ['${svcVars.y.z}'], c: '${systemVars.context}' })).toHaveLength(3);
    expect(scanResidual({ a: '${start-1.x}' })).toHaveLength(0);
  });
});

describe('id 生成', () => {
  it('去掉类型前缀', () => {
    expect(stripTypePrefix('ScriptNode_9DK9K9', 'ScriptNode')).toBe('9DK9K9');
    expect(targetNodeId('StartNode_abc123', 'StartNode', 'start')).toBe('start-abc123');
  });
});

describe('脚本签名', () => {
  it('function name(p1,p2) → function main({p1,p2})', () => {
    const r = toMainFunction('function buildPrompt(a, b) {\n  return a + b;\n}');
    expect(r!.params).toEqual(['a', 'b']);
    expect(r!.script).toContain('function main({a, b})');
  });
  it('已是 main 解构则原样', () => {
    const s = 'function main({a}){ return a; }';
    expect(toMainFunction(s)!.script).toBe(s);
  });
});

describe('循环拆分', () => {
  const loopNode = sampleFlow.nodes.find(n => n.code === 'ApiNode_ocr001')!;
  it('构造循环体 start→api→end', () => {
    const info = buildLoopBody(loopNode)!;
    expect(info.bodyFlow.nodes.map(n => n.type)).toEqual(['StartNode', 'ApiNode', 'EndNode']);
    expect(info.bodyFlow.nodes[1].properties!.option!.loop).toBe(false);
    expect(info.passName).toBe('fileId');  });
});

describe('LLM 相似度匹配（2.0 已有配置复用）', () => {
  // 现场真实数据形态：1.0 模型名 vs 2.0 配置名/modelName
  const v20 = [
    { id: 'a', name: 'DeepSeek-32B', modelName: 'DeepSeek-32B' },
    { id: 'b', name: 'Qwen3.8-27B-争议焦点审查-直接输出', modelName: 'TuringYitian-32B' },
    { id: 'c', name: 'Qwen3.8-27B', modelName: 'TuringYitian-32B' },
    { id: 'd', name: 'doubao-seed-1-8', modelName: 'doubao-seed-1-8-251228' },
  ] as any;

  it('精确匹配（大小写/分隔符不敏感）', () => {
    expect(llmScore('DeepSeek-32B', 'deepseek32b')).toBe(100);
    expect(llmScore('TuringYiTian-32B', 'TuringYitian-32B')).toBe(100);
  });

  it('包含匹配可自动复用（版本后缀/家族名）', () => {
    expect(llmScore('doubao-seed-1-8', 'doubao-seed-1-8-251228')).toBeGreaterThanOrEqual(LLM_AUTO_THRESHOLD);
    expect(llmScore('YiTian', 'TuringYitian-32B')).toBeGreaterThanOrEqual(LLM_AUTO_THRESHOLD);
  });

  it('同厂商不同规格不自动复用（数字段惩罚）', () => {
    expect(llmScore('deepseek R1', 'DeepSeek-32B')).toBeLessThan(LLM_AUTO_THRESHOLD);
    expect(llmScore('Qwen3-32B', 'Qwen3.8-27B')).toBeLessThan(LLM_AUTO_THRESHOLD);
    expect(llmScore('deepseek-chat', 'deepseek-v3')).toBeLessThan(LLM_AUTO_THRESHOLD);
  });

  it('候选排序：同分优先短名（避免命中专项配置），命中真实 2.0 配置', () => {
    const cands = scoreLlmCandidates('TuringYiTian-32B', v20);
    expect(cands[0].id).toBe('c'); // 与 b 同分（modelName 精确），短名优先
    expect(cands[0].score).toBeGreaterThanOrEqual(LLM_AUTO_THRESHOLD);
    const ds = scoreLlmCandidates('DeepSeek-32B', v20);
    expect(ds[0].id).toBe('a');
  });

  it('1.0 Qwen3-32B 与 2.0 Qwen3.8-27B 不自动复用（候选仍可人工改选）', () => {
    const cands = scoreLlmCandidates('Qwen3-32B', v20);
    expect(cands.every(c => c.score < LLM_AUTO_THRESHOLD)).toBe(true);
    expect(cands.length).toBe(v20.length);
  });
});

describe('转换引擎（Mock 计划器）', () => {
  const planDep = async (kind: string, node: any) => ({
    kind,
    key: `${kind}|${node.code}`,
    name: node.properties?.nodeBase?.title ?? node.code,
    status: 'mapped',
    missingFields: [],
  });

  it('完整流程转换：节点数一致、变量引用数据边补全、类型映射正确', async () => {
    const r = await convertFlow(sampleFlow, planDep as any, { name: 'JC_08_22' });
    expect(r.dsl.nodes.length).toBe(sampleFlow.nodes.length);
    // 生产实测：1.0 数据边 + ${svcVars.X} 引用补全的数据边均进入 2.0 DSL（2.0 靠显式边驱动）
    expect(r.dsl.edges.length).toBeGreaterThanOrEqual(sampleFlow.edges.length);
    // 变量引用数据边：llm prompt 引用 script → script→llm；sub 输入引用 llm → llm→sub；end 输出引用 → sub/merge→end
    const hasEdge = (s: string, t: string) => r.dsl.edges.some(e => e.source === s && e.target === t);
    expect(hasEdge('script-9DK9K9', 'llm-llm001')).toBe(true);
    expect(hasEdge('llm-llm001', 'sub_workflow-sub001')).toBe(true);
    expect(hasEdge('sub_workflow-sub001', 'end-end001')).toBe(true);
    expect(hasEdge('script-merge01', 'end-end001')).toBe(true);
    expect(r.dsl.nodes.find(n => n.id === 'loop-ocr001')?.type).toBe('loop');
    expect(r.dsl.nodes.find(n => n.id === 'script-9DK9K9')?.data.script).toContain('function main({fileId, ocrText})');
    expect(r.dsl.nodes.find(n => n.id === 'sub_workflow-sub001')?.type).toBe('sub_workflow');
    expect(r.dsl.nodes.find(n => n.id === 'parallel-gw01')?.type).toBe('parallel');
    // 条件边 sourceHandle 使用 2.0 的 source-N（与 conditions[] 下标对应）
    const condEdge = r.dsl.edges.find(e => e.source === 'condition-judge01' && e.target === 'parallel-gw01');
    expect(condEdge?.sourceHandle).toBe('source-0');
  });

  it('1.0 ifBranchList → 2.0 conditions[]，默认分支排最后且边标 source-N', async () => {
    const flow: FlowJSON10 = {
      nodes: [
        { id: 's', code: 'StartNode_s', type: 'StartNode', x: 0, y: 0, properties: { nodeBase: { code: 'StartNode_s', title: '开始' }, option: { paramList: [] } } },
        {
          id: 'j', code: 'JudgeNode_j', type: 'JudgeNode', x: 100, y: 0,
          properties: {
            nodeBase: { code: 'JudgeNode_j', title: '判断' },
            option: {
              ifBranchList: [
                { key: 'IF_DEFAULT', name: '默认条件' },
                { key: 'IF_A', name: '维语-汉语', orBranchList: [{ andBranchList: [{ inputVar: '${bizVars.t}', judgeType: 'equal', outputVar: '维吾尔语 → 汉语' }] }] },
                { key: 'IF_B', name: '哈语-汉语', orBranchList: [{ andBranchList: [{ inputVar: '${bizVars.t}', judgeType: 'contains', outputVar: '哈萨克' }] }] },
              ],
            },
          },
        },
        { id: 'a', code: 'ModelNode_a', type: 'ModelNode', x: 300, y: -100, properties: { nodeBase: { code: 'ModelNode_a', title: 'A' }, option: { model: 'm', prompt: 'x' } } },
        { id: 'b', code: 'ModelNode_b', type: 'ModelNode', x: 300, y: 0, properties: { nodeBase: { code: 'ModelNode_b', title: 'B' }, option: { model: 'm', prompt: 'x' } } },
        { id: 'c', code: 'ModelNode_c', type: 'ModelNode', x: 300, y: 100, properties: { nodeBase: { code: 'ModelNode_c', title: 'C' }, option: { model: 'm', prompt: 'x' } } },
        { id: 'e', code: 'EndNode_e', type: 'EndNode', x: 500, y: 0, properties: { nodeBase: { code: 'EndNode_e', title: '结束' }, option: {} } },
      ],
      edges: [
        { id: '1', sourceNodeId: 's', targetNodeId: 'j' },
        { id: '2', sourceNodeId: 'j', targetNodeId: 'a', type: 'JudgeNodeEdge', properties: { branchKey: 'IF_A' } } as any,
        { id: '3', sourceNodeId: 'j', targetNodeId: 'b', type: 'JudgeNodeEdge', properties: { branchKey: 'IF_B' } } as any,
        { id: '4', sourceNodeId: 'j', targetNodeId: 'c', type: 'JudgeNodeEdge', properties: { branchKey: 'IF_DEFAULT' } } as any,
        { id: '5', sourceNodeId: 'a', targetNodeId: 'e' },
        { id: '6', sourceNodeId: 'b', targetNodeId: 'e' },
        { id: '7', sourceNodeId: 'c', targetNodeId: 'e' },
      ],
    };
    const r = await convertFlow(flow, planDep as any, { name: 'T' });
    const cond = r.dsl.nodes.find(n => n.type === 'condition')!;
    expect(cond.data.conditions).toHaveLength(3);
    expect(cond.data.conditions[0]).toMatchObject({ rules: [{ operator: 'equals', value: '维吾尔语 → 汉语' }], logic: 'and' });
    expect(cond.data.conditions[1].rules[0].operator).toBe('contains');
    expect(cond.data.conditions[2].rules).toEqual([]); // 默认分支在最后
    const handles = r.dsl.edges.filter(e => e.source === cond.id).map(e => e.sourceHandle);
    expect(handles).toEqual(['source-0', 'source-1', 'source-2']);
  });

  it('模型参数输出 2.0 {value,enabled} 结构，未定义参数丢弃并告警', async () => {
    const planLlm: any = async (kind: string, node: any) => ({
      kind, key: `${kind}|${node.code}`, name: node.properties?.nodeBase?.title ?? node.code,
      status: 'mapped', missingFields: [],
      llmParamDefs: [{ name: 'temperature' }, { name: 'top_p' }, { name: 'max_tokens' }],
    });
    const flow: FlowJSON10 = {
      nodes: [
        { id: 's', code: 'StartNode_s', type: 'StartNode', x: 0, y: 0, properties: { nodeBase: { code: 'StartNode_s', title: '开始' }, option: { systemParamList: [{ name: '上下文', key: 'context', type: 'string', defaultValue: '你好今天吃了吗' }, { name: '历史消息', key: 'messages', type: 'array', defaultValue: '' }] } } },
        {
          id: 'm', code: 'ModelNode_m', type: 'ModelNode', x: 100, y: 0,
          properties: {
            nodeBase: { code: 'ModelNode_m', title: '翻译' },
            option: {
              prompt: '待翻译文本：${systemVars.context}',
              params: { temperature: '0.01', top_p: 0.6, stop: '<|im_end|>', model: 'TuringYiTian-32B', top_k: -1 },
            },
          },
        },
        { id: 'e', code: 'EndNode_e', type: 'EndNode', x: 300, y: 0, properties: { nodeBase: { code: 'EndNode_e', title: '结束' }, option: {} } },
      ],
      edges: [
        { id: '1', sourceNodeId: 's', targetNodeId: 'm' },
        { id: '2', sourceNodeId: 'm', targetNodeId: 'e' },
      ],
    };
    const r = await convertFlow(flow, planLlm, { name: 'T' });
    const m = r.dsl.nodes.find(n => n.type === 'llm')!;
    expect(m.data.modelParamValues).toEqual({
      temperature: { value: '0.01', enabled: true },
      top_p: { value: '0.6', enabled: true },
    });
    expect(m.data.messages[0].content).toContain('${start-s.context}');
    const start = r.dsl.nodes.find(n => n.type === 'start')!;
    expect(start.data.inputs.find((i: any) => i.name === 'context')?.defaultValue).toBe('你好今天吃了吗');
    expect(start.data.inputs.find((i: any) => i.name === 'messages')?.defaultValue).toBeUndefined();
    expect(r.warnings.some(w => w.includes('stop'))).toBe(true);
    expect(r.warnings.some(w => w.includes('top_k'))).toBe(true);
    expect(scanResidual(r.dsl)).toHaveLength(0);
  });

  it('变量 100% 重写无残留（svcVars 引用已全部重写）', async () => {
    const r = await convertFlow(sampleFlow, planDep as any, { name: 'T' });
    const residual = scanResidual(r.dsl);
    // bizVars 在循环体中仍会出现在 bodyFlow（不属于主 DSL），主 DSL 不应有残留
    expect(residual).toHaveLength(0);
    // 脚本接线：fileId 命中 start 输入 → 直连 start；ocrText 来自 loop 节点输出
    const script = r.dsl.nodes.find(n => n.id === 'script-9DK9K9')!;
    expect(script.data.inputParams[0]).toEqual({ name: 'fileId', value: '${start-abc123.fileId}' });
    expect(script.data.inputParams[1].value).toBe('${loop-ocr001.result}');
  });

  it('依赖标记可回填', async () => {
    const r = await convertFlow(sampleFlow, planDep as any, { name: 'T' });
    const depMap = new Map<string, { id: string | null; versionId?: string | null }>();
    for (const d of r.depRefs) depMap.set(`${d.kind}|${d.key}`, { id: `real-${d.kind}-1`, versionId: d.kind === 'loopbody' || d.kind === 'subflow' ? 'ver-1' : null });
    const { dsl } = resolveDsl(r.dsl, depMap);
    const api = dsl.nodes.find(n => n.id === 'api-api1001')!;
    expect(api.data.apiId).toMatch(/^real-api-/);
    const loop = dsl.nodes.find(n => n.id === 'loop-ocr001')!;
    expect(loop.data.workflowId).toMatch(/^real-loopbody-/);
    expect(loop.data.versionId).toBe('ver-1');
  });

  it('循环节点映射展示循环体内 API 复用信息（loopApi reuseName/candidates 回归）', async () => {
    // 回归：loopApi 字段为 reuseName/candidates，映射填充曾误读 matchedV20Name/apiCandidates 导致展示为 null/[]
    const planDepLoop: any = async (kind: string, node: any) => {
      if (kind === 'loopbody') {
        return {
          kind, key: `loopbody|${node.code}`, name: '获取材料OCR循环体', status: 'mapped', missingFields: [],
          loopApi: {
            action: 'reuse', reuseId: 'ocr-2', reuseName: '获取OCR材料', matchedFrom: 'auto',
            candidates: [{ id: 'ocr-2', name: '获取OCR材料', method: 'POST', path: '/rag-biz-api/getOcrById', url: 'http://x/rag-biz-api/getOcrById', score: 100, reason: 'method+url 完全一致' }],
          },
        };
      }
      return { kind, key: `${kind}|${node.code}`, name: node.properties?.nodeBase?.title ?? node.code, status: 'mapped', missingFields: [] };
    };
    const r = await convertFlow(sampleFlow, planDepLoop, { name: 'T' });
    const m = r.mappings.find(x => x.sourceType === 'loop')!;
    expect(m.api).toEqual({
      action: 'reuse', reuseId: 'ocr-2', reuseName: '获取OCR材料', matchedFrom: 'auto',
      candidates: [{ id: 'ocr-2', name: '获取OCR材料', method: 'POST', path: '/rag-biz-api/getOcrById', url: 'http://x/rag-biz-api/getOcrById', score: 100, reason: 'method+url 完全一致' }],
    });
  });

  it('不可达历史节点被清理并告警（1.0 非闭环流程）', async () => {
    const flow: FlowJSON10 = {
      nodes: [
        { id: 'a', code: 'StartNode_a', x: 0, y: 0, type: 'StartNode', properties: { nodeBase: { code: 'StartNode_a', title: '开始' }, option: { paramList: [] } } },
        { id: 'b', code: 'EndNode_b', x: 100, y: 0, type: 'EndNode', properties: { nodeBase: { code: 'EndNode_b', title: '结束' }, option: { paramList: [{ key: 'r', value: '' }] } } },
        { id: 'c', code: 'ScriptNode_c', x: 50, y: 100, type: 'ScriptNode', properties: { nodeBase: { code: 'ScriptNode_c', title: '孤儿脚本' }, option: { scriptContent: 'function f(a){ return a; }' } } },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'a', targetNodeId: 'b' }],
    };
    const r = await convertFlow(flow, planDep as any, { name: 'T' });
    expect(r.warnings.some(w => w.includes('已删除不可达节点') && w.includes('ScriptNode_c'))).toBe(true);
    expect(r.dsl.nodes.some(n => n.id === 'script-c')).toBe(false);
  });

  it('变量引用补全数据边（${svcVars.X} 引用 → 边 X→T，生产实测行为）', async () => {
    const flow: FlowJSON10 = {
      nodes: [
        { id: 'a', code: 'StartNode_a', x: 0, y: 0, type: 'StartNode', properties: { nodeBase: { code: 'StartNode_a', title: '开始' }, option: { paramList: [] } } },
        { id: 'b', code: 'EndNode_b', x: 100, y: 0, type: 'EndNode', properties: { nodeBase: { code: 'EndNode_b', title: '结束' }, option: { paramList: [{ key: 'r', value: '${svcVars.ScriptNode_c.response}' }] } } },
        { id: 'c', code: 'ScriptNode_c', x: 50, y: 100, type: 'ScriptNode', properties: { nodeBase: { code: 'ScriptNode_c', title: '孤儿脚本' }, option: { scriptContent: 'function f(a){ return a; }' } } },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'a', targetNodeId: 'b' }],
    };
    const r = await convertFlow(flow, planDep as any, { name: 'T' });
    // end 引用 script 输出 → 补边 script→end，脚本不再判定为死节点
    expect(r.dsl.edges.some(e => e.source === 'script-c' && e.target === 'end-b')).toBe(true);
    expect(r.warnings.some(w => w.includes('死节点'))).toBe(false);
  });
});

describe('脚本 return 与 2.0 outputParams 对齐', () => {
  it('字符串 return → { response: ... }', () => {
    const r = ensureObjectReturn('function main({str}){\n  return str.replace(/\\n+/g,"\\n");\n}', 'response');
    expect(r.wrapped).toBe(1);
    expect(r.script).toContain('return { response: (str.replace(/\\n+/g,"\\n")) };');
  });

  it('多个 return（if/else）逐个包装', () => {
    const r = ensureObjectReturn('function main({a}){\n  if (a) { return "x"; }\n  return a + 1;\n}', 'response');
    expect(r.wrapped).toBe(2);
    expect(r.script.match(/return \{ response:/g)?.length).toBe(2);
  });

  it('已经是 { response: ... } 不重复包装', () => {
    const src = 'function main({a}){\n  return { response: a };\n}';
    const r = ensureObjectReturn(src, 'response');
    expect(r.wrapped).toBe(0);
    expect(r.script).toBe(src);
  });

  it('嵌套函数内的 return 不被改写', () => {
    const r = ensureObjectReturn('function main({a}){\n  const f = function(){ return 1; };\n  return a;\n}', 'response');
    expect(r.wrapped).toBe(1);
    expect(r.script).toContain('function(){ return 1; }');
    expect(r.script).toContain('return { response: (a) };');
  });

  it('没有 return 时补空 response', () => {
    const r = ensureObjectReturn('function main({a}){\n  const x = a;\n}', 'response');
    expect(r.returns).toBe(1);
    expect(r.script).toContain("return { response: '' };");
  });
});

describe('图结构规则（网关 → 并行/聚合 + 不可达清理）', () => {
  const mk = (id: string, code: string, type: string, option: any = {}) => ({
    id, code, x: 0, y: 0, type,
    properties: { nodeBase: { code, title: code }, option },
  });
  const flow: FlowJSON10 = {
    nodes: [
      mk('n-start', 'StartNode_ATDCDE', 'StartNode', { paramList: [{ key: 'caseId' }, { key: 'currentSelectName' }] }),
      mk('n-gw1', 'GatewayNode_SCXJGP', 'GatewayNode'),
      mk('n-s1', 'SubProcessNode_SW5PWN', 'SubProcessNode', { subProcessName: '强制措施', inputParams: [{ field: 'caseId', value: '${bizVars.caseId}' }] }),
      mk('n-s2', 'SubProcessNode_SPIJPA', 'SubProcessNode', { subProcessName: '特殊身份', inputParams: [] }),
      mk('n-s3', 'SubProcessNode_D09VG3', 'SubProcessNode', { subProcessName: '前科劣迹', inputParams: [] }),
      mk('n-s4', 'SubProcessNode_XJUV8W', 'SubProcessNode', { subProcessName: '基础信息', inputParams: [] }),
      mk('n-gw2', 'GatewayNode_GMGPNM', 'GatewayNode'),
      mk('n-llm', 'ModelNode_ANMR58', 'ModelNode', {
        modelCode: 'DeepSeek-32B',
        messages: [{ role: 'system', content: '${svcVars.SubProcessNode_SW5PWN.response}${svcVars.SubProcessNode_SPIJPA.response}${svcVars.SubProcessNode_D09VG3.response}${svcVars.SubProcessNode_XJUV8W.response}' }],
      }),
      mk('n-script', 'ScriptNode_JQD9GH', 'ScriptNode', {
        scriptContent: 'function wty(str){\n\treturn str.replace(/\\n+/g,"\\n")\n}',
        inputParams: '[{"name":"str","value":"${svcVars.ModelNode_ANMR58.response.result}"}]',
      }),
      mk('n-end', 'EndNode_64SA8E', 'EndNode', {
        paramList: [
          { key: 'result', value: '${svcVars.ScriptNode_JQD9GH.response}' },
          { key: 'sourceDocuments', value: '${svcVars.SubProcessNode_D09VG3.response.sourceDocuments}' },
        ],
      }),
      // 1.0 非闭环历史节点：孤立结束节点
      mk('n-end-orphan', 'EndNode_9GDBD7', 'EndNode', { paramList: [] }),
    ],
    edges: [
      { id: 'e0', sourceNodeId: 'n-start', targetNodeId: 'n-gw1' },
      { id: 'e1', sourceNodeId: 'n-gw1', targetNodeId: 'n-s1' },
      { id: 'e2', sourceNodeId: 'n-gw1', targetNodeId: 'n-s2' },
      { id: 'e3', sourceNodeId: 'n-gw1', targetNodeId: 'n-s3' },
      { id: 'e4', sourceNodeId: 'n-gw1', targetNodeId: 'n-s4' },
      { id: 'e5', sourceNodeId: 'n-s1', targetNodeId: 'n-gw2' },
      { id: 'e6', sourceNodeId: 'n-s2', targetNodeId: 'n-gw2' },
      { id: 'e7', sourceNodeId: 'n-s3', targetNodeId: 'n-gw2' },
      { id: 'e8', sourceNodeId: 'n-s4', targetNodeId: 'n-gw2' },
      { id: 'e9', sourceNodeId: 'n-gw2', targetNodeId: 'n-llm' },
      { id: 'e10', sourceNodeId: 'n-llm', targetNodeId: 'n-script' },
      { id: 'e11', sourceNodeId: 'n-script', targetNodeId: 'n-end' },
    ],
  };

  it('输出 10 节点 / 12 边，网关变为并行+聚合，孤立结束节点被清理', async () => {
    const planDep = async (kind: string, node: any) => ({
      kind, key: `${kind}|${node.code}`, name: node.properties?.nodeBase?.title ?? node.code, status: 'mapped', missingFields: [],
    });
    const r = await convertFlow(flow, planDep as any, { name: 'JC_JB_022' });
    expect(r.dsl.nodes.length).toBe(10);
    expect(r.dsl.edges.length).toBe(12);

    const parallel = r.dsl.nodes.find(n => n.id === 'parallel-SCXJGP')!;
    expect(parallel.type).toBe('parallel');
    expect(parallel.data.branches).toHaveLength(4);
    const aggregate = r.dsl.nodes.find(n => n.id === 'aggregate-GMGPNM')!;
    expect(aggregate.type).toBe('aggregate');
    expect(aggregate.data.strategy).toBe('all');

    // 不再有绕过聚合节点的 dep-* 数据边
    expect(r.dsl.edges.some(e => e.id.startsWith('dep-'))).toBe(false);
    // 并行分支边带 sourceHandle
    const outEdges = r.dsl.edges.filter(e => e.source === 'parallel-SCXJGP');
    expect(outEdges.map(e => e.sourceHandle).sort()).toEqual(['source-0', 'source-1', 'source-2', 'source-3']);

    // 脚本 return 已包装为对象
    const script = r.dsl.nodes.find(n => n.id === 'script-JQD9GH')!;
    expect(script.data.script).toContain('return { response: (str.replace(/\\n+/g,"\\n")) };');

    // 迁移说明包含清理与网关转换
    expect(r.warnings.some(w => w.includes('已删除不可达节点') && w.includes('EndNode_9GDBD7'))).toBe(true);
    expect(r.warnings.some(w => w.includes('→ 并行节点（4 条分支）'))).toBe(true);
    expect(r.warnings.some(w => w.includes('→ 聚合节点'))).toBe(true);
    expect(r.warnings.some(w => w.includes('绕过聚合节点'))).toBe(true);
  });
});
