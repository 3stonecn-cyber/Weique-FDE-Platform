// 鉴权管理：token 仅存内存，401 自动重登重试；日志不落 token
import { getSettings } from './db';
import { CONTRACTS, isMockMode } from './constants';
import { HttpClient } from './httpClient';
import type { HttpResult } from './types';

interface Session {
  token: string | null;
  client: HttpClient;
  loggingIn: Promise<string> | null;
  /** 1.0 验证码 checkKey（取图时生成，登录时携带） */
  pendingCheckKey: string | null;
  /** 最近一次登录成功时间（毫秒），用于系统页展示会话状态 */
  loginAt: number | null;
}

const sessions: Record<'v10' | 'v20', Session> = {
  v10: { token: null, client: null as any, loggingIn: null, pendingCheckKey: null, loginAt: null },
  v20: { token: null, client: null as any, loggingIn: null, pendingCheckKey: null, loginAt: null },
};

// ============ 会话管理 ============
/** 设置变更（地址/账号）后清空会话：避免继续用旧地址与旧 token 访问新环境 */
export function resetSessions(kind?: 'v10' | 'v20'): void {
  const kinds: Array<'v10' | 'v20'> = kind ? [kind] : ['v10', 'v20'];
  for (const k of kinds) {
    sessions[k].token = null;
    sessions[k].client = null as any;
    sessions[k].loggingIn = null;
    sessions[k].pendingCheckKey = null;
    sessions[k].loginAt = null;
  }
}

export function getSession(kind: 'v10' | 'v20'): Session {
  const s = sessions[kind];
  if (!s.client) {
    const settings = getSettings();
    const base = kind === 'v10' ? settings.sys10.backendUrl : settings.sys20.url;
    s.client = new HttpClient(kind, base, () => authHeader(kind));
  }
  return s;
}

export function getClient(kind: 'v10' | 'v20'): HttpClient {
  return getSession(kind).client;
}

/** 当前是否已有可用登录态（用于避免重复消耗一次性验证码） */
export function hasToken(kind: 'v10' | 'v20'): boolean {
  return Boolean(sessions[kind].token);
}

/** 会话状态（不返回 token 本身） */
export function getSessionInfo(kind: 'v10' | 'v20'): { loggedIn: boolean; loginAt: string | null } {
  const s = sessions[kind];
  return {
    loggedIn: Boolean(s.token),
    loginAt: s.token && s.loginAt ? new Date(s.loginAt).toISOString() : null,
  };
}

export async function authHeader(kind: 'v10' | 'v20'): Promise<string | null> {
  const s = getSession(kind);
  if (s.token) {
    const h = kind === 'v10' ? s.token : `Bearer ${s.token}`;
    return h;
  }
  const token = await login(kind);
  return token ? (kind === 'v10' ? token : `Bearer ${token}`) : null;
}

/** 获取 1.0 登录验证码：GET /sys/randomImage/{checkKey} → base64 图片 */
export async function getCaptcha10(): Promise<{ image: string; checkKey: string }> {
  const settings = getSettings();
  const checkKey = String(Date.now());
  const client = new HttpClient('v10', settings.sys10.backendUrl, async () => null);
  const res = await client.request(CONTRACTS.v10.captcha.path.replace('{checkKey}', checkKey), { method: 'GET', retries: 1 });
  if (!res.ok) throw new Error(`获取验证码失败: ${res.error ?? `HTTP ${res.httpStatus}`}`);
  const image = extractPath(res.body, 'result') ?? res.body;
  if (typeof image !== 'string' || !image.startsWith('data:image')) {
    throw new Error('验证码响应异常（result 不是图片 dataURL）');
  }
  sessions.v10.pendingCheckKey = checkKey;
  return { image, checkKey };
}

export async function login(kind: 'v10' | 'v20', opts?: { captcha?: string; checkKey?: string }): Promise<string> {
  const s = getSession(kind);
  if (s.loggingIn) return s.loggingIn;
  s.loggingIn = (async () => {
    const settings = getSettings();
    const cfg = kind === 'v10' ? settings.sys10 : settings.sys20;
    const contract = kind === 'v10' ? CONTRACTS.v10.login : CONTRACTS.v20.login;
    const base = kind === 'v10' ? settings.sys10.backendUrl : settings.sys20.url;
    // 首次部署未配置凭据时给出可操作的提示，而不是把平台返回的「密码不能为空」直接抛给前端
    if (!String(base ?? '').trim()) {
      throw new Error(`未配置 ${kind === 'v10' ? '1.0' : '2.0'} 平台地址：请到「系统配置」填写地址与账号密码后重试`);
    }
    if (!String(cfg.username ?? '').trim() || !String(cfg.password ?? '').trim()) {
      throw new Error(`未配置 ${kind === 'v10' ? '1.0' : '2.0'} 平台账号或密码：请到「系统配置」填写后重试`);
    }
    const plain = new HttpClient(kind, base, async () => null);
    let body: Record<string, unknown>;
    if (kind === 'v10') {
      const captcha = opts?.captcha ?? '';
      const checkKey = opts?.checkKey ?? s.pendingCheckKey ?? '';
      if (!isMockMode() && !captcha) {
        throw new Error('1.0 登录需要验证码：请先获取验证码并输入后重试');
      }
      body = { username: cfg.username, password: cfg.password, captcha, checkKey, originApp: 'web', remember_me: true };
    } else {
      body = { username: cfg.username, password: cfg.password };
    }
    const res = await plain.request(contract.path, {
      method: contract.method,
      body,
      retries: 1,
    });
    if (!res.ok) throw new Error(`登录失败: ${res.error}`);
    const token = extractPath(res.body, contract.tokenPath);
    if (!token) throw new Error('登录响应中未找到 token');
    s.token = String(token);
    s.loginAt = Date.now();
    s.pendingCheckKey = null;
    return s.token;
  })();
  try {
    return await s.loggingIn;
  } finally {
    s.loggingIn = null;
  }
}

/** 401 时清 token 重新登录后重试一次 */
export async function requestWithAuth<T>(kind: 'v10' | 'v20', path: string, opts: Parameters<HttpClient['request']>[1] = {}, _onResult?: (r: HttpResult) => T | null): Promise<HttpResult> {
  const client = getClient(kind);
  let res = await client.request(path, opts);
  if (res.bizCode === CONTRACTS.bizCodes.unauth || res.httpStatus === 401) {
    sessions[kind].token = null;
    try { await login(kind); } catch { /* 重登失败（1.0 需新验证码时），直接返回原错误 */ }
    res = await client.request(path, opts);
  }
  return res;
}

/** 按点路径取值：result.token / data.token */
export function extractPath(obj: any, path: string): any {
  if (!obj) return undefined;
  let cur = obj;
  for (const seg of path.split('.')) {
    if (cur == null) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** 连通性/登录测试：返回耗时与脱敏摘要（1.0 需携带验证码 captcha） */
export async function connectivityTest(kind: 'v10' | 'v20', captcha?: string): Promise<{ ok: boolean; durationMs: number; summary: string; error?: string }> {
  const start = Date.now();
  try {
    sessions[kind].token = null;
    const token = await login(kind, kind === 'v10' ? { captcha } : undefined);
    const durationMs = Date.now() - start;
    const settings = getSettings();
    const cfg = kind === 'v10' ? settings.sys10 : settings.sys20;
    return {
      ok: true,
      durationMs,
      summary: `登录成功 → 获取 token 成功（${kind === 'v10' ? 'result.token' : 'data.token'}，长度 ${token.length}）目标：${kind === 'v10' ? settings.sys10.backendUrl : settings.sys20.url}，账号：${cfg.username}`,
    };
  } catch (e: any) {
    return { ok: false, durationMs: Date.now() - start, summary: '登录失败', error: e?.message ?? String(e) };
  }
}
