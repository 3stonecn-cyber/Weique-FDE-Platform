// 起诉书 AI 质量评查场景：AI 对话建流 E2E 自测（真实/模拟环境均可）
// 用法：node scripts/prosecution-review-demo.mjs [baseUrl]
// 覆盖：对话命中场景 → 需求补丁（10 步/人工表单/元数据）→ 计划（scenario）→
//       生成 10 节点/9 边 → 流式 LLM/54条规则/双文书模板 → 校验 0 错误

const BASE = (process.argv[2] ?? 'http://127.0.0.1:4780').replace(/\/+$/, '');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
};
async function api(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  const j = await res.json();
  if (!res.ok || (j && j.code && j.code !== 0)) throw new Error(j?.message ?? `HTTP ${res.status}`);
  return j.data;
}

const PROMPT = `【平台】http://192.168.1.117:1881　【模式】Chatbot　【权限】共享
【名称】起诉书AI评查_PXL　【编号】Test01_PXL　【描述】Deepseek自动构建

【功能】用户上传起诉书（附件 OCR 取正文），依据《检察机关起诉书制作规范指引》54 条规则进行质量评查。

【评查要求】
1、逐条对照 54 条规则，覆盖"首部/被告人基本情况/案由和案件审查过程/案件事实/证据/起诉要求和根据/其它事项"七大模块，并检查全文一致性（罪名、人名、地名、机关、日期、数字、标点、错漏字）；
2、LLM 节点开启流式（replyMessage.enabled=true），输出 Markdown 报告，对话正文按 Markdown 渲染。
【报告结构】
# 起诉书质量评查报告
一、报告基本信息（被评查文书及编号、承办检察院及承办人、评查日期、评查方式）
二、评查概述（总体评价、数据统计：触发预警N处；建议M处）
三、分模块评查与修改建议（七模块，各含"评查概况+修改对照表"）
四、百分制评分（9项固定分值：被告人基本情况10、案由与案件来源5、案件事实叙述20、罪名认定与法律适用20、量刑情节10、认罪认罚5、附件材料10、程序合规10、与判决结果对比10；合计100）
五、评查结论（综合等次：优秀≥90、合格75-89、基本合格60-74、不合格<60）
【修改对照表】
- 不单独列"指引条款"（在"理由"中说明规则条款）；
- 每处问题三行：修改前（浅蓝底纹）、修改后（黑字，可直接复制替换）、理由（蓝字）；
- 用三列表格呈现（修改前｜修改后｜理由）。
【输出两份文件（doc_render）】
1、起诉书质量评查报告：上述结构，评分表用表格，正文四号仿宋；
2、起诉书原文：正式排版（检察院名称+起诉书 二号居中、文号三号居中、正文三号仿宋首行缩进2字、此致顶格、受诉法院缩进、落款+日期右对齐、附件缩进）。
###这是另一个案例，也是真实存在的（Test01_PXL）继续验证系统可行性，然后优化`;

const ts = Date.now().toString().slice(-6);
const task = await api('/api/build/tasks', { method: 'POST', body: { name: '起诉书AI评查（场景验证）', appType: 'chatbot', source: 'chat' } });
console.log(`\n[1] 创建构建任务 #${task.id}`);
await api(`/api/build/tasks/${task.id}`, {
  method: 'PUT',
  body: { intro: true, name: '起诉书AI评查（场景验证）', code: `review_demo_${ts}`, appType: 'chatbot', category: 2, visibility: 1,
    description: 'Deepseek自动构建', tags: [], folderId: null },
});

console.log('[2] AI 对话（完整建流需求）');
const chat = await api('/api/build/chat', { method: 'POST', body: { taskId: task.id, messages: [{ role: 'user', content: PROMPT }] } });
console.log(`  引擎=${chat.engine} 模型=${chat.usedModel?.name ?? '-'}`);
check('命中场景蓝图', chat.patch?.scenario === 'prosecution-review');
check('需求步骤 10 步（非线性简化）', chat.patch?.steps?.length === 10);
check('名称/编号解析（【名称】【编号】格式）', chat.patch?.name === '起诉书AI评查_PXL' && chat.patch?.code === 'Test01_PXL');
check('人工交互 3 字段', JSON.stringify(chat.patch?.interactions?.[0]?.fields?.map(f => f.code)) === JSON.stringify(['caseNo', 'extraNote', 'scope']));
check('回复说明 10 节点', /10 个节点/.test(chat.reply));

console.log('[3] 应用需求补丁');
const cur = (await api(`/api/build/tasks/${task.id}`)).requirement;
const p = chat.patch;
const merged = { ...cur, ...p, inputs: p.inputs ?? cur.inputs, steps: p.steps ?? cur.steps, interactions: p.interactions ?? cur.interactions, outputs: p.outputs ?? cur.outputs };
await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: merged, chatEdited: true } });

console.log('[4] 计划预览 + 生成节点图');
const plan = await api(`/api/build/tasks/${task.id}/plan`, { method: 'POST', body: {} });
check('计划来源=场景蓝图', plan.plan?.source === 'scenario');
check('计划 op 数=10', plan.plan?.ops?.length === 10);
const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST', body: {} });
const ids = gen.dsl.nodes.map(n => n.id).join(',');
check('节点顺序与真实 Test01_PXL 一致', ids === 'start-pxl,human-pxl,loop-pxl,script-combine,llm-pxl,script-format,docrender-pxl,reply-end,docrender-rev,reply-progress', ids);
check('边数 9（含 doc_render target-0）', gen.dsl.edges.length === 9 && gen.dsl.edges.some(e => e.targetHandle === 'target-0'));
const byId = new Map(gen.dsl.nodes.map(n => [n.id, n]));
check('OCR 子流程已绑定', !!byId.get('loop-pxl')?.data.workflowId);
check('评查报告模板已绑定', byId.get('docrender-pxl')?.data.templateId === '2119983899057762306');
check('起诉书原文模板已绑定', byId.get('docrender-rev')?.data.templateId === '2120414260568961025');
check('LLM 流式开启', byId.get('llm-pxl')?.data.replyMessage?.enabled === true);
check('内置 54 条规则', String(byId.get('llm-pxl')?.data.messages?.[0]?.content).includes('54条'));
check('评查范围传给模型', String(byId.get('llm-pxl')?.data.messages?.[1]?.content).includes('${human-pxl.scope}'));
check('评分字段映射完整', byId.get('docrender-pxl')?.data.fieldMappings?.m7_5_reason === '${script-format.m7_5_reason}' && byId.get('docrender-pxl')?.data.fieldMappings?.s9 === '${script-format.s9}');
check('校验 0 阻断错误', gen.errorCount === 0, `warn=${gen.warnCount}`);

await api(`/api/build/tasks/${task.id}`, { method: 'DELETE' });
console.log(`\n结果：${pass} 通过 / ${fail} 失败（任务已清理）`);
process.exit(fail ? 1 : 0);
