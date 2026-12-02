// 检察院讯问提纲生成场景：AI 对话建流 E2E 自测（本地 BFF，不发布）
// 用法：node scripts/interrogation-outline-demo.mjs [baseUrl]
// 覆盖：对话命中场景 → 需求补丁（17 步/3 个人工交互/元数据）→ 计划（scenario）→
//       19 节点/18 边 → 固定法条/双向梳理/文书模板/校验 0 错误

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
产出定位：最终输出是讯问提纲，主体是一组按讯问顺序排列、可直接开口讯问的具体问题，标注使命（突破矛盾 / 锁定印证）、讯问技巧与材料依据。
输出讯问小结：法律参考（固定）、提纲概览（案由、诉讼阶段、嫌疑人姓名/人数、分案情况、问题总数、矛盾点数/印证点数、技巧分布）、生成结论与提醒。
输出文件：上传文件模式下输出讯问提纲文件，经文件渲染节点渲染为与源文件格式排版一致的文档，并在会话中调用在线编辑器呈现。
提醒
嫌疑人人数 ≥ 2 时，确认嫌疑人清单完整性及是否逐人分别成文；
矛盾点、印证点梳理完成后，先将双向梳理表交用户过目，逐项确认纳入/不纳入/补充，再生成问题；
诉讼阶段（审查逮捕/审查起诉）不明确时确认；
涉嫌罪名或基本犯罪事实缺失时请求补充，不得生成空泛提纲；
材料中某事实单元缺关键要素（时间、金额、去向等）影响精准设问时，提示补充；
确认是否保留问题后的〔依据〕〔目的/提示〕〔技巧〕标注（默认保留）。`;

const ts = Date.now().toString().slice(-6);
const task = await api('/api/build/tasks', { method: 'POST', body: { name: '讯问提纲生成（场景验证）', appType: 'chatbot', source: 'chat' } });
console.log(`\n[1] 创建构建任务 #${task.id}`);
await api(`/api/build/tasks/${task.id}`, {
  method: 'PUT',
  body: { intro: true, name: '讯问提纲生成（场景验证）', code: `interrogate_demo_${ts}`, appType: 'chatbot', category: 2, visibility: 1,
    description: 'Agent自动构建，基于案情、犯罪事实、以往笔录的矛盾点与印证点，运用讯问技巧生成检察院讯问提纲', tags: ['通用任务'], folderId: null },
});

console.log('[2] AI 对话（完整建流需求）');
const chat = await api('/api/build/chat', { method: 'POST', body: { taskId: task.id, messages: [{ role: 'user', content: PROMPT }] } });
console.log(`  引擎=${chat.engine} 模型=${chat.usedModel?.name ?? '-'}`);
check('命中场景蓝图', chat.patch?.scenario === 'interrogation-outline');
check('需求步骤 17 步（非线性简化）', chat.patch?.steps?.length === 17, String(chat.patch?.steps?.length));
check('名称/编号/描述解析', chat.patch?.name === '讯问提纲生成' && chat.patch?.code === 'test04_pxl_2');
check('共享类型 + 通用任务标签', chat.patch?.visibility === 1 && JSON.stringify(chat.patch?.tagNames) === JSON.stringify(['通用任务']));
check('3 个人工交互顺序', JSON.stringify(chat.patch?.interactions?.map(i => i.title)) === JSON.stringify(['受案信息确认', '嫌疑人清单确认', '梳理结果确认']));
check('受案确认含阶段/罪名/事实/人数/分案/标注', JSON.stringify(chat.patch?.interactions?.[0]?.fields?.map(f => f.code)) === JSON.stringify(['srcView', 'preview', 'stage', 'charge', 'factsBrief', 'suspectCount', 'suspectList', 'separateDoc', 'keepAnnotation', 'supplement']));
check('回复说明 19 节点与强制交互', /19 个节点/.test(chat.reply) && /强制交互/.test(chat.reply));

console.log('[3] 应用需求补丁');
const cur = (await api(`/api/build/tasks/${task.id}`)).requirement;
const p = chat.patch;
const merged = { ...cur, ...p, category: 2, inputs: p.inputs ?? cur.inputs, steps: p.steps ?? cur.steps, interactions: p.interactions ?? cur.interactions, outputs: p.outputs ?? cur.outputs };
await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: merged, chatEdited: true } });

console.log('[4] 计划预览 + 生成节点图');
const plan = await api(`/api/build/tasks/${task.id}/plan`, { method: 'POST', body: {} });
check('计划来源=场景蓝图', plan.plan?.source === 'scenario');
check('计划 op 数=19', plan.plan?.ops?.length === 19, String(plan.plan?.ops?.length));
const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST', body: {} });
const ids = gen.dsl.nodes.map(n => n.id).join(',');
check('节点顺序=19 节点蓝图', ids === 'start-ix,loop-ocr,script-combine,condition-material,reply-need-material,human-intake,script-intake,condition-intake,reply-need-info,human-suspect,llm-analyze,script-table,reply-table,human-review,llm-outline,script-format,reply-summary,doc-render,reply-done', ids);
check('边数 18', gen.dsl.edges.length === 18, String(gen.dsl.edges.length));
const byId = new Map(gen.dsl.nodes.map(n => [n.id, n]));
check('OCR 子流程已绑定', byId.get('loop-ocr')?.data.workflowId === '2110617518405574657');
check('讯问提纲模板已绑定', byId.get('doc-render')?.data.templateId === '2124000566662311937');
check('LLM 流式开启', byId.get('llm-outline')?.data.replyMessage?.enabled === true);
check('LLM 提示词含个别讯问/权利告知/翻供', ['个别讯问', '权利告知', '翻供'].every(k => String(byId.get('llm-outline')?.data.messages?.[0]?.content).includes(k)));
check('小结节点含固定法条与概览变量', String(byId.get('reply-summary')?.data.content).includes('第一百二十条') && String(byId.get('reply-summary')?.data.content).includes('${script-format.overview}'));
check('文书映射含 outlineBody/legalRefs', byId.get('doc-render')?.data.fieldMappings?.outlineBody === '${script-format.outlineBody}' && byId.get('doc-render')?.data.fieldMappings?.legalRefs === '${script-format.legalRefs}');
check('人工节点保留标注默认 keep', byId.get('human-intake')?.data.formItems?.find(f => f.code === 'keepAnnotation')?.staticOptions?.[0]?.value === 'keep');
check('校验 0 阻断错误', gen.errorCount === 0, `warn=${gen.warnCount}`);

await api(`/api/build/tasks/${task.id}`, { method: 'DELETE' });
console.log(`\n结果：${pass} 通过 / ${fail} 失败（任务已清理）`);
process.exit(fail ? 1 : 0);
