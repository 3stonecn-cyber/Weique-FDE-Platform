// AgentFlow 对话构建助手（多轮 · 纯规则引擎）：意图识别 → 需求增量 patch
import { describe, it, expect } from 'vitest';
import { buildChatReply, parseSteps } from '../src/buildChat';
import type { BuildRequirement } from '../src/types';

const empty: BuildRequirement = {
  appType: 'chatbot', name: '', code: '', description: '',
  category: 2, folderId: null, visibility: 1, tags: [], model: null, modelName: null,
  inputs: [], steps: [], interactions: [], outputs: [],
};

const user = (content: string) => ({ role: 'user' as const, content });

describe('对话构建 · 步骤解析', () => {
  it('解析「先…再…最后…」链式流程', () => {
    const steps = parseSteps('先调用案件接口取材料，再让大模型分析，最后输出审查结论');
    expect(steps.length).toBe(3);
    expect(steps[0]).toContain('调用案件接口');
    expect(steps[2]).toContain('审查结论');
  });

  it('链式拆分的步骤标题不带尾部逗号', () => {
    const steps = parseSteps('先读取材料，再判断是否齐全，最后输出结论');
    expect(steps).toEqual(['读取材料', '判断是否齐全', '输出结论']);
  });

  it('解析「第N步」编号流程', () => {
    const steps = parseSteps('第1步：人工确认范围；第2步：调用接口；第3步：输出报告');
    expect(steps).toEqual(['人工确认范围', '调用接口', '输出报告']);
  });
});

describe('对话构建 · 新建', () => {
  it('「帮我做一个X」产出名称 patch', () => {
    const r = buildChatReply({ messages: [user('帮我做一个文书审查助手')], requirement: empty });
    expect(r.patch?.name).toBe('文书审查助手');
    expect(r.reply).toContain('文书审查助手');
  });

  it('带流程描述时同时产出步骤 patch', () => {
    const r = buildChatReply({
      messages: [user('帮我做一个材料脱敏助手：先人工选择强度，再系统脱敏，最后输出小结')],
      requirement: empty,
    });
    expect(r.patch?.name).toContain('材料脱敏');
    expect(r.patch?.steps?.length).toBeGreaterThanOrEqual(3);
  });
});

describe('对话构建 · 多轮增量修改', () => {
  const base: BuildRequirement = {
    ...empty,
    name: '文书审查助手', code: 'wenshu_review', description: '上传文书并审查',
    steps: [
      { id: 's1', title: '调用案件接口', kind: 'api', detail: '调用案件接口' },
      { id: 's2', title: '大模型分析', kind: 'analyze', detail: '大模型分析' },
      { id: 's3', title: '输出结论', kind: 'reply', detail: '输出结论' },
    ],
  };

  it('改名 / 改编码 / 改类型 / 补充用途', () => {
    expect(buildChatReply({ messages: [user('名字改成 智能审查助手 v2')], requirement: base }).patch?.name).toBe('智能审查助手 v2');
    expect(buildChatReply({ messages: [user('编码改成 review_v2')], requirement: base }).patch?.code).toBe('review_v2');
    expect(buildChatReply({ messages: [user('改成工作流类型')], requirement: base }).patch?.appType).toBe('workflow');
    expect(buildChatReply({ messages: [user('用途：上传文书，输出问题清单和审查结论')], requirement: base }).patch?.description).toContain('上传文书');
  });

  it('删除第 2 步（基于最新快照增量）', () => {
    const history = [
      { role: 'user' as const, content: '帮我做一个文书审查助手' },
      { role: 'assistant' as const, content: '好的，已填入需求表单。' },
      { role: 'user' as const, content: '删除第 2 步' },
    ];
    const r = buildChatReply({ messages: history, requirement: base });
    expect(r.patch?.steps?.map(s => s.title)).toEqual(['调用案件接口', '输出结论']);
    expect(r.reply).toContain('大模型分析');
  });

  it('修改第 1 步为人工确认（类型推断 manual）', () => {
    const r = buildChatReply({ messages: [user('把第 1 步改成人工确认审查范围')], requirement: base });
    expect(r.patch?.steps?.[0].kind).toBe('manual');
    expect(r.patch?.steps?.[0].title).toContain('人工确认');
  });

  it('越界删除给出友好提示且无 patch', () => {
    const r = buildChatReply({ messages: [user('删除第 9 步')], requirement: base });
    expect(r.patch).toBeNull();
    expect(r.reply).toContain('3 步');
  });

  it('输入/输出/模型', () => {
    const inp = buildChatReply({ messages: [user('输入：案件编号，材料类型（文件）')], requirement: base });
    expect(inp.patch?.inputs?.map(i => i.name)).toEqual(['案件编号', '材料类型']);
    expect(inp.patch?.inputs?.[1].type).toBe('文件');
    const out = buildChatReply({ messages: [user('输出：审查报告，问题清单')], requirement: base });
    expect(out.patch?.outputs?.map(o => o.name)).toEqual(['审查报告', '问题清单']);
    const model = buildChatReply({ messages: [user('模型用 DeepSeek-V3')], requirement: base });
    expect(model.patch?.modelName).toBe('DeepSeek-V3');
  });

  it('帮助与兜底', () => {
    const help = buildChatReply({ messages: [user('你好，你能做什么')], requirement: base });
    expect(help.reply).toContain('构建助手');
    expect(help.suggestions.length).toBeGreaterThan(0);
    const fallback = buildChatReply({ messages: [user('今天天气怎么样')], requirement: base });
    expect(fallback.patch).toBeNull();
    expect(fallback.reply).toContain('没听懂');
  });
});

describe('对话构建 · 结构化模板', () => {
  const tpl = `模式：Chatbot
名称：材料脱敏
编号：test03_pxl_1
类型：共享
描述：Agent自动构建，适用公检法卷宗材料脱敏
标签：通用任务

要求：
1、先找法律法规对公检法材料脱敏的相关条款和原文
2、输出脱敏小结`;

  it('模板字段一次解析为 patch（模式/名称/编号/类型/描述）', () => {
    const r = buildChatReply({ messages: [user(tpl)], requirement: empty });
    expect(r.patch?.appType).toBe('chatbot');
    expect(r.patch?.name).toBe('材料脱敏');
    expect(r.patch?.code).toBe('test03_pxl_1');
    expect(r.patch?.visibility).toBe(1);
    expect(r.patch?.description).toContain('公检法卷宗材料脱敏');
    expect(r.patch?.steps).toBeUndefined(); // 「要求」条目不当作流程步骤
  });

  it('模板回复提示把流程步骤单独说明', () => {
    const r = buildChatReply({ messages: [user(tpl)], requirement: empty });
    expect(r.reply).toContain('要求');
    expect(r.reply).toContain('流程');
  });

  it('非法编号不记入 patch 并在回复中提醒', () => {
    const bad = tpl.replace('test03_pxl_1', '中文编号01');
    const r = buildChatReply({ messages: [user(bad)], requirement: empty });
    expect(r.patch?.code).toBeUndefined();
    expect(r.reply).toContain('英文');
  });

  it('类型：私有 映射为 visibility 0；WorkFlow 模式映射正确', () => {
    const t2 = `模式：WorkFlow
名称：批量审查
编号：batch_review
类型：私有`;
    const r = buildChatReply({ messages: [user(t2)], requirement: empty });
    expect(r.patch?.appType).toBe('workflow');
    expect(r.patch?.visibility).toBe(0);
  });

  it('单行「名称：XX」仍走改名意图（不误判模板）', () => {
    const r = buildChatReply({ messages: [user('名称：材料脱敏')], requirement: empty });
    expect(r.patch?.name).toBe('材料脱敏');
  });

  it('模板「标签：…」解析为 tagNames（支持顿号/逗号/空格分隔）', () => {
    const t = `模式：Chatbot
名称：材料脱敏
标签：通用任务、检察院 减刑`;
    const r = buildChatReply({ messages: [user(t)], requirement: empty });
    expect(r.patch?.tagNames).toEqual(['通用任务', '检察院', '减刑']);
  });

  it('SubAgent 模式映射 category 3（客户端应用修改时）', () => {
    const t = `模式：SubAgent
名称：子代理X
编号：sub_x`;
    const r = buildChatReply({ messages: [user(t)], requirement: empty });
    expect(r.patch?.appType).toBe('subagent');
  });
});

describe('对话构建 · 新节点关键词识别（与真实 2.0 面板一致）', () => {
  it('定时/Webhook/并行/聚合/意图/ReAct 步骤推断正确', () => {
    const r = buildChatReply({
      messages: [user('第1步：定时触发；第2步：并行处理；第3步：聚合汇总；第4步：意图分类；第5步：ReAct 自主推理；第6步：Webhook 回调')],
      requirement: empty,
    });
    expect(r.patch?.steps?.map(s => s.kind)).toEqual(['cron', 'parallel', 'aggregate', 'intent', 'react', 'webhook']);
  });

  it('优先级：循环/判断/人工先于新关键词', () => {
    const r = buildChatReply({
      messages: [user('第1步：循环遍历数据；第2步：判断是否齐全；第3步：人工复核')],
      requirement: empty,
    });
    expect(r.patch?.steps?.map(s => s.kind)).toEqual(['loop', 'judge', 'manual']);
  });
});
