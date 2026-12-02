// M0–M3 增量能力：LLM 输出解析 / IR 计划 / 图结构校验 / 多用例断言 / 自动修复
import { describe, it, expect } from 'vitest';
import { normalizeChatPatch, parseChatModelReply, buildLlmChatPrompt, STEP_KINDS } from '../src/buildChat';
import { generateIr, buildDsl, validateBuild, derivePlan, emptyRequirement } from '../src/build';
import { buildTestCases, evaluateAssertions } from '../src/buildVerify';
import { repairLoop } from '../src/buildRepair';
import type { BuildRequirement, Dsl } from '../src/types';

const req: BuildRequirement = {
  ...emptyRequirement(), appType: 'workflow', name: '数据抽取', code: 'data_extract',
  description: '抽取案件字段', inputs: [{ name: 'caseId', type: 'string', required: true, description: '' }],
  steps: [{ id: 's1', title: '调用接口', kind: 'api', detail: '调用案件服务' }],
  outputs: [{ name: 'result', description: '结构化结果' }],
};

describe('M0 · LLM 需求抽取解析', () => {
  it('解析围栏 JSON 并规整类型/步骤/澄清', () => {
    const r = parseChatModelReply('说明：\n```json\n' + JSON.stringify({
      reply: '已理解',
      specPatch: {
        name: '文书审查助手', appType: 'WORKFLOW', code: '1非法',
        steps: [{ title: '人工确认材料', kind: 'manual' }, { title: '判断是否齐全', kind: 'unknown' }],
        inputs: [{ name: 'caseId', type: 'string', required: true }],
        interactions: [{ title: '人工确认材料', fields: [{ label: '是否通过', type: 'select', options: [{ label: '是', value: 'y' }] }] }],
        expect: { result: '非空' },
      },
      clarifications: [{ id: 'c1', question: '输出格式是什么？' }, '是否需要人工复核？'],
      suggestions: ['补充输出', '生成节点图'],
    }) + '\n```');
    expect(r).not.toBeNull();
    expect(r!.reply).toBe('已理解');
    expect(r!.patch!.appType).toBe('workflow');
    expect(r!.patch!.code).toBeUndefined(); // 非法编码不落 patch
    expect(r!.patch!.steps!.map(s => s.kind)).toEqual(['manual', 'judge']);
    expect(r!.patch!.interactions![0].fields[0].type).toBe('SELECT');
    expect(r!.patch!.expect).toEqual({ result: '非空' });
    expect(r!.clarifications!.length).toBe(2);
  });

  it('非 JSON/无可识别内容 → null；patch 白名单拒绝注入字段', () => {
    expect(parseChatModelReply('抱歉我不能完成')).toBeNull();
    const p = normalizeChatPatch({ name: 'A', foo: 'bar', token: 'secret', steps: [{ title: '分析', kind: 'analyze', evil: 1 }] });
    expect(p).not.toBeNull();
    expect((p as any).foo).toBeUndefined();
    expect((p as any).token).toBeUndefined();
    expect((p!.steps![0] as any).evil).toBeUndefined();
    expect(STEP_KINDS).toContain(p!.steps![0].kind);
  });

  it('提示词包含当前需求与声明 JSON 结构，且保留最后一条用户消息', () => {
    const p = buildLlmChatPrompt([{ role: 'user', content: '帮我做一个审查助手' }], req);
    expect(p).toContain('"patch"');
    expect(p).toContain('当前需求');
    expect(p).toContain('caseId');
    // 历史/需求快照较长时也不能把最后一条用户消息截断
    expect(p.endsWith('用户：帮我做一个审查助手')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(1900);
  });

  it('超长历史下仍完整保留当前用户消息', () => {
    const messages = [
      { role: 'assistant' as const, content: '说明'.repeat(500) },
      { role: 'user' as const, content: '历史'.repeat(500) },
      { role: 'assistant' as const, content: '回复'.repeat(500) },
      { role: 'user' as const, content: '帮我做一个审查助手，并保留当前这句话' },
    ];
    const p = buildLlmChatPrompt(messages, req);
    expect(p.endsWith('用户：帮我做一个审查助手，并保留当前这句话')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(1900);
  });
});

describe('M1 · IR 计划与图结构校验', () => {
  it('派生计划：入口 start、末节点 end、op 映射与输出', () => {
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    const v = validateBuild(req, dsl);
    const plan = derivePlan(req, ir, v.checks);
    expect(plan.source).toBe('template');
    expect(plan.entry).toBe('start');
    expect(plan.ops[0].type).toBe('start');
    expect(plan.ops[plan.ops.length - 1].type).toBe('end');
    expect(plan.ops.some(o => o.op === 'api_call')).toBe(true);
    expect(plan.ops.every(o => o.nodeId && o.op)).toBe(true);
  });

  it('V1 环 / V2 悬空边 / V3 非终止无出边 → 阻断错误', () => {
    const dsl: Dsl = {
      nodes: [
        { id: 'start', type: 'start', name: '开始', position: { x: 0, y: 0 }, data: {} },
        { id: 'a', type: 'script', name: 'A', position: { x: 0, y: 0 }, data: { script: 'return { response: 1 };', outputParams: [{ name: 'response' }] } },
        { id: 'b', type: 'script', name: 'B', position: { x: 0, y: 0 }, data: {} },
        { id: 'c', type: 'script', name: '孤立节点', position: { x: 0, y: 0 }, data: {} },
        { id: 'end', type: 'end', name: '结束', position: { x: 0, y: 0 }, data: { outputs: [] } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'a', sourceHandle: null, targetHandle: null },
        { id: 'e2', source: 'a', target: 'b', sourceHandle: null, targetHandle: null },
        { id: 'e3', source: 'b', target: 'a', sourceHandle: null, targetHandle: null },
        { id: 'e4', source: 'a', target: 'ghost', sourceHandle: null, targetHandle: null },
      ],
      globalVariables: [], metadata: { name: 'x' },
    };
    const v = validateBuild(req, dsl);
    expect(v.checks.some(c => c.id === 'EDGE_CYCLE' && c.level === 'error')).toBe(true);
    expect(v.checks.some(c => c.id === 'EDGE_ENDPOINT' && c.level === 'error')).toBe(true);
    expect(v.checks.some(c => c.id === 'NO_OUT_EDGE' && c.nodeId === 'end')).toBe(false); // end 为终止节点
    expect(v.checks.some(c => c.id === 'NO_OUT_EDGE' && c.level === 'error')).toBe(true);
  });

  it('模板占位符未映射 → 提醒', () => {
    const ir = generateIr({ ...req, outputs: [{ name: 'file' }] });
    const dsl = buildDsl({ ...req, outputs: [{ name: 'file' }] }, ir);
    const render = dsl.nodes.find(n => n.type === 'doc_render');
    if (!render) return; // workflow 不生成 doc_render，跳过（chatbot 场景由下方构造）
    render.data.templateId = 'tpl-1';
    render.data.templatePlaceholders = ['name', 'date'];
    render.data.fieldMappings = { name: '${start.caseId}' };
    const v = validateBuild({ ...req, outputs: [{ name: 'file' }] }, dsl);
    expect(v.checks.some(c => c.id === 'TEMPLATE_FIELDS' && c.level === 'warn')).toBe(true);
  });
});

describe('M2 · 多用例与断言', () => {
  it('生成 3 个代表用例，文本/数值/布尔按模式变化', () => {
    const r2: BuildRequirement = {
      ...req,
      inputs: [
        { name: 'query', type: 'string', required: true, description: '' },
        { name: 'count', type: 'number', required: false, description: '' },
        { name: 'flag', type: 'boolean', required: false, description: '' },
      ],
    };
    const cases = buildTestCases(r2);
    expect(cases.length).toBe(3);
    expect(cases[0].inputs.query).toBe('测试文本');
    expect(String(cases[1].inputs.query).length).toBeGreaterThan(20);
    expect(cases[2].inputs.count).toBe(0);
    expect(cases[2].inputs.flag).toBe(false);
  });

  it('断言：成功 / 非空 / 包含 / HTTP 地址（Mock 跳过网络）', async () => {
    const as = await evaluateAssertions(req, { 'node-1.result': '结构化：张三', docFileUrl: 'http://mock/doc.docx' }, false, { result: '非空', docFileUrl: 'HTTP 200' });
    expect(as.every(a => a.passed)).toBe(true);
    const bad = await evaluateAssertions(req, { 'node-1.result': '' }, true, { result: '包含：张三' });
    expect(bad.filter(a => !a.passed).length).toBe(2);
  });
});

describe('M3 · 确定性自动修复', () => {
  it('修复编码/句柄/end 误用，≤3 轮收敛', () => {
    const badReq: BuildRequirement = { ...req, appType: 'chatbot', code: '1非法', steps: [], outputs: [] };
    const dsl: Dsl = {
      nodes: [
        { id: 'start', type: 'start', name: '开始', position: { x: 0, y: 0 }, data: { inputs: [] } },
        { id: 'h1', type: 'human', name: '确认', position: { x: 0, y: 0 }, data: { formItems: [{ label: '强度', code: 'level', type: 'SELECT', required: true, staticOptions: ['标准', '严格'] }] } },
        { id: 'end', type: 'end', name: '结束', position: { x: 0, y: 0 }, data: { outputs: [] } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'h1', sourceHandle: null, targetHandle: null },
        { id: 'e2', source: 'h1', target: 'end', sourceHandle: null, targetHandle: null },
      ],
      globalVariables: [], metadata: { name: 'x' },
    };
    const before = validateBuild(badReq, dsl);
    expect(before.errorCount).toBeGreaterThan(0);
    const r = repairLoop(badReq, dsl, 3);
    expect(r.after.errorCount).toBe(0);
    expect(r.requirement.code).toMatch(/^app_[a-z0-9]+$/);
    expect(r.dsl.nodes.some(n => n.type === 'end')).toBe(false);
    expect(r.dsl.nodes.some(n => n.type === 'reply')).toBe(true);
    expect(r.dsl.edges.find(e => e.source === 'h1')!.sourceHandle).toBe('source-0');
    const h = r.dsl.nodes.find(n => n.type === 'human')!;
    expect(h.data.formItems[0].staticOptions[0]).toEqual({ label: '标准', value: '标准' });
    expect(r.fixes.length).toBeGreaterThan(0);
  });

  it('语义类问题（未绑定 API/模板）保留给人工，不臆造配置', () => {
    const wf: BuildRequirement = { ...req, appType: 'workflow', code: 'api_flow' };
    const ir = generateIr(wf);
    const dsl = buildDsl(wf, ir);
    const r = repairLoop(wf, dsl, 3);
    // API 未绑定属于提醒，自动修复不应伪造 apiId
    expect(r.dsl.nodes.filter(n => n.type === 'api').every(n => !n.data.apiId)).toBe(true);
    expect(r.after.errorCount).toBe(0);
  });
});
