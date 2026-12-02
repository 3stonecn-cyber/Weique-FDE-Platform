// 变量引用重写：${bizVars.X} → ${start节点id.X}；${svcVars.NODE.response.FIELD} → ${映射id.FIELD}
import { CONTRACTS } from '../constants';

export interface RewriteEnv {
  /** 按 1.0 节点 code 查目标节点 id */
  targetIdOf: (code: string) => string | null;
  /** 按目标节点类型查输出字段名 */
  outputOf: (targetType: string) => string;
  /** 目标 start 节点 id */
  startId: string | null;
}

const VAR_RE = /\$\{((?:bizVars|svcVars|systemVars)\.[^{}]+)\}/g;

export function rewriteText(text: string, env: RewriteEnv, warnings: string[]): string {
  if (!text || typeof text !== 'string') return text;
  return text.replace(VAR_RE, (whole, inner: string) => {
    const dot = inner.indexOf('.');
    const ns = inner.slice(0, dot);
    const rest = inner.slice(dot + 1);
    // 1.0 的 bizVars / systemVars 都是流程级输入（start 入参），2.0 统一用 ${start节点id.字段}
    // 实测：2.0 无 systemVars 命名空间，未改写会导致提示词里的待翻译文本为空。
    if (ns === 'bizVars' || ns === 'systemVars') {
      if (!env.startId) {
        warnings.push(`无法重写变量 ${whole}：源流程缺少 StartNode`);
        return whole;
      }
      return `\${${env.startId}.${rest}}`;
    }
    // svcVars
    const segs = rest.split('.');
    const nodeCode = segs[0];
    const tid = env.targetIdOf(nodeCode);
    if (!tid) {
      warnings.push(`无法解析变量引用 ${whole}：未找到节点 code=${nodeCode}`);
      return whole;
    }
    let suffix = segs.slice(1);
    if (suffix[0] === 'response') {
      suffix = suffix.slice(1);
      if (suffix.length === 0) {
        const type = tid.split('-')[0];
        return `\${${tid}.${env.outputOf(type)}}`;
      }
      return `\${${tid}.${suffix.join('.')}}`;
    }
    if (suffix.length === 0) {
      warnings.push(`变量引用 ${whole} 未指定输出字段，保留原样`);
      return whole;
    }
    return `\${${tid}.${suffix.join('.')}}`;
  });
}

/** 深度重写对象/数组中的所有字符串 */
export function rewriteDeep(obj: unknown, env: RewriteEnv, warnings: string[]): unknown {
  if (typeof obj === 'string') return rewriteText(obj, env, warnings);
  if (Array.isArray(obj)) return obj.map(v => rewriteDeep(v, env, warnings));
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = rewriteDeep(v, env, warnings);
    }
    return out;
  }
  return obj;
}

export function hasResidual(text: string): boolean {
  return /\$\{(?:bizVars|svcVars|systemVars)\./.test(text ?? '');
}

/** 收集文本中引用的 1.0 节点 code（供脚本数据依赖接线） */
export function findNodeRefs(text: string): string[] {
  const out = new Set<string>();
  const re = /\$\{svcVars\.([^.}]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text ?? ''))) out.add(m[1]);
  return [...out];
}

export function findBizVars(text: string): string[] {
  const out = new Set<string>();
  const re = /\$\{bizVars\.([^}.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text ?? ''))) out.add(m[1]);
  return [...out];
}

/** 深度扫描残留旧变量（校验用） */
export function scanResidual(obj: unknown, found: string[] = []): string[] {
  if (typeof obj === 'string') {
    if (hasResidual(obj)) found.push(obj);
  } else if (Array.isArray(obj)) {
    for (const v of obj) scanResidual(v, found);
  } else if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj as Record<string, unknown>)) scanResidual(v, found);
  }
  return found;
}

export function outputOfType(targetType: string): string {
  return CONTRACTS.outputs[targetType] ?? 'result';
}
