// 服务入口：Express BFF + 静态前端 + SSE
// 部署能力：BASE_PATH 子路径挂载、CORS_ORIGIN 跨域白名单、FRAME_ANCESTORS iframe 白名单
import * as path from 'node:path';
import * as fs from 'node:fs';
import express from 'express';
import multer from 'multer';
import { initCrypto } from './crypto';
import { APP_VERSION } from './constants';
import { initDb, getSettings } from './db';
import { isMockMode } from './constants';
import routes, { sseHandler } from './routes';
import { authMiddleware, authEnabled, seedRoles } from './authz';
import { auditWriteMiddleware } from './audit';
import { runBackup } from './backup';
import { insertAudit } from './db';

const PORT = Number(process.env.PORT ?? 4780);
const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');

/** 子路径规范化：'wmc/' → '/wmc'；空值 → ''（根路径） */
function normalizeBase(raw: string | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s || s === '/') return '';
  return ('/' + s.replace(/^\/+|\/+$/g, '')).replace(/\/{2,}/g, '/');
}

const BASE_PATH = normalizeBase(process.env.BASE_PATH);
const CORS_ORIGIN = String(process.env.CORS_ORIGIN ?? '').trim();
const FRAME_ANCESTORS = String(process.env.FRAME_ANCESTORS ?? '*').trim() || '*';

initCrypto(DATA_DIR);
initDb(DATA_DIR);

const app = express();
app.disable('x-powered-by');

// 全局响应头：CORS（可选）+ iframe 嵌入策略
app.use((req, res, next) => {
  if (CORS_ORIGIN) {
    const origin = req.headers.origin;
    const allowed = CORS_ORIGIN === '*' || (origin && CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean).includes(origin));
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN === '*' ? '*' : String(origin));
      if (CORS_ORIGIN !== '*') res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  }
  // 默认允许被平台 iframe 嵌入；可用 FRAME_ANCESTORS 收紧（空格分隔的来源列表）
  res.setHeader('Content-Security-Policy', `frame-ancestors ${FRAME_ANCESTORS}`);
  next();
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// 静态前端目录（dist/client）：构建产物
const clientDist = path.join(__dirname, '..', '..', 'client');
const indexPath = path.join(clientDist, 'index.html');
const indexHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;

/** 把运行时配置（API 根路径）注入 index.html，供宿主/子路径部署使用 */
function renderIndex(): string {
  const cfg = JSON.stringify({ apiBase: BASE_PATH, embed: false });
  if (indexHtml) return indexHtml.replace('"__WMC_RUNTIME_CONFIG__"', cfg);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>智能体工作流迁移控制台</title></head><body><div id="root"></div><p style="font-family:sans-serif;padding:24px">前端尚未构建：请先执行 npm run build。</p></body></html>`;
}

// 业务路由（同一套挂载在根路径与 BASE_PATH 下，/api 保持兼容）
const router = express.Router();
router.use(express.json({ limit: '30mb' }));
router.use(express.urlencoded({ extended: true }));

// 文件上传路由
router.post('/api/import/preview', upload.single('file'));
router.post('/api/source/upload', upload.single('file'));
router.post('/api/flows/:id/source-json', upload.single('file'));
router.post('/api/build/import', upload.single('file')); // AgentFlow 构建：导入 DSL 文件
router.post('/api/aibuild/register', upload.single('file')); // AI 构建：登记 Agent 回传的 JSON

// 鉴权：未登录的 API 请求直接 401（登录页/静态资源放行）
router.use((req, res, next) => (authEnabled() ? authMiddleware(req, res, next) : next()));

// 统一审计：自动记录所有写操作（POST/PUT/DELETE）的操作人
router.use('/api', auditWriteMiddleware);

// 首次启动播种内置角色（admin/operator/viewer）
seedRoles();

// 进程内每日定时备份（默认 02:30；BACKUP_HOUR 可改，BACKUP_OFF=1 关闭）
(function scheduleBackup() {
  if (String(process.env.BACKUP_OFF ?? '') === '1') return;
  const hour = Math.min(Math.max(Number(process.env.BACKUP_HOUR ?? 2), 0), 23);
  const minute = Math.min(Math.max(Number(process.env.BACKUP_MINUTE ?? 30), 0), 59);
  const tick = () => {
    const now = new Date();
    if (now.getHours() === hour && now.getMinutes() === minute) {
      try {
        const r = runBackup({ root: process.cwd() });
        console.log(`[backup] 定时备份 ${r.ok ? '成功 → ' + r.dir : '失败：' + r.error}`);
        try { insertAudit({ action: 'backup.run', username: 'system', targetType: 'backup', targetId: r.dir ?? '', status: r.ok ? 'ok' : 'fail', detail: JSON.stringify({ scheduled: true, error: r.error }) }); } catch { /* ignore */ }
      } catch (e: any) { console.error('[backup] 定时备份异常', e?.message ?? e); }
    }
  };
  // 每 60 秒检查一次
  setInterval(tick, 60_000).unref?.();
  console.log(`[backup] 已启用每日定时备份 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
})();

router.use('/api', routes);
router.get('/api/events', sseHandler);

if (indexHtml) {
  router.use(express.static(clientDist, { index: false, maxAge: '1h' }));
  router.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    if (BASE_PATH && req.path.startsWith(`${BASE_PATH}/api`)) return next();
    // 入口页不缓存，确保升级后立即加载新的构建资源
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(renderIndex());
  });
}

if (BASE_PATH) {
  // 子路径部署：/wmc → /wmc/（保证相对资源路径正确），并同时保留根路径兼容
  app.use((req, res, next) => {
    if (req.path === BASE_PATH) return res.redirect(301, `${BASE_PATH}/`);
    next();
  });
  app.use(BASE_PATH, router);
}
app.use('/', router);

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[error]', err?.message ?? err);
  res.status(500).json({ code: 500, message: err?.message ?? '内部错误' });
});

const server = app.listen(PORT, () => {
  const s = getSettings();
  console.log('==============================================');
  console.log(`  智能体工作流迁移控制台  v${APP_VERSION}`);
  const base = BASE_PATH || '';
  console.log(`  访问地址: http://127.0.0.1:${PORT}${base}/`);
  if (BASE_PATH) console.log(`  子路径部署: BASE_PATH=${BASE_PATH}（同时兼容根路径 /api）`);
  if (CORS_ORIGIN) console.log(`  CORS 允许来源: ${CORS_ORIGIN}`);
  console.log(`  iframe 允许来源: ${FRAME_ANCESTORS}`);
  console.log(`  模式: ${isMockMode() ? '开发仿真（WMC_MOCK=1，仅限测试）' : '生产环境（连接真实系统）'}`);
  console.log(`  1.0 后端: ${s.sys10.backendUrl}   2.0: ${s.sys20.url}`);
  console.log('==============================================');
});
// Node 默认 keepAliveTimeout=5s：浏览器复用空闲连接时可能正好被对端关闭，出现偶发「请求挂住」
// 抬高到 65s（大于常见代理/浏览器空闲阈值），避免刷新/切模式偶发拿不到数据
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
