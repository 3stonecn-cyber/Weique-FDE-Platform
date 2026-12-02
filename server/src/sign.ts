// 1.0 请求签名：X-Sign / X-TIMESTAMP（算法复刻自 1.0 前端 JS 0fea 模块）
// 前端原算法：X-Sign = MD5( JSON.stringify(按键排序的 query+body 对象) + signSecret ).toUpperCase()
import * as crypto from 'node:crypto';
import { CONTRACTS } from './constants';

function myIsNaN(e: unknown): boolean { return typeof e === 'number' && !isNaN(e); }

function parseQueryString(url: string): Record<string, unknown> {
  const a: Record<string, unknown> = {};
  const m = /^[^?]+\?([\w\W]+)$/.exec(url);
  if (m) {
    const kv = /([^&=]+)=([\w\W]*?)(&|$|#)/g;
    let o: RegExpExecArray | null;
    while ((o = kv.exec(m[1])) !== null) a[o[1]] = o[2];
  }
  let last = url.substring(url.lastIndexOf('/') + 1);
  if (last.includes(',')) {
    if (last.includes('?')) last = last.substring(0, last.indexOf('?'));
    a['x-path-variable'] = decodeURIComponent(last);
  }
  return a;
}

function mergeObject(e: Record<string, unknown>, t: unknown): Record<string, unknown> {
  if (t && typeof t === 'object' && Object.keys(t).length > 0) {
    for (const n of Object.keys(t)) {
      if (Object.prototype.hasOwnProperty.call(t, n)) {
        let v = (t as Record<string, unknown>)[n];
        if (myIsNaN(v)) v = String(v);
        e[n] = v;
      }
    }
  }
  return e;
}

function sortAsc(e: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(e).sort();
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = e[k];
  return out;
}

/** X-Sign = MD5(JSON.stringify(按键排序的 query+body) + signSecret).toUpperCase() */
export function signV10(url: string, data?: unknown): string {
  const merged = mergeObject(parseQueryString(url), data);
  const sorted = sortAsc(merged);
  return crypto.createHash('md5')
    .update(JSON.stringify(sorted) + CONTRACTS.v10.signSecret)
    .digest('hex')
    .toUpperCase();
}

/** X-TIMESTAMP（复刻前端 getDateTimeToString，含其毫秒拼接行为） */
export function signTimestamp(): string {
  const e = new Date();
  const t = e.getFullYear();
  let n: string | number = e.getMonth() + 1, r: string | number = e.getDate();
  n < 10 && (n = '0' + n);
  r < 10 && (r = '0' + r);
  let a: string | number = e.getHours(), i: string | number = e.getMinutes(), o: string | number = e.getSeconds(), s: string | number = e.getMilliseconds();
  a < 10 && (a = '0' + a);
  i < 10 && (i = '0' + i);
  o < 10 && (o = '0' + o);
  s < 10 && (o = '0' + s);
  return String(t) + n + r + a + i + o;
}
