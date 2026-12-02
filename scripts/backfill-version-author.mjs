// 批量回填 pw_versions.created_by_name（直接调 2.0 版本列表接口，不重拉 DSL）
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const ROOT = process.cwd();
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
const BASE = (process.env.P20_URL || 'http://192.168.1.117:1881').replace(/\/+$/, '');
const USER = process.env.P20_USER || 'admin';
const PASS = process.env.P20_PASS || 'admin123';

const db = new DatabaseSync(join(DATA, 'wmc.db'));

// 1) 登录
const lr = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
const lj = await lr.json();
const token = lj?.data?.token;
if (!token) { console.error('登录失败:', JSON.stringify(lj).slice(0, 200)); process.exit(1); }
console.log('[backfill] 已登录', USER);

// 2) 找出缺作者的 workflow
const wfs = db.prepare(`
  SELECT DISTINCT workflow_id FROM pw_versions
  WHERE created_by_name IS NULL OR created_by_name = ''
`).all().map(r => r.workflow_id);
console.log('[backfill] 待处理工作流:', wfs.length);

const upd = db.prepare("UPDATE pw_versions SET created_by_name = ? WHERE id = ? AND (created_by_name IS NULL OR created_by_name = '')");
const listIds = db.prepare("SELECT id FROM pw_versions WHERE workflow_id = ?");
let filled = 0, failed = 0, orphan = 0;

for (let i = 0; i < wfs.length; i++) {
  const wfId = wfs[i];
  try {
    const r = await fetch(`${BASE}/api/workflows/${wfId}/versions?pageNum=1&pageSize=200`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) { failed++; continue; }
    const j = await r.json();
    const rows = j?.data?.records ?? [];
    for (const v of rows) {
      const name = String(v?.createdByName ?? '').trim();
      if (!name || !v?.id) continue;
      const res = upd.run(name, String(v.id));
      if (Number(res.changes ?? 0) > 0) filled++;
    }
    // 平台已不存在的历史版本（旧 DSL 遗留）→ 标记为「历史遗留」，避免一直显示空作者
    if (rows.length) {
      const alive = new Set(rows.map(v => String(v.id)));
      for (const row of listIds.all(wfId)) {
        if (alive.has(String(row.id))) continue;
        const r2 = db.prepare("UPDATE pw_versions SET created_by_name='历史遗留' WHERE id=? AND (created_by_name IS NULL OR created_by_name='')").run(String(row.id));
        if (Number(r2.changes ?? 0) > 0) orphan++;
      }
    }
  } catch { failed++; }
  if ((i + 1) % 20 === 0) console.log(`[backfill] 进度 ${i + 1}/${wfs.length}  已补 ${filled}`);
}
const stat = db.prepare("SELECT COUNT(*) t, SUM(CASE WHEN created_by_name<>'' THEN 1 ELSE 0 END) w FROM pw_versions").get();
console.log(`[backfill] 完成：补作者 ${filled} 条，标记历史遗留 ${orphan} 条，失败 ${failed} 个工作流`);
console.log(`[backfill] 覆盖率：${stat.w}/${stat.t}`);
db.close();
