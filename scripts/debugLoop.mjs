// 调试：真实环境复现循环节点 loopApi 信息缺失问题
// 用法: node scripts/debugLoop.mjs captcha checkKey
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const root = decodeURIComponent(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const { initCrypto } = require(path.join(root, 'dist/server/src/crypto.js'));
const { initDb, getSettings } = require(path.join(root, 'dist/server/src/db.js'));
const { login } = require(path.join(root, 'dist/server/src/auth.js'));
const { DepPlanner } = require(path.join(root, 'dist/server/src/deps/planner.js'));
const { convertFlow } = require(path.join(root, 'dist/server/src/converter/engine.js'));
const { buildLoopBody } = require(path.join(root, 'dist/server/src/converter/loopSplitter.js'));
initCrypto(path.join(root, 'data'));
initDb(path.join(root, 'data'));

const captcha = process.argv[2];
const checkKey = process.argv[3] ?? '';
if (!captcha) { console.log('用法: node scripts/debugLoop.mjs captcha checkKey'); process.exit(1); }

const s = getSettings();
console.log('== 1.0 登录（验证码）');
const t10 = await login('v10', { captcha, checkKey });
console.log('1.0 token 长度', t10.length);
console.log('== 2.0 登录');
const t20 = await login('v20');
console.log('2.0 token 长度', t20.length);

const flow = JSON.parse(fs.readFileSync('/Users/iping/Downloads/flowData 1.0.json', 'utf8'));
const loopNodes = flow.nodes.filter(n => n.type === 'ApiNode' && n.properties?.option?.loop === true);
console.log('循环节点数:', loopNodes.length, loopNodes.map(n => n.id));

const planner = new DepPlanner();

// 手动先规划第一个循环节点的 API，看 planApi 返回值
const first = loopNodes[0];
const apiPlan = await planner.plan('api', first);
console.log('== 直接 planApi(循环节点1) 结果 ==');
console.log(JSON.stringify({ kind: apiPlan.kind, key: apiPlan.key, name: apiPlan.name, status: apiPlan.status,
  reuseId: apiPlan.reuseId, matchedFrom: apiPlan.matchedFrom, matchedV20Name: apiPlan.matchedV20Name,
  apiCandidatesLen: apiPlan.apiCandidates?.length, missingFields: apiPlan.missingFields }, null, 1));

// 再走 planLoopBody（与 engine 相同的调用路径）
const info = buildLoopBody(first);
const loopPlan = await planner.plan('loopbody', first, { loopBody: info });
console.log('== planLoopBody(循环节点1) 结果 ==');
console.log(JSON.stringify({ kind: loopPlan.kind, key: loopPlan.key, status: loopPlan.status, loopApi: loopPlan.loopApi }, null, 1));

// 完整 convertFlow（模拟 prepare）
const plans = [];
const result = await convertFlow(flow, async (kind, node, extra) => {
  const p = await planner.plan(kind, node, extra);
  plans.push(p);
  if (kind === 'loopbody') console.log('[planDep loopbody]', node.id, 'loopApi=', JSON.stringify(p.loopApi).slice(0, 120));
  return p;
}, { name: 'JC_08_22_TEST' });

console.log('== convertFlow 映射中循环节点 api 字段 ==');
for (const m of result.mappings.filter(x => x.sourceType === 'loop')) {
  console.log(m.sourceNodeId, m.sourceTitle, '->', JSON.stringify(m.api));
}
console.log('== plansByKey 中 api 相关键 ==');
for (const [k, v] of planner.plansByKey) {
  if (k.startsWith('api')) console.log(k, '=>', JSON.stringify({ reuseId: v.reuseId, matchedFrom: v.matchedFrom, matchedV20Name: v.matchedV20Name, cands: v.apiCandidates?.length, status: v.status }));
}
