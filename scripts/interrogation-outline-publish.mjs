// 检察院讯问提纲生成：真实 2.0 发布与验收
// 用法：
//   node scripts/interrogation-outline-publish.mjs publish [baseUrl]
//   node scripts/interrogation-outline-publish.mjs verify  <taskId> [baseUrl]
//   node scripts/interrogation-outline-publish.mjs both    [baseUrl]
// 说明：publish 会真实创建 test04_pxl_2；已存在同编码时 2.0 会拒绝，不会覆盖。

const mode = process.argv[2] ?? 'publish';
const BASE = (process.argv[mode === 'verify' ? 4 : 3] ?? 'http://127.0.0.1:4780').replace(/\/+$/, '');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
};
async function api(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`); }
  if (!res.ok || (j && j.code && j.code !== 0)) throw new Error(j?.message ?? `HTTP ${res.status}`);
  return j.data;
}

const CODE = 'test04_pxl_2';
const NAME = '讯问提纲生成';
const DESC = 'Agent自动构建，基于案情、犯罪事实、以往笔录的矛盾点与印证点，运用讯问技巧生成检察院讯问提纲';
const TAG_NAME = '通用任务';

const PROMPT = `检察院讯问提纲生成 Chatbot 工作流提示词
平台地址： http://192.168.1.117:1881/
模式：Chatbot
名称：${NAME}
编号：${CODE}
类型：共享
描述：${DESC}
标签：${TAG_NAME}

要求
先查找法律、法规、制度中关于讯问顺序、个别讯问、权利告知、认罪认罚告知、非法证据排除、供述与辩解审查、翻供原因讯问的条款原文，以及讯问技巧合法边界的规范依据，作为提示词约束基础；固定法律依据部分放入节点后输出。
流程初始输入考虑两种场景：
场景 A（附件上传）：用户上传案件基本信息、犯罪事实材料、以往讯问笔录、证据材料、讯问要点等文件；
场景 B（对话内已有材料）：用户在提问时直接粘贴或描述案情、以往笔录片段、讯问要点，由 Chatbot 解析，不强制附件。
产出定位：最终输出是讯问提纲，主体是一组按讯问顺序排列、可直接开口讯问的具体问题，标注使命（突破矛盾 / 锁定印证）、讯问技巧与材料依据。
输出讯问小结：法律参考（固定）、提纲概览（案由、诉讼阶段、嫌疑人姓名/人数、分案情况、问题总数、矛盾点数/印证点数、技巧分布）、生成结论与提醒（AI 生成，请仔细甄别）。
输出文件：上传文件模式下输出讯问提纲文件，经文件渲染节点渲染为与源文件格式排版一致的文档，并在会话中调用在线编辑器呈现。
提醒
嫌疑人人数 ≥ 2 时，确认嫌疑人清单完整性及是否逐人分别成文；
矛盾点、印证点梳理完成后，先将双向梳理表交用户过目，逐项确认纳入/不纳入/补充，再生成问题；
诉讼阶段（审查逮捕/审查起诉）不明确时确认；
涉嫌罪名或基本犯罪事实缺失时请求补充，不得生成空泛提纲；
材料中某事实单元缺关键要素（时间、金额、去向等）影响精准设问时，提示补充；
确认是否保留问题后的〔依据〕〔目的/提示〕〔技巧〕标注（默认保留）。`;

async function publish() {
  console.log('\n[0] 读取 2.0 标签');
  const { tags } = await api('/api/build/tags');
  const tag = tags.find(t => t.name === TAG_NAME);
  check(`标签「${TAG_NAME}」存在`, !!tag, tag?.id ?? '未找到');
  if (!tag) throw new Error(`标签「${TAG_NAME}」不存在`);

  console.log('[1] 创建构建任务');
  const task = await api('/api/build/tasks', { method: 'POST', body: { name: NAME, appType: 'chatbot', source: 'chat' } });
  console.log(`  任务 #${task.id}`);

  await api(`/api/build/tasks/${task.id}`, {
    method: 'PUT',
    body: { intro: true, name: NAME, code: CODE, appType: 'chatbot', category: 2, visibility: 1, description: DESC, tags: [tag.id], folderId: null },
  });

  console.log('[2] AI 对话解析需求');
  const chat = await api('/api/build/chat', { method: 'POST', body: { taskId: task.id, messages: [{ role: 'user', content: PROMPT }] } });
  check('命中讯问提纲场景蓝图', chat.patch?.scenario === 'interrogation-outline', chat.engine);
  check('对话回复说明 19 节点', /19 个节点/.test(chat.reply));
  check('3 个人工交互', chat.patch?.interactions?.length === 3, String(chat.patch?.interactions?.length));

  console.log('[3] 应用补丁并生成节点图');
  const cur = (await api(`/api/build/tasks/${task.id}`)).requirement;
  const p = chat.patch ?? {};
  const merged = {
    ...cur, ...p,
    name: NAME, code: CODE, appType: 'chatbot', category: 2, visibility: 1, description: DESC, tags: [tag.id],
    inputs: p.inputs ?? cur.inputs, steps: p.steps ?? cur.steps,
    interactions: p.interactions ?? cur.interactions, outputs: p.outputs ?? cur.outputs,
  };
  await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: merged, tags: [tag.id], chatEdited: true } });
  const plan = await api(`/api/build/tasks/${task.id}/plan`, { method: 'POST', body: {} });
  check('计划来源=场景蓝图', plan.plan?.source === 'scenario');
  check('计划 op 数=19', plan.plan?.ops?.length === 19, String(plan.plan?.ops?.length));
  const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST', body: {} });
  check('19 节点 / 18 边', gen.dsl?.nodes?.length === 19 && gen.dsl?.edges?.length === 18, `${gen.dsl?.nodes?.length}/${gen.dsl?.edges?.length}`);
  check('校验 0 错误', gen.errorCount === 0, `warn=${gen.warnCount}`);
  if (gen.errorCount > 0) {
    console.log(gen.checks.filter(c => c.level === 'error').map(c => `  - ${c.rule}: ${c.message}`).join('\n'));
    throw new Error('存在阻断错误，停止发布');
  }

  console.log('[4] 发布到 2.0');
  const published = await api(`/api/build/tasks/${task.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
  console.log(`  workflowId=${published.workflowId} version=${published.versionNumber} vId=${published.versionId}`);
  check('已发布并取得 2.0 工作流 ID', !!published.workflowId && published.status === 'published');
  console.log(`\nTASK_ID=${task.id}`);
  console.log(`WORKFLOW_ID=${published.workflowId}`);
  return { taskId: task.id, workflowId: published.workflowId };
}

async function verify(taskId) {
  console.log(`\n[5] 验证 task #${taskId}（debug 全流程 + 人工节点自动续跑，可能数分钟）`);
  const r = await api(`/api/build/tasks/${taskId}/verify`, { method: 'POST', body: {} });
  const rep = r.report ?? {};
  const cases = r.verify?.cases ?? [];
  console.log(`  状态=${r.task?.status} 记录=${r.verify?.status} 用例=${r.verify?.passedCases ?? 0}/${r.verify?.totalCases ?? 0}`);
  for (const c of cases) {
    console.log(`  · ${c.name}：${c.status}`);
    for (const a of (c.assertions ?? [])) {
      check(a.name, a.passed, `期望=${a.expected} 实际=${String(a.actual).slice(0, 200)}`);
    }
  }
  if (rep.workflowId) console.log(`  报告：workflowId=${rep.workflowId} 版本=${rep.versionNumber ?? '-'}`);
  if (r.verify?.error) console.log(`  错误：${r.verify.error}`);
  return r;
}

try {
  if (mode === 'publish' || mode === 'both') {
    const { taskId } = await publish();
    if (mode === 'both') await verify(taskId);
  } else if (mode === 'verify') {
    const taskId = Number(process.argv[3] ?? 0);
    if (!taskId) throw new Error('verify 需要 taskId');
    await verify(taskId);
  } else {
    throw new Error(`未知模式：${mode}`);
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
} catch (e) {
  console.error(`\n失败：${e.message}`);
  process.exit(1);
}
