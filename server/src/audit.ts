// 操作审计：显式埋点（不用全量中间件，避免噪音）
import type { Request } from 'express';
import { insertAudit } from './db';

/** 敏感字段脱敏：密码/token/apiKey 一律替换 */
export function redactDetail(input: unknown): string {
  if (input == null) return '';
  let s: string;
  try { s = typeof input === 'string' ? input : JSON.stringify(input); } catch { return ''; }
  s = s
    .replace(/("?(?:password|passwd|pwd|token|apiKey|secret|authorization)"?\s*[:=]\s*)("?)([^",}]{0,200})/gi,
      (_m, p1, q) => `${p1}${q}***`)
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/(sk-)[A-Za-z0-9]{6,}/gi, '$1***');
  return s.slice(0, 2000);
}

export interface AuditCtx {
  action: string;
  targetType?: string;
  targetId?: string | number;
  status?: 'ok' | 'fail';
  detail?: unknown;
}

/** 在路由里显式调用；失败不阻断业务 */
declare module 'express-serve-static-core' {
  interface Request { __wmcAudited?: Set<string> }
}

export function audit(req: Request, ctx: AuditCtx): void {
  try {
    // 标记：路由已显式埋点，统一中间件不再重复记录
    (req as any).__wmcAudited = (req as any).__wmcAudited ?? new Set<string>();
    (req as any).__wmcAudited.add(ctx.action);
    const u = (req as any).wmcUser;
    insertAudit({
      userId: u?.id ?? '',
      username: u?.username ?? '',
      action: ctx.action,
      targetType: ctx.targetType ?? '',
      targetId: String(ctx.targetId ?? ''),
      method: req.method,
      path: req.path,
      ip: String((req.headers['x-forwarded-for'] as string)?.split(',')[0] ?? req.socket.remoteAddress ?? ''),
      status: ctx.status ?? 'ok',
      detail: redactDetail(ctx.detail),
    });
  } catch { /* 审计失败不影响主流程 */ }
}

/** 动作中文名（前端展示 + 筛选） */
export const ACTION_LABELS: Record<string, string> = {
  'auth.login': '登录',
  'auth.logout': '登出',
  'auth.login_failed': '登录失败',
  'settings.update': '修改系统配置',
  'build.task.create': '新建构建任务',
  'build.task.delete': '删除构建任务',
  'build.publish': '发布工作流',
  'build.verify': '执行验证',
  'build.deliver': '交付',
  'build.import': '导入 DSL/工作流',
  'aibuild.prompt.compose': '合成提示词',
  'aibuild.register': '登记回传结果',
  'aibuild.task.delete': '删除登记记录',
  'user.update': '修改用户权限',
  'user.delete': '移除用户权限',
  'role.create': '新建角色',
  'role.update': '修改角色权限',
  'role.delete': '删除角色',
  'backup.run': '执行备份',
  'backup.restore': '恢复备份',
  'build.generate': '生成节点图',
  'build.graph.patch': '按图补丁生成',
  'build.repair': '自动修复',
  'build.tag.create': '新建标签',
  'build.template.create': '新建文书模板',
  'aibuild.optimize': 'AI 优化需求',
  'aibuild.recheck': '重新核验',
  'aibuild.to_build': '转到构建页迭代',
  'prompts.collect': '采集提示词',
  'prompts.reset': '清空提示词数据',
  'prompts.collect.workflow': '采集单个工作流',
  'flow.create': '新建流程',
  'migrate.prepare': '迁移准备',
  'migrate.confirm': '迁移确认',
  'migrate.run': '执行迁移',
  'migrate.resume': '迁移续跑',
  'compare.run': '执行对比',
  'compare.batch': '批量对比',
  'compare.verdict': '标记对比结论',
  'llm.create': '新建模型配置',
  'api.create': '接口调用',
};
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}


/** 路由 → 动作名（统一中间件用；未列出的按 method+path 生成） */
const ROUTE_ACTION: Array<[RegExp, string]> = [
  [/^\/build\/tasks$/, 'build.task.create'],
  [/^\/build\/tasks\/from-platform$/, 'build.task.create'],
  [/^\/build\/tasks\/\d+\/publish$/, 'build.publish'],
  [/^\/build\/tasks\/\d+\/verify$/, 'build.verify'],
  [/^\/build\/tasks\/\d+\/deliver$/, 'build.deliver'],
  [/^\/build\/tasks\/\d+\/generate$/, 'build.generate'],
  [/^\/build\/tasks\/\d+\/graph-patch$/, 'build.graph.patch'],
  [/^\/build\/tasks\/\d+\/repair$/, 'build.repair'],
  [/^\/build\/import$/, 'build.import'],
  [/^\/build\/tags$/, 'build.tag.create'],
  [/^\/build\/doc-templates$/, 'build.template.create'],
  [/^\/aibuild\/prompt$/, 'aibuild.prompt.compose'],
  [/^\/aibuild\/register$/, 'aibuild.register'],
  [/^\/aibuild\/optimize$/, 'aibuild.optimize'],
  [/^\/aibuild\/tasks\/\d+\/recheck$/, 'aibuild.recheck'],
  [/^\/aibuild\/tasks\/\d+\/to-build$/, 'aibuild.to_build'],
  [/^\/prompts\/collect$/, 'prompts.collect'],
  [/^\/prompts\/reset$/, 'prompts.reset'],
  [/^\/prompts\/workflows\/\d+\/collect$/, 'prompts.collect.workflow'],
  [/^\/settings$/, 'settings.update'],
  [/^\/flows$/, 'flow.create'],
  [/^\/migrate\/(prepare|confirm|run|resume)$/, 'migrate.$1'],
  [/^\/compare\/(run|batch|verdict)$/, 'compare.$1'],
  [/^\/llm\/configs$/, 'llm.create'],
  [/^\/users\/\w+$/, 'user.update'],
  [/^\/roles$/, 'role.create'],
  [/^\/roles\/\w+$/, 'role.update'],
];

function actionOf(method: string, path: string): string {
  for (const [re, name] of ROUTE_ACTION) if (re.test(path)) {
    // 带 $1 的做替换
    const m = path.match(re);
    if (name.includes('$1') && m) return name.replace('$1', m[1]);
    return name;
  }
  const verb = method === 'POST' ? 'create' : method === 'PUT' ? 'update' : method === 'DELETE' ? 'delete' : method.toLowerCase();
  return `api.${verb}`;
}

/**
 * 统一审计中间件：自动记录所有写操作（POST/PUT/DELETE），
 * 路由里已显式 audit() 的动作会被去重跳过，避免重复记录。
 */
export function auditWriteMiddleware(req: Request, res: any, next: () => void): void {
  const method = req.method.toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE') return next();
  const path = req.path;
  if (authPaths.has(path)) return next(); // 登录登出已单独记录

  const action = actionOf(method, path);
  let recorded = false;
  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    if (!recorded) {
      recorded = true;
      try {
        // 路由已显式埋点过同名动作 → 跳过，避免重复
        const already = (req as any).__wmcAudited as Set<string> | undefined;
        if (already && already.has(action)) { /* 已在路由内记录 */ }
        else {
        const okBody = body?.code === 0 || body?.code === 200;
        const detail: any = { body: undefined };
        // 只留关键参数，避免日志过大
        const safeBody: any = { ...(req.body ?? {}) };
        delete safeBody.password; delete safeBody.token;
        if (typeof safeBody.report === 'string') safeBody.report = `[${safeBody.report.length} chars]`;
        if (typeof safeBody.dsl === 'string') safeBody.dsl = `[${safeBody.dsl.length} chars]`;
        if (Array.isArray(safeBody.messages)) safeBody.messages = `${safeBody.messages.length} 条`;
        detail.body = safeBody;
        insertAudit({
          userId: (req as any).wmcUser?.id ?? '',
          username: (req as any).wmcUser?.username ?? '',
          action,
          targetType: path.split('/').filter(Boolean)[0] ?? '',
          targetId: (req.params?.id ?? req.params?.platformUserId ?? req.params?.vid ?? '') + '',
          method, path,
          ip: String((req.headers['x-forwarded-for'] as string)?.split(',')[0] ?? req.socket.remoteAddress ?? ''),
          status: okBody ? 'ok' : 'fail',
          detail: okBody ? redactDetail(detail) : redactDetail({ ...detail, message: body?.message }),
        });
        }
      } catch { /* ignore */ }
    }
    return originalJson(body);
  };
  next();
}

// 注意：中间件挂在 /api 下时 req.path 是相对路径（如 /auth/login），两种都兼容
const authPaths = new Set([
  '/auth/login', '/auth/logout', '/auth/me', '/auth/status',
  '/api/auth/login', '/api/auth/logout', '/api/auth/me', '/api/auth/status',
]);
