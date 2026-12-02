import { describe, it, expect } from 'vitest';
import { emptyRequirement, generateIr, buildDsl, validateBuild, derivePlan, parseRequirementLocal, requirementFromTemplate, flattenSsePayload } from '../src/build';
import { detectScenario, scenarioScripts, LEGAL_DESENSE_SCENARIO, SCENARIO_DEFAULTS } from '../src/buildScenarios';
import { buildChatReply } from '../src/buildChat';

const PROMPT = `新构建一个适用公检法卷宗材料脱敏使用的 Chatbot 工作流。平台地址： http://192.168.1.117:1881/ 模式：Chatbot 名称：材料脱敏 编号：test03_pxl_1 类型：共享 描述：Agent自动构建，适用公检法卷宗材料脱敏 标签：通用任务 要求：1、先 找法律、法规、制度对公检法材料的 脱敏的相关文件 和条款 + 原文，方便优化提示词使用；2、参考 JSON文件，进行构建。3、 流程初始输入考虑两种场景：一种是用户通过附件上传；一种是直接在提问时已存在需要脱敏的文件 4、输出脱敏小结：包括 -法律参考的文件名、条款和原文（此部分如固定，可固定放入节点后输出） --脱敏的类型（如手机号、身份证号等），原材料内容（18651510099），脱敏后内容（186xxxxxxxx） --脱敏结论和提醒，如内容由 AI 生成，请仔细甄别 5、输出文件，如是上传文件模式，输出脱敏后文件，最终呈现要使用文件渲染节点渲染成与源文件格式排版一致，并在会话中调用在线编辑器呈现 6、最终通过进行流程调用与效果验收 提醒：- 要充分运用好人工交互节点来判断用户具体需求意图，以及在相关意图或细节不明确时提示用户进行必要补充完善`;

function desenseReq() {
  const req = emptyRequirement();
  req.name = '材料脱敏';
  req.code = 'test03_pxl_1';
  req.description = 'Agent自动构建，适用公检法卷宗材料脱敏';
  req.scenario = LEGAL_DESENSE_SCENARIO;
  req.model = '2104821940551671809';
  return req;
}

describe('场景蓝图：公检法卷宗材料脱敏（legal-doc-desense）', () => {
  it('能从验收提示词识别场景', () => {
    expect(detectScenario(PROMPT)).toBe(LEGAL_DESENSE_SCENARIO);
    expect(detectScenario('做一个普通的材料脱敏助手')).toBeNull();
  });

  it('模板/自然语言解析自动带入场景与结构化步骤', () => {
    const tpl = requirementFromTemplate('tm-desense', '');
    expect(tpl.scenario).toBe(LEGAL_DESENSE_SCENARIO);
    expect(tpl.steps.length).toBe(10);
    const parsed = parseRequirementLocal(PROMPT, emptyRequirement());
    expect(parsed.scenario).toBe(LEGAL_DESENSE_SCENARIO);
    expect(parsed.steps.some(s => s.kind === 'manual')).toBe(true);
  });

  it('生成的节点图与 2.0 已验收工作流结构一致（12 节点 / 11 边）', () => {
    const ir = generateIr(desenseReq());
    expect(ir.nodes.map(n => n.id)).toEqual([
      'start-pm', 'loop-ocr', 'script-combine', 'condition-material', 'reply-need-material', 'human-req',
      'script-regex', 'llm-identify', 'script-merge', 'reply-summary', 'doc-render', 'reply-done',
    ]);
    expect(ir.edges.map(e => [e.source, e.sourceHandle, e.target])).toEqual([
      ['start-pm', null, 'loop-ocr'],
      ['loop-ocr', null, 'script-combine'],
      ['script-combine', null, 'condition-material'],
      ['condition-material', 'source-0', 'human-req'],
      ['condition-material', 'source-1', 'reply-need-material'],
      ['human-req', 'source-0', 'script-regex'],
      ['script-regex', null, 'llm-identify'],
      ['llm-identify', null, 'script-merge'],
      ['script-merge', null, 'reply-summary'],
      ['reply-summary', null, 'doc-render'],
      ['doc-render', null, 'reply-done'],
    ]);
    const byId = new Map(ir.nodes.map(n => [n.id, n]));
    expect(byId.get('loop-ocr')?.data.workflowId).toBe(SCENARIO_DEFAULTS.ocrWorkflowId);
    expect(byId.get('doc-render')?.data.templateId).toBe(SCENARIO_DEFAULTS.docTemplateId);
    expect(byId.get('llm-identify')?.data.model).toBe('2104821940551671809');
    expect(byId.get('human-req')?.data.formItems.map((f: any) => f.code)).toEqual(['srcView', 'preview', 'strength', 'keepWords', 'addWords']);
    expect(byId.get('condition-material')?.data.conditions[1].rules).toEqual([]);
  });

  it('计划预览标记为场景蓝图，且无阻断错误', () => {
    const req = desenseReq();
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    const plan = derivePlan(req, ir);
    expect(plan.source).toBe('scenario');
    expect(plan.ops.length).toBe(12);
    const v = validateBuild(req, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.checks.find(c => c.id === 'TEMPLATE_UNSET')).toBeUndefined();
    expect(v.checks.find(c => c.id === 'SUBFLOW_UNSET')).toBeUndefined();
  });

  it('摘要节点内置法律依据原文，LLM 节点包含 13 类标识约束', () => {
    const ir = generateIr(desenseReq());
    const summary = ir.nodes.find(n => n.id === 'reply-summary')!.data.content as string;
    expect(summary).toContain('法释〔2016〕19号');
    expect(summary).toContain('第八条');
    expect(summary).toContain('第十条');
    expect(summary).toContain('个人信息保护法');
    expect(summary).toContain('第七十三条');
    expect(summary).toContain('${script-merge.hitList}');
    const llm = ir.nodes.find(n => n.id === 'llm-identify')!.data;
    expect(llm.messages[0].content).toContain('PERSON');
    expect(llm.messages[0].content).toContain('CASE_NO');
    expect(llm.messages[1].content).toContain('${human-req.keepWords}');
  });

  it('脚本可执行：合并/规则脱敏/合并替换（示例手机号与姓名）', () => {
    const s = scenarioScripts();
    const load = (src: string) => new Function(`${src}\nreturn main;`)() as (a: any) => any;
    const combine = load(s['script-combine']);
    const regex = load(s['script-regex']);
    const merge = load(s['script-merge']);

    const c = combine({ ocrResults: [{ result: '附件正文：张明，手机号 18651510099' }], query: '' });
    expect(c.hasMaterial).toBe('1');
    expect(c.material).toContain('附件正文');
    const r = regex({ materials: c.material });
    expect(r.masked).toContain('186****0099');
    expect(r.hitCount).toBe('1');
    const m = merge({
      masked: r.masked, llmResult: JSON.stringify([{ type: 'PERSON', surface: '张明' }]),
      strength: 'standard', keepWords: '', addWords: '', hitBrief: r.hitBrief, material: c.material,
    });
    expect(m.cleanText).not.toContain('张明');
    expect(m.cleanText).toContain('张某');
    expect(m.hitList).toContain('姓名：张明 → 张某');
    expect(m.conclusion).toContain('请人工复核');
    expect(m.filename).toContain('脱敏');
  });

  it('对话（规则回退）也能识别完整场景而不是一步式简化流程', () => {
    const r = buildChatReply({ messages: [{ role: 'user', content: PROMPT }], requirement: null });
    expect(r.patch?.scenario).toBe(LEGAL_DESENSE_SCENARIO);
    expect(r.patch?.steps?.length).toBe(10);
    expect(r.patch?.interactions?.[0]?.fields.some(f => f.code === 'strength')).toBe(true);
  });
});

describe('真实 2.0 SSE 事件展平（人工节点/输出字段在 data 内）', () => {
  it('把 data.nodeType/status/outputs 展平到顶层，保留 workflowRunId', () => {
    const d = flattenSsePayload({ event: 'node_finished', workflowRunId: 'r1', nodeId: 'human-req', data: { nodeName: '需求确认', nodeType: 'human', status: 'success', outputs: { strength: 'standard' } } });
    expect(d.workflowRunId).toBe('r1');
    expect(d.nodeType).toBe('human');
    expect(d.status).toBe('success');
    expect(d.outputs.strength).toBe('standard');
  });
});
