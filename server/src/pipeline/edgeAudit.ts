// 边展开审计：把 1.0 源边与 2.0 目标边做对照，发布前确认分支语义
// 说明：转换过程中网关会展开为「并行 + 聚合」、数据依赖会补边、不可达历史节点会被剪枝，
// 因此目标边数量通常与源边不同；这里明确区分「匹配 / 新增 / 移除」三类，避免误判。
import type { NodeMapping } from '../types';

export interface EdgeAuditRow {
  kind: 'matched' | 'added' | 'removed';
  sourceEdgeId: string | null;
  sourceEdge: string | null;
  targetEdgeId: string | null;
  targetEdge: string | null;
  note: string;
}

export interface EdgeAudit {
  sourceEdgeCount: number;
  targetEdgeCount: number;
  matched: number;
  added: number;
  removed: number;
  rows: EdgeAuditRow[];
  truncated: boolean;
}

const MAX_ROWS = 400;

function asObj(v: unknown): any {
  if (!v) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return typeof v === 'object' ? v : null;
}

function sourceNodeLabel(n: any): string {
  if (!n) return '未知节点';
  const title = n?.properties?.nodeBase?.title ?? n?.title ?? n?.name ?? n?.code;
  const code = n?.properties?.nodeBase?.code ?? n?.code ?? n?.id;
  return title && code && title !== code ? `${title}（${code}）` : String(title ?? code ?? n?.id ?? '未知节点');
}

function targetNodeLabel(n: any): string {
  if (!n) return '未知节点';
  return String(n?.name ?? n?.data?.name ?? n?.id ?? '未知节点');
}

/**
 * @param sourceJson 1.0 流程 JSON（对象或字符串）
 * @param dsl 2.0 DSL（对象）
 * @param mappings 节点映射（sourceNodeId → targetNodeId）
 */
export function buildEdgeAudit(sourceJson: unknown, dsl: unknown, mappings: Array<NodeMapping | any>): EdgeAudit {
  const src = asObj(sourceJson) ?? {};
  const tgt = asObj(dsl) ?? {};
  const srcNodes: any[] = Array.isArray(src.nodes) ? src.nodes : [];
  const srcEdges: any[] = Array.isArray(src.edges) ? src.edges : [];
  const tgtNodes: any[] = Array.isArray(tgt.nodes) ? tgt.nodes : [];
  const tgtEdges: any[] = Array.isArray(tgt.edges) ? tgt.edges : [];

  const srcById = new Map<string, any>(srcNodes.map(n => [String(n.id), n]));
  const tgtById = new Map<string, any>(tgtNodes.map(n => [String(n.id), n]));

  const nodeMap = new Map<string, string>();
  for (const m of mappings ?? []) {
    if (m?.sourceNodeId && m?.targetNodeId) nodeMap.set(String(m.sourceNodeId), String(m.targetNodeId));
  }

  const sEdgeKey = (e: any) => `${String(e.sourceNodeId ?? e.source)}->${String(e.targetNodeId ?? e.target)}`;
  const tEdgeKey = (e: any) => `${String(e.source)}->${String(e.target)}`;

  const tgtEdgeIndex = new Map<string, any>();
  for (const e of tgtEdges) tgtEdgeIndex.set(tEdgeKey(e), e);

  const rows: EdgeAuditRow[] = [];
  const consumed = new Set<string>();
  let matched = 0;
  let removed = 0;

  for (const se of srcEdges) {
    const sid = String(se.sourceNodeId ?? se.source ?? '');
    const tid = String(se.targetNodeId ?? se.target ?? '');
    const sLabel = `${sourceNodeLabel(srcById.get(sid))} → ${sourceNodeLabel(srcById.get(tid))}`;
    const mS = nodeMap.get(sid);
    const mT = nodeMap.get(tid);

    if (mS && mT) {
      const key = `${mS}->${mT}`;
      const te = tgtEdgeIndex.get(key);
      if (te) {
        consumed.add(key);
        matched++;
        rows.push({
          kind: 'matched',
          sourceEdgeId: se.id ?? null, sourceEdge: sLabel,
          targetEdgeId: te.id ?? null, targetEdge: `${targetNodeLabel(tgtById.get(mS))} → ${targetNodeLabel(tgtById.get(mT))}`,
          note: se.label || se.type ? `源边标注：${[se.type, se.label].filter(Boolean).join(' / ')}` : '控制流已对应',
        });
      } else {
        removed++;
        rows.push({
          kind: 'removed',
          sourceEdgeId: se.id ?? null, sourceEdge: sLabel,
          targetEdgeId: null, targetEdge: null,
          note: '两端节点已映射，但目标 DSL 无对应连线：可能被网关展开、聚合旁路或剪枝替换，请对照画布确认分支语义',
        });
      }
    } else {
      removed++;
      rows.push({
        kind: 'removed',
        sourceEdgeId: se.id ?? null, sourceEdge: sLabel,
        targetEdgeId: null, targetEdge: null,
        note: '端点未映射到 2.0（不可达/历史节点或已清理），该源边不会出现在目标工作流',
      });
    }
  }

  let added = 0;
  for (const te of tgtEdges) {
    const key = tEdgeKey(te);
    if (consumed.has(key)) continue;
    added++;
    const sNode = tgtById.get(String(te.source));
    const tNode = tgtById.get(String(te.target));
    const involvesGw = [sNode?.type, tNode?.type].some(t => t === 'parallel' || t === 'aggregate');
    rows.push({
      kind: 'added',
      sourceEdgeId: null, sourceEdge: null,
      targetEdgeId: te.id ?? null, targetEdge: `${targetNodeLabel(sNode)} → ${targetNodeLabel(tNode)}`,
      note: involvesGw ? '网关展开新增（并行/聚合）' : '转换新增（数据依赖/兜底连线），源流程无直接对应边',
    });
  }

  // 排序：移除 > 新增 > 匹配，便于优先检查风险项
  const order: Record<EdgeAuditRow['kind'], number> = { removed: 0, added: 1, matched: 2 };
  rows.sort((a, b) => order[a.kind] - order[b.kind]);

  return {
    sourceEdgeCount: srcEdges.length,
    targetEdgeCount: tgtEdges.length,
    matched, added, removed,
    rows: rows.slice(0, MAX_ROWS),
    truncated: rows.length > MAX_ROWS,
  };
}
