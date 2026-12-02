// ============================================================
// 用户 / 权限 / 角色
// 身份来自 AgentFlow（代校验），权限与角色在本地可自定义
// ============================================================
import * as crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import {
  getSettings, listRoles, getRole, upsertRole, getUserPerm, upsertUserPerm, touchUserLogin,
  createSession, getSessionBySid, deleteSession, purgeExpiredSessions,
  type SessionRow,
} from '../db';

// ---------- 权限点（能力字符串）----------
export const PERMS = {
  'view': '查看任务/工作流/提示词',
  'build.create': '新建构建任务',
  'build.generate': '生成节点图',
  'build.publish': '发布到 AgentFlow',
  'build.verify': '执行验证',
  'build.deliver': '交付',
  'build.delete': '删除构建任务',
  'build.import': '导入 DSL / 平台工作流',
  'aibuild.compose': '合成提示词',
  'aibuild.register': '登记回传结果',
  'aibuild.delete': '删除登记记录',
  'prompts.manage': '提示词工场维护',
  'settings.view': '查看系统配置',
  'settings.update': '修改系统配置',
  'users.manage': '用户与角色管理',
  'audit.view': '查看操作日志',
  'backup.manage': '备份管理',
} as const;
export type Perm = keyof typeof PERMS;

/** 内置角色（首次启动播种；可改权限但不可删） */
export const BUILTIN_ROLES = [
  {
    id: 'admin', name: '管理员',
    description: '全部权限（含系统配置、用户管理、审计）',
    perms: Object.keys(PERMS) as string[],
  },
  {
    id: 'operator', name: '操作员',
    description: '可构建/发布/验证，不能改系统配置与管理用户',
    perms: [
      'view', 'build.create', 'build.generate', 'build.publish', 'build.verify',
      'build.deliver', 'build.import', 'aibuild.compose', 'aibuild.register', 'prompts.manage',
    ] as string[],
  },
  {
    id: 'viewer', name: '只读',
    description: '只能查看，不能做任何变更',
    perms: ['view'] as string[],
  },
];

/** 播种内置角色（不覆盖已存在的自定义修改） */
export function seedRoles(): void {
  const existing = new Set(listRoles().map(r => r.id));
  for (const r of BUILTIN_ROLES) {
    if (!existing.has(r.id)) upsertRole({ id: r.id, name: r.name, description: r.description, perms: r.perms, builtin: 1 });
  }
}

/** 角色的权限集合（自定义角色不存在时回落到 viewer） */
export function permsOfRole(role: string): Set<string> {
  const row = getRole(role) ?? getRole('viewer');
  if (!row) return new Set(['view']);
  try { return new Set(JSON.parse(row.perms_json) as string[]); } catch { return new Set(['view']); }
}

// ---------- 会话 ----------
const SID_COOKIE = 'wmc_sid';
const SESSION_HOURS = 12;

function randomSid(): string {
  return crypto.randomBytes(32).toString('hex');
}
function nowStr(offsetHours = 0): string {
  const d = new Date(Date.now() + offsetHours * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export interface AuthUser {
  id: string; username: string; displayName: string; role: string;
  perms: Set<string>; sid: string;
}

declare module 'express-serve-static-core' {
  interface Request { wmcUser?: AuthUser }
}

function readSid(req: Request): string | null {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === SID_COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** 从会话解析当前用户（不抛错，供中间件使用） */
export function resolveUser(req: Request): AuthUser | null {
  const sid = readSid(req);
  if (!sid) return null;
  const row: SessionRow | undefined = getSessionBySid(sid);
  if (!row) return null;
  if (row.expires_at < nowStr()) { deleteSession(sid); return null; }
  const perm = getUserPerm(row.platform_user_id);
  if (perm && perm.enabled === 0) { deleteSession(sid); return null; }
  // 角色变化后立即生效（每次从本地权限表读）
  const role = perm?.role ?? row.role;
  return {
    id: row.platform_user_id, username: row.username,
    displayName: perm?.display_name || row.display_name || row.username,
    role, perms: permsOfRole(role), sid,
  };
}

/** 登录：用用户自己的 AgentFlow 账号密码代校验 */
export async function loginAgainstPlatform(
  username: string, password: string, ip: string, ua: string,
): Promise<{ ok: true; user: AuthUser } | { ok: false; message: string; code: number }> {
  const st = getSettings();
  const base = String(st.sys20?.url ?? '').replace(/\/+$/, '');
  if (!base) return { ok: false, code: 500, message: '尚未配置 AgentFlow 地址，请联系管理员' };

  let payload: any = null;
  try {
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(15000),
    });
    payload = await r.json().catch(() => null);
    if (!r.ok) {
      return { ok: false, code: 401, message: '无法连接 AgentFlow，请稍后重试' };
    }
  } catch {
    return { ok: false, code: 502, message: '无法连接 AgentFlow（网络或地址配置问题）' };
  }

  const code = Number(payload?.code ?? 0);
  if (code !== 200) {
    return { ok: false, code: 401, message: String(payload?.message ?? '用户名或密码错误') };
  }
  const data = payload?.data ?? {};
  const platformUserId = String(data.userId ?? data.id ?? '').trim() || `name:${username}`;
  const nickname = String(data.nickname ?? data.username ?? username);
  const platformRole = String(data.role ?? 'user');

  // 本地权限：已存在则用本地的；不存在则按平台角色给默认
  let perm = getUserPerm(platformUserId);
  if (!perm) {
    const defaultRole = platformRole === 'admin' ? 'admin' : 'viewer';
    upsertUserPerm({
      platformUserId, username, displayName: nickname,
      role: defaultRole, enabled: 1, grantedBy: '',
    });
    perm = getUserPerm(platformUserId);
  }
  if (perm && perm.enabled === 0) {
    return { ok: false, code: 403, message: '该账号已被停用，请联系管理员' };
  }

  purgeExpiredSessions();
  const sid = randomSid();
  const role = perm?.role ?? 'viewer';
  createSession({
    sid, platform_user_id: platformUserId, username,
    display_name: perm?.display_name || nickname, role,
    created_at: nowStr(), expires_at: nowStr(SESSION_HOURS),
    ip, user_agent: ua,
  });
  touchUserLogin(platformUserId);

  return {
    ok: true,
    user: {
      id: platformUserId, username,
      displayName: perm?.display_name || nickname,
      role, perms: permsOfRole(role), sid,
    },
  };
}

export function setSessionCookie(res: Response, sid: string, secure: boolean): void {
  const attrs = [`${SID_COOKIE}=${encodeURIComponent(sid)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_HOURS * 3600}`];
  if (secure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}
export function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', `${SID_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// ---------- 中间件 ----------
const PUBLIC_PREFIXES = [
  '/api/auth/login', '/api/auth/status', '/api/health',
];
function isPublic(path: string): boolean {
  return PUBLIC_PREFIXES.some(p => path === p || path.startsWith(p + '/'));
}

/** 鉴权中间件：未登录 → 401（前端跳登录页） */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const path = req.path;
  if (isPublic(path)) return next();
  // 静态资源与非 API 路径放行（登录页要能加载）
  if (!path.startsWith('/api')) return next();

  const user = resolveUser(req);
  if (!user) {
    res.status(401).json({ code: 401, message: '未登录或会话已过期' });
    return;
  }
  req.wmcUser = user;
  next();
}

/** 权限校验：在需要保护的路由里显式使用 */
export function requirePerm(perm: Perm) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.wmcUser;
    if (!user) { res.status(401).json({ code: 401, message: '未登录或会话已过期' }); return; }
    if (!user.perms.has(perm)) {
      res.status(403).json({ code: 403, message: `没有权限：${PERMS[perm]}` });
      return;
    }
    next();
  };
}

/** 是否开启鉴权（首次升级默认开启；WMC_AUTH=off 可临时关闭） */
export function authEnabled(): boolean {
  if (String(process.env.WMC_AUTH ?? '').toLowerCase() === 'off') return false;
  return true;
}
