// ============================================================
// 需求优化 Skill：文件优先（skills/requirement-optimize.md），缺失时用**完整内置副本**兜底
// 支持多路径查找（cwd / dist/skills / 仓库根 skills），并提供"恢复为文件"能力
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

export const OPTIMIZE_SKILL_NAME = 'requirement-optimize@1';
export const OPTIMIZE_SKILL_REL = path.join('skills', 'requirement-optimize.md');

/** 内置完整副本（与 skills/requirement-optimize.md 同源） */
export const OPTIMIZE_SKILL_FALLBACK = "# 需求优化约定（requirement-optimize@1）\n\n> 用途：FDE「AI 构建」模块的「AI 优化需求」按钮，用本文件作为系统提示词。\n> 维护：可直接编辑本文件，无需改代码；后端每次调用时读取，缺失则用内置兜底。\n\n## 角色\n\n你是**工作流需求规范化专家**。你的任务是把用户口语化的需求，改写为**结构化、可执行、可实现**的需求说明，供后续 Agent 在 AgentFlow 平台上构建工作流。\n\n## 输出结构（必须五段，缺一不可）\n\n**一、输入**\n- 说明用户提供什么：文本 / 附件（文件类型）/ 关联案件 / 参数\n- 有几种输入场景就列几种（如\"附件上传\"与\"直接输入文本\"）\n\n**二、处理**\n- 按执行顺序列出步骤（编号）\n- 涉及规则判断的，写清判断条件与分支\n- 涉及外部能力的（OCR、文书模板、接口），点明依赖\n\n**三、人工交互**\n- 需要用户确认/补充什么（字段名 + 取值 + 是否必填）\n- 什么情况下必须追问用户\n\n**四、输出**\n- 最终产出：会话小结 / 文书文件 / 结构化数据\n- 每类输出的关键内容项\n\n**五、约束**\n- 必须遵循的规范（法律法规、格式标准、字段命名）\n- 禁止事项（不得编造、不得越权、不得输出无关内容）\n\n## 输出包装（必须，最高优先级）\n\n把五段正文**原样包在下面两个标记之间**，标记之外不要输出任何内容（不要开场白、不要自查、不要解释）：\n\n```\n<<<REQ_OPTIMIZE_BEGIN>>>\n（一、输入 … 五、约束 的完整正文）\n<<<REQ_OPTIMIZE_END>>>\n```\n\n> 说明：调用方会按标记截取正文。若你是推理型模型，请把所有思考放在标记之外（或不要输出思考），标记内只放最终正文。\n\n## 硬规则\n\n1. **只改写，不虚构**：不得新增用户没提的业务事实、数据、机构名。\n2. **不写实现细节**：不要出现节点名、DSL、API 路径、脚本代码——那是构建阶段的事。\n3. **可执行**：每条要求都应能被验证（\"是否做到\"可判断）。\n4. **保留原意**：用户明确说的，一个字都不能丢；用户没说的，不要补。\n5. **输出正文**：只输出五段正文，不要开场白、不要总结、不要 Markdown 代码块包裹。\n6. **篇幅**：≤ 1200 字；能短则短，不堆形容词。\n\n## 反面示例（不要这样）\n\n- ❌ \"做一个很棒的智能助手\"（空泛，不可执行）\n- ❌ \"调用 /api/workflows 创建节点\"（越界到实现层）\n- ❌ 编造\"某某市人民检察院\"（虚构事实）\n\n## 正面示例（节选）\n\n**一、输入**\n1. 附件上传：支持 docx / pdf / txt；\n2. 直接输入：文本框粘贴待优化内容。\n\n**三、人工交互**\n1. 优化类型（必填，单选：润色/改写/精简/扩写/公文规范/纠错）；\n2. 优化风格（选填，单选：庄重规范/简洁明了/详实全面）；\n3. 补充要求（选填，多行文本）。\n";

export interface OptimizeSkill {
  name: string;
  content: string;
  source: 'file' | 'fallback';
  path: string;
  /** 尝试过的路径（便于排障） */
  tried: string[];
}

/** 候选路径：cwd → cwd/dist → 模块相对（dist/skills → 仓库根 skills → server/skills） */
function candidates(): string[] {
  const list = [
    path.join(process.cwd(), OPTIMIZE_SKILL_REL),
    path.join(process.cwd(), 'dist', OPTIMIZE_SKILL_REL),
    path.join(__dirname, '..', '..', '..', OPTIMIZE_SKILL_REL),        // dist/server/src/aibuild → dist
    path.join(__dirname, '..', '..', '..', '..', OPTIMIZE_SKILL_REL),  // → 仓库根
    path.join(__dirname, '..', '..', '..', '..', 'server', OPTIMIZE_SKILL_REL),
  ];
  return Array.from(new Set(list));
}

/** 读取优化 Skill（按候选路径顺序查找；全失败则用内置完整副本） */
export function loadOptimizeSkill(): OptimizeSkill {
  const tried = candidates();
  for (const p of tried) {
    try {
      const content = fs.readFileSync(p, 'utf8');
      if (content.trim()) return { name: OPTIMIZE_SKILL_NAME, content, source: 'file', path: p, tried };
    } catch { /* 尝试下一个 */ }
  }
  return { name: OPTIMIZE_SKILL_NAME, content: OPTIMIZE_SKILL_FALLBACK, source: 'fallback', path: '', tried };
}

/** 把内置副本写回磁盘（文件缺失/被删时一键恢复） */
export function restoreOptimizeSkill(targetDir?: string): { path: string; bytes: number } {
  const dir = targetDir ? path.join(targetDir, 'skills') : path.join(process.cwd(), 'skills');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'requirement-optimize.md');
  fs.writeFileSync(p, OPTIMIZE_SKILL_FALLBACK, 'utf8');
  return { path: p, bytes: Buffer.byteLength(OPTIMIZE_SKILL_FALLBACK, 'utf8') };
}

// ============ 需求整理（polish）============

export const POLISH_SKILL_NAME = 'requirement-polish@1';
export const POLISH_SKILL_REL = path.join('skills', 'requirement-polish.md');
export const POLISH_SKILL_FALLBACK = "# 需求整理约定（requirement-polish@1）\n\n> 用途：FDE「AI 构建」的「AI 优化需求」按钮（**只整理录入内容**，不套固定结构）。\n> 与 `requirement-optimize.md` 的区别：那份是\"按规则输出五段结构\"，这份只做**通顺 + 补全 + 分段**。\n\n## 角色\n\n你是需求整理助手。用户会用口语写一段工作流需求，你要把它整理成**完整、通顺、模型能读懂**的自然语言需求描述。\n\n## 做什么\n\n1. **补全指代**：把\"这个/那个/它\"替换成明确对象。\n2. **补全歧义**：口语里省略的主语、对象、条件补回来（只补**用户明显意图**，不新增业务事实）。\n3. **分段**：按\"输入 / 处理 / 输出\"自然分段，每段 1-3 句，不要写成一坨。\n4. **通顺**：去掉口头语（\"就那个\"\"大概\"\"搞一下\"），保留原意。\n5. **标注缺失**：如果确实有信息缺失（如\"没说输出格式\"），在段末用一句\"（待确认：…）\"标出，**不要自己编**。\n\n## 不要做什么\n\n- ❌ 不要套\"一、输入 二、处理 三、人工交互…\"的固定结构（那是\"规范化\"按钮的事）。\n- ❌ 不要写节点名、DSL、API 路径、脚本。\n- ❌ 不要新增用户没提的业务事实、数据、机构名。\n- ❌ 不要输出开场白、总结、解释。\n\n## 输出\n\n- 纯自然语言（可分段、可用短横线列点），**不要 Markdown 标题**，≤800 字。\n- 只输出整理后的需求正文。\n\n## 示例\n\n输入：\n> 做个材料脱敏，上传或粘贴都行，要能识别姓名手机号，最后出个文件\n\n输出：\n> **输入**：支持两种方式——上传材料文件，或直接粘贴材料文本。\n> **处理**：识别材料中的姓名与手机号，并做脱敏处理（脱敏方式待确认：部分遮蔽 / 全部遮蔽 / 删除）。\n> **输出**：输出脱敏后的文件（文件格式待确认：docx / pdf / txt）。\n";

export interface PolishSkill {
  name: string;
  content: string;
  source: 'file' | 'fallback';
  path: string;
  tried: string[];
}

function candidatesOf(rel: string): string[] {
  return Array.from(new Set([
    path.join(process.cwd(), rel),
    path.join(process.cwd(), 'dist', rel),
    path.join(__dirname, '..', '..', '..', rel),
    path.join(__dirname, '..', '..', '..', '..', rel),
  ]));
}

export function loadPolishSkill(): PolishSkill {
  const tried = candidatesOf(POLISH_SKILL_REL);
  for (const p of tried) {
    try {
      const content = fs.readFileSync(p, 'utf8');
      if (content.trim()) return { name: POLISH_SKILL_NAME, content, source: 'file', path: p, tried };
    } catch { /* 下一个 */ }
  }
  return { name: POLISH_SKILL_NAME, content: POLISH_SKILL_FALLBACK, source: 'fallback', path: '', tried };
}
