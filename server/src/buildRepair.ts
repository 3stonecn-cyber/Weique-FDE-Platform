// ============================================================
// M3：确定性自动修复（≤3 轮）
//  - 仅修复「有明确机械改法」的校验项；语义类问题留给人工
//  - 每轮重新校验，记录 before/after 与逐项修复动作
//  - LLM 不参与修复，避免二次臆造；所有改动可审阅
// ============================================================
import { validateBuild, normalizeChatbotStartInputs, type Dsl } from './build';
import type { BuildCheck, BuildRequirement } from './types';

export interface RepairFix { round: number; checkId: string; nodeId: string | null; action: string }
export interface RepairRound { round: number; fixes: RepairFix[]; errorCount: number; warnCount: number }
export interface RepairResult {
  requirement: BuildRequirement;
  dsl: Dsl;
  fixes: RepairFix[];
  rounds: RepairRound[];
  before: { errorCount: number; warnCount: number };
  after: { errorCount: number; warnCount: number };
  remaining: BuildCheck[];
  exhausted: boolean;   // 达到轮次上限仍有阻断错误
}

function shortHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36).slice(0, 6) || 'app';
}

function codeFromName(name: string): string {
  return `app_${shortHash(name || 'flow')}`;
}

function handleFor(type: string, index: number): string | null {
  if (type === 'human' || type === 'parallel') return 'source-0';
  if (type === 'condition') return `source-${Math.min(index, 3)}`;
  return null;
}

/** 单轮修复：只改机械可判定项 */
export function repairRound(reqIn: BuildRequirement, dslIn: Dsl, checks: BuildCheck[], round: number): { requirement: BuildRequirement; dsl: Dsl; fixes: RepairFix[] } {
  const req: BuildRequirement = structuredClone(reqIn);
  const dsl: Dsl = structuredClone(dslIn);
  const fixes: RepairFix[] = [];
  const fix = (c: BuildCheck, action: string) => {
    fixes.push({ round, checkId: c.id, nodeId: c.nodeId, action });
  };
  const byId = () => new Map(dsl.nodes.map(n => [n.id, n]));

  // 编码非法：按名称生成稳定编码
  for (const c of checks.filter(x => x.id === 'CODE_INVALID')) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{2,63}$/.test(req.code ?? '')) {
      req.code = codeFromName(req.name);
      fix(c, `编码改为 ${req.code}`);
    }
  }

  // 悬空连线：直接删除
  for (const c of checks.filter(x => x.id === 'EDGE_ENDPOINT')) {
    const ids = new Set(dsl.nodes.map(n => n.id));
    const before = dsl.edges.length;
    dsl.edges = dsl.edges.filter(e => ids.has(e.source) && ids.has(e.target));
    if (dsl.edges.length !== before) fix(c, `删除 ${before - dsl.edges.length} 条悬空连线`);
  }

  // Chatbot 开始节点缺 fileIds：平台硬校验，按生成器同款规则补齐 query + fileIds
  for (const c of checks.filter(x => x.id === 'CHATBOT_FILEIDS_MISSING')) {
    normalizeChatbotStartInputs(dsl, 'chatbot');
    fix(c, '开始节点补齐 query + fileIds 参数');
  }

  // Chatbot 误用 end：改为 reply 收尾
  for (const c of checks.filter(x => x.id === 'END_IN_CHATBOT')) {
    for (const n of dsl.nodes.filter(n => n.type === 'end')) {
      n.type = 'reply';
      n.name = n.name || '回复输出';
      n.data = { content: String(n.data?.content ?? '（流程结束）') };
      fix(c, `end 节点 ${n.id} 改为 reply 收尾`);
    }
  }

  // start 与触发器并存：删除 start 及其连线
  for (const c of checks.filter(x => x.id === 'ENTRY_DUP')) {
    const starts = dsl.nodes.filter(n => n.type === 'start').map(n => n.id);
    if (starts.length) {
      dsl.nodes = dsl.nodes.filter(n => n.type !== 'start');
      dsl.edges = dsl.edges.filter(e => !starts.includes(e.source) && !starts.includes(e.target));
      fix(c, '删除 start 节点及关联连线（触发器作为入口）');
    }
  }

  // 触发器有入边：删除指向触发器的边
  for (const c of checks.filter(x => x.id === 'TRIGGER_IN_EDGE')) {
    const triggers = new Set(dsl.nodes.filter(n => n.type === 'webhook' || n.type === 'cron').map(n => n.id));
    const before = dsl.edges.length;
    dsl.edges = dsl.edges.filter(e => !triggers.has(e.target));
    if (dsl.edges.length !== before) fix(c, `删除 ${before - dsl.edges.length} 条进入触发器的连线`);
  }

  // 多入边（aggregate 除外）：保留最后一条
  for (const c of checks.filter(x => x.id === 'MULTI_IN_EDGE' && x.nodeId)) {
    const target = c.nodeId!;
    const incoming = dsl.edges.filter(e => e.target === target);
    if (incoming.length > 1) {
      const keep = incoming[incoming.length - 1];
      dsl.edges = dsl.edges.filter(e => e.target !== target || e === keep);
      fix(c, `节点 ${target} 保留 1 条入边，删除 ${incoming.length - 1} 条`);
    }
  }

  // 人工/条件/并行出边缺 sourceHandle：按顺序补 source-N
  for (const c of checks.filter(x => x.id === 'HANDLE_MISSING')) {
    const map = byId();
    const counters = new Map<string, number>();
    let n = 0;
    for (const e of dsl.edges) {
      const src = map.get(e.source);
      if (!src || !['human', 'condition', 'parallel'].includes(src.type)) continue;
      const idx = counters.get(src.id) ?? 0;
      counters.set(src.id, idx + 1);
      if (!e.sourceHandle) {
        e.sourceHandle = handleFor(src.type, idx);
        n++;
      }
    }
    if (n) fix(c, `补齐 ${n} 条出边的 sourceHandle`);
  }

  // SELECT 选项格式：字符串转 {label,value}
  for (const c of checks.filter(x => x.id === 'OPTIONS_INVALID')) {
    let n = 0;
    for (const node of dsl.nodes.filter(x => x.type === 'human')) {
      for (const f of node.data?.formItems ?? []) {
        if (f.type !== 'SELECT' || f.staticOptions === undefined) continue;
        if (!Array.isArray(f.staticOptions)) { f.staticOptions = []; n++; continue; }
        const fixed = f.staticOptions.map((o: any) => typeof o === 'object' && o?.label && o?.value ? o : { label: String(o?.label ?? o ?? ''), value: String(o?.value ?? o ?? '') }).filter((o: any) => o.label && o.value);
        f.staticOptions = fixed.length ? fixed : [{ label: '是', value: 'yes' }, { label: '否', value: 'no' }];
        n++;
      }
    }
    if (n) fix(c, `规范化 ${n} 个 SELECT 选项数组`);
  }

  // 条件末条 ELSE：追加空 rules 分支
  for (const c of checks.filter(x => x.id === 'COND_NO_ELSE' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    const conds = n?.data?.conditions;
    if (Array.isArray(conds) && conds.length) {
      conds.push({ label: 'ELSE', rules: [] });
      fix(c, '追加 ELSE 兜底分支（rules: []）');
    }
  }

  // 非终止节点无出边：连到后续节点，或补收尾节点
  for (const c of checks.filter(x => x.id === 'NO_OUT_EDGE' && x.nodeId)) {
    const idx = dsl.nodes.findIndex(n => n.id === c.nodeId);
    const node = dsl.nodes[idx];
    if (!node) continue;
    const next = dsl.nodes.slice(idx + 1).find(n => n.id !== c.nodeId);
    if (next) {
      dsl.edges.push({ id: `e-repair-${node.id}-${next.id}`, source: node.id, target: next.id, sourceHandle: handleFor(node.type, 0), targetHandle: null });
      fix(c, `连接到下一节点 ${next.id}`);
    } else {
      const term = req.appType === 'chatbot'
        ? { id: 'reply-repair', type: 'reply', name: '回复输出', position: { x: 0, y: 0 }, data: { content: '（流程结束）' } }
        : { id: 'end-repair', type: 'end', name: '结束', position: { x: 0, y: 0 }, data: { outputs: [] } };
      dsl.nodes.push(term);
      dsl.edges.push({ id: `e-repair-${node.id}-${term.id}`, source: node.id, target: term.id, sourceHandle: handleFor(node.type, 0), targetHandle: null });
      fix(c, `补充收尾节点 ${term.id}`);
    }
  }

  // 缺少 end：末尾补 end 并连接最后一个非终止节点
  for (const c of checks.filter(x => x.id === 'END_MISSING')) {
    if (dsl.nodes.some(n => n.type === 'end')) continue;
    const end = { id: 'end-repair', type: 'end', name: '结束', position: { x: 0, y: 0 }, data: { outputs: (req.outputs ?? []).map(o => ({ name: o.name, type: 'string', value: '（流程结束）', description: o.description ?? '' })) } };
    const last = [...dsl.nodes].reverse().find(n => !['end', 'reply'].includes(n.type));
    dsl.nodes.push(end);
    if (last) dsl.edges.push({ id: `e-repair-${last.id}-end-repair`, source: last.id, target: end.id, sourceHandle: handleFor(last.type, 0), targetHandle: null });
    fix(c, '补充 end 节点并连接流程末尾');
  }

  // LLM 默认模型：有需求模型时绑定
  for (const c of checks.filter(x => x.id === 'LLM_MODEL_DEFAULT' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    if (n && req.model) {
      n.data = { ...(n.data ?? {}), model: req.model };
      fix(c, `绑定模型 ${req.model}`);
    }
  }
  // max_tokens 偏小
  for (const c of checks.filter(x => x.id === 'MAX_TOKENS' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    if (n) {
      n.data = n.data ?? {};
      n.data.modelParamValues = { ...(n.data.modelParamValues ?? {}), max_tokens: { ...(n.data.modelParamValues?.max_tokens ?? {}), value: 8192 } };
      fix(c, 'max_tokens 调整为 8192');
    }
  }
  // 文件名变量
  for (const c of checks.filter(x => x.id === 'FILENAME_VAR' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    if (n?.data) {
      n.data.outputFileName = String(n.data.outputFileName ?? '输出文书').replace(/\$\{[^}]+\}/g, '') || '输出文书';
      fix(c, '文件名改为静态值');
    }
  }
  // 模板占位符映射缺失：补齐键（值取上一节点输出引用）
  for (const c of checks.filter(x => x.id === 'TEMPLATE_FIELDS' && x.nodeId)) {
    const idx = dsl.nodes.findIndex(x => x.id === c.nodeId);
    const n = dsl.nodes[idx];
    if (!n) continue;
    const prev = [...dsl.nodes.slice(0, idx)].reverse().find(x => ['llm', 'script', 'api', 'human', 'start'].includes(x.type));
    const ref = prev ? '${' + prev.id + '.' + (prev.data?.outputParams?.[0]?.name ?? prev.data?.formItems?.[0]?.code ?? 'result') + '}' : '';
    const map = { ...(n.data?.fieldMappings ?? {}) };
    const ph: string[] = Array.isArray(n.data?.templatePlaceholders) ? n.data.templatePlaceholders : [];
    let added = 0;
    for (const p of ph) if (!(p in map)) { map[p] = ref; added++; }
    if (added) {
      n.data = { ...n.data, fieldMappings: map };
      fix(c, `补齐 ${added} 个占位符映射`);
    }
  }
  // intent 未定义类别：补「其他」兜底
  for (const c of checks.filter(x => x.id === 'INTENT_UNSET' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    if (n) {
      n.data = { ...(n.data ?? {}), intents: [{ name: '其他', description: '未识别意图' }] };
      fix(c, '补充「其他」兜底意图');
    }
  }
  // loop trackLatest
  for (const c of checks.filter(x => x.id === 'LOOP_VERSION' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    if (n) {
      n.data = { ...(n.data ?? {}), trackLatest: true };
      fix(c, 'trackLatest 设为 true');
    }
  }
  // 脚本 return 非内联：包成对象
  for (const c of checks.filter(x => x.id === 'SCRIPT_RETURN_NOT_INLINE' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    const src = String(n?.data?.script ?? '');
    const next = src.replace(/return\s+([A-Za-z_$][\w$]*)\s*;?\s*$/, 'return { response: $1 };');
    if (n && next !== src) {
      n.data = { ...n.data, script: next };
      fix(c, 'return 改为内联对象字面量');
    }
  }
  // 脚本输出键不一致：在 return 对象中补缺失键
  for (const c of checks.filter(x => x.id === 'SCRIPT_OUTPUT_MISMATCH' && x.nodeId)) {
    const n = dsl.nodes.find(x => x.id === c.nodeId);
    const src = String(n?.data?.script ?? '');
    const keys = (n?.data?.outputParams ?? []).map((o: any) => o.name);
    const m = src.match(/return\s*\{([^}]*)\}/);
    if (n && m && keys.length) {
      const existing = [...m[1].matchAll(/([A-Za-z_][\w]*)\s*:/g)].map(x => x[1]);
      const missing = keys.filter((k: string) => !existing.includes(k));
      if (missing.length) {
        const body = m[1].trim().replace(/,$/, '');
        const newBody = body ? `${body}, ${missing.map((k: string) => `${k}: ''`).join(', ')}` : missing.map((k: string) => `${k}: ''`).join(', ');
        n.data = { ...n.data, script: src.replace(m[0], `return { ${newBody} }`) };
        fix(c, `return 对象补充键 ${missing.join('、')}`);
      }
    }
  }

  return { requirement: req, dsl, fixes };
}

/** 自动修复 ≤3 轮；无实际改动时提前停止（交给人工） */
export function repairLoop(req: BuildRequirement, dsl: Dsl, maxRounds = 3): RepairResult {
  let requirement = structuredClone(req);
  let current = structuredClone(dsl);
  const first = validateBuild(requirement, current);
  const before = { errorCount: first.errorCount, warnCount: first.warnCount };
  const rounds: RepairRound[] = [];
  const allFixes: RepairFix[] = [];
  let checks = first.checks;

  for (let round = 1; round <= maxRounds; round++) {
    if (!checks.some(c => c.level === 'error')) break;
    const r = repairRound(requirement, current, checks, round);
    if (!r.fixes.length) break;
    requirement = r.requirement;
    current = r.dsl;
    allFixes.push(...r.fixes);
    const v = validateBuild(requirement, current);
    rounds.push({ round, fixes: r.fixes, errorCount: v.errorCount, warnCount: v.warnCount });
    checks = v.checks;
    if (!v.errorCount) break;
  }

  const final = validateBuild(requirement, current);
  return {
    requirement,
    dsl: current,
    fixes: allFixes,
    rounds,
    before,
    after: { errorCount: final.errorCount, warnCount: final.warnCount },
    remaining: final.checks,
    exhausted: final.errorCount > 0,
  };
}
