// 模型节点 + AI 对话构建 E2E 自测脚本（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/llm-chat-demo.mjs [baseUrl]
// 覆盖：A. 模型节点（列表掩码 / 新建 / 详情 / 更新保留密钥 / 调用测试 / 设默认 / 删除）
//       B. AI 对话构建（多轮增量 patch / 模型解析 / chatEdited 状态 / 默认模型注入生成）
import * as fs from 'node:fs';
import * as path from 'node:path';

const BASE = (process.argv[2] ?? 'http://127.0.0.1:4780').replace(/\/+$/, '');
const OUT = path.join(process.cwd(), 'data', 'demo-out');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
};

async function api(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  const data = await res.json();
  if (!res.ok || (data && data.code && data.code !== 0)) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data.data;
}

async function apiRawText(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, text, data: parsed?.data ?? parsed };
}

console.log('==============================================');
console.log('  模型节点 + AI 对话构建 —— 开发仿真 E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// ============ A. 模型节点（系统配置） ============
console.log('[A/2] 模型节点：列表掩码 / CRUD / 调用测试 / 默认模型');
if (process.env.SKIP_RESET !== '1') await api('/api/mock/reset', { method: 'POST' });

const listRaw = await apiRawText('/api/llm/configs');
const list = listRaw.data;
check('列表：5 个 2.0 种子模型', Array.isArray(list.rows) && list.rows.length === 5, list.rows.map(r => r.id).join(' / '));
check('列表：apiKey 全部掩码（无明文外泄）', !/sk-mock-demo|sk-secret/.test(listRaw.text) && list.rows.every(r => !r.has_apiKey || (r.apiKey ?? '') === '•••••••'), list.rows.find(r => r.has_apiKey)?.apiKey ?? '');
check('列表：has_apiKey 标志', list.rows.some(r => r.has_apiKey === true) && list.rows.some(r => !r.has_apiKey));
check('列表：默认模型字段存在', typeof list.defaultId === 'string', `defaultId=${list.defaultId || '(空)'}`);

// 新建
const created = await api('/api/llm/configs', {
  method: 'POST',
  body: { name: 'E2E 测试模型', modelName: 'e2e-model', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', apiKey: 'sk-e2e-secret-abcdef', status: 1 },
});
check('新建模型配置', !!created.id, `id=${created.id}`);
const afterCreate = await api('/api/llm/configs');
const row = afterCreate.rows.find(r => r.id === created.id);
check('新建后列表可见且密钥掩码', row && row.apiKey === '•••••••' && row.has_apiKey === true, row ? `name=${row.name}` : '未找到');
check('新建后列表 6 条', afterCreate.rows.length === 6);

// 详情（单独 GET 同样掩码）
const oneRaw = await apiRawText(`/api/llm/configs/${created.id}`);
check('单条详情密钥掩码', oneRawRawSafe(oneRaw.text) && (oneRaw.data?.apiKey ?? '') === '•••••••');

// 更新：掩码值不回传 → 2.0 侧密钥保持不变（has_apiKey 仍为 true）
await api(`/api/llm/configs/${created.id}`, { method: 'PUT', body: { name: 'E2E 测试模型（改名）', modelName: 'e2e-model', apiKey: '•••••••' } });
const afterPut = (await api('/api/llm/configs')).rows.find(r => r.id === created.id);
check('更新：改名生效且掩码密钥未被清空', afterPut?.name === 'E2E 测试模型（改名）' && afterPut?.has_apiKey === true && afterPut?.apiKey === '•••••••', afterPut?.name ?? '');

// 调用测试
const test = await api(`/api/llm/configs/${created.id}/test`, { method: 'POST', body: { message: '你好，请做自我介绍' } });
check('调用测试：回复成功', test.ok === true && /E2E 测试模型|e2e-model|仿真|Mock/.test(test.reply), String(test.reply).slice(0, 40));
check('调用测试：耗时与 token 用量', typeof test.latencyMs === 'number' && test.tokenUsage?.total >= 1, `latency=${test.latencyMs}ms total=${test.tokenUsage?.total}`);
check('调用测试：rawPreview 已脱敏', !/sk-e2e-secret|sk-mock-demo/.test(test.rawPreview ?? ''));

// 设默认 → settings 持久化
await api(`/api/llm/configs/${created.id}/default`, { method: 'POST' });
const settings = await api('/api/settings');
check('设默认模型 → settings.llmDefaultId', settings.llmDefaultId === created.id, settings.llmDefaultId);

// 删除默认模型 → 默认清空；再删回种子默认
await api(`/api/llm/configs/${created.id}`, { method: 'DELETE' });
const afterDel = await api('/api/llm/configs');
check('删除后列表回 5 条', afterDel.rows.length === 5 && afterDel.rows.every(r => r.id !== created.id));
check('删除默认模型 → 默认 id 自动清空', afterDel.defaultId === '');
// 恢复默认到种子模型，供 B 段「默认模型注入」验证
await api('/api/llm/configs/llm-deepseek/default', { method: 'POST' });

// ============ B. AI 对话构建（多轮） ============
console.log('\n[B/2] AI 对话构建：多轮 patch / 模型解析 / 状态联动 / 生成注入');

const emptyReq = {
  appType: 'chatbot', name: '', code: '', description: '',
  category: 2, folderId: null, visibility: 1, model: null, modelName: null,
  inputs: [], steps: [], interactions: [], outputs: [],
};
const task = await api('/api/build/tasks', { method: 'POST', body: { name: '对话构建演示', appType: 'chatbot' } });
const apply = async (patch) => {
  const cur = (await api(`/api/build/tasks/${task.id}`)).requirement ?? emptyReq;
  const merged = { ...cur, ...patch };
  if (merged.appType) merged.category = merged.appType === 'chatbot' ? 2 : 1;
  return api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: merged, chatEdited: true } });
};

const chat = (messages, modelId, requirement) => api('/api/build/chat', { method: 'POST', body: { messages, requirement: requirement ?? null, modelId: modelId ?? undefined } });

// 第 1 轮：新建（含流程）
const turn1Raw = await apiRawText('/api/build/chat', {
  method: 'POST',
  body: { messages: [{ role: 'user', content: '帮我做一个材料审查助手：先读取材料，再判断是否齐全，最后输出结论' }], requirement: emptyReq },
});
const turn1 = turn1Raw.data;
check('第 1 轮：识别名称 + 3 步流程', turn1.patch?.name === '材料审查助手' && turn1.patch?.steps?.length === 3, `${turn1.patch?.name} / ${turn1.patch?.steps?.map(s => s.title).join(' → ')}`);
check('第 1 轮：步骤标题无尾部标点', turn1.patch?.steps?.every(s => !/[，,。；;：:]+$/.test(s.title)), turn1.patch?.steps?.[0]?.title);
check('第 1 轮：步骤类型推断（judge/reply）', turn1.patch?.steps?.[1]?.kind === 'judge' && turn1.patch?.steps?.[2]?.kind === 'reply', turn1.patch?.steps?.map(s => s.kind).join(','));
check('第 1 轮：默认模型被选中（llm-deepseek）', turn1.usedModel?.id === 'llm-deepseek' && turn1.engine === 'rules', `${turn1.usedModel?.name} / ${turn1.engine}`);
check('第 1 轮：响应无密钥明文', !/sk-mock-demo|sk-e2e-secret/.test(turn1Raw.text));

// 应用 patch → 状态联动
let afterApply = await apply(turn1.patch);
check('应用对话 patch → 需求落库且状态 confirmed', afterApply.status === 'confirmed' && afterApply.requirement.name === '材料审查助手' && afterApply.requirement.steps.length === 3, `status=${afterApply.status}`);

// 第 2 轮：改名
const turn2 = await chat([{ role: 'user', content: '帮我做一个材料审查助手' }, { role: 'assistant', content: turn1.reply }, { role: 'user', content: '名字改成 智能材料审查助手' }], 'llm-deepseek');
check('第 2 轮：改名 patch', turn2.patch?.name === '智能材料审查助手', turn2.patch?.name);
afterApply = await apply(turn2.patch);
check('第 2 轮应用：名字更新、仍 confirmed', afterApply.requirement.name === '智能材料审查助手' && afterApply.status === 'confirmed');

// 第 3 轮：输入参数
const turn3 = await chat([{ role: 'user', content: '输入：案件编号，材料类型（文件）' }], 'llm-deepseek');
check('第 3 轮：输入 patch（含类型括号）', turn3.patch?.inputs?.map(i => i.name).join(',') === '案件编号,材料类型' && turn3.patch?.inputs?.[1]?.type === '文件', JSON.stringify(turn3.patch?.inputs));
await apply(turn3.patch);

// 第 4 轮：输出物
const turn4 = await chat([{ role: 'user', content: '输出：审查报告' }], 'llm-deepseek');
check('第 4 轮：输出 patch', turn4.patch?.outputs?.[0]?.name === '审查报告');
await apply(turn4.patch);

// 第 5 轮：设置编码（2.0 发布必填）
const turnCode = await chat([{ role: 'user', content: '编码 review_assist' }], 'llm-deepseek');
check('编码轮：code patch', turnCode.patch?.code === 'review_assist', turnCode.patch?.code);
await apply(turnCode.patch);

// 第 6 轮：修改步骤类型（基于当前需求快照）
const snap5 = (await api(`/api/build/tasks/${task.id}`)).requirement;
const turn5 = await chat([{ role: 'user', content: '把第 2 步改成人工确认是否齐全' }], 'llm-deepseek', snap5);
check('第 6 轮：改第 2 步为人工确认（manual）', turn5.patch?.steps?.[1]?.kind === 'manual' && turn5.patch?.steps?.[1]?.title?.includes('人工确认'), `${turn5.patch?.steps?.[1]?.title} / ${turn5.patch?.steps?.[1]?.kind}`);
await apply(turn5.patch);

// 第 7 轮：换模型（按配置名解析）
const snap6 = (await api(`/api/build/tasks/${task.id}`)).requirement;
const turn6 = await chat([{ role: 'user', content: '模型用 DeepSeek-V3' }], '', snap6);
check('第 7 轮：模型名 → 配置 id 解析', turn6.patch?.modelName === 'DeepSeek-V3' && turn6.patch?.model === 'llm-deepseek', `${turn6.patch?.modelName} → ${turn6.patch?.model}`);
await apply(turn6.patch);

// 最终需求快照 → 生成节点图（默认模型注入 LLM 节点）
const finalTask = await api(`/api/build/tasks/${task.id}`);
check('多轮后需求快照完整', finalTask.requirement.name === '智能材料审查助手' && finalTask.requirement.code === 'review_assist' && finalTask.requirement.steps.length === 3 && finalTask.requirement.inputs.length === 2 && finalTask.requirement.outputs.length === 1 && finalTask.requirement.model === 'llm-deepseek', `code=${finalTask.requirement.code} steps=${finalTask.requirement.steps.length} inputs=${finalTask.requirement.inputs.length} outputs=${finalTask.requirement.outputs.length}`);
const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST' });
check('生成：chatbot 图校验通过', gen.errorCount === 0, `${gen.ir.nodes.length} 节点`);
const llmNode = gen.dsl.nodes.find(n => n.type === 'llm');
check('生成：LLM 节点注入所选模型', llmNode?.data?.model === 'llm-deepseek', llmNode?.data?.model);
check('生成：human 节点出边 source-0', gen.dsl.edges.some(e => e.source === gen.dsl.nodes.find(n => n.type === 'human')?.id && e.sourceHandle === 'source-0'));

// 帮助/兜底
const help = await chat([{ role: 'user', content: '你能做什么' }]);
check('帮助意图', help.reply.includes('构建助手') && help.suggestions.length > 0);

// ============ D. AI 优化需求描述（/build/optimize-nl） ============
console.log('\n[D/4] AI 优化描述：默认/指定模型、Mock 规范化、密钥脱敏、空文本拒绝');
const opt1Raw = await apiRawText('/api/build/optimize-nl', {
  method: 'POST',
  body: { text: '我想做一个案件材料审查助手，需要上传文书文件，逐项检查审查规则，发现问题列出清单' },
});
const opt1 = opt1Raw.data;
check('优化：默认模型返回优化文本', !!opt1?.optimized && typeof opt1.optimized === 'string', String(opt1?.optimized).slice(0, 40));
check('优化：Mock 规范化（去“我想”前缀 + 补句号）', opt1?.optimized?.startsWith('做一个案件材料审查助手') && !opt1.optimized.includes('我想') && opt1.optimized.endsWith('。'), opt1?.optimized);
check('优化：返回模型与引擎字段', opt1?.modelId === 'llm-deepseek' && opt1?.engine === 'llm' && typeof opt1?.latencyMs === 'number', `${opt1?.modelName} / ${opt1?.engine} / ${opt1?.latencyMs}ms`);
check('优化：响应无密钥明文', !/sk-mock-demo|sk-secret/.test(opt1Raw.text));
const opt2 = await api('/api/build/optimize-nl', { method: 'POST', body: { text: '帮我做一个判决书校对流程', modelId: 'llm-qwen' } });
check('优化：指定模型生效', opt2?.modelId === 'llm-qwen' && opt2?.optimized === '做一个判决书校对流程。', `${opt2?.modelName} → ${opt2?.optimized}`);
let optEmptyRejected = false;
try { await api('/api/build/optimize-nl', { method: 'POST', body: { text: '   ' } }); } catch (e) { optEmptyRejected = /请先输入|需求描述/.test(String(e?.message)); }
check('优化：空文本拒绝（400）', optEmptyRejected);

// ============ E. 结构化模板对话（模式/名称/编号/类型/描述 + 要求） ============
console.log('\n[E/5] 结构化模板：一次解析基本信息、「要求」不误当流程步骤');
const tplMsg = `模式：Chatbot
名称：材料脱敏
编号：test03_pxl_1
类型：共享
描述：Agent自动构建，适用公检法卷宗材料脱敏
标签：通用任务

要求：
1、先找法律法规对公检法材料脱敏的相关条款和原文
2、流程初始输入考虑两种场景：附件上传 / 提问时已存在需要脱敏的文件
3、输出脱敏小结：法律参考、脱敏类型与原内容对照、脱敏结论和提醒`;
const tplRaw = await apiRawText('/api/build/chat', {
  method: 'POST',
  body: { messages: [{ role: 'user', content: tplMsg }], requirement: null },
});
const tpl = tplRaw.data;
check('模板：一次解析 appType/name/code/visibility/description', tpl.patch?.appType === 'chatbot' && tpl.patch?.name === '材料脱敏' && tpl.patch?.code === 'test03_pxl_1' && tpl.patch?.visibility === 1 && /公检法卷宗材料脱敏/.test(tpl.patch?.description ?? ''), `${tpl.patch?.name} / ${tpl.patch?.code} / vis=${tpl.patch?.visibility}`);
check('模板：「要求」条目不当作流程步骤', (tpl.patch?.steps ?? null) == null, `steps=${tpl.patch?.steps?.length ?? '无'}`);
check('模板：回复提示流程单独说明 + 人工确认', /流程/.test(tpl.reply) && /人工确认/.test(tpl.reply));
const tplBad = await api('/api/build/chat', {
  method: 'POST',
  body: { messages: [{ role: 'user', content: tplMsg.replace('test03_pxl_1', '中文编号01') }], requirement: null },
});
check('模板：非法编号不记入并提醒', tplBad.patch?.code === undefined && /英文/.test(tplBad.reply), tplBad.patch?.code ?? '无');
const tplApplied = await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: { ...(finalTask.requirement), ...tpl.patch }, chatEdited: true } });
check('模板：应用后需求落库（名称/编码/共享）', tplApplied.requirement.name === '材料脱敏' && tplApplied.requirement.code === 'test03_pxl_1' && tplApplied.requirement.visibility === 1, `${tplApplied.requirement.name} / ${tplApplied.requirement.code}`);

// 清理
await api(`/api/build/tasks/${task.id}`, { method: 'DELETE' });
check('清理：演示任务删除', (await api('/api/build/tasks')).every(t => t.id !== task.id));

fs.writeFileSync(path.join(OUT, 'llm-chat-e2e.json'), JSON.stringify({ pass, fail, at: new Date().toISOString() }, null, 2));

console.log('\n==============================================');
console.log(`  模型节点 + 对话构建 E2E 结束：通过 ${pass} 项，失败 ${fail} 项`);
console.log('==============================================');
process.exit(fail ? 1 : 0);

function oneRawRawSafe(text) {
  return !/sk-e2e-secret|sk-mock-demo/.test(text);
}
