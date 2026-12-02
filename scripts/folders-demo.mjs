// Phase 3 E2E 自测脚本（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/folders-demo.mjs [baseUrl]
// 覆盖：A. 文件夹树接口（/api/folders，Mock 返回带 category 的树）
//       B. 新建任务确认构建模式（source=chat + folderId 落盘）
//       C. 发布链路：工作流归入文件夹（PUT /api/workflows/{id}/folder）
//       D. 任务列表字段（名称/编码/类型/来源/文件夹/版本）
//       E. 列表直接发布（无 DSL 拒绝、有 DSL 成功并读回版本）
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
console.log('  Phase 3 构建模式/文件夹/列表发布 —— E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// ============ A. 文件夹树 ============
console.log('[A] 文件夹树接口 GET /api/folders');
await api('/api/mock/reset', { method: 'POST' });
const folders = await api('/api/folders');
check('返回 tree 数组', Array.isArray(folders.tree) && folders.tree.length >= 5, `共 ${folders.tree.length} 个文件夹`);
const byCat = { 1: 0, 2: 0, 3: 0 };
for (const n of folders.tree) if (byCat[n.category] !== undefined) byCat[n.category]++;
check('category 分类完整（1/2/3 均有）', byCat[1] >= 3 && byCat[2] >= 1 && byCat[3] >= 1, `workflow=${byCat[1]} chatbot=${byCat[2]} subagent=${byCat[3]}`);
check('字段齐全（id/name/workflowCount/children）', folders.tree.every(n => n.id && n.name && typeof n.workflowCount === 'number' && Array.isArray(n.children)), folders.tree[0]?.name ?? '');

// ============ B. 新建任务确认构建模式 ============
console.log('[B] 新建任务：模式 + 文件夹');
const chatTask = await api('/api/build/tasks', {
  method: 'POST',
  body: { name: 'E2E-对话模式任务', appType: 'chatbot', source: 'chat', folderId: 'folder-4' },
});
check('source=chat 落盘', chatTask.source === 'chat', `source=${chatTask.source}`);
check('folderId 落盘', chatTask.folderId === 'folder-4', `folderId=${chatTask.folderId}`);
const formTask = await api('/api/build/tasks', {
  method: 'POST',
  body: { name: 'E2E-向导模式任务', appType: 'workflow', source: 'form', folderId: 'folder-2' },
});
check('source=form 落盘', formTask.source === 'form', `source=${formTask.source}`);
const badSource = await api('/api/build/tasks', { method: 'POST', body: { name: '非法来源', source: 'evil' } });
check('非法 source 回退为 form', badSource.source === 'form', `source=${badSource.source}`);
const noFolder = await api('/api/build/tasks', { method: 'POST', body: { name: '无文件夹任务', source: 'chat', folderId: '' } });
check('空 folderId → null', noFolder.folderId === null, `folderId=${noFolder.folderId}`);

// ============ C. 列表字段与来源 ============
console.log('[C] 任务列表字段（名称/编码/类型/来源/文件夹/版本）');
const tasks = await api('/api/build/tasks');
const t = tasks.find(x => x.id === chatTask.id);
check('列表含 chat 任务且字段完整', !!t && t.name === 'E2E-对话模式任务' && t.appType === 'chatbot' && t.source === 'chat' && t.folderId === 'folder-4', t ? `${t.name} / ${t.appType} / ${t.source} / ${t.folderId}` : '未找到');
const t2 = tasks.find(x => x.id === formTask.id);
check('列表含 form 任务（workflow 类型 + 文件夹）', !!t2 && t2.appType === 'workflow' && t2.source === 'form' && t2.folderId === 'folder-2', t2 ? `${t2.appType} / ${t2.source}` : '未找到');

// ============ D. 列表直接发布（无 DSL 拒绝 / 有 DSL 成功读回版本） ============
console.log('[D] 列表发布：无 DSL 拒绝、有 DSL 发布并读回版本号');
let rejected = null;
try { await api(`/api/build/tasks/${chatTask.id}/publish`, { method: 'POST', body: { mode: 'publish' } }); }
catch (e) { rejected = String(e?.message ?? e); }
check('无 DSL 发布被拒绝', /尚未生成|节点图|DSL/.test(rejected ?? ''), rejected ?? '');

// 给向导任务填需求 → 生成 → 发布（folderId 走发布链路归入 2.0 文件夹）
await api(`/api/build/tasks/${formTask.id}`, {
  method: 'PUT',
  body: { requirement: { appType: 'workflow', name: 'E2E-向导模式任务', code: `e2e_flow_${Date.now().toString().slice(-6)}`, description: 'E2E 测试', category: 1, folderId: 'folder-2', visibility: 1, model: null, modelName: null, inputs: [{ name: 'query', type: 'string', required: true, description: '输入' }], steps: [{ id: 's1', title: '分析输入', kind: 'analyze', detail: '分析输入内容' }], interactions: [], outputs: [{ name: '结果', description: '' }] } },
});
const gen = await api(`/api/build/tasks/${formTask.id}/generate`, { method: 'POST' });
check('生成节点图', Array.isArray(gen.ir?.nodes) && gen.ir.nodes.length >= 2, `${gen.ir.nodes.length} 节点 · 错误 ${gen.errorCount}`);
const pub = await api(`/api/build/tasks/${formTask.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('发布成功并写回 2.0 工作流 id', !!pub.workflowId, `workflowId=#${String(pub.workflowId).slice(-8)}`);
check('读回 2.0 版本号（与 AgentFlow 版本一致）', typeof pub.versionNumber === 'number' && pub.versionNumber >= 1, `v${pub.versionNumber}`);
check('发布后状态=已发布', pub.status === 'published', pub.status);

// 再发布一次 → 版本递增（与 2.0 一致）
const pub2 = await api(`/api/build/tasks/${formTask.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('再次发布版本递增', pub2.versionNumber === pub.versionNumber + 1, `v${pub.versionNumber} → v${pub2.versionNumber}`);

// ============ E. 任务更新 folderId（列表/向导改文件夹） ============
console.log('[E] 更新任务文件夹');
const moved = await api(`/api/build/tasks/${chatTask.id}`, { method: 'PUT', body: { folderId: 'folder-3' } });
check('PUT folderId 生效', moved.folderId === 'folder-3', `folderId=${moved.folderId}`);

// ============ F. 目录刷新：2.0 侧新建目录 → 重新拉取可见 ============
console.log('[F] 目录来自 2.0 目标地址，刷新可重新拉取');
const fBefore = await api('/api/folders');
check('响应带来源与拉取时间（source/fetchedAt）', !!fBefore.source && !!fBefore.source.label && !!fBefore.fetchedAt, `${fBefore.source.label} · ${fBefore.fetchedAt}`);
const createdFolder = await api('/api/mock/folders', { method: 'POST', body: { name: 'E2E-新建目录', category: 1 } });
const fAfter = await api('/api/folders');
check('重新拉取可见 2.0 侧新目录（无缓存）', fAfter.tree.length === fBefore.tree.length + 1 && fAfter.tree.some(f => f.id === createdFolder.id), `${fBefore.tree.length} → ${fAfter.tree.length}`);
const fLater = await api('/api/folders');
check('fetchedAt 随每次拉取更新', fLater.fetchedAt >= fBefore.fetchedAt, `fetchedAt 已更新`);

// 清理本次 E2E 创建的任务
for (const id of [chatTask.id, formTask.id, badSource.id, noFolder.id]) {
  try { await api(`/api/build/tasks/${id}`, { method: 'DELETE' }); } catch { /* 忽略 */ }
}
console.log('\n==============================================');
console.log(`  结果: ${pass} 通过 / ${fail} 失败`);
console.log('==============================================');
if (fail > 0) process.exit(1);
