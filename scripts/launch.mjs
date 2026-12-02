#!/usr/bin/env node
// 跨平台启动器：Windows / macOS / Linux 共用（避免 bash 脚本在 Windows 不可用）
// 用法：node scripts/launch.mjs [--port 4780] [--data ./data]
// 环境变量：PORT、DATA_DIR（命令行参数优先）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = { port: null, data: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') out.port = argv[++i];
    else if (a === '--data' || a === '-d') out.data = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/launch.mjs [--port 4780] [--data ./data]');
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const major = Number(process.versions.node.split('.')[0]);
const minor = Number(process.versions.node.split('.')[1]);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`[启动失败] 需要 Node.js >= 22.5（当前 ${process.versions.node}）。请升级 Node 后重试。`);
  process.exit(1);
}

const entry = path.join(ROOT, 'dist', 'server', 'src', 'index.js');
if (!fs.existsSync(entry)) {
  console.error('[启动失败] 未找到构建产物 dist/server/src/index.js。');
  console.error('           源码运行请先执行：npm install && npm run build');
  process.exit(1);
}

const port = String(args.port ?? process.env.PORT ?? '4780');
const dataDir = path.resolve(args.data ?? process.env.DATA_DIR ?? path.join(ROOT, 'data'));
for (const d of [dataDir, path.join(ROOT, 'backups'), path.join(ROOT, 'logs')]) {
  fs.mkdirSync(d, { recursive: true });
}

console.log(`[启动] FDE 控制台  Node ${process.versions.node}  ${process.platform}/${process.arch}`);
console.log(`[启动] 访问地址  http://127.0.0.1:${port}/`);
console.log(`[启动] 数据目录  ${dataDir}（含 wmc.db 与 .wmc.key，务必成对备份）`);
console.log('[启动] 停止服务  Ctrl+C');
console.log('');

const child = spawn(process.execPath, [entry], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, PORT: port, DATA_DIR: dataDir },
});

const stop = (sig) => {
  if (!child.killed) child.kill(sig);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
