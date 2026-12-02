#!/usr/bin/env node
// 跨平台部署包构建：生成 Windows / macOS / Linux 通用的免安装包（含生产依赖，离线可用）
// 用法：node scripts/package-release.mjs [--no-build] [--keep-stage]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const noBuild = argv.includes('--no-build');
const keepStage = argv.includes('--keep-stage');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const stageName = `weique-fde-${version}`;
const outRoot = path.join(ROOT, 'release');
const stage = path.join(outRoot, stageName);

const log = (m) => console.log(`[package] ${m}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

if (!noBuild) {
  log('构建前端与服务端 …');
  run('npm', ['run', 'build'], { cwd: ROOT });
}

log(`准备目录 release/${stageName}`);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

const copy = (rel) => {
  const from = path.join(ROOT, rel);
  if (!fs.existsSync(from)) { log(`跳过（不存在）: ${rel}`); return; }
  fs.cpSync(from, path.join(stage, rel), { recursive: true });
  log(`复制 ${rel}`);
};
for (const rel of ['dist', 'skills', 'package.json', 'package-lock.json', 'README.md']) copy(rel);
// 部署包不带测试产物（dist/server/tests 是 tsc 把测试一起编译的副产物）
fs.rmSync(path.join(stage, 'dist/server/tests'), { recursive: true, force: true });
for (const rel of ['docs/部署包使用说明.md', 'docs/部署与首次配置.md', 'docs/操作手册.md']) copy(rel);

// 运行期目录（数据/备份/日志），首次启动会自动写入
for (const d of ['data', 'backups', 'logs']) {
  fs.mkdirSync(path.join(stage, d), { recursive: true });
  fs.writeFileSync(path.join(stage, d, '.gitkeep'), '');
}
// 启动器
fs.mkdirSync(path.join(stage, 'scripts'), { recursive: true });
for (const f of ['launch.mjs', 'reset-demo.mjs']) {
  const src = path.join(ROOT, 'scripts', f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stage, 'scripts', f));
}

// 三个平台的启动脚本
const sh = `#!/bin/sh
# Linux / macOS 启动脚本（macOS 可双击 start.command）
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 Node.js，请先安装 Node.js 22.5 或更高版本：https://nodejs.org/"
  exit 1
fi
exec node scripts/launch.mjs "$@"
`;
const cmd = `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js，请先安装 Node.js 22.5 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)
node scripts\\launch.mjs %*
if errorlevel 1 pause
`;
fs.writeFileSync(path.join(stage, 'start.sh'), sh, { mode: 0o755 });
fs.writeFileSync(path.join(stage, 'start.command'), sh, { mode: 0o755 });
fs.writeFileSync(path.join(stage, 'start.cmd'), cmd.replace(/\n/g, '\r\n'));

// 离线生产依赖
log('安装生产依赖（npm ci --omit=dev）…');
run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: stage });

// 校验
const required = ['dist/server/src/index.js', 'dist/client/index.html', 'node_modules/express/package.json', 'scripts/launch.mjs'];
for (const r of required) {
  if (!fs.existsSync(path.join(stage, r))) { console.error(`[package] 打包失败：缺少 ${r}`); process.exit(1); }
}
if (fs.existsSync(path.join(stage, 'data', 'wmc.db')) || fs.existsSync(path.join(stage, 'data', '.wmc.key'))) {
  console.error('[package] 打包失败：data/ 中混入了数据库或密钥'); process.exit(1);
}

const du = spawnSync('du', ['-sh', stage], { encoding: 'utf8' });
log(`目录大小 ${du.stdout.trim().split('\t')[0]}`);

// 压缩：zip（Windows/macOS 友好）+ tar.gz（Linux 友好）
const zipName = `${stageName}-universal.zip`;
const tgzName = `${stageName}-universal.tar.gz`;
const hasZip = spawnSync('zip', ['-v'], { stdio: 'ignore' }).status === 0;
if (hasZip) {
  fs.rmSync(path.join(outRoot, zipName), { force: true });
  run('zip', ['-r', '-q', '-X', zipName, stageName], { cwd: outRoot });
  log(`已生成 release/${zipName}`);
} else {
  log('未找到 zip 命令，跳过 .zip（macOS/Linux 可用 tar.gz；Windows 可用 tar 解压）');
}
fs.rmSync(path.join(outRoot, tgzName), { force: true });
run('tar', ['-czf', tgzName, stageName], { cwd: outRoot });
log(`已生成 release/${tgzName}`);

if (!keepStage) fs.rmSync(stage, { recursive: true, force: true });
log('完成。把压缩包拷到目标机器，解压后运行 start.cmd / start.command / start.sh 即可。');
