// 构建后把 skills/ 同步到 dist/skills，保证"只分发 dist"的部署也能加载 Skill
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'skills');
const dst = join(root, 'dist', 'skills');
if (!existsSync(src)) {
  console.warn('[copy-skills] skills/ 不存在，跳过');
  process.exit(0);
}
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
console.log(`[copy-skills] 已同步 → ${dst}`);
