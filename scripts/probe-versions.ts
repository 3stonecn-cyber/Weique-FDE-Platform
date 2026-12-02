// 探测脚本：连真实 AgentFlow 2.0（1881）实测「提示词版本」所需接口
// 用法: npx tsx scripts/probe-versions.ts [workflowId]
// 目标：确认 GET /api/workflows 列表形状、GET /api/workflows/{id}/versions 版本列表形状、
//       GET /api/workflows/{id}/versions/{versionId} 版本详情形状（dslContent 内 llm 节点 messages）。
// 脱敏：只输出字段名/长度/短预览，不输出完整提示词正文。
import * as path from 'node:path';
import { initCrypto } from '../server/src/crypto';
import { initDb } from '../server/src/db';
import { login, requestWithAuth } from '../server/src/auth';

const dataDir = path.join(process.cwd(), 'data');
initCrypto(dataDir);
initDb(dataDir);

const trunc = (s: unknown, n = 220) => {
  const t = typeof s === 'string' ? s : JSON.stringify(s);
  return t && t.length > n ? t.slice(0, n) + `…[len ${t.length}]` : t;
};

async function main() {
  const s = (await import('../server/src/db')).getSettings();
  const cfg = s.sys20;
  console.log('2.0 地址:', cfg.url, '账号:', cfg.username, '密码已配置:', !!cfg.password);
  if (!cfg.url || !cfg.username || !cfg.password) { console.log('未配置 2.0，无法探测'); process.exit(1); }
  try {
    const token = await login('v20');
    console.log('登录成功, token 前缀:', String(token).slice(0, 8), '…');
  } catch (e: any) { console.log('登录失败:', e?.message); process.exit(1); }

  // 1) 列表：workflow 分类
  const l1 = await requestWithAuth('v20', '/api/workflows?pageNum=1&pageSize=3&category=1', { method: 'GET' });
  console.log('\n== GET /api/workflows?pageNum=1&pageSize=3&category=1 ==');
  console.log('httpStatus:', l1.httpStatus, 'bizCode:', l1.bizCode, 'ok:', l1.ok);
  const listData: any = l1.ok ? (l1.body as any)?.data : null;
  if (listData) {
    console.log('data keys:', Object.keys(listData));
    console.log('total:', listData.total, 'pages:', listData.pages, 'records:', listData.records?.length);
    const rec = listData.records?.[0];
    if (rec) {
      console.log('记录1 keys:', Object.keys(rec));
      for (const [k, v] of Object.entries(rec)) console.log(`  ${k}: ${trunc(v, 120)}`);
    }
  } else console.log('body(截断):', trunc(l1.body, 400));

  // 2) 列表：chatbot 分类
  const l2 = await requestWithAuth('v20', '/api/workflows?pageNum=1&pageSize=2&category=2', { method: 'GET' });
  console.log('\n== GET /api/workflows?category=2 ==');
  console.log('httpStatus:', l2.httpStatus, 'bizCode:', l2.bizCode, 'ok:', l2.ok, 'total:', l2.ok ? (l2.body as any)?.data?.total : '—');

  // 取一个 workflow id（优先命令行参数，其次用户示例，其次列表第一条）
  const argId = process.argv[2];
  const sampleId: string = argId || (listData?.records?.[0] as any)?.id;
  if (!sampleId) { console.log('无可用 workflow id，结束'); process.exit(0); }
  console.log('\n使用 workflow id:', sampleId);

  // 3) 详情
  const d = await requestWithAuth('v20', `/api/workflows/${sampleId}`, { method: 'GET' });
  console.log('\n== GET /api/workflows/{id} ==');
  console.log('httpStatus:', d.httpStatus, 'bizCode:', d.bizCode, 'ok:', d.ok);
  if (d.ok) {
    const dd: any = (d.body as any)?.data;
    console.log('data keys:', dd ? Object.keys(dd) : '(null)');
    if (dd) for (const k of ['id', 'name', 'workflowCode', 'category', 'folderId', 'versionNumber', 'publishedVersion', 'updatedAt', 'dslContent']) {
      if (k in dd) console.log(`  ${k}: ${trunc(dd[k], 150)}`);
    }
  }

  // 4) 版本列表
  const v = await requestWithAuth('v20', `/api/workflows/${sampleId}/versions?pageNum=1&pageSize=5`, { method: 'GET' });
  console.log('\n== GET /api/workflows/{id}/versions?pageNum=1&pageSize=5 ==');
  console.log('httpStatus:', v.httpStatus, 'bizCode:', v.bizCode, 'ok:', v.ok);
  const vdata: any = v.ok ? (v.body as any)?.data : null;
  if (vdata) {
    console.log('data keys:', Object.keys(vdata), 'total:', vdata.total, 'pages:', vdata.pages);
    const vrec = vdata.records?.[0];
    if (vrec) {
      console.log('版本记录1 keys:', Object.keys(vrec));
      for (const [k, val] of Object.entries(vrec)) console.log(`  ${k}: ${trunc(val, 140)}`);
    }
    // 5) 版本详情
    const vid = vdata.records?.[0]?.id;
    if (vid) {
      const vd = await requestWithAuth('v20', `/api/workflows/${sampleId}/versions/${vid}`, { method: 'GET' });
      console.log('\n== GET /api/workflows/{id}/versions/{versionId} ==');
      console.log('httpStatus:', vd.httpStatus, 'bizCode:', vd.bizCode, 'ok:', vd.ok);
      const vdd: any = vd.ok ? (vd.body as any)?.data : null;
      if (vdd) {
        console.log('版本详情 keys:', Object.keys(vdd));
        for (const [k, val] of Object.entries(vdd)) {
          if (k === 'dslContent') {
            const txt = String(val);
            console.log(`  dslContent: len=${txt.length}, head=${txt.slice(0, 200)}`);
            try {
              const dsl = JSON.parse(txt);
              const nodes: any[] = dsl?.nodes ?? [];
              console.log('  dsl.nodes:', nodes.length, '类型分布:', JSON.stringify(nodes.reduce((m: any, n: any) => (m[n.type] = (m[n.type] || 0) + 1, m), {})));
              const llm = nodes.filter((n: any) => n.type === 'llm');
              for (const n of llm) {
                const msgs: any[] = n?.data?.messages ?? [];
                console.log(`  llm 节点 ${n.id} | ${n.name}: model=${trunc(n?.data?.model, 30)}, messages=${msgs.length}`);
                for (const m of msgs) console.log(`    role=${m?.role}, content len=${String(m?.content ?? '').length}, head=${trunc(m?.content, 90)}`);
              }
            } catch { console.log('  dslContent 非 JSON'); }
          } else {
            console.log(`  ${k}: ${trunc(val, 120)}`);
          }
        }
      } else console.log('body(截断):', trunc(vd.body, 300));
    }
  } else console.log('body(截断):', trunc(v.body, 400));
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
