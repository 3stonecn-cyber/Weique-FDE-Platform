// Phase 4 E2E 自测脚本（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/chat-intro-demo.mjs [baseUrl]
// 覆盖：A. 标签列表/新建（GET/POST /api/build/tags，源自真实 2.0 /api/tags 契约）
//       B. AI 构建先填必录项：建 chat 任务（code 为空）
//       C. PUT intro:true 合并必录项（模式/名称/编号/类型/描述/标签/分组）→ 任务 + requirement 同步
//       D. AI 生成描述端点（/describe，≤200 字）
//       E. 对话定义需求（/build/chat）→ 生成 → 发布（标签随工作流落 2.0）→ 再发布版本递增
//       F. 导出 DSL 含 tags/visibility → 导入还原（异网迁移闭环）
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
console.log('  Phase 4 AI 对话必录项（模式/编号/类型/标签）—— E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

await api('/api/mock/reset', { method: 'POST' });
const CODE = `test03_pxl_${Date.now().toString().slice(-4)}`;
const created = [];

// ============ A. 标签列表 / 新建 ============
console.log('[A] 标签接口 GET/POST /api/build/tags（真实 2.0 /api/tags 契约）');
const { tags } = await api('/api/build/tags');
check('返回标签数组（含预置 8 标签）', Array.isArray(tags) && tags.length >= 8, `共 ${tags.length} 个`);
check('字段齐全（id/name/color）', tags.every(t => t.id && t.name && t.color), tags.map(t => `${t.name}:${t.color}`).join(' '));
const general = tags.find(t => t.name === '通用任务');
check('含「通用任务」标签（用户需求）', !!general, general?.id ?? '未找到');
const newTag = await api('/api/build/tags', { method: 'POST', body: { name: 'E2E新标签', color: 'orange' } });
check('新建标签返回 id', !!newTag?.id, `#${String(newTag?.id).slice(-8)}`);

// ============ B. 新建 chat 任务（编号为空，等待必录项） ============
console.log('[B] 新建 AI 对话任务（先建任务，编号留空）');
const task = await api('/api/build/tasks', {
  method: 'POST',
  body: { name: '材料脱敏', appType: 'chatbot', source: 'chat', folderId: 'folder-4' },
});
created.push(task.id);
check('chat 任务创建且编号为空', task.source === 'chat' && !(task.code || '').trim(), `source=${task.source} code="${task.code ?? ''}"`);

// ============ C. 必录项保存（intro:true） ============
console.log('[C] 必录项保存：模式/名称/编号/类型/描述/标签/分组');
const saved = await api(`/api/build/tasks/${task.id}`, {
  method: 'PUT',
  body: {
    intro: true,
    name: '材料脱敏', code: CODE, appType: 'chatbot', category: 2,
    folderId: 'folder-4', visibility: 1,
    description: 'Agent自动构建，适用公检法卷宗材料脱敏',
    tags: [general.id],
  },
});
check('任务级编号落盘', saved.code === CODE, `code=${saved.code}`);
check('任务级标签落盘', Array.isArray(saved.tags) && saved.tags.includes(general.id), `tags=[${saved.tags.join(',')}]`);
check('任务级类型=共享（visibility=1）', saved.visibility === 1, `visibility=${saved.visibility}`);
check('requirement 同步合并（发布权威来源）', saved.requirement?.code === CODE && Array.isArray(saved.requirement?.tags) && saved.requirement.tags.includes(general.id) && saved.requirement?.visibility === 1 && saved.requirement?.folderId === 'folder-4', `req.code=${saved.requirement?.code} req.tags=[${saved.requirement?.tags?.join(',')}]`);
check('状态→需求已确认', saved.status === 'confirmed', saved.status);

// ============ D. AI 生成描述 ============
console.log('[D] 描述可等定义后 AI 生成（/describe，≤200 字）');
const desc = await api(`/api/build/tasks/${task.id}/describe`, { method: 'POST', body: { name: '材料脱敏', appType: 'chatbot' } });
check('返回描述且 ≤200 字', typeof desc.description === 'string' && desc.description.length > 0 && desc.description.length <= 200, `${desc.description.length} 字 · ${desc.engine}`);

// ============ E. 对话定义需求 → 生成 → 发布（标签落 2.0） ============
console.log('[E] 对话定义需求 → 生成节点图 → 发布（含标签）');
const chat = await api('/api/build/chat', {
  method: 'POST',
  body: {
    messages: [{ role: 'user', content: '做一个公检法卷宗材料脱敏流程：输入案件材料文本，先识别敏感信息，再做脱敏处理，输出脱敏后的文本。' }],
    requirement: saved.requirement,
  },
});
check('对话助手返回回复与 patch', typeof chat.reply === 'string' && chat.reply.length > 0 && !!chat.patch, chat.patch ? `patch keys: ${Object.keys(chat.patch).join(',')}` : '无 patch');
// 模拟客户端 applyPatch：patch 合并进 requirement 后整体回写
const mergedReq = { ...(saved.requirement ?? {}), ...(chat.patch ?? {}) };
await api(`/api/build/tasks/${task.id}`, { method: 'PUT', body: { requirement: mergedReq, chatEdited: true } });
const gen = await api(`/api/build/tasks/${task.id}/generate`, { method: 'POST' });
check('生成节点图', Array.isArray(gen.ir?.nodes) && gen.ir.nodes.length >= 2, `${gen.ir.nodes.length} 节点 · 错误 ${gen.errorCount}`);
const pub = await api(`/api/build/tasks/${task.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('发布成功并写回 2.0 工作流 id', !!pub.workflowId, `workflowId=#${String(pub.workflowId).slice(-8)}`);
check('读回 2.0 版本号', typeof pub.versionNumber === 'number' && pub.versionNumber >= 1, `v${pub.versionNumber}`);
check('发布后状态=已发布', pub.status === 'published', pub.status);
const pub2 = await api(`/api/build/tasks/${task.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
check('再次发布版本递增', pub2.versionNumber === pub.versionNumber + 1, `v${pub.versionNumber} → v${pub2.versionNumber}`);

// ============ F. 导出 DSL（tags/visibility）→ 导入还原 ============
console.log('[F] 导出 DSL 含 tags/visibility → 导入还原');
const expRes = await fetch(`${BASE}/api/build/tasks/${task.id}/export`);
const dsl = await expRes.json();
check('导出格式 wmc-dsl', dsl.format === 'wmc-dsl', `format=${dsl.format}`);
check('导出含标签 tags', Array.isArray(dsl.tags) && dsl.tags.includes(general.id), `tags=[${dsl.tags?.join(',')}]`);
check('导出含类型 visibility=1', dsl.visibility === 1, `visibility=${dsl.visibility}`);
check('导出含描述', typeof dsl.description === 'string' && dsl.description.includes('脱敏'), dsl.description);
const fd = new FormData();
fd.append('file', new Blob([JSON.stringify(dsl, null, 2)], { type: 'application/json' }), 'e2e-intro.wmc-dsl.json');
const impRes = await fetch(`${BASE}/api/build/import`, { method: 'POST', body: fd });
const impData = await impRes.json();
if (!impRes.ok || (impData && impData.code && impData.code !== 0)) throw new Error(impData?.message ?? `HTTP ${impRes.status}`);
const imp = impData.data;
created.push(imp.id);
check('导入还原任务（source=import）', imp.source === 'import' && imp.appType === 'chatbot', `source=${imp.source}`);
check('导入还原标签', Array.isArray(imp.requirement?.tags) && imp.requirement.tags.includes(general.id) && Array.isArray(imp.tags) && imp.tags.includes(general.id), `tags=[${imp.tags?.join(',')}]`);
check('导入还原类型/编号', imp.requirement?.visibility === 1 && imp.requirement?.code === CODE, `visibility=${imp.requirement?.visibility} code=${imp.requirement?.code}`);

// 清理本次 E2E 创建的任务与标签（标签清理走 DELETE 接口如有；无则跳过）
for (const id of created) {
  try { await api(`/api/build/tasks/${id}`, { method: 'DELETE' }); } catch { /* 忽略 */ }
}
console.log('\n==============================================');
console.log(`  结果: ${pass} 通过 / ${fail} 失败`);
console.log('==============================================');
if (fail > 0) process.exit(1);
