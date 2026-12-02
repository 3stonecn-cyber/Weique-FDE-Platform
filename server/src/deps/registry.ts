// 依赖注册表：批量去重创建 API/LLM/子流程/循环体，回填 id；递归迁移子流程
import type { FlowJSON10, DepKind } from '../types';
import { DepPlan, ConversionResult, convertFlow, resolveDsl } from '../converter/engine';
import { DepPlanner } from './planner';
import { upsertDep, getDepByKey } from '../db';
import { createApiConfig20, createLlmConfig20, createWorkflow, saveDraft, publishWorkflow, getVersions, listApiConfigs20 } from '../api20';

export interface LogSink {
  log(level: 'info' | 'warn' | 'error' | 'success', message: string, detail?: {
    httpStatus?: number | null; bizCode?: number | null; durationMs?: number | null;
    requestSummary?: string | null; responsePreview?: string | null;
  }): void;
}

const MAX_DEPTH = 3;

export interface DepMapValue { id: string | null; versionId?: string | null }

export class DependencyRegistry {
  planner = new DepPlanner();

  /** 转换并收集该流程的所有依赖计划 */
  async collectAndConvert(flow: FlowJSON10, name: string, depth = 0): Promise<{ result: ConversionResult; plans: DepPlan[] }> {
    const plans: DepPlan[] = [];
    const result = await convertFlow(flow, async (kind, node, extra) => {
      const p = await this.planner.plan(kind, node, extra);
      plans.push(p);
      return p;
    }, { name });
    // LLM 自动匹配提醒：相似度命中的复用进入转换告警，映射预览可确认/覆盖
    for (const p of plans) {
      if (p.kind === 'llm' && p.matchedFrom === 'auto' && p.reuseId) {
        result.warnings.push(`LLM 节点自动匹配：1.0「${p.name}」→ 复用 2.0「${p.matchedV20Name ?? p.reuseId}」（相似度命中，请在映射预览确认或改选/新建）`);
      }
      if (p.kind === 'llm' && p.matchedFrom === 'manual' && p.reuseId) {
        result.warnings.push(`LLM 节点人工指定：1.0「${p.name}」→ 复用 2.0「${p.matchedV20Name ?? p.reuseId}」（映射预览选择）`);
      }
      if (p.kind === 'api' && p.matchedFrom === 'manual' && p.reuseId) {
        result.warnings.push(`API 节点人工指定：1.0「${p.name}」→ 复用 2.0「${p.matchedV20Name ?? p.reuseId}」（映射预览选择）`);
      }
      if (p.kind === 'subflow' && p.matchedFrom === 'code' && p.reuseId) {
        result.warnings.push(`子流程按编码复用：1.0「${p.name}」→ 2.0 已有工作流「${p.matchedV20Name ?? p.reuseId}」（trackLatest，不再新建）`);
      }
    }
    return { result, plans };
  }

  /** 确保依赖存在（去重创建），返回 depKey → id/versionId */
  async ensurePlans(plans: DepPlan[], sink: LogSink, depth = 0): Promise<Map<string, DepMapValue>> {
    const map = new Map<string, DepMapValue>();
    const seen = new Set<string>();
    for (const p of plans) {
      const key = `${p.kind}|${p.key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const v = await this.ensureOne(p, sink, depth);
        map.set(key, v);
      } catch (e: any) {
        sink.log('error', `依赖创建失败 ${p.kind}/${p.name}: ${e?.message ?? e}`);
        map.set(key, { id: p.reuseId ?? null, versionId: p.reuseVersionId ?? null });
      }
    }
    return map;
  }

  private async ensureOne(p: DepPlan, sink: LogSink, depth: number): Promise<DepMapValue> {
    if (p.kind === 'api') return this.ensureApi(p, sink);
    if (p.kind === 'llm') return this.ensureLlm(p, sink);
    // subflow / loopbody
    return this.ensureSubWorkflow(p, sink, depth);
  }

  private async ensureApi(p: DepPlan, sink: LogSink): Promise<DepMapValue> {
    if (p.reuseId) {
      const how = p.matchedFrom === 'manual' ? '按预览人工指定' : p.matchedFrom === 'auto' ? '按自动匹配' : null;
      sink.log(how ? 'success' : 'info', how
        ? `API「${p.name}」${how}复用 2.0「${p.matchedV20Name ?? p.reuseId}」id=${p.reuseId}`
        : `API「${p.name}」已在 2.0 存在，复用 id=${p.reuseId}`);
      if (!getDepByKey('api', p.key)?.targetId) {
        upsertDep({
          kind: 'api', key: p.key, name: p.name, source: p.name,
          targetId: p.reuseId, versionId: null,
          status: 'reused',
          missingFields: JSON.stringify(p.missingFields ?? []), toFill: 0,
        });
      }
      return { id: p.reuseId };
    }
    if (!p.payload) {
      sink.log('error', `API「${p.name}」无可用定义且无法构造占位`);
      return { id: null };
    }
    const { id, raw } = await createApiConfig20(p.payload);
    sink.log('success', `API「${p.name}」创建成功 id=${id}`, {
      httpStatus: raw.httpStatus, bizCode: raw.bizCode, durationMs: raw.durationMs,
      requestSummary: raw.method + ' ' + raw.url, responsePreview: raw.text.slice(0, 500),
    });
    // 写后校验：读回检查
    try {
      const list = await listApiConfigs20();
      const back = list.find(a => a.id === id);
      if (back) {
        const check = verifyApiConfig(back);
        if (check.length) sink.log('warn', `API「${p.name}」读回校验告警: ${check.join('；')}`);
      }
    } catch (e: any) {
      sink.log('warn', `API「${p.name}」读回校验失败（仅告警）: ${e?.message ?? e}`);
    }
    const toFill = p.status !== 'mapped' ? 1 : 0;
    upsertDep({
      kind: 'api', key: p.key, name: p.name, source: p.name,
      targetId: id, versionId: null,
      status: p.status === 'mapped' ? 'created' : 'created',
      missingFields: JSON.stringify(p.missingFields), toFill,
    });
    return { id };
  }

  private async ensureLlm(p: DepPlan, sink: LogSink): Promise<DepMapValue> {
    if (p.reuseId) {
      const how = p.matchedFrom === 'llmMap' ? '按模型匹配' : p.matchedFrom === 'auto' ? '按相似度自动匹配' : p.matchedFrom === 'manual' ? '按预览人工指定' : null;
      if (how) {
        sink.log('success', `LLM「${p.name}」${how}复用 2.0「${p.matchedV20Name ?? p.reuseId}」id=${p.reuseId}`);
      } else {
        sink.log('info', `LLM「${p.name}」已在 2.0 存在，复用 id=${p.reuseId}`);
      }
      upsertDep({
        kind: 'llm', key: p.key, name: p.name, source: p.name,
        targetId: p.reuseId, versionId: null,
        status: 'reused',
        missingFields: JSON.stringify(p.missingFields ?? []), toFill: 0,
      });
      return { id: p.reuseId };
    }
    if (!p.payload) return { id: null };
    const { id, raw } = await createLlmConfig20(p.payload);
    sink.log('success', `LLM「${p.name}」创建成功 id=${id}`, {
      httpStatus: raw.httpStatus, bizCode: raw.bizCode, durationMs: raw.durationMs,
      requestSummary: raw.method + ' ' + raw.url, responsePreview: raw.text.slice(0, 500),
    });
    upsertDep({
      kind: 'llm', key: p.key, name: p.name, source: p.name,
      targetId: id, versionId: null,
      status: 'created',
      missingFields: JSON.stringify(p.missingFields), toFill: p.status !== 'mapped' ? 1 : 0,
    });
    return { id };
  }

  private async ensureSubWorkflow(p: DepPlan, sink: LogSink, depth: number): Promise<DepMapValue> {
    if (p.reuseId) {
      const how = p.matchedFrom === 'code' ? '按 2.0 工作流编码' : null;
      if (how) {
        sink.log('success', `${p.kind === 'subflow' ? '子流程' : '循环体'}「${p.name}」${how}复用已有工作流「${p.matchedV20Name ?? p.reuseId}」id=${p.reuseId}（trackLatest，无 versionId）`);
      } else {
        sink.log('info', `${p.kind === 'subflow' ? '子流程' : '循环体'}「${p.name}」已存在，复用 id=${p.reuseId} versionId=${p.reuseVersionId ?? 'null'}`);
      }
      if (!getDepByKey(p.kind, p.key)?.targetId) {
        upsertDep({
          kind: p.kind, key: p.key, name: p.name, source: p.name,
          targetId: p.reuseId, versionId: p.reuseVersionId ?? null,
          status: 'reused',
          missingFields: JSON.stringify(p.missingFields ?? []), toFill: 0,
        });
      }
      return { id: p.reuseId, versionId: p.reuseVersionId ?? null };
    }
    if (depth >= MAX_DEPTH) {
      sink.log('error', `子流程嵌套超过 ${MAX_DEPTH} 层，终止递归: ${p.name}`);
      return { id: null, versionId: null };
    }
    if (!p.sourceFlow) {
      sink.log('error', `${p.kind}「${p.name}」无源流程定义`);
      return { id: null, versionId: null };
    }

    const kindLabel = p.kind === 'subflow' ? '子流程' : '循环体';
    sink.log('info', `${kindLabel}「${p.name}」开始转换（${p.sourceFlow.nodes.length} 节点 / ${p.sourceFlow.edges.length} 边）`);

    // 递归转换子流程
    const { result, plans } = await this.collectAndConvert(p.sourceFlow, p.name, depth + 1);
    for (const w of result.warnings) sink.log('warn', `${kindLabel}「${p.name}」${w}`);
    const subMap = await this.ensurePlans(plans, sink, depth + 1);
    const { dsl, warnings: rw } = resolveDsl(result.dsl, subMap);
    for (const w of rw) sink.log('warn', `${kindLabel}「${p.name}」${w}`);

    // 创建 → draft → publish → versionId
    const { id } = await createWorkflow({
      name: p.name,
      workflowCode: subflowCode(p.name, p.kind === 'loopbody' ? 'loopbody' : 'subflow'),
      category: 1,
      folderId: null,
      visibility: 0,
      description: '迁移自动创建',
    });
    sink.log('success', `${kindLabel}「${p.name}」工作流创建成功 id=${id}`);
    const draftRes = await saveDraft(id, dsl);
    sink.log('success', `${kindLabel}「${p.name}」画布保存成功`, {
      httpStatus: draftRes.httpStatus, bizCode: draftRes.bizCode, durationMs: draftRes.durationMs,
      requestSummary: draftRes.method + ' ' + draftRes.url, responsePreview: draftRes.text.slice(0, 300),
    });
    const pubRes = await publishWorkflow(id);
    sink.log('success', `${kindLabel}「${p.name}」发布成功`, {
      httpStatus: pubRes.httpStatus, bizCode: pubRes.bizCode, durationMs: pubRes.durationMs,
      requestSummary: pubRes.method + ' ' + pubRes.url, responsePreview: pubRes.text.slice(0, 300),
    });
    const { versionId, versionNumber } = await getVersions(id);
    sink.log('success', `${kindLabel}「${p.name}」版本获取成功 versionId=${versionId} version=${versionNumber}`);

    upsertDep({
      kind: p.kind, key: p.key, name: p.name, source: p.name,
      targetId: id, versionId,
      status: 'created',
      missingFields: JSON.stringify(p.missingFields), toFill: p.status !== 'mapped' ? 1 : 0,
    });
    return { id, versionId };
  }
}

/** 生成 2.0 工作流编码（实测约束：仅字母/数字/下划线/连字符，字母开头，长度 3-64） */
export function subflowCode(name: string, kind: 'subflow' | 'loopbody'): string {
  const ascii = (name || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '');
  const prefix = kind === 'loopbody' ? 'loop' : 'sub';
  let base = ascii || prefix;
  if (!/^[A-Za-z]/.test(base)) base = `${prefix}_${base}`;
  base = base.slice(0, 32);
  return `${base}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function verifyApiConfig(body: any): string[] {
  const issues: string[] = [];
  const b = body?.result ?? body?.data ?? body ?? {};
  if (!b.method) issues.push('method 为空');
  if (!b.path) issues.push('path 为空');
  if (typeof b.path === 'string' && !b.path.startsWith('/')) issues.push('path 不以 / 开头');
  if (!b.url) issues.push('url 为空');
  if (!b.serviceAddressId) issues.push('serviceAddressId 为空');
  return issues;
}
