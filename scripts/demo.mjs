// 开发自测脚本：内置仿真（WMC_MOCK=1）下完整走一遍产品闭环（无需真实环境）
// 用法：WMC_MOCK=1 npm start，然后 node scripts/demo.mjs [baseUrl]
// 注意：正式环境带 WMC_MOCK=1 启动会使用模拟数据，仅限本机开发/验收测试。
// 覆盖：连通性测试 → Excel 模板导出/导入 → 模型匹配 → 迁移(准备/Dry-Run/执行/读回校验) → 批量 → 对比测试 → 判定 → 报表导出 → DSL 模式迁移（上传 1.0 导出 JSON）
import ExcelJS from 'exceljs';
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

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(migrationApi, okStatuses, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const d = await api(migrationApi);
    if (okStatuses.includes(d.status)) return d;
    if (d.status === 'failed') throw new Error(`迁移失败: ${d.error}`);
    await sleep(300);
  }
  throw new Error('等待超时');
}

async function waitUntil(predApi, predicate, timeoutMs = 20000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await api(predApi);
    if (predicate(last)) return last;
    await sleep(300);
  }
  throw new Error(`等待超时（最后状态: ${last?.status ?? '?'}）`);
}

console.log('==============================================');
console.log('  工作流迁移控制台 —— 开发仿真环境 E2E 自测');
console.log(`  目标: ${BASE}`);
console.log('==============================================\n');

// 0. 健康检查 + 重置
console.log('[1/9] 健康检查与重置');
const health = await api('/api/health');
check('服务健康', health.ok === true);
try {
  await api('/api/mock/reset', { method: 'POST' });
} catch {
  console.error('\n当前服务未启用开发仿真。请用 WMC_MOCK=1 启动服务后重试：\n  WMC_MOCK=1 npm start\n');
  process.exit(1);
}

// 1. 连通性测试（1.0 拿 result.token，2.0 拿 data.token；Mock 模式 1.0 无需验证码）
console.log('\n[2/9] 双系统连通性与登录测试');
const t10 = await api('/api/test/connect', { method: 'POST', body: { system: 'v10' } });
check('1.0 登录（result.token）', t10.ok, `${t10.durationMs}ms`);
const t20 = await api('/api/test/connect', { method: 'POST', body: { system: 'v20' } });
check('2.0 登录（data.token）', t20.ok, `${t20.durationMs}ms`);
const cap = await api('/api/test/captcha');
check('1.0 验证码接口（data:image）', cap.system === 'v10' && typeof cap.image === 'string' && cap.image.startsWith('data:image') && !!cap.checkKey, `checkKey=${cap.checkKey}`);
const settings = await api('/api/settings');
check('密码不落明文（掩码）', settings.sys10.password.includes('•'), 'GET /api/settings 返回掩码');

// 2. Excel 模板导出 + 上传导入（含错误行 → 错误报告）
console.log('\n[3/9] Excel 模板导出与导入');
const tpl = await fetch(BASE + '/api/export/template');
const tplBuf = Buffer.from(await tpl.arrayBuffer());
check('模板导出', tpl.status === 200 && tplBuf.byteLength > 5000);
fs.writeFileSync(path.join(OUT, '流程清单模板.xlsx'), tplBuf);

// 构造上传文件：2 条合法 + 1 条非法（源流程 id 缺失）+ 1 条重复源 id（警告）
const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('流程清单');
ws.addRow(['源编码', '源名称', '源流程 id', '目标编码', '目标名称', '目标文件夹', '权限', '描述']);
ws.addRow(['JC_08_22', '材料OCR流程', '4b3db89e41616ec706cde67e5968adff', 'JC_08_22', '材料OCR流程', 'folder-1', '共享', '材料OCR与结构化（演示导入）']);
ws.addRow(['JC_08_23', '案件信息查询', 'case-info-demo-001', 'JC_08_23', '', '', '0', '']);
ws.addRow(['JC_08_24', '缺id行', '', '', '', '', '0', '这条应失败：源流程 id 必填']);
ws.addRow(['JC_08_22', '重复源id行', '4b3db89e41616ec706cde67e5968adff', '', '', '', '1', '这条应警告：重复源 id']);
ws.addRow(['JC_08_25', '非法权限', 'x-flow-99', '', '', '', '公开', '这条应失败：权限枚举非法']);
const upBuf = await wb.xlsx.writeBuffer();
const fd = new FormData();
fd.append('file', new Blob([upBuf]), '清单.xlsx');
const importRes = await fetch(BASE + '/api/import/preview', { method: 'POST', body: fd });
const preview = (await importRes.json()).data;
check('导入解析（headerOk）', preview.headerOk === true, `共 ${preview.total} 行`);
const st = (s) => preview.rows.filter(r => r.status === s).length;
check('逐行校验统计', st('通过') >= 1 && st('警告') === 1 && st('失败') === 2, `通过${st('通过')} 警告${st('警告')} 失败${st('失败')}`);
const commit = await api('/api/import/commit', { method: 'POST', body: { sessionId: preview.sessionId, rowNos: preview.rows.filter(r => r.status === '通过' || r.status === '警告').map(r => r.rowNo) } });
check('部分成功导入（非法行不阻断）', commit.imported >= 2 && commit.failed === 2, `导入${commit.imported} 失败${commit.failed} 跳过${commit.skipped}`);
const errRep = await fetch(`${BASE}/api/export/import-errors/${preview.sessionId}?fmt=xlsx`);
check('错误报告导出', errRep.status === 200);
fs.writeFileSync(path.join(OUT, '导入错误报告.xlsx'), Buffer.from(await errRep.arrayBuffer()));

const flows = await api('/api/flows');
check('清单入库', flows.length >= 2, `共 ${flows.length} 条`);
const f1 = flows.find(f => f.sourceCode === 'JC_08_22');
const f2 = flows.find(f => f.sourceCode === 'JC_08_23');

// 4. 模型匹配：系统配置里把 1.0 模型映射到 2.0 LLM，迁移时自动替换
console.log('\n[4/9] 模型匹配（1.0 → 2.0 模型自动替换）');
const cand = await api('/api/llm/candidates');
check('模型候选：1.0 模型列表（13 条真实结构）', cand.v10.length >= 13 && cand.v10.some(m => m.code === 'deepseek-chat') && cand.v10.some(m => m.code === 'Qwen3-32B'), `共 ${cand.v10.length} 个（含 Qwen3-32B / deepseek-chat）`);
check('模型候选：2.0 LLM 配置列表', cand.v20.some(l => l.id === 'llm-deepseek'), `共 ${cand.v20.length} 个（含固定 id llm-deepseek）`);
await api('/api/settings', {
  method: 'PUT',
  body: {
    ...settings,
    llmMap: [{ v10Code: 'deepseek-chat', v10Name: 'DeepSeek-V3', v20Id: 'llm-deepseek', v20Name: 'DeepSeek-V3' }],
  },
});
const s2 = await api('/api/settings');
check('模型匹配配置持久化', s2.llmMap.length === 1 && s2.llmMap[0].v20Id === 'llm-deepseek', JSON.stringify(s2.llmMap));

// 5. 迁移：准备 → Dry-Run → 执行 → 读回校验
console.log('\n[5/9] 单流程迁移（JC_08_22）');
const prep = await api('/api/migrate/prepare', { method: 'POST', body: { flowId: f1.id } });
check('读取与转换（mapped）', prep.migration.status === 'mapped', `节点映射 ${prep.mappings.length} 项，API ${JSON.stringify(prep.apiMappingSummary)}`);
check('循环拆分', prep.mappings.some(m => m.targetType === 'loop'), 'ApiNode(loop)→loop 节点');
check('脚本接线（main 解构）', prep.dsl.nodes.some(n => n.id === 'script-9DK9K9' && String(n.data.script).includes('function main({fileId, ocrText})')));
const lm = prep.mappings.find(m => m.sourceType === 'ModelNode');
const lmInfo = lm?.llm ? JSON.parse(lm.llm) : null;
check('LLM 节点映射预览（模型匹配复用）', lm?.apiStatus === 'mapped' && lmInfo?.reuseId === 'llm-deepseek' && lmInfo?.matchedFrom === 'llmMap', JSON.stringify(lmInfo));
check('LLM 候选列表（供预览改选/覆盖）', Array.isArray(lmInfo?.candidates) && lmInfo.candidates.length >= 1, `${lmInfo?.candidates?.length} 个 2.0 候选`);

await api('/api/migrate/run', { method: 'POST', body: { flowIds: [f1.id], dryRun: true } });
let m = await waitUntil(`/api/migrate/by-flow/${f1.id}`, d => d.lastDryRun === 1, 15000);
check('Dry-Run 零副作用', m.targetWorkflowId == null, '未创建 2.0 工作流');

await api('/api/migrate/run', { method: 'POST', body: { flowIds: [f1.id] } });
m = await waitUntil(`/api/migrate/by-flow/${f1.id}`, d => d.status === 'published' && d.verifySummary, 30000);
check('执行写入发布', m.status === 'published', `workflowId=${m.targetWorkflowId} version=${m.versionNumber}`);
const verify = JSON.parse(m.verifySummary);
check('读回校验通过', verify.ok === true, `节点 ${verify.target.nodeCount}/${verify.source.nodeCount}，边 ${verify.target.edgeCount}/${verify.source.edgeCount}，残留变量 ${verify.residual.length}`);
const stageLogs = m.logs.map(l => l.stage);
check('阶段化日志覆盖', ['read_source', 'extract_deps', 'create_deps', 'create_workflow', 'save_draft', 'publish', 'verify'].every(s => stageLogs.includes(s)));
check('描述写入 2.0（Excel 描述栏）', m.logs.some(l => l.message.includes('描述=材料OCR与结构化（演示导入）')), '建流时 description 取清单「描述」列');
const llmDeps = (await api('/api/deps')).filter(d => d.kind === 'llm');
check('LLM 按模型匹配替换（复用不新建）', llmDeps.some(d => d.status === 'reused' && d.targetId === 'llm-deepseek'), llmDeps.map(d => `${d.name}→${d.targetId}(${d.status})`).join(' / '));
const dslSaved = typeof m.dsl === 'string' ? JSON.parse(m.dsl) : m.dsl;
const llmNode = (dslSaved?.nodes ?? []).find(n => n.type === 'llm');
check('DSL 回填匹配的 2.0 模型 id', llmNode?.data?.model === 'llm-deepseek', `llm 节点 model=${llmNode?.data?.model}`);

// 幂等：再次执行应跳过
await api('/api/migrate/run', { method: 'POST', body: { flowIds: [f1.id] } });
await sleep(800);
const m2 = await api(`/api/migrate/by-flow/${f1.id}`);
check('幂等（已发布跳过）', m2.status === 'published' && m2.targetWorkflowId === m.targetWorkflowId);

// 6. 批量执行（第二条流程）
console.log('\n[6/9] 批量迁移（JC_08_23，跨流程依赖去重）');
await api('/api/migrate/run', { method: 'POST', body: { flowIds: [f2.id], batch: true } });
const mb = await waitFor(`/api/migrate/by-flow/${f2.id}`, ['published'], 30000);
check('批量流程发布', mb.status === 'published', `workflowId=${mb.targetWorkflowId}`);
check('描述留空回退 Deepseek建立', mb.logs.some(l => l.message.includes('描述=Deepseek建立')), '清单「描述」为空时沿用原手工作业约定');
check('LLM 相似度自动匹配（直接复用 2.0 已有配置）', mb.logs.some(l => l.message.includes('自动匹配')), '批量流程 qwen-turbo 自动匹配 2.0 已有配置');
const llmDeps2 = (await api('/api/deps')).filter(d => d.kind === 'llm');
check('自动匹配 LLM 复用登记（不新建）', llmDeps2.some(d => d.targetId === 'llm-qwen' && d.status === 'reused'), llmDeps2.map(d => `${d.name}→${d.targetId}(${d.status})`).join(' / '));
const deps = await api('/api/deps');
const apiDeps = deps.filter(d => d.kind === 'api');
const apiKeys = new Set(apiDeps.map(d => d.key));
check('API 跨流程复用（method+url 去重）', apiKeys.size === apiDeps.length, `共 ${apiDeps.length} 个 API 依赖登记，去重键无重复`);
check('服务地址按 host 匹配（不共用同一地址）', new Set(apiDeps.map(d => d.key.split('|')[2] ?? '')).size >= 1);

// 7. 对比测试
console.log('\n[7/9] 对比测试（新旧系统同输入）');
const inputs = { fileId: 'F001', caseNo: 'C2026-001', fileIds: ['F001', 'F002'] };
const cmp = await api('/api/compare/run', { method: 'POST', body: { flowId: f1.id, inputs } });
check('双系统运行', cmp.r10.httpStatus === 200 && cmp.r20.httpStatus === 200, `1.0 ${cmp.r10.durationMs}ms / 2.0 ${cmp.r20.durationMs}ms`);
check('结构化 diff', Array.isArray(cmp.diff), `${cmp.diff.length} 项差异`);
check('token 用量提取', cmp.r10.tokenUsage?.totalTokens === 608, JSON.stringify(cmp.r10.tokenUsage));
await api('/api/compare/verdict', { method: 'POST', body: { recordId: cmp.recordId, verdict: '预期差异', note: 'summary 文案 1.0/2.0 不同，属预期' } });
const records = await api('/api/compare/records');
check('记录留存与判定', records[0]?.verdict === '预期差异', `共 ${records.length} 条记录`);
const batchCmp = await api('/api/compare/batch', { method: 'POST', body: { flowIds: [f1.id, f2.id], inputs } });
check('批量对比与一致率', batchCmp.consistency.total === 2, JSON.stringify(batchCmp.consistency));

// 8. 报表导出（六类 × 3 格式抽查 + 全量）
console.log('\n[8/9] 报表导出');
for (const kind of ['flows', 'results', 'placeholders', 'to-fill', 'residual', 'compare']) {
  const r = await fetch(`${BASE}/api/export/${kind}?fmt=xlsx`);
  const buf = Buffer.from(await r.arrayBuffer());
  check(`导出 ${kind}.xlsx`, r.status === 200 && buf.byteLength > 3000);
  fs.writeFileSync(path.join(OUT, `${kind}.xlsx`), buf);
}
const csv = await fetch(`${BASE}/api/export/results?fmt=csv`);
const csvBuf = Buffer.from(await csv.arrayBuffer());
check('CSV 导出（BOM）', csvBuf[0] === 0xef && csvBuf[1] === 0xbb && csvBuf[2] === 0xbf, 'UTF-8 BOM 字节头 EF BB BF');
const md = await fetch(`${BASE}/api/export/results?fmt=md`);
check('Markdown 导出', (await md.text()).includes('# 迁移结果总表'));

// 9. DSL 模式全链路（上传 1.0「导出JSON」文件读源，免 1.0 token/验证码）
console.log('\n[9/9] DSL 模式迁移（上传 1.0 导出 JSON，免 1.0 连接）');
const f3 = await api('/api/flows', { method: 'POST', body: { sourceCode: 'JC_08_26', sourceName: 'DSL 演示流程', sourceId: 'demo-dsl-001', targetCode: 'JC_08_26_DEMO', targetName: 'DSL 模式演示', remark: '迁移系统测试建立用' } });
check('DSL 模式流程创建', typeof f3.id === 'number', `flowId=${f3.id}`);
const sample = await fetch(`${BASE}/api/mock/sample-flow`);
const sj = await sample.text();
const fd2 = new FormData();
fd2.append('file', new Blob([sj], { type: 'application/json' }), 'flowData 1.0.json');
const up = await fetch(`${BASE}/api/flows/${f3.id}/source-json`, { method: 'POST', body: fd2 });
const upData = (await up.json()).data;
check('上传解析并自动切换 DSL 模式', upData.uploaded === true && upData.parsedSummary.nodeCount === 11, `${upData.parsedSummary.nodeCount} 节点 ${upData.parsedSummary.edgeCount} 边`);
// 迁移前可随时切换读源模式：切回原有模式会清空上传 JSON，重新上传即恢复 DSL 模式
await api(`/api/flows/${f3.id}/source-mode`, { method: 'PUT', body: { mode: 'v10' } });
const f3a = (await api('/api/flows')).find(f => f.id === f3.id);
check('切回原有模式清空上传 JSON', f3a.sourceMode === 'v10' && f3a.sourceJson === null, `sourceMode=${f3a.sourceMode}`);
const up2 = await fetch(`${BASE}/api/flows/${f3.id}/source-json`, { method: 'POST', body: fd2 });
check('重新上传恢复 DSL 模式', (await up2.json()).data.uploaded === true);
const prep3 = await api('/api/migrate/prepare', { method: 'POST', body: { flowId: f3.id } });
check('DSL 模式 prepare（免 1.0 登录）', prep3.migration.status === 'mapped', `节点映射 ${prep3.mappings.length} 项`);
await api('/api/migrate/run', { method: 'POST', body: { flowIds: [f3.id] } });
const m3 = await waitUntil(`/api/migrate/by-flow/${f3.id}`, d => d.status === 'published' && d.verifySummary, 30000);
check('DSL 模式迁移发布', m3.status === 'published', `workflowId=${m3.targetWorkflowId}`);
const verify3 = JSON.parse(m3.verifySummary);
check('DSL 模式读回校验（节点一致，边含变量引用数据边）', verify3.target.nodeCount === 11 && verify3.target.edgeCount >= 13, `节点 ${verify3.target.nodeCount}/11，边 ${verify3.target.edgeCount}/${verify3.source.edgeCount}，残留变量 ${verify3.residual.length}`);

console.log('\n==============================================');
console.log(`  演示结束：通过 ${pass} 项，失败 ${fail} 项`);
console.log(`  导出文件目录: ${OUT}`);
console.log('==============================================');
process.exit(fail ? 1 : 0);
