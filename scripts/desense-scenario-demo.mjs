// 公检法卷宗材料脱敏场景：AI 对话建流 E2E 自测（真实/模拟环境均可）
// 用法：node scripts/desense-scenario-demo.mjs [baseUrl]
// 覆盖：对话命中场景 → 需求补丁（10 步/人工表单）→ 计划（scenario）→ 生成 12 节点/11 边 → 校验 0 阻断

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

const PROMPT = `新构建一个适用公检法卷宗材料脱敏使用的 Chatbot 工作流。模式：Chatbot 名称：材料脱敏 编号：demo_desense 类型：共享 描述：Agent自动构建，适用公检法卷宗材料脱敏 标签：通用任务
要求：
1、找法律、法规、制度对公检法材料脱敏的相关文件和条款+原文，方便优化提示词使用；
2、流程初始输入考虑两种场景：用户通过附件上传；或直接在提问时已存在需要脱敏的文件；
3、输出脱敏小结：法律参考文件名/条款/原文、脱敏类型与原文→脱敏后内容、结论与提醒；
4、输出文件，上传模式输出脱敏后文件，用文件渲染节点渲染成与源文件格式排版一致，并在会话中调用在线编辑器呈现；
5、充分运用人工交互节点判断用户意图，细节不明确时提示补充；
6、最终通过流程调用与效果验收。`;

const ts = Date.now().toString().slice(-6);
const task = await api('/api/build/tasks', { method: 'POST', body: { name: '材料脱敏（场景验证）', appType: 'chatbot', source: 'chat' } });
console.log(`\n[1] 创建构建任务 #${task.id}`);
await api(`/api/build/tasks/${task.id}`, {
  method: 'PUT',
  body: { intro: true, name: '材料脱敏（场景验证）', code: `desense_demo_${ts}`, appType: 'chatbot', category: 2, visibility: 1,
    description: 'Agent自动构建，适用公检法卷宗材料脱敏', tags: [], folderId: null },
});

console.log('[2] AI 对话（完整建流需求）');
const chat = await api('/api/build/chat', { method: 'POST', body: { taskId: task.id, messages: [{ role: 'user', content: PROMPT }] } });
console.log(`  引擎=${chat.engine} 模型=${chat.usedModel?.name ?? '-'}`);
check('命中场景蓝图', chat.patch?.scenario === 'legal-doc-desense');
check('需求步骤 10 步（非单步）', chat.patch?.steps?.length === 10);
check('人工交互含脱敏强度', chat.patch?.interactions?.[0]?.fields?.some(f => f.code === 'strength'));
check('回复说明 12 节点', /12 个节点/.test(chat.reply));

console.log('[3] 应用需求补丁');
const cur = (await api(`/api/build/tasks/${task.id}`)).requirement;
const p = chat.patch;
const merged = { ...cur, ...p, inputs: p.inputs ?? cur.inputs, steps: p.steps ?? cur.steps, interactions: p.interactions ?? cur.interactions, outputs: p.outputs ?? cur.outputs };
await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: merged, chatEdited: true } });

console.log('[4] 计划预览 + 生成节点图');
const plan = await api(`/api/build/tasks/${task.id}/plan`, { method: 'POST', body: {} });
check('计划来源=场景蓝图', plan.plan?.source === 'scenario');
check('计划 op 数=12', plan.plan?.ops?.length === 12);
const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST', body: {} });
const ids = gen.dsl.nodes.map(n => n.id).join(',');
check('节点顺序与已验收工作流一致', ids === 'start-pm,loop-ocr,script-combine,condition-material,reply-need-material,human-req,script-regex,llm-identify,script-merge,reply-summary,doc-render,reply-done', ids);
check('边数 11', gen.dsl.edges.length === 11);
const byId = new Map(gen.dsl.nodes.map(n => [n.id, n]));
check('OCR 子流程已绑定', !!byId.get('loop-ocr')?.data.workflowId);
check('文书模板已绑定', !!byId.get('doc-render')?.data.templateId);
check('条件 ELSE 分支', byId.get('condition-material')?.data.conditions?.[1]?.rules?.length === 0);
check('法律依据（法释〔2016〕19号）', String(byId.get('reply-summary')?.data.content).includes('法释〔2016〕19号'));
check('法律依据（个人信息保护法）', String(byId.get('reply-summary')?.data.content).includes('个人信息保护法'));
check('校验 0 阻断错误', gen.errorCount === 0, `warn=${gen.warnCount}`);
console.log(`  告警：${(gen.checks ?? []).filter(c => c.level === 'warn').map(c => c.title).join('；') || '无'}`);

await api(`/api/build/tasks/${task.id}`, { method: 'DELETE' });
console.log(`\n结果：${pass} 通过 / ${fail} 失败（任务已清理）`);
process.exit(fail ? 1 : 0);
