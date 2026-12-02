// 2.0 LLM 配置相似度匹配：规范化 → 精确/包含 → 分词重叠（带数字段惩罚）
// 自动复用阈值 LLM_AUTO_THRESHOLD：仅「精确（100）」或「包含（85）」可自动复用，
// 分词重叠（≤84）只用于候选排序，避免 deepseek-r1 与 deepseek-32b 之类被误配。
import type { LlmConfig20 } from '../api20';

export interface LlmCandidate20 {
  id: string;
  name: string;
  modelName: string;
  score: number;
}

/** 自动复用的最低相似度分数 */
export const LLM_AUTO_THRESHOLD = 85;

export function norm(x: unknown): string {
  return String(x ?? '').toLowerCase()
    .replace(/[\s\-_\.·•/\\]+/g, '')
    .replace(/[（）()【】\[\]{}'"“”‘’]/g, '');
}

function tokens(s: string): string[] {
  return s.match(/[a-z]+|\d+|[\u4e00-\u9fa5]+/g) ?? [];
}

/** 两个模型标识（1.0 模型名/编码 vs 2.0 配置名/modelName）的相似度分数 0-100 */
export function llmScore(a: unknown, b: unknown): number {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 100;
  // 包含：如 YiTian ⊂ TuringYitian-32B、doubao-seed-1-8 ⊂ doubao-seed-1-8-251228
  if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) return 85;
  const tx = tokens(x), ty = tokens(y);
  if (!tx.length || !ty.length) return 0;
  const common = new Set<string>();
  for (const t of tx) if (t.length >= 3 && ty.includes(t)) common.add(t);
  for (const t of tx) {
    if (t.length < 3) continue;
    for (const u of ty) if (u.length >= 3 && (u.includes(t) || t.includes(u))) common.add(t);
  }
  if (!common.size) return 0;
  let score = 50 + 30 * (common.size / Math.max(1, Math.min(tx.length, ty.length)));
  // 数字段不同（32b vs 8b、r1 vs 32b）→ 视为不同模型，大幅降分
  const dx = (x.match(/\d+/g) ?? []).join('');
  const dy = (y.match(/\d+/g) ?? []).join('');
  if (dx && dy && dx !== dy) score -= 40;
  // 分词重叠封顶 84：低于自动复用阈值，仅参与候选排序
  return Math.max(0, Math.round(Math.min(score, 84)));
}

/** 在 2.0 配置列表中为 1.0 模型打分，返回带分数候选（降序，同分优先短名，避免命中“专项配置”） */
export function scoreLlmCandidates(v10Model: string, v20Configs: LlmConfig20[], limit = 30): LlmCandidate20[] {
  return v20Configs
    .map(l => ({
      id: l.id,
      name: String(l.name ?? ''),
      modelName: String(l.modelName ?? ''),
      score: Math.max(llmScore(v10Model, l.modelName), llmScore(v10Model, l.name)),
    }))
    .sort((a, b) => (b.score - a.score) || (a.name.length - b.name.length))
    .slice(0, limit);
}
