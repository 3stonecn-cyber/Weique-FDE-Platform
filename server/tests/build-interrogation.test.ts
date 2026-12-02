import { describe, it, expect } from 'vitest';
import { buildChatReply, buildScenarioChatReply } from '../src/buildChat';
import {
  detectScenario, scenarioScripts, scenarioVerifySpec, scenarioReply,
  scenarioRequirementPatch, INTERROGATION_OUTLINE_SCENARIO,
} from '../src/buildScenarios';
import { INTERROGATION_LEGAL_REFS } from '../src/buildScenariosInterrogation';
import {
  generateIr, buildDsl, derivePlan, emptyRequirement, validateBuild, defaultFormData,
} from '../src/build';

const PROMPT = `检察院讯问提纲生成 Chatbot 工作流提示词
平台地址： http://192.168.1.117:1881/
模式：Chatbot
名称：讯问提纲生成
编号：test04_pxl_2
类型：共享
描述：Agent自动构建，基于案情、犯罪事实、以往笔录的矛盾点与印证点，运用讯问技巧生成检察院讯问提纲
标签：通用任务

要求
先查找法律、法规、制度中关于讯问顺序、个别讯问、权利告知、认罪认罚告知、非法证据排除、供述与辩解审查、翻供原因讯问的条款原文，以及讯问技巧合法边界的规范依据，作为提示词约束基础；固定法律依据部分放入节点后输出。

流程初始输入考虑两种场景：
场景 A（附件上传）：用户上传案件基本信息、犯罪事实材料、以往讯问笔录、证据材料、讯问要点等文件；
场景 B（对话内已有材料）：用户在提问时直接粘贴或描述案情、以往笔录片段、讯问要点，由 Chatbot 解析，不强制附件。

产出定位：最终输出是讯问提纲，主体是一组按讯问顺序排列、可直接开口讯问的具体问题。
输出讯问小结，包括法律参考、提纲概览、生成结论与提醒：AI 生成，请仔细甄别。
输出文件：上传文件模式下输出讯问提纲文件，经文件渲染节点渲染为与源文件格式排版一致的文档。

提醒
嫌疑人人数 ≥ 2 时，确认嫌疑人清单完整性及是否逐人分别成文；
矛盾点、印证点梳理完成后，先将双向梳理表交用户过目，逐项确认纳入/不纳入/补充，再生成问题；
诉讼阶段（审查逮捕/审查起诉）不明确时确认；
涉嫌罪名或基本犯罪事实缺失时请求补充，不得生成空泛提纲；
材料中某事实单元缺关键要素（时间、金额、去向等）影响精准设问时，提示补充；
确认是否保留问题后的〔依据〕〔目的/提示〕〔技巧〕标注（默认保留）。`;

function makeReq() {
  const req = emptyRequirement();
  req.name = '讯问提纲生成';
  req.code = 'test04_pxl_2';
  req.appType = 'chatbot';
  req.category = 2;
  req.scenario = INTERROGATION_OUTLINE_SCENARIO;
  return req;
}

function loadMain(src: string): (args: any) => any {
  // 平台脚本节点是 `function main(...) {}`，这里按同样方式执行
  return new Function(`${src}\nreturn main;`)() as (args: any) => any;
}

const FENCED_ANALYSIS = [
  '```json',
  JSON.stringify({
    case: {
      cause: '盗窃罪', stage: '审查起诉',
      suspects: [{ name: '张明', role: '主犯' }, { name: '李强', role: '从犯' }],
      separateDoc: '逐人分别成文',
    },
    contradictions: [
      { id: 'C1', point: '现金数额矛盾', prior: '5000元', now: '8000元', basis: '张明两次笔录', gap: '以哪次为准' },
      { id: 'C2', point: '是否预谋矛盾', prior: '独自作案', now: '二人预谋', basis: '张明两次笔录', gap: '预谋时间地点' },
    ],
    corroborations: [
      { id: 'R1', point: '监控印证二人同行', statement: '李强在楼道望风', evidence: '监控视频', basis: '监控' },
    ],
    factUnits: [
      { id: 'F1', fact: '入户盗窃现金', time: '2026-04-30', amount: '8000', destination: '', missing: ['赃款去向'] },
    ],
    missingInfo: [],
  }),
  '```',
].join('\n');

describe('场景蓝图：检察院讯问提纲生成（interrogation-outline）', () => {
  it('能从验收提示词识别场景，且不误伤起诉书评查/脱敏', () => {
    expect(detectScenario(PROMPT)).toBe(INTERROGATION_OUTLINE_SCENARIO);
    expect(detectScenario('对起诉书做 AI 质量评查')).not.toBe(INTERROGATION_OUTLINE_SCENARIO);
    expect(detectScenario('把公检法卷宗材料脱敏')).not.toBe(INTERROGATION_OUTLINE_SCENARIO);
  });

  it('对话补丁带入 17 步需求、3 个人工交互与元数据', () => {
    const r = buildScenarioChatReply(PROMPT, INTERROGATION_OUTLINE_SCENARIO);
    expect(r.patch.scenario).toBe(INTERROGATION_OUTLINE_SCENARIO);
    expect(r.patch.name).toBe('讯问提纲生成');
    expect(r.patch.code).toBe('test04_pxl_2');
    expect(r.patch.appType).toBe('chatbot');
    expect(r.patch.visibility).toBe(1);
    expect(r.patch.steps?.length).toBe(17);
    expect(r.patch.interactions?.map(i => i.title)).toEqual(['受案信息确认', '嫌疑人清单确认', '梳理结果确认']);
    expect(r.patch.outputs?.map(o => o.name)).toEqual(['讯问提纲', '讯问提纲文件']);
    expect(r.reply).toContain('19 个节点');
    expect(r.reply).toContain('强制交互');
  });

  it('规则回退也能识别完整场景而不是线性简化流程', () => {
    const r = buildChatReply({ messages: [{ role: 'user', content: PROMPT }], requirement: null });
    expect(r.patch?.scenario).toBe(INTERROGATION_OUTLINE_SCENARIO);
    expect(r.patch?.steps?.length).toBe(17);
    expect(r.suggestions).toContain('查看双向梳理表节点');
  });

  it('生成 19 节点 / 18 边，0 错误 0 警告，计划来源为场景蓝图', () => {
    const req = makeReq();
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    expect(dsl.nodes.length).toBe(19);
    expect(dsl.edges.length).toBe(18);
    expect(dsl.nodes.map(n => n.id)).toEqual([
      'start-ix', 'loop-ocr', 'script-combine', 'condition-material', 'reply-need-material',
      'human-intake', 'script-intake', 'condition-intake', 'reply-need-info', 'human-suspect',
      'llm-analyze', 'script-table', 'reply-table', 'human-review', 'llm-outline',
      'script-format', 'reply-summary', 'doc-render', 'reply-done',
    ]);
    const v = validateBuild(req, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.warnCount).toBe(0);
    const plan = derivePlan(req, ir);
    expect(plan.source).toBe('scenario');
    expect(plan.ops.length).toBe(19);
  });

  it('两处 LLM 均配置模型并开启流式，固定法律依据随小结输出', () => {
    const ir = generateIr(makeReq());
    const analyze = ir.nodes.find(n => n.id === 'llm-analyze')!.data;
    const outline = ir.nodes.find(n => n.id === 'llm-outline')!.data;
    expect(analyze.model).toBe('2104821940551671809');
    expect(outline.model).toBe('2104821940551671809');
    expect(outline.replyMessage?.enabled).toBe(true);
    expect(String(outline.messages[0].content)).toContain('〔使命：');
    expect(String(outline.messages[0].content)).toContain('个别讯问');
    const summary = ir.nodes.find(n => n.id === 'reply-summary')!.data.content;
    expect(summary).toContain('法律参考');
    expect(summary).toContain('第一百二十条');
    expect(summary).toContain('生成结论与提醒');
    expect(summary).toContain('${script-format.conclusion}');
    const done = ir.nodes.find(n => n.id === 'reply-done')!.data.content;
    expect(done).toContain('AI 生成，请仔细甄别');
  });

  it('人工节点默认值覆盖六类强制交互（阶段/罪名/人数/分案/标注/双向确认）', () => {
    const req = makeReq();
    req.interactions = scenarioRequirementPatch(INTERROGATION_OUTLINE_SCENARIO).interactions ?? [];
    const intake = defaultFormData(req, '受案信息确认');
    expect(intake.stage).toBe('审查起诉');
    expect(intake.charge).toBe('盗窃罪');
    expect(intake.factsBrief).toBeTruthy();
    expect(intake.suspectCount).toBe('2');
    expect(intake.separateDoc).toBe('逐人分别成文');
    expect(intake.keepAnnotation).toBe('keep');
    const suspect = defaultFormData(req, '嫌疑人清单确认');
    expect(suspect.countConfirm).toBe('yes');
    expect(suspect.separateConfirm).toBe('逐人分别成文');
    const review = defaultFormData(req, '梳理结果确认');
    expect(review.decisions).toBeTruthy();
    expect(review.keepAnnotation).toBe('keep');
  });

  it('文书渲染绑定讯问提纲模板，含正文/法律依据映射并可覆盖', () => {
    const req = makeReq();
    const ir = generateIr(req);
    const render = ir.nodes.find(n => n.id === 'doc-render')!.data;
    expect(render.templateId).toBe('2124000566662311937');
    expect(Object.keys(render.fieldMappings)).toEqual([
      'docTitle', 'caseInfo', 'metaInfo', 'overview', 'outlineBody', 'legalRefs', 'conclusion',
    ]);

    const custom = makeReq();
    custom.scenarioConfig = { outlineTemplateId: '999' };
    const customRender = generateIr(custom).nodes.find(n => n.id === 'doc-render')!.data;
    expect(customRender.templateId).toBe('999');
  });

  it('合并材料脚本同时支持附件与对话粘贴，空材料时给出提示分支', () => {
    const combine = loadMain(scenarioScripts(INTERROGATION_OUTLINE_SCENARIO)['script-combine']);
    const withFile = combine({ ocrResults: [{ result: '起诉意见书正文' }], query: '补充：两名嫌疑人' });
    expect(withFile.hasMaterial).toBe('1');
    expect(withFile.material).toContain('【附件1】');
    expect(withFile.material).toContain('【用户说明】');
    expect(withFile.sourceNote).toContain('附件 1 份');

    const chatOnly = combine({ ocrResults: [], query: '张明与李强共同入户盗窃8000元' });
    expect(chatOnly.hasMaterial).toBe('1');
    expect(chatOnly.sourceNote).toBe('对话文本输入');

    const empty = combine({ ocrResults: [], query: '   ' });
    expect(empty.hasMaterial).toBe('0');
  });

  it('规范化脚本解析中文/阿拉伯人数并生成统一受案信息', () => {
    const intake = loadMain(scenarioScripts(INTERROGATION_OUTLINE_SCENARIO)['script-intake']);
    const two = intake({
      stage: '审查起诉', charge: '盗窃罪', factsBrief: '二人入户盗窃',
      suspectCount: '两名', suspectList: '张明（主犯）、李强（从犯）',
      separateDoc: '逐人分别成文', keepAnnotation: 'keep', supplement: '重点问赃款去向',
      sourceNote: '附件 2 份',
    });
    expect(two.suspectCountNum).toBe('2');
    expect(two.multiSuspect).toBe('1');
    expect(two.caseInfo).toContain('审查起诉');
    expect(two.intakeComplete).toBe('1');
    expect(two.intakeText).toContain('重点问赃款去向');
    expect(two.annotationText).toBe('保留');

    const one = intake({
      stage: '', charge: '盗窃罪', factsBrief: '单人盗窃', suspectCount: '1',
      suspectList: '', separateDoc: '', keepAnnotation: 'omit', supplement: '', sourceNote: '对话文本输入',
    });
    expect(one.suspectCountNum).toBe('1');
    expect(one.multiSuspect).toBe('0');
    expect(one.caseInfo).toContain('不明确');
    expect(one.annotationText).toBe('不保留');

    const lacking = intake({
      stage: '不明确', charge: '', factsBrief: '', suspectCount: '0', suspectList: '',
      separateDoc: '', keepAnnotation: 'keep', supplement: '', sourceNote: '对话文本输入',
    });
    expect(lacking.intakeComplete).toBe('0');
    expect(lacking.intakeMissing).toContain('涉嫌罪名');
    expect(lacking.intakeMissing).toContain('基本犯罪事实');
    expect(lacking.intakeMissing).toContain('诉讼阶段');
    expect(lacking.intakeMissing).toContain('嫌疑人人数');
  });

  it('双向梳理脚本剥离代码围栏，统计矛盾/印证/缺口并给出默认确认项', () => {
    const table = loadMain(scenarioScripts(INTERROGATION_OUTLINE_SCENARIO)['script-table']);
    const r = table({ llmResult: FENCED_ANALYSIS, fallbackMaterial: '' });
    expect(r.contraCount).toBe('2');
    expect(r.corrobCount).toBe('1');
    expect(r.caseCause).toBe('盗窃罪');
    expect(r.caseStage).toBe('审查起诉');
    expect(r.suspectSummary).toBe('张明、李强');
    expect(r.tableText).toContain('| 矛盾点 | C1 |');
    expect(r.tableText).toContain('| 印证点 | R1 |');
    expect(r.factGapText).toContain('赃款去向');
    expect(r.suggestDecision).toBe('C1纳入、C2纳入、R1纳入');

    const broken = table({ llmResult: '模型没有返回 JSON', fallbackMaterial: '材料' });
    expect(broken.contraCount).toBe('0');
    expect(broken.tableText).toContain('未从材料中结构化提取到矛盾点/印证点');
    expect(broken.factGapText).toContain('未发现影响精准设问的关键要素缺口');
  });

  it('提纲小结脚本统计问题/技巧/使命，生成概览、文件名与固定法条', () => {
    const fmt = loadMain(scenarioScripts(INTERROGATION_OUTLINE_SCENARIO)['script-format']);
    const md = [
      '# 讯问提纲',
      '## 一、讯问准备与权利告知',
      '1. 我们是苏州市姑苏区人民检察院的检察人员，现依法对你进行讯问。你是否清楚诉讼权利？',
      '〔使命：程序保障〕〔技巧：权利告知〕〔依据：刑诉法第120条〕〔目的/提示：确认已告知〕',
      '**2.** 你到案经过如何？',
      '〔使命：查明事实〕〔技巧：开放式提问〕〔依据：材料未载明〕〔目的/提示：核实到案细节〕',
      '**3.** 你第一次笔录说现金5000元，第二次说8000元，为何不一致？',
      '〔使命：突破矛盾〕〔技巧：矛盾点质问〕〔依据：张明两次笔录〕〔目的/提示：固定数额〕',
      '关键要素缺口：',
      '4. 预谋的具体时间地点未载明。',
      '5. 赃款去向未载明。',
    ].join('\n');
    const r = fmt({
      llmResult: md, charge: '盗窃罪', stage: '审查起诉', suspectList: '张明、李强',
      separateDoc: '逐人分别成文', suspectCount: '2', contraCount: '2', corrobCount: '1',
      factGapText: 'F1 入户盗窃现金：缺赃款去向', decisions: 'C1纳入、C2纳入、R1纳入', keepAnnotation: 'keep',
    });
    expect(r.questionTotal).toBe('3');
    expect(r.techniqueStats).toContain('权利告知×1');
    expect(r.techniqueStats).toContain('矛盾点质问×1');
    expect(r.overview).toContain('问题总数：3 个');
    expect(r.overview).toContain('矛盾点数/印证点数：2 / 1');
    expect(r.overview).toContain('关键要素缺口：F1 入户盗窃现金：缺赃款去向');
    expect(r.overview).toContain('标注保留：保留');
    expect(r.outlineBody).toContain('突破矛盾');
    expect(r.outlineBody).not.toContain('# 讯问提纲');
    expect(r.outlineBody).not.toContain('**');
    expect(r.outlineBody).toContain('2. 你到案经过如何？');
    expect(r.outlineBody).not.toContain('案件：');
    expect(r.outlineBody.startsWith('（一）讯问准备与权利告知')).toBe(true);
    expect(r.legalRefs).toContain('第一百二十条');
    expect(r.legalRefs).toContain('个别讯问');
    expect(r.docTitle).toBe('讯问提纲');
    expect(r.filename).toMatch(/^讯问提纲-盗窃罪-\d{8}$/);
  });

  it('固定法律依据覆盖七类条文且有合法边界，不是占位符', () => {
    const legal = INTERROGATION_LEGAL_REFS;
    for (const kw of [
      '第一百一十八条', '第一百一十九条', '第一百二十条', '第一百二十二条', '第一百二十三条',
      '第五十二条', '第五十五条', '第五十六条', '第十五条',
      '第二百五十八条', '第二百六十条', '第二百六十五条', '第二百六十九条', '第二百七十一条',
      '个别讯问', '认罪认罚', '非法证据', '翻供', '讯问技巧的合法边界',
    ]) {
      expect(legal).toContain(kw);
    }
    expect(legal).not.toContain('${');
    expect(legal.length).toBeGreaterThan(2000);
  });

  it('验证规格提供两人/矛盾供述/缺口样例与预期字段', () => {
    const spec = scenarioVerifySpec(INTERROGATION_OUTLINE_SCENARIO);
    expect(spec.sampleText).toContain('张明、李强');
    expect(spec.sampleText).toContain('现金只有5000元');
    expect(spec.sampleText).toContain('监控视频');
    const expectKeys = Object.keys(spec.expect);
    expect(expectKeys).toEqual(['questionTotal', 'overview', 'legalRefs', 'docTitle']);
  });

  it('场景说明与实际节点图一致（不再出现已删除的“是否多人作案”分支）', () => {
    const rep = scenarioReply(INTERROGATION_OUTLINE_SCENARIO);
    expect(rep).toContain('19 个节点');
    expect(rep).toContain('嫌疑人清单确认（人工，含≥2人核对与分案）');
    expect(rep).not.toContain('是否多人作案');
  });
});
