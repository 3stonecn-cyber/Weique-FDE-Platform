// 结构化 JSON diff：逐字段对比，长文本给出长度与相似度
export interface DiffItem {
  path: string;
  type: 'added' | 'removed' | 'changed' | 'typeChanged' | 'same';
  old?: unknown;
  new?: unknown;
  lengthOld?: number;
  lengthNew?: number;
  similarity?: number; // 0~1，长文本相似度
}

const LONG_TEXT = 60;

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (!maxLen) return 1;
  // Levenshtein（限制复杂度）
  const m = a.length, n = b.length;
  if (m * n > 40000) return 0; // 超大文本不做精确计算
  const dp: number[] = new Array(n + 1).fill(0).map((_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return 1 - dp[n] / maxLen;
}

export function diffJson(a: unknown, b: unknown, path = ''): DiffItem[] {
  const items: DiffItem[] = [];
  if (a === b) return items;

  const typeA = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
  const typeB = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;

  if (typeA !== typeB) {
    items.push({
      path: path || '(root)', type: 'typeChanged',
      old: summarize(a), new: summarize(b),
      lengthOld: typeA === 'string' ? (a as string).length : undefined,
      lengthNew: typeB === 'string' ? (b as string).length : undefined,
    });
    return items;
  }

  if (typeA === 'string') {
    const sa = a as string, sb = b as string;
    const item: DiffItem = { path: path || '(root)', type: 'changed', old: sa, new: sb };
    if (sa.length > LONG_TEXT || sb.length > LONG_TEXT) {
      item.lengthOld = sa.length;
      item.lengthNew = sb.length;
      item.similarity = Number(similarity(sa, sb).toFixed(3));
    }
    items.push(item);
    return items;
  }
  if (typeA === 'number' || typeA === 'boolean' || typeA === 'null') {
    items.push({ path: path || '(root)', type: 'changed', old: a, new: b });
    return items;
  }

  if (typeA === 'array') {
    const aa = a as unknown[], ab = b as unknown[];
    const len = Math.max(aa.length, ab.length);
    for (let i = 0; i < len; i++) {
      const p = `${path}[${i}]`;
      if (i >= aa.length) items.push({ path: p, type: 'added', old: undefined, new: ab[i] });
      else if (i >= ab.length) items.push({ path: p, type: 'removed', old: aa[i], new: undefined });
      else items.push(...diffJson(aa[i], ab[i], p));
    }
    return items;
  }

  // object
  const oa = a as Record<string, unknown>, ob = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(oa), ...Object.keys(ob)]);
  for (const k of [...keys].sort()) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in oa)) items.push({ path: p, type: 'added', old: undefined, new: ob[k] });
    else if (!(k in ob)) items.push({ path: p, type: 'removed', old: oa[k], new: undefined });
    else items.push(...diffJson(oa[k], ob[k], p));
  }
  return items;
}

export function summarize(v: unknown): unknown {
  if (typeof v === 'string' && v.length > 120) return v.slice(0, 120) + `…(${v.length}字符)`;
  if (typeof v === 'object' && v !== null) {
    const s = JSON.stringify(v);
    return s.length > 120 ? s.slice(0, 120) + `…(${s.length}字符)` : v;
  }
  return v;
}

export function diffSummary(items: DiffItem[]): { added: number; removed: number; changed: number; typeChanged: number; total: number } {
  return {
    added: items.filter(i => i.type === 'added').length,
    removed: items.filter(i => i.type === 'removed').length,
    changed: items.filter(i => i.type === 'changed').length,
    typeChanged: items.filter(i => i.type === 'typeChanged').length,
    total: items.length,
  };
}
