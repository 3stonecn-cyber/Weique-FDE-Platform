// 迁移执行管线：状态机 / 阶段化日志 / Dry-Run / 批量 SOP（先读全源→统一重建依赖→逐条写入）/ 断点续跑 / 重试
import type { FlowJSON10, MigrationRecord, ParsedSummary } from '../types';
import { getFlow, getLatestMigration, createMigration, updateMigration, resetMigrationForRetry, addLog, listNodeMappings, saveNodeMappings, getDepByKey } from '../db';
import { readFlowById } from '../api10';
import { listWorkflows, createWorkflow, saveDraft, publishWorkflow, getVersions, getWorkflow } from '../api20';
import { DependencyRegistry, DepMapValue } from '../deps/registry';
import { DepPlan, convertFlow, resolveDsl, hasUnresolvedDeps } from '../converter/engine';
import { scanResidual } from '../converter/variableRewrite';
import { buildPreflight } from './preflight';
import { emitMigrationEvent } from './events';
import { truncate } from '../httpClient';
import { CONTRACTS } from '../constants';

const registry = new DependencyRegistry();

interface FlowCtx {
  flowId: number;
  migration: MigrationRecord;
  source: FlowJSON10 | null;
  plans: DepPlan[] | null;
}

function parseSummary(flow: FlowJSON10): ParsedSummary {
  const typeDist: Record<string, number> = {};
  const apis: string[] = [];
  const llms: string[] = [];
  const subflows: string[] = [];
  const unknownTypes: string[] = [];
  for (const n of flow.nodes) {
    typeDist[n.type] = (typeDist[n.type] ?? 0) + 1;
    if (!CONTRACTS.nodeMap[n.type]) unknownTypes.push(`${n.type}(${n.code})`);
    const o = n.properties?.option ?? {};
    if (n.type === 'ApiNode') apis.push(o.apiCode || o.apiId || o.url || o.path || n.code);
    if (n.type === 'ModelNode') llms.push(String(o.modelCode ?? o.modelName ?? n.code));
    if (n.type === 'SubProcessNode') subflows.push(String(o.subProcessName ?? o.subProcessId ?? n.code));
  }
  return { nodeCount: flow.nodes.length, edgeCount: flow.edges.length, typeDist, apis, llms, subflows, unknownTypes };
}

class Sink {
  constructor(private migrationId: number, private flowId: number, private stage: string) {}
  log(level: 'info' | 'warn' | 'error' | 'success', message: string, detail?: { httpStatus?: number | null; bizCode?: number | null; durationMs?: number | null; requestSummary?: string | null; responsePreview?: string | null }) {
    addLog({
      migrationId: this.migrationId, stage: this.stage, level, message,
      httpStatus: detail?.httpStatus, bizCode: detail?.bizCode, durationMs: detail?.durationMs,
      requestSummary: detail?.requestSummary, responsePreview: truncate(detail?.responsePreview ?? '', 1000),
    });
    emitMigrationEvent({
      event: 'stage', migrationId: this.migrationId, flowId: this.flowId, stage: this.stage,
      level, message, durationMs: detail?.durationMs, httpStatus: detail?.httpStatus, bizCode: detail?.bizCode,
      requestSummary: detail?.requestSummary, responsePreview: truncate(detail?.responsePreview ?? '', 1000),
    });
  }
}

function setStatus(m: MigrationRecord, status: MigrationRecord['status'], stage: string) {
  updateMigration(m.id, { status, stage });
  m.status = status;
  m.stage = stage;
}

/** 加载映射预览的人工确认编辑并重新规划（准备/执行/续跑/批量统一走此入口，保证确认与 LLM 复用选择生效） */
function collectPlansWithEdits(migrationId: number, source: FlowJSON10, name: string) {
  const edits = new Map<string, Record<string, unknown>>();
  for (const nm of listNodeMappings(migrationId)) {
    if (nm.edits) { try { edits.set(nm.sourceNodeId, JSON.parse(nm.edits)); } catch { /* ignore */ } }
  }
  registry.planner.setEdits(edits);
  return registry.collectAndConvert(source, name);
}

// ============ 单个流程执行 ============
export async function runSingleFlow(flowId: number, opts: { dryRun: boolean; stopAfter?: string; batchDepMap?: Map<string, DepMapValue> | null; usedCodes?: Set<string>; force?: boolean }): Promise<MigrationRecord> {
  const flow = getFlow(flowId);
  if (!flow) throw new Error(`流程 ${flowId} 不存在`);
  let migration = getLatestMigration(flowId);
  if (!migration) migration = createMigration(flowId);

  // 已完成 → 幂等跳过（重新准备 stopAfter=match_address 除外：允许刷新映射预览并应用人工确认，不降级已发布状态）
  // force=true：用最新转换规则覆盖已发布工作流（保留原工作流与历史版本，发布出新版本）
  if (migration.status === 'published' && !opts.dryRun && !opts.force && opts.stopAfter !== 'match_address') {
    emitMigrationEvent({ event: 'flow', migrationId: migration.id, flowId, status: 'skipped', message: '已发布，跳过' });
    return migration;
  }

  // 新一轮执行开始：清除上一次失败留下的旧错误，避免重试成功后界面仍显示旧原因
  if (migration.error) {
    updateMigration(migration.id, { error: null });
    migration.error = null;
  }

  const resumeStage = resumePoint(migration);
  const targetCodeBase = flow.targetCode || flow.sourceCode;

  try {
    // ---------- 阶段 1：读取源 ----------
    if (resumeStage <= 0 || !migration.sourceJson) {
      const sink = new Sink(migration.id, flowId, 'read_source');
      const t0 = Date.now();
      // DSL 模式：使用上传的 1.0 导出 JSON（flowData），免 1.0 token/验证码
      if (flow.sourceMode === 'dsl' && flow.sourceJson) {
        sink.log('info', `DSL 模式：使用上传的 1.0 导出 JSON（${flow.sourceJsonName ?? '未命名'}），免 1.0 token/验证码`);
        try {
          const source: FlowJSON10 = JSON.parse(flow.sourceJson);
          if (!Array.isArray(source.nodes) || !Array.isArray(source.edges)) {
            throw new Error('上传 JSON 缺少 nodes/edges，请使用 1.0 工作流「导出JSON」得到的文件');
          }
          migration.sourceJson = flow.sourceJson;
          updateMigration(migration.id, { sourceJson: migration.sourceJson, status: 'read_ok', stage: 'parse' });
          migration.status = 'read_ok';
          sink.log('success', `DSL 源就绪：${source.nodes.length} 节点 / ${source.edges.length} 边（文件：${flow.sourceJsonName ?? '未命名'}）`, {
            durationMs: Date.now() - t0,
          });
        } catch (e: any) {
          sink.log('error', `DSL 源解析失败: ${e?.message ?? e}`);
          throw e;
        }
      } else {
        sink.log('info', `读取源流程 1.0 id=${flow.sourceId}（${flow.sourceCode}）`);
        try {
          const { flow: source, raw } = await readFlowById(flow.sourceId);
          migration.sourceJson = JSON.stringify(source);
          updateMigration(migration.id, { sourceJson: migration.sourceJson, status: 'read_ok', stage: 'parse' });
          migration.status = 'read_ok';
          sink.log('success', `源流程读取成功：${source.nodes.length} 节点 / ${source.edges.length} 边`, {
            httpStatus: raw.httpStatus, bizCode: raw.bizCode, durationMs: Date.now() - t0,
            requestSummary: raw.method + ' ' + raw.url, responsePreview: raw.text.slice(0, 500),
          });
        } catch (e: any) {
          // 脱敏诊断：记录 HTTP/业务码/result 是否为空/返回键名，便于现场排查（不保存响应正文）
          const d = e?.diagnostics;
          sink.log('error', `源流程读取失败: ${e?.message ?? e}`, d ? {
            httpStatus: d.httpStatus, bizCode: d.bizCode, requestSummary: d.request, responsePreview: d.summary,
          } : undefined);
          throw e;
        }
      }
    }

    // ---------- 阶段 2：解析 ----------
    let source: FlowJSON10 = JSON.parse(migration.sourceJson!);
    if (resumeStage <= 1 || !migration.parsedSummary) {
      const sink = new Sink(migration.id, flowId, 'parse');
      const summary = parseSummary(source);
      migration.parsedSummary = JSON.stringify(summary);
      updateMigration(migration.id, { parsedSummary: migration.parsedSummary, stage: 'extract_deps' });
      sink.log('info', `解析完成：${summary.nodeCount} 节点 / ${summary.edgeCount} 边，类型分布 ${JSON.stringify(summary.typeDist)}`);
      if (summary.unknownTypes.length) sink.log('warn', `无法识别的节点类型: ${summary.unknownTypes.join('、')}`);
      if (summary.apis.length) sink.log('info', `引用 API: ${summary.apis.join('、')}`);
      if (summary.llms.length) sink.log('info', `引用大模型: ${summary.llms.join('、')}`);
      if (summary.subflows.length) sink.log('info', `引用子流程: ${summary.subflows.join('、')}`);
    }

    // ---------- 阶段 3+4：抽取映射 + 服务地址匹配（含转换） ----------
    // 重新准备（stopAfter=match_address）也走重规划：刷新映射预览并应用人工确认
    const needPlan = resumeStage <= 2 || !migration.dsl || opts.stopAfter === 'match_address' || !!opts.force;
    let plans: DepPlan[] = [];
    let depMap: Map<string, DepMapValue>;
    if (needPlan) {
      const sink = new Sink(migration.id, flowId, 'extract_deps');
      sink.log('info', '开始抽取 API/LLM/子流程定义并转换节点');
      const { result, plans: p } = await collectPlansWithEdits(migration.id, source, flow.targetName || flow.sourceName || targetCodeBase);
      plans = p;
      migration.dsl = JSON.stringify(result.dsl);
      migration.warnings = JSON.stringify(result.warnings);
      migration.apiMappingSummary = JSON.stringify(result.apiStatuses);
      // 已发布流程重新准备时不降级状态与阶段（仅刷新映射预览）；
      // force 重新生成时回到 mapped，让后续 save_draft/publish 正常执行
      const forceRebuild = !!opts.force && opts.stopAfter !== 'match_address';
      const wasPublished = migration.status === 'published';
      const nextStatus = forceRebuild ? 'mapped' : (wasPublished ? 'published' : 'mapped');
      const nextStage = forceRebuild ? 'match_address' : (wasPublished ? (migration.stage ?? 'verify') : 'match_address');
      updateMigration(migration.id, {
        dsl: migration.dsl, warnings: migration.warnings, apiMappingSummary: migration.apiMappingSummary,
        status: nextStatus, stage: nextStage,
      });
      migration.status = nextStatus;
      migration.stage = nextStage;
      // 重规划保留人工确认与编辑（仅新节点重置为未确认）
      const prevMappings = new Map(listNodeMappings(migration.id).map(nm => [nm.sourceNodeId, nm]));
      saveNodeMappings(migration.id, result.mappings.map(mm => {
        const prev = prevMappings.get(mm.sourceNodeId);
        return {
          sourceNodeId: mm.sourceNodeId, sourceCode: mm.sourceCode, sourceType: mm.sourceType, sourceTitle: mm.sourceTitle,
          targetNodeId: mm.targetNodeId, targetType: mm.targetType,
          apiStatus: mm.apiStatus, missingFields: JSON.stringify(mm.missingFields),
          llm: mm.llm ? JSON.stringify(mm.llm) : null,
          api: mm.api ? JSON.stringify(mm.api) : null,
          subflow: mm.subflow ? JSON.stringify(mm.subflow) : null,
          confirmed: prev?.confirmed ?? 0, edits: prev?.edits ?? null,
        };
      }));
      for (const w of result.warnings) sink.log('warn', w);
      sink.log('info', `API 映射统计: mapped=${result.apiStatuses.mapped} degraded=${result.apiStatuses.degraded} failed=${result.apiStatuses.failed}`);
      const llmReused = plans.filter(p => p.kind === 'llm' && p.reuseId);
      const llmNew = plans.filter(p => p.kind === 'llm' && !p.reuseId);
      if (llmReused.length || llmNew.length) {
        sink.log('info', `LLM 复用统计: ${llmReused.length} 项直接复用 2.0 已有配置${llmNew.length ? ` / ${llmNew.length} 项新建` : ''}`);
      }
      if (result.loopBodies.size) sink.log('info', `循环拆分: ${result.loopBodies.size} 个循环体子流程`);

      const addrSink = new Sink(migration.id, flowId, 'match_address');
      const addrGroups = new Set<string>();
      for (const pl of plans) {
        if (pl.kind !== 'api') continue;
        const host = extractHost(pl);
        if (host) addrGroups.add(host);
      }
      if (addrGroups.size) {
        addrSink.log('info', `服务地址匹配: 涉及 host [${[...addrGroups].join(', ')}]，已按 host 分别匹配 2.0 服务地址（未匹配的进入待补全）`);
      } else {
        addrSink.log('warn', '服务地址匹配: 未提取到 host，占位 API 将使用默认服务地址');
      }

      // 未确认项告警（Dry-Run 与执行均告警）
      const unconfirmed = result.mappings.filter(m => m.apiStatus !== 'none' && m.apiStatus !== 'mapped');
      if (unconfirmed.length) {
        addrSink.log('warn', `存在 ${unconfirmed.length} 个未确认/降级映射项，写入前请到「映射预览」确认`);
      }
    } else {
      // 断点续跑/执行：重新规划依赖（加载映射预览的人工确认编辑，LLM 复用/新建选择在此生效）
      const { plans: p2 } = await collectPlansWithEdits(migration.id, source, flow.targetName || flow.sourceName || targetCodeBase);
      plans = p2 ?? [];
    }

    // 迁移前完整性检查（结构化）：依赖缺口 / 占位子流程 / 丢弃参数 / 未回填依赖
    const preflight = buildPreflight({
      plans,
      warnings: (() => { try { return JSON.parse(migration.warnings || '[]'); } catch { return []; } })(),
      dsl: (() => { try { return migration.dsl ? JSON.parse(migration.dsl) : null; } catch { return null; } })(),
    });
    {
      const sink = new Sink(migration.id, flowId, 'create_deps');
      if (preflight.errorCount || preflight.warnCount) {
        sink.log('info', `迁移前检查：${preflight.errorCount} 个阻断项 / ${preflight.warnCount} 个提醒项（详见映射预览的“迁移前检查”）`);
      }
      for (const c of preflight.checks) {
        sink.log(c.level === 'error' ? 'warn' : c.level, `[检查] ${c.title}：${c.detail}`);
      }
    }

    // 准备模式（含已准备后的重新准备）：只刷新计划与预览，不创建依赖/工作流
    if (opts.stopAfter === 'match_address') {
      const sink = new Sink(migration.id, flowId, 'extract_deps');
      sink.log('info', '重新规划完成，映射预览已刷新（未创建任何 2.0 配置/工作流）');
      emitMigrationEvent({ event: 'flow', migrationId: migration.id, flowId, status: migration.status, message: '准备完成' });
      return migration;
    }

    // ---------- 阶段 5：依赖创建 ----------
    if (opts.batchDepMap) {
      depMap = opts.batchDepMap;
    } else if (opts.force) {
      // 强制重新生成：按最新计划确保依赖存在（已存在则复用），不依赖旧 DSL 的标记回查
      const sink = new Sink(migration.id, flowId, 'create_deps');
      sink.log('info', `重新生成：校验/复用依赖（共 ${plans.length} 项）`);
      depMap = await registry.ensurePlans(plans, sink);
      setStatus(migration, 'deps_ready', 'create_workflow');
    } else if (resumeStage > 4 && !opts.dryRun) {
      // 续跑：依赖已创建，从 DSL 标记回查登记表
      depMap = rebuildDepMap(migration.dsl!);
      const sink = new Sink(migration.id, flowId, 'create_deps');
      sink.log('info', `断点续跑：从依赖登记表恢复 ${depMap.size} 项已创建依赖`);
    } else {
      depMap = new Map();
      if (!opts.dryRun) {
        const sink = new Sink(migration.id, flowId, 'create_deps');
        sink.log('info', `开始创建依赖（共 ${plans.length} 项，去重后创建）`);
        depMap = await registry.ensurePlans(plans, sink);
        setStatus(migration, 'deps_ready', 'create_workflow');
      } else {
        const sink = new Sink(migration.id, flowId, 'create_deps');
        sink.log('info', 'Dry-Run：跳过依赖创建（零副作用），仅校验计划');
        for (const p of plans) {
          const missing = p.missingFields?.length ? `；缺失: ${p.missingFields.join('、')}` : '';
          sink.log(p.status === 'mapped' ? 'info' : 'warn', `计划 ${p.kind}「${p.name}」: ${p.status}${missing}`);
        }
      }
    }

    if (opts.dryRun) {
      const sink = new Sink(migration.id, flowId, 'create_workflow');
      const nodeCount = JSON.parse(migration.parsedSummary ?? '{}').nodeCount ?? '?';
      if (preflight.errorCount) {
        sink.log('warn', `Dry-Run 发现 ${preflight.errorCount} 个阻断项：请在映射预览逐条处理（占位子流程需先补全或人工确认）`);
        for (const c of preflight.checks.filter(x => x.level === 'error')) sink.log('warn', `[阻断] ${c.title}：${c.detail}`);
      } else {
        sink.log('success', `Dry-Run 通过：转换结果 ${nodeCount} 节点，未发现阻断项`);
      }
      if (preflight.warnCount) {
        sink.log('info', `Dry-Run 提醒：${preflight.warnCount} 个需关注项（参数丢弃/字段待补全等），详见迁移前检查`);
      }
      // 已发布流程做 Dry-Run 时不得把状态/阶段降级（否则后续可能重复写入）
      const wasPublished = migration.status === 'published';
      const dryStatus = wasPublished ? 'published' : 'mapped';
      const dryStage = wasPublished ? (migration.stage ?? 'verify') : 'match_address';
      updateMigration(migration.id, { lastDryRun: 1, status: dryStatus, stage: dryStage });
      migration.status = dryStatus;
      migration.stage = dryStage;
      emitMigrationEvent({
        event: 'flow', migrationId: migration.id, flowId, status: dryStatus,
        message: wasPublished ? 'Dry-Run 完成（已发布，状态不变）' : 'Dry-Run 完成',
      });
      return migration;
    }

    // ---------- 回填依赖 id 到 DSL ----------
    const { dsl, warnings: rw } = resolveDsl(JSON.parse(migration.dsl!), depMap);
    if (rw.length) {
      const sink = new Sink(migration.id, flowId, 'create_workflow');
      for (const w of rw) sink.log('warn', w);
    }
    if (hasUnresolvedDeps(dsl)) {
      throw new Error('DSL 中存在未回填的依赖标记');
    }
    migration.dsl = JSON.stringify(dsl);
    updateMigration(migration.id, { dsl: migration.dsl });

    // ---------- 阶段 6：建工作流（含编码冲突检查） ----------
    let workflowId = migration.targetWorkflowId;
    if (!workflowId) {
      const sink = new Sink(migration.id, flowId, 'create_workflow');
      const existing = await listWorkflows();
      const used = opts.usedCodes ?? new Set(existing.map(w => String(w.workflowCode ?? w.code ?? '')).filter(Boolean));
      let code = targetCodeBase;
      let suffixed = false;
      let i = 2;
      while (used.has(code)) {
        code = `${targetCodeBase}v${i++}`;
        suffixed = true;
      }
      used.add(code);
      if (suffixed) sink.log('warn', `目标编码 ${targetCodeBase} 已存在，改为 ${code}`);
      const folderId = flow.targetFolder && flow.targetFolder !== '未归入文件夹' ? flow.targetFolder : null;
      if (flow.targetFolder && flow.targetFolder !== '未归入文件夹') sink.log('info', `目标文件夹: ${flow.targetFolder}（folderId 以实际 2.0 folders 为准，写入值=${flow.targetFolder}）`);
      const { id, raw } = await createWorkflow({
        name: flow.targetName || flow.sourceName || targetCodeBase,
        workflowCode: code,
        category: 1,
        folderId,
        visibility: flow.visibility === 1 ? 1 : 0,
        description: flow.remark || 'Deepseek建立',
      });
      sink.log('success', `工作流创建成功 id=${id} code=${code} 描述=${flow.remark || 'Deepseek建立'}`, {
        httpStatus: raw.httpStatus, bizCode: raw.bizCode, durationMs: raw.durationMs,
        requestSummary: raw.method + ' ' + raw.url, responsePreview: raw.text.slice(0, 500),
      });
      workflowId = id;
      updateMigration(migration.id, { targetWorkflowId: id, targetCodeFinal: code, codeSuffixed: suffixed ? 1 : 0, stage: 'save_draft' });
      migration.targetWorkflowId = id;
      migration.targetCodeFinal = code;
      migration.codeSuffixed = suffixed ? 1 : 0;
      setStatus(migration, 'deps_ready', 'save_draft');
    }

    // ---------- 阶段 7：存 draft ----------
    if (resumePoint(migration) <= 6) {
      const sink = new Sink(migration.id, flowId, 'save_draft');
      const t0 = Date.now();
      const res = await saveDraft(workflowId, JSON.parse(migration.dsl!));
      sink.log('success', `画布保存成功（dslContent 字符串化，${JSON.parse(migration.dsl!).nodes.length} 节点 / ${JSON.parse(migration.dsl!).edges.length} 边）`, {
        httpStatus: res.httpStatus, bizCode: res.bizCode, durationMs: Date.now() - t0,
        requestSummary: res.method + ' ' + res.url, responsePreview: res.text.slice(0, 500),
      });
      setStatus(migration, 'written', 'publish');
    }

    // ---------- 阶段 8：发布 ----------
    if (migration.status === 'written') {
      const sink = new Sink(migration.id, flowId, 'publish');
      const res = await publishWorkflow(workflowId);
      sink.log('success', '发布成功', {
        httpStatus: res.httpStatus, bizCode: res.bizCode, durationMs: res.durationMs,
        requestSummary: res.method + ' ' + res.url, responsePreview: res.text.slice(0, 500),
      });
      const { versionId, versionNumber, raw } = await getVersions(workflowId);
      sink.log('success', `版本获取成功 versionId=${versionId} versionNumber=${versionNumber}`, {
        httpStatus: raw.httpStatus, bizCode: raw.bizCode, durationMs: raw.durationMs,
        requestSummary: raw.method + ' ' + raw.url, responsePreview: raw.text.slice(0, 300),
      });
      updateMigration(migration.id, { versionId, versionNumber, status: 'published', stage: 'verify' });
      migration.versionId = versionId;
      migration.versionNumber = versionNumber;
      migration.status = 'published';
    }

    // ---------- 阶段 9：读回校验 ----------
    const sink = new Sink(migration.id, flowId, 'verify');
    const verify = await verifyMigration(migration, sink);
    updateMigration(migration.id, { verifySummary: JSON.stringify(verify) });
    migration.verifySummary = JSON.stringify(verify);
    sink.log(verify.ok ? 'success' : 'warn', `读回校验${verify.ok ? '通过' : '存在告警'}: 节点 ${verify.target.nodeCount}/${verify.target.expectedNodeCount}，边 ${verify.target.edgeCount}/${verify.target.expectedEdgeCount}，残留变量 ${verify.residual.length} 处${verify.source.prunedNodeCount ? `，已清理不可达节点 ${verify.source.prunedNodeCount} 个` : ''}`);

    emitMigrationEvent({ event: 'flow', migrationId: migration.id, flowId, status: 'published', message: '迁移完成' });
    return migration;
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    updateMigration(migration.id, { status: 'failed', error: msg });
    migration.status = 'failed';
    migration.error = msg;
    const sink = new Sink(migration.id, flowId, migration.stage ?? 'read_source');
    sink.log('error', `流程迁移失败: ${msg}`);
    emitMigrationEvent({ event: 'flow', migrationId: migration.id, flowId, status: 'failed', error: msg });
    return migration;
  }
}

function resumePoint(m: MigrationRecord): number {
  // 阶段序号：read_source=0 parse=1 extract=2 match=3 create_deps=4 create_workflow=5 save_draft=6 publish=7 verify=8
  if (!m.sourceJson) return 0;
  if (!m.parsedSummary) return 1;
  if (!m.dsl) return 2;
  if (m.status === 'read_ok' || m.status === 'mapped') return 4;
  if (m.status === 'deps_ready') return 5;
  if (m.status === 'written') return 7;
  if (m.status === 'published') return 8;
  if (m.status === 'failed') {
    // 失败重跑：从最后一个完成的检查点继续
    if (m.targetWorkflowId) return m.versionId ? 8 : 7;
    return 4;
  }
  return 0;
}

function extractHost(plan: DepPlan): string | null {
  const payload = plan.payload as any;
  if (!payload?.url) return null;
  try { return new URL(payload.url).host; } catch { return null; }
}

/** 从 DSL 依赖标记 + 依赖登记表重建 depMap（断点续跑） */
function rebuildDepMap(dslJson: string): Map<string, DepMapValue> {
  const map = new Map<string, DepMapValue>();
  const re = /\$dep(Version)?":\{"kind":"([^"]+)","key":"([^"]+)"\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(dslJson))) {
    const kind = m[2];
    const key = m[3];
    const dep = getDepByKey(kind, key);
    if (dep) map.set(`${kind}|${key}`, { id: dep.targetId, versionId: dep.versionId ?? null });
  }
  return map;
}

// ============ 批量执行（SOP：先读完全部源 → 统一重建依赖 → 逐条写入发布） ============
export async function runBatch(flowIds: number[], opts: { dryRun: boolean; resume?: boolean; force?: boolean }): Promise<Array<{ flowId: number; migrationId: number; status: string; error: string | null }>> {
  const results: Array<{ flowId: number; migrationId: number; status: string; error: string | null }> = [];
  emitMigrationEvent({ event: 'batch', total: flowIds.length, done: 0, message: '批量执行开始' });

  // 已发布的流程直接跳过：不再重新读源/准备，避免把「已发布 + 读回校验」的展示状态降级为匹配阶段
  const publishedIds = new Set<number>();
  if (!opts.dryRun && !opts.force) {
    for (const id of flowIds) {
      if (getLatestMigration(id)?.status === 'published') publishedIds.add(id);
    }
  }

  // 阶段 A：逐条读取/解析/抽取（读侧）
  const plansByFlow = new Map<number, DepPlan[]>();
  const usedCodes = new Set<string>();
  for (let i = 0; i < flowIds.length; i++) {
    const flowId = flowIds[i];
    if (publishedIds.has(flowId)) {
      const m = getLatestMigration(flowId)!;
      emitMigrationEvent({ event: 'flow', migrationId: m.id, flowId, status: 'skipped', message: '已发布，跳过' });
      emitMigrationEvent({ event: 'batch', total: flowIds.length, done: i, flowId, message: '已发布，跳过' });
      continue;
    }
    emitMigrationEvent({ event: 'batch', total: flowIds.length, done: i, flowId, message: '读取源与抽取依赖' });
    const m = await runSingleFlow(flowId, { dryRun: false, stopAfter: 'match_address', force: opts.force });
    if (m.status === 'failed') {
      results.push({ flowId, migrationId: m.id, status: 'failed', error: m.error });
      continue;
    }
    // 收集计划（加载人工确认编辑，LLM 复用选择在批量依赖创建时生效）
    const { plans } = await collectPlansWithEdits(m.id, JSON.parse(m.sourceJson!), (getFlow(flowId)?.targetName || getFlow(flowId)?.sourceName) ?? '');
    plansByFlow.set(flowId, plans ?? []);
  }

  // 阶段 B：统一重建依赖（全局去重）
  const allPlans = [...plansByFlow.values()].flat();
  const batchSink = {
    log: (level: any, message: string, detail?: any) => {
      addLog({ migrationId: -1, stage: 'create_deps', level, message, ...detail });
      emitMigrationEvent({ event: 'stage', stage: 'create_deps', level, message, ...detail });
    },
  };
  let depMap = new Map<string, DepMapValue>();
  if (!opts.dryRun) {
    batchSink.log('info', `批量依赖重建开始：合并 ${allPlans.length} 项计划（跨流程去重）`);
    depMap = await registry.ensurePlans(allPlans, batchSink as any);
  }

  // 阶段 C：逐条写入发布（共享 depMap + usedCodes）
  let done = 0;
  for (const flowId of flowIds) {
    if (publishedIds.has(flowId)) {
      const m = getLatestMigration(flowId)!;
      results.push({ flowId, migrationId: m.id, status: m.status, error: null });
      done++;
      emitMigrationEvent({ event: 'batch', total: flowIds.length, done, flowId, message: `第 ${done}/${flowIds.length} 条处理完成（已发布，跳过）` });
      continue;
    }
    const m = await runSingleFlow(flowId, { dryRun: opts.dryRun, batchDepMap: depMap, usedCodes, force: opts.force });
    results.push({ flowId, migrationId: m.id, status: m.status, error: m.error });
    done++;
    emitMigrationEvent({ event: 'batch', total: flowIds.length, done, flowId, message: `第 ${done}/${flowIds.length} 条处理完成` });
  }
  emitMigrationEvent({ event: 'batch', total: flowIds.length, done: flowIds.length, message: '批量执行结束' });
  return results;
}

// ============ 读回校验 ============
async function verifyMigration(m: MigrationRecord, sink: Sink): Promise<any> {
  const source: FlowJSON10 = JSON.parse(m.sourceJson!);
  const srcSummary = parseSummary(source);
  const targetId = m.targetWorkflowId!;
  const { body } = await getWorkflow(targetId);
  let targetNodes: any[] = [];
  let targetEdges: any[] = [];
  const dslRaw = body?.dslContent ?? body?.dsl ?? body?.nodes ?? null;
  if (dslRaw) {
    const parsed = typeof dslRaw === 'string' ? JSON.parse(dslRaw) : dslRaw;
    targetNodes = parsed.nodes ?? [];
    targetEdges = parsed.edges ?? [];
  } else if (body?.nodes) {
    targetNodes = body.nodes;
    targetEdges = body.edges ?? [];
  }
  const typeDist: Record<string, number> = {};
  for (const n of targetNodes) typeDist[n.type] = (typeDist[n.type] ?? 0) + 1;
  const residual = scanResidual({ nodes: targetNodes, edges: targetEdges });
  const nullApiIds: string[] = [];
  for (const n of targetNodes) {
    if (n.type === 'api' && (n.data?.apiId === null || n.data?.apiId === undefined || n.data?.apiId === '')) nullApiIds.push(n.id);
    if (n.type === 'llm' && (n.data?.model === null || n.data?.model === undefined)) nullApiIds.push(n.id);
    if (n.type === 'loop' && (!n.data?.workflowId || !n.data?.versionId)) nullApiIds.push(n.id);
  }
  // 校验基准以「本次生成并写入的 DSL」为准：源流程中的不可达历史节点已被清理，
  // 不能再用源节点数直接比较（否则会误报 10/11）。
  const expected = m.dsl ? JSON.parse(m.dsl) as { nodes?: any[]; edges?: any[] } : null;
  const expectedNodes = expected?.nodes?.length ?? srcSummary.nodeCount;
  const expectedEdges = expected?.edges?.length ?? source.edges.length;
  const pruned = (() => {
    try {
      return (JSON.parse(m.warnings || '[]') as string[]).filter(w => w.startsWith('已删除不可达节点')).length;
    } catch { return 0; }
  })();
  const ok = targetNodes.length === expectedNodes
    && targetEdges.length === expectedEdges
    && residual.length === 0
    && nullApiIds.length === 0;
  return {
    ok,
    source: {
      nodeCount: srcSummary.nodeCount,
      edgeCount: source.edges.length,
      typeDist: srcSummary.typeDist,
      prunedNodeCount: pruned,
      usableNodeCount: expectedNodes,
    },
    target: {
      nodeCount: targetNodes.length,
      edgeCount: targetEdges.length,
      expectedNodeCount: expectedNodes,
      expectedEdgeCount: expectedEdges,
      typeDist,
    },
    residual,
    nullApiIds,
    publishedVersion: m.versionNumber ?? null,
  };
}

/** 重跑（断点续跑入口） */
export async function resumeMigration(flowId: number): Promise<MigrationRecord> {
  const m = getLatestMigration(flowId);
  if (!m) return runSingleFlow(flowId, { dryRun: false });
  if (m.status === 'published') return m;
  resetMigrationForRetry(m.id);
  return runSingleFlow(flowId, { dryRun: false });
}
