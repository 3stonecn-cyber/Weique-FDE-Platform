// ============================================================
// 发布说明自动摘要（纯函数 + 版本对比）
//  - 发布时：对比上一版本 DSL，生成 ≤200 字发布说明，随 publish 一并写入 2.0
//  - 历史版本：平台未填写发布说明时，按版本 DSL 与上一版对比生成只读摘要（不写平台）
// ============================================================
export interface VersionSummaryMeta {
  /** 当前版本号（发布前未知时为空） */
  versionNumber?: number | null;
  /** 上一版本号，用于“较 v6”措辞 */
  previousVersionNumber?: number | null;
}

interface DslLike { nodes?: unknown[]; edges?: unknown[] }

function asDsl(v: unknown): DslLike | null {
  return v && typeof v === 'object' && Array.isArray((v as DslLike).nodes) ? v as DslLike : null;
}

function nodeLabel(n: any): string {
  const name = String(n?.name ?? n?.data?.label ?? n?.data?.name ?? n?.id ?? '节点').trim();
  return name.length > 18 ? `${name.slice(0, 18)}…` : name;
}

function edgeId(e: any, i: number): string {
  return String(e?.id ?? `${e?.source ?? e?.from ?? ''}->${e?.target ?? e?.to ?? ''}#${i}`);
}

function nodeSignature(n: any): string {
  // 名称/类型/配置任一变化都视为“调整”；提示词、模型参数等都在 data 里
  return JSON.stringify([n?.name ?? '', n?.type ?? '', n?.data ?? null]);
}

function typeLabel(type: string): string {
  const map: Record<string, string> = {
    llm: 'LLM', human: '人工确认', doc_render: '文书渲染', api: '接口调用',
    script: '脚本', condition: '条件判断', reply: '回复', loop: '循环',
  };
  return map[type] ?? '';
}

function clamp200(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= 200 ? t : `${t.slice(0, 197)}…`;
}

function namesBrief(labels: string[]): string {
  if (!labels.length) return '';
  const shown = labels.slice(0, 2).map(l => `「${l}」`).join('、');
  return labels.length > 2 ? `${shown}等 ${labels.length} 个` : shown;
}

/**
 * 根据当前 DSL 与上一版本 DSL 生成发布说明。
 * 无上一版时输出首个版本概况；无法解析 DSL 时返回空串（调用方不写发布说明）。
 */
export function summarizeVersionDsl(currentRaw: unknown, previousRaw: unknown, meta: VersionSummaryMeta = {}): string {
  const current = asDsl(currentRaw);
  if (!current) return '';
  const nodes = current.nodes as any[];
  const edges = Array.isArray(current.edges) ? current.edges : [];
  const head = `自动摘要：${nodes.length} 节点 / ${edges.length} 连线`;
  const previous = asDsl(previousRaw);

  if (!previous) {
    const counts = new Map<string, number>();
    for (const n of nodes) {
      const label = typeLabel(String(n?.type ?? ''));
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const parts = [...counts.entries()].slice(0, 3).map(([label, n]) => `${n} 个${label}`);
    return clamp200(`${head}${parts.length ? `；含 ${parts.join('、')}` : ''}。`);
  }

  const prevNodes = previous.nodes as any[];
  const prevEdges = Array.isArray(previous.edges) ? previous.edges : [];
  const curById = new Map(nodes.map(n => [String(n?.id ?? ''), n]));
  const prevById = new Map(prevNodes.map(n => [String(n?.id ?? ''), n]));
  const added = nodes.filter(n => !prevById.has(String(n?.id ?? ''))).map(nodeLabel);
  const removed = prevNodes.filter(n => !curById.has(String(n?.id ?? ''))).map(nodeLabel);
  const changed: string[] = [];
  for (const [id, n] of curById) {
    const p = prevById.get(id);
    if (p && nodeSignature(p) !== nodeSignature(n)) changed.push(nodeLabel(n));
  }

  const prevEdgeIds = new Set(prevEdges.map(edgeId));
  const curEdgeIds = new Set(edges.map(edgeId));
  let addedEdges = 0;
  for (const id of curEdgeIds) if (!prevEdgeIds.has(id)) addedEdges++;
  let removedEdges = 0;
  for (const id of prevEdgeIds) if (!curEdgeIds.has(id)) removedEdges++;

  if (!added.length && !removed.length && !changed.length && !addedEdges && !removedEdges) {
    return clamp200(`${head}；与上一版一致，内容未变更。`);
  }

  const bits: string[] = [];
  if (added.length) bits.push(`新增 ${added.length} 个节点（${namesBrief(added)}）`);
  if (removed.length) bits.push(`移除 ${removed.length} 个（${namesBrief(removed)}）`);
  if (changed.length) bits.push(`调整 ${changed.length} 个节点配置${changed.length <= 2 ? `（${namesBrief(changed)}）` : ''}`);
  if (addedEdges || removedEdges) {
    const delta = (edges.length - prevEdges.length) || (addedEdges - removedEdges);
    bits.push(`连线 ${delta > 0 ? '+' : ''}${delta}`);
  }
  const prevNo = meta.previousVersionNumber != null ? ` v${meta.previousVersionNumber}` : '上一版';
  return clamp200(`${head}；较${prevNo}：${bits.join('；')}。`);
}
