// 脚本签名转换：function name(p1,p2){...} → function main({p1,p2}){...}
// 以及 2.0 输出契约：main 的 return 必须是对象，且包含 outputParams 中的字段（如 response）。
export interface ScriptParsed {
  params: string[];
  body: string;
  isMainDestructured: boolean;
}

/** 解析 1.0 脚本：提取函数参数与函数体 */
export function parseScript(script: string): ScriptParsed | null {
  if (!script) return null;
  const s = script.trim();
  const mainDestructured = s.match(/^\s*function\s+main\s*\(\s*\{([^}]*)\}\s*\)\s*\{([\s\S]*)\}\s*$/);
  if (mainDestructured) {
    const params = mainDestructured[1].split(',').map(p => p.trim()).filter(Boolean);
    return { params, body: mainDestructured[2], isMainDestructured: true };
  }
  const m = s.match(/^\s*function\s+(\w+)?\s*\(\s*([^)]*)\s*\)\s*\{([\s\S]*)\}\s*$/);
  if (!m) return null;
  const params = m[2].split(',').map(p => p.trim()).filter(Boolean);
  return { params, body: m[3], isMainDestructured: false };
}

/** 生成 2.0 main 函数（解构参数） */
export function toMainFunction(script: string): { script: string; params: string[] } | null {
  const parsed = parseScript(script);
  if (!parsed) return null;
  if (parsed.isMainDestructured) return { script, params: parsed.params };
  return {
    script: `function main({${parsed.params.join(', ')}}){\n${parsed.body}\n}`,
    params: parsed.params,
  };
}

/** 箭头函数 / 匿名函数兜底 */
export function tryNormalizeScript(script: string): { script: string; params: string[] } | null {
  const main = toMainFunction(script);
  if (main) return main;
  // 无 function 关键字时包一层
  return { script: `function main({}){\n${script}\n}`, params: [] };
}

interface ReturnSpan {
  start: number;      // return 关键字位置
  end: number;        // 整个 return 语句结束位置（含分号，不含右侧花括号）
  exprStart: number;
  exprEnd: number;
  bare: boolean;
  alreadyWrapped: boolean;
}

/**
 * 让 main 的 return 与 2.0 outputParams 对齐。
 * 1.0 脚本通常 `return str.replace(...)`，2.0 检查器要求 `return { response: ... }`。
 * 只处理 main 函数体内（含 if/for 等块）的 return，不触碰嵌套函数内的 return。
 */
export function ensureObjectReturn(script: string, key = 'response'): { script: string; returns: number; wrapped: number } {
  const spans = findMainReturns(script);
  if (spans.length === 0) {
    // 没有 return：补一个空对象返回，避免 2.0 检查器报「缺少 response」
    const m = script.match(/^(function\s+main\s*\([^)]*\)\s*\{)([\s\S]*)(\}\s*)$/);
    if (m) {
      return { script: `${m[1]}${m[2]}\n  return { ${key}: '' };\n${m[3]}`, returns: 1, wrapped: 1 };
    }
    return { script, returns: 0, wrapped: 0 };
  }
  let wrapped = 0;
  let out = script;
  // 从后往前替换，避免位置偏移
  for (const sp of [...spans].sort((a, b) => b.start - a.start)) {
    if (sp.alreadyWrapped) continue;
    const expr = out.slice(sp.exprStart, sp.exprEnd).trim();
    const replacement = expr
      ? `return { ${key}: (${expr}) };`
      : `return { ${key}: '' };`;
    out = out.slice(0, sp.start) + replacement + out.slice(sp.end);
    wrapped++;
  }
  return { script: out, returns: spans.length, wrapped };
}

/** 扫描 main 函数体内的 return（跳过字符串/注释/嵌套函数） */
function findMainReturns(script: string): ReturnSpan[] {
  const spans: ReturnSpan[] = [];
  const n = script.length;
  let i = 0;
  let fnDepth = 0;
  let pendingFn = false;
  let pendingParen = 0;
  const stack: Array<'fn' | 'block'> = [];

  const resetPendingOnLineEnd = () => {
    // 箭头函数的表达式体没有花括号：遇到语句结束就取消 pending
    if (pendingFn && pendingParen === 0) pendingFn = false;
  };

  while (i < n) {
    const ch = script[i];
    const next = script[i + 1];

    if (ch === '/' && next === '/') {
      const e = script.indexOf('\n', i + 2);
      if (e < 0) break;
      i = e; // 保留换行，交给主循环处理
      resetPendingOnLineEnd();
      continue;
    }
    if (ch === '/' && next === '*') {
      const e = script.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(script, i);
      continue;
    }
    if (ch === '=' && next === '>') {
      pendingFn = true;
      pendingParen = 0;
      i += 2;
      continue;
    }
    if (ch === '(') {
      if (pendingFn) pendingParen++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (pendingFn && pendingParen > 0) pendingParen--;
      i++;
      continue;
    }
    if (ch === '{') {
      const kind: 'fn' | 'block' = pendingFn && pendingParen === 0 ? 'fn' : 'block';
      stack.push(kind);
      if (kind === 'fn') {
        fnDepth++;
        pendingFn = false;
      }
      i++;
      continue;
    }
    if (ch === '}') {
      const kind = stack.pop();
      if (kind === 'fn') fnDepth--;
      i++;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      resetPendingOnLineEnd();
      i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(script[j])) j++;
      const word = script.slice(i, j);
      if (word === 'function') {
        pendingFn = true;
        pendingParen = 0;
      } else if (word === 'return' && fnDepth === 1) {
        const sp = parseReturn(script, j);
        spans.push(sp);
        i = sp.end;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
  return spans;
}

function skipString(s: string, start: number): number {
  const quote = s[start];
  let i = start + 1;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === quote) return i + 1;
    i++;
  }
  return s.length;
}

function parseReturn(s: string, afterKeyword: number): ReturnSpan {
  let i = afterKeyword;
  while (i < s.length && /\s/.test(s[i])) i++;
  const start = afterKeyword - 'return'.length;

  if (i >= s.length || s[i] === ';' || s[i] === '}') {
    return { start, end: i < s.length && s[i] === ';' ? i + 1 : i, exprStart: i, exprEnd: i, bare: true, alreadyWrapped: false };
  }

  const exprStart = i;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let exprEnd = i;
  let end = s.length;

  while (i < s.length) {
    const ch = s[i];
    if (ch === '/' && s[i + 1] === '/') {
      const e = s.indexOf('\n', i + 2);
      i = e < 0 ? s.length : e;
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? s.length : e + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(s, i);
      exprEnd = i;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '{') brace++;
    else if (ch === '}') {
      if (paren === 0 && bracket === 0 && brace === 0) {
        exprEnd = i;
        end = i;
        break;
      }
      brace--;
    } else if ((ch === ';' || ch === '\n') && paren === 0 && bracket === 0 && brace === 0) {
      // 换行只有在表达式看起来已结束时才终止（避免截断跨行表达式）
      const lastSignificant = s.slice(exprStart, i).trimEnd().slice(-1);
      const continues = ch === '\n' && /[+\-*/%=&|?:,.(\[{!~<>^]/.test(lastSignificant);
      if (!continues) {
        exprEnd = i;
        end = ch === ';' ? i + 1 : i;
        break;
      }
    }
    i++;
    if (paren === 0 && bracket === 0 && brace === 0) exprEnd = i;
  }

  const expr = s.slice(exprStart, exprEnd).trim();
  const alreadyWrapped = isObjectWithKey(expr, 'response');
  return { start, end, exprStart, exprEnd, bare: expr.length === 0, alreadyWrapped };
}

/** 判断表达式是否为「已包含指定顶层 key 的对象字面量」 */
function isObjectWithKey(expr: string, key: string): boolean {
  const t = expr.trim();
  if (!t.startsWith('{')) return false;
  // 找到与首个 { 匹配的 }，且其后没有其它内容
  let depth = 0;
  let end = -1;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(t, i) - 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end !== t.length - 1) return false;
  // 扫描顶层 key
  depth = 0;
  let i = 1;
  while (i < end) {
    const ch = t[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(t, i); continue; }
    if (ch === '{' || ch === '[' || ch === '(') { depth++; i++; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; i++; continue; }
    if (depth === 0 && /[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < end && /[A-Za-z0-9_$]/.test(t[j])) j++;
      const word = t.slice(i, j);
      let k = j;
      while (k < end && /\s/.test(t[k])) k++;
      if (word === key && t[k] === ':') return true;
      i = j;
      continue;
    }
    i++;
  }
  return false;
}
