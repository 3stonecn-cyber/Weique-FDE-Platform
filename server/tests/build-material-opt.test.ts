import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { emptyRequirement, generateIr, buildDsl, validateBuild, parseRequirementLocal, importDslPayload } from '../src/build';
import { detectScenario, scenarioReply, matchScenarioByDsl, MATERIAL_OPT_SCENARIO, SCENARIO_DEFAULTS } from '../src/buildScenarios';

const FINAL_DSL = JSON.parse(readFileSync(path.join(process.cwd(), 'server/tests/fixtures/material-opt-final.dsl.json'), 'utf8'));

/** 能力比对：忽略画布元数据与「句柄写 null / 省略」差异 */
function canonical(dsl: any) {
  const nodes = (dsl.nodes ?? []).map((n: any) => {
    const { position: _p, ...rest } = n;
    return rest;
  });
  const edges = (dsl.edges ?? []).map((e: any) => ({
    id: e.id, source: e.source, target: e.target,
    sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null,
  }));
  return { nodes, edges };
}

const PROMPT = `模式：Chatbot 名称：材料文书优化 编号：test06_pxl_1 类型：共享 描述：Agent自动构建，适用写作优化 标签：通用任务 要求：1、先上传或录入需要优化的内容要求；2、流程初始输入考虑两种场景：一种是用户通过附件上传；一种是直接在提问时已存在需要的文件 4、建立文书模板，输出文件，如是上传文件模式，输出修改后文件，最终呈现要使用文件渲染节点渲染成与源文件格式排版一致，并在会话中调用在线编辑器呈现；如是文字内容，排版后输出 6、最终通过进行流程调用与效果验收 提醒：- 要充分运用好人工交互节点来判断用户具体需求意图，以及在相关意图或细节不明确时提示用户进行必要补充完善`;

function materialReq() {
  const req = emptyRequirement();
  req.name = '材料文书优化';
  req.code = 'test06_pxl_1';
  req.description = 'Agent自动构建，适用写作优化';
  req.scenario = MATERIAL_OPT_SCENARIO;
  req.model = '2104821940551671809';
  return req;
}

describe('场景蓝图：材料文书优化（material-opt）', () => {
  it('能从现场需求识别场景', () => {
    expect(detectScenario(PROMPT)).toBe(MATERIAL_OPT_SCENARIO);
    expect(detectScenario('把这份通知润色一下')).toBe(MATERIAL_OPT_SCENARIO);
    expect(detectScenario('构建一个数据抽取工作流')).toBeNull();
  });

  it('自然语言解析带入场景与结构化步骤', () => {
    const parsed = parseRequirementLocal(PROMPT, emptyRequirement());
    expect(parsed.scenario).toBe(MATERIAL_OPT_SCENARIO);
    expect(parsed.inputs.map(i => i.name)).toEqual(['query', 'fileIds']);
    expect(parsed.steps.length).toBe(11);
    expect(parsed.steps.some(s => s.kind === 'manual')).toBe(true);
    expect(parsed.steps.some(s => s.kind === 'render')).toBe(true);
  });

  it('节点图与现场已验收工作流一致（11 节点 / 10 边）', () => {
    const ir = generateIr(materialReq());
    expect(ir.nodes.map(n => n.id)).toEqual([
      'start-pm', 'loop-ocr', 'script-combine', 'condition-material', 'human-config',
      'llm-optimize', 'script-format', 'reply-summary', 'doc-render', 'reply-done', 'reply-need-material',
    ]);
    expect(ir.edges.map(e => [e.source, e.sourceHandle, e.target])).toEqual([
      ['start-pm', null, 'loop-ocr'],
      ['loop-ocr', null, 'script-combine'],
      ['script-combine', null, 'condition-material'],
      ['condition-material', 'source-0', 'human-config'],
      ['condition-material', 'source-1', 'reply-need-material'],
      ['human-config', 'source-0', 'llm-optimize'],
      ['llm-optimize', null, 'script-format'],
      ['script-format', null, 'reply-summary'],
      ['reply-summary', null, 'doc-render'],
      ['doc-render', null, 'reply-done'],
    ]);

    const byId = new Map(ir.nodes.map(n => [n.id, n]));
    const start = byId.get('start-pm') as any;
    expect(start.data.inputs.map((i: any) => i.name)).toEqual(['query', 'fileIds']);
    expect((byId.get('loop-ocr') as any).data.workflowId).toBe(SCENARIO_DEFAULTS.ocrWorkflowId);
    expect((byId.get('loop-ocr') as any).data.versionNumber).toBe(11); // 现场 OCR v11，优先于模板默认 v8

    const human = byId.get('human-config') as any;
    expect(human.data.formItems.map((f: any) => f.code)).toEqual(['preview', 'optType', 'optStyle', 'extra']);
    expect(human.data.formItems.find((f: any) => f.code === 'optType').staticOptions).toHaveLength(6);
    expect(human.data.formItems.find((f: any) => f.code === 'optStyle').staticOptions).toHaveLength(3);

    const llm = byId.get('llm-optimize') as any;
    expect(llm.data.messages[1].content).toContain('【优化后正文】');
    expect(llm.data.modelParamValues.temperature.value).toBe('0.4');

    const render = byId.get('doc-render') as any;
    expect(render.data.templateId).toBe(SCENARIO_DEFAULTS.materialOptTemplateId);
    expect(Object.keys(render.data.fieldMappings)).toEqual(['title', 'optimizedBody', 'changeNotes']);
    expect((byId.get('condition-material') as any).data.conditions[1].rules).toEqual([]);
  });

  it('DSL 通过本地阻断校验，并满足 Chatbot fileIds 契约', () => {
    const req = materialReq();
    const dsl = buildDsl(req, generateIr(req));
    const v = validateBuild(req, dsl);
    expect(v.checks.filter(c => c.level === 'error')).toEqual([]);
    const start: any = dsl.nodes.find(n => n.type === 'start');
    expect(start.data.inputs.some((i: any) => i.name === 'fileIds')).toBe(true);
  });

  it('场景回复说明双输入、人工意图确认与模板渲染边界', () => {
    const reply = scenarioReply(MATERIAL_OPT_SCENARIO);
    expect(reply).toContain('11 个节点');
    expect(reply).toContain('fileIds');
    expect(reply).toContain('优化意图确认');
    expect(reply).toContain('以绑定模板为准');
  });

  it('现场最终 DSL：结构识别为 material-opt 并恢复名称/编码/结构化需求', () => {
    expect(matchScenarioByDsl(FINAL_DSL)).toBe(MATERIAL_OPT_SCENARIO);
    const imp = importDslPayload(FINAL_DSL);
    expect(imp.requirement.scenario).toBe(MATERIAL_OPT_SCENARIO);
    expect(imp.requirement.appType).toBe('chatbot');
    expect(imp.name).toBe('材料文书优化');
    expect(imp.code).toBe('material_opt');
    expect(imp.requirement.steps).toHaveLength(11);
    expect(imp.requirement.interactions?.[0]?.fields.map(f => f.code)).toEqual(['preview', 'optType', 'optStyle', 'extra']);
    const v = validateBuild(imp.requirement, JSON.parse(imp.dsl));
    expect(v.errorCount).toBe(0);
  });

  it('系统生成的 DSL 与现场最终 DSL 能力逐项一致（节点数据/连线）', () => {
    const ours = buildDsl(materialReq(), generateIr(materialReq()));
    expect(canonical(ours)).toEqual(canonical(FINAL_DSL));

    // 导入最终 DSL 后再次生成，能力不丢失
    const imp = importDslPayload(FINAL_DSL);
    const regen = buildDsl(imp.requirement, generateIr(imp.requirement));
    expect(canonical(regen)).toEqual(canonical(FINAL_DSL));
  });
});
