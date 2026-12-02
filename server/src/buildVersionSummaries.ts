// ============================================================
// 版本 DSL 读取与自动摘要编排（IO 层）
//  - 版本 DSL 只读且不可变，详情按 workflowId+versionId 做进程内缓存，避免重复拉取
//  - 只为缺失发布说明的版本求摘要，并发受限
// ============================================================
import { getWorkflowVersionDetail } from './api20';
import { summarizeVersionDsl } from './buildReleaseNotes';

// ---------- 版本详情读取（缓存） ----------
const dslCache = new Map<string, unknown | null>();

async function fetchVersionDsl(workflowId: string, versionId: string): Promise<unknown | null> {
  const key = `${workflowId}:${versionId}`;
  if (dslCache.has(key)) return dslCache.get(key) ?? null;
  try {
    const d = await getWorkflowVersionDetail(workflowId, versionId);
    let dsl: unknown = d?.dslContent ?? null;
    if (typeof dsl === 'string') {
      try { dsl = JSON.parse(dsl); } catch { dsl = null; }
    }
    dslCache.set(key, dsl);
    return dsl;
  } catch {
    dslCache.set(key, null);
    return null;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export interface VersionRowLike {
  id: string;
  versionNumber: number | null;
  publishDescription?: string;
}

/**
 * 为“平台未填写发布说明”的版本批量生成自动摘要。
 * 只为必要版本拉取 DSL（当前版 + 紧随其前的版本），并发受限。
 */
export async function buildAutoVersionSummaries(
  workflowId: string,
  versions: VersionRowLike[],
  opts?: { limit?: number },
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const asc = [...versions].sort((a, b) => (a.versionNumber ?? 0) - (b.versionNumber ?? 0));
  const limit = opts?.limit ?? 20;
  const targets = asc.filter(v => !String(v.publishDescription ?? '').trim()).slice(-limit);
  if (!targets.length) return out;

  const previousOf = new Map<string, VersionRowLike | null>();
  const need = new Set<string>();
  for (const v of targets) {
    let prev: VersionRowLike | null = null;
    for (const cand of asc) {
      if ((cand.versionNumber ?? 0) >= (v.versionNumber ?? 0)) break;
      prev = cand;
    }
    previousOf.set(v.id, prev);
    need.add(v.id);
    if (prev) need.add(prev.id);
  }

  const ids = [...need];
  const fetched = await mapLimit(ids, 4, async id => [id, await fetchVersionDsl(workflowId, id)] as const);
  const dslById = new Map<string, unknown | null>(fetched);

  for (const v of targets) {
    const prev = previousOf.get(v.id) ?? null;
    const summary = summarizeVersionDsl(dslById.get(v.id) ?? null, prev ? dslById.get(prev.id) ?? null : null, {
      versionNumber: v.versionNumber,
      previousVersionNumber: prev?.versionNumber ?? null,
    });
    if (summary) out.set(v.id, summary);
  }
  return out;
}
