// 重置本地演示数据：删除 data/wmc.db（下次启动自动重建空库）
// 用法：npm run demo:reset
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.DATA_DIR || path.resolve('data');
const file = path.join(dataDir, 'wmc.db');
fs.rmSync(file, { force: true });
console.log(`[demo:reset] 已删除 ${file}`);
