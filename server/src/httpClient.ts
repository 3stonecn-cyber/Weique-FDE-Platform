// 统一 HTTP 客户端：超时 / 重试退避 / 业务 code 校验 / 结构化日志 / 敏感信息脱敏 / 开发仿真路由 / 1.0 签名
import * as crypto from 'node:crypto';
import { getSettings } from './db';
import { CONTRACTS, isMockMode } from './constants';
import type { HttpResult } from './types';
import { MockSystem } from './mock/mockSystem';
import { signV10, signTimestamp } from './sign';

const REDACT_KEYS = /authorization|x-access-token|token|password|api-?key/i;

export function redact(text: string): string {
  return text
    .replace(/(["']?(?:Authorization|X-Access-Token|token|password|apiKey)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
}

export function truncate(s: string, n = 2000): string {
  if (!s) return s;
  return s.length > n ? s.slice(0, n) + `…(截断，共${s.length}字符)` : s;
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  bizCheck?: boolean;      // 是否校验业务 code（2.0 必须）
  retries?: number;
  timeoutMs?: number;
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

export class HttpClient {
  constructor(private kind: 'v10' | 'v20', private baseUrl: string, private getAuthHeader: () => Promise<string | null>) {}

  private buildUrl(pathOrUrl: string): string {
    if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
    const base = this.baseUrl.replace(/\/+$/, '');
    return base + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
  }

  async request(pathOrUrl: string, opts: RequestOpts = {}): Promise<HttpResult> {
    const settings = getSettings();
    const timeoutMs = opts.timeoutMs ?? settings.general.timeoutMs ?? 30000;
    const retries = opts.retries ?? settings.general.retries ?? 2;

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.requestOnce(pathOrUrl, opts, timeoutMs);
      } catch (e: any) {
        lastErr = e;
        const retriable = e?.retriable !== false;
        if (!retriable || attempt >= retries) break;
        const backoff = Math.min(200 * Math.pow(2, attempt) + Math.random() * 100, 3000);
        await sleep(backoff);
      }
    }
    const url = this.buildUrl(pathOrUrl);
    return {
      requestId: crypto.randomUUID().slice(0, 8),
      method: (opts.method ?? 'GET').toUpperCase(),
      url,
      httpStatus: 0,
      bizCode: null,
      body: null,
      text: '',
      durationMs: 0,
      ok: false,
      error: lastErr?.message ?? '请求失败',
    };
  }

  private async requestOnce(pathOrUrl: string, opts: RequestOpts, timeoutMs: number): Promise<HttpResult> {
    const method = (opts.method ?? 'GET').toUpperCase();
    const url = this.buildUrl(pathOrUrl);
    const requestId = crypto.randomUUID().slice(0, 8);

    // 1.0 业务请求签名（登录/验证码接口豁免，与 1.0 前端行为一致）
    const needSign = this.kind === 'v10' && !url.includes('/sys/login') && !url.includes('/sys/randomImage');

    // 开发仿真（WMC_MOCK=1）：路由到内置仿真，不打真实网络（同样注入鉴权头，以仿真 401 行为）
    if (isMockMode()) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      const auth = await this.getAuthHeader();
      if (auth) headers[this.kind === 'v10' ? CONTRACTS.v10.authHeader : CONTRACTS.v20.authHeader] = auth;
      return MockSystem.handle(this.kind, method, url, opts.body, headers, timeoutMs);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) };
    const auth = await this.getAuthHeader();
    if (auth) headers[this.kind === 'v10' ? CONTRACTS.v10.authHeader : CONTRACTS.v20.authHeader] = auth;
    if (needSign) {
      headers['X-Sign'] = signV10(url, opts.body);
      headers['X-TIMESTAMP'] = signTimestamp();
    }

    const start = Date.now();
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
        signal: controller.signal,
      });
      const text = await res.text();
      const durationMs = Date.now() - start;
      let body: any = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }

      // 业务成败判定：2.0 业务错误也返回 HTTP 200，以 body.code（200 为成功）判定；
      // 1.0 以 body.success===true 判定（code 0 成功 / 500 失败，同样返回 HTTP 200）
      let bizCode: number | null = null;
      let bizOk = true;
      if (opts.bizCheck !== false && body && typeof body === 'object') {
        if (typeof body.code === 'number') bizCode = body.code;
        if (this.kind === 'v10') {
          bizOk = typeof body.success === 'boolean' ? body.success : true;
        } else {
          bizOk = bizCode === null || bizCode === CONTRACTS.bizCodes.ok;
        }
      }
      const ok = res.ok && bizOk;
      const err = !ok ? (bizCode !== null ? `业务错误 code=${bizCode} ${JSON.stringify(body?.message ?? body?.msg ?? '')}` : `HTTP ${res.status}`) : null;
      const r: HttpResult = { requestId, method, url, httpStatus: res.status, bizCode, body, text, durationMs, ok, error: err };
      if (bizCode === CONTRACTS.bizCodes.unauth) {
        // 401：token 失效，标记为不可重试错误，由上层触发重登后重试
        const e: any = new Error('未认证(401)');
        e.retriable = false;
        e.bizCode = 401;
        throw e;
      }
      return r;
    } catch (e: any) {
      const durationMs = Date.now() - start;
      if (e?.name === 'AbortError') {
        const err: any = new Error(`请求超时(${timeoutMs}ms)`);
        err.retriable = true;
        throw err;
      }
      if (e?.retriable !== undefined) throw e;
      const err: any = new Error(`网络错误: ${e?.message ?? e}`);
      err.retriable = true;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
