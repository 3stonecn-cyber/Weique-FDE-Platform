// ============================================================
// M2：验证用例生成与断言（纯函数，无 IO，可单测）
//  - 2–3 个代表用例：标准 / 长文本 / 边界
//  - 断言：流程成功、expect 规则（非空/包含/数值/HTTP 200）、文书地址可访问
// 执行器 buildExecutor.ts 负责真实 debug/SSE 与 HTTP 探测
// ============================================================
import type { BuildRequirement, VerifyAssertion } from './types';
import { scenarioVerifySpec } from './buildScenarios';

type CaseMode = 'standard' | 'long' | 'boundary';

export function sampleInputs(req: BuildRequirement, mode: CaseMode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of req.inputs ?? []) {
    const isText = /text|query|content|question|input|材料|内容|文本|问题/i.test(i.name);
    switch (i.type) {
      case 'array': out[i.name] = []; break;
      case 'number': out[i.name] = mode === 'boundary' ? 0 : mode === 'long' ? 1000 : 1; break;
      case 'boolean': out[i.name] = mode === 'boundary' ? false : true; break;
      case 'file': out[i.name] = []; break;
      default:
        out[i.name] = mode === 'boundary' ? 'A' : mode === 'long' && isText ? '这是一段用于验证长文本处理能力的材料内容。'.repeat(12) : '测试文本';
    }
  }
  return out;
}

/** 生成 2–3 个代表用例（标准/长文本/边界），并附 expect 断言 */
export function buildTestCases(req: BuildRequirement): Array<{ name: string; inputs: Record<string, unknown>; expect: Record<string, string> }> {
  const spec = scenarioVerifySpec(req.scenario);
  const expect = { ...spec.expect, ...(req.expect ?? {}) };
  // 长耗时场景（如起诉书 54 条评查，单次约 3 分钟）：用内置代表性样本只跑 1 个用例，
  // 避免标准/长文本/边界 3 次重复调用，同时保证输入是真实可评查的文书而非“测试文本”。
  if (spec.sampleText) {
    const inputs = sampleInputs(req, 'standard');
    inputs.query = spec.sampleText;
    return [{ name: '场景验收用例（代表性样本）', inputs, expect }];
  }
  return [
    { name: '标准输入', inputs: sampleInputs(req, 'standard'), expect },
    { name: '长文本输入', inputs: sampleInputs(req, 'long'), expect },
    { name: '边界输入（0/false/空数组）', inputs: sampleInputs(req, 'boundary'), expect },
  ];
}

/** 查找断言字段实际值：支持 outputs[key]、outputs[nodeId.key] 与嵌套路径 */
export function resolveActual(outputs: Record<string, unknown>, key: string): unknown {
  if (key in outputs) return outputs[key];
  const suffix = Object.keys(outputs).find(k => k.endsWith(`.${key}`));
  if (suffix) return outputs[suffix];
  const parts = key.split('.');
  let cur: any = outputs;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function isEmptyValue(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export interface AssertOptions {
  /** 文书地址可访问性探测；不传则仅校验 URL 形态（单测/仿真） */
  docUrlOk?: (url: string) => Promise<boolean>;
}

/** 按 expect 规则断言（非空 / 包含 / 数值 / HTTP 200） */
export async function evaluateAssertions(
  req: BuildRequirement,
  outputs: Record<string, unknown>,
  workflowFailed: boolean,
  expectMap: Record<string, string>,
  opts: AssertOptions = {},
): Promise<VerifyAssertion[]> {
  void req;
  const assertions: VerifyAssertion[] = [];
  assertions.push({
    name: '工作流执行成功',
    passed: !workflowFailed,
    expected: 'workflow_finished = success',
    actual: workflowFailed ? '存在失败节点或未正常结束' : 'success',
  });
  for (const [key, rule] of Object.entries(expectMap)) {
    const actual = resolveActual(outputs, key);
    const actualText = actual == null ? '（空）' : (typeof actual === 'object' ? JSON.stringify(actual).slice(0, 300) : String(actual).slice(0, 300));
    let passed = false;
    if (/^HTTP\s*200$/i.test(rule)) {
      const url = String(actual ?? '');
      passed = /^https?:\/\//i.test(url) && (opts.docUrlOk ? await opts.docUrlOk(url) : true);
    } else if (/^(非空|不为空|有值)$/.test(rule)) {
      passed = !isEmptyValue(actual);
    } else if (/^(>=|≥)\s*0$/.test(rule)) {
      passed = typeof actual === 'number' ? actual >= 0 : Number(actual) >= 0;
    } else if (/^包含[:：]?/.test(rule)) {
      passed = String(actual ?? '').includes(rule.replace(/^包含[:：]?/, ''));
    } else {
      passed = String(actual ?? '').includes(rule);
    }
    assertions.push({ name: `输出 ${key} 满足「${rule}」`, passed, expected: rule, actual: actualText });
  }
  // 无显式 expect 时：doc_render 产出的文书地址做可访问性检查
  const docUrl = Object.entries(outputs).find(([k]) => /docFileUrl|fileUrl/i.test(k))?.[1];
  if (docUrl && typeof docUrl === 'string' && /^https?:\/\//i.test(docUrl)) {
    const ok = opts.docUrlOk ? await opts.docUrlOk(docUrl) : true;
    assertions.push({ name: '文书地址可访问（HTTP 200）', passed: ok, expected: 'HTTP 200', actual: opts.docUrlOk ? docUrl : `${docUrl}（未探测）` });
  }
  return assertions;
}
