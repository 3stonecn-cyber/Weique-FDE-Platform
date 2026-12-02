// Phase 6 E2E 自测脚本：提示词版本模块（WMC_MOCK=1 下全链路，无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/prompt-demo.mjs [baseUrl]
// 覆盖：A. 采集（workflow 全量 / 增量跳过 / chatbot）
//       B. 台账（模式过滤、文件夹过滤、未分组、搜索、统计）
//       C. 版本详情（版本列表、changeStatus、提示词内容与模型）
//       D. 版本对比 diff（modified/added 与行级 diff）
//       E. 变更跟踪 history（new/modified/unchanged 时间线）
//       F. 清空与重采、采集互斥
import * as path from 'node:path';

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
  const data = await res.json();
  if (!res.ok || (data && data.code && data.code !== 0)) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data.data;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 触发采集并等待完成 */
async function collectAndWait(mode, full = false) {
  await api('/api/prompts/collect', { method: 'POST', body: { mode, full } });
  const deadline = Date.now() + 30000;
  for (;;) {
    const latest = await api('/api/prompts/latest');
    const cur = latest.byMode?.[mode];
    if (cur && cur.status !== 'running') return { latest, cur };
    if (Date.now() > deadline) throw new Error('采集超时');
    await sleep(400);
  }
}

console.log('==============================================');
console.log('  Phase 6 提示词版本 —— E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// 起始：清空 mock 与既有采集数据
await api('/api/mock/reset', { method: 'POST' });
await api('/api/prompts/reset', { method: 'POST', body: {} });

// ============ A. 采集 ============
console.log('[A] 采集 workflow 模式（全量）');
const r1 = await collectAndWait('workflow', true);
const s1 = r1.cur.stats;
check('采集状态 done', r1.cur.status === 'done', r1.cur.status);
check('工作流数 ≥5（含 2.0 既有流程）', s1.workflows >= 5, `workflows=${s1.workflows}`);
check('版本数 ≥11', s1.versions >= 11, `versions=${s1.versions}`);
check('提示词条数 ≥38', s1.prompts >= 38, `prompts=${s1.prompts}`);
check('LLM 节点累计 ≥19', s1.llmNodes >= 19, `llmNodes=${s1.llmNodes}`);
check('来源地址已记录', /1881|mock/.test(String(r1.cur.sourceUrl ?? '')), r1.cur.sourceUrl);

console.log('[A2] 增量重采：版本全跳过');
const r2 = await collectAndWait('workflow');
check('增量模式标记', r2.cur.incremental === true, `incremental=${r2.cur.incremental}`);
check('新归档版本 0、跳过全部', r2.cur.stats.versions === 0 && r2.cur.stats.skippedVersions === r1.cur.stats.versions, `versions=0, skipped=${r2.cur.stats.skippedVersions}`);

console.log('[A3] 采集 chatbot 模式');
const r3 = await collectAndWait('chatbot');
const s3 = r3.cur.stats;
check('chatbot 工作流 3 个', s3.workflows === 3, `workflows=${s3.workflows}`);
check('chatbot 版本 6 个', s3.versions === 6, `versions=${s3.versions}`);
check('chatbot 提示词 18 条', s3.prompts === 18, `prompts=${s3.prompts}`);

console.log('[A4] 采集互斥');
await api('/api/prompts/collect', { method: 'POST', body: { mode: 'workflow', full: true } }); // 确保第一个采集已注册 running（请求处理时同步注册）
let mutex = null;
try { await api('/api/prompts/collect', { method: 'POST', body: { mode: 'chatbot' } }); }
catch (e) { mutex = String(e?.message ?? e); }
check('运行中再采集被 409 拒绝', /已有采集|执行/.test(mutex ?? ''), mutex ?? '');
// 等待运行中的采集自然结束（轮询 latest，不再发起新采集）
{
  const deadline = Date.now() + 30000;
  for (;;) {
    const latest = await api('/api/prompts/latest');
    if (!latest.running) break;
    if (Date.now() > deadline) throw new Error('等待采集结束超时');
    await sleep(400);
  }
}
const r5 = await api('/api/prompts/latest');
check('互斥后首个采集正常完成', r5.byMode?.workflow?.status === 'done', r5.byMode?.workflow?.status ?? '');

// ============ B. 台账 ============
console.log('[B] 台账：模式 / 文件夹 / 搜索 / 统计');
const rows = await api('/api/prompts/workflows?mode=workflow');
const zy = rows.find(w => w.code === 'zyjdsc');
check('争议焦点审查在台账中', !!zy, zy ? `${zy.name} / ${zy.code}` : '未找到');
check('字段完整（collectedVersions/llmNodeCount 跨版本去重/promptCount）', zy && zy.collectedVersions === 4 && zy.llmNodeCount === 8 && zy.promptCount === 26, zy ? `versions=${zy.collectedVersions} items=${zy.llmNodeCount} prompts=${zy.promptCount}` : '');
check('台账按 folderPath 展示', typeof zy.folderPath === 'string' && zy.folderPath.length > 0, zy?.folderPath ?? '（空）');
const f2 = await api('/api/prompts/workflows?mode=workflow&folderId=folder-2');
check('文件夹过滤 folder-2 → 2 个工作流', f2.length === 2 && f2.every(w => w.folderId === 'folder-2'), f2.map(w => w.code).join(','));
const fNull = await api('/api/prompts/workflows?mode=chatbot&folderId=null');
check('未分组过滤（chatbot）→ 1 个', fNull.length === 1 && fNull[0].folderId === null, fNull.map(w => w.code).join(','));
const qRows = await api('/api/prompts/workflows?mode=workflow&q=文书');
check('搜索“文书”→ 含文书校验助手', qRows.some(w => w.code === 'wsjy_zjsj'), qRows.map(w => w.name).join(','));
const stats = await api('/api/prompts/stats');
check('统计：workflow 5 工作流', stats.workflow?.workflows === rows.length, `wf=${stats.workflow?.workflows}`);
check('统计：chatbot 3 工作流', stats.chatbot?.workflows === 3, `cb=${stats.chatbot?.workflows}`);
const collects = await api('/api/prompts/collects');
check('采集记录列表可查', Array.isArray(collects) && collects.length >= 4, `共 ${collects.length} 条`);

// ============ C. 版本详情 ============
console.log('[C] 版本详情（zyjdsc）');
const zyDetail = await api(`/api/prompts/workflows/${zy.id}`);
check('4 个版本且按版本号倒序', zyDetail.versions.length === 4 && zyDetail.versions.map(v => v.versionNumber).join(',') === '4,3,2,1', zyDetail.versions.map(v => `v${v.versionNumber}`).join(','));
const v1 = zyDetail.versions.find(v => v.versionNumber === 1);
const v2 = zyDetail.versions.find(v => v.versionNumber === 2);
const v4 = zyDetail.versions.find(v => v.versionNumber === 4);
const d1 = await api(`/api/prompts/workflows/${zy.id}/versions/${v1.id}`);
check('首版本 changeStatus=first', d1.changeStatus === 'first', d1.changeStatus);
check('v1 提示词 6 条（3 节点×2 角色）', d1.prompts.length === 6, `prompts=${d1.prompts.length}`);
check('提示词字段完整（nodeName/role/content/contentHash/model）', d1.prompts.every(p => p.nodeName && (p.role === 'system' || p.role === 'user') && typeof p.content === 'string' && p.content.length > 10 && p.contentHash && p.model), '');
const d2 = await api(`/api/prompts/workflows/${zy.id}/versions/${v2.id}`);
check('v2 changeStatus=modified（system 增约束）', d2.changeStatus === 'modified', d2.changeStatus);
const sysV2 = d2.prompts.find(p => p.role === 'system');
check('v2 system 含「严禁发现」约束', sysV2 && sysV2.content.includes('严禁发现'), sysV2?.content.slice(0, 40) + '…');
const d4 = await api(`/api/prompts/workflows/${zy.id}/versions/${v4.id}`);
check('v4 changeStatus=modified（新增焦点组D）', d4.changeStatus === 'modified', d4.changeStatus);
const nodeD = d4.prompts.find(p => p.nodeId === 'llm-tj-zyjdsc-d');
check('v4 含焦点组D 节点（模型 MODEL_B/qwen）', !!nodeD && /qwen/.test(nodeD.model), nodeD ? `${nodeD.nodeName} / ${nodeD.model}` : '未找到');
check('v4 提示词 8 条', d4.prompts.length === 8, `prompts=${d4.prompts.length}`);

// ============ D. 版本对比 ============
console.log('[D] 版本对比 diff');
const df14 = await api(`/api/prompts/workflows/${zy.id}/diff?from=${v1.id}&to=${v4.id}`);
check('diff v1→v4 总数 8', df14.summary.total === 8, `total=${df14.summary.total}`);
check('diff v1→v4：修改 6 / 新增 2', df14.summary.modified === 6 && df14.summary.added === 2, `modified=${df14.summary.modified} added=${df14.summary.added}`);
const addedD = df14.diffs.find(d => d.key === 'llm-tj-zyjdsc-d/system');
check('焦点组D system 标记 added 且带内容', addedD?.status === 'added' && (addedD.contentTo ?? '').includes('复核助手'), '');
const df12 = await api(`/api/prompts/workflows/${zy.id}/diff?from=${v1.id}&to=${v2.id}`);
const modA = df12.diffs.find(d => d.key === 'llm-tj-zyjdsc-a/system');
check('v1→v2 焦点组A system modified 且带行级 diff', modA?.status === 'modified' && Array.isArray(modA.diff) && modA.diff.some(l => l.type === 'added') && modA.diff.some(l => l.type === 'removed'), `same=${modA?.sameCount} add=${modA?.addedCount} rem=${modA?.removedCount}`);
check('行级 diff 增行内容为「严禁发现…」', (modA?.diff ?? []).some(l => l.type === 'added' && l.text.includes('严禁发现')), '');
const dfSelf = await api(`/api/prompts/workflows/${zy.id}/diff?from=${v4.id}&to=${v4.id}`);
check('同版本对比：全部 unchanged', dfSelf.summary.unchanged === dfSelf.summary.total && dfSelf.summary.modified === 0, `unchanged=${dfSelf.summary.unchanged}`);

// ============ E. 变更跟踪 ============
console.log('[E] 变更跟踪 history（zyjdsc）');
const hist = await api(`/api/prompts/workflows/${zy.id}/history`);
check('8 个「节点+角色」时间线（v4 四节点×2 角色）', hist.length === 8, `entries=${hist.length}`);
const hA = hist.find(h => h.nodeId === 'llm-tj-zyjdsc-a' && h.role === 'system');
check('焦点组A system：v1 new → v2 modified → v3 modified → v4 unchanged', hA && hA.versions.map(x => x.status).join(',') === 'new,modified,modified,unchanged', hA?.versions.map(x => `v${x.versionNumber}:${x.status}`).join(' '));
const hD = hist.find(h => h.nodeId === 'llm-tj-zyjdsc-d' && h.role === 'system');
check('焦点组D system：仅 v4 出现且 new', hD && hD.versions.length === 1 && hD.versions[0].versionNumber === 4 && hD.versions[0].status === 'new', hD?.versions.map(x => `v${x.versionNumber}:${x.status}`).join(' '));
const histScrd = await api(`/api/prompts/workflows/pw-wf-scrd/history`);
const hS = histScrd.find(h => h.role === 'system');
check('scrd system 三版本均 modified（持续改写）', hS && hS.versions.map(x => x.status).join(',') === 'new,modified,modified', hS?.versions.map(x => `v${x.versionNumber}:${x.status}`).join(' '));

// ============ F. 清空与重采 ============
console.log('[F] 清空与重采');
await api('/api/prompts/reset', { method: 'POST', body: { mode: 'workflow' } });
const afterReset = await api('/api/prompts/stats');
check('清空后 workflow 统计归零', afterReset.workflow?.workflows === 0 && afterReset.workflow?.versions === 0, `wf=${afterReset.workflow?.workflows}`);
check('chatbot 数据不受影响', afterReset.chatbot?.workflows === 3, `cb=${afterReset.chatbot?.workflows}`);
const r4 = await collectAndWait('workflow', true);
check('全量重采恢复：workflows ≥5', r4.cur.stats.workflows >= 5, `workflows=${r4.cur.stats.workflows}`);
check('重采后版本数与首次一致', r4.cur.stats.versions === r1.cur.stats.versions, `versions=${r4.cur.stats.versions}`);

console.log('\n==============================================');
console.log(`  结果: ${pass} 通过 / ${fail} 失败`);
console.log('==============================================');
if (fail > 0) process.exit(1);
