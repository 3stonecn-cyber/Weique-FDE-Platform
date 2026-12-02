// 迁移前完整性检查（Preflight）：把依赖缺口、占位子流程、丢弃参数、未回填依赖集中成结构化清单
import type { DepPlan, MappingInfo } from '../converter/engine';

export type PreflightLevel = 'error' | 'warn' | 'info';

export interface PreflightCheck {
  id: string;
  level: PreflightLevel;
  title: string;
  detail: string;
  /** 关联的 1.0 节点 id（用于定位映射行） */
  nodeId?: string | null;
  /** 是否必须在正式写入前人工确认（试运行会提示，但不阻止继续） */
  requiresConfirm?: boolean;
}

export interface PreflightResult {
  ok: boolean;
  errorCount: number;
  warnCount: number;
  checks: PreflightCheck[];
  generatedAt: string;
}

interface BuildInput {
  /** 运行时路径：直接用规划结果（信息最全） */
  plans?: DepPlan[] | null;
  /** 预览路径：用已保存的节点映射（从库中读取；llm/api/subflow 为 JSON 字符串） */
  mappings?: Array<MappingInfo | any> | null;
  warnings?: string[] | null;
  dsl?: any;
}

function parseJson<T = any>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

function short(v: unknown, max = 60): string {
  const s = String(v ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function endpointIsPlaceholder(payload: Record<string, unknown> | undefined): boolean {
  const endpoint = String((payload as any)?.endpoint ?? '');
  return /127\.0\.0\.1|localhost|placeholder/i.test(endpoint);
}

function apiPayloadIsPlaceholder(payload: Record<string, unknown> | undefined): boolean {
  if (!payload) return false;
  const path = String((payload as any).path ?? '');
  const url = String((payload as any).url ?? '');
  return path.startsWith('/placeholder') || !url || /placeholder/i.test(url);
}

/** 生成迁移前检查清单（plans 优先；没有 plans 时回退到 mappings） */
export function buildPreflight(input: BuildInput): PreflightResult {
  const byId = new Map<string, PreflightCheck>();
  const add = (c: PreflightCheck) => {
    const prev = byId.get(c.id);
    if (!prev) { byId.set(c.id, c); return; }
    // 同一检查命中多个节点：合并节点与说明，避免刷屏
    if (c.nodeId && prev.nodeId !== c.nodeId) prev.detail += `；另外节点 ${c.nodeId} 同样命中`;
  };

  if (input.plans?.length) {
    for (const p of input.plans) {
      if (p.kind === 'subflow' || p.kind === 'loopbody') {
        if (p.status === 'failed') {
          add({
            id: `${p.kind}-failed-${p.key}`, level: 'error', title: '子流程/循环体不可用',
            detail: `「${p.name}」${p.missingFields.join('；') || '定义缺失'}`, nodeId: null,
          });
        }
        if (p.kind === 'subflow' && p.placeholder) {
          add({
            id: `subflow-placeholder-${p.reuseId ?? p.key}`, level: 'error', title: '复用的 2.0 子流程疑似占位',
            detail: `「${p.matchedV20Name ?? p.name}」（2.0 工作流 ${p.reuseId ?? '—'}）${p.placeholderReason ?? '内容为空'}。请先在 2.0 补全该子流程，或在映射预览中人工确认后再迁移。`,
            requiresConfirm: true,
          });
        }
        if (p.kind === 'subflow' && p.reusePublished === false) {
          add({
            id: `subflow-unpublished-${p.reuseId ?? p.key}`, level: 'warn', title: '复用的 2.0 子流程未发布',
            detail: `「${p.matchedV20Name ?? p.name}」（2.0 工作流 ${p.reuseId ?? '—'}）没有已发布版本，运行时可能取不到可用版本。`,
          });
        }
      }
      if (p.kind === 'llm') {
        if (p.status === 'failed') {
          add({
            id: `llm-failed-${p.key}`, level: 'error', title: '大模型配置缺失',
            detail: `「${p.name}」${p.missingFields.join('；') || '无法创建 2.0 配置'}`, nodeId: null,
          });
        } else if (p.status === 'degraded') {
          add({
            id: `llm-degraded-${p.key}`, level: 'warn', title: '大模型配置需补全',
            detail: `「${p.name}」${p.missingFields.join('；')}`, nodeId: null,
          });
        }
        if (!p.reuseId && endpointIsPlaceholder(p.payload)) {
          add({
            id: `llm-endpoint-${p.key}`, level: 'warn', title: '大模型接入地址为占位值',
            detail: `「${p.name}」将新建 2.0 配置，但 endpoint 仍是占位地址，写入后需到 2.0 补全。`,
          });
        }
        if (p.droppedLlmParams?.length) {
          const list = p.droppedLlmParams.map(d => `${d.name}=${short(d.value)}（${d.reason}）`).join('；');
          add({
            id: `llm-dropped-${p.key}`, level: 'warn', title: '1.0 模型参数被丢弃/替代',
            detail: `「${p.name}」：${list}。如这些参数对效果重要，请在 2.0 模型配置中补充同名参数。`,
          });
        }
      }
      if (p.kind === 'api') {
        if (p.status === 'failed') {
          add({
            id: `api-failed-${p.key}`, level: 'error', title: 'API 配置不可用',
            detail: `「${p.name}」${p.missingFields.join('；') || '缺少接口定义'}`, nodeId: null,
          });
        } else if (p.status === 'degraded') {
          add({
            id: `api-degraded-${p.key}`, level: 'warn', title: 'API 配置需补全',
            detail: `「${p.name}」${p.missingFields.join('；')}`, nodeId: null,
          });
        }
        if (!p.reuseId && apiPayloadIsPlaceholder(p.payload)) {
          add({
            id: `api-placeholder-${p.key}`, level: 'warn', title: 'API 将创建占位配置',
            detail: `「${p.name}」缺少 URL/path，将写入 /placeholder 占位（需到 2.0 补全后才能调用）。`,
          });
        }
      }
    }
  } else if (input.mappings?.length) {
    // 预览路径：从节点映射反推（映射表已持久化 subflow / llm 详情）
    const seenPlaceholder = new Set<string>();
    const seenDropped = new Set<string>();
    for (const m of input.mappings as any[]) {
      const missing: string[] = Array.isArray(m.missingFields) ? m.missingFields : parseJson<string[]>(m.missingFields, []);
      if (m.apiStatus === 'failed') {
        add({
          id: `mapping-failed-${m.sourceNodeId}`, level: 'error',
          title: `${m.sourceTitle || m.sourceCode} 映射失败`,
          detail: missing.join('；') || '缺少必要字段', nodeId: m.sourceNodeId,
        });
      } else if (m.apiStatus === 'degraded') {
        add({
          id: `mapping-degraded-${m.sourceNodeId}`, level: 'warn',
          title: `${m.sourceTitle || m.sourceCode} 需补全`,
          detail: missing.join('；') || '部分字段缺失', nodeId: m.sourceNodeId,
        });
      }
      const sf = typeof m.subflow === 'string' ? parseJson<any>(m.subflow, null) : (m.subflow ?? null);
      if (sf?.placeholder && sf.reuseId && !seenPlaceholder.has(sf.reuseId)) {
        seenPlaceholder.add(sf.reuseId);
        add({
          id: `subflow-placeholder-${sf.reuseId}`, level: 'error',
          title: '复用的 2.0 子流程疑似占位',
          detail: `「${sf.reuseName ?? m.sourceTitle}」（2.0 工作流 ${sf.reuseId}）${sf.placeholderReason ?? '内容为空'}。请先在 2.0 补全该子流程，或人工确认后再迁移。`,
          nodeId: m.sourceNodeId, requiresConfirm: true,
        });
      }
      if (sf && sf.published === false && sf.reuseId) {
        add({
          id: `subflow-unpublished-${sf.reuseId}`, level: 'warn',
          title: '复用的 2.0 子流程未发布',
          detail: `「${sf.reuseName ?? m.sourceTitle}」（2.0 工作流 ${sf.reuseId}）没有已发布版本，运行时可能取不到可用版本。`,
          nodeId: m.sourceNodeId,
        });
      }
      const llm = typeof m.llm === 'string' ? parseJson<any>(m.llm, null) : (m.llm ?? null);
      if (llm?.droppedParams?.length) {
        const key = llm.reuseId ?? m.sourceNodeId;
        if (!seenDropped.has(key)) {
          seenDropped.add(key);
          const list = llm.droppedParams.map((d: any) => `${d.name}=${short(d.value)}（${d.reason ?? '未接收'}）`).join('；');
          add({
            id: `llm-dropped-${key}`, level: 'warn', title: '1.0 模型参数被丢弃/替代',
            detail: `${m.sourceTitle || m.sourceCode}：${list}。如这些参数对效果重要，请在 2.0 模型配置中补充同名参数。`,
            nodeId: m.sourceNodeId,
          });
        }
      }
    }
  }

  // 全局：DSL 未回填依赖 / 空 apiId / 空 model
  const dslNodes: any[] = Array.isArray(input.dsl?.nodes) ? input.dsl.nodes : [];
  if (dslNodes.length) {
    // 注意：预览/写入前的 DSL 天然带 $dep / $depVersion 标记，依赖创建后由 resolveDsl 回填，
    // 因此不能在这里把标记本身判为错误（误报会阻断所有含 API/LLM/子流程的流程）。
    // 真正的回填失败由 resolveDsl 的告警与下方空 apiId/model 检查兜底。
    const nullApi: string[] = [];
    const nullModel: string[] = [];
    for (const n of dslNodes) {
      if (n.type === 'api' && (n.data?.apiId === null || n.data?.apiId === undefined || n.data?.apiId === '')) nullApi.push(n.id);
      if (n.type === 'llm' && (n.data?.model === null || n.data?.model === undefined || n.data?.model === '')) nullModel.push(n.id);
    }
    if (nullApi.length) {
      add({
        id: 'dsl-null-api', level: 'error', title: '存在空 API 引用',
        detail: `${nullApi.length} 个 API 节点没有 apiId：${nullApi.join('、')}`,
      });
    }
    if (nullModel.length) {
      add({
        id: 'dsl-null-model', level: 'error', title: '存在空大模型引用',
        detail: `${nullModel.length} 个大模型节点没有 model：${nullModel.join('、')}`,
      });
    }
  }

  // 转换告警汇总（只挑对上线有影响的类别，避免重复刷屏）
  const warnings = input.warnings ?? [];
  const residual = warnings.filter(w => w.startsWith('残留旧变量') || w.includes('旧格式变量引用'));
  if (residual.length) {
    add({
      id: 'warn-residual', level: 'warn', title: '残留 1.0 变量引用',
      detail: `检测到 ${residual.length} 条残留变量告警，写入后可能导致运行报错：${residual.slice(0, 3).map(w => short(w, 80)).join('；')}`,
    });
  }
  const unwired = warnings.filter(w => w.includes('未接线'));
  if (unwired.length) {
    add({
      id: 'warn-unwired', level: 'warn', title: '脚本/节点存在未接线参数',
      detail: `共 ${unwired.length} 条未接线告警，请在 2.0 画布中核对脚本入参：${unwired.slice(0, 3).map(w => short(w, 80)).join('；')}`,
    });
  }
  const droppedNodes = warnings.filter(w => w.startsWith('疑似死节点'));
  if (droppedNodes.length) {
    add({
      id: 'warn-dead', level: 'warn', title: '存在孤立节点',
      detail: `${droppedNodes.length} 个节点没有任何连线：${droppedNodes.slice(0, 3).map(w => short(w, 80)).join('；')}`,
    });
  }
  const unknown = warnings.filter(w => w.includes('无法识别') || w.includes('未知节点类型'));
  if (unknown.length) {
    add({
      id: 'warn-unknown', level: 'warn', title: '存在无法识别的节点类型',
      detail: unknown.slice(0, 3).map(w => short(w, 100)).join('；'),
    });
  }
  const pruned = warnings.filter(w => w.startsWith('已删除不可达节点'));
  if (pruned.length) {
    add({
      id: 'info-pruned', level: 'info', title: '已自动清理不可达历史节点',
      detail: pruned.join('；'),
    });
  }
  const bypass = warnings.filter(w => w.includes('绕过聚合'));
  if (bypass.length) {
    add({
      id: 'info-bypass', level: 'info', title: '已移除绕过聚合的数据边',
      detail: bypass.join('；'),
    });
  }

  const checks = [...byId.values()];
  const errorCount = checks.filter(c => c.level === 'error').length;
  const warnCount = checks.filter(c => c.level === 'warn').length;
  return { ok: errorCount === 0, errorCount, warnCount, checks, generatedAt: new Date().toISOString() };
}
