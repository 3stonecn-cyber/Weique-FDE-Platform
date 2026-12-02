// 对比测试适配器：可配置运行接口模板 + 新旧双系统调用 + diff + 记录留存
import type { RunTemplate, RunResult, CompareRecord, FlowRow, MigrationRecord } from '../types';
import { getSettings, getFlow, getLatestMigration, addCompareRecord, listCompareRecords } from '../db';
import { getSession } from '../auth';
import { extractPath } from '../auth';
import { diffJson, DiffItem } from './diff';
import { redact } from '../httpClient';
import { RUN_PLACEHOLDERS } from '../constants';

export function isRunConfigured(t: RunTemplate | undefined): boolean {
  if (!t) return false;
  return !!(t.method && t.pathTemplate && t.responsePath);
}

export interface RunCtx {
  workflowId: string;
  workflowCode: string;
  versionId: string;
}

export function buildRunRequest(t: RunTemplate, ctx: RunCtx, inputs: unknown): { method: string; path: string; body: string; headers: Record<string, string>; responsePath: string } {
  const sub = (s: string) => s
    .replace(/\$\{workflowId\}/g, ctx.workflowId)
    .replace(/\$\{workflowCode\}/g, ctx.workflowCode)
    .replace(/\$\{versionId\}/g, ctx.versionId ?? '');

  const path = sub(t.pathTemplate);
  let bodyText = t.bodyTemplate ?? '';
  const inputsJson = JSON.stringify(inputs ?? {});
  bodyText = sub(bodyText.replace(/\$\{inputs\}/g, inputsJson));
  let headers: Record<string, string> = {};
  try {
    const parsed = t.headersTemplate ? JSON.parse(sub(t.headersTemplate)) : {};
    if (parsed && typeof parsed === 'object') headers = parsed;
  } catch { headers = {}; }
  return { method: (t.method || 'POST').toUpperCase(), path, body: bodyText, headers, responsePath: t.responsePath || 'data' };
}

function findTokenUsage(obj: unknown, depth = 0): unknown | null {
  if (!obj || depth > 5) return null;
  if (typeof obj === 'object') {
    const o = obj as Record<string, unknown>;
    if ('usage' in o) return o.usage;
    if ('tokenUsage' in o) return o.tokenUsage;
    if ('tokens' in o) return o.tokens;
    for (const v of Object.values(o)) {
      const hit = findTokenUsage(v, depth + 1);
      if (hit) return hit;
    }
  }
  if (Array.isArray(obj)) {
    for (const v of obj) {
      const hit = findTokenUsage(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** 单系统执行一次运行 */
export async function runOneSystem(system: 'v10' | 'v20', req: { method: string; path: string; body: string; headers: Record<string, string>; responsePath: string }): Promise<RunResult> {
  const settings = getSettings();
  const session = getSession(system);
  const client = session.client;
  const t0 = Date.now();
  let bodyParsed: unknown = req.body;
  try { bodyParsed = JSON.parse(req.body); } catch { /* 原样文本 */ }
  try {
    const res = await client.request(req.path, {
      method: req.method,
      body: bodyParsed,
      headers: req.headers,
      retries: 0,
      timeoutMs: settings.general.timeoutMs ?? 30000,
    });
    const extracted = res.body ? extractPath(res.body, req.responsePath) : null;
    return {
      system,
      requestMethod: req.method,
      requestPath: req.path,
      requestBody: bodyParsed,
      httpStatus: res.httpStatus,
      bizCode: res.bizCode,
      durationMs: Date.now() - t0,
      response: extracted ?? res.body,
      responseRaw: redact(res.text),
      error: res.error,
      tokenUsage: findTokenUsage(res.body),
    };
  } catch (e: any) {
    return {
      system,
      requestMethod: req.method,
      requestPath: req.path,
      requestBody: bodyParsed,
      httpStatus: null,
      bizCode: null,
      durationMs: Date.now() - t0,
      response: null,
      responseRaw: '',
      error: e?.message ?? String(e),
      tokenUsage: null,
    };
  }
}

export interface CompareExecution {
  flowId: number;
  flow: FlowRow | undefined;
  migration: MigrationRecord | undefined;
  inputs: unknown;
  r10: RunResult;
  r20: RunResult;
  diff: DiffItem[];
  recordId: number;
}

/** 执行一次对比测试并留存记录 */
export async function executeCompare(flowId: number, inputs: unknown, testCaseId: number | null): Promise<CompareExecution> {
  const settings = getSettings();
  const flow = getFlow(flowId);
  if (!flow) throw new Error(`流程 ${flowId} 不存在`);
  const migration = getLatestMigration(flowId);
  if (!migration || !migration.targetWorkflowId) throw new Error('该流程尚未迁移（缺少 2.0 工作流 id），请先执行迁移');

  if (!isRunConfigured(settings.run10) || !isRunConfigured(settings.run20)) {
    throw new Error('运行接口未配置：请在「系统配置 → 运行接口」中完成 1.0/2.0 流程运行模板（接口需按实际环境确认）');
  }

  const ctx10: RunCtx = { workflowId: flow.sourceId, workflowCode: flow.sourceCode, versionId: '' };
  const ctx20: RunCtx = { workflowId: migration.targetWorkflowId, workflowCode: migration.targetCodeFinal ?? flow.targetCode ?? flow.sourceCode, versionId: migration.versionId ?? '' };
  const req10 = buildRunRequest(settings.run10, ctx10, inputs);
  const req20 = buildRunRequest(settings.run20, ctx20, inputs);

  let r10: RunResult, r20: RunResult;
  if (settings.general.compareSequential) {
    r10 = await runOneSystem('v10', req10);
    r20 = await runOneSystem('v20', req20);
  } else {
    const [a, b] = await Promise.all([runOneSystem('v10', req10), runOneSystem('v20', req20)]);
    r10 = a; r20 = b;
  }

  const diff = diffJson(r10.response, r20.response);
  const record = addCompareRecord({
    flowId,
    testCaseId,
    inputsText: JSON.stringify(inputs),
    result10: JSON.stringify(r10),
    result20: JSON.stringify(r20),
    diffJson: JSON.stringify(diff),
  });
  return { flowId, flow, migration, inputs, r10, r20, diff, recordId: record.id };
}

/** 批量对比：多条流程 + 同一组输入 */
export async function executeCompareBatch(flowIds: number[], inputs: unknown, testCaseId: number | null): Promise<{ results: CompareExecution[]; consistency: { total: number; verdictConsistent: number; autoSame: number; rate: string; autoRate: string } }> {
  const results: CompareExecution[] = [];
  for (const flowId of flowIds) {
    try {
      results.push(await executeCompare(flowId, inputs, testCaseId));
    } catch (e: any) {
      results.push({
        flowId, flow: getFlow(flowId), migration: getLatestMigration(flowId), inputs,
        r10: { system: 'v10', requestMethod: '', requestPath: '', requestBody: null, httpStatus: null, bizCode: null, durationMs: null, response: null, responseRaw: '', error: e?.message ?? String(e), tokenUsage: null },
        r20: { system: 'v20', requestMethod: '', requestPath: '', requestBody: null, httpStatus: null, bizCode: null, durationMs: null, response: null, responseRaw: '', error: e?.message ?? String(e), tokenUsage: null },
        diff: [], recordId: -1,
      });
    }
  }
  const verdictConsistent = results.filter(r => {
    const rec = r.recordId > 0 ? listCompareRecords(r.flowId).find(c => c.id === r.recordId) : undefined;
    return rec?.verdict === '一致';
  }).length;
  const autoSame = results.filter(r => r.diff.length === 0 && r.recordId > 0).length;
  return {
    results,
    consistency: {
      total: results.length,
      verdictConsistent,
      autoSame,
      rate: results.length ? `${Math.round((verdictConsistent / results.length) * 100)}%` : '0%',
      autoRate: results.length ? `${Math.round((autoSame / results.length) * 100)}%` : '0%',
    },
  };
}

export { RUN_PLACEHOLDERS };
