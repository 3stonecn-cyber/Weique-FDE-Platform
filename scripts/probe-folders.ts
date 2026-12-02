// 探测脚本：连真实 AgentFlow 2.0（1881）实测文件夹接口（token 仅输出前缀，正文脱敏）
// 用法: npx tsx scripts/probe-folders.ts
// 结论（2026-11-21 实测）：GET /api/folders/tree 无参返回全部文件夹；
// category 查询参数为数字枚举 1=workflow 2=chatbot 3=subagent（传字符串会返回业务码 999）。
import * as path from 'node:path';
import { initCrypto } from '../server/src/crypto';
import { initDb } from '../server/src/db';
import { login, requestWithAuth } from '../server/src/auth';

// 与 server 入口一致：先 initCrypto 再 initDb（密码解密需要密钥）
const dataDir = path.join(process.cwd(), 'data');
initCrypto(dataDir);
initDb(dataDir);

async function main() {
  const s = (await import('../server/src/db')).getSettings();
  const cfg = s.sys20;
  console.log('2.0 地址:', cfg.url, '账号:', cfg.username, '密码已配置:', !!cfg.password);
  if (!cfg.url || !cfg.username || !cfg.password) {
    console.log('未配置 2.0 地址/账号/密码，无法探测');
    process.exit(1);
  }
  try {
    const token = await login('v20');
    console.log('登录成功, token 前缀:', String(token).slice(0, 8), '…（不输出完整 token）');
  } catch (e: any) {
    console.log('登录失败:', e?.message);
    process.exit(1);
  }
  const candidates: Array<[string, string]> = [
    ['GET', '/api/folders/tree'],
    ['GET', '/api/folders/tree?category=1'],
    ['GET', '/api/folders/tree?category=2'],
    ['GET', '/api/folders/tree?category=3'],
  ];
  for (const [method, path] of candidates) {
    try {
      const r = await requestWithAuth('v20', path, { method: method as any });
      const bodyText = JSON.stringify(r.body).slice(0, 500);
      console.log(`\n== ${method} ${path} ==`);
      console.log('httpStatus:', r.httpStatus, 'bizCode:', r.bizCode, 'ok:', r.ok);
      console.log('body(截断):', bodyText);
    } catch (e: any) {
      console.log(`\n== ${method} ${path} == 异常:`, e?.message);
    }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
