// 节点 id 生成：{2.0type}-{1.0code 去类型前缀}
import { CONTRACTS } from '../constants';

export function stripTypePrefix(code: string, type: string): string {
  if (!code) return '';
  const prefix = type + '_';
  if (code.startsWith(prefix)) return code.slice(prefix.length);
  const m = code.match(/^[A-Za-z]+_?(.+)$/);
  return m ? m[1] : code;
}

export function targetNodeId(code: string, type10: string, type20: string): string {
  const stripped = stripTypePrefix(code, type10);
  return `${type20}-${stripped || 'node'}`;
}

/** 建立源节点 id/code → 目标节点 id 映射（含去重） */
export function buildIdMap(nodes: Array<{ id: string; code: string; type: string }>): Map<string, string> {
  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const n of nodes) {
    const t20 = CONTRACTS.nodeMap[n.type] ?? n.type;
    let tid = targetNodeId(n.code, n.type, t20);
    if (used.has(tid)) {
      let i = 2;
      while (used.has(`${tid}-${i}`)) i++;
      tid = `${tid}-${i}`;
    }
    used.add(tid);
    map.set(n.id, tid);
  }
  return map;
}
