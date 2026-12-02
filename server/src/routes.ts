// Express 路由
import { Router, Request, Response } from 'express';
import { getSettings, saveSettings, listFlows, getFlow, insertFlow, updateFlow, deleteFlow, setFlowSourceMode, setFlowSourceJson, clearFlowSourceJson, getLatestMigration, getMigration, listMigrations, listMigrationsAll, softDeleteMigration, listLogs, listNodeMappings, updateNodeMapping, listDeps, listTestCases, createTestCase, deleteTestCase, getCompareRecord, listCompareRecords, updateCompareVerdict, getImportSession, saveImportSession, resetConsoleData, setMigrationsTest, passwordStorageStatus, listBuildTasks, getBuildTask, createBuildTask, updateBuildTask, deleteBuildTask, listBuildChatMessages, appendBuildChatMessage, clearBuildChatMessages, listDocTemplates, upsertDocTemplate, deleteDocTemplate, listSnippetRows, upsertSnippetRow, listAibuildTasks, getAibuildTask, createAibuildTask, updateAibuildTask, findAibuildByWorkflow, deleteAibuildTask as dbDeleteAibuildTask,
  listUserPerms, getUserPerm, upsertUserPerm, deleteUserPerm, deleteSessionsOfUser,
  listRoles, getRole, upsertRole, deleteRole,
  listAuditLogs, distinctAuditActions, purgeAuditLogs, insertAudit, setPwCollectOperator,
} from './db';
import { encrypt, maskPassword, isMasked, getKeyInfo } from './crypto';
import { PASSWORD_MASK, RUN_PLACEHOLDERS, isMockMode } from './constants';
import { connectivityTest, getCaptcha10, hasToken, login, resetSessions, getSessionInfo } from './auth';
import { buildTemplate, parseUpload, commitImport, exportImportErrors } from './excel';
import { readFlowById, listModels10, listFlows10, readFlowDiagnostics } from './api10';
import { listLlmConfigs20, createLlmConfig20, updateLlmConfig20, deleteLlmConfig20, testLlmConfig20, invokeLlmConfig20, deleteWorkflow, listWorkflows, getWorkflow, listWorkflowVersions, getWorkflowVersionDetail, listFolderTree20, listTags20, createTag20 } from './api20';
import { redact, truncate } from './httpClient';
import { probeLatency } from './probe';
import { runSingleFlow, runBatch, resumeMigration } from './pipeline/runner';
import { bus } from './pipeline/events';
import { buildPreflight } from './pipeline/preflight';
import { buildEdgeAudit } from './pipeline/edgeAudit';
import { buildMigrationAudit } from './pipeline/migrationAudit';
import { executeCompare, executeCompareBatch, isRunConfigured } from './compare/adapter';
import { exportTables, flowsReportSpecs, migrationResultsSpecs, placeholderReportSpecs, toFillReportSpecs, residualReportSpecs, compareReportSpecs, importErrorsSpecs } from './export';
import { SAMPLE_FLOW_ID, sampleFlow } from './mock/sampleFlow';
import { resetMock, mockState } from './mock/mockSystem';
import { REQUIREMENT_TEMPLATES, STEP_KINDS, emptyRequirement, parseRequirementLocal, generateIr, buildDsl, validateBuild, buildReport, exportDslPayload, exportDslFileName, importDslPayload, emitBuildEvent, derivePlan, normalizeChatbotStartInputs, checkDocTemplateFields } from './build';
import { publishBuildTask, runBuildVerify } from './buildExecutor';
import { summarizeVersionDsl } from './buildReleaseNotes';
import { buildAutoVersionSummaries } from './buildVersionSummaries';
import { buildChatReply, buildLlmChatPrompt, buildScenarioChatReply, parseChatModelReply } from './buildChat';
import { SnippetRegistry } from './buildGraph/snippetRegistry';
import { buildGraphPrompt, applyPlannerText, parseGraphFromTask, describePatch, normalizeEnvironment, GRAPH_PLANNER_SYSTEM } from './buildGraph/graphChat';
import type { GraphPatch } from './buildGraph/types';
import { extractFragmentSequence } from './buildGraph/extract';
import {
  PERMS, seedRoles, permsOfRole, loginAgainstPlatform, setSessionCookie, clearSessionCookie,
  resolveUser, requirePerm, authEnabled,
} from './authz';
import { audit, actionLabel, redactDetail } from './audit';
import { runBackup, listBackups, backupRootOf } from './backup';
import { buildByFragments } from './buildGraph/applier';
import { pickFallback } from './buildGraph/fallbacks';
import { loadOptimizeSkill, restoreOptimizeSkill, loadPolishSkill, OPTIMIZE_SKILL_NAME, POLISH_SKILL_NAME } from './aibuild/skill';
import { extractOptimized } from './aibuild/extract';
import { detectScenario, SCENARIO_DEFAULTS } from './buildScenarios';
import { requirementFromPlatform, normalizePlatformWorkflow, appTypeOfCategory } from './buildPlatform';
import { repairLoop } from './buildRepair';
import { startPromptCollect, cancelPromptCollect, isCollectRunning, buildVersionDiff, buildNodeHistory, versionChangeStatus, buildVersionChanges, recollectPromptWorkflow, inspectPlatformPrompts } from './promptCollect';
import { listPwCollects, listPwWorkflows, getPwWorkflow, listPwVersions, getPwVersion, listPwPrompts, listPwPromptsByWorkflow, deletePwData, clearPwCollects, pwStats } from './db';

const router = Router();
const running = new Set<number>(); // 执行中的 flowId 集合
let batchRunning = false;

const ok = (res: Response, data: unknown) => res.json({ code: 0, data });
const fail = (res: Response, status: number, message: string) => res.status(status).json({ code: status, message });

/** 剔除历史配置中的 mock 字段：正式版不再向界面暴露任何演示开关 */
function withoutMock<T extends Record<string, any>>(general: T): Omit<T, 'mock'> {
  const { mock: _drop, ...rest } = general ?? ({} as T);
  return rest;
}

// ============ 设置 ============
router.get('/settings', (_req, res) => {
  const s = getSettings();
  ok(res, {
    envLabel: s.envLabel,
    sys10: { ...s.sys10, password: maskPassword(s.sys10.password) },
    sys20: { ...s.sys20, password: maskPassword(s.sys20.password) },
    run10: s.run10,
    run20: s.run20,
    general: withoutMock(s.general),
    llmMap: s.llmMap,
    llmDefaultId: s.llmDefaultId ?? '',
    runPlaceholders: RUN_PLACEHOLDERS,
  });
});

router.put('/settings', requirePerm('settings.update'), (req, res) => {
  // 敏感字段在 audit 内自动脱敏
  const cur = getSettings();
  const b = req.body ?? {};
  const mergePass = (oldPwd: string, newPwd: string | undefined) => {
    if (newPwd === undefined || newPwd === '' || isMasked(newPwd)) return oldPwd;
    return encrypt(newPwd);
  };
  const llmMap = Array.isArray(b.llmMap)
    ? b.llmMap.map((e: any) => ({
        v10Code: String(e?.v10Code ?? '').trim(),
        v10Name: String(e?.v10Name ?? '').trim(),
        v20Id: String(e?.v20Id ?? '').trim(),
        v20Name: String(e?.v20Name ?? '').trim(),
      })).filter((e: any) => e.v10Code || e.v20Name)
    : cur.llmMap;
  const next = {
    envLabel: b.envLabel ?? cur.envLabel,
    sys10: {
      ...cur.sys10,
      ...(b.sys10 ?? {}),
      password: mergePass(cur.sys10.password, b.sys10?.password),
    },
    sys20: {
      ...cur.sys20,
      ...(b.sys20 ?? {}),
      password: mergePass(cur.sys20.password, b.sys20?.password),
    },
    run10: { ...cur.run10, ...(b.run10 ?? {}) },
    run20: { ...cur.run20, ...(b.run20 ?? {}) },
    general: { ...withoutMock(cur.general), ...withoutMock(b.general ?? {}) },
    llmMap,
    llmDefaultId: typeof b.llmDefaultId === 'string' ? b.llmDefaultId : cur.llmDefaultId ?? '',
  };
  saveSettings(next);
  // 只有连接信息（地址/账号/密码）变化时才清空登录态。
  // 仅修改环境标识、模型匹配或高级参数时保留已有 1.0/2.0 登录，避免从设置页返回迁移页后还要重新登录。
  const connChanged =
    next.sys10.frontendUrl !== cur.sys10.frontendUrl ||
    next.sys10.backendUrl !== cur.sys10.backendUrl ||
    next.sys10.username !== cur.sys10.username ||
    next.sys10.password !== cur.sys10.password ||
    next.sys20.url !== cur.sys20.url ||
    next.sys20.username !== cur.sys20.username ||
    next.sys20.password !== cur.sys20.password;
  if (connChanged) resetSessions();
  audit(req, {
    action: 'settings.update', targetType: 'settings',
    detail: { connChanged, sys20Url: next.sys20?.url, sys20User: next.sys20?.username },
  });
  ok(res, { saved: true, sessionsReset: connChanged });
});

// 连接状态：供迁移执行页直接查看/修复登录，不必跳到系统配置
router.get('/connection/status', (_req, res) => {
  const s = getSettings();
  const configured = (sys: { username?: string; password?: string }, address: string) =>
    Boolean(String(address ?? '').trim() && String(sys.username ?? '').trim() && sys.password);
  ok(res, {
    v10: {
      label: '智能体 1.0（源系统）',
      configured: configured(s.sys10, s.sys10.backendUrl),
      loggedIn: hasToken('v10'),
      address: s.sys10.backendUrl || s.sys10.frontendUrl || '',
      username: s.sys10.username || '',
      needsCaptcha: true,
    },
    v20: {
      label: '智能体 2.0（目标系统）',
      configured: configured(s.sys20, s.sys20.url),
      loggedIn: hasToken('v20'),
      address: s.sys20.url || '',
      username: s.sys20.username || '',
      needsCaptcha: false,
    },
    envLabel: s.envLabel,
    checkedAt: new Date().toISOString(),
  });
});

// ============ 会话与密钥运维（系统页展示；不返回密钥/密码/token） ============
router.get('/security/status', (_req, res) => {
  const key = getKeyInfo();
  const pwd = passwordStorageStatus();
  ok(res, {
    encryption: {
      algorithm: 'AES-256-GCM',
      storage: '本地密钥文件（data/.wmc.key）',
      plaintextOnDisk: pwd.v10 === 'plaintext' || pwd.v20 === 'plaintext',
      logsRedacted: true,
    },
    key,
    passwords: {
      v10: pwd.v10 === 'encrypted' ? '已加密存储' : pwd.v10 === 'plaintext' ? '检测到明文（下次保存会自动加密）' : pwd.v10 === 'empty' ? '未填写' : '未知',
      v20: pwd.v20 === 'encrypted' ? '已加密存储' : pwd.v20 === 'plaintext' ? '检测到明文（下次保存会自动加密）' : pwd.v20 === 'empty' ? '未填写' : '未知',
    },
    sessions: { v10: getSessionInfo('v10'), v20: getSessionInfo('v20') },
    backupHint: '备份：停止服务后复制 data/.wmc.key 到安全位置（保持 600 权限）。恢复：把同一密钥文件放回 data/ 再启动，已保存的密码即可解密。',
    rotateHint: '轮换：备份 .wmc.key 与 settings 后，删除/改名 .wmc.key → 重启服务生成新密钥 → 到系统配置重新填写两个系统的密码并保存 → 重新测试连接。旧密钥不要与项目一起打包分发。',
  });
});

// ============ 测试工作流治理（本地指纹检测 + 标记；不自动删除 2.0） ============
router.get('/governance/duplicates', (_req, res) => {
  const flows = listFlows();
  const flowById = new Map(flows.map(f => [f.id, f]));
  const migrations = listMigrations();
  const groups = new Map<string, any>();
  for (const m of migrations) {
    const f = flowById.get(m.flowId);
    if (!f) continue;
    const targetCode = m.targetCodeFinal || f.targetCode || f.sourceCode;
    // 指纹按「1.0 源流程」聚合：同一源流程多次迁移/双模式验证都会归到一组，便于识别测试产物
    const key = f.sourceId || f.sourceCode;
    const g = groups.get(key) ?? { key, sourceCode: f.sourceCode, sourceName: f.sourceName, sourceId: f.sourceId, targetCodes: [] as string[], entries: [] };
    if (!g.targetCodes.includes(targetCode)) g.targetCodes.push(targetCode);
    g.entries.push({
      migrationId: m.id, flowId: m.flowId, status: m.status, stage: m.stage,
      targetCode,
      targetWorkflowId: m.targetWorkflowId, versionNumber: m.versionNumber,
      updatedAt: m.updatedAt, error: m.error, isTest: Number(m.isTest ?? 0), remark: f.remark,
    });
    groups.set(key, g);
  }
  const list = [...groups.values()]
    .map(g => {
      const workflowIds: string[] = [...new Set<string>(g.entries.map((e: any) => String(e.targetWorkflowId ?? '')).filter(Boolean))];
      const testCount = g.entries.filter((e: any) => e.isTest).length;
      return { ...g, workflowIds, duplicate: workflowIds.length > 1, testCount };
    })
    .filter(g => g.duplicate || g.testCount > 0)
    .sort((a, b) => (b.workflowIds.length - a.workflowIds.length) || (b.entries.length - a.entries.length));
  ok(res, {
    checkedAt: new Date().toISOString(),
    totalMigrations: migrations.length,
    duplicateGroups: list.filter(g => g.duplicate).length,
    testMarked: migrations.filter(m => Number(m.isTest)).length,
    groups: list,
  });
});

router.post('/governance/mark-test', (req, res) => {
  const ids = Array.isArray(req.body?.migrationIds)
    ? req.body.migrationIds.map(Number).filter((n: number) => Number.isFinite(n))
    : [];
  if (!ids.length) return fail(res, 400, '缺少 migrationIds');
  const isTest = req.body?.isTest !== false;
  ok(res, { updated: setMigrationsTest(ids, isTest), isTest });
});

router.post('/test/connect', async (req, res) => {  const system = req.body?.system;
  if (system !== 'v10' && system !== 'v20') return fail(res, 400, 'system 必须是 v10 或 v20');
  const result = await connectivityTest(system, typeof req.body?.captcha === 'string' ? req.body.captcha : undefined);
  ok(res, result);
});

// 1.0 登录验证码：GET /sys/randomImage/{checkKey} → { image, checkKey }（2.0 无需验证码）
router.get('/test/captcha', async (req, res) => {
  const system = req.query.system === 'v20' ? 'v20' : 'v10';
  if (system === 'v20') return fail(res, 400, '2.0 登录无需验证码');
  try {
    const r = await getCaptcha10();
    ok(res, { system: 'v10', image: r.image, checkKey: r.checkKey, mock: isMockMode() });
  } catch (e: any) {
    fail(res, 502, `获取验证码失败: ${e?.message ?? e}`);
  }
});

// 模型匹配候选：1.0 模型列表（POST /system/aiLlmProvider/grid） + 2.0 LLM 配置列表（/api/llm-configs）
// 可选 ?captcha=xxxx：携带 1.0 登录验证码，服务端先登录再读取 1.0 模型（省去单独点「测试连接与登录」）
router.get('/llm/candidates', async (req, res) => {
  const settings = getSettings();
  const out: {
    v10: Array<{ code: string; name: string; category?: string; url?: string }>;
    v20: Array<{ id: string; name: string; modelName: string; endpoint: string; status: unknown }>;
    v10Error: string | null;
    v20Error: string | null;
    v20Url: string;
    fetchedAt: string;
  } = {
    v10: [], v20: [], v10Error: null, v20Error: null,
    v20Url: settings.sys20.url || '未填写 2.0 地址',
    fetchedAt: new Date().toISOString(),
  };
  const captcha = typeof req.query.captcha === 'string' ? req.query.captcha.trim() : '';
  try {
    // 已有登录态时忽略验证码，避免重复提交一次性验证码导致失败
    if (captcha && !hasToken('v10')) await login('v10', { captcha });
    out.v10 = (await listModels10()).map(m => ({ code: m.code, name: m.name, category: m.category, url: m.url }));
  } catch (e: any) {
    out.v10Error = e?.message ?? String(e);
  }
  try {
    out.v20 = (await listLlmConfigs20()).map(l => ({
      id: l.id,
      name: l.name ?? '',
      modelName: l.modelName ?? l.name ?? '',
      endpoint: typeof l.endpoint === 'string' ? l.endpoint : '',
      status: l.status ?? null,
    }));
  } catch (e: any) {
    out.v20Error = e?.message ?? String(e);
  }
  ok(res, out);
});

// ============ 模型节点（LLM 配置管理 + 调用测试 + 默认模型） ============
// 数据源：真实模式转发 2.0 /api/llm-configs（update/delete/test 契约【待确认】，见 constants.ts）；
// Mock 模式由内存仿真提供同等行为。密钥类字段（apiKey 等）读取时一律掩码、写入掩码值时不回传，
// 全程不落盘、不进日志（redact 已覆盖 apiKey 模式）。
const LLM_SECRET_KEYS = ['apiKey', 'apiSecret', 'password', 'token'];

function maskLlmSecrets(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (LLM_SECRET_KEYS.includes(k)) {
      out[k] = v ? PASSWORD_MASK : '';
      out[`has_${k}`] = Boolean(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function stripMaskedSecrets(body: Record<string, unknown>): Record<string, unknown> {
  const out = { ...body };
  for (const k of LLM_SECRET_KEYS) {
    if (out[k] === undefined || out[k] === null || out[k] === '' || isMasked(String(out[k]))) delete out[k];
  }
  return out;
}

/** 归一化测试调用的模型回复文本（真实响应形状待现场确认，兼容常见字段） */
function extractLlmReply(body: any): string {
  if (typeof body?.reply === 'string') return body.reply;
  if (typeof body?.content === 'string') return body.content;
  if (typeof body?.text === 'string') return body.text;
  const choice = Array.isArray(body?.choices) ? body.choices[0] : null;
  const msg = choice?.message ?? choice?.delta ?? null;
  if (typeof msg?.content === 'string') return msg.content;
  if (typeof choice?.text === 'string') return choice.text;
  if (typeof body?.data === 'string') return body.data;
  if (typeof body?.result === 'string') return body.result;
  return JSON.stringify(body ?? null).slice(0, 2000);
}

// 列表：返回掩码后的配置 + 默认模型 id（不回传任何密钥明文）
router.get('/llm/configs', async (_req, res) => {
  try {
    const s = getSettings();
    const rows = (await listLlmConfigs20()).map(l => maskLlmSecrets({ ...l }));
    ok(res, { rows, defaultId: s.llmDefaultId ?? '', fetchedAt: new Date().toISOString() });
  } catch (e: any) {
    fail(res, 502, `读取 2.0 LLM 配置失败: ${e?.message ?? e}`);
  }
});

// 单条详情：同样掩码返回（编辑弹窗回显用；契约同 2.0 GET /api/llm-configs/{id}）
router.get('/llm/configs/:id', async (req, res) => {
  try {
    const rows = await listLlmConfigs20();
    const row = rows.find(l => l.id === req.params.id);
    if (!row) return fail(res, 404, '模型配置不存在');
    ok(res, maskLlmSecrets({ ...row }));
  } catch (e: any) {
    fail(res, 502, `读取 2.0 LLM 配置失败: ${e?.message ?? e}`);
  }
});

// 新增模型配置（掩码值/空密钥不回传，避免误清空 2.0 已有密钥）
router.post('/llm/configs', async (req, res) => {
  const b = stripMaskedSecrets((req.body ?? {}) as Record<string, unknown>);
  if (!String(b.name ?? '').trim()) return fail(res, 400, '配置名称必填');
  if (!String(b.modelName ?? '').trim()) return fail(res, 400, '模型名称（modelName）必填');
  try {
    const r = await createLlmConfig20(b);
    ok(res, { id: r.id });
  } catch (e: any) {
    fail(res, 502, e?.message ?? String(e));
  }
});

router.put('/llm/configs/:id', async (req, res) => {
  const b = stripMaskedSecrets((req.body ?? {}) as Record<string, unknown>);
  try {
    await updateLlmConfig20(req.params.id, b);
    ok(res, { updated: true });
  } catch (e: any) {
    fail(res, 502, e?.message ?? String(e));
  }
});

// 删除模型配置（不可逆；前端需用户显式确认后才会调用）
router.delete('/llm/configs/:id', async (req, res) => {
  try {
    await deleteLlmConfig20(req.params.id);
    const s = getSettings();
    if ((s.llmDefaultId ?? '') === req.params.id) saveSettings({ ...s, llmDefaultId: '' });
    ok(res, { deleted: true });
  } catch (e: any) {
    fail(res, 502, e?.message ?? String(e));
  }
});

// 调用测试：POST {message} → 归一化返回 {ok, reply, modelName, latencyMs, tokenUsage, rawPreview(脱敏)}
router.post('/llm/configs/:id/test', async (req, res) => {
  const message = String((req.body ?? {}).message ?? '').trim() || '你好，请简单介绍你自己。';
  try {
    const started = Date.now();
    const reply = await invokeLlmConfig20(req.params.id, '你是连通性测试助手，请直接回答用户，不要输出多余说明。', message, { timeoutMs: 30000, maxTokens: 256 });
    ok(res, {
      ok: true,
      reply,
      modelName: '',
      latencyMs: Date.now() - started,
      tokenUsage: null,
      rawPreview: redact(truncate(reply, 800)),
    });
  } catch (e: any) {
    fail(res, 502, e?.message ?? String(e));
  }
});

// 设为默认模型（AgentFlow 对话框构建默认选择该模型）
router.post('/llm/configs/:id/default', (req, res) => {
  const s = getSettings();
  saveSettings({ ...s, llmDefaultId: String(req.params.id ?? '') });
  ok(res, { defaultId: req.params.id });
});

// 文件夹树（真实 2.0 实测接口 GET /api/folders/tree；Mock 模式由 mockSystem 返回）
// 每次调用都实时从 2.0（系统配置中的目标地址）拉取，不缓存 —— 前端「刷新」即重新调用本接口。
// 返回 source 字段供前端展示目录来源（2.0 地址 / 开发仿真）。
router.get('/folders', async (_req, res) => {
  try {
    const tree = await listFolderTree20();
    const s = getSettings();
    ok(res, {
      tree,
      fetchedAt: new Date().toISOString(),
      source: isMockMode()
        ? { label: '开发仿真（WMC_MOCK=1）', url: '' }
        : { label: '智能体 2.0', url: String(s.sys20?.url ?? '') },
    });
  } catch (e: any) {
    fail(res, 502, `读取 2.0 文件夹失败: ${e?.message ?? e}`);
  }
});

// ============ 流程清单 ============
router.get('/flows', (_req, res) => {
  ok(res, listFlows().map(f => ({ ...f, migration: getLatestMigration(f.id) ? { id: getLatestMigration(f.id)!.id, status: getLatestMigration(f.id)!.status, stage: getLatestMigration(f.id)!.stage, targetWorkflowId: getLatestMigration(f.id)!.targetWorkflowId, versionNumber: getLatestMigration(f.id)!.versionNumber, error: getLatestMigration(f.id)!.error } : null })));
});

router.post('/flows', (req, res) => {
  const b = req.body ?? {};
  if (!b.sourceCode || !b.sourceId) return fail(res, 400, '源编码与源流程 id 必填');
  const id = insertFlow({
    sourceCode: String(b.sourceCode), sourceName: String(b.sourceName ?? ''),
    sourceId: String(b.sourceId), targetCode: String(b.targetCode ?? b.sourceCode),
    targetName: String(b.targetName ?? b.sourceName ?? b.sourceCode),
    targetFolder: String(b.targetFolder ?? ''),
    visibility: b.visibility === 1 || b.visibility === '1' || b.visibility === '共享' ? 1 : 0,
    remark: String(b.remark ?? ''),
  });
  ok(res, { id });
});

router.put('/flows/:id', (req, res) => {
  const id = Number(req.params.id);
  const f = getFlow(id);
  if (!f) return fail(res, 404, '流程不存在');
  const b = req.body ?? {};
  updateFlow(id, {
    sourceCode: String(b.sourceCode ?? f.sourceCode), sourceName: String(b.sourceName ?? f.sourceName),
    sourceId: String(b.sourceId ?? f.sourceId), targetCode: String(b.targetCode ?? f.targetCode),
    targetName: String(b.targetName ?? f.targetName), targetFolder: String(b.targetFolder ?? f.targetFolder),
    visibility: b.visibility === 1 || b.visibility === '1' || b.visibility === '共享' ? 1 : b.visibility === 0 || b.visibility === '0' || b.visibility === '私有' ? 0 : f.visibility,
    remark: String(b.remark ?? f.remark),
  });
  ok(res, { updated: true });
});

// 读源模式切换：v10=原有模式（1.0 API 读取，需 token/验证码）；dsl=DSL 模式（上传 1.0 导出 JSON，免 1.0 连接）
router.put('/flows/:id/source-mode', (req, res) => {
  const id = Number(req.params.id);
  const f = getFlow(id);
  if (!f) return fail(res, 404, '流程不存在');
  const mode = String(req.body?.mode ?? '');
  if (mode !== 'v10' && mode !== 'dsl') return fail(res, 400, 'mode 必须是 v10 或 dsl');
  setFlowSourceMode(id, mode);
  if (mode === 'v10') clearFlowSourceJson(id); // 切回原有模式时清空上传 JSON，避免误用
  ok(res, { updated: true, sourceMode: mode });
});

// DSL 模式：上传 1.0 导出的 flowData JSON（{nodes, edges} 直挂顶层），自动切换为 dsl 模式
router.post('/flows/:id/source-json', async (req, res) => {
  const id = Number(req.params.id);
  const f = getFlow(id);
  if (!f) return fail(res, 404, '流程不存在');
  try {
    const file = (req as any).file;
    if (!file) return fail(res, 400, '未收到文件');
    const source = JSON.parse(file.buffer.toString('utf8'));
    if (!source || !Array.isArray(source.nodes) || !Array.isArray(source.edges)) {
      return fail(res, 400, 'JSON 结构异常（缺少 nodes/edges，请使用 1.0 工作流「导出JSON」得到的文件）');
    }
    if (!source.nodes.length) return fail(res, 400, 'JSON 中节点为空，请确认导出内容完整');
    setFlowSourceJson(id, JSON.stringify(source), file.originalname || 'flowData.json');
    ok(res, { uploaded: true, fileName: file.originalname ?? '', parsedSummary: parseSummaryLocal(source) });
  } catch (e: any) {
    fail(res, 500, `解析失败: ${e?.message ?? e}`);
  }
});

router.delete('/flows/:id', (req, res) => {
  deleteFlow(Number(req.params.id));
  ok(res, { deleted: true });
});

// ============ Excel 模板 / 导入 ============
router.get('/export/template', async (_req, res) => {
  const buf = await buildTemplate();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('工作流迁移-流程清单模板.xlsx')}`);
  res.send(buf);
});

router.post('/import/preview', async (req, res) => {
  try {
    const file = (req as any).file;
    if (!file) return fail(res, 400, '未收到文件');
    const session = await parseUpload(file.buffer, file.originalname);
    saveImportSession(session);
    ok(res, {
      sessionId: session.id, fileName: session.fileName, total: session.total, headerOk: session.headerOk,
      headerIssues: session.headerIssues, rows: session.rows,
    });
  } catch (e: any) {
    fail(res, 500, `解析失败: ${e?.message ?? e}`);
  }
});

router.post('/import/commit', (req, res) => {
  const { sessionId, rowNos } = req.body ?? {};
  const session = getImportSession(sessionId);
  if (!session) return fail(res, 404, '导入会话不存在或已过期');
  const result = commitImport(session, Array.isArray(rowNos) ? rowNos.map(Number) : []);
  ok(res, result);
});

router.get('/import/session/:id', (req, res) => {
  const session = getImportSession(req.params.id);
  if (!session) return fail(res, 404, '会话不存在');
  ok(res, session);
});

router.get('/export/import-errors/:sessionId', async (req, res) => {
  const fmt = (req.query.fmt as string) === 'csv' ? 'csv' : (req.query.fmt as string) === 'md' ? 'md' : 'xlsx';
  const r = await exportImportErrors(req.params.sessionId, fmt);
  res.setHeader('Content-Type', r.contentType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(r.filename)}`);
  res.send(r.buffer);
});

// ============ 源流程读取 ============
// 1.0 流程列表（供“从 1.0 选择流程”搜索/前缀筛选；接口不可用时返回 available=false，前端回退粘贴 id）
router.get('/v10/flows', async (req, res) => {
  const keyword = String(req.query.keyword ?? '').trim();
  try {
    const { flows, raw } = await listFlows10(keyword || undefined);
    ok(res, {
      available: true, flows, total: flows.length,
      httpStatus: raw.httpStatus, durationMs: raw.durationMs,
      fetchedAt: new Date().toISOString(),
    });
  } catch (e: any) {
    ok(res, {
      available: false, flows: [], total: 0, error: e?.message ?? String(e),
      hint: '1.0 流程列表接口不可用（默认 /bpm/aiBpmModel/list）。可直接粘贴流程 id 读取，或先用 Excel 清单导入。',
    });
  }
});

// 粘贴 1.0 流程 id → 直接读取并返回解析摘要（不写入清单，供确认后加入）
router.post('/source/read-by-id', async (req, res) => {
  const sourceId = String(req.body?.sourceId ?? '').trim();
  if (!sourceId) return fail(res, 400, 'sourceId 必填');
  try {
    const { flow: source, raw } = await readFlowById(sourceId);
    ok(res, {
      sourceId,
      sourceJson: source,
      parsedSummary: parseSummaryLocal(source),
      diagnostics: readFlowDiagnostics(raw, { metaInfoPresent: true }),
    });
  } catch (e: any) {
    fail(res, 502, e?.message ?? String(e));
  }
});

router.post('/source/read', async (req, res) => {
  const flowId = Number(req.body?.flowId);
  const flow = getFlow(flowId);
  if (!flow) return fail(res, 404, '流程不存在');
  // DSL 模式：直接返回上传的 1.0 导出 JSON（免 1.0 token/验证码）
  if (flow.sourceMode === 'dsl' && flow.sourceJson) {
    const source = JSON.parse(flow.sourceJson);
    return ok(res, { sourceJson: source, parsedSummary: parseSummaryLocal(source), sourceMode: 'dsl', sourceJsonName: flow.sourceJsonName });
  }
  try {
    const { flow: source } = await readFlowById(flow.sourceId);
    ok(res, { sourceJson: source, parsedSummary: parseSummaryLocal(source), sourceMode: 'v10' });
  } catch (e: any) {
    fail(res, 502, `读取源流程失败: ${e?.message ?? e}`);
  }
});

router.post('/source/upload', async (req, res) => {
  try {
    const file = (req as any).file;
    if (!file) return fail(res, 400, '未收到文件');
    const source = JSON.parse(file.buffer.toString('utf8'));
    if (!source || !Array.isArray(source.nodes) || !Array.isArray(source.edges)) {
      return fail(res, 400, 'JSON 结构异常（缺少 nodes/edges）');
    }
    ok(res, { sourceJson: source, parsedSummary: parseSummaryLocal(source) });
  } catch (e: any) {
    fail(res, 500, `解析失败: ${e?.message ?? e}`);
  }
});

function parseSummaryLocal(flow: any) {
  const typeDist: Record<string, number> = {};
  const apis: string[] = [];
  const llms: string[] = [];
  const subflows: string[] = [];
  const unknownTypes: string[] = [];
  for (const n of flow.nodes ?? []) {
    typeDist[n.type] = (typeDist[n.type] ?? 0) + 1;
    const known = ['StartNode', 'EndNode', 'ApiNode', 'ModelNode', 'ScriptNode', 'SubProcessNode', 'GatewayNode', 'JudgeNode', 'KnowledgeNode', 'PluginNode'];
    if (!known.includes(n.type)) unknownTypes.push(`${n.type}(${n.code})`);
    const o = n.properties?.option ?? {};
    if (n.type === 'ApiNode') apis.push(o.apiCode || o.apiId || o.url || o.path || n.code);
    if (n.type === 'ModelNode') llms.push(String(o.modelCode ?? o.modelName ?? n.code));
    if (n.type === 'SubProcessNode') subflows.push(String(o.subProcessName ?? o.subProcessId ?? n.code));
  }
  return { nodeCount: flow.nodes?.length ?? 0, edgeCount: flow.edges?.length ?? 0, typeDist, apis, llms, subflows, unknownTypes };
}

// ============ 迁移 ============
router.post('/migrate/prepare', async (req, res) => {
  const flowId = Number(req.body?.flowId);
  if (!flowId) return fail(res, 400, 'flowId 必填');
  if (running.has(flowId)) return fail(res, 409, '该流程正在执行中');
  running.add(flowId);
  try {
    const m = await runSingleFlow(flowId, { dryRun: false, stopAfter: 'match_address' });
    ok(res, previewPayload(m.id));
  } catch (e: any) {
    fail(res, 500, e?.message ?? String(e));
  } finally {
    running.delete(flowId);
  }
});

router.get('/migrate/preview/:flowId', (req, res) => {
  const flowId = Number(req.params.flowId);
  const m = getLatestMigration(flowId);
  if (!m) return fail(res, 404, '尚未准备迁移，请先执行「读取与转换」');
  ok(res, previewPayload(m.id));
});

function previewPayload(migrationId: number) {
  const m = getMigration(migrationId)!;
  const mappings = listNodeMappings(migrationId);
  const warnings = (() => { try { return JSON.parse(m.warnings || '[]'); } catch { return []; } })();
  const dsl = (() => { try { return m.dsl ? JSON.parse(m.dsl) : null; } catch { return null; } })();
  return {
    migration: m,
    // 预览始终带上所属工作流，界面上的映射表/画布因此不会与其他流程混淆
    flow: flowBrief(getFlow(m.flowId)),
    mappings,
    warnings,
    dsl,
    apiMappingSummary: m.apiMappingSummary ? JSON.parse(m.apiMappingSummary) : null,
    parsedSummary: m.parsedSummary ? JSON.parse(m.parsedSummary) : null,
    // 迁移前完整性检查：占位子流程 / 依赖缺口 / 丢弃参数 / 未回填依赖
    preflight: buildPreflight({ mappings, warnings, dsl }),
    // 源边 ↔ 目标边对照（发布前确认分支语义）
    edgeAudit: buildEdgeAudit(m.sourceJson, dsl, mappings),
    runConfigured: isRunConfigured(getSettings().run10) && isRunConfigured(getSettings().run20),
  };
}

/** 预览中的工作流身份信息（不包含可能很大的 sourceJson） */
function flowBrief(f: ReturnType<typeof getFlow>) {
  if (!f) return null;
  return {
    id: f.id,
    sourceCode: f.sourceCode,
    sourceName: f.sourceName,
    sourceId: f.sourceId,
    targetCode: f.targetCode,
    targetName: f.targetName,
    targetFolder: f.targetFolder,
    visibility: f.visibility,
    remark: f.remark,
    createdAt: f.createdAt,
    sourceMode: f.sourceMode,
    sourceJsonName: f.sourceJsonName,
  };
}

router.post('/migrate/confirm', (req, res) => {
  const { migrationId, edits, confirmed } = req.body ?? {};
  if (!migrationId) return fail(res, 400, 'migrationId 必填');
  for (const [nodeId, data] of Object.entries(edits ?? {})) {
    const mapping = listNodeMappings(migrationId).find(m => m.sourceNodeId === nodeId);
    if (mapping) updateNodeMapping(mapping.id, { confirmed: confirmed === false ? 0 : 1, edits: JSON.stringify(data ?? {}) });
  }
  ok(res, { saved: true });
});

router.post('/migrate/run', async (req, res) => {
  if (batchRunning) return fail(res, 409, '已有批量任务在执行中');
  const flowIds: number[] = (req.body?.flowIds ?? []).map(Number).filter(Boolean);
  if (!flowIds.length) return fail(res, 400, 'flowIds 必填');
  const dryRun = !!req.body?.dryRun;
  const batch = !!req.body?.batch;
  const force = !!req.body?.force;
  const busy = flowIds.filter(id => running.has(id));
  if (busy.length) return fail(res, 409, `流程 ${busy.join(', ')} 正在执行中，请稍后重试`);
  if (!batch) for (const id of flowIds) running.add(id);
  res.json({ code: 0, data: { started: true, flowIds, dryRun, batch, force } });
  // 后台执行，避免阻塞 HTTP（SSE 推送进度）
  setImmediate(async () => {
    if (batch) {
      batchRunning = true;
      try {
        await runBatch(flowIds, { dryRun, force });
      } finally {
        batchRunning = false;
      }
    } else {
      for (const flowId of flowIds) {
        try { await runSingleFlow(flowId, { dryRun, force }); } finally { running.delete(flowId); }
      }
    }
  });
});

router.post('/migrate/resume', async (req, res) => {
  const flowId = Number(req.body?.flowId);
  if (running.has(flowId)) return fail(res, 409, '该流程正在执行中');
  res.json({ code: 0, data: { started: true, flowId } });
  setImmediate(async () => {
    running.add(flowId);
    try { await resumeMigration(flowId); } finally { running.delete(flowId); }
  });
});

router.get('/migrate/list', (_req, res) => {
  ok(res, listMigrations());
});

// 当前正在执行的工作流（页面切换/刷新后仍能还原运行中状态）
router.get('/migrate/status', (_req, res) => {
  ok(res, { running: [...running], batchRunning });
});

router.get('/migrate/by-flow/:flowId', (req, res) => {
  const m = getLatestMigration(Number(req.params.flowId));
  if (!m) return fail(res, 404, '该流程暂无迁移记录');
  ok(res, { ...m, mappings: listNodeMappings(m.id), logs: listLogs(m.id) });
});

// ============ 普通模式：迁移结果判定 / 历史 / 删除 ============
/** 结果三分类（普通模式第 4 步与历史页共用）：
 *  success=已发布且无需人工补全；need_fill=已发布但存在需到 2.0 补全的项（API 降级/残留变量）；
 *  failed=未成功（含中途失败、未完成）。 */
function migrationOutcome(m: ReturnType<typeof getMigration>) {
  if (!m) return { outcome: 'failed' as const, fillCount: 0, detail: '迁移记录不存在' };
  if (m.status === 'failed') return { outcome: 'failed' as const, fillCount: 0, detail: m.error || '迁移失败' };
  if (m.status !== 'published') {
    return { outcome: 'failed' as const, fillCount: 0, detail: `迁移未完成（当前阶段：${m.stage ?? '—'}）` };
  }
  const api = (() => { try { return JSON.parse(m.apiMappingSummary ?? '{}'); } catch { return {}; } })();
  const verify = (() => { try { return JSON.parse(m.verifySummary ?? '{}'); } catch { return {}; } })();
  const residual = Array.isArray(verify.residual) ? verify.residual.length : 0;
  const fillCount = Number(api.degraded ?? 0) + Number(api.failed ?? 0) + residual;
  return fillCount > 0
    ? { outcome: 'need_fill' as const, fillCount, detail: `有 ${fillCount} 项需要人工补全（API 配置 ${Number(api.degraded ?? 0) + Number(api.failed ?? 0)} 项、残留变量 ${residual} 处）` }
    : { outcome: 'success' as const, fillCount: 0, detail: '迁移完成，读回校验通过' };
}

// 历史记录（含已删除）：普通模式历史页；注意必须先于 /migrate/:id 注册
router.get('/migrate/history', (_req, res) => {
  const flows = new Map(listFlows().map(f => [f.id, f]));
  ok(res, listMigrationsAll().map(m => {
    const f = flows.get(m.flowId);
    const oc = migrationOutcome(m);
    return {
      id: m.id, flowId: m.flowId,
      sourceCode: f?.sourceCode ?? '', sourceName: f?.sourceName ?? '',
      targetCode: m.targetCodeFinal ?? f?.targetCode ?? f?.sourceCode ?? '',
      targetWorkflowId: m.targetWorkflowId, versionNumber: m.versionNumber,
      status: m.status, stage: m.stage,
      outcome: oc.outcome, fillCount: oc.fillCount, detail: oc.detail, error: m.error ?? null,
      startedAt: m.startedAt, updatedAt: m.updatedAt,
      deletedAt: m.deletedAt ?? null, deletedScope: m.deletedScope ?? null, deletedBy: m.deletedBy ?? null,
    };
  }));
});

// 普通模式“删除结果”：默认仅本地标记（历史仍可查）；勾选「同时删除 2.0 工作流」才调用远端删除（不可逆）。
// 仅失败/需补全的记录可删；远端删除失败时保留本地记录并返回错误。
router.delete('/migrations/:id', async (req, res) => {
  const id = Number(req.params.id);
  const m = getMigration(id);
  if (!m) return fail(res, 404, '迁移记录不存在');
  if (m.deletedAt) return fail(res, 400, '该记录已删除');
  const oc = migrationOutcome(m);
  if (oc.outcome === 'success') return fail(res, 400, '该流程迁移成功且无需补全，无需删除（如确实要清理，请到 2.0 系统操作）');
  if (running.has(m.flowId)) return fail(res, 409, '该流程正在迁移中，请等待完成后再删除');
  const deleteRemote = req.body?.deleteRemote === true;
  let remoteDeleted = false;
  if (deleteRemote) {
    if (!m.targetWorkflowId) return fail(res, 400, '该记录没有 2.0 工作流 id，无法删除远端（可取消勾选后仅删除本地记录）');
    try {
      await deleteWorkflow(m.targetWorkflowId);
      remoteDeleted = true;
    } catch (e: any) {
      return fail(res, 502, `删除 2.0 工作流失败（本地记录已保留，可重试或仅删除本地记录）: ${e?.message ?? e}`);
    }
  }
  const updated = softDeleteMigration(id, deleteRemote ? 'remote' : 'local', 'admin');
  if (!updated) return fail(res, 404, '删除失败：记录不存在');
  ok(res, { deleted: true, id, remoteDeleted, deletedAt: updated.deletedAt });
});

router.get('/migrate/:id', (req, res) => {
  const m = getMigration(Number(req.params.id));
  if (!m) return fail(res, 404, '迁移记录不存在');
  ok(res, { ...m, mappings: listNodeMappings(m.id), logs: listLogs(m.id) });
});

router.get('/migrate/logs/:id', (req, res) => {
  const id = Number(req.params.id);
  const { stage, level, q } = req.query as Record<string, string>;
  ok(res, listLogs(id, { stage, level, q }));
});

// ============ 双模式迁移结果对比（源哈希 / DSL diff / 依赖 diff / 校验 diff） ============
router.get('/audit/candidates', (_req, res) => {
  const flows = new Map(listFlows().map(f => [f.id, f]));
  ok(res, listMigrations().map(m => {
    const f = flows.get(m.flowId);
    return {
      migrationId: m.id, flowId: m.flowId, status: m.status, stage: m.stage,
      sourceCode: f?.sourceCode ?? `#${m.flowId}`, sourceId: f?.sourceId ?? '',
      sourceMode: f?.sourceMode ?? 'v10',
      targetCode: m.targetCodeFinal ?? f?.targetCode ?? f?.sourceCode ?? '',
      targetWorkflowId: m.targetWorkflowId, versionNumber: m.versionNumber,
      hasSource: Boolean(m.sourceJson), hasDsl: Boolean(m.dsl), hasVerify: Boolean(m.verifySummary),
      updatedAt: m.updatedAt, isTest: Number(m.isTest ?? 0),
    };
  }));
});

router.get('/audit/migrations/compare', (req, res) => {
  const a = getMigration(Number(req.query.a));
  const b = getMigration(Number(req.query.b));
  if (!a || !b) return fail(res, 404, '迁移记录不存在');
  const flows = new Map(listFlows().map(f => [f.id, f]));
  const side = (f: any) => f
    ? { sourceCode: f.sourceCode, sourceName: f.sourceName, sourceId: f.sourceId, targetCode: f.targetCode, remark: f.remark, sourceMode: f.sourceMode }
    : null;
  ok(res, buildMigrationAudit(a, b, listNodeMappings(a.id), listNodeMappings(b.id), side(flows.get(a.flowId)), side(flows.get(b.flowId))));
});

// ============ 依赖登记 ============
router.get('/deps', (req, res) => {
  const kind = (req.query.kind as string) || undefined;
  ok(res, listDeps(kind));
});

// ============ 对比测试 ============
router.get('/testcases', (_req, res) => ok(res, listTestCases()));
router.post('/testcases', (req, res) => {
  const { name, inputsText } = req.body ?? {};
  if (!name || !inputsText) return fail(res, 400, 'name/inputsText 必填');
  ok(res, createTestCase(name, inputsText));
});
router.delete('/testcases/:id', (req, res) => {
  deleteTestCase(Number(req.params.id));
  ok(res, { deleted: true });
});

router.post('/compare/run', async (req, res) => {
  const { flowId, inputs, testCaseId } = req.body ?? {};
  try {
    const r = await executeCompare(Number(flowId), inputs ?? {}, testCaseId ?? null);
    ok(res, r);
  } catch (e: any) {
    fail(res, 400, e?.message ?? String(e));
  }
});

router.post('/compare/batch', async (req, res) => {
  const { flowIds, inputs, testCaseId } = req.body ?? {};
  try {
    const r = await executeCompareBatch((flowIds ?? []).map(Number), inputs ?? {}, testCaseId ?? null);
    ok(res, r);
  } catch (e: any) {
    fail(res, 400, e?.message ?? String(e));
  }
});

router.get('/compare/records', (req, res) => {
  const flowId = req.query.flowId ? Number(req.query.flowId) : undefined;
  ok(res, listCompareRecords(flowId));
});

router.get('/compare/records/:id', (req, res) => {
  const r = getCompareRecord(Number(req.params.id));
  if (!r) return fail(res, 404, '记录不存在');
  ok(res, r);
});

router.post('/compare/verdict', (req, res) => {
  const { recordId, verdict, note, operator } = req.body ?? {};
  updateCompareVerdict(Number(recordId), String(verdict ?? ''), String(note ?? ''));
  ok(res, { saved: true });
});

// ============ 导出 ============
router.get('/export/:kind', async (req, res) => {
  const kind = req.params.kind;
  const fmt = (req.query.fmt as string) === 'csv' ? 'csv' : (req.query.fmt as string) === 'md' ? 'md' : 'xlsx';
  let specs: ReturnType<typeof flowsReportSpecs>;
  let name = '';
  switch (kind) {
    case 'flows': specs = flowsReportSpecs(); name = '流程清单'; break;
    case 'results': specs = migrationResultsSpecs(); name = '迁移结果总表'; break;
    case 'placeholders': specs = placeholderReportSpecs(); name = '占位汇总表'; break;
    case 'to-fill': specs = toFillReportSpecs(); name = '待回填项清单'; break;
    case 'residual': specs = residualReportSpecs(); name = '残留问题清单'; break;
    case 'compare': specs = compareReportSpecs(); name = '对比测试记录'; break;
    default: return fail(res, 404, '未知导出类型');
  }
  const r = await exportTables(specs, name, fmt);
  res.setHeader('Content-Type', r.contentType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(r.filename)}`);
  res.send(r.buffer);
});

// ============ 开发仿真（仅 WMC_MOCK=1 时开放） ============
router.get('/mock/sample-flow', (_req, res) => {
  if (!isMockMode()) return fail(res, 404, '开发仿真未启用');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`示例流程_${SAMPLE_FLOW_ID}.json`)}`);
  res.send(JSON.stringify(sampleFlow, null, 2));
});
router.post('/mock/reset', (_req, res) => {
  if (!isMockMode()) return fail(res, 404, '开发仿真未启用');
  resetMock();
  resetConsoleData(); // 开发自测可重复：清空清单/迁移记录/依赖/对比记录（保留系统配置）
  ok(res, { reset: true });
});
// 仿真「在 2.0 侧新建了目录」：仅 WMC_MOCK=1 开放，供 E2E 验证前端「刷新」能重新拉到新目录
router.post('/mock/folders', (req, res) => {
  if (!isMockMode()) return fail(res, 404, '开发仿真未启用');
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim().slice(0, 50);
  const category = [1, 2, 3].includes(Number(b.category)) ? Number(b.category) : 1;
  if (!name) return fail(res, 400, '目录名不能为空');
  const folder = { id: `folder-mock-${Date.now().toString(36)}`, name, category, parentId: null, childFolderCount: 0, workflowCount: 0, directWorkflowCount: 0 };
  mockState.folders.push(folder);
  ok(res, folder);
});

// ============ 工作台聚合（平台首页） ============
// 一次返回首页所需全部数据：迁移统计/近7日趋势/最近动态/环境健康（含延迟探测）/2.0 工作流数量/密钥状态
router.get('/workbench/summary', async (_req, res) => {
  const s = getSettings();
  const all = listMigrationsAll().filter(m => !m.deletedAt);
  const ocList = all.map(migrationOutcome);
  const total = all.length;
  const success = ocList.filter(o => o.outcome === 'success').length;
  const needFill = ocList.filter(o => o.outcome === 'need_fill').length;
  const failed = total - success - needFill;

  // 近 7 日（含今日）迁移次数，用于首页迷你走势图
  const days: Array<{ label: string; count: number }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    days.push({ label: `${d.getMonth() + 1}/${d.getDate()}`, count: all.filter(m => (m.startedAt ?? m.updatedAt ?? '').startsWith(key)).length });
  }

  // 环境健康：并行延迟探测（3s 超时，不拖慢首页）；登录态沿用现有会话
  const [v10Lat, v20Lat] = await Promise.all([
    probeLatency(s.sys10.backendUrl || s.sys10.frontendUrl || ''),
    probeLatency(s.sys20.url || ''),
  ]);

  // 2.0 生产工作流数量：仅当 2.0 可达且已登录时统计（失败返回 null，前端显示 —）
  let workflowCount: number | null = null;
  if (v20Lat != null && hasToken('v20')) {
    try { workflowCount = (await listWorkflows()).length; } catch { workflowCount = null; }
  }

  const key = getKeyInfo();
  const configured = (address: string, username: string) => Boolean(String(address ?? '').trim() && String(username ?? '').trim());

  // AgentFlow 构建模块统计（首页构建卡片）
  const buildTasks = listBuildTasks();
  const buildTrend: Array<{ label: string; count: number }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    buildTrend.push({ label: `${d.getMonth() + 1}/${d.getDate()}`, count: buildTasks.filter(t => (t.createdAt ?? '').startsWith(key)).length });
  }
  const builds = {
    total: buildTasks.length,
    published: buildTasks.filter(t => ['published', 'verified', 'delivered'].includes(t.status)).length,
    delivered: buildTasks.filter(t => t.status === 'delivered').length,
    trend: buildTrend,
    latest: buildTasks[0]
      ? { id: buildTasks[0].id, name: buildTasks[0].name, status: buildTasks[0].status, updatedAt: buildTasks[0].updatedAt }
      : null,
  };

  ok(res, {
    envLabel: s.envLabel,
    checkedAt: new Date().toISOString(),
    builds,
    migrations: {
      total, success, needFill, failed,
      passRate: total > 0 ? Math.round((success / total) * 1000) / 10 : null,
      today: days[days.length - 1]?.count ?? 0,
      running: running.size,
      trend: days,
      // 最近一条迁移记录（核心工作区「当前任务」卡片）
      latest: all[0]
        ? (() => {
            const m = all[0];
            const f = listFlows().find(x => x.id === m.flowId);
            const oc = migrationOutcome(m);
            return {
              sourceCode: f?.sourceCode || m.targetCodeFinal || '',
              sourceName: f?.sourceName || '',
              targetCode: m.targetCodeFinal || '',
              targetWorkflowId: m.targetWorkflowId,
              status: m.status, stage: m.stage,
              outcome: oc.outcome, fillCount: oc.fillCount,
              updatedAt: m.updatedAt ?? m.startedAt ?? '',
            };
          })()
        : null,
    },
    // 最近动态（最新 4 条，按更新时间倒序）
    activity: [...all]
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
      .slice(0, 4)
      .map(m => {
        const oc = migrationOutcome(m);
        const flows = listFlows();
        const f = flows.find(x => x.id === m.flowId);
        return {
          id: m.id, kind: oc.outcome === 'success' ? 'success' : oc.outcome === 'need_fill' ? 'need_fill' : 'failed',
          title: `「${f?.sourceCode || m.targetCodeFinal || '流程'}」迁移${oc.outcome === 'failed' ? '失败' : '完成'}`,
          sub: oc.detail,
          time: m.updatedAt ?? m.startedAt ?? '',
        };
      }),
    env: {
      v10: {
        label: '智能体 1.0', address: s.sys10.backendUrl || s.sys10.frontendUrl || '',
        configured: configured(s.sys10.backendUrl || s.sys10.frontendUrl, s.sys10.username),
        loggedIn: hasToken('v10'), latencyMs: v10Lat,
      },
      v20: {
        label: 'AgentFlow 2.0', address: s.sys20.url || '',
        configured: configured(s.sys20.url, s.sys20.username),
        loggedIn: hasToken('v20'), latencyMs: v20Lat, workflowCount,
      },
      security: { algorithm: 'AES-256-GCM', keyReady: key.exists },
    },
  });
});

// ============ AgentFlow 构建模块（三步：定义需求 → 审图发布 → 验证交付） ============
// 元数据：模板/步骤类型/应用类型（新建构建时渲染表单）
router.get('/build/templates', (_req, res) => ok(res, {
  templates: REQUIREMENT_TEMPLATES,
  stepKinds: STEP_KINDS,
  appTypes: [
    { value: 'chatbot', label: 'Chatbot', category: 2, hint: '对话式应用，以 reply 收尾' },
    { value: 'workflow', label: 'WorkFlow', category: 1, hint: '数据流应用，以 end.outputs 输出' },
    { value: 'subagent', label: 'SubAgent', category: 1, hint: '子代理应用，以 end.outputs 输出' },
  ],
}));

// 任务清单
router.get('/build/tasks', (_req, res) => ok(res, listBuildTasks()));

// 新建任务（source: form=三步向导 / chat=AI 对话，建任务时即确认构建模式；folderId 为 2.0 文件夹）
router.post('/build/tasks', requirePerm('build.create'), (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim() || '新建构建任务';
  const source = b.source === 'chat' ? 'chat' : b.source === 'import' ? 'import' : 'form';
  const folderId = b.folderId == null || b.folderId === '' ? null : String(b.folderId);
  const task = createBuildTask({
    name,
    code: String(b.code ?? '').trim(),
    appType: String(b.appType ?? 'chatbot'),
    source,
    folderId,
  });
  ok(res, task);
});

// 平台既有工作流：按类型/关键词查找（供「构建任务 → 查找平台工作流」选择迭代基线）
router.get('/build/platform/workflows', async (req, res) => {
  const category = Number(req.query.category);
  const keyword = String(req.query.q ?? '').trim();
  const folderId = String(req.query.folderId ?? '').trim();
  try {
    const rows = await listWorkflows({
      category: [1, 2, 3].includes(category) ? category : undefined,
      name: keyword || undefined,
      folderId: folderId || undefined,
      pageSize: 500,
    });
    const list = rows
      .map(normalizePlatformWorkflow)
      .filter(w => !!w.id)
      .map(w => ({
        id: w.id, name: w.name, code: w.code, description: w.description,
        category: Number(w.category ?? 2), folderId: w.folderId, folderPath: w.folderPath,
        visibility: Number(w.visibility ?? 1), publishedVersion: w.publishedVersion == null ? null : Number(w.publishedVersion),
        tagIds: w.tagIds, tagNames: w.tagNames,
      }));
    ok(res, { workflows: list, total: list.length, fetchedAt: new Date().toISOString() });
  } catch (e: any) {
    fail(res, 502, `读取平台工作流失败：${e?.message ?? e}`);
  }
});

// 基于平台既有工作流创建构建任务：导入当前 DSL 与元信息，后续发布写回同一工作流 → 新版本
router.post('/build/tasks/from-platform', async (req, res) => {
  const b = req.body ?? {};
  const workflowId = String(b.workflowId ?? '').trim();
  if (!workflowId) return fail(res, 400, 'workflowId 必填');
  try {
    const { body } = await getWorkflow(workflowId);
    const raw = body?.dslContent ?? body?.dsl ?? null;
    let dsl: any = null;
    if (raw) {
      try { dsl = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { dsl = null; }
    } else if (Array.isArray(body?.nodes)) {
      dsl = { nodes: body.nodes, edges: Array.isArray(body?.edges) ? body.edges : [] };
    }
    if (!dsl || !Array.isArray(dsl.nodes)) return fail(res, 400, '平台工作流没有可解析的 DSL 画布，无法导入迭代');

    const category = Number(b.category ?? body?.category ?? 2);
    const appType = appTypeOfCategory(category);
    const name = String(b.name ?? body?.name ?? '平台工作流').trim();
    const code = String(b.code ?? body?.workflowCode ?? body?.code ?? `platform_${workflowId.slice(-8)}`).trim();
    const description = String(b.description ?? body?.description ?? '').slice(0, 200);
    const folderId = b.folderId !== undefined ? (b.folderId === '' ? null : b.folderId) : (body?.folderId == null ? null : String(body.folderId));
    const visibility = Number(b.visibility ?? body?.visibility ?? 1) === 0 ? 0 : 1;
    const tags = Array.isArray(b.tagIds)
      ? b.tagIds.map((x: any) => String(x)).filter(Boolean)
      : Array.isArray(body?.tags) ? body.tags.map((t: any) => String(t?.id ?? '')).filter(Boolean) : [];

    const derived = requirementFromPlatform({
      name, code, description, appType, category, folderId, visibility, tags, dsl,
    });

    // 当前版本：优先读列表字段 publishedVersion，失败再读版本列表（只读，不写平台）
    let versionNumber: number | null = b.publishedVersion != null ? Number(b.publishedVersion) : (body?.publishedVersion != null ? Number(body.publishedVersion) : null);
    let versionId: string | null = null;
    try {
      const versions = await listWorkflowVersions(workflowId);
      const sorted = versions.slice().sort((a, c) => Number(c?.versionNumber ?? 0) - Number(a?.versionNumber ?? 0));
      if (sorted.length) {
        if (versionNumber == null) {
          const n = Number(sorted[0]?.versionNumber ?? 0);
          versionNumber = Number.isFinite(n) && n > 0 ? n : null;
        }
        versionId = sorted[0]?.id == null ? null : String(sorted[0].id);
      }
    } catch { /* 版本读取失败不阻断导入 */ }

    const task = createBuildTask({ name, code, appType, source: 'platform', folderId });
    updateBuildTask(task.id, {
      name, code, appType, category, folderId, visibility, description,
      tags,
      requirement: derived.requirement,
      ir: { nodes: dsl.nodes, edges: Array.isArray(dsl.edges) ? dsl.edges : [] },
      dsl: JSON.stringify(dsl),
      baselineDsl: JSON.stringify(dsl),
      // 平台已发布版本视为可信基线：未重新生成前不做本地强校验（避免误伤平台历史结构）
      checks: [],
      workflowId,
      versionId,
      versionNumber,
      status: versionNumber ? 'published' : 'confirmed',
      error: null,
    });
    ok(res, {
      ...getBuildTask(task.id),
      importInfo: {
        workflowId, scenario: derived.scenario,
        nodeCount: derived.nodeCount, edgeCount: derived.edgeCount,
        versionNumber,
      },
    });
  } catch (e: any) {
    fail(res, 502, `导入平台工作流失败：${e?.message ?? e}`);
  }
});

// 任务详情（含 requirement/ir/dsl/checks/verify/report）
router.get('/build/tasks/:id', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  ok(res, t);
});

// 更新任务：基本信息 / 结构化需求 / 自然语言解析
router.put('/build/tasks/:id', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const b = req.body ?? {};
  const fields: Record<string, any> = {};
  if (typeof b.name === 'string') fields.name = b.name.trim();
  if (typeof b.code === 'string') fields.code = b.code.trim();
  if (typeof b.appType === 'string') fields.appType = b.appType;
  if (typeof b.description === 'string') fields.description = b.description;
  if (b.category !== undefined) fields.category = Number(b.category);
  if (b.folderId !== undefined) fields.folderId = b.folderId;
  if (b.visibility !== undefined) fields.visibility = Number(b.visibility);
  if (Array.isArray(b.tags)) fields.tags = b.tags.map((v: any) => String(v)).filter(Boolean).slice(0, 50);
  // 必录项（AI 对话进入前填写的 模式/名称/编号/类型/描述/标签/分组）：
  // 任务级字段与结构化需求同步合并（发布链路以 requirement 为权威来源）
  if (b.intro === true) {
    const intro: Record<string, any> = {};
    if (typeof b.name === 'string') intro.name = b.name.trim();
    if (typeof b.code === 'string') intro.code = b.code.trim();
    if (typeof b.appType === 'string') intro.appType = b.appType;
    if (b.category !== undefined) intro.category = Number(b.category);
    if (b.folderId !== undefined) intro.folderId = b.folderId;
    if (b.visibility !== undefined) intro.visibility = Number(b.visibility);
    if (typeof b.description === 'string') intro.description = b.description;
    if (Array.isArray(b.tags)) intro.tags = b.tags.map((v: any) => String(v)).filter(Boolean).slice(0, 50);
    fields.requirement = { ...(t.requirement ?? emptyRequirement()), ...intro };
    if (t.status === 'draft' || t.status === 'failed') fields.status = 'confirmed';
  }
  if (b.requirement && typeof b.requirement === 'object') {
    fields.requirement = b.requirement;
    if (t.status === 'draft' || t.status === 'failed') fields.status = 'confirmed';
    else if (b.chatEdited === true) fields.status = 'confirmed'; // 对话修改需求：DSL 已过期，回到「需求已确认」待重新生成
  }
  if (typeof b.nl === 'string' && b.nl.trim()) {
    const base = (b.requirement && typeof b.requirement === 'object' ? b.requirement : t.requirement) ?? emptyRequirement();
    fields.requirement = parseRequirementLocal(b.nl, base);
    if (t.status === 'draft' || t.status === 'failed') fields.status = 'confirmed';
  }
  // 需求是权威来源：任务行同步编码/应用类型，保证清单展示与导出、发布一致
  if (fields.requirement) {
    if (fields.code === undefined && typeof fields.requirement.code === 'string') fields.code = fields.requirement.code.trim();
    if (fields.appType === undefined && typeof fields.requirement.appType === 'string') fields.appType = fields.requirement.appType;
  }
  updateBuildTask(t.id, fields);
  ok(res, getBuildTask(t.id));
});

// 对话式构建助手（多轮）：LLM 需求抽取（严格 JSON）→ 失败自动回退规则引擎
//  - 模型只负责产出需求增量 patch；编译器仍为确定性模板编译
//  - taskId 存在时持久化会话（build_chat_messages），支持刷新恢复/清空
router.post('/build/chat', async (req, res) => {
  const b = req.body ?? {};
  const messages = Array.isArray(b.messages)
    ? b.messages.filter((m: any) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant'))
      .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content).slice(0, 4000) }))
    : [];
  if (!messages.length) return fail(res, 400, 'messages 不能为空');
  const taskId = Number(b.taskId) || null;
  const task = taskId ? getBuildTask(taskId) : undefined;
  const requirement = b.requirement && typeof b.requirement === 'object' && b.requirement !== null
    ? b.requirement
    : (task?.requirement ?? null);

  let rows: Array<{ id: string; name?: string; modelName?: string; status?: number }> = [];
  try { rows = await listLlmConfigs20(); } catch { /* 模型列表不可用：直接回退规则引擎 */ }
  const requested = String(b.modelId ?? '').trim() || getSettings().llmDefaultId || '';
  const cfg = rows.find(l => l.id === requested) ?? rows.find(l => l.status !== 0) ?? rows[0];

  let engine: 'llm' | 'rules' = 'rules';
  let usedModel: { id: string; name: string } | null = null;
  let modelError: string | null = (cfg || b.useLlm === false) ? null : '未找到可用的大模型配置（请先在设置或 2.0 中启用模型）';
  let r: ReturnType<typeof buildChatReply> | null = null;

  if (cfg && b.useLlm !== false) {
    // 推理型模型会先消耗 reasoning token，预算不足时 JSON 会被截断导致解析失败；
    // 解析失败时提高预算重试一次（不要直接回退规则引擎）。
    for (const maxTokens of [2048, 4096]) {
      try {
        const text = await invokeLlmConfig20(cfg.id, '你是工作流需求抽取器。只输出严格 JSON，不要 Markdown 代码块，不要解释。', buildLlmChatPrompt(messages, requirement), { timeoutMs: 90000, maxTokens });
        const parsed = parseChatModelReply(text);
        if (parsed) {
          r = parsed;
          engine = 'llm';
          modelError = null;
          usedModel = { id: cfg.id, name: cfg.name || cfg.modelName || cfg.id };
          break;
        }
        modelError = `模型回复无法解析为需求补丁（max_tokens=${maxTokens}）`;
        console.warn(`[build/chat] ${modelError}，文本长度=${text.length}`);
      } catch (e: any) {
        // 模型不可用/上下文不足/返回超限：不回显请求头与密钥
        modelError = redact(String(e?.message ?? e)).slice(0, 200);
        console.warn(`[build/chat] 模型抽取失败（max_tokens=${maxTokens}）: ${modelError}`);
      }
    }
    if (!r) console.warn('[build/chat] 模型两次尝试均失败，回退规则引擎');
  }
  if (!r) r = buildChatReply({ messages, requirement });

  // 模型选择优先级：本轮明确提到的模型名 > 请求指定/系统默认（仅当与模型节点同名时绑定）
  if (r.patch?.modelName) {
    const byName = rows.find(l => (l.name || l.modelName || '') === r.patch?.modelName);
    if (byName) {
      r.patch.model = byName.id;
      usedModel = usedModel ?? { id: byName.id, name: byName.name || byName.modelName || byName.id };
    }
  } else if (usedModel && r.patch) {
    // 仅在确有需求变更时顺带绑定本轮模型，避免“只有模型变化”的无效补丁。
    r.patch = { ...r.patch, model: usedModel.id, modelName: usedModel.name };
  }

  // 场景蓝图命中（只看本轮用户消息）：用经过现场验收的场景需求覆盖 LLM/规则给出的简化步骤。
  // 模型只负责识别场景与名称等参数，长脚本/法律条文/OCR 子流程由场景编译器固化，避免上下文不足导致残缺。
  const lastUserText = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  const scenarioId = detectScenario(lastUserText);
  if (scenarioId) {
    const sr = buildScenarioChatReply(lastUserText, scenarioId);
    r.patch = { ...(r.patch ?? {}), ...sr.patch, scenario: scenarioId };
    r.reply = sr.reply;
    r.clarifications = [];
  }

  // 持久化：只落最后一条用户消息 + 本轮助手回复（历史由客户端带回，服务端不重复存）
  let saved: { user?: any; assistant?: any } = {};
  if (task) {
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    if (lastUser) {
      saved.user = appendBuildChatMessage({ taskId: task.id, role: 'user', content: lastUser.content, engine, usedModel: usedModel?.name ?? null });
    }
    saved.assistant = appendBuildChatMessage({
      taskId: task.id, role: 'assistant', content: r.reply,
      patch: (r.patch ?? null) as Record<string, unknown> | null,
      clarifications: r.clarifications ?? [],
      usedModel: usedModel?.name ?? null, engine,
    });
  }

  ok(res, {
    reply: r.reply, patch: r.patch, suggestions: r.suggestions,
    clarifications: r.clarifications ?? [], usedModel, engine, modelError,
    messages: saved,
  });
});

// 对话历史（刷新恢复）
router.get('/build/tasks/:id/chat', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  ok(res, listBuildChatMessages(t.id));
});

// 清空对话历史（不影响需求与节点图）
router.delete('/build/tasks/:id/chat', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  clearBuildChatMessages(t.id);
  ok(res, { cleared: true });
});

// 计划预览（M1）：需求 → IR → op 序列 + 校验预警；保存 plan 供确认
router.post('/build/tasks/:id/plan', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const base = t.requirement ?? emptyRequirement();
  const defaultModelId = getSettings().llmDefaultId ?? '';
  const reqObj = { ...base, model: base.model ?? (defaultModelId || null) };
  try {
    const ir = generateIr(reqObj);
    const dsl = buildDsl(reqObj, ir);
    const v = validateBuild(reqObj, dsl);
    const plan = derivePlan(reqObj, ir, v.checks);
    updateBuildTask(t.id, { plan });
    ok(res, { plan, checks: v.checks, errorCount: v.errorCount, warnCount: v.warnCount, dsl, ir });
  } catch (e: any) {
    fail(res, 500, `计划生成失败: ${e?.message ?? e}`);
  }
});

// 自动修复（M3）：确定性修复 ≤3 轮，返回逐项动作与 before/after
router.post('/build/tasks/:id/repair', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  if (!t.dsl) return fail(res, 400, '尚未生成节点图，请先生成');
  const reqObj = t.requirement ?? emptyRequirement();
  try {
    const dsl = JSON.parse(t.dsl);
    const result = repairLoop(reqObj, dsl, 3);
    const apply = req.body?.apply !== false;
    if (apply) {
      const plan = derivePlan(result.requirement, { nodes: result.dsl.nodes, edges: result.dsl.edges }, result.remaining);
      updateBuildTask(t.id, {
        requirement: result.requirement,
        dsl: JSON.stringify(result.dsl),
        ir: { nodes: result.dsl.nodes, edges: result.dsl.edges },
        checks: result.remaining,
        plan,
        attempts: (t.attempts ?? 0) + result.rounds.length,
        status: 'drafted',
        error: result.exhausted ? `${result.after.errorCount} 项阻断错误需人工处理` : null,
      });
      emitBuildEvent(t.id, {
        level: result.exhausted ? 'warn' : 'success',
        message: `自动修复完成：${result.fixes.length} 项（${result.before.errorCount} → ${result.after.errorCount} 阻断错误）`,
        status: 'drafted',
      });
    }
    ok(res, {
      ...result,
      applied: apply,
      task: apply ? getBuildTask(t.id) : t,
    });
  } catch (e: any) {
    fail(res, 500, `自动修复失败: ${e?.message ?? e}`);
  }
});

// 文书模板登记（M4）：本地维护占位符映射；平台解析/确认接口【待确认】，不臆造调用
router.get('/build/doc-templates', (_req, res) => ok(res, listDocTemplates()));
router.post('/build/doc-templates', (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim();
  if (!name) return fail(res, 400, '模板名称不能为空');
  const id = String(b.id ?? '').trim() || `tpl_${Date.now().toString(36)}`;
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(id)) return fail(res, 400, '模板 id 需为 3-64 位字母/数字/下划线/中划线');
  const placeholders = Array.isArray(b.placeholders)
    ? b.placeholders.map((p: any) => String(p).trim()).filter(Boolean).slice(0, 50)
    : String(b.placeholders ?? '').split(/[\n,，、\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 50);
  const tpl = upsertDocTemplate({
    id, name, platformTemplateId: String(b.platformTemplateId ?? '').trim().slice(0, 100),
    placeholders, note: String(b.note ?? '').trim().slice(0, 300),
  });
  ok(res, tpl);
});
router.delete('/build/doc-templates/:id', (req, res) => {
  deleteDocTemplate(String(req.params.id));
  ok(res, { deleted: true });
});

// AI 优化需求描述：调用所选模型（来自系统配置 → 模型节点）把一句话需求改写得更清晰、结构化
router.post('/build/optimize-nl', async (req, res) => {
  const text = String((req.body ?? {}).text ?? '').trim();
  if (!text) return fail(res, 400, '请先输入需求描述');
  const requested = String((req.body ?? {}).modelId ?? '').trim() || getSettings().llmDefaultId || '';
  try {
    const rows = await listLlmConfigs20();
    const cfg = rows.find(l => l.id === requested) ?? rows.find(l => l.status !== 0) ?? rows[0];
    if (!cfg) return fail(res, 400, '尚未配置任何模型：请先到「系统配置 → 模型节点」添加');
    const started = Date.now();
    const optimized = String(await invokeLlmConfig20(
      cfg.id,
      '你是工作流需求编辑助手。只输出改写后的需求描述，不要解释、不要编造业务细节。',
      `【需求优化】请把下面这段工作流需求描述改写得更清晰、结构化（保留业务含义，可补充输入、处理步骤、输出的表述，不要虚构业务细节）：\n${text}`,
      { timeoutMs: 60000, maxTokens: 768 },
    ) ?? '').trim();
    if (!optimized) return fail(res, 502, '模型未返回有效内容');
    ok(res, {
      optimized,
      modelId: cfg.id,
      modelName: cfg.name || cfg.modelName || cfg.id,
      latencyMs: Date.now() - started,
      engine: 'llm',
    });
  } catch (e: any) {
    fail(res, 502, `AI 优化失败: ${e?.message ?? e}`);
  }
});

// 生成节点图 + DSL + 14 坑校验（需求 → IR → DSL 一步到位，可反复重生成）
router.post('/build/tasks/:id/generate', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const base = t.requirement ?? emptyRequirement();
  // 未指定模型时注入系统默认模型（模型节点页可设），使 LLM 节点自动带上默认配置
  const defaultModelId = getSettings().llmDefaultId ?? '';
  const reqObj = { ...base, model: base.model ?? (defaultModelId || null) };
  const custom = req.body?.dsl;
  let ir: any; let dsl: any;
  if (custom && typeof custom === 'object' && Array.isArray(custom.nodes)) {
    // 用户在「审图」页直接编辑了 DSL：以编辑后的节点为准重新落盘（边沿用传入或重建）
    ir = { nodes: custom.nodes, edges: Array.isArray(custom.edges) ? custom.edges : buildDsl(reqObj, generateIr(reqObj)).edges };
    dsl = { nodes: custom.nodes, edges: ir.edges, globalVariables: custom.globalVariables ?? [], metadata: custom.metadata ?? {} };
  } else {
    ir = generateIr(reqObj);
    dsl = buildDsl(reqObj, ir);
  }
  // 环境参数归一化：模型/模板/OCR 依赖一律用真实资源（不信模板或 LLM 里的占位值）
  const norm = normalizeEnvironment(ir, {
    model: reqObj.model ?? defaultModelId ?? null,
    templateId: (String(req.body?.templateId ?? '').trim() || (listDocTemplates()[0]?.platformTemplateId ?? '')) || null,
    outputFileName: '输出文件',
    ocrWorkflowId: SCENARIO_DEFAULTS.ocrWorkflowId,
    ocrVersionId: SCENARIO_DEFAULTS.ocrVersionId,
    ocrVersionNumber: SCENARIO_DEFAULTS.ocrVersionNumber,
    ocrWorkflowName: SCENARIO_DEFAULTS.ocrWorkflowName,
  });
  ir = norm.graph;
  // Chatbot 开始节点参数归一化（平台硬校验 fileIds；自定义 DSL 入口同样补齐）
  dsl = normalizeChatbotStartInputs(dsl as any, reqObj.appType);
  ir = { ...ir, nodes: dsl.nodes, edges: dsl.edges };
  const v = validateBuild(reqObj, dsl);
  const plan = derivePlan(reqObj, ir, v.checks);
  updateBuildTask(t.id, { ir, dsl: JSON.stringify(dsl), checks: v.checks, plan, status: 'drafted', error: null });
  ok(res, { ir, dsl, checks: v.checks, plan, envFixes: norm.fixes, errorCount: v.errorCount, warnCount: v.warnCount, task: getBuildTask(t.id) });
});

/**
 * 图补丁：把「对话 → GraphPatch → 新图」应用到任务上。
 * 与 /generate 的区别：不重新按需求线性编译，而是直接在现有图上做结构操作。
 */
router.post('/build/tasks/:id/graph-patch', async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');

  const b = req.body ?? {};
  const messages = Array.isArray(b.messages)
    ? b.messages
        .filter((m: any) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant'))
        .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content).slice(0, 4000) }))
    : [];
  if (!messages.length) return fail(res, 400, 'messages 不能为空');

  const registry = new SnippetRegistry();
  // 默认 replace（从空图重建）：避免同一补丁重复执行导致节点/连线翻倍；
  // 需要"在现有图上增量改"时，显式传 mode:'append'。
  const replaceMode = String(b.mode ?? 'replace') !== 'append';
  const graph = parseGraphFromTask(replaceMode ? null : (b.graph ?? t.ir));

  // 选模型（与 /build/chat 一致：请求 > 系统默认 > 首个启用）
  let rows: Array<{ id: string; name?: string; modelName?: string; status?: number }> = [];
  try { rows = await listLlmConfigs20(); } catch { /* 模型列表不可用则回退 */ }
  const requested = String(b.modelId ?? '').trim() || getSettings().llmDefaultId || '';
  const cfg = rows.find(l => l.id === requested) ?? rows.find(l => l.status !== 0) ?? rows[0];

  // 离线/无模型：直接把"当前图 + 片段目录"返回给前端做手工编排（不阻断）
  const base = t.requirement ?? emptyRequirement();
  const defaultModelId = getSettings().llmDefaultId ?? '';
  const reqObj = { ...base, model: base.model ?? (defaultModelId || null) };

  const lastUserText = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';

  const finalize = (patch: GraphPatch | null, g: typeof graph, applyErrors: Array<{ opIndex: number; message: string }>) => {
    const env = {
      model: reqObj.model ?? defaultModelId ?? null,
      templateId: (String(b.templateId ?? '').trim() || (listDocTemplates()[0]?.platformTemplateId ?? '')) || null,
      outputFileName: '输出文件',
      ocrWorkflowId: SCENARIO_DEFAULTS.ocrWorkflowId,
      ocrVersionId: SCENARIO_DEFAULTS.ocrVersionId,
      ocrVersionNumber: SCENARIO_DEFAULTS.ocrVersionNumber,
      ocrWorkflowName: SCENARIO_DEFAULTS.ocrWorkflowName,
    };

    const finalizeGraph = (gr: typeof graph) => {
      const norm = normalizeEnvironment(gr, env);
      let dsl = buildDsl(reqObj, norm.graph);
      dsl = normalizeChatbotStartInputs(dsl as any, reqObj.appType);
      const merged = { ...norm.graph, nodes: dsl.nodes, edges: dsl.edges };
      const v = validateBuild(reqObj, dsl);
      return {
        graph: merged, dsl, envFixes: norm.fixes,
        checks: v.checks, plan: derivePlan(reqObj, merged, v.checks),
        errorCount: v.errorCount, warnCount: v.warnCount,
      };
    };

    let out = finalizeGraph(g);
    let fallback: string | null = null;
    // LLM 提案不通过 → 回退到已验证的片段骨架（确定性）
    if (out.errorCount > 0) {
      const seq = pickFallback(lastUserText);
      if (seq) {
        const fb = buildByFragments(seq.steps, registry);
        if (fb.ok) {
          const out2 = finalizeGraph(fb.graph);
          if (out2.errorCount < out.errorCount) { out = out2; fallback = seq.name; }
        }
      }
    }

    updateBuildTask(t.id, { ir: out.graph, dsl: JSON.stringify(out.dsl), checks: out.checks, plan: out.plan, status: 'drafted', error: null });
    return ok(res, {
      patch, patchSummary: describePatch(patch, registry), graph: out.graph, dsl: out.dsl,
      applyErrors, envFixes: out.envFixes, fallback,
      checks: out.checks, plan: out.plan, errorCount: out.errorCount, warnCount: out.warnCount,
      task: getBuildTask(t.id),
      snippets: registry.list().map(x => ({ id: x.id, name: x.name, params: x.params })),
    });
  };

  if (!cfg) {
    return finalize(null, graph, [{ opIndex: -1, message: '未找到可用大模型，已返回当前图与片段目录，可手工选择片段' }]);
  }

  const prompt = buildGraphPrompt(messages, graph, registry);
  let text = '';
  let lastErr = '';
  for (const maxTokens of [2048, 4096]) {
    try {
      text = await invokeLlmConfig20(cfg.id, GRAPH_PLANNER_SYSTEM, prompt, { timeoutMs: 90000, maxTokens });
      if (applyPlannerText(text, graph, registry).patch) break;
      lastErr = `模型回复无法解析为图补丁（max_tokens=${maxTokens}）`;
    } catch (e: any) {
      lastErr = e?.message ?? String(e);
    }
  }

  const applied = applyPlannerText(text, graph, registry);
  if (!applied.patch) return fail(res, 502, lastErr || '模型未返回可解析的图补丁');
  return finalize(applied.patch, applied.graph, applied.errors);
});

/** 清空节点图（回到"未生成"状态），不影响需求与必录项 */
router.post('/build/tasks/:id/reset-graph', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  updateBuildTask(t.id, { ir: { nodes: [], edges: [] }, dsl: null, checks: [], plan: null, status: 'confirmed', error: null });
  ok(res, { task: getBuildTask(t.id) });
});


/** 片段目录：读取代码内置片段，并幂等播种到 snippets 表（便于后续数据化扩展） */
router.get('/build/snippets', (_req, res) => {
  const registry = new SnippetRegistry();
  try {
    const existing = new Set(listSnippetRows().map(r => r.id));
    for (const sn of registry.list()) {
      if (!existing.has(sn.id)) {
        upsertSnippetRow({
          id: sn.id, name: sn.name, category: sn.category, params: sn.params,
          builtin: 1, validated: sn.validated ? 1 : 0, version: sn.version,
        });
      }
    }
  } catch { /* 播种失败不影响读取 */ }
  ok(res, {
    snippets: registry.list().map(s => ({
      id: s.id, name: s.name, category: s.category, params: s.params,
      validated: s.validated, version: s.version,
    })),
    rows: listSnippetRows(),
  });
});

/** DSL → 片段序列：把现有节点图反编译成「片段 + 参数」，用于沉淀场景模板 */
router.post('/build/tasks/:id/extract-fragments', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const graph = parseGraphFromTask(req.body?.graph ?? t.ir);
  if (!graph.nodes.length) return fail(res, 400, '当前任务还没有节点图，请先生成或导入');
  const r = extractFragmentSequence(graph);
  ok(res, r);
});



// 发布到 2.0（mode: publish 构建并发布 / draft 仅存草稿；阻断错误不放行）
router.post('/build/tasks/:id/publish', requirePerm('build.publish'), async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const mode = String(req.body?.mode ?? 'publish');
  if (!t.dsl) return fail(res, 400, '尚未生成节点图，请先执行「生成」');
  const reqObj = t.requirement ?? emptyRequirement();
  // Chatbot 开始节点参数归一化：历史任务/自定义 DSL 可能缺 fileIds，平台会以 code=400 拒收；
  // 发布前统一补齐（不改业务逻辑），并把归一化结果落盘，避免每次重试重复处理。
  const dslObj = normalizeChatbotStartInputs(JSON.parse(t.dsl), reqObj.appType);
  const dslText = JSON.stringify(dslObj);
  // 平台导入的任务若 DSL 未改动（与基线完全一致），不做本地强校验：
  // 2.0 线上历史工作流可能使用平台特有能力，本地规则会产生误报。
  // 一旦通过对话/审图产生改动，则恢复严格校验。
  const unchangedBaseline = !!t.baselineDsl && dslText === t.baselineDsl;
  if (!unchangedBaseline) {
    const v = validateBuild(reqObj, dslObj);
    try {
      const extra = checkDocTemplateFields(dslObj, listDocTemplates());
      if (extra.length) { v.checks = [...v.checks, ...extra]; }
    } catch { /* 模板不可用不影响发布 */ }
    if (v.errorCount > 0) {
      updateBuildTask(t.id, { checks: v.checks, status: 'drafted' });
      return fail(res, 400, `存在 ${v.errorCount} 项阻断性错误，请按校验面板提示修正后再发布`);
    }
  }
  const log = (level: string, message: string) => emitBuildEvent(t.id, { level, message });
  try {
    // 自动发布说明：对比上一版本 DSL 生成 ≤200 字摘要；调用方显式传入时优先。
    // 生成失败不阻断发布（发布说明在 2.0 为可选项）。
    let publishDescription = String(req.body?.publishDescription ?? '').trim().slice(0, 200);
    if (mode !== 'draft' && !publishDescription) {
      try {
        const prevRows = t.workflowId ? await listWorkflowVersions(t.workflowId) : [];
        const latest = [...prevRows].sort((a: any, b: any) => (Number(b?.versionNumber) || 0) - (Number(a?.versionNumber) || 0))[0];
        let prevDsl: any = null;
        if (latest && t.workflowId) {
          const d = await getWorkflowVersionDetail(t.workflowId, String(latest.id));
          prevDsl = typeof d?.dslContent === 'string' ? JSON.parse(d.dslContent) : d?.dslContent ?? null;
        }
        publishDescription = summarizeVersionDsl(dslObj, prevDsl, {
          previousVersionNumber: latest ? (Number(latest.versionNumber) || null) : null,
        });
      } catch (e: any) {
        log('warn', `自动生成发布说明失败（不阻断发布）：${redact(String(e?.message ?? e)).slice(0, 120)}`);
        publishDescription = '';
      }
    }
    // 结构化需求是业务数据的权威来源（第一步表单落在这里）；任务级字段仅建任务/导入时写入
    const r = await publishBuildTask({
      id: t.id, name: t.name,
      code: t.requirement?.code || t.code || '',
      category: t.requirement?.category ?? t.category,
      folderId: t.requirement?.folderId ?? t.folderId,
      visibility: t.requirement?.visibility ?? t.visibility,
      description: t.requirement?.description || t.description || '',
      tags: t.requirement?.tags ?? t.tags,
      dsl: dslText, workflowId: t.workflowId,
    }, {
      draftOnly: mode === 'draft', publishDescription, onLog: log,
      // 创建成功后立即关联 2.0 工作流：写草稿/发布失败时重试会覆盖更新，不再重复创建（编码全局唯一）
      onWorkflowCreated: (workflowId) => {
        updateBuildTask(t.id, { workflowId });
        emitBuildEvent(t.id, { level: 'info', message: `已关联 2.0 工作流 id=${workflowId}；若后续步骤失败，重试将覆盖更新而不会重复创建` });
      },
      // 编码冲突自动换用 _2/_3…：立即回写任务与需求，界面编码与 2.0 保持一致
      onCodeChanged: (newCode) => {
        updateBuildTask(t.id, {
          code: newCode,
          ...(t.requirement ? { requirement: { ...t.requirement, code: newCode } } : {}),
        });
        emitBuildEvent(t.id, { level: 'warn', message: `工作流编码冲突，已自动改用「${newCode}」` });
      },
    });
    updateBuildTask(t.id, {
      workflowId: r.workflowId, versionId: r.versionId, versionNumber: r.versionNumber,
      dsl: dslText, code: r.code,
      ...(t.requirement ? { requirement: { ...t.requirement, code: r.code } } : {}),
      // 发布成功后，当前 DSL 成为新的迭代基线：后续对话改动才触发严格校验
      baselineDsl: mode === 'draft' ? t.baselineDsl : dslText,
      status: mode === 'draft' ? 'drafted' : 'published', error: null,
    });
    emitBuildEvent(t.id, { level: 'success', message: mode === 'draft' ? '已保存到 2.0 草稿' : '已发布到 2.0', status: mode === 'draft' ? 'drafted' : 'published' });
    audit(req, { action: 'build.publish', targetType: 'build_task', targetId: t.id, detail: { mode, workflowId: (r as any)?.workflowId } });
  ok(res, getBuildTask(t.id));
  } catch (e: any) {
    let msg: string = e?.message ?? String(e);
    // 编码冲突：给出可操作的修正指引（2.0 编码全局唯一）
    if (/已存在|重复|conflict|duplicate/i.test(msg)) {
      msg += '。请回到「定义需求」修改工作流编码后重新生成并发布，或先用「仅存草稿」写入再在 2.0 侧处理';
    }
    updateBuildTask(t.id, { status: 'failed', error: msg });
    emitBuildEvent(t.id, { level: 'error', message: msg });
    fail(res, 500, msg);
  }
});

// 验证：debug 全流程跑通（真实环境 SSE + 人工节点自动 resume；Mock 模式本地仿真）
router.post('/build/tasks/:id/verify', requirePerm('build.verify'), async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  if (!t.workflowId) return fail(res, 400, '尚未发布（无 2.0 工作流 ID），请先发布后再验证');
  if (!t.dsl) return fail(res, 400, '缺少 DSL，请重新生成');
  if (t.status === 'drafted' && !isMockMode()) return fail(res, 400, '任务为「仅存草稿」状态，请先发布（模式选「构建并发布」）');
  const reqObj = t.requirement ?? emptyRequirement();
  const emit = (level: string, message: string, nodeId?: string | null) => emitBuildEvent(t.id, { level, message, nodeId });
  try {
    const { record } = await runBuildVerify({ workflowId: t.workflowId, dsl: t.dsl, name: t.name }, reqObj, emit);
    const report = buildReport({ name: t.name, code: t.code, appType: t.appType, workflowId: t.workflowId, versionNumber: t.versionNumber, createdAt: t.createdAt }, record);
    updateBuildTask(t.id, {
      verify: record, report,
      status: record.status === 'success' ? 'verified' : 'failed',
      error: record.error ?? null,
    });
    audit(req, { action: 'build.verify', targetType: 'build_task', targetId: t.id, detail: { status: (record as any)?.status } });
  ok(res, { verify: record, report, task: getBuildTask(t.id) });
  } catch (e: any) {
    updateBuildTask(t.id, { status: 'failed', error: e?.message ?? String(e) });
    emitBuildEvent(t.id, { level: 'error', message: e?.message ?? '验证失败' });
    fail(res, 500, e?.message ?? '验证失败');
  }
});

// 版本历史：迭代发布在 2.0 侧形成新版本；此处只读查询（与「提示词版本」模块同源接口）
router.get('/build/tasks/:id/versions', async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  if (!t.workflowId) return fail(res, 400, '该任务尚未关联 2.0 工作流，暂无版本历史');
  try {
    const rows = await listWorkflowVersions(t.workflowId);
    const versions = rows
      .map((v: any) => ({
        id: String(v.id ?? v.versionId ?? ''),
        versionNumber: Number(v.versionNumber ?? 0) || null,
        publishDescription: v.publishDescription ?? '',
        createdBy: v.createdBy ?? '',
        createdByName: v.createdByName ?? '',
        createdAt: v.createdAt ?? '',
        versionStatus: v.versionStatus ?? '',
      }))
      .filter(v => v.id)
      .sort((a, b) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0));
    // 平台历史上多为“无发布说明”：按版本 DSL 与上一版对比生成只读摘要（不写平台）。
    let auto = new Map<string, string>();
    try { auto = await buildAutoVersionSummaries(t.workflowId, versions); } catch { /* 摘要失败不影响列表 */ }
    const enriched = versions.map(v => ({
      ...v,
      autoDescription: v.publishDescription ? '' : (auto.get(v.id) ?? ''),
    }));
    ok(res, { workflowId: t.workflowId, versions: enriched, total: enriched.length });
  } catch (e: any) {
    fail(res, 500, `读取版本历史失败：${e?.message ?? e}`);
  }
});

router.get('/build/tasks/:id/versions/:versionId', async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  if (!t.workflowId) return fail(res, 400, '该任务尚未关联 2.0 工作流');
  try {
    const detail = await getWorkflowVersionDetail(t.workflowId, String(req.params.versionId));
    let dsl: any = null;
    if (typeof detail?.dslContent === 'string') {
      try { dsl = JSON.parse(detail.dslContent); } catch { dsl = null; }
    } else if (detail?.dslContent && typeof detail.dslContent === 'object') {
      dsl = detail.dslContent;
    }
    // 平台未填写发布说明时，补一份与上一版对比的只读自动摘要
    let autoDescription = '';
    if (!String(detail?.publishDescription ?? '').trim()) {
      try {
        const all = await listWorkflowVersions(t.workflowId);
        const curNo = Number(detail?.versionNumber ?? 0) || 0;
        const prev = [...all]
          .filter((v: any) => (Number(v?.versionNumber) || 0) < curNo)
          .sort((a: any, b: any) => (Number(b?.versionNumber) || 0) - (Number(a?.versionNumber) || 0))[0];
        let prevDsl: any = null;
        if (prev) {
          const pd = await getWorkflowVersionDetail(t.workflowId, String(prev.id));
          prevDsl = typeof pd?.dslContent === 'string' ? JSON.parse(pd.dslContent) : pd?.dslContent ?? null;
        }
        autoDescription = summarizeVersionDsl(dsl, prevDsl, {
          versionNumber: curNo || null,
          previousVersionNumber: prev ? (Number(prev.versionNumber) || null) : null,
        });
      } catch { /* 摘要失败不影响详情 */ }
    }
    ok(res, {
      id: String(detail?.id ?? req.params.versionId),
      versionNumber: Number(detail?.versionNumber ?? 0) || null,
      publishDescription: detail?.publishDescription ?? '',
      autoDescription,
      createdBy: detail?.createdBy ?? '',
      createdByName: detail?.createdByName ?? '',
      createdAt: detail?.createdAt ?? '',
      versionStatus: detail?.versionStatus ?? '',
      dsl,
      nodeCount: Array.isArray(dsl?.nodes) ? dsl.nodes.length : null,
      edgeCount: Array.isArray(dsl?.edges) ? dsl.edges.length : null,
    });
  } catch (e: any) {
    fail(res, 500, `读取版本详情失败：${e?.message ?? e}`);
  }
});

// 交付（验证通过后手动点击，进入已交付）
router.post('/build/tasks/:id/deliver', requirePerm('build.deliver'), (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  if (t.status !== 'verified') return fail(res, 400, '需先完成验证（验证通过）后才能交付');
  updateBuildTask(t.id, { status: 'delivered' });
  audit(req, { action: 'build.deliver', targetType: 'build_task', targetId: t.id });
  ok(res, getBuildTask(t.id));
});

// 删除构建任务：仅删本地任务记录，不动 2.0 工作流（2.0 删除不可逆，须走迁移模块勾选流程）
router.delete('/build/tasks/:id', requirePerm('build.delete'), (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  deleteBuildTask(t.id);
  audit(req, { action: 'build.task.delete', targetType: 'build_task', targetId: req.params.id });
  ok(res, { deleted: true });
});

// 导出 DSL 文件（.wmc-dsl.json，可异网导入或交他人修正）
router.get('/build/tasks/:id/export', (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const payload = exportDslPayload({
    name: t.name,
    code: t.requirement?.code || t.code || '',
    appType: t.requirement?.appType ?? t.appType,
    category: t.requirement?.category ?? t.category,
    visibility: t.requirement?.visibility ?? t.visibility,
    description: t.requirement?.description || t.description || '',
    tags: t.requirement?.tags ?? t.tags ?? [],
    dsl: t.dsl,
  });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(exportDslFileName(t.requirement?.code || t.code || ''))}`);
  res.send(JSON.stringify(payload, null, 2));
});

// 导入 DSL 文件（本平台导出格式或 2.0 原生 DSL；multer 在 index.ts 挂载）
router.post('/build/import', requirePerm('build.import'), (req, res) => {
  const file = (req as any).file;
  if (!file) return fail(res, 400, '请上传 DSL 文件（.json）');
  let data: any;
  try { data = JSON.parse(file.buffer.toString('utf8')); } catch { return fail(res, 400, '文件不是合法 JSON'); }
  if (data?.format !== 'wmc-dsl' && !Array.isArray(data?.nodes)) return fail(res, 400, '不是有效的 DSL 文件（缺少 nodes，且非本平台导出格式）');
  const imp = importDslPayload(data);
  const task = createBuildTask({ name: imp.name || '导入的工作流', code: imp.code, appType: imp.requirement.appType, source: 'import' });
  // 导入即基线：未重新生成前发布不做本地强校验（线上 DSL 可能使用平台特有能力）；
  // 一经对话/审图修改，基线不一致，自动恢复严格校验。
  updateBuildTask(task.id, { requirement: imp.requirement, ir: imp.ir, dsl: imp.dsl, baselineDsl: imp.dsl, tags: imp.requirement.tags, status: 'drafted' });
  audit(req, { action: 'build.import', targetType: 'build_task', targetId: task.id, detail: { name: task.name, source: 'import' } });
  ok(res, getBuildTask(task.id));
});

// 标签列表（AI 对话必录项选择）：真实 2.0 接口 GET /api/tags（2026-11-21 bundle 逆向实测）；容错返回空数组
router.get('/build/tags', async (_req, res) => {
  try {
    const tags = await listTags20();
    ok(res, { tags, fetchedAt: new Date().toISOString() });
  } catch {
    ok(res, { tags: [], fetchedAt: new Date().toISOString() });
  }
});

// 新建标签（必录项「+ 新建标签」）：真实 2.0 接口 POST /api/tags body {name,color}
router.post('/build/tags', async (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim().slice(0, 20);
  const color = String(b.color ?? 'blue').trim();
  if (!name) return fail(res, 400, '标签名不能为空');
  try {
    const tag = await createTag20(name, color);
    ok(res, tag);
  } catch (e: any) {
    fail(res, 502, `新建标签失败: ${e?.message ?? e}`);
  }
});

// AI 生成工作流描述（必录项「AI 生成」按钮，描述可等定义后 AI 生成）：
// 调用所选/默认模型生成 ≤200 字描述；无可用模型时规则兜底（不阻断必录项保存）
router.post('/build/tasks/:id/describe', async (req, res) => {
  const t = getBuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '构建任务不存在');
  const b = req.body ?? {};
  const name = String(b.name ?? t.name ?? '').trim();
  const appType = String(b.appType ?? t.appType ?? 'chatbot');
  const modeLabel = appType === 'workflow' ? '工作流' : appType === 'subagent' ? '子智能体' : 'Chatbot 对话应用';
  const requested = String(b.modelId ?? '').trim() || getSettings().llmDefaultId || '';
  try {
    const rows = await listLlmConfigs20();
    const cfg = rows.find(l => l.id === requested) ?? rows.find(l => l.status !== 0) ?? rows[0];
    if (cfg) {
      const desc = String(await invokeLlmConfig20(
        cfg.id,
        '你是工作流产品文案助手。只输出描述内容本身。',
        `请为这个${modeLabel}「${name}」写一句不超过 200 字的中文描述：说明用途与适用场景，直接输出描述内容本身，不要编号、不要换行、不要引号。`,
        { timeoutMs: 45000, maxTokens: 256 },
      ) ?? '').trim().slice(0, 200);
      if (desc) return ok(res, { description: desc, engine: 'llm', modelName: cfg.name ?? cfg.modelName ?? cfg.id });
    }
  } catch {
    /* 模型不可用：规则兜底 */
  }
  ok(res, { description: `Agent 自动构建，适用于${name || '业务处理'}场景。`, engine: 'rules' });
});

router.get('/health', (_req, res) => ok(res, { ok: true, time: new Date().toISOString() }));

// ============ 提示词版本采集与管理 ============
// 2.0 契约与字段来源见 constants.ts v20.versions/versionDetail 与 server/src/promptCollect.ts 头部注释

router.post('/prompts/collect', (req, res) => {
  const mode = String(req.body?.mode ?? '');
  if (mode !== 'workflow' && mode !== 'chatbot') return fail(res, 400, 'mode 必须是 workflow 或 chatbot');
  const folderIds = Array.isArray(req.body?.folderIds) ? req.body.folderIds.map((v: any) => String(v)) : undefined;
  const full = !!req.body?.full;
  try {
    const collectId = startPromptCollect(mode, { folderIds, full , operator: String((req as any).wmcUser?.displayName ?? '') });
    ok(res, { collectId });
  } catch (e: any) {
    fail(res, 409, String(e?.message ?? e));
  }
});

router.post('/prompts/collects/:id/cancel', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return fail(res, 400, 'collectId 无效');
  ok(res, { cancelled: cancelPromptCollect(id) });
});

router.get('/prompts/collects', (req, res) => {
  const raw = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 200) : 50;
  return ok(res, listPwCollects(limit));
});

router.get('/prompts/latest', (_req, res) => {
  const collects = listPwCollects(50);
  const byMode: Record<string, any> = {};
  for (const c of collects) {
    if (!byMode[c.mode]) {
      byMode[c.mode] = {
        collectId: c.id, mode: c.mode, status: c.status, incremental: !!c.incremental,
        startedAt: c.startedAt, finishedAt: c.finishedAt, sourceUrl: c.sourceUrl, error: c.error,
        stats: safeJson(c.statsJson, {}),
      };
    }
  }
  ok(res, { byMode, running: isCollectRunning(), stats: pwStats() });
});

router.get('/prompts/workflows', (req, res) => {
  const mode = String(req.query.mode ?? 'workflow');
  const q = String(req.query.q ?? '').trim().toLowerCase();
  let wfs = listPwWorkflows(mode);
  if (req.query.folderId === 'null') {
    wfs = wfs.filter(w => w.folderId == null);
  } else if (req.query.folderId != null && String(req.query.folderId) !== '') {
    const fid = String(req.query.folderId);
    wfs = wfs.filter(w => w.folderId === fid);
  }
  if (q) wfs = wfs.filter(w => w.name.toLowerCase().includes(q) || w.code.toLowerCase().includes(q));
  const rows = wfs.map(w => {
    const vers = listPwVersions(w.id);
    const prompts = listPwPromptsByWorkflow(w.id);
    return {
      ...w,
      collectedVersions: vers.length,
      llmNodeCount: [...new Set(prompts.map(p => p.nodeId))].length,
      promptCount: prompts.length,
    };
  });
  ok(res, rows);
});

router.get('/prompts/workflows/:id', (req, res) => {
  const w = getPwWorkflow(String(req.params.id));
  if (!w) return fail(res, 404, '该工作流尚未采集，请先执行采集');
  const versions = listPwVersions(w.id);
  ok(res, { workflow: w, versions, changes: buildVersionChanges(w.id) });
});

// 单工作流强制重采：忽略增量标记，刷新全部已发布版本（用于新增/修正提示词后补采）
router.post('/prompts/workflows/:id/collect', async (req, res) => {
  const w = getPwWorkflow(String(req.params.id));
  if (!w) return fail(res, 404, '该工作流尚未采集，请先执行一次采集');
  if (isCollectRunning()) return fail(res, 409, '已有采集任务在执行，请稍后重试');
  try {
    const r = await recollectPromptWorkflow(w.id, w.mode === 'chatbot' ? 'chatbot' : 'workflow');
    ok(res, r);
  } catch (e: any) {
    fail(res, 500, String(e?.message ?? e));
  }
});

// 只读诊断平台当前画布（不写平台）：确认 LLM 节点与 System/User 提示词是否存在于当前 DSL
router.get('/prompts/workflows/:id/inspect', async (req, res) => {
  try {
    const r = await inspectPlatformPrompts(String(req.params.id));
    ok(res, r);
  } catch (e: any) {
    fail(res, 500, String(e?.message ?? e));
  }
});

router.get('/prompts/workflows/:id/versions/:vid', (req, res) => {
  const w = getPwWorkflow(String(req.params.id));
  if (!w) return fail(res, 404, '该工作流尚未采集');
  const v = getPwVersion(String(req.params.vid));
  if (!v || v.workflowId !== w.id) return fail(res, 404, '版本不存在');
  const prompts = listPwPrompts(v.id);
  ok(res, { version: v, prompts, changeStatus: versionChangeStatus(w.id, v.id) });
});

router.get('/prompts/workflows/:id/diff', (req, res) => {
  const w = getPwWorkflow(String(req.params.id));
  if (!w) return fail(res, 404, '该工作流尚未采集');
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');
  if (!from || !to) return fail(res, 400, 'from/to 版本 id 必填');
  const fromV = getPwVersion(from);
  const toV = getPwVersion(to);
  if (!fromV || fromV.workflowId !== w.id) return fail(res, 404, '对比起始版本不存在');
  if (!toV || toV.workflowId !== w.id) return fail(res, 404, '对比目标版本不存在');
  const diffs = buildVersionDiff(w.id, from, to);
  // 中间版本链路（V1→V5 之间可能有 V2/V3/V4 多次改动）
  const all = listPwVersions(w.id).slice().sort((a, b) => a.versionNumber - b.versionNumber);
  const lo = Math.min(fromV.versionNumber, toV.versionNumber);
  const hi = Math.max(fromV.versionNumber, toV.versionNumber);
  const between = all.filter(v => v.versionNumber > lo && v.versionNumber < hi)
    .map(v => ({
      id: v.id, versionNumber: v.versionNumber,
      createdByName: (v as any).createdByName ?? '', createdAt: v.createdAt ?? null,
    }));
  ok(res, {
    from: { id: fromV.id, versionNumber: fromV.versionNumber, createdByName: (fromV as any).createdByName ?? '', createdAt: fromV.createdAt ?? null },
    to: { id: toV.id, versionNumber: toV.versionNumber, createdByName: (toV as any).createdByName ?? '', createdAt: toV.createdAt ?? null },
    between,
    diffs,
    summary: {
      total: diffs.length, unchanged: diffs.filter(d => d.status === 'unchanged').length,
      modified: diffs.filter(d => d.status === 'modified').length,
      added: diffs.filter(d => d.status === 'added').length,
      removed: diffs.filter(d => d.status === 'removed').length,
    },
  });
});

router.get('/prompts/workflows/:id/history', (req, res) => {
  const w = getPwWorkflow(String(req.params.id));
  if (!w) return fail(res, 404, '该工作流尚未采集');
  ok(res, buildNodeHistory(w.id));
});

router.post('/prompts/reset', (req, res) => {
  const mode = String(req.body?.mode ?? '');
  if (mode && mode !== 'workflow' && mode !== 'chatbot') return fail(res, 400, 'mode 必须是 workflow 或 chatbot');
  if (isCollectRunning()) return fail(res, 409, '采集进行中，不能清空数据');
  deletePwData(mode || undefined);
  clearPwCollects(mode || undefined);
  ok(res, { ok: true });
});

router.get('/prompts/stats', (_req, res) => ok(res, pwStats()));

function safeJson(s: string, fallback: unknown): unknown {
  try { return JSON.parse(s); } catch { return fallback; }
}

// ============ SSE ============
export function sseHandler(req: Request, res: Response) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  send({ event: 'connected' });
  const onEvent = (e: any) => send(e);
  bus.on('migration', onEvent);
  bus.on('build', onEvent);
  bus.on('prompts', onEvent);
  const heartbeat = setInterval(() => send({ event: 'ping' }), 20000);
  req.on('close', () => {
    clearInterval(heartbeat);
    bus.off('migration', onEvent);
    bus.off('build', onEvent);
    bus.off('prompts', onEvent);
    res.end();
  });
}



/** 读取 AgentFlow 平台用户列表（仅用于展示与赋权，不用于认证） */
async function listPlatformUsers(): Promise<Array<{ id: string; username: string; nickname?: string; role?: string; status?: number }>> {
  const { requestWithAuth } = await import('./auth');
  const res = await requestWithAuth('v20', `/api/users?pageNum=1&pageSize=200`, { method: 'GET' });
  if (!res.ok) throw new Error(`查询平台用户失败: ${res.error}`);
  const data: any = res.body?.data ?? res.body;
  const rows = data?.records ?? data?.list ?? (Array.isArray(data) ? data : []);
  return rows.map((u: any) => ({
    id: String(u.id ?? u.userId ?? ''),
    username: String(u.username ?? ''),
    nickname: u.nickname ?? u.displayName ?? '',
    role: u.role ?? '',
    status: Number(u.status ?? 1),
  })).filter((u: any) => u.id);
}

// ============================================================
// AI 构建：FDE 只产出「完整提示词」，Agent 在平台建+验证，回传 JSON 登记
// ============================================================

/** 组装完整提示词（把"构建 + 发布 + 验证 + 输出 JSON"写进提示词） */
function composeBuildPrompt(input: {
  basic: { name: string; code: string; appType: string; visibility: number; description: string; tags: string[]; folderId?: string; folderName?: string };
  requirement: string;
  env: { modelId?: string; ocrWorkflowId?: string; ocrVersionId?: string; ocrVersionNumber?: number; templateId?: string };
}) {
  const st = getSettings();
  const baseUrl = String(st.sys20?.url ?? 'http://192.168.1.117:1881');
  const b = input.basic;
  const env = input.env;
  return [
    '你是 AgentFlow 工作流构建专家。请使用 `agentflow-builder` 技能，在 AgentFlow 平台上把下述工作流从 0 到 1 构建出来，并**完成发布与端到端验证**。',
    '',
    `平台地址：${baseUrl}（凭据使用你当前会话已登录的账号）`,
    '',
    '【一、基本信息】',
    `- 名称：${b.name}`,
    `- 编号：${b.code || '（由你按 testNN_pxl_N 规则生成，字母开头）'}`,
    `- 类型：${b.appType}`,
    `- 权限：${b.visibility === 0 ? '私有' : '共享'}`,
    `- 描述：${b.description || '（可由你根据需求生成，≤200 字）'}`,
    `- 分组：${b.folderName ? b.folderName + (b.folderId ? `（folderId=${b.folderId}）` : '') : '不使用分组'}`,
    `- 标签：${b.tags.length ? b.tags.join('、') : '（可选）'}`,
    '',
    '【二、需求】',
    input.requirement.trim(),
    '',
    '【三、环境依赖（必须使用以下真实资源，禁止编造 id）】',
    `- 大模型 id：${env.modelId || '（使用平台默认模型）'}`,
    `- OCR 子流程：${env.ocrWorkflowId || '2110617518405574657'}${env.ocrVersionId ? `（versionId=${env.ocrVersionId}，versionNumber=${env.ocrVersionNumber ?? 8}）` : ''}`,
    `- 文书模板 id：${env.templateId || '（如无文书输出可忽略）'}`,
    '',
    '【四、交付要求（逐条必须完成）】',
    '1. 在平台创建应用（POST /api/workflows，category：Chatbot=2、WorkFlow/SubAgent=1）；',
    '2. 生成 DSL 并写入草稿（PUT /api/workflows/{id}/draft），确保通过平台校验（0 个阻断错误）；',
    '3. 发布（POST /api/workflows/{id}/publish）并记录版本号；',
    '4. 发起调试验证（POST /api/workflows/debug），遇到人工节点按默认值自动续跑（POST /api/chatbot/conversations/resume），直至 workflow_finished = success；',
    '5. 断言：关键输出字段非空；若产出文书，GET 文书地址必须 HTTP 200；',
    '6. 若某步失败，修复后重试（最多 3 轮）；仍失败则如实记录，**不得谎报完成**。',
    '7. **复杂结构约定**：若需求涉及「N 路并行（≥3）/ 多 end 收尾 / 分项各跑一次」这类结构，',
    '   而当前构建能力不足以稳定生成，请**不要硬凑一张错图**；改为在 `questions` 中写明',
    '   「建议人工在平台画布搭建骨架」，并给出你建议的节点与连线规划（供人工参考）。',
    '',
    '【五、最终输出（唯一输出物：一段 JSON）】',
    '```json',
    '{',
    '  "schema": "aibuild-report@1",',
    '  "status": "success | failed | needs_input",',
    '  "app": { "name": "", "code": "", "type": "chatbot" },',
    '  "workflowId": "",',
    '  "versionNumber": 1,',
    '  "nodeCount": 11,',
    '  "edgeCount": 10,',
    '  "verify": { "status": "success", "passedCases": 3, "totalCases": 3, "durationMs": 12000, "docUrl": "" },',
    '  "summary": "一句话说明构建与验证结果",',
    '  "questions": [],',
    '  "artifacts": []',
    '}',
    '```',
    '只输出这段 JSON（可放在 json 代码块中），不要输出其他无关内容。',
  ].join('\n');
}

/** Skill 内容（供前端展示/维护） */
router.get('/aibuild/skill', (req, res) => {
  const mode = String(req.query?.mode ?? '') === 'polish' ? 'polish' : 'normalize';
  const sk = mode === 'polish' ? loadPolishSkill() : loadOptimizeSkill();
  ok(res, {
    name: mode === 'polish' ? POLISH_SKILL_NAME : OPTIMIZE_SKILL_NAME,
    mode, source: sk.source, path: sk.path, content: sk.content, tried: sk.tried,
  });
});

/** 一键恢复：把内置完整副本写回 <cwd>/skills/requirement-optimize.md */
router.post('/aibuild/skill/restore', (req, res) => {
  try {
    const r = restoreOptimizeSkill(String(req.body?.dir ?? '').trim() || undefined);
    const sk = loadOptimizeSkill();
    ok(res, { ...r, source: sk.source, path: sk.path });
  } catch (e: any) {
    fail(res, 500, `恢复失败：${e?.message ?? e}`);
  }
});

/** 需求描述优化：模型可选；系统提示词来自 skills/requirement-optimize.md */
router.post('/aibuild/optimize', async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text) return fail(res, 400, 'text 不能为空');

  // 模型来源：请求指定 > 系统默认；并校验确实存在于 2.0 模型配置
  let rows: Array<{ id: string; name?: string; modelName?: string; status?: number }> = [];
  try { rows = await listLlmConfigs20(); } catch { /* 模型列表不可用则走默认 */ }
  const requested = String(req.body?.modelId ?? '').trim();
  const defaultId = getSettings().llmDefaultId ?? '';
  const picked = requested && rows.some(r => r.id === requested) ? requested
    : (defaultId && rows.some(r => r.id === defaultId) ? defaultId : (rows.find(r => r.status !== 0)?.id ?? rows[0]?.id ?? ''));
  if (requested && rows.length && !rows.some(r => r.id === requested)) {
    return fail(res, 400, '指定的模型不在 2.0 模型配置中，请重新选择');
  }
  if (!picked) return ok(res, { text, engine: 'none', modelId: null, note: '未配置可用模型，已原样返回' });

  const mode = String(req.body?.mode ?? 'normalize') === 'polish' ? 'polish' : 'normalize';
  const skill = mode === 'polish' ? loadPolishSkill() : loadOptimizeSkill();
  try {
    const out = await invokeLlmConfig20(picked, skill.content, text, { timeoutMs: 60000, maxTokens: mode === 'polish' ? 2048 : 4096 });
    const ex = extractOptimized(String(out || ''));
    return ok(res, {
      text: ex.text || text,
      extractMode: ex.mode,
      engine: 'llm',
      modelId: picked,
      modelName: rows.find(r => r.id === picked)?.name ?? rows.find(r => r.id === picked)?.modelName ?? picked,
      skill: mode === 'polish' ? POLISH_SKILL_NAME : OPTIMIZE_SKILL_NAME,
      skillSource: skill.source,
      mode,
    });
  } catch (e: any) {
    return ok(res, { text, engine: 'fallback', modelId: picked, note: e?.message ?? '模型不可用，已原样返回' });
  }
});

/** 合成完整提示词并留存一条记录（status=prompt） */
router.post('/aibuild/prompt', requirePerm('aibuild.compose'), (req, res) => {
  const b = req.body ?? {};
  const basic = {
    name: String(b.basic?.name ?? '').trim(),
    code: String(b.basic?.code ?? '').trim(),
    appType: String(b.basic?.appType ?? 'chatbot'),
    visibility: Number(b.basic?.visibility ?? 1),
    description: String(b.basic?.description ?? '').trim(),
    tags: Array.isArray(b.basic?.tags) ? b.basic.tags.map((x: any) => String(x)) : [],
    folderId: String(b.basic?.folderId ?? '').trim(),
    folderName: String(b.basic?.folderName ?? '').trim(),
  };
  // 需求三栏：人工录入 / AI 优化 / AI 规范化（保留历史，方便追溯）
  const versions = {
    raw: String(b.requirementVersions?.raw ?? '').trim(),
    polished: String(b.requirementVersions?.polished ?? '').trim(),
    normalized: String(b.requirementVersions?.normalized ?? '').trim(),
  };
  const source = ['raw', 'polished', 'normalized'].includes(String(b.requirementSource))
    ? String(b.requirementSource) : '';
  // 用于生成提示词的那一栏：显式 source > 传参 requirement > normalized > polished > raw
  const requirement = String(
    b.requirement
    || (source ? versions[source as keyof typeof versions] : '')
    || versions.normalized || versions.polished || versions.raw
  ).trim();
  if (!versions.raw && requirement) versions.raw = requirement; // 兼容只传单栏的调用方
  if (!basic.name) return fail(res, 400, '名称必填');
  if (!requirement) return fail(res, 400, '需求不能为空');
  const env = {
    modelId: String(b.env?.modelId ?? getSettings().llmDefaultId ?? ''),
    ocrWorkflowId: String(b.env?.ocrWorkflowId ?? SCENARIO_DEFAULTS.ocrWorkflowId),
    ocrVersionId: String(b.env?.ocrVersionId ?? SCENARIO_DEFAULTS.ocrVersionId),
    ocrVersionNumber: Number(b.env?.ocrVersionNumber ?? SCENARIO_DEFAULTS.ocrVersionNumber),
    templateId: String(b.env?.templateId ?? ''),
  };
  const prompt = composeBuildPrompt({ basic, requirement, env });
  const id = createAibuildTask({
    name: basic.name, code: basic.code, appType: basic.appType,
    agent: String(b.agent ?? ''), requirement, prompt, status: 'prompt',
  });
  // 存快照：用于「回填」还原到表单（不含任何密钥）
  updateAibuildTask(id, {
    require_raw: versions.raw,
    require_polished: versions.polished,
    require_normalized: versions.normalized,
    meta_json: JSON.stringify({
      basic, env, requirement, requirementVersions: versions,
      requirementSource: source || (requirement === versions.normalized ? 'normalized' : requirement === versions.polished ? 'polished' : 'raw'),
      agent: String(b.agent ?? ''),
    }),
  } as any);
  audit(req, { action: 'aibuild.prompt.compose', targetType: 'aibuild_task', targetId: id, detail: { name: basic.name, source } });
  ok(res, { id, prompt, basic, env, requirement, requirementVersions: versions });
});

router.get('/aibuild/tasks', (_req, res) => {
  ok(res, listAibuildTasks().map(t => ({ ...t, prompt: undefined, report_json: undefined })));
});

router.get('/aibuild/tasks/:id', (req, res) => {
  const t = getAibuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '记录不存在');
  ok(res, {
    ...t,
    report: t.report_json ? (() => { try { return JSON.parse(t.report_json); } catch { return null; } })() : null,
    crossCheck: t.cross_check ? (() => { try { return JSON.parse(t.cross_check); } catch { return null; } })() : null,
    meta: t.meta_json ? (() => { try { return JSON.parse(t.meta_json); } catch { return null; } })() : null,
    // 需求三栏（老记录回落到 requirement 单栏）
    requirementVersions: {
      raw: t.require_raw ?? t.requirement ?? '',
      polished: t.require_polished ?? '',
      normalized: t.require_normalized ?? '',
    },
  });
});

/** 登记：导入/粘贴 Agent 回传的 JSON，做 schema 校验 + 平台交叉核验 */
router.post('/aibuild/register', requirePerm('aibuild.register'), async (req, res) => {
  const file = (req as any).file;
  let raw: any = req.body?.report ?? null;
  if (file) {
    try { raw = JSON.parse(file.buffer.toString('utf8')); } catch { return fail(res, 400, '文件不是合法 JSON'); }
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
    const i = cleaned.indexOf('{'); const j = cleaned.lastIndexOf('}');
    if (i < 0 || j <= i) return fail(res, 400, '未找到 JSON 对象');
    try { raw = JSON.parse(cleaned.slice(i, j + 1)); } catch { return fail(res, 400, 'JSON 解析失败'); }
  }
  if (!raw || typeof raw !== 'object') return fail(res, 400, '请粘贴或上传 Agent 回传的 JSON');

  const app = raw.app ?? {};

  // 登记时一并保存「需求三栏 + 完整提示词 + 基本信息」，保证回填有数据。
  // 来源优先级：请求显式传的 > 关联记录(recordId)继承 > 同 name/code 的最近一条 prompt 记录继承。
  // multipart 上传时，ctx 以 JSON 字符串随表单传递
  let b: any = req.body ?? {};
  if (typeof b.ctx === 'string') {
    try { b = { ...b, ...JSON.parse(b.ctx) }; } catch { /* 忽略非法 ctx */ }
  }
  const incomingVersions = {
    raw: String(b.requirementVersions?.raw ?? '').trim(),
    polished: String(b.requirementVersions?.polished ?? '').trim(),
    normalized: String(b.requirementVersions?.normalized ?? '').trim(),
  };
  const incomingPrompt = String(b.prompt ?? '').trim();
  const incomingBasic = (b.basic && typeof b.basic === 'object') ? b.basic : null;
  const incomingEnv = (b.env && typeof b.env === 'object') ? b.env : null;
  const incomingSource = ['raw', 'polished', 'normalized'].includes(String(b.requirementSource))
    ? String(b.requirementSource) : '';

  const workflowId = String(raw.workflowId ?? '').trim();
  const status = String(raw.status ?? '').trim();
  if (!workflowId && status !== 'needs_input') {
    return fail(res, 400, '缺少 workflowId：请确认 Agent 已创建并发布工作流');
  }
  const verify = raw.verify ?? {};
  const verifyStatus = String(verify.status ?? '').trim() || (status === 'success' ? 'success' : 'unknown');

  // 平台交叉核验（防虚报）：工作流是否存在、已发布版本是否一致
  let cross: any = { checked: false };
  if (workflowId) {
    try {
      const w = await getWorkflow(workflowId);
      const body: any = w.body ?? {};
      // 2.0 对不存在的 id 可能返回 HTTP 200 + {code:404}，必须按业务字段判断存在性
      const exists = !!(body && (body.id || body.name || body.workflowCode)) && Number(body?.code ?? 200) !== 404;
      cross = {
        checked: true,
        exists,
        name: body?.name ?? '',
        code: body?.workflowCode ?? '',
        publishedVersion: body?.publishedVersion ?? null,
        versionMatch: raw.versionNumber == null ? null : Number(body?.publishedVersion) === Number(raw.versionNumber),
        ...(exists ? {} : { error: '平台未找到该工作流（id 不存在或无权限）' }),
      };
    } catch (e: any) {
      cross = { checked: true, exists: false, error: String(e?.message ?? e).slice(0, 200) };
    }
  }

  // 任务状态判定
  let taskStatus = 'registered';
  if (status === 'needs_input') taskStatus = 'needs_input';
  else if (status === 'failed' || verifyStatus === 'failed') taskStatus = 'failed';
  else if (verifyStatus === 'success' && (!cross.checked || cross.exists)) taskStatus = 'verified';
  else if (cross.checked && !cross.exists) taskStatus = 'suspicious';

  const name = String(app.name ?? '').trim() || workflowId;
  const code = String(app.code ?? '').trim();

  // —— 继承：补齐这次请求没带的需求/提示词 ——
  const inheritFrom = (() => {
    // ① 显式 recordId
    const rid = Number(b.recordId ?? 0);
    if (rid) { const r = getAibuildTask(rid); if (r) return r; }
    // ② 同 workflowId 的已有记录
    if (workflowId) { const r = findAibuildByWorkflow(workflowId); if (r) return r; }
    // ③ 同名称（或同编号）且带提示词的最近一条
    const all = listAibuildTasks();
    const cand = all.find(t =>
      (name && t.name === name) || (code && t.code && t.code === code)
    ) || all.find(t => name && t.name === name);
    return cand;
  })();

  const finalVersions = {
    raw: incomingVersions.raw || inheritFrom?.require_raw || '',
    polished: incomingVersions.polished || inheritFrom?.require_polished || '',
    normalized: incomingVersions.normalized || inheritFrom?.require_normalized || '',
  };
  const finalPrompt = incomingPrompt || (inheritFrom?.prompt ?? '') || '';
  const inheritMeta = (() => {
    try { return inheritFrom?.meta_json ? JSON.parse(inheritFrom.meta_json) : {}; } catch { return {}; }
  })();
  const finalBasic = incomingBasic ?? inheritMeta.basic ?? null;
  const finalEnv = incomingEnv ?? inheritMeta.env ?? null;
  const finalSource = incomingSource
    || String(inheritMeta.requirementSource ?? '')
    || (finalVersions.normalized ? 'normalized' : finalVersions.polished ? 'polished' : 'raw');
  // 用于生成提示词/展示的单一需求正文
  const finalRequirement = finalVersions[finalSource as 'raw' | 'polished' | 'normalized']
    || finalVersions.normalized || finalVersions.polished || finalVersions.raw || '';
  const record = {
    name, code, app_type: String(app.type ?? 'chatbot'),
    agent: String(raw.agent ?? req.body?.agent ?? ''),
    status: taskStatus,
    verify_status: verifyStatus,
    work_status: status || 'unknown',
    report_json: JSON.stringify(raw),
    workflow_id: workflowId || null,
    version_number: raw.versionNumber == null ? null : Number(raw.versionNumber),
    node_count: raw.nodeCount == null ? null : Number(raw.nodeCount),
    edge_count: raw.edgeCount == null ? null : Number(raw.edgeCount),
    doc_url: String(verify.docUrl ?? ''),
    summary: String(raw.summary ?? ''),
    cross_check: JSON.stringify(cross),
    // 需求三栏 + 完整提示词（回填依赖）
    require_raw: finalVersions.raw,
    require_polished: finalVersions.polished,
    require_normalized: finalVersions.normalized,
    requirement: finalRequirement,
    prompt: finalPrompt,
    meta_json: JSON.stringify({
      basic: finalBasic ?? { name, code, appType: String(app.type ?? 'workflow'), visibility: 1, description: '', tags: [] },
      env: finalEnv ?? {},
      requirement: finalRequirement,
      requirementVersions: finalVersions,
      requirementSource: finalSource,
      agent: String(raw.agent ?? b.agent ?? (inheritFrom?.agent ?? '')),
    }),
  };

  // 幂等：同一 workflowId 已登记则更新
  const exist = workflowId ? findAibuildByWorkflow(workflowId) : undefined;
  let id: number;
  if (exist) {
    updateAibuildTask(exist.id, record as any);
    id = exist.id;
  } else {
    id = createAibuildTask({
      name, code, appType: record.app_type, agent: record.agent, status: taskStatus,
      requirement: record.requirement, prompt: record.prompt,
    });
    updateAibuildTask(id, record as any);
  }

  ok(res, { id, status: taskStatus, cross, task: getAibuildTask(id) });
});

/** 编辑登记记录（支持"部分修改后改挂到其它工作流"） */
router.put('/aibuild/tasks/:id', (req, res) => {
  const t = getAibuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '记录不存在');
  const b = req.body ?? {};
  const patch: Record<string, any> = {};
  const str = (v: any) => (v === undefined ? undefined : String(v).trim());
  if (b.name !== undefined) { const v = str(b.name); if (!v) return fail(res, 400, '名称不能为空'); patch.name = v; }
  if (b.code !== undefined) patch.code = str(b.code);
  if (b.app_type !== undefined) patch.app_type = str(b.app_type);
  if (b.agent !== undefined) patch.agent = str(b.agent);
  if (b.workflow_id !== undefined) patch.workflow_id = str(b.workflow_id) || null;
  if (b.version_number !== undefined) patch.version_number = b.version_number === '' || b.version_number == null ? null : Number(b.version_number);
  if (b.node_count !== undefined) patch.node_count = b.node_count === '' || b.node_count == null ? null : Number(b.node_count);
  if (b.edge_count !== undefined) patch.edge_count = b.edge_count === '' || b.edge_count == null ? null : Number(b.edge_count);
  if (b.doc_url !== undefined) patch.doc_url = str(b.doc_url);
  if (b.summary !== undefined) patch.summary = str(b.summary);
  if (b.verify_status !== undefined) patch.verify_status = str(b.verify_status);
  if (b.status !== undefined) patch.status = str(b.status);
  if (b.note !== undefined) patch.note = str(b.note);
  if (!Object.keys(patch).length) return fail(res, 400, '没有可更新的字段');

  updateAibuildTask(t.id, patch as any);
  const next = getAibuildTask(t.id)!;
  // 挂了新工作流 → 自动重新核验（避免状态与事实不一致）
  let cross: any = null;
  if (patch.workflow_id !== undefined && next.workflow_id) {
    cross = { checked: true };
  }
  ok(res, { task: next, needRecheck: !!cross });
});

/** 重新核验：按当前 workflowId 回查 2.0，刷新核验结果与状态 */
router.post('/aibuild/tasks/:id/recheck', async (req, res) => {
  const t = getAibuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '记录不存在');
  if (!t.workflow_id) return fail(res, 400, '该记录没有 workflowId，无法核验');
  let cross: any;
  try {
    const w = await getWorkflow(t.workflow_id);
    const body: any = w.body ?? {};
    const exists = !!(body && (body.id || body.name || body.workflowCode)) && Number(body?.code ?? 200) !== 404;
    cross = {
      checked: true, exists,
      name: body?.name ?? '', code: body?.workflowCode ?? '',
      publishedVersion: body?.publishedVersion ?? null,
      versionMatch: t.version_number == null ? null : Number(body?.publishedVersion) === Number(t.version_number),
      ...(exists ? {} : { error: '平台未找到该工作流（id 不存在或无权限）' }),
    };
  } catch (e: any) {
    cross = { checked: true, exists: false, error: String(e?.message ?? e).slice(0, 200) };
  }
  const status = !cross.exists ? 'suspicious'
    : (t.verify_status === 'success' ? 'verified' : (t.status === 'failed' ? 'failed' : 'registered'));
  updateAibuildTask(t.id, { cross_check: JSON.stringify(cross), status });
  ok(res, { task: getAibuildTask(t.id), cross, status });
});

/** 一键转到「AgentFlow 构建」迭代：创建/复用构建任务并绑定该 workflowId */
router.post('/aibuild/tasks/:id/to-build', (req, res) => {
  const t = getAibuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '记录不存在');
  if (!t.workflow_id) return fail(res, 400, '该记录没有 workflowId，无法在构建页迭代');
  const created = createBuildTask({
    name: t.name, code: t.code || '', appType: (t.app_type as any) || 'workflow', source: 'chat',
  });
  const reqObj = {
    ...emptyRequirement(),
    name: t.name, code: t.code || '', appType: (t.app_type as any) || 'workflow',
    description: t.summary || '', scenario: null,
  };
  // 绑定已有的 2.0 工作流：后续「生成 → 发布」会更新该工作流而不是新建
  updateBuildTask(created.id, {
    requirement: reqObj, workflowId: t.workflow_id,
    versionNumber: t.version_number ?? null, status: 'confirmed',
  });
  updateAibuildTask(t.id, { task_id: created.id });
  ok(res, { taskId: created.id, workflowId: t.workflow_id, task: getBuildTask(created.id) });
});

/** 删除登记记录（仅本地记录） */
router.delete('/aibuild/tasks/:id', requirePerm('aibuild.delete'), (req, res) => {
  const t = getAibuildTask(Number(req.params.id));
  if (!t) return fail(res, 404, '记录不存在');
  dbDeleteAibuildTask(t.id);
  audit(req, { action: 'aibuild.task.delete', targetType: 'aibuild_task', targetId: req.params.id });
  ok(res, { id: t.id });
});



// ============================================================
// 认证 / 用户权限 / 角色
// ============================================================

/** 是否启用鉴权（前端据此决定是否显示登录页） */
router.get('/auth/status', (req, res) => {
  const enabled = authEnabled();
  const user = enabled ? resolveUser(req) : null;
  ok(res, {
    enabled,
    authenticated: enabled ? !!user : true,
    user: user ? { id: user.id, username: user.username, displayName: user.displayName, role: user.role } : null,
  });
});

/** 登录：用用户自己的 AgentFlow 账号密码代校验 */
router.post('/auth/login', async (req, res) => {
  if (!authEnabled()) return ok(res, { enabled: false, user: null });
  const username = String(req.body?.username ?? '').trim();
  const password = String(req.body?.password ?? '');
  if (!username || !password) return fail(res, 400, '请输入账号与密码');
  const ip = String((req.headers['x-forwarded-for'] as string)?.split(',')[0] ?? req.socket.remoteAddress ?? '');
  const ua = String(req.headers['user-agent'] ?? '').slice(0, 200);
  const r = await loginAgainstPlatform(username, password, ip, ua);
  if (!r.ok) {
    insertAudit({ username, action: 'auth.login_failed', targetType: 'user', targetId: '', method: req.method, path: req.path, ip, status: 'fail', detail: '密码错误或账号不存在' });
    return fail(res, r.code, r.message);
  }
  insertAudit({ userId: r.user.id, username: r.user.username, action: 'auth.login', targetType: 'user', targetId: r.user.id, method: req.method, path: req.path, ip, status: 'ok', detail: `role=${r.user.role}` });
  const secure = String((req.headers['x-forwarded-proto'] as string) ?? '') === 'https';
  setSessionCookie(res, r.user.sid, secure);
  ok(res, {
    enabled: true,
    user: { id: r.user.id, username: r.user.username, displayName: r.user.displayName, role: r.user.role },
    perms: Object.keys(PERMS).filter(p => r.user.perms.has(p)),
  });
});

router.post('/auth/logout', (req, res) => {
  const u = resolveUser(req);
  if (u) {
    audit(req, { action: 'auth.logout', targetType: 'user', targetId: u.id });
    try { deleteSessionsOfUser(u.id); } catch { /* ignore */ }
  }
  clearSessionCookie(res);
  ok(res, { loggedOut: true });
});

router.get('/auth/me', (req, res) => {
  const enabled = authEnabled();
  const u = enabled ? resolveUser(req) : null;
  if (enabled && !u) return fail(res, 401, '未登录或会话已过期');
  ok(res, {
    enabled,
    user: u ? { id: u.id, username: u.username, displayName: u.displayName, role: u.role } : null,
    perms: u ? Object.keys(PERMS).filter(p => u.perms.has(p)) : Object.keys(PERMS),
  });
});

/** 权限点字典（前端用来画角色权限矩阵） */
router.get('/users/perms', (_req, res) => {
  ok(res, Object.entries(PERMS).map(([k, label]) => ({ key: k, label })));
});

/** 用户列表（本地权限映射 + 平台用户，可合并展示） */
router.get('/users', requirePerm('users.manage'), async (_req, res) => {
  let platform: any[] = [];
  try { platform = await listPlatformUsers(); } catch { /* 平台不可用时仅返回本地 */ }
  const local = listUserPerms();
  const byId = new Map(local.map(u => [u.platform_user_id, u]));
  const rows = platform.map(p => {
    const l = byId.get(String(p.id));
    byId.delete(String(p.id));
    return {
      platformUserId: String(p.id), username: p.username, displayName: p.nickname ?? l?.display_name ?? '',
      platformRole: p.role ?? '', status: p.status ?? 1,
      role: l?.role ?? '', enabled: l?.enabled ?? 0,
      grantedBy: l?.granted_by ?? '', lastLoginAt: l?.last_login_at ?? null,
      registered: !!l,
    };
  });
  // 本地有但平台已不存在
  for (const l of byId.values()) {
    rows.push({
      platformUserId: l.platform_user_id, username: l.username, displayName: l.display_name,
      platformRole: '', status: 0, role: l.role, enabled: l.enabled,
      grantedBy: l.granted_by, lastLoginAt: l.last_login_at, registered: true,
    });
  }
  ok(res, rows);
});

/** 设置某用户角色/启停 */
router.put('/users/:platformUserId', requirePerm('users.manage'), (req, res) => {
  const platformUserId = String(req.params.platformUserId);
  const b = req.body ?? {};
  const role = String(b.role ?? '').trim();
  if (role && !getRole(role)) return fail(res, 400, '角色不存在');
  const existing = getUserPerm(platformUserId);
  if (!existing && !role) return fail(res, 400, '新用户必须指定角色');
  upsertUserPerm({
    platformUserId,
    username: String(b.username ?? existing?.username ?? platformUserId),
    displayName: String(b.displayName ?? existing?.display_name ?? ''),
    role: role || existing!.role,
    enabled: b.enabled == null ? (existing?.enabled ?? 1) : Number(b.enabled) ? 1 : 0,
    grantedBy: String((req as any).wmcUser?.username ?? ''),
  });
  // 角色或启停变化：踢掉该用户所有会话，使其下次访问重新加载权限
  deleteSessionsOfUser(platformUserId);
  audit(req, { action: 'user.update', targetType: 'user', targetId: platformUserId, detail: { role, enabled: b.enabled } });
  ok(res, getUserPerm(platformUserId));
});

router.delete('/users/:platformUserId', requirePerm('users.manage'), (req, res) => {
  deleteUserPerm(String(req.params.platformUserId));
  deleteSessionsOfUser(String(req.params.platformUserId));
  audit(req, { action: 'user.delete', targetType: 'user', targetId: req.params.platformUserId });
  ok(res, { deleted: true });
});

/** 角色列表（含权限矩阵，可自定义） */
router.get('/roles', (_req, res) => {
  ok(res, listRoles().map(r => ({
    id: r.id, name: r.name, description: r.description,
    perms: (() => { try { return JSON.parse(r.perms_json); } catch { return []; } })(),
    builtin: r.builtin, updatedAt: r.updated_at,
  })));
});

router.post('/roles', requirePerm('users.manage'), (req, res) => {
  const b = req.body ?? {};
  const id = String(b.id ?? '').trim();
  const name = String(b.name ?? '').trim();
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(id)) return fail(res, 400, '角色标识需为小写字母开头，2-32 位字母/数字/下划线/中划线');
  if (!name) return fail(res, 400, '角色名称不能为空');
  if (getRole(id)) return fail(res, 400, '角色标识已存在');
  const perms = Array.isArray(b.perms) ? b.perms.filter((p: any) => p in PERMS) : [];
  upsertRole({ id, name, description: String(b.description ?? ''), perms, builtin: 0 });
  audit(req, { action: 'role.create', targetType: 'role', targetId: id, detail: { name, perms } });
  ok(res, getRole(id));
});

router.put('/roles/:id', requirePerm('users.manage'), (req, res) => {
  const id = String(req.params.id);
  const row = getRole(id);
  if (!row) return fail(res, 404, '角色不存在');
  const b = req.body ?? {};
  const perms = Array.isArray(b.perms) ? b.perms.filter((p: any) => p in PERMS) : undefined;
  upsertRole({
    id, name: String(b.name ?? row.name),
    description: String(b.description ?? row.description),
    perms: perms ?? (() => { try { return JSON.parse(row.perms_json); } catch { return []; } })(),
    builtin: row.builtin,
  });
  audit(req, { action: 'role.update', targetType: 'role', targetId: id, detail: { perms } });
  ok(res, getRole(id));
});

router.delete('/roles/:id', requirePerm('users.manage'), (req, res) => {
  const id = String(req.params.id);
  const row = getRole(id);
  if (!row) return fail(res, 404, '角色不存在');
  if (row.builtin) return fail(res, 400, '内置角色不可删除（可修改权限）');
  const used = listUserPerms().filter(u => u.role === id).length;
  if (used > 0) return fail(res, 400, `仍有 ${used} 个用户使用该角色，请先调整`);
  deleteRole(id);
  audit(req, { action: 'role.delete', targetType: 'role', targetId: id, detail: { name: row.name } });
  ok(res, { deleted: true });
});


// ============================================================
// 审计查询
// ============================================================
router.get('/audit', requirePerm('audit.view'), (req, res) => {
  const q = req.query as any;
  const r = listAuditLogs({
    from: q.from ? String(q.from) : undefined,
    to: q.to ? String(q.to) : undefined,
    username: q.username ? String(q.username) : undefined,
    action: q.action ? String(q.action) : undefined,
    limit: Number(q.limit ?? 50),
    offset: Number(q.offset ?? 0),
  });
  ok(res, {
    total: r.total,
    rows: r.rows.map(x => ({ ...x, actionLabel: actionLabel(x.action) })),
    actions: distinctAuditActions().map(a => ({ key: a, label: actionLabel(a) })),
  });
});

router.post('/audit/purge', requirePerm('audit.view'), (req, res) => {
  const days = Number(req.body?.keepDays ?? 90);
  const n = purgeAuditLogs(days);
  ok(res, { purged: n, keepDays: days });
});

// ============================================================
// 备份管理
// ============================================================
router.get('/backup/list', requirePerm('backup.manage'), (_req, res) => {
  const root = process.cwd();
  ok(res, { dir: backupRootOf(root), backups: listBackups(root) });
});

router.post('/backup/run', requirePerm('backup.manage'), (req, res) => {
  const r = runBackup({ root: process.cwd() });
  audit(req, { action: 'backup.run', targetType: 'backup', targetId: r.dir ?? '', status: r.ok ? 'ok' : 'fail', detail: { error: r.error, dbBytes: r.dbBytes } });
  if (!r.ok) return fail(res, 500, `备份失败：${r.error ?? '未知错误'}`);
  ok(res, r);
});

export default router;
