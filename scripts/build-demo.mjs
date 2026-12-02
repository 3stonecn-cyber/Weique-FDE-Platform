// AgentFlow 构建模块 E2E 自测脚本（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/build-demo.mjs [baseUrl]
// 覆盖：模板 → 新建 → 需求(表单/NL解析) → 生成节点图 → DSL 直接编辑保存 → 发布(草稿/正式)
//        → 验证(仿真 debug) → 交付 → 导出 DSL → 导入 DSL（本平台格式 + 2.0 原生格式）
//        → 非法编码阻断校验 → 工作台构建统计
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function api(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  const data = await res.json();
  if (!res.ok || (data && data.code && data.code !== 0)) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data.data;
}

async function apiRaw(p, opts = {}) {
  const init = { method: opts.method ?? 'GET' };
  if (opts.body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opts.body); }
  const res = await fetch(BASE + p, init);
  let data = null;
  try { data = await res.json(); } catch { /* 非 JSON */ }
  return { status: res.status, data };
}

console.log('==============================================');
console.log('  AgentFlow 构建模块 —— 开发仿真 E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// 0. 健康 + 重置（重置会清空 build_tasks；SKIP_RESET=1 时跳过，用于叠加在迁移演示数据之上）
const skipReset = process.env.SKIP_RESET === '1';
console.log('[1/6] 模板与任务清单');
if (!skipReset) await api('/api/mock/reset', { method: 'POST' });
const tp = await api('/api/build/templates');
check('模板：4 个业务模板', tp.templates.length === 4, tp.templates.map(t => t.id).join(' / '));
check('模板：3 种应用类型', tp.appTypes.length === 3 && tp.appTypes.some(a => a.value === 'subagent'));
check('步骤类型字典', Array.isArray(tp.stepKinds) && tp.stepKinds.length >= 7, `${tp.stepKinds.length} 种`);
if (!skipReset) check('任务清单初始为空', (await api('/api/build/tasks')).length === 0);

// 1. 新建任务 + 自然语言解析需求
console.log('\n[2/6] 需求定义（自然语言解析 + 结构化表单）');
const t1 = await api('/api/build/tasks', { method: 'POST', body: { name: '文书智能审查助手', appType: 'chatbot' } });
check('新建任务（草稿）', t1.status === 'draft' && t1.source === 'form', `taskId=${t1.id}`);
const t1b = await api(`/api/build/tasks/${t1.id}`, {
  method: 'PUT',
  body: {
    requirement: {
      appType: 'chatbot', name: '文书智能审查助手', code: '', description: '',
      category: 2, folderId: null, visibility: 1, model: null, modelName: null,
      inputs: [{ name: 'query', type: 'string', required: true, description: '文本输入' }],
      steps: [], interactions: [], outputs: [],
    },
    nl: '做一个文书智能审查助手：用户上传文书文件，系统按审查规则逐项检查，发现问题列出问题清单和依据，最后输出审查结论；需要人工确认审查范围。',
  },
});
check('NL 解析：需求已确认', t1b.status === 'confirmed');
const r1 = t1b.requirement;
check('NL 解析：识别出审查步骤', (r1.steps ?? []).some(s => s.kind === 'analyze' && /审查/.test(s.title)), r1.steps.map(s => s.kind).join(','));
check('NL 解析：识别人工确认', (r1.steps ?? []).some(s => s.kind === 'manual'), '人工确认步骤');
check('NL 解析：附件输入字段', (r1.inputs ?? []).some(i => i.name === 'fileIds'));
check('NL 解析：抽取名称', r1.name === '文书智能审查助手', r1.name);
const t1c = await api(`/api/build/tasks/${t1.id}`, {
  method: 'PUT',
  body: { requirement: { ...r1, code: 'wenshu_review', category: 2, visibility: 1, description: '上传文书按规则审查，输出问题清单与结论' } },
});
check('结构化表单保存 code/描述', t1c.requirement.code === 'wenshu_review' && !!t1c.requirement.description);

// 2. 生成节点图 + 校验
console.log('\n[3/6] 生成节点图与强校验');
const g = await api(`/api/build/tasks/${t1.id}/generate`, { method: 'POST' });
check('生成节点图（含人工确认）', g.ir.nodes.length >= 4, `${g.ir.nodes.length} 节点 / ${g.ir.edges.length} 边`);
check('14 坑校验通过（0 阻断）', g.errorCount === 0, `错误 ${g.errorCount} · 提醒 ${g.warnCount}`);
check('Chatbot 以 reply 收尾', g.dsl.nodes.some(n => n.type === 'reply'));
const manual = g.dsl.nodes.find(n => n.type === 'human');
check('人工节点出边 source-0', manual && g.dsl.edges.some(e => e.source === manual.id && e.sourceHandle === 'source-0'));
check('状态 → 已生成待发布', g.task.status === 'drafted');

// 2b. DSL 直接编辑保存（审图页高级编辑 → 重新校验落盘）
const edited = JSON.parse(JSON.stringify(g.dsl));
edited.nodes[0].name = '开始（已编辑）';
const g2 = await api(`/api/build/tasks/${t1.id}/generate`, { method: 'POST', body: { dsl: edited } });
check('DSL 编辑保存并重新校验', g2.dsl.nodes[0].name === '开始（已编辑）' && g2.errorCount === g.errorCount, `错误 ${g2.errorCount}`);

// 3. 发布（先草稿后正式）
console.log('\n[4/6] 发布 / 验证 / 交付');
const d = await api(`/api/build/tasks/${t1.id}/publish`, { method: 'POST', body: { mode: 'draft' } });
check('仅存草稿（写入 2.0 草稿箱）', d.status === 'drafted' && !!d.workflowId, `workflowId=${d.workflowId}`);
const p = await api(`/api/build/tasks/${t1.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('正式发布（版本号落库）', p.status === 'published' && p.versionNumber >= 1, `workflowId=${p.workflowId} version=${p.versionNumber}`);

const v = await api(`/api/build/tasks/${t1.id}/verify`, { method: 'POST' });
check('仿真验证通过', v.task.status === 'verified' && v.verify.status === 'success', `runId=${v.verify.workflowRunId}`);
check('人工节点自动续跑', v.verify.resumeCount >= 1, `resume ${v.verify.resumeCount} 次`);
check('验证报告含全流程结论', (v.report ?? '').includes('验证通过') && (v.report ?? '').includes('文书智能审查助手') && (v.report ?? '').includes('debug 全流程跑通'));

const dl = await api(`/api/build/tasks/${t1.id}/deliver`, { method: 'POST' });
check('交付', dl.status === 'delivered');

// 4. 导出 DSL → 导入（本平台格式）
console.log('\n[5/6] DSL 导出 / 导入（异网修正场景）');
const exp = await fetch(`${BASE}/api/build/tasks/${t1.id}/export`);
const expText = await exp.text();
const expJson = JSON.parse(expText);
check('导出格式标识', expJson.format === 'wmc-dsl' && expJson.version === 1, exp.status === 200 ? `附件名 = ${exp.headers.get('content-disposition')?.split("''")[1] ?? '?'}` : '');
check('导出含完整 DSL', Array.isArray(expJson.dsl?.nodes) && expJson.dsl.nodes.length === g2.dsl.nodes.length, `${expJson.dsl.nodes.length} 节点`);
fs.writeFileSync(path.join(OUT, `${expJson.workflowCode}.wmc-dsl.json`), expText);

const fd = new FormData();
fd.append('file', new Blob([expText], { type: 'application/json' }), 'wenshu_review.wmc-dsl.json');
const imp = await fetch(`${BASE}/api/build/import`, { method: 'POST', body: fd });
const impData = (await imp.json()).data;
check('导入本平台 DSL（异网修正场景）', impData.source === 'import' && impData.status === 'drafted' && impData.name === '文书智能审查助手', `taskId=${impData.id}`);
check('导入需求还原（code/描述）', impData.requirement.code === 'wenshu_review' && impData.requirement.description.includes('审查'));
const impG = await api(`/api/build/tasks/${impData.id}/generate`, { method: 'POST' });
check('导入 DSL 重新校验可发布', impG.errorCount === 0);
// 同一环境编码唯一：直接发布应被 2.0 拒绝并给出修正指引
const impConflict = await apiRaw(`/api/build/tasks/${impData.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('编码冲突被拒绝并给出修正指引', impConflict.status === 500 && /已存在/.test(impConflict.data?.message ?? '') && /修改工作流编码/.test(impConflict.data?.message ?? ''), (impConflict.data?.message ?? '').slice(0, 60));
// 修正编码 → 重新生成 → 发布（真实异网/修正场景的标准路径）
const impFix = await api(`/api/build/tasks/${impData.id}`, {
  method: 'PUT',
  body: { requirement: { ...impData.requirement, code: 'wenshu_review_imp', description: '异网导入修正：编码调整避免冲突' } },
});
check('导入任务修正编码（回需求步，failed→confirmed）', impFix.requirement.code === 'wenshu_review_imp' && impFix.status === 'confirmed', `status=${impFix.status}`);
await api(`/api/build/tasks/${impData.id}/generate`, { method: 'POST' });
const impP = await api(`/api/build/tasks/${impData.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('修正后导入任务发布', impP.status === 'published', `workflowId=${impP.workflowId}`);
const impV = await api(`/api/build/tasks/${impData.id}/verify`, { method: 'POST' });
check('导入任务验证通过', impV.task.status === 'verified');
await api(`/api/build/tasks/${impData.id}/deliver`, { method: 'POST' });

// 4b. 2.0 原生 DSL 导入（不带 wmc-dsl 格式头）
const rawDsl = { nodes: expJson.dsl.nodes, edges: expJson.dsl.edges, globalVariables: [], metadata: { name: '原生 DSL 演示' } };
const fd2 = new FormData();
fd2.append('file', new Blob([JSON.stringify(rawDsl)], { type: 'application/json' }), 'raw-2.0-dsl.json');
const imp2 = await fetch(`${BASE}/api/build/import`, { method: 'POST', body: fd2 });
const imp2Data = (await imp2.json()).data;
check('导入 2.0 原生 DSL', imp2Data.source === 'import' && imp2Data.requirement.name === '原生 DSL 演示' && imp2Data.requirement.appType === 'chatbot', `taskId=${imp2Data.id}`);
await api(`/api/build/tasks/${imp2Data.id}`, { method: 'DELETE' });

// 5. 阻断性错误路径（非法 workflowCode）
console.log('\n[6/6] 校验阻断与工作台统计');
const bad = await api('/api/build/tasks', { method: 'POST', body: { name: '非法编码演示', code: 'bad code!', appType: 'chatbot' } });
await api(`/api/build/tasks/${bad.id}`, { method: 'PUT', body: { requirement: { ...r1, name: '非法编码演示', code: 'bad code!' } } });
const badG = await api(`/api/build/tasks/${bad.id}/generate`, { method: 'POST' });
check('非法 workflowCode 被识别为阻断错误', badG.errorCount >= 1 && badG.checks.some(c => c.level === 'error' && /code|编码/i.test(c.title)), badG.checks.filter(c => c.level === 'error').map(c => c.title).join(' / '));
const badP = await apiRaw(`/api/build/tasks/${bad.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('阻断错误不放行发布（400）', badP.status === 400 && /阻断/.test(badP.data?.message ?? ''), badP.data?.message);
await api(`/api/build/tasks/${bad.id}`, { method: 'DELETE' });
check('删除仅删本地（任务清空）', (await api('/api/build/tasks')).every(t => t.id !== bad.id));

const sum = await api('/api/workbench/summary');
check('工作台构建统计（总数/发布/交付）', sum.builds.total >= 2 && sum.builds.published >= 2 && sum.builds.delivered >= 2, JSON.stringify(sum.builds.latest));
check('工作台构建趋势（今日 ≥2 条）', sum.builds.trend[6].count >= 2, `近7日: ${sum.builds.trend.map(d => d.count).join(',')}`);
check('工作台最近构建任务', ['published', 'verified', 'delivered'].includes(sum.builds.latest?.status), `${sum.builds.latest?.name} / ${sum.builds.latest?.status}`);

console.log('\n==============================================');
console.log(`  构建模块 E2E 结束：通过 ${pass} 项，失败 ${fail} 项`);
console.log(`  导出文件目录: ${OUT}`);
console.log('==============================================');
process.exit(fail ? 1 : 0);
