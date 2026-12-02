// ============================================================
// AgentFlow 构建模块执行器（IO 部分）：
//  - publishBuildTask：复用 api20 接口链（创建/更新 → 写 draft → 发布）
//  - runBuildVerify：真实 2.0 走 debug/resume SSE；Mock 模式本地仿真
//    M2：2–3 个代表用例 + 断言 + 结构化 VerificationReport
// 独立于纯函数引擎 build.ts，便于单测不依赖 db/sqlite。
// 设计依据：《AgentFlow 构建方法总结》（现场实测）与 PRD 验证章节
// ============================================================
import { CONTRACTS, isMockMode } from './constants';
import { getSettings, listBuildTasks } from './db';
import { authHeader } from './auth';
import { createWorkflow, saveDraft, publishWorkflow, getVersions, setWorkflowFolder, setWorkflowTags, listWorkflows } from './api20';
import { defaultFormData, firstOut, flattenSsePayload, humanActionValue, type Dsl } from './build';
import { buildTestCases, evaluateAssertions } from './buildVerify';
import type { BuildRequirement, BuildVerifyRecord, VerifyCase } from './types';

// ============ 发布（复用 api20 接口链） ============
const workflowCodeOf = (w: any) => String(w?.workflowCode ?? w?.code ?? '').trim();

/** 拉取 2.0 工作流索引（编码全局唯一，用于预检冲突）。失败返回空数组，由创建接口兜底报错。 */
async function listWorkflowIndex(): Promise<any[]> {
  try {
    return await listWorkflows({ pageSize: 500 });
  } catch {
    return [];
  }
}

/** 编码冲突时分配可用编码：在去掉末尾 _数字 的词干后追加 _2.._99（与现场实践一致）。 */
function pickFreeCode(base: string, rows: any[]): string {
  const taken = new Set(rows.map(w => workflowCodeOf(w).toLowerCase()).filter(Boolean));
  const stem = String(base || 'wf').replace(/_\d+$/, '').slice(0, 56) || 'wf';
  for (let i = 2; i <= 99; i++) {
    const cand = `${stem}_${i}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  throw new Error('无法分配可用的工作流编码（_2.._99 均被占用），请手动修改编码');
}

export async function publishBuildTask(task: { id: number; name: string; code: string; category: number; folderId: string | null; visibility: number; description: string; tags?: string[]; dsl: string | null; workflowId?: string | null }, opts: { draftOnly: boolean; publishDescription?: string; onLog?: (level: string, message: string) => void; onWorkflowCreated?: (workflowId: string) => void; onCodeChanged?: (code: string) => void }): Promise<{ workflowId: string; versionId: string | null; versionNumber: number | null; code: string }> {
  const log = opts.onLog ?? (() => {});
  if (!task.dsl) throw new Error('尚未生成 DSL，请先在「审图发布」步骤生成节点图');
  // 已发布过的任务：直接覆盖更新现有工作流（避免 2.0 编码冲突重复创建）
  let id = String(task.workflowId ?? '');
  let effectiveCode = task.code;
  // 归属标记：创建时写入 description，用于识别「本任务此前创建、但 workflowId 未回写」的孤儿工作流
  const ownerMarker = `[wmc-task:${task.id}]`;
  const isOwned = (w: any) => String(w?.description ?? '').includes(ownerMarker);

  /** 复用工作流（本任务此前创建，或二次创建时被并发抢先）：回写关联并继续写草稿。 */
  const adopt = (w: any) => {
    const existingId = String(w?.id ?? '');
    if (!existingId) return;
    const other = listBuildTasks().find(b => b.id !== task.id && String(b.workflowId ?? '') === existingId);
    if (other) throw new Error(`2.0 工作流 id=${existingId} 已被构建任务「${other.name}」关联，请修改工作流编码后重试`);
    id = existingId;
    const adoptedCode = workflowCodeOf(w);
    if (adoptedCode) effectiveCode = adoptedCode;
    log('warn', `检测到本任务此前已创建工作流「${String(w?.name ?? task.name)}」（id=${id}，编码 ${effectiveCode}），直接复用更新，避免重复创建`);
    opts.onWorkflowCreated?.(id);
    if (effectiveCode !== task.code) opts.onCodeChanged?.(effectiveCode);
  };

  if (!id) {
    const index = await listWorkflowIndex();
    const owned = index.find(isOwned);
    if (owned) {
      adopt(owned);
    } else {
      const occupied = index.find(w => workflowCodeOf(w).toLowerCase() === String(task.code ?? '').trim().toLowerCase());
      if (occupied) {
        // 编码被其他工作流占用：不覆盖已有成果，自动换用 _2/_3… 并回显（现场 PRD 优化点 1）
        effectiveCode = pickFreeCode(task.code, index);
        log('warn', `编码「${task.code}」已被 2.0 工作流「${String(occupied.name ?? '未命名')}」（id=${String(occupied.id)}）占用；为避免覆盖已有成果，自动改用编码「${effectiveCode}」`);
        opts.onCodeChanged?.(effectiveCode);
      }
    }
  }

  if (!id) {
    log('info', `创建工作流「${task.name}」（编码 ${effectiveCode}）`);
    const payload = {
      name: task.name,
      workflowCode: effectiveCode,
      category: task.category,
      folderId: task.folderId,
      visibility: task.visibility,
      description: `${task.description || '由 FDE 平台构建模块生成'} ${ownerMarker}`,
      tagIds: task.tags,
    };
    try {
      const created = await createWorkflow(payload);
      id = created.id;
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (!/已存在|重复|conflict|duplicate/i.test(msg)) throw e;
      // 预检漏查（>500 条/并发抢占）：重新拉取，能认领则认领，否则换编码重试一次
      const index = await listWorkflowIndex();
      const owned = index.find(isOwned);
      if (owned) {
        adopt(owned);
      } else {
        effectiveCode = pickFreeCode(effectiveCode, index);
        log('warn', `编码冲突（${msg}），自动改用编码「${effectiveCode}」重试创建`);
        opts.onCodeChanged?.(effectiveCode);
        const created = await createWorkflow(payload);
        id = created.id;
      }
    }
    if (id) {
      log('success', `工作流已创建，2.0 工作流 id=${id}（编码 ${effectiveCode}）`);
      // 关键：创建成功后立即回写本地任务，写草稿/发布失败后重试可复用同一工作流
      opts.onWorkflowCreated?.(id);
    }
  } else {
    log('info', `更新已有工作流「${task.name}」（2.0 工作流 id=${id}）`);
  }
  // 归入所选文件夹（真实接口 PUT /api/workflows/{id}/folder；失败仅告警，不阻断发布）
  if (task.folderId) {
    try {
      await setWorkflowFolder(id, task.folderId);
      log('success', '工作流已归入所选文件夹');
    } catch (e: any) {
      log('warn', `工作流归入文件夹失败（不阻断发布）: ${e?.message ?? e}`);
    }
  }
  // 设置标签（真实接口 PUT /api/tags/workflow/{id} body {tagIds}；失败仅告警，不阻断发布）
  if (task.tags && task.tags.length > 0) {
    try {
      await setWorkflowTags(id, task.tags);
      log('success', `工作流已设置 ${task.tags.length} 个标签`);
    } catch (e: any) {
      log('warn', `设置工作流标签失败（不阻断发布）: ${e?.message ?? e}`);
    }
  }
  log('info', '写入 DSL 草稿（整图覆盖式提交）');
  await saveDraft(id, JSON.parse(task.dsl) as Dsl);
  log('success', 'DSL 草稿已写入');
  if (opts.draftOnly) {
    log('info', '仅存草稿（未发布），可在 2.0 侧发布或回到本页发布');
    return { workflowId: id, versionId: null, versionNumber: null, code: effectiveCode };
  }
  log('info', '发布工作流…');
  if (opts.publishDescription) log('info', `发布说明（自动摘要）：${opts.publishDescription}`);
  await publishWorkflow(id, opts.publishDescription);
  log('success', '发布成功');
  const ver = await getVersions(id);
  log('success', `当前版本：v${ver.versionNumber}（versionId=${ver.versionId}）`);
  return { workflowId: id, versionId: ver.versionId, versionNumber: ver.versionNumber, code: effectiveCode };
}

// ============ 验证（debug + 人工节点自动 resume + 多用例断言） ============
function defaultInputs(req: BuildRequirement): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of req.inputs ?? []) {
    switch (i.type) {
      case 'array': out[i.name] = []; break;
      case 'number': out[i.name] = 1; break;
      case 'boolean': out[i.name] = true; break;
      default: out[i.name] = '测试文本';
    }
  }
  return out;
}

async function urlOk(url: string): Promise<boolean> {
  if (isMockMode()) return true;
  try {
    // MinIO/S3 预签名地址只签了 host，额外带 Authorization 会被判签名不匹配（实测 400）
    const presigned = /[?&]X-Amz-Signature=/i.test(url);
    const auth = presigned ? null : await authHeader('v20');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, { method: 'GET', headers: { ...(auth ? { Authorization: auth } : {}), Range: 'bytes=0-0' }, signal: controller.signal });
    clearTimeout(timer);
    return res.status === 200 || res.status === 206;
  } catch { return false; }
}

interface VerifyHandle { workflowRunId: string | null; logs: Array<{ level: string; message: string; nodeId?: string | null }>; outputs: Record<string, unknown>; resumeCount: number; failed: boolean }

async function runVerifyMock(_req: BuildRequirement, dsl: Dsl, inputs: Record<string, unknown>, onLog: (level: string, message: string, nodeId?: string | null) => void): Promise<VerifyHandle> {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  onLog('info', `【仿真】发起调试运行（WMC_MOCK=1，本地仿真不访问真实 2.0），输入 ${JSON.stringify(inputs)}`);
  const nodes = dsl.nodes;
  const outputs: Record<string, unknown> = {};
  let resumeCount = 0;
  for (const n of nodes) {
    await sleep(60);
    onLog('info', `节点启动：${n.name}（${n.type}）`, n.id);
    if (n.type === 'human') {
      onLog('warn', `人工节点「${n.name}」等待确认 → 自动以默认值续跑`, n.id);
      resumeCount++;
      await sleep(80);
    }
    const out = firstOut(n) ?? 'result';
    const sample = n.type === 'llm' ? '【仿真】模型解析结果：输入已按需求处理。'
      : n.type === 'condition' ? '1'
        : n.type === 'reply' ? '【仿真】回复内容已生成。'
          : n.type === 'doc_render' ? 'http://mock/doc.docx'
            : n.type === 'api' ? '{"ok":true}'
              : `【仿真】${n.name}输出`;
    if (n.type === 'script') {
      // 仿真不执行脚本，但补齐每个声明的输出变量，便于验证断言按字段名解析
      for (const op of n.data?.outputParams ?? []) {
        const name = String(op?.name ?? '');
        if (!name) continue;
        const v = name === 'totalScore' ? '80' : name === 'grade' ? '合格'
          : name === 'docName' ? '【仿真】被评查文书' : /^s\d$/.test(name) ? '8'
            : `【仿真】${n.name}.${name}`;
        outputs[`${n.id}.${name}`] = v;
      }
      onLog('success', `节点完成：${n.name} → ${(n.data?.outputParams ?? []).length} 个输出变量`, n.id);
      continue;
    }
    outputs[`${n.id}.${out}`] = sample;
    onLog('success', `节点完成：${n.name} → ${out}=${String(sample).slice(0, 40)}`, n.id);
  }
  onLog('success', 'workflow_finished = success，全流程跑通');
  return { workflowRunId: 'mock-run-' + Date.now(), logs: [], outputs, resumeCount, failed: false };
}

/** 解析 SSE 文本流块 */
function parseSseChunk(chunk: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = [];
  for (const block of chunk.split(/\n\n+/)) {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length) {
      try { out.push({ event, data: JSON.parse(dataLines.join('\n')) }); } catch { /* 忽略非 JSON */ }
    }
  }
  return out;
}

/** 真实 2.0：debug SSE 循环，人工节点自动 resume（依据《AgentFlow 构建方法总结》现场实测） */
async function runVerifyReal(task: { workflowId: string; dsl: string; name: string }, req: BuildRequirement, inputs: Record<string, unknown>, onLog: (level: string, message: string, nodeId?: string | null) => void): Promise<VerifyHandle> {
  const settings = getSettings();
  const base = settings.sys20.url.replace(/\/+$/, '');
  const auth = await authHeader('v20');

  let workflowRunId: string | null = null;
  const logs: Array<{ level: string; message: string; nodeId?: string | null }> = [];
  const outputs: Record<string, unknown> = {};
  let resumeCount = 0;
  const resumed = new Set<string>();
  let finished = false;
  let failed = false;

  onLog('info', `发起调试：POST ${CONTRACTS.v20.debug.path}（workflowId=${task.workflowId}）`);

  const doRequest = async (path: string, body: unknown): Promise<void> => {
    const controller = new AbortController();
    // 长耗时场景（起诉书 54 条评查实测约 3 分钟）需要足够的流式读取窗口；
    // 超时覆盖整个 SSE 读取过程，不能沿用 120s 的普通请求超时。
    const timer = setTimeout(() => controller.abort(), 600000);
    try {
      const res = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth ? { 'Authorization': auth } : {}) },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) throw new Error('SSE 响应无内容');
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx = buf.indexOf('\n\n');
        while (idx >= 0) {
          const chunk = buf.slice(0, idx + 2);
          buf = buf.slice(idx + 2);
          for (const ev of parseSseChunk(chunk)) {
            const d = flattenSsePayload(ev.data ?? {});
            if (d.workflowRunId) workflowRunId = String(d.workflowRunId);
            const nodeId = d.nodeId ? String(d.nodeId) : null;
            const nodeType = String(d.nodeType ?? d.type ?? '');
            const status = String(d.status ?? '');
            if (ev.event === 'node_started') {
              onLog('info', `节点启动：${d.nodeName ?? nodeId ?? ''}${nodeType ? `（${nodeType}）` : ''}`, nodeId);
              if (nodeType === 'human' && nodeId && !resumed.has(nodeId)) {
                resumed.add(nodeId);
                onLog('warn', `人工节点等待确认 → 自动以默认值续跑`, nodeId);
                const fd = defaultFormData(req, String(d.nodeName ?? ''));
                resumeCount++;
                // resume 返回的同样是 SSE 流：续读剩余节点，直到 workflow_finished
                await doRequest(CONTRACTS.v20.resume.path, {
                  workflowRunId, nodeId, action: humanActionValue(task.dsl, nodeId), formData: fd,
                  executionMode: 'debug', workflowId: task.workflowId,
                });
              }
            } else if (ev.event === 'node_finished') {
              const okFlag = status !== 'failed';
              onLog(okFlag ? 'success' : 'error', `节点完成：${d.nodeName ?? nodeId ?? ''}${okFlag ? '' : `（failed: ${d.error ?? '未知错误'}）`}`, nodeId);
              if (d.outputs && typeof d.outputs === 'object') Object.assign(outputs, d.outputs);
              if (!okFlag) failed = true;
            } else if (ev.event === 'workflow_finished') {
              finished = true;
              if (status === 'failed') { failed = true; onLog('error', `workflow_finished = failed（${d.error ?? ''}）`); }
              else onLog('success', 'workflow_finished = success，全流程跑通');
            } else if (ev.event === 'workflow_started') {
              onLog('info', '调试运行已启动');
            } else if (ev.event === 'doc_render_finished' && d.fileUrl) {
              outputs.docFileUrl = d.fileUrl;
              onLog('success', `文书已渲染：${d.fileUrl}`);
            }
          }
          idx = buf.indexOf('\n\n');
        }
      }
    } finally {
      clearTimeout(timer);
    }
  };

  await doRequest(CONTRACTS.v20.debug.path, { workflowId: task.workflowId, inputs });
  // 人工节点续跑后主 SSE 可能提前结束：若未 finished，再发起 debug 观察后续节点
  for (let guard = 0; guard < 8 && !finished && !failed; guard++) {
    onLog('warn', '主流程已暂停（人工节点已自动续跑），重新发起调试观察后续节点');
    await doRequest(CONTRACTS.v20.debug.path, { workflowId: task.workflowId, inputs });
  }
  if (!finished && !failed) {
    failed = true;
    onLog('error', '未收到 workflow_finished（可能运行超时或存在未处理的人工节点）');
  }
  return { workflowRunId, logs, outputs, resumeCount, failed };
}

/** 验证入口：真实 2.0 走 debug/resume SSE；Mock 模式本地仿真；多用例 + 断言 */
export async function runBuildVerify(task: { workflowId: string; dsl: string; name: string }, req: BuildRequirement, emit: (level: string, message: string, nodeId?: string | null) => void): Promise<{ record: BuildVerifyRecord }> {
  const started = Date.now();
  const specs = buildTestCases(req);
  const cases: VerifyCase[] = [];
  let totalResume = 0;
  let firstRunId: string | null = null;
  const mergedOutputs: Record<string, unknown> = {};

  for (const c of specs) {
    const tag = specs.length > 1 ? `[${c.name}] ` : '';
    if (specs.length > 1) emit('info', `===== 验证用例：${c.name} =====`);
    const emitCase = (level: string, message: string, nodeId?: string | null) => emit(level, tag + message, nodeId);
    const caseStarted = Date.now();
    let handle: VerifyHandle;
    try {
      handle = isMockMode()
        ? await runVerifyMock(req, JSON.parse(task.dsl) as Dsl, c.inputs, emitCase)
        : await runVerifyReal(task, req, c.inputs, emitCase);
    } catch (e: any) {
      handle = { workflowRunId: null, logs: [], outputs: {}, resumeCount: 0, failed: true };
      emitCase('error', `用例执行异常：${e?.message ?? e}`);
    }
    const assertions = await evaluateAssertions(req, handle.outputs, handle.failed, c.expect, { docUrlOk: isMockMode() ? undefined : urlOk });
    const passed = !handle.failed && assertions.every(a => a.passed);
    if (!passed) {
      const bad = assertions.filter(a => !a.passed);
      emitCase('error', `用例未通过：${bad.map(a => a.name).join('；')}`);
    }
    totalResume += handle.resumeCount;
    firstRunId = firstRunId ?? handle.workflowRunId;
    Object.assign(mergedOutputs, handle.outputs);
    cases.push({
      name: c.name,
      inputs: c.inputs,
      status: passed ? 'success' : 'failed',
      resumeCount: handle.resumeCount,
      workflowRunId: handle.workflowRunId,
      assertions,
      outputs: handle.outputs,
      error: passed ? null : assertions.filter(a => !a.passed).map(a => `${a.name}（实际：${a.actual ?? '（空）'}）`).join('；') || '用例执行失败',
      durationMs: Date.now() - caseStarted,
    });
  }

  const passedCases = cases.filter(c => c.status === 'success').length;
  const allPassed = passedCases === cases.length;
  const record: BuildVerifyRecord = {
    status: allPassed ? 'success' : 'failed',
    checkedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    inputs: specs[0]?.inputs ?? defaultInputs(req),
    workflowRunId: firstRunId,
    logs: [],
    outputs: mergedOutputs,
    resumeCount: totalResume,
    cases,
    passedCases,
    totalCases: cases.length,
    durationMs: Date.now() - started,
    error: allPassed ? null : `${cases.length - passedCases}/${cases.length} 个用例未通过，请查看断言明细`,
  };
  emit(allPassed ? 'success' : 'error', `验证完成：${passedCases}/${cases.length} 个用例通过（用时 ${Math.round((Date.now() - started) / 1000)}s）`);
  return { record };
}
