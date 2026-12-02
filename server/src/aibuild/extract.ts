// ============================================================
// 需求优化结果抽取：优先按标记截取；缺失时启发式截掉思维链
// ============================================================
const BEGIN = '<<<REQ_OPTIMIZE_BEGIN>>>';
const END = '<<<REQ_OPTIMIZE_END>>>';

export interface ExtractOptimizedResult {
  text: string;
  mode: 'markers' | 'heuristic' | 'raw';
}

/** 去掉推理模型常见的思维链尾巴 */
function trimCoT(body: string): string {
  const re = /\n(?:这个符合|检查[「“"]?|我们需要|所以(?:可以)?[，。]?|综上|让我们|分析一下|首先[，,]我|注意[:：]|等等)/;
  const m = body.search(re);
  return (m > 0 ? body.slice(0, m) : body).trim();
}

export function extractOptimized(raw: string): ExtractOptimizedResult {
  const t = String(raw || '');
  const mi = t.indexOf(BEGIN);
  const mj = t.indexOf(END);
  if (mi >= 0 && mj > mi) {
    return { text: t.slice(mi + BEGIN.length, mj).trim(), mode: 'markers' };
  }
  const s1 = t.indexOf('一、输入');
  const s2 = t.indexOf('**一、输入**');
  const start = s1 >= 0 ? s1 : s2;
  if (start >= 0) {
    return { text: trimCoT(t.slice(start)), mode: 'heuristic' };
  }
  return { text: t.trim(), mode: 'raw' };
}
