// Phase 5 E2E 自测脚本（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/node-palette-demo.mjs [baseUrl]
// 覆盖：A. 模板元数据 stepKinds 含 17 类型对应的 15 种步骤
//       B. workflow：webhook/parallel/aggregate/intent/react 生成（触发器替代 start，无阻断错误）
//       C. chatbot 含 webhook → 面板提醒 TRIGGER_IN_CHATBOT
//       D. 发布 v1 → 再发布 v2（版本递增）
//       E. 导出 → 导入往返：六新类型保留（触发器为入口不进步骤列表）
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

console.log('==============================================');
console.log('  Phase 5 节点面板符合性（真实 2.0 契约）—— E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// ============ A. 模板元数据 ============
console.log('[A] 模板元数据：stepKinds 含 15 种步骤（对应 17 种节点类型）');
await api('/api/mock/reset', { method: 'POST' });
const tpl = await api('/api/build/templates');
const kinds = (tpl.stepKinds ?? []).map(k => k.value);
const NEW_KINDS = ['webhook', 'cron', 'parallel', 'aggregate', 'intent', 'react'];
check('stepKinds 共 15 项', kinds.length === 15, `实际 ${kinds.length}`);
for (const k of NEW_KINDS) check(`含新步骤类型 ${k}`, kinds.includes(k));

// ============ B. workflow 六新类型生成 ============
console.log('[B] WorkFlow：webhook + parallel + aggregate + intent + react + script 生成');
const wf = await api('/api/build/tasks', {
  method: 'POST',
  body: { name: 'E2E-节点面板验证', appType: 'workflow', source: 'form' },
});
const code = `e2e_palette_${Date.now().toString().slice(-6)}`;
await api(`/api/build/tasks/${wf.id}`, {
  method: 'PUT',
  body: {
    requirement: {
      appType: 'workflow', name: 'E2E-节点面板验证', code, description: 'E2E 节点面板符合性',
      category: 1, folderId: null, visibility: 1, tags: [], model: null, modelName: null,
      inputs: [{ name: 'query', type: 'string', required: true, description: '输入' }],
      steps: [
        { id: 's1', title: 'Webhook 入口', kind: 'webhook', detail: '接收回调触发' },
        { id: 's2', title: '并行处理', kind: 'parallel', detail: '两条分支并行' },
        { id: 's3', title: '聚合汇总', kind: 'aggregate', detail: '汇总分支结果' },
        { id: 's4', title: '意图分类', kind: 'intent', detail: '按意图路由' },
        { id: 's5', title: 'ReAct 推理', kind: 'react', detail: '自主推理' },
        { id: 's6', title: '脚本整理', kind: 'script', detail: '整理输出' },
      ],
      interactions: [], outputs: [{ name: 'result', description: '结果' }],
    },
  },
});
const gen = await api(`/api/build/tasks/${wf.id}/generate`, { method: 'POST' });
const types = gen.ir.nodes.map(n => n.type);
for (const t of ['webhook', 'parallel', 'aggregate', 'intent', 'react', 'script', 'end']) check(`生成节点 ${t}`, types.includes(t));
check('触发器替代 start（无 start 节点）', !types.includes('start'));
check('无阻断错误', gen.errorCount === 0, `error=${gen.errorCount} warn=${gen.warnCount}`);
check('PARALLEL_BRANCHES 提醒（并行仅主分支）', gen.checks.some(c => c.id === 'PARALLEL_BRANCHES' && c.level === 'warn'));

// ============ C. chatbot 含触发器 → 面板提醒 ============
console.log('[C] Chatbot 含 webhook → 面板提醒（TRIGGER_IN_CHATBOT）');
const chat = await api('/api/build/tasks', {
  method: 'POST',
  body: { name: 'E2E-面板提醒', appType: 'chatbot', source: 'form' },
});
await api(`/api/build/tasks/${chat.id}`, {
  method: 'PUT',
  body: {
    requirement: {
      appType: 'chatbot', name: 'E2E-面板提醒', code: `${code}_c`, description: '',
      category: 2, folderId: null, visibility: 1, tags: [], model: null, modelName: null,
      inputs: [{ name: 'query', type: 'string', required: true, description: '输入' }],
      steps: [{ id: 's1', title: 'Webhook 回调', kind: 'webhook', detail: '接收回调' }],
      interactions: [], outputs: [],
    },
  },
});
const genC = await api(`/api/build/tasks/${chat.id}/generate`, { method: 'POST' });
check('TRIGGER_IN_CHATBOT 提醒', genC.checks.some(c => c.id === 'TRIGGER_IN_CHATBOT' && c.level === 'warn'));

// ============ D. 发布 v1 → v2 ============
console.log('[D] 发布链路：v1 → 再发布 v2（版本递增）');
const pub1 = await api(`/api/build/tasks/${wf.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('发布成功并写回 workflowId', !!pub1.workflowId, `workflowId=#${String(pub1.workflowId).slice(-8)}`);
check('版本 v1', typeof pub1.versionNumber === 'number' && pub1.versionNumber >= 1, `v${pub1.versionNumber}`);
const pub2 = await api(`/api/build/tasks/${wf.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('再发布版本递增', pub2.versionNumber === pub1.versionNumber + 1, `v${pub1.versionNumber} → v${pub2.versionNumber}`);

// ============ E. 导出 → 导入往返 ============
console.log('[E] 导出 → 导入：六新类型保留');
const expRes = await fetch(`${BASE}/api/build/tasks/${wf.id}/export`);
const payload = await expRes.json();
check('导出为 wmc-dsl 格式', payload?.format === 'wmc-dsl' && Array.isArray(payload?.dsl?.nodes));
const fd = new FormData();
fd.append('file', new Blob([JSON.stringify(payload)], { type: 'application/json' }), `${code}.wmc-dsl.json`);
const impRes = await fetch(`${BASE}/api/build/import`, { method: 'POST', body: fd });
const impData = await impRes.json();
if (!impRes.ok || (impData && impData.code && impData.code !== 0)) {
  check('导入成功', false, impData?.message ?? `HTTP ${impRes.status}`);
} else {
  const imp = impData.data;
  check('导入任务 source=import', imp.source === 'import');
  const impTypes = imp.ir?.nodes?.map(n => n.type) ?? [];
  for (const t of ['webhook', 'parallel', 'aggregate', 'intent', 'react']) check(`导入保留节点 ${t}`, impTypes.includes(t));
  const impKinds = imp.requirement?.steps?.map(s => s.kind) ?? [];
  check('入口触发器不进步骤列表', !impKinds.includes('webhook'), `步骤=${impKinds.join(',')}`);
  check('业务步骤 kind 还原', ['parallel', 'aggregate', 'intent', 'react', 'script'].every(k => impKinds.includes(k)));
  await api(`/api/build/tasks/${imp.id}`, { method: 'DELETE' });
}

// 清理本次 E2E 创建的任务
for (const id of [wf.id, chat.id]) {
  try { await api(`/api/build/tasks/${id}`, { method: 'DELETE' }); } catch { /* 忽略 */ }
}
console.log('\n==============================================');
console.log(`  结果: ${pass} 通过 / ${fail} 失败`);
console.log('==============================================');
if (fail > 0) process.exit(1);
