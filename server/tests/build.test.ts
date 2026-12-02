// AgentFlow 构建模块核心引擎：需求解析 / IR 生成 / DSL 构建 / 14 坑校验 / DSL 导入导出
import { describe, it, expect } from 'vitest';
import {
  emptyRequirement, parseRequirementLocal, requirementFromTemplate, generateIr,
  buildDsl, validateBuild, importDslPayload, exportDslPayload, defaultFormData,
  REQUIREMENT_TEMPLATES,
} from '../src/build';
import type { BuildRequirement } from '../src/types';

const base: BuildRequirement = {
  appType: 'chatbot', name: '材料脱敏助手', code: 'material_desense', description: '对上传材料做两级脱敏',
  category: 2, folderId: null, visibility: 1, tags: [], model: null, modelName: null,
  inputs: [{ name: 'fileIds', type: 'array', required: false, description: '附件' }],
  steps: [
    { id: 's1', title: '人工选择脱敏强度', kind: 'manual', detail: '人工选择脱敏强度和需保留词' },
    { id: 's2', title: '系统执行脱敏', kind: 'script', detail: '执行脱敏处理' },
    { id: 's3', title: '输出脱敏小结', kind: 'reply', detail: '输出脱敏小结' },
  ],
  interactions: [{
    title: '人工选择脱敏强度',
    fields: [{ label: '脱敏强度', code: 'level', type: 'SELECT', required: true, options: [{ label: '标准', value: 'std' }, { label: '严格', value: 'strict' }] }],
  }],
  outputs: [],
};

describe('build 引擎 · 需求解析', () => {
  it('模板带入结构化骨架', () => {
    const r = requirementFromTemplate('tm-desense', '');
    expect(r.name).toBe('材料脱敏');
    expect(r.code).toBe('material_desense');
    expect(r.appType).toBe('chatbot');
    expect(REQUIREMENT_TEMPLATES.length).toBeGreaterThanOrEqual(4);
  });

  it('自然语言解析：名称/类型/输入/步骤', () => {
    const r = parseRequirementLocal(
      '做一个数据抽取工作流：输入案件编号，调用案件服务接口取材料，用大模型抽取关键字段，输出结构化结果。',
      emptyRequirement(),
    );
    expect(r.name).toContain('数据抽取');
    expect(r.appType).toBe('workflow');
    expect(r.inputs.some(i => i.name === 'caseId')).toBe(true);
    expect(r.steps.length).toBeGreaterThanOrEqual(2);
  });
});

describe('build 引擎 · IR 生成与校验', () => {
  it('chatbot 图以 reply 收尾且无阻断错误', () => {
    const ir = generateIr(base);
    const dsl = buildDsl(base, ir);
    const types = dsl.nodes.map(n => n.type);
    expect(types).toContain('start');
    expect(types).toContain('human');
    expect(types).toContain('script');
    expect(types).toContain('reply');
    expect(types).not.toContain('end');
    const v = validateBuild(base, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.checks.filter(c => c.level === 'error').map(c => c.id)).toEqual([]);
  });

  it('workflow 图以 end 收尾且输出引用合法', () => {
    const req: BuildRequirement = {
      ...emptyRequirement(), appType: 'workflow', category: 1, name: '数据抽取', code: 'data_extract',
      inputs: [{ name: 'caseId', type: 'string', required: true, description: '' }],
      steps: [
        { id: 's1', title: '调用接口', kind: 'api', detail: '调用案件服务' },
        { id: 's2', title: '抽取字段', kind: 'analyze', detail: '抽取关键字段' },
      ],
      outputs: [{ name: 'result', description: '结构化结果' }],
    };
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    expect(dsl.nodes.some(n => n.type === 'end')).toBe(true);
    const v = validateBuild(req, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.checks.filter(c => c.level === 'warn').length).toBeGreaterThan(0); // api 未配置/默认模型等提醒
  });

  it('编码非法 → 阻断错误；Chatbot 含 end → 阻断错误', () => {
    const bad = { ...base, code: '1非法' };
    const ir = generateIr(bad);
    const dsl = buildDsl(bad, ir);
    const v = validateBuild(bad, dsl);
    expect(v.checks.some(c => c.id === 'CODE_INVALID' && c.level === 'error')).toBe(true);

    const dslWithEnd: any = structuredClone(dsl);
    dslWithEnd.nodes.push({ id: 'end1', type: 'end', name: '结束', position: { x: 0, y: 0 }, data: {} });
    const v2 = validateBuild(bad, dslWithEnd);
    expect(v2.checks.some(c => c.id === 'END_IN_CHATBOT' && c.level === 'error')).toBe(true);
  });

  it('condition 分支：IF/ELSE 均带句柄，无多入边，ELSE 兜底合法', () => {
    const req: BuildRequirement = {
      ...base, steps: [
        { id: 's1', title: '分析内容', kind: 'analyze', detail: '分析材料' },
        { id: 's2', title: '判断是否齐全', kind: 'judge', detail: '判断材料是否齐全' },
        { id: 's3', title: '输出结论', kind: 'reply', detail: '输出结论' },
      ],
    };
    const ir = generateIr(req);
    const dsl = buildDsl(req, ir);
    const cond = dsl.nodes.find(n => n.type === 'condition')!;
    const out = dsl.edges.filter(e => e.source === cond.id);
    expect(out.length).toBe(2);
    expect(out.map(e => e.sourceHandle).sort()).toEqual(['source-0', 'source-1']);
    const v = validateBuild(req, dsl);
    expect(v.checks.some(c => c.id === 'MULTI_IN_EDGE')).toBe(false);
    expect(v.checks.some(c => c.id === 'COND_NO_ELSE')).toBe(false);
    expect(v.errorCount).toBe(0);
  });

  it('人工节点出边带 source-0，默认填值来自交互点选项', () => {
    const ir = generateIr(base);
    const dsl = buildDsl(base, ir);
    const human = dsl.nodes.find(n => n.type === 'human')!;
    const edge = dsl.edges.find(e => e.source === human.id)!;
    expect(edge.sourceHandle).toBe('source-0');
    expect(defaultFormData(base, '人工选择脱敏强度')).toEqual({ level: 'std' });
  });
});

describe('build 引擎 · DSL 导入导出', () => {
  it('导出再导入还原需求与图结构（异网迁移闭环）', () => {
    const ir = generateIr(base);
    const dsl = buildDsl(base, ir);
    const payload = exportDslPayload({ name: base.name, code: base.code, appType: base.appType, category: base.category, visibility: base.visibility, description: base.description, tags: ['tag-general', 'tag-jcy'], dsl: JSON.stringify(dsl) });
    expect(payload.format).toBe('wmc-dsl');
    const imp = importDslPayload(JSON.parse(JSON.stringify(payload)));
    expect(imp.name).toBe('材料脱敏助手');
    expect(imp.code).toBe('material_desense');
    expect(imp.requirement.appType).toBe('chatbot');
    expect(imp.requirement.visibility).toBe(1);
    expect(imp.requirement.tags).toEqual(['tag-general', 'tag-jcy']);
    expect(imp.ir!.nodes.length).toBe(dsl.nodes.length);
    expect(imp.requirement.interactions[0]?.fields[0]?.code).toBe('level');
    const v = validateBuild(imp.requirement, JSON.parse(imp.dsl));
    expect(v.errorCount).toBe(0);
  });

  it('接受 2.0 原生 DSL（无 wmc 包装）', () => {
    const ir = generateIr(base);
    const dsl = buildDsl(base, ir);
    const imp = importDslPayload(dsl);
    expect(imp.source).toBe('import');
    expect(imp.name).toBe('材料脱敏助手');
    expect(imp.ir!.edges.length).toBe(dsl.edges.length);
  });

  it('非法内容拒绝：无 nodes 且非导出格式', () => {
    expect(() => importDslPayload({ foo: 1 })).toThrow();
  });
});

describe('build 引擎 · 节点面板符合性（真实 2.0 契约）', () => {
  const wfReq = (steps: BuildRequirement['steps'], appType: BuildRequirement['appType'] = 'workflow'): BuildRequirement => ({
    ...emptyRequirement(), appType, category: appType === 'workflow' ? 1 : 2, name: '面板测试', code: 'palette_test',
    steps,
  });

  it('六新类型生成，触发器替代 start（workflow 无 start）', () => {
    const req = wfReq([
      { id: 's1', title: 'Webhook 入口', kind: 'webhook', detail: '接收回调' },
      { id: 's2', title: '并行处理', kind: 'parallel', detail: '并行执行' },
      { id: 's3', title: '聚合汇总', kind: 'aggregate', detail: '汇总结果' },
      { id: 's4', title: '意图分类', kind: 'intent', detail: '按意图路由' },
      { id: 's5', title: 'ReAct 推理', kind: 'react', detail: '自主推理' },
    ]);
    const dsl = buildDsl(req, generateIr(req));
    const types = dsl.nodes.map(n => n.type);
    for (const t of ['webhook', 'parallel', 'aggregate', 'intent', 'react', 'end']) expect(types).toContain(t);
    expect(types).not.toContain('start');
    const v = validateBuild(req, dsl);
    expect(v.errorCount).toBe(0);
    expect(v.checks.some(c => c.id === 'PARALLEL_BRANCHES' && c.level === 'warn')).toBe(true);
    expect(v.checks.some(c => c.id === 'ENTRY_DUP')).toBe(false);
  });

  it('cron 定时触发生成预设频率（每分钟/每小时/每天/每周/每月之一 + 时区）', () => {
    const req = wfReq([{ id: 's1', title: '每天定时', kind: 'cron', detail: '每天 9 点执行' }]);
    const dsl = buildDsl(req, generateIr(req));
    const cron = dsl.nodes.find(n => n.type === 'cron')!;
    expect(cron.data.preset).toBe('daily');
    expect(cron.data.timezone).toBe('Asia/Shanghai');
    expect(dsl.nodes.some(n => n.type === 'start')).toBe(false);
    expect(validateBuild(req, dsl).errorCount).toBe(0);
  });

  it('Chatbot 含触发器 → 面板提醒；触发器有入边 → 阻断错误', () => {
    const chat = wfReq([{ id: 's1', title: 'Webhook 回调', kind: 'webhook', detail: '接收回调' }], 'chatbot');
    const v1 = validateBuild(chat, buildDsl(chat, generateIr(chat)));
    expect(v1.checks.some(c => c.id === 'TRIGGER_IN_CHATBOT' && c.level === 'warn')).toBe(true);

    const bad = wfReq([
      { id: 's1', title: '脚本处理', kind: 'script', detail: '处理' },
      { id: 's2', title: 'Webhook 回调', kind: 'webhook', detail: '接收回调' },
    ]);
    const v2 = validateBuild(bad, buildDsl(bad, generateIr(bad)));
    expect(v2.checks.some(c => c.id === 'TRIGGER_IN_EDGE' && c.level === 'error')).toBe(true);
    expect(v2.errorCount).toBeGreaterThan(0);
  });

  it('WorkFlow 含对话类节点 → 提醒；intent 未定义类别 → 提醒', () => {
    const wf = wfReq([
      { id: 's1', title: '人工确认', kind: 'manual', detail: '人工确认' },
      { id: 's2', title: '回复输出', kind: 'reply', detail: '回复' },
    ]);
    const dsl = buildDsl(wf, generateIr(wf));
    const v = validateBuild(wf, dsl);
    expect(v.checks.some(c => c.id === 'CHAT_ONLY_IN_WORKFLOW' && c.level === 'warn')).toBe(true);
    expect(v.checks.some(c => c.id === 'END_MISSING')).toBe(false);

    const dsl2: any = structuredClone(dsl);
    dsl2.nodes.push({ id: 'intent-1', type: 'intent', name: '意图分类', position: { x: 0, y: 0 }, data: { model: 'default', intents: [] } });
    const v2 = validateBuild(wf, dsl2);
    expect(v2.checks.some(c => c.id === 'INTENT_UNSET' && c.level === 'warn')).toBe(true);
  });

  it('导出导入保留六新类型（触发器为入口，不进步骤列表）', () => {
    const req = wfReq([
      { id: 's1', title: 'Webhook 入口', kind: 'webhook', detail: '接收回调' },
      { id: 's2', title: '并行处理', kind: 'parallel', detail: '并行执行' },
      { id: 's3', title: '聚合汇总', kind: 'aggregate', detail: '汇总' },
      { id: 's4', title: '意图分类', kind: 'intent', detail: '路由' },
      { id: 's5', title: 'ReAct 推理', kind: 'react', detail: '推理' },
    ]);
    const dsl = buildDsl(req, generateIr(req));
    const payload = exportDslPayload({ name: req.name, code: req.code, appType: req.appType, category: 1, visibility: 1, description: '', tags: [], dsl: JSON.stringify(dsl) });
    const imp = importDslPayload(JSON.parse(JSON.stringify(payload)));
    const types = imp.ir!.nodes.map((n: any) => n.type);
    for (const t of ['webhook', 'parallel', 'aggregate', 'intent', 'react']) expect(types).toContain(t);
    expect(imp.requirement.steps.map(s => s.kind)).toEqual(['parallel', 'aggregate', 'intent', 'react']);
    expect(validateBuild(imp.requirement, JSON.parse(imp.dsl)).errorCount).toBe(0);
  });
});
