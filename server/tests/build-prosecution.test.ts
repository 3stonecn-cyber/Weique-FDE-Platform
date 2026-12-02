import { describe, it, expect } from 'vitest';
import { buildChatReply, buildScenarioChatReply } from '../src/buildChat';
import {
  detectScenario, scenarioScripts, PROSECUTION_REVIEW_SCENARIO, SCENARIO_DEFAULTS,
} from '../src/buildScenarios';
import { generateIr, buildDsl, derivePlan, emptyRequirement, validateBuild, humanActionValue } from '../src/build';
import { buildTestCases } from '../src/buildVerify';

const PROMPT = `【平台】http://192.168.1.117:1881　【模式】Chatbot　【权限】共享
【名称】起诉书AI评查_PXL　【编号】Test01_PXL　【描述】Deepseek自动构建
【功能】用户上传起诉书（附件 OCR 取正文），依据《检察机关起诉书制作规范指引》54 条规则进行质量评查。
【评查要求】1、逐条对照 54 条规则，覆盖"首部/被告人基本情况/案由和案件审查过程/案件事实/证据/起诉要求和根据/其它事项"七大模块；2、LLM 节点开启流式（replyMessage.enabled=true），输出 Markdown 报告。
【报告结构】一、报告基本信息；二、评查概述；三、分模块评查与修改建议；四、百分制评分；五、评查结论。
【修改对照表】修改前｜修改后｜理由。
【输出两份文件（doc_render）】1、起诉书质量评查报告；2、起诉书原文。`;

function makeReq() {
  const req = emptyRequirement();
  req.name = '起诉书AI评查_PXL';
  req.code = 'Test01_PXL';
  req.appType = 'chatbot';
  req.category = 2;
  req.scenario = PROSECUTION_REVIEW_SCENARIO;
  return req;
}

describe('场景蓝图：起诉书 AI 质量评查（prosecution-review）', () => {
  it('能从验收提示词识别场景', () => {
    expect(detectScenario(PROMPT)).toBe(PROSECUTION_REVIEW_SCENARIO);
    // 材料脱敏提示词不应误判为评查
    expect(detectScenario('把公检法卷宗材料脱敏后输出文件')).toBe('legal-doc-desense');
  });

  it('对话补丁带入 10 步需求、人工表单与元数据（含【编号】格式）', () => {
    const r = buildScenarioChatReply(PROMPT, PROSECUTION_REVIEW_SCENARIO);
    expect(r.patch.scenario).toBe(PROSECUTION_REVIEW_SCENARIO);
    expect(r.patch.name).toBe('起诉书AI评查_PXL');
    expect(r.patch.code).toBe('Test01_PXL');
    expect(r.patch.description).toBe('Deepseek自动构建');
    expect(r.patch.appType).toBe('chatbot');
    expect(r.patch.visibility).toBe(1);
    expect(r.patch.steps?.length).toBe(10);
    expect(r.patch.interactions?.[0]?.fields.map(f => f.code)).toEqual(['caseNo', 'extraNote', 'scope']);
    expect(r.patch.outputs?.map(o => o.name)).toEqual(['评查报告', '起诉书原文']);
    expect(r.reply).toContain('起诉书 AI 质量评查');
    expect(r.reply).toContain('10 个节点');
  });

  it('规则回退也能识别完整场景而不是线性简化流程', () => {
    const r = buildChatReply({ messages: [{ role: 'user', content: PROMPT }], requirement: null });
    expect(r.patch?.scenario).toBe(PROSECUTION_REVIEW_SCENARIO);
    expect(r.patch?.steps?.length).toBe(10);
  });

  it('生成 10 节点 / 9 边，节点顺序与真实 Test01_PXL 一致', () => {
    const req = makeReq();
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    expect(dsl.nodes.length).toBe(10);
    expect(dsl.edges.length).toBe(9);
    expect(dsl.nodes.map(n => n.id)).toEqual([
      'start-pxl', 'human-pxl', 'loop-pxl', 'script-combine', 'llm-pxl',
      'script-format', 'docrender-pxl', 'reply-end', 'docrender-rev', 'reply-progress',
    ]);
    const v = validateBuild(req, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.warnCount).toBe(0);
    const plan = derivePlan(req, ir);
    expect(plan.source).toBe('scenario');
    expect(plan.ops.length).toBe(10);
  });

  it('LLM 流式、54 条规则、七大模块与 9 项评分齐全', () => {
    const ir = generateIr(makeReq());
    const llm = ir.nodes.find(n => n.id === 'llm-pxl')!.data;
    expect(llm.replyMessage?.enabled).toBe(true);
    expect(llm.replyMessage?.template).toBe('${llm-pxl.result}');
    expect(llm.modelParamValues?.max_tokens?.value).toBe('32768');
    const sys = llm.messages[0].content;
    expect(sys).toContain('54条');
    for (const m of ['首部', '被告人（单位）基本情况', '案由和案件审查过程', '案件事实', '证据', '起诉要求和根据', '其它事项']) {
      expect(sys).toContain(m);
    }
    const user = llm.messages[1].content;
    expect(user).toContain('${script-combine.text}');
    expect(user).toContain('${human-pxl.scope}');
  });

  it('OCR 子流程与两份文书模板绑定，分支句柄正确', () => {
    const ir = generateIr(makeReq());
    const byId = new Map(ir.nodes.map(n => [n.id, n]));
    expect((byId.get('loop-pxl')!.data as any).workflowId).toBe(SCENARIO_DEFAULTS.ocrWorkflowId);
    expect((byId.get('docrender-pxl')!.data as any).templateId).toBe(SCENARIO_DEFAULTS.reviewReportTemplateId);
    expect((byId.get('docrender-rev')!.data as any).templateId).toBe(SCENARIO_DEFAULTS.originalTemplateId);
    const fm = (byId.get('docrender-pxl')!.data as any).fieldMappings;
    expect(fm.s1).toBe('${script-format.s1}');
    expect(fm.m7_5_reason).toBe('${script-format.m7_5_reason}');
    const humanEdge = ir.edges.find(e => e.source === 'human-pxl')!;
    expect(humanEdge.sourceHandle).toBe('source-0');
    const renderEdge = ir.edges.find(e => e.source === 'script-format')!;
    expect(renderEdge.sourceHandle).toBe('source-0');
    expect(renderEdge.targetHandle).toBe('target-0');
  });

  it('人工节点续跑动作取 DSL 配置（start，而非固定 confirm）', () => {
    const req = makeReq();
    const dsl = buildDsl(req, generateIr(req));
    expect(humanActionValue(JSON.stringify(dsl), 'human-pxl')).toBe('start');
    expect(humanActionValue(JSON.stringify({ nodes: [] }), 'x')).toBe('confirm');
  });

  it('验证只生成 1 个代表性用例，并使用内置起诉书样本与评分断言', () => {
    const req = makeReq();
    const cases = buildTestCases(req);
    expect(cases.length).toBe(1);
    expect(String(cases[0].inputs.query)).toContain('苏检刑诉〔2026〕88号');
    expect(String(cases[0].inputs.query)).toContain('此致');
    expect(cases[0].expect.totalScore).toBe('非空');
    expect(cases[0].expect.grade).toBe('非空');
  });

  it('脚本可执行：合并附件 + 解析评分/模块对照表/原文排版', () => {
    const s = scenarioScripts(PROSECUTION_REVIEW_SCENARIO);
    const load = (src: string) => new Function(`${src}\nreturn main;`)() as (a: any) => any;
    const combine = load(s['script-combine']);
    const format = load(s['script-format']);

    const c = combine({ ocrResults: [{ result: '江苏省苏州市人民检察院\n起诉书\n苏检刑诉〔2026〕1号\n正文' }], query: '' });
    expect(c.text).toContain('【附件1】');
    expect(c.text).toContain('起诉书');
    expect(combine({ ocrResults: [], query: '直接粘贴的正文' }).text).toBe('直接粘贴的正文');

    const raw = [
      '# 起诉书质量评查报告',
      '- 被评查文书及编号：起诉书（苏检刑诉〔2026〕1号）',
      '- 承办检察院及承办人：江苏省苏州市人民检察院 张三',
      '- 评查日期：2026-11-21',
      '- 评查方式：AI全量扫描',
      '- 总体评价：总体规范',
      '- 数据统计：触发预警2处；建议3处',
      '## 三、分模块评查与修改建议',
      '### 首部',
      '评查概况：首部基本规范',
      '1. 修改前：江苏省苏州市人民检察院',
      '- 修改后：江苏省苏州市人民检察院',
      '- 理由：符合规则1',
      '### 被告人（单位）基本情况',
      '评查概况：需补充文化程度',
      '1. 修改前：被告人张明',
      '- 修改后：被告人张明，男，1990年出生，初中文化',
      '- 理由：违反规则4、8',
      '## 四、百分制评分',
      '1. 被告人基本情况：8/10',
      '2. 案由与案件来源：5/5',
      '3. 案件事实叙述：18/20',
      '4. 罪名认定与法律适用：19/20',
      '5. 量刑情节：9/10',
      '6. 认罪认罚：5/5',
      '7. 附件材料：9/10',
      '8. 程序合规：9/10',
      '9. 与判决结果对比：9/10',
      '## 五、评查结论',
      '- 综合等次：优秀',
      '- 系统生成时间：2026-11-21 12:00',
    ].join('\n');
    const origText = [
      '江苏省苏州市人民检察院',
      '起诉书',
      '苏检刑诉〔2026〕1号',
      '被告人张明，男，1990年出生。',
      '本案由苏州市公安局侦查终结。',
      '此致',
      '江苏省苏州市中级人民法院',
      '检察员：李四',
      '2026年11月21日',
      '附：1. 证据清单',
    ].join('\n');
    const out = format({ raw, origText });
    expect(out.totalScore).toBe('91');
    expect(out.grade).toBe('优秀');
    expect(out.s1).toBe('8');
    expect(out.s9).toBe('9');
    expect(out.m1_overview).toContain('首部基本规范');
    expect(out.m1_1_before).toContain('江苏省苏州市人民检察院');
    expect(out.m2_1_after).toContain('初中文化');
    expect(out.m2_1_reason).toContain('规则4、8');
    expect(out.org).toBe('江苏省苏州市人民检察院');
    expect(out.title).toBe('起诉书');
    expect(out.docNo).toBe('苏检刑诉〔2026〕1号');
    expect(out.body).toContain('本案由苏州市公安局侦查终结');
    expect(out.court).toBe('此致');
    expect(out.courtName).toBe('江苏省苏州市中级人民法院');
    expect(out.sign).toContain('检察员：李四');
    expect(out.attach).toContain('附：1. 证据清单');
  });
});
