// 迁移执行页：常驻挂载，三步看板 + 页面内登录/连接检查 + 工作流身份标识 + 批量队列
// 目标：登录出问题时不必跳「系统配置」；切换页面不丢进度；多工作流并行时每一步/日志/映射/画布都能明确归属。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  api, ApiNodeInfo, ConnectionStatus, EdgeAudit, FlowBrief, FlowRow, LlmNodeInfo, MigrationLog, MigrationRecord, NodeMapping,
  PreflightResult, PreviewPayload, RuntimeStatus, STAGE_LABEL, STAGE_ORDER, SubflowNodeInfo, V10Captcha,
} from '../api';
import {
  ApiStatusTag, copyText, EmptyState, fmtMs, fmtTime, InfoTip, JsonView, Modal, PageHeader, Spinner, StageTimeline, StatusTag,
  useMigrationEvents, useToast,
} from '../components/ui';
import { GLOSSARY_MAP, LEVEL_LABEL } from '../help';

type StepState = 'done' | 'running' | 'error' | 'current' | 'pending';
type BatchRowState = 'pending' | 'running' | 'ok' | 'err' | 'skipped';
interface BatchRow { flowId: number; status: BatchRowState; message: string }
interface LiveFlowState { status?: string; stage?: string | null; message?: string; error?: string | null }
interface ConnTestResult { ok: boolean; summary: string; error?: string; durationMs?: number }

/** 登录/鉴权类错误：自动展开页面内的连接面板，而不是让用户自己跑去系统配置 */
const AUTH_ERROR = /验证码|登录|token|未授权|401|unauthorized/i;

/** 稳定色相：同一条工作流在整个页面里颜色一致，多流程并行时便于区分 */
function flowHue(id: number): number {
  return (id * 47 + 205) % 360;
}
function flowStyle(id?: number | null): React.CSSProperties {
  return { ['--flow-hue' as any]: String(flowHue(id ?? 0)) } as React.CSSProperties;
}

/** 组织“可复制的诊断信息”：错误 + 流程身份 + 最近错误/警告日志（服务端已脱敏，不含密码/token） */
function buildDiagnostics(
  flow: FlowRow | null | undefined,
  detail: (MigrationRecord & { logs?: MigrationLog[] }) | null,
  logs: MigrationLog[],
  err: string,
): string {
  const lines: string[] = [];
  lines.push('【流程迁移诊断】');
  lines.push(`时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`流程：${flow?.sourceCode ?? '—'}（1.0 id ${flow?.sourceId ?? '—'}）→ 目标编码 ${detail?.targetCodeFinal ?? flow?.targetCode ?? flow?.sourceCode ?? '—'}`);
  lines.push(`阶段：${detail?.stage ? (STAGE_LABEL[detail.stage] ?? detail.stage) : '—'} ｜ 状态：${detail?.status ?? '—'}`);
  if (detail?.targetWorkflowId) lines.push(`2.0 工作流 id：${detail.targetWorkflowId}`);
  lines.push(`错误：${err}`);
  const recent = [...logs].filter(l => l.level === 'error' || l.level === 'warn').slice(-8);
  if (recent.length) {
    lines.push('--- 最近错误/警告日志（已脱敏） ---');
    for (const l of recent) {
      const at = l.createdAt ?? '';
      lines.push(`[${at}] ${l.level} ${l.stage}：${l.message}`);
      if (l.httpStatus != null || l.bizCode != null) lines.push(`  HTTP ${l.httpStatus ?? '—'}${l.bizCode != null ? ` / 业务码 ${l.bizCode}` : ''}`);
      if (l.requestSummary) lines.push(`  请求：${l.requestSummary}`);
      if (l.responsePreview) lines.push(`  响应：${l.responsePreview}`);
    }
  }
  lines.push('--- 以上内容不含密码与 token，可直接反馈给开发/运维 ---');
  return lines.join('\n');
}

/** 一键复制诊断信息（兼容非 https 环境） */
function CopyDiagButton(props: { text: string; onDone?: (m: string, k?: 'ok' | 'err' | 'warn') => void; label?: string }) {
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(props.text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = props.text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      props.onDone?.('诊断信息已复制，可直接粘贴反馈（不含密码/token）', 'ok');
    } catch {
      props.onDone?.('复制失败：请手动选中文本复制', 'err');
    }
  };
  return <button className="btn btn-sm btn-outline" onClick={copy}>{props.label ?? '复制诊断信息'}</button>;
}

const FLOW_STATUS: Record<string, { label: string; cls: string }> = {
  not_started: { label: '未开始', cls: 'tag-muted' },
  read_ok: { label: '已读取', cls: 'tag-info' },
  mapped: { label: '映射完成', cls: 'tag-info' },
  deps_ready: { label: '依赖就绪', cls: 'tag-info' },
  written: { label: '已写入', cls: 'tag-warn' },
  published: { label: '已发布', cls: 'tag-ok' },
  failed: { label: '失败', cls: 'tag-err' },
  skipped: { label: '已跳过', cls: 'tag-muted' },
  running: { label: '执行中', cls: 'tag-warn' },
};

function stagePct(stage?: string | null): number {
  if (!stage) return 8;
  const i = STAGE_ORDER.indexOf(stage);
  if (i < 0) return 8;
  return Math.max(8, Math.round(((i + 1) / STAGE_ORDER.length) * 100));
}

export function MigrationPage(props: { flowId?: number; focusKey?: number; active?: boolean }) {
  const [flows, setFlows] = useState<FlowRow[]>([]);
  const [flowId, setFlowId] = useState<number | null>(props.flowId ?? null);
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [detail, setDetail] = useState<(MigrationRecord & { mappings?: NodeMapping[]; logs?: MigrationLog[] }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<MigrationLog[]>([]);
  const [logFilter, setLogFilter] = useState({ stage: 'all', level: 'all', q: '' });
  const [selectedStage, setSelectedStage] = useState<string | null>(null);
  const [batchIds, setBatchIds] = useState<Set<number>>(new Set());
  const [batchProgress, setBatchProgress] = useState<{ total: number; done: number; message: string } | null>(null);
  const [batchQueue, setBatchQueue] = useState<BatchRow[]>([]);
  const [batchCurrent, setBatchCurrent] = useState<number | null>(null);
  const [view, setView] = useState<'verify' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [conn, setConn] = useState<ConnectionStatus | null>(null);
  const [connOpen, setConnOpen] = useState(false);
  const [connHint, setConnHint] = useState('');
  const [runtime, setRuntime] = useState<RuntimeStatus>({ running: [], batchRunning: false });
  const [localRunning, setLocalRunning] = useState<number[]>([]);
  const [live, setLive] = useState<Record<number, LiveFlowState>>({});
  const [toast, push] = useToast();

  // ---- 读源模式：v10=原有模式（1.0 API 读取）；dsl=DSL 模式（上传 1.0 导出 JSON，免 token） ----
  const [sourceMode, setSourceMode] = useState<'v10' | 'dsl'>('v10');
  const [sourceJsonName, setSourceJsonName] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const flowIdRef = useRef<number | null>(null);
  const detailRef = useRef<(MigrationRecord & { mappings?: NodeMapping[]; logs?: MigrationLog[] }) | null>(null);
  const currentFlowRef = useRef<FlowRow | null>(null);
  const lastActionRef = useRef<'prepare' | 'dryRun' | 'run' | 'resume' | 'batch' | null>(null);
  const wasActiveRef = useRef(false);

  const currentFlow = useMemo(() => flows.find(f => f.id === flowId) ?? null, [flows, flowId]);
  flowIdRef.current = flowId;
  detailRef.current = detail;
  currentFlowRef.current = currentFlow;

  // ============ 基础加载 ============
  const refreshFlows = async () => {
    try { setFlows(await api<FlowRow[]>('/api/flows')); } catch { /* 保持原列表 */ }
  };
  const refreshConn = async () => {
    try { setConn(await api<ConnectionStatus>('/api/connection/status')); } catch { setConn(null); }
  };
  const refreshRuntime = async () => {
    try { setRuntime(await api<RuntimeStatus>('/api/migrate/status')); } catch { /* ignore */ }
  };
  const loadLogs = async (migrationId: number) => {
    try { setLogs(await api<MigrationLog[]>(`/api/migrate/logs/${migrationId}`)); } catch { /* ignore */ }
  };
  const reloadCurrent = () => setReloadTick(t => t + 1);
  const openConn = (hint = '') => { setConnHint(hint); setConnOpen(true); };
  /** 切换当前工作流，同时把地址栏同步为 ?flow=id（刷新后仍停留在同一条） */
  const selectFlow = (id: number) => {
    setFlowId(id);
    try { history.replaceState(null, '', `#/migrate?flow=${id}`); } catch { /* ignore */ }
  };

  const markRunning = (ids: number[]) => setLocalRunning(prev => [...new Set([...prev, ...ids])]);
  const clearRunning = (ids?: number[]) => {
    if (ids) {
      setLocalRunning(prev => prev.filter(id => !ids.includes(id)));
      setRuntime(prev => ({ ...prev, running: prev.running.filter(id => !ids.includes(id)) }));
    } else {
      setLocalRunning([]);
      setRuntime(prev => ({ ...prev, running: [] }));
    }
  };
  const patchLive = (fid: number, patch: Partial<LiveFlowState>) => {
    setLive(prev => ({ ...prev, [fid]: { ...(prev[fid] ?? {}), ...patch } }));
  };

  const act = async (label: string, fn: () => Promise<void>): Promise<boolean> => {
    setBusy(label);
    setErrorMsg(null);
    try {
      await fn();
      return true;
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setErrorMsg(msg);
      push(msg, 'err');
      setBusy(null);
      if (AUTH_ERROR.test(msg)) openConn(msg);
      return false;
    }
  };

  // ============ 页面装载 / 切换 / 返回 ============
  useEffect(() => {
    api<FlowRow[]>('/api/flows')
      .then(fs => {
        setFlows(fs);
        setFlowId(prev => prev ?? (props.flowId ?? fs[0]?.id ?? null));
      })
      .catch(() => { /* ignore */ });
    refreshConn();
    refreshRuntime();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 从流程清单点「开始迁移」：切换到指定流程（页面已常驻，不会重建）
  useEffect(() => {
    if (props.flowId) setFlowId(props.flowId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.focusKey, props.flowId]);

  // 从其他页面返回：刷新连接/运行状态与当前结果，但不清空已读取的映射与确认
  useEffect(() => {
    if (props.active && !wasActiveRef.current) {
      refreshConn();
      refreshRuntime();
      refreshFlows();
      reloadCurrent();
    }
    // 离开迁移页时关闭页面内弹窗（portal 渲染，不会随 page-parked 一起隐藏）
    if (!props.active) setConnOpen(false);
    wasActiveRef.current = !!props.active;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.active]);

  // 系统配置保存后：只刷新连接状态（是否已登录/是否已配置），不动迁移结果
  useEffect(() => {
    const onSaved = () => { refreshConn(); };
    window.addEventListener('wmc:settings-saved', onSaved);
    return () => window.removeEventListener('wmc:settings-saved', onSaved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 切换工作流：清空该流程的旧展示，再加载预览与迁移记录
  useEffect(() => {
    setPreview(null);
    setDetail(null);
    setLogs([]);
    setSelectedStage(null);
    setErrorMsg(null);
    setView(null);
  }, [flowId]);

  useEffect(() => {
    if (!flowId) return;
    let cancelled = false;
    (async () => {
      try {
        const p = await api<PreviewPayload>(`/api/migrate/preview/${flowId}`);
        if (!cancelled) setPreview(p);
      } catch { /* 尚未准备 */ }
      try {
        const d = await api<MigrationRecord & { mappings: NodeMapping[]; logs: MigrationLog[] }>(`/api/migrate/by-flow/${flowId}`);
        if (!cancelled) setDetail(d);
      } catch { /* 无迁移记录 */ }
    })();
    return () => { cancelled = true; };
  }, [flowId, reloadTick]);

  useEffect(() => {
    if (detail?.id) loadLogs(detail.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, reloadTick]);

  // ============ SSE：按 flowId 记录状态，多流程并行也不会串 ============
  useMigrationEvents(ev => {
    if (ev.event === 'batch') {
      setBatchProgress({ total: Number(ev.total ?? 0), done: Number(ev.done ?? 0), message: String(ev.message ?? '批量执行中') });
      const fid = Number(ev.flowId ?? 0);
      if (fid) {
        setBatchCurrent(fid);
        setBatchQueue(prev => prev.map(q => q.flowId === fid
          ? { ...q, status: q.status === 'ok' || q.status === 'err' || q.status === 'skipped' ? q.status : 'running', message: String(ev.message ?? q.message) }
          : q));
      }
      if (Number(ev.done ?? 0) >= Number(ev.total ?? 0)) {
        setBusy(null);
        clearRunning();
        setRuntime(prev => ({ ...prev, batchRunning: false, running: [] }));
        setBatchQueue(prev => prev.map(q => q.status === 'pending' ? { ...q, message: '批量已结束，未执行' } : q));
        push(`批量迁移结束（${ev.done}/${ev.total}），可逐条查看结果`);
        refreshFlows();
      }
      return;
    }

    const fid = Number(ev.flowId ?? 0);
    if (!fid) return;

    if (ev.event === 'stage') {
      patchLive(fid, { stage: ev.stage ?? null, message: ev.message });
      setBatchQueue(prev => prev.map(q => q.flowId === fid && (q.status === 'pending' || q.status === 'running')
        ? { ...q, status: 'running', message: `${ev.stage ? (STAGE_LABEL[ev.stage] ?? ev.stage) : ''}：${ev.message ?? ''}` }
        : q));
      if (fid === flowIdRef.current) {
        const mid = Number(ev.migrationId ?? detailRef.current?.id ?? 0);
        if (mid) loadLogs(mid);
      }
      return;
    }

    if (ev.event === 'flow') {
      const status = String(ev.status ?? '');
      patchLive(fid, { status, message: ev.message, error: ev.error ?? null });
      setBatchQueue(prev => prev.map(q => q.flowId === fid
        ? {
          ...q,
          status: status === 'published' ? 'ok' : status === 'failed' ? 'err' : status === 'skipped' ? 'skipped' : 'running',
          message: String(ev.error || ev.message || q.message),
        }
        : q));
      clearRunning([fid]);
      refreshFlows();
      refreshConn();

      if (fid === flowIdRef.current) {
        reloadCurrent();
        const code = currentFlowRef.current?.sourceCode ?? `#${fid}`;
        if (status === 'published') {
          setBusy(null);
          push(`「${code}」已发布到 2.0`, 'ok');
        } else if (status === 'failed') {
          setBusy(null);
          setErrorMsg(String(ev.error ?? '迁移失败'));
          push(`「${code}」迁移失败：${ev.error ?? ''}`, 'err');
        } else if (status === 'skipped') {
          setBusy(null);
          push(`「${code}」之前已发布，本次跳过`, 'warn');
        } else if (status === 'mapped' && lastActionRef.current === 'dryRun') {
          setBusy(null);
          push('试运行完成：未发现问题（2.0 未写入任何内容）', 'ok');
        }
      }
    }
  });

  // ============ 运行状态派生 + 兜底轮询（SSE 断开时也能恢复） ============
  const runningSet = useMemo(() => new Set<number>([...runtime.running, ...localRunning]), [runtime.running, localRunning]);
  const runningKey = [...runningSet].sort((a, b) => a - b).join(',');

  useEffect(() => {
    if (!runningKey) return;
    const timer = setInterval(async () => {
      try {
        const r = await api<RuntimeStatus>('/api/migrate/status');
        setRuntime(r);
        if (!r.batchRunning) setLocalRunning(prev => prev.filter(id => r.running.includes(id)));
      } catch { /* ignore */ }
      refreshFlows();
      const fid = flowIdRef.current;
      if (fid) {
        try {
          const d = await api<MigrationRecord & { mappings: NodeMapping[]; logs: MigrationLog[] }>(`/api/migrate/by-flow/${fid}`);
          setDetail(d);
          if (Array.isArray(d.logs)) setLogs(d.logs);
        } catch { /* ignore */ }
      }
    }, 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningKey]);

  // ============ 操作 ============
  const prepare = () => act('读取与转换', async () => {
    if (!flowId) return;
    lastActionRef.current = 'prepare';
    markRunning([flowId]);
    try {
      const p = await api<PreviewPayload>('/api/migrate/prepare', { method: 'POST', body: { flowId } });
      setPreview(p);
      await refreshFlows();
      push('读取与转换完成：请核对映射表与 2.0 画布');
    } finally {
      clearRunning([flowId]);
    }
    setBusy(null);
  });

  const dryRunAction = () => act('Dry-Run', async () => {
    if (!flowId) return;
    lastActionRef.current = 'dryRun';
    markRunning([flowId]);
    try {
      await api('/api/migrate/run', { method: 'POST', body: { flowIds: [flowId], dryRun: true } });
      push('试运行已开始：完整预演，但不写入 2.0');
    } catch (e) {
      clearRunning([flowId]);
      throw e;
    }
  });

  const runNow = () => act('执行写入发布', async () => {
    if (!flowId) return;
    // 占位子流程/依赖需人工确认后才能正式写入（试运行阶段已标红）
    const pending = preview?.preflight?.checks.filter(c => c.level === 'error' && c.requiresConfirm) ?? [];
    if (pending.length) {
      const list = pending.slice(0, 3).map(c => `· ${c.title}`).join('\n');
      if (!confirm(`检测到 ${pending.length} 个需确认的阻断项：\n${list}\n\n这些 2.0 子流程可能仍是占位空壳，迁移后运行时可能失败。确认继续写入？`)) {
        setBusy(null);
        return;
      }
    }
    lastActionRef.current = 'run';
    markRunning([flowId]);
    try {
      await api('/api/migrate/run', { method: 'POST', body: { flowIds: [flowId] } });
      push('正式迁移已开始：创建依赖、工作流并发布');
    } catch (e) {
      clearRunning([flowId]);
      throw e;
    }
  });

  const forceRun = () => act('重新生成并发布', async () => {
    if (!flowId) return;
    const target = detail?.targetWorkflowId ? `2.0 工作流 #${detail.targetWorkflowId}` : '对应的 2.0 工作流';
    if (!confirm(`将用最新转换规则重新生成 ${target} 并发布新版本（原版本保留在 2.0 历史中）。继续？`)) {
      setBusy(null);
      return;
    }
    lastActionRef.current = 'run';
    markRunning([flowId]);
    try {
      await api('/api/migrate/run', { method: 'POST', body: { flowIds: [flowId], force: true } });
      push('已开始重新生成：覆盖画布并发布新版本');
    } catch (e) {
      clearRunning([flowId]);
      throw e;
    }
  });

  const resumeAction = () => act('断点续跑', async () => {
    if (!flowId) return;
    lastActionRef.current = 'resume';
    markRunning([flowId]);
    try {
      await api('/api/migrate/resume', { method: 'POST', body: { flowId } });
      push('断点续跑已开始：会从上次中断处继续');
    } catch (e) {
      clearRunning([flowId]);
      throw e;
    }
  });

  const runBatch = () => act('批量执行', async () => {
    const ids = batchIds.size ? [...batchIds] : flows.map(f => f.id);
    if (!ids.length) {
      setBusy(null);
      push('没有可执行的流程，请先到「流程清单」导入', 'warn');
      return;
    }
    lastActionRef.current = 'batch';
    setBatchQueue(ids.map(id => ({ flowId: id, status: 'pending', message: '等待执行' })));
    setBatchProgress({ total: ids.length, done: 0, message: '批量任务已提交' });
    setBatchCurrent(null);
    markRunning(ids);
    try {
      await api('/api/migrate/run', { method: 'POST', body: { flowIds: ids, batch: true } });
      push(`已提交 ${ids.length} 条流程的批量迁移`);
    } catch (e) {
      clearRunning(ids);
      setBatchProgress(null);
      setBatchQueue([]);
      throw e;
    }
  });

  // ============ 读源模式 ============
  useEffect(() => {
    const f = flows.find(x => x.id === flowId);
    setSourceMode(f?.sourceMode ?? 'v10');
    setSourceJsonName(f?.sourceJsonName ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, flows]);

  const switchSourceMode = async (mode: 'v10' | 'dsl') => {
    if (!flowId) return;
    await act('切换读源模式', async () => {
      await api(`/api/flows/${flowId}/source-mode`, { method: 'PUT', body: { mode } });
      setSourceMode(mode);
      if (mode === 'v10') setSourceJsonName(null);
      await refreshFlows();
      push(mode === 'dsl' ? '已切换为 DSL 模式：请上传 1.0 导出的 flowData JSON' : '已切换为原有模式：将通过 1.0 API 读取源流程');
      setBusy(null);
    });
  };

  const onSourceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !flowId) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api<{ parsedSummary: { nodeCount: number; edgeCount: number } }>(`/api/flows/${flowId}/source-json`, { method: 'POST', form: fd });
      setSourceMode('dsl');
      setSourceJsonName(file.name);
      await refreshFlows();
      push(`DSL 源已上传：${r.parsedSummary.nodeCount} 节点 / ${r.parsedSummary.edgeCount} 边，可点击「读取并转换」`);
    } catch (err: any) {
      push(err.message, 'err');
    } finally {
      setUploading(false);
    }
  };

  const dslReady = sourceMode !== 'dsl' || !!sourceJsonName;

  // ============ 阶段状态 ============
  const stageStates = useMemo(() => {
    const states: Record<string, { status: 'done' | 'running' | 'error' | 'pending'; durationMs: number | null }> = {};
    for (const s of STAGE_ORDER) states[s] = { status: 'pending', durationMs: null };
    const byStage = new Map<string, MigrationLog[]>();
    for (const l of logs) {
      if (!byStage.has(l.stage)) byStage.set(l.stage, []);
      byStage.get(l.stage)!.push(l);
    }
    for (const [stage, ls] of byStage) {
      if (!states[stage]) continue;
      const hasErr = ls.some(l => l.level === 'error');
      const hasSuccess = ls.some(l => l.level === 'success');
      const dur = Math.max(...ls.map(l => l.durationMs ?? 0), 0);
      states[stage] = { status: hasErr ? 'error' : hasSuccess ? 'done' : 'running', durationMs: dur || null };
    }
    const last = logs[logs.length - 1];
    if (last && states[last.stage] && states[last.stage].status !== 'done' && states[last.stage].status !== 'error') {
      states[last.stage] = { ...states[last.stage], status: 'running' };
    }
    if (detail?.status === 'published') {
      for (const s of STAGE_ORDER) if (states[s].status !== 'error') states[s].status = 'done';
    }
    return states;
  }, [logs, detail?.status]);

  const stageList = STAGE_ORDER.map(s => ({ stage: s, ...stageStates[s] }));
  const filteredLogs = logs.filter(l =>
    (logFilter.stage === 'all' || l.stage === logFilter.stage) &&
    (logFilter.level === 'all' || l.level === logFilter.level) &&
    (!logFilter.q || (l.message + (l.requestSummary ?? '')).toLowerCase().includes(logFilter.q.toLowerCase()))
  );

  // ============ 工作流状态 / 步骤 / 下一步 ============
  const flowState = (f: FlowRow) => {
    const l = live[f.id];
    const running = runningSet.has(f.id);
    // 已发布的流程被批量/重复执行时会收到 skipped 事件：界面仍显示「已发布」，避免误以为状态回退
    const liveStatus = l?.status === 'skipped' && f.migration?.status === 'published' ? 'published' : l?.status;
    const status = running ? 'running' : (liveStatus ?? f.migration?.status ?? 'not_started');
    const stage = running ? (l?.stage ?? f.migration?.stage ?? null) : (f.migration?.stage ?? l?.stage ?? null);
    // 只在真正失败时展示错误：历史上重试成功后的旧错误不再挂在「映射完成 / 已发布」旁边
    const error = status === 'failed' ? (l?.error ?? f.migration?.error ?? null) : null;
    const meta = FLOW_STATUS[status] ?? FLOW_STATUS.not_started;
    let pct = 0;
    if (status === 'published') pct = 100;
    else if (status === 'mapped') pct = 45;
    else if (status === 'failed') pct = stage ? stagePct(stage) : 100;
    else if (status !== 'not_started') pct = stagePct(stage);
    return { status, stage, error, pct, label: meta.label, cls: meta.cls };
  };

  const curRunning = currentFlow ? runningSet.has(currentFlow.id) : false;
  const s1: StepState = !flowId ? 'pending'
    : preview ? 'done'
      : busy === '读取与转换' ? 'running'
        : errorMsg ? 'error'
          : 'current';
  const s2: StepState = detail?.lastDryRun ? 'done'
    : busy === 'Dry-Run' ? 'running'
      : detail?.status === 'failed' && !detail.lastDryRun ? 'error'
        : preview ? 'current' : 'pending';
  const s3: StepState = detail?.status === 'published' ? 'done'
    : curRunning || busy === '执行写入发布' || busy === '断点续跑' ? 'running'
      : detail?.status === 'failed' ? 'error'
        : preview && detail?.lastDryRun ? 'current' : 'pending';

  let now: { kind: 'info' | 'ok' | 'warn' | 'err'; text: string; action?: { label: string; run: () => void } };
  if (!flows.length) {
    now = { kind: 'info', text: '还没有任何流程。先到「流程清单」导入或新增，再回来迁移。', action: { label: '去流程清单', run: () => { location.hash = '#/flows'; } } };
  } else if (!flowId) {
    now = { kind: 'info', text: '先在上方「选择工作流」里点选一条流程。' };
  } else if (curRunning) {
    now = { kind: 'warn', text: `「${currentFlow?.sourceCode}」正在执行：阶段与日志会自动刷新。可以切到其他工作流查看，执行不会中断。` };
  } else if (sourceMode === 'dsl' && !sourceJsonName) {
    now = { kind: 'info', text: '当前是 DSL 读源模式，请先在下方「读源方式」处上传 1.0 导出的 JSON 文件。' };
  } else if (!preview) {
    now = { kind: 'info', text: '第 1 步：点击「读取并转换」，分析源流程并生成映射表与画布（只读，不改 2.0）。', action: { label: '读取并转换', run: prepare } };
  } else if (detail?.status === 'published') {
    now = { kind: 'ok', text: '已完成：该工作流已发布到 2.0。建议到「对比测试」用同一输入验证新旧结果是否一致。', action: { label: '去对比测试', run: () => { location.hash = '#/compare'; } } };
  } else if (detail?.status === 'failed') {
    now = { kind: 'err', text: `上次执行中断：${detail.error ?? '未知原因'}。修复后可用「断点续跑」从失败处继续，已创建的依赖不会重复创建。`, action: { label: '断点续跑', run: resumeAction } };
  } else if (!detail?.lastDryRun) {
    now = { kind: 'info', text: '第 2 步：建议先「试运行」，完整预演一遍但不在 2.0 创建任何资源。', action: { label: '试运行（不写入）', run: dryRunAction } };
  } else {
    now = { kind: 'warn', text: '第 3 步：确认映射无误后点击「正式迁移并发布」，完成后会自动读回校验。', action: { label: '正式迁移并发布', run: runNow } };
  }

  const batchBusy = busy === '批量执行' || runtime.batchRunning;
  const batchProgressView = batchProgress ?? (runtime.batchRunning ? { total: 0, done: 0, message: '服务端有批量任务在执行（页面刷新后以服务端状态为准）' } : null);

  return (
    <div className="page">
      <PageHeader
        title="迁移执行"
        desc="一条工作流按三步完成：读取并转换 → 试运行 → 正式迁移并发布。本页常驻：去「系统配置」处理登录后再回来，已读取的映射、日志与进度不会丢失。"
      >
        <button className="btn btn-outline btn-sm" onClick={() => openConn()}>检查连接与登录</button>
        <button className="btn btn-ghost btn-sm" onClick={() => (location.hash = '#/settings')}>去系统配置</button>
      </PageHeader>

      {/* 连接状态：1.0/2.0 是否已登录一眼可见，登录异常就地处理 */}
      <div className="conn-strip">
        {conn ? (
          <>
            <button className={`conn-pill ${conn.v10.loggedIn ? 'conn-ok' : conn.v10.configured ? 'conn-wait' : 'conn-bad'}`} onClick={() => openConn()} title={conn.v10.address || '未填写地址'}>
              <span className={`conn-dot ${conn.v10.loggedIn ? 'dot-ok' : conn.v10.configured ? 'dot-warn' : 'dot-idle'}`} />
              <span className="conn-pill-main">{conn.v10.label}</span>
              <span className="conn-state">{conn.v10.configured ? (conn.v10.loggedIn ? '已登录' : '待登录') : '未配置'}</span>
            </button>
            <button className={`conn-pill ${conn.v20.loggedIn ? 'conn-ok' : conn.v20.configured ? 'conn-wait' : 'conn-bad'}`} onClick={() => openConn()} title={conn.v20.address || '未填写地址'}>
              <span className={`conn-dot ${conn.v20.loggedIn ? 'dot-ok' : conn.v20.configured ? 'dot-warn' : 'dot-idle'}`} />
              <span className="conn-pill-main">{conn.v20.label}</span>
              <span className="conn-state">{conn.v20.configured ? (conn.v20.loggedIn ? '已登录' : '待登录') : '未配置'}</span>
            </button>
            {conn.envLabel && <span className="conn-env">环境：{conn.envLabel}</span>}
          </>
        ) : (
          <span className="conn-env">暂时读不到连接状态，可点右侧检查。</span>
        )}
        <span className="conn-spacer" />
        {runningSet.size > 0 && (
          <span className="conn-running">
            <span className="live-dot" />
            {runningSet.size} 条工作流正在执行（切换页面不会中断）
          </span>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => openConn()}>检查 / 重新登录</button>
      </div>

      {/* ① 选择工作流：卡片式列表，每条都带状态、目标、进度与失败原因 */}
      <div className="card flow-picker">
        <div className="picker-head">
          <h3>① 选择工作流 <InfoTip text="每条卡片是一条待迁移的 1.0 工作流。卡片上直接显示迁移状态、2.0 目标、版本与失败原因；执行中可以同时查看其他工作流。" /></h3>
          <span className="hint" style={{ marginBottom: 0 }}>点卡片切换；同一时间可以有多条在执行，互不影响。</span>
          <button className="btn btn-ghost btn-sm" onClick={() => (location.hash = '#/flows')}>管理流程清单</button>
        </div>

        {!flows.length ? (
          <EmptyState icon="📋" title="还没有要迁移的流程" desc="先到「流程清单」用 Excel 导入或手工新增 1.0 工作流，再回来这里迁移。">
            <button className="btn" onClick={() => (location.hash = '#/flows')}>去流程清单</button>
          </EmptyState>
        ) : (
          <div className="flow-rail">
            {flows.map(f => {
              const st = flowState(f);
              return (
                <button
                  key={f.id}
                  type="button"
                  className={`flow-rail-item ${f.id === flowId ? 'active' : ''} ${st.status === 'running' ? 'is-running' : ''} ${st.status === 'failed' ? 'is-failed' : ''}`}
                  style={flowStyle(f.id)}
                  onClick={() => selectFlow(f.id)}
                  title={`${f.sourceCode}（${f.sourceName || f.sourceId}）`}
                >
                  <span className="rail-top">
                    <span className="flow-dot" />
                    <b className="rail-code">{f.sourceCode}</b>
                    <span className={`tag ${st.cls}`}>{st.label}</span>
                  </span>
                  <span className="rail-name">{f.sourceName || f.sourceId}</span>
                  <span className="rail-meta">
                    {`目标 ${f.targetCode || f.sourceCode}`}
                    {f.migration?.targetWorkflowId ? ` · 2.0 #${f.migration.targetWorkflowId}` : ''}
                    {f.migration?.versionNumber != null ? ` · v${f.migration.versionNumber}` : ''}
                    {f.sourceMode === 'dsl' ? ' · DSL' : ''}
                  </span>
                  {st.stage && <span className="rail-stage">{st.status === 'running' ? '正在：' : ''}{STAGE_LABEL[st.stage] ?? st.stage}</span>}
                  <span className="rail-bar"><i style={{ width: `${st.pct}%` }} /></span>
                  {st.error && <span className="rail-err" title={st.error}>{st.error}</span>}
                </button>
              );
            })}
          </div>
        )}

        <div className="flow-context">
          <FlowIdentityBar flow={currentFlow} detail={preview?.migration ?? detail} />
          <div className="flow-controls">
            <div className="field inline-field grow">
              <label>当前工作流 <InfoTip text="映射预览表、2.0 画布、阶段日志都只显示这一条工作流的信息。" /></label>
              <select value={flowId ?? ''} onChange={e => selectFlow(Number(e.target.value))} disabled={!flows.length}>
                <option value="" disabled>— 请选择工作流 —</option>
                {flows.map(f => (
                  <option key={f.id} value={f.id}>
                    {f.sourceCode}（{f.sourceName || f.sourceId}）{f.sourceMode === 'dsl' ? ' · DSL' : ''}
                    {runningSet.has(f.id) ? ' · 执行中' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="field inline-field">
              <label>读源方式 <InfoTip text={GLOSSARY_MAP['读源模式']} /></label>
              <select value={sourceMode} onChange={e => switchSourceMode(e.target.value as 'v10' | 'dsl')} disabled={!flowId || !!busy}>
                <option value="v10">原有模式（从 1.0 读取）</option>
                <option value="dsl">DSL 模式（上传 JSON）</option>
              </select>
            </div>
            {sourceMode === 'dsl' && (
              <div className="field inline-field">
                <label>1.0 导出文件 <InfoTip text={GLOSSARY_MAP['DSL 模式']} /></label>
                <div className="upload-inline">
                  <label className={`btn btn-outline file-btn ${!flowId || busy || uploading ? 'disabled' : ''}`}>
                    {uploading ? <Spinner /> : sourceJsonName ? '重新上传 JSON' : '选择 JSON 文件'}
                    <input type="file" accept=".json,application/json" onChange={onSourceFile} disabled={!!busy || uploading} />
                  </label>
                  {sourceJsonName && <span className="hint-inline mono small" title={sourceJsonName}>{sourceJsonName}</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ② 三步操作看板 */}
      <div className="card action-board" style={currentFlow ? flowStyle(currentFlow.id) : undefined}>
        <div className="board-head">
          <h3>② 执行操作 <InfoTip text="三步可以按顺序来，也可以重复执行；已创建过的依赖与工作流会自动复用，不会重复写入。" /></h3>
          {currentFlow && (
            <span className="flow-chip" style={flowStyle(currentFlow.id)}>
              <span className="flow-dot" />
              {currentFlow.sourceCode}
            </span>
          )}
          <span className="conn-spacer" />
          {curRunning && <span className="running-note"><span className="live-dot" />执行中，阶段与日志实时更新</span>}
        </div>

        <div className="action-steps">
          <ActionStep
            no={1}
            title="读取并转换"
            desc="分析 1.0 源流程，生成映射表与 2.0 画布。只读，不改动 2.0。"
            state={s1}
            onRun={prepare}
            runLabel="读取并转换"
            running={busy === '读取与转换'}
            disabled={!flowId || !!busy || !dslReady}
            hint={sourceMode === 'dsl' && !sourceJsonName ? 'DSL 模式：请先在上方上传 1.0 导出的 JSON' : undefined}
          />
          <ActionStep
            no={2}
            title="试运行（不写入）"
            desc="完整预演一遍，检查依赖与字段是否齐全；不会在 2.0 创建任何东西。"
            state={s2}
            onRun={dryRunAction}
            runLabel="试运行（不写入）"
            running={busy === 'Dry-Run'}
            disabled={!preview || !!busy || curRunning || detail?.status === 'published'}
          />
          <ActionStep
            no={3}
            title="正式迁移并发布"
            desc="真正创建依赖、工作流并发布，完成后自动读回校验节点与连线。"
            state={s3}
            onRun={runNow}
            runLabel="正式迁移并发布"
            running={busy === '执行写入发布'}
            disabled={!preview || !!busy || curRunning || detail?.status === 'published'}
            extra={
              flowId && detail?.status === 'published' ? (
                <button className="btn-link step-extra-btn" onClick={forceRun} disabled={!!busy || curRunning} title="按最新转换规则重新生成画布并发布新版本；原版本保留，不会删除 2.0 工作流">
                  重新生成并发布（覆盖已发布画布）
                </button>
              ) : flowId && (detail?.status === 'failed' || detail?.status === 'written') ? (
                <button className="btn-link step-extra-btn" onClick={resumeAction} disabled={!!busy || curRunning} title="从中断/失败的步骤继续，不会重复创建已有依赖">
                  断点续跑（从中断处继续）
                </button>
              ) : undefined
            }
          />
        </div>

        {errorMsg && (
          <div className="alert alert-err error-banner">
            <span className="error-banner-text">{errorMsg}</span>
            <CopyDiagButton text={buildDiagnostics(currentFlow, detail, logs, errorMsg)} onDone={push} />
            {AUTH_ERROR.test(errorMsg) && <button className="btn btn-sm" onClick={() => openConn(errorMsg)}>就地检查登录</button>}
            <button className="btn-link" onClick={() => setErrorMsg(null)}>关闭</button>
          </div>
        )}

        <div className={`now-bar now-${now.kind}`}>
          <span className="now-label">下一步</span>
          <span className="now-text">{now.text}</span>
          {now.action && (
            <button className="btn btn-sm" onClick={now.action.run} disabled={!!busy && now.action.label !== '去流程清单' && now.action.label !== '去对比测试'}>
              {now.action.label}
            </button>
          )}
        </div>
      </div>

      {/* 批量迁移：逐条队列状态，点击任意一条即可切换查看 */}
      <div className="card batch-card">
        <div className="batch-head">
          <h3>批量迁移 <InfoTip text="适合一次迁移多条流程：先统一读取全部源流程、统一准备依赖（相同接口只建一份），再逐条写入发布。任一条失败不影响其他流程。" /></h3>
          <span className="hint" style={{ marginBottom: 0 }}>勾选要迁移的流程；不勾选则默认全部。</span>
          <span className="conn-spacer" />
          <button className="btn-link" onClick={() => setBatchIds(new Set(flows.map(f => f.id)))}>全选</button>
          <button className="btn-link" onClick={() => setBatchIds(new Set())}>清空</button>
          <button className="btn btn-outline" onClick={runBatch} disabled={batchBusy || !flows.length}>
            {batchBusy ? <Spinner /> : `批量执行（${batchIds.size || flows.length} 条）`}
          </button>
        </div>

        {batchProgressView && (
          <div className="batch-progress">
            <div className="bar"><div style={{ width: `${batchProgressView.total ? (batchProgressView.done / batchProgressView.total) * 100 : 0}%` }} /></div>
            <span>{batchProgressView.message}（{batchProgressView.done}/{batchProgressView.total || '?'}）</span>
          </div>
        )}

        {batchQueue.length > 0 && (
          <div className="batch-queue">
            <div className="batch-queue-head">本批次逐条状态（点击可切换查看该工作流的映射与日志）</div>
            {batchQueue.map(q => {
              const f = flows.find(x => x.id === q.flowId);
              const label = { pending: '等待', running: '执行中', ok: '成功', err: '失败', skipped: '跳过' }[q.status];
              return (
                <button
                  key={q.flowId}
                  type="button"
                  className={`batch-queue-row q-${q.status} ${q.flowId === flowId ? 'active' : ''} ${q.flowId === batchCurrent ? 'current' : ''}`}
                  style={flowStyle(q.flowId)}
                  onClick={() => selectFlow(q.flowId)}
                >
                  <span className="flow-dot" />
                  <b>{f?.sourceCode ?? `#${q.flowId}`}</b>
                  <span className="q-status">{label}</span>
                  <span className="q-msg" title={q.message}>{q.message}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="batch-selects">
          {flows.slice(0, 40).map(f => {
            const st = flowState(f);
            return (
              <label key={f.id} className={`chip ${batchIds.has(f.id) ? 'chip-checked' : ''} ${st.status === 'running' ? 'chip-running' : ''}`}>
                <input
                  type="checkbox"
                  checked={batchIds.has(f.id)}
                  onChange={e => {
                    const next = new Set(batchIds);
                    if (e.target.checked) next.add(f.id); else next.delete(f.id);
                    setBatchIds(next);
                  }}
                />
                <span className="flow-dot" style={{ background: `hsl(${flowHue(f.id)} 70% 48%)` }} />
                {f.sourceCode}
                <span className={`tag ${st.cls} chip-status`}>{st.label}</span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="grid-migrate">
        {/* 概览：明确属于哪条工作流 */}
        <div className="card flow-card" style={currentFlow ? flowStyle(currentFlow.id) : undefined}>
          <div className="card-head">
            <h3>流程概览 {detail && <StatusTag status={detail.status} />}</h3>
            {currentFlow && <span className="flow-chip" style={flowStyle(currentFlow.id)}><span className="flow-dot" />{currentFlow.sourceCode}</span>}
          </div>
          {currentFlow ? <FlowIdentityBar flow={currentFlow} detail={preview?.migration ?? detail} compact /> : <div className="muted">先选择一条工作流。</div>}

          {detail?.status === 'failed' && (
            <div className="alert alert-err small">
              <b>失败原因：</b>{detail.error ?? '未知'}
              {detail.stage && <span className="muted">（中断阶段：{STAGE_LABEL[detail.stage] ?? detail.stage}）</span>}
              <div style={{ marginTop: 6 }}>
                <CopyDiagButton text={buildDiagnostics(currentFlow, detail, logs, detail.error ?? '未知')} onDone={push} />
              </div>
            </div>
          )}
          {!preview && !detail && <div className="muted">还没有开始。点击上方「读取并转换」。</div>}
          {detail && (
            <dl className="kv">
              <dt>迁移记录</dt><dd>#{detail.id} ｜ {fmtTime(detail.updatedAt)}</dd>
              <dt>试运行</dt><dd className={detail.lastDryRun ? 'ok-text' : 'warn-text'}>{detail.lastDryRun ? '已通过（未写入 2.0）' : '尚未试运行'}</dd>
              <dt>当前阶段</dt><dd>{detail.stage ? `${STAGE_LABEL[detail.stage] ?? detail.stage}${detail.status === 'published' ? '（已完成）' : ''}` : '—'}</dd>
              <dt>目标编码</dt><dd className="mono">{detail.targetCodeFinal ?? currentFlow?.targetCode ?? currentFlow?.sourceCode ?? '—'}{detail.codeSuffixed ? ' （冲突自动加后缀）' : ''}</dd>
              <dt>2.0 工作流 id</dt><dd className="mono">{detail.targetWorkflowId ?? '—'}</dd>
              <dt>发布版本</dt><dd>{detail.versionNumber ?? '—'} {detail.versionId && <span className="mono small">{detail.versionId}</span>}</dd>
            </dl>
          )}
          {preview?.parsedSummary && (
            <>
              <h4>源流程解析（1.0）</h4>
              <dl className="kv">
                <dt>节点 / 边</dt><dd>{preview.parsedSummary.nodeCount} / {preview.parsedSummary.edgeCount}</dd>
                <dt>类型分布</dt><dd className="mono small">{Object.entries(preview.parsedSummary.typeDist).map(([k, v]) => `${k}×${v}`).join('，')}</dd>
                <dt>API 引用</dt><dd className="small">{preview.parsedSummary.apis.join('、') || '—'}</dd>
                <dt>大模型</dt><dd className="small">{preview.parsedSummary.llms.join('、') || '—'}</dd>
                <dt>子流程</dt><dd className="small">{preview.parsedSummary.subflows.join('、') || '—'}</dd>
                {preview.parsedSummary.unknownTypes.length > 0 && <><dt>无法识别类型</dt><dd className="warn-text">{preview.parsedSummary.unknownTypes.join('、')}</dd></>}
              </dl>
              {preview.apiMappingSummary && (
                <>
                  <h4>API / 大模型依赖匹配 <InfoTip text={GLOSSARY_MAP['已匹配 / 需补全 / 失败']} /></h4>
                  <div className="api-stats">
                    <span className="tag tag-ok" title={GLOSSARY_MAP['已匹配 / 需补全 / 失败']}>已匹配 {preview.apiMappingSummary.mapped}</span>
                    <span className="tag tag-warn" title="可迁移，但部分字段缺失，需人工补全">需补全 {preview.apiMappingSummary.degraded}</span>
                    <span className="tag tag-err" title="缺少关键信息，迁移会失败">失败 {preview.apiMappingSummary.failed}</span>
                  </div>
                </>
              )}
            </>
          )}
          {detail?.verifySummary && (() => {
            try {
              const v = JSON.parse(detail.verifySummary);
              return (
                <>
                  <h4>读回校验</h4>
                  <dl className="kv">
                    <dt>节点/边（目标 vs 源）</dt><dd>{v.target.nodeCount}/{v.source.nodeCount} ｜ {v.target.edgeCount}/{v.source.edgeCount}</dd>
                    <dt>残留旧变量</dt><dd className={v.residual.length ? 'err-text' : 'ok-text'}>{v.residual.length} 处</dd>
                    <dt>空 apiId/依赖引用</dt><dd className={v.nullApiIds.length ? 'err-text' : 'ok-text'}>{v.nullApiIds.length} 处</dd>
                  </dl>
                  <button className="btn-link" onClick={() => setView(view === 'verify' ? null : 'verify')}>{view === 'verify' ? '收起' : '查看校验详情'}</button>
                  {view === 'verify' && <JsonView value={v} maxHeight={300} />}
                </>
              );
            } catch { return null; }
          })()}
          {preview?.warnings && preview.warnings.length > 0 && (
            <>
              <h4>转换告警（{preview.warnings.length}）</h4>
              <ul className="warn-list">{preview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </>
          )}
        </div>

        {/* 阶段 + 日志：明确只显示当前工作流 */}
        <div className="card flow-card" style={currentFlow ? flowStyle(currentFlow.id) : undefined}>
          <div className="card-head">
            <h3>阶段与日志 {detail ? <span className="muted small">迁移 #{detail.id}</span> : <span className="muted small">未开始</span>}</h3>
            {currentFlow && <span className="flow-chip" style={flowStyle(currentFlow.id)}><span className="flow-dot" />{currentFlow.sourceCode}</span>}
          </div>
          <div className="hint">
            这里<strong>只显示当前工作流</strong>的阶段与日志；点击某个阶段可只看该阶段的日志。批量执行时，点上方队列里的任意一条即可切换查看。
          </div>
          <StageTimeline stages={stageList} selected={selectedStage ?? undefined} onSelect={s => setSelectedStage(selectedStage === s ? null : s)} />
          <div className="log-toolbar">
            <select value={logFilter.stage} onChange={e => setLogFilter({ ...logFilter, stage: e.target.value })}>
              <option value="all">全部阶段</option>
              {STAGE_ORDER.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
            </select>
            <select value={logFilter.level} onChange={e => setLogFilter({ ...logFilter, level: e.target.value })}>
              <option value="all">全部级别</option>
              {['info', 'success', 'warn', 'error'].map(l => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
            </select>
            <input placeholder="搜索日志关键词，如接口名、错误信息" value={logFilter.q} onChange={e => setLogFilter({ ...logFilter, q: e.target.value })} />
            <span className="muted small">共 {filteredLogs.length} 条</span>
            {curRunning && <span className="running-note small"><span className="live-dot" />实时刷新</span>}
          </div>
          <div className="log-list">
            {filteredLogs.length === 0 && <div className="muted center small">暂无日志{logs.length ? '（当前筛选无匹配）' : '，执行后展示'}</div>}
            {filteredLogs.map(l => <LogRow key={l.id} l={l} />)}
          </div>
        </div>
      </div>

      {/* 迁移前检查：占位子流程 / 依赖缺口 / 丢弃参数 / 未回填依赖 */}
      {preview?.preflight && <PreflightPanel pf={preview.preflight} flowCode={currentFlow?.sourceCode ?? `#${preview.migration.flowId}`} />}

      {/* 映射预览：始终带工作流身份 */}
      {preview && (
        <MappingPreview key={preview.migration.id} preview={preview} flowId={flowId} toast={push} />
      )}

      {/* 边对照审计：源边 ↔ 目标边，发布前确认分支语义 */}
      {preview?.edgeAudit && <EdgeAuditPanel audit={preview.edgeAudit} flowCode={currentFlow?.sourceCode ?? `#${preview.migration.flowId}`} toast={push} />}

      {/* 2.0 画布：节点清单 + 身份条 */}
      {preview?.dsl && <DslCanvasCard key={`dsl-${preview.migration.id}`} preview={preview} />}

      {connOpen && (
        <ConnectionModal
          conn={conn}
          hint={connHint}
          toast={push}
          onClose={() => setConnOpen(false)}
          onRefresh={async () => { await refreshConn(); }}
        />
      )}

      {toast}
    </div>
  );
}

// ============ 工作流身份条：所有预览区共用 ============
function FlowIdentityBar(props: { flow: FlowBrief | FlowRow | null; detail?: MigrationRecord | null; compact?: boolean }) {
  const f = props.flow;
  if (!f) return <div className="identity-bar identity-empty">还没有选择工作流：请在上方卡片中选择一条，映射表与画布会显示它的信息。</div>;
  return (
    <div className={`identity-bar ${props.compact ? 'identity-compact' : ''}`} style={flowStyle(f.id)}>
      <div className="identity-main">
        <span className="flow-dot" />
        <span className="identity-label">当前工作流</span>
        <b className="identity-code">{f.sourceCode}</b>
        <span className="identity-name">{f.sourceName || '（无名称）'}</span>
        <span className="identity-src mono">1.0 id {f.sourceId}</span>
        {f.sourceMode === 'dsl' && <span className="tag tag-info">DSL 读源</span>}
      </div>
      <div className="identity-target">
        <span className="identity-arrow">→</span>
        <span>目标编码 <b className="mono">{props.detail?.targetCodeFinal ?? (f.targetCode || f.sourceCode)}</b></span>
        {(f.targetName || f.sourceName) && <span className="muted small">{f.targetName || f.sourceName}</span>}
        {props.detail?.targetWorkflowId && <span className="tag tag-ok">2.0 工作流 #{props.detail.targetWorkflowId}</span>}
        {props.detail?.versionNumber != null && <span className="tag tag-muted">发布版本 v{props.detail.versionNumber}</span>}
      </div>
    </div>
  );
}

// ============ 步骤状态标签 ============
function StepStateTag({ state }: { state: StepState }) {
  const map: Record<StepState, { cls: string; label: string }> = {
    done: { cls: 'tag-ok', label: '已完成' },
    running: { cls: 'tag-warn', label: '进行中' },
    error: { cls: 'tag-err', label: '有问题' },
    current: { cls: 'tag-info', label: '待执行' },
    pending: { cls: 'tag-muted', label: '未就绪' },
  };
  const m = map[state];
  return <span className={`tag ${m.cls}`}>{m.label}</span>;
}

function ActionStep(props: {
  no: number;
  title: string;
  desc: string;
  state: StepState;
  onRun?: () => void;
  runLabel?: string;
  running?: boolean;
  disabled?: boolean;
  hint?: string;
  extra?: React.ReactNode;
}) {
  return (
    <div className={`action-step step-${props.state}`}>
      <div className="step-index">{props.state === 'done' ? '✓' : props.no}</div>
      <div className="step-body">
        <div className="step-title">{props.title}<StepStateTag state={props.state} /></div>
        <div className="step-desc">{props.desc}</div>
        {props.hint && <div className="step-hint">{props.hint}</div>}
        {props.extra}
      </div>
      {props.onRun && (
        <button className="btn btn-sm step-run" onClick={props.onRun} disabled={props.disabled}>
          {props.running ? <Spinner /> : props.runLabel ?? '执行'}
        </button>
      )}
    </div>
  );
}

// ============ 连接检查 / 就地登录 ============
function ConnectionModal(props: {
  conn: ConnectionStatus | null;
  hint: string;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
  onClose: () => void;
  onRefresh: () => Promise<void> | void;
}) {
  const [captcha, setCaptcha] = useState<V10Captcha | null>(null);
  const [code, setCode] = useState('');
  const [capLoading, setCapLoading] = useState(false);
  const [capError, setCapError] = useState<string | null>(null);
  const [capAt, setCapAt] = useState<number | null>(null);
  const [capZoom, setCapZoom] = useState(false);
  const [testing, setTesting] = useState<'v10' | 'v20' | null>(null);
  const [result, setResult] = useState<{ v10?: ConnTestResult | null; v20?: ConnTestResult | null }>({});

  const loadCaptcha = async (keepInput = false) => {
    setCapLoading(true);
    setCapError(null);
    try {
      const c = await api<V10Captcha>('/api/test/captcha');
      setCaptcha(c);
      setCapAt(Date.now());
      if (!keepInput) setCode('');
    } catch (e: any) {
      setCapError(e?.message ?? String(e));
    } finally {
      setCapLoading(false);
    }
  };

  useEffect(() => {
    loadCaptcha();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const testV10 = async () => {
    if (!code.trim()) { props.toast('请先输入 1.0 验证码', 'warn'); return; }
    setTesting('v10');
    setResult(prev => ({ ...prev, v10: null }));
    try {
      const r = await api<ConnTestResult>('/api/test/connect', { method: 'POST', body: { system: 'v10', captcha: code.trim() } });
      setResult(prev => ({ ...prev, v10: r }));
      if (r.ok) props.toast('1.0 登录成功，迁移时可直接读取源流程', 'ok');
      else await loadCaptcha(true);
      await props.onRefresh();
    } catch (e: any) {
      setResult(prev => ({ ...prev, v10: { ok: false, summary: '登录失败', error: e?.message ?? String(e) } }));
      await loadCaptcha(true);
    } finally {
      setTesting(null);
    }
  };

  const testV20 = async () => {
    setTesting('v20');
    setResult(prev => ({ ...prev, v20: null }));
    try {
      const r = await api<ConnTestResult>('/api/test/connect', { method: 'POST', body: { system: 'v20' } });
      setResult(prev => ({ ...prev, v20: r }));
      if (r.ok) props.toast('2.0 登录成功，可以开始写入发布', 'ok');
      await props.onRefresh();
    } catch (e: any) {
      setResult(prev => ({ ...prev, v20: { ok: false, summary: '登录失败', error: e?.message ?? String(e) } }));
    } finally {
      setTesting(null);
    }
  };

  const renderResult = (r: ConnTestResult | null | undefined) => {
    if (!r) return null;
    return (
      <div className={`alert ${r.ok ? 'alert-ok' : 'alert-err'} small`}>
        {r.ok ? r.summary : `${r.summary}：${r.error ?? '请检查地址与账号'}`}
      </div>
    );
  };

  return (
    <Modal
      title="连接检查与登录"
      width={580}
      onClose={props.onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={() => { props.onClose(); location.hash = '#/settings'; }}>去系统配置修改地址/账号</button>
        <button className="btn" onClick={props.onClose}>关闭</button>
      </>}
    >
      {props.hint && <div className="alert alert-warn small">刚才的操作需要登录：{props.hint}</div>}
      <div className="hint" style={{ marginBottom: 12 }}>
        登录状态保存在服务进程内，只要不修改地址/账号/密码，在页面之间切换、修改「模型匹配」都不会要求重新登录。
      </div>

      <div className="conn-block">
        <div className="conn-block-head">
          <b>智能体 1.0（源系统）</b>
          {props.conn && <span className={`tag ${props.conn.v10.loggedIn ? 'tag-ok' : props.conn.v10.configured ? 'tag-warn' : 'tag-err'}`}>
            {props.conn.v10.configured ? (props.conn.v10.loggedIn ? '已登录' : '待登录') : '未配置'}
          </span>}
        </div>
        <div className="conn-info">
          <span>地址：<span className="mono">{props.conn?.v10.address || '未填写'}</span></span>
          <span>账号：<span className="mono">{props.conn?.v10.username || '未填写'}</span></span>
        </div>
        <div className="hint small">1.0 登录需要图形验证码（一次有效）。看不清可「放大」，输错/超时点「刷新」；失败会自动换图并保留已输入内容。</div>
        <div className="captcha-row">
          {captcha ? (
            <img
              key={captcha.checkKey}
              className={`captcha-img ${capZoom ? 'captcha-img-zoom' : ''}`}
              src={captcha.image}
              alt="1.0 验证码（点击刷新）"
              title="点击刷新验证码"
              onClick={() => loadCaptcha()}
            />
          ) : (
            <span className="muted small">{capLoading ? '正在获取验证码…' : '验证码未加载'}</span>
          )}
          <input className="captcha-input" placeholder="输入验证码" value={code} onChange={e => setCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') testV10(); }} />
          {captcha && <button className="btn-link" onClick={() => setCapZoom(z => !z)}>{capZoom ? '缩小' : '放大'}</button>}
          <button className="btn-link" onClick={() => loadCaptcha()} disabled={capLoading}>刷新</button>
          <button className="btn btn-sm" onClick={testV10} disabled={testing !== null}>
            {testing === 'v10' ? <Spinner /> : '登录 1.0 并测试'}
          </button>
        </div>
        {capAt && <div className="muted small">已获取 {new Date(capAt).toLocaleTimeString('zh-CN', { hour12: false })} · 一次性有效</div>}
        {captcha?.mock && <div className="muted small">开发仿真模式：验证码为演示占位图，任意输入均可登录；连真实 1.0 时请勿启用 WMC_MOCK。</div>}
        {capError && <div className="alert alert-err small">获取验证码失败：{capError}</div>}
        {renderResult(result.v10)}
      </div>

      <div className="conn-block">
        <div className="conn-block-head">
          <b>智能体 2.0（目标系统）</b>
          {props.conn && <span className={`tag ${props.conn.v20.loggedIn ? 'tag-ok' : props.conn.v20.configured ? 'tag-warn' : 'tag-err'}`}>
            {props.conn.v20.configured ? (props.conn.v20.loggedIn ? '已登录' : '待登录') : '未配置'}
          </span>}
        </div>
        <div className="conn-info">
          <span>地址：<span className="mono">{props.conn?.v20.address || '未填写'}</span></span>
          <span>账号：<span className="mono">{props.conn?.v20.username || '未填写'}</span></span>
        </div>
        <div className="hint small">2.0 登录无需验证码，直接用配置的账号密码登录。</div>
        <div className="conn-actions">
          <button className="btn btn-sm" onClick={testV20} disabled={testing !== null}>
            {testing === 'v20' ? <Spinner /> : '测试连接并登录 2.0'}
          </button>
        </div>
        {renderResult(result.v20)}
      </div>
    </Modal>
  );
}

// ============ 日志行 ============
function LogRow({ l }: { l: MigrationLog }) {
  const cls = { info: 'info', success: 'ok', warn: 'warn', error: 'err' }[l.level] ?? 'info';
  const [open, setOpen] = useState(false);
  return (
    <div className={`log-row log-${cls}`} onClick={() => setOpen(!open)}>
      <span className="log-time mono">{fmtTime(l.createdAt)}</span>
      <span className={`tag tag-${cls}`}>{LEVEL_LABEL[l.level] ?? l.level}</span>
      <span className="log-stage">{STAGE_LABEL[l.stage] ?? l.stage}</span>
      <span className="log-msg">{l.message}</span>
      <span className="log-meta">
        {l.httpStatus != null && <>HTTP {l.httpStatus} </>}
        {l.bizCode != null && <>code {l.bizCode} </>}
        {l.durationMs != null && fmtMs(l.durationMs)}
      </span>
      {open && (l.requestSummary || l.responsePreview) && (
        <div className="log-detail">
          {l.requestSummary && <div className="mono small">{l.requestSummary}</div>}
          {l.responsePreview && <pre className="json-view small">{l.responsePreview}</pre>}
        </div>
      )}
    </div>
  );
}

// ============ 映射预览表（可编辑确认，LLM/API 节点可直接选择复用 2.0 已有配置） ============
function parseLlm(m: NodeMapping): LlmNodeInfo | null {
  if (!m.llm) return null;
  try { return JSON.parse(m.llm); } catch { return null; }
}
function parseApi(m: NodeMapping): ApiNodeInfo | null {
  if (!m.api) return null;
  try { return JSON.parse(m.api); } catch { return null; }
}

function parseSubflow(m: NodeMapping): SubflowNodeInfo | null {
  if (!m.subflow) return null;
  try { return JSON.parse(m.subflow); } catch { return null; }
}

// ============ 迁移前完整性检查面板 ============
// ============ 边对照审计（1.0 源边 ↔ 2.0 目标边） ============
function EdgeAuditPanel(props: { audit: EdgeAudit; flowCode: string; toast: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const a = props.audit;
  const [filter, setFilter] = useState<'all' | 'removed' | 'added' | 'matched'>('all');
  const [open, setOpen] = useState(a.removed > 0 || a.added > 0);
  const rows = a.rows.filter(r => filter === 'all' || r.kind === filter);
  const kindLabel = { matched: '匹配', added: '新增', removed: '移除' };
  const kindCls = { matched: 'ok', added: 'info', removed: 'warn' };

  const copy = async () => {
    const lines = [
      `【边对照审计】${props.flowCode}`,
      `源边 ${a.sourceEdgeCount} 条 → 目标边 ${a.targetEdgeCount} 条；匹配 ${a.matched}，新增 ${a.added}，移除 ${a.removed}`,
      '说明：网关会展开为并行+聚合、数据依赖会补边、不可达历史节点会被剪枝，目标边数量通常与源边不同。',
      '',
      ...a.rows.map(r => `[${kindLabel[r.kind]}] ${r.sourceEdge ?? '—'} ${r.targetEdge ? `→ ${r.targetEdge}` : ''}｜${r.note}`),
    ];
    const okCopy = await copyText(lines.join('\n'));
    props.toast(okCopy ? '边对照已复制' : '复制失败，请手动选择复制', okCopy ? 'ok' : 'err');
  };

  return (
    <div className={`card edge-audit-card ${a.removed ? 'edge-audit-warn' : ''}`}>
      <div className="card-head">
        <h3>边对照审计（1.0 源边 ↔ 2.0 目标边）
          <InfoTip text="发布前用它确认分支语义：哪些源连线原样对应、哪些被网关展开/数据依赖新增、哪些因历史节点被清理。目标边通常多于源边，重点看「移除」项是否符合预期。" />
        </h3>
        <div className="card-actions">
          <button className="btn btn-outline btn-sm" onClick={copy}>复制对照</button>
          <button className="btn btn-outline btn-sm" onClick={() => setOpen(o => !o)}>{open ? '收起' : '展开'}</button>
        </div>
      </div>
      <div className="edge-summary">
        <span className="muted">源边 <b>{a.sourceEdgeCount}</b> → 目标边 <b>{a.targetEdgeCount}</b></span>
        <span className="tag tag-ok">匹配 {a.matched}</span>
        <span className="tag tag-info">新增 {a.added}</span>
        <span className={`tag ${a.removed ? 'tag-warn' : 'tag-muted'}`}>移除 {a.removed}</span>
        <span className="muted small">网关会展开为「并行 + 聚合」、数据依赖会补边、不可达历史节点会被剪枝，因此目标边数量通常与源边不同。</span>
      </div>
      {open && (
        <>
          <div className="edge-filter">
            {(['all', 'removed', 'added', 'matched'] as const).map(k => (
              <button key={k} className={`chip ${filter === k ? 'chip-on' : ''}`} onClick={() => setFilter(k)}>
                {k === 'all' ? `全部 ${a.rows.length}` : `${kindLabel[k]} ${k === 'removed' ? a.removed : k === 'added' ? a.added : a.matched}`}
              </button>
            ))}
            {a.truncated && <span className="muted small">仅展示前 {a.rows.length} 条</span>}
          </div>
          <div className="table-card scroll edge-table">
            <table className="table">
              <thead><tr><th>类型</th><th>1.0 源边</th><th>2.0 目标边</th><th>说明</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.kind}-${i}`} className={r.kind === 'removed' ? 'row-warn' : ''}>
                    <td><span className={`tag tag-${kindCls[r.kind]}`}>{kindLabel[r.kind]}</span></td>
                    <td className="small">{r.sourceEdge ?? <span className="muted">—</span>}</td>
                    <td className="small">{r.targetEdge ?? <span className="muted">—</span>}</td>
                    <td className="small muted">{r.note}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={4} className="muted center">没有该类型的边</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function PreflightPanel(props: { pf: PreflightResult; flowCode: string }) {
  const { pf, flowCode } = props;
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const errors = pf.checks.filter(c => c.level === 'error');
  const warns = pf.checks.filter(c => c.level === 'warn');
  const infos = pf.checks.filter(c => c.level === 'info');

  const copy = async () => {
    const lines = [
      `迁移前检查 ｜ 工作流 ${flowCode} ｜ ${new Date(pf.generatedAt).toLocaleString()}`,
      `结论：${pf.ok ? '未发现阻断项' : `${pf.errorCount} 个阻断项`}，${pf.warnCount} 个提醒项`,
      ...pf.checks.map(c => `[${c.level === 'error' ? '阻断' : c.level === 'warn' ? '提醒' : '信息'}] ${c.title}：${c.detail}`),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 剪贴板不可用时忽略 */ }
  };

  const cls = pf.errorCount ? 'preflight-err' : pf.warnCount ? 'preflight-warn' : 'preflight-ok';
  return (
    <div className={`card preflight-card ${cls}`}>
      <div className="card-head">
        <h3>
          迁移前检查
          <span className={`tag ${pf.errorCount ? 'tag-err' : pf.warnCount ? 'tag-warn' : 'tag-ok'}`} style={{ marginLeft: 8 }}>
            {pf.errorCount ? `${pf.errorCount} 个阻断项` : pf.warnCount ? `${pf.warnCount} 个提醒项` : '通过'}
          </span>
        </h3>
        <div className="card-actions">
          <button className="btn btn-outline btn-sm" onClick={copy}>{copied ? '已复制' : '复制检查结果'}</button>
          <button className="btn-link" onClick={() => setOpen(o => !o)}>{open ? '收起' : '展开'}</button>
        </div>
      </div>
      <div className="hint">
        正式写入 2.0 前先看这里：<b>阻断项</b>通常需要先补全依赖（如占位的子流程）或在映射预览中人工确认；
        <b>提醒项</b>不阻止迁移，但建议核对。本检查不会自动改动 2.0 任何数据。
      </div>
      {open && (
        <>
          {errors.length > 0 && (
            <div className="preflight-group">
              <div className="preflight-group-title err-text">阻断项（{errors.length}）</div>
              {errors.map(c => (
                <div className="preflight-item" key={c.id}>
                  <span className="preflight-badge preflight-badge-err">{c.requiresConfirm ? '需确认' : '阻断'}</span>
                  <div>
                    <b>{c.title}</b>
                    {c.nodeId && <span className="muted small mono"> ｜ 节点 {c.nodeId}</span>}
                    <div className="small">{c.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {warns.length > 0 && (
            <div className="preflight-group">
              <div className="preflight-group-title warn-text">提醒项（{warns.length}）</div>
              {warns.map(c => (
                <div className="preflight-item" key={c.id}>
                  <span className="preflight-badge preflight-badge-warn">提醒</span>
                  <div>
                    <b>{c.title}</b>
                    {c.nodeId && <span className="muted small mono"> ｜ 节点 {c.nodeId}</span>}
                    <div className="small">{c.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {infos.length > 0 && (
            <div className="preflight-group">
              <div className="preflight-group-title muted">信息（{infos.length}）</div>
              {infos.map(c => (
                <div className="preflight-item" key={c.id}>
                  <span className="preflight-badge">信息</span>
                  <div><b>{c.title}</b><div className="small muted">{c.detail}</div></div>
                </div>
              ))}
            </div>
          )}
          {pf.checks.length === 0 && <div className="muted small">未发现问题。</div>}
        </>
      )}
    </div>
  );
}

function MappingPreview(props: { preview: PreviewPayload; flowId: number | null; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const { preview } = props;
  const [editing, setEditing] = useState<NodeMapping | null>(null);
  const [editText, setEditText] = useState('');
  const [dirty, setDirty] = useState<Map<string, any>>(new Map()); // sourceNodeId → data
  const [saving, setSaving] = useState(false);
  const [localMappings, setLocalMappings] = useState(preview.mappings);
  const flowCode = preview.flow?.sourceCode ?? `工作流 #${preview.migration.flowId}`;
  const flowId = preview.flow?.id ?? preview.migration.flowId;

  useEffect(() => { setLocalMappings(preview.mappings); }, [preview.mappings]);

  const openEdit = (m: NodeMapping) => {
    const node = preview.dsl?.nodes.find(n => n.id === m.targetNodeId);
    setEditText(JSON.stringify(dirty.get(m.sourceNodeId) ?? node?.data ?? {}, null, 2));
    setEditing(m);
  };

  const saveEdit = () => {
    if (!editing) return;
    try {
      const data = JSON.parse(editText);
      const prev = dirty.get(editing.sourceNodeId) as any;
      const ctrl = (data as any)?.__llm ?? prev?.__llm;
      const apiCtrl = (data as any)?.__api ?? prev?.__api;
      const merged: any = { ...data };
      if (ctrl) merged.__llm = ctrl;
      if (apiCtrl) merged.__api = apiCtrl;
      setDirty(prevMap => new Map(prevMap).set(editing.sourceNodeId, merged));
      setEditing(null);
    } catch (e: any) {
      props.toast(`JSON 解析失败: ${e.message}`, 'err');
    }
  };

  const confirmAll = async () => {
    if (!props.flowId) return;
    setSaving(true);
    try {
      const edits: Record<string, any> = {};
      for (const [k, v] of dirty) edits[k] = v;
      await api('/api/migrate/confirm', {
        method: 'POST',
        body: { migrationId: preview.migration.id, edits, confirmed: true },
      });
      setLocalMappings(prev => prev.map(m => ({ ...m, confirmed: 1, edits: dirty.has(m.sourceNodeId) ? JSON.stringify(dirty.get(m.sourceNodeId)) : m.edits })));
      props.toast(`「${flowCode}」的映射已全部确认（LLM/API 复用选择与字段编辑一并保存）`);
    } catch (e: any) { props.toast(e.message, 'err'); }
    finally { setSaving(false); }
  };

  const unconfirmed = localMappings.filter(m => m.apiStatus !== 'none' && !m.confirmed).length;
  const hasSubflow = localMappings.some(m => !!m.subflow);

  const llmChoice = (m: NodeMapping): string => {
    const d = dirty.get(m.sourceNodeId) as any;
    const ctrl = d?.__llm;
    if (ctrl?.forceNew) return '__new__';
    if (typeof ctrl?.reuseId === 'string' && ctrl.reuseId) return ctrl.reuseId;
    if (m.edits) {
      try {
        const saved = JSON.parse(m.edits)?.__llm;
        if (saved?.forceNew) return '__new__';
        if (typeof saved?.reuseId === 'string' && saved.reuseId) return saved.reuseId;
      } catch { /* ignore */ }
    }
    const info = parseLlm(m);
    return info?.action === 'reuse' && info.reuseId ? info.reuseId : '__new__';
  };

  const chooseLlm = (m: NodeMapping, value: string) => {
    setDirty(prev => {
      const base = prev.get(m.sourceNodeId) ?? {};
      const { __llm: _old, ...rest } = base as any;
      const next: any = { ...rest };
      if (value === '__new__') next.__llm = { forceNew: true };
      else next.__llm = { reuseId: value };
      return new Map(prev).set(m.sourceNodeId, next);
    });
  };

  const apiChoice = (m: NodeMapping): string => {
    const d = dirty.get(m.sourceNodeId) as any;
    const ctrl = d?.__api;
    if (ctrl?.forceNew) return '__new__';
    if (typeof ctrl?.reuseId === 'string' && ctrl.reuseId) return ctrl.reuseId;
    if (m.edits) {
      try {
        const saved = JSON.parse(m.edits)?.__api;
        if (saved?.forceNew) return '__new__';
        if (typeof saved?.reuseId === 'string' && saved.reuseId) return saved.reuseId;
      } catch { /* ignore */ }
    }
    const info = parseApi(m);
    return info?.action === 'reuse' && info.reuseId ? info.reuseId : '__new__';
  };

  const chooseApi = (m: NodeMapping, value: string) => {
    setDirty(prev => {
      const base = prev.get(m.sourceNodeId) ?? {};
      const { __api: _old, ...rest } = base as any;
      const next: any = { ...rest };
      if (value === '__new__') next.__api = { forceNew: true };
      else next.__api = { reuseId: value };
      return new Map(prev).set(m.sourceNodeId, next);
    });
  };

  return (
    <div className="card flow-card" style={flowStyle(flowId)}>
      <div className="card-head">
        <h3>映射预览表（1.0 节点 → 2.0 目标）</h3>
        <span className="flow-chip" style={flowStyle(flowId)}><span className="flow-dot" />{flowCode}</span>
      </div>
      <FlowIdentityBar flow={preview.flow} detail={preview.migration} compact />
      <div className="scope-note">
        这张表<strong>只属于工作流「{flowCode}」</strong>（1.0 源 id {preview.flow?.sourceId ?? '—'} → 目标编码 <b className="mono">{preview.migration.targetCodeFinal ?? (preview.flow?.targetCode || preview.flow?.sourceCode) ?? '—'}</b>）。
        每行表示“1.0 的某个节点”对应“2.0 的哪种节点、复用哪个已有配置”；切换上方工作流卡片会切换到另一张表。
      </div>
      <div className="hint">
        大模型 / API 节点可在下拉框改选（默认已自动匹配）；拿不准的字段可点「编辑待写字段」修改。
        全部核对后点右下角「保存编辑并全部确认」，再继续试运行 / 正式迁移。
        {unconfirmed > 0 && <span className="warn-text"> 当前 {unconfirmed} 项未确认，试运行与执行时会有提醒。</span>}
      </div>
      <div className="table-card scroll" style={{ maxHeight: 420 }}>
        <table className="table">
          <thead><tr>
            <th>源节点</th><th>1.0 类型</th><th>2.0 类型</th><th>2.0 节点 id</th>
            <th>映射状态 <InfoTip text={GLOSSARY_MAP['已匹配 / 需补全 / 失败']} /></th>
            <th>缺失字段</th>
            <th>2.0 大模型 <InfoTip text="选择迁移时使用哪个 2.0 大模型配置。默认已按「模型匹配」或相似度自动选择，可改选其他已有配置，或选择新建。" /></th>
            <th>2.0 API 配置 <InfoTip text="选择迁移时使用哪个 2.0 API 配置。默认已按接口地址/名称自动匹配，可改选或新建。" /></th>
            {hasSubflow && <th>2.0 子流程 <InfoTip text="子流程节点会复用 2.0 中编码相同的已有工作流。若该工作流只有开始/结束节点（占位空壳），这里会标红，请先到 2.0 补全子流程或人工确认。" /></th>}
            <th>已确认 <InfoTip text="标记为“已确认”表示你已核对过这一行的映射，执行时不会再提示。" /></th>
            <th>操作</th>
          </tr></thead>
          <tbody>
            {localMappings.map(m => {
              const node = preview.dsl?.nodes.find(n => n.id === m.targetNodeId);
              const info = parseLlm(m);
              const apiInfo = parseApi(m);
              const sfInfo = parseSubflow(m);
              const choice = llmChoice(m);
              const apiCh = apiChoice(m);
              const chosenName = choice === '__new__' ? null : (info?.candidates.find(c => c.id === choice)?.name ?? info?.reuseName ?? null);
              const apiChosenName = apiCh === '__new__' ? null : (apiInfo?.candidates.find(c => c.id === apiCh)?.name ?? apiInfo?.reuseName ?? null);
              return (
                <tr key={m.sourceNodeId} className={sfInfo?.placeholder || m.apiStatus === 'failed' ? 'row-err' : m.apiStatus === 'degraded' ? 'row-warn' : ''}>
                  <td><b>{m.sourceTitle || m.sourceCode}</b><div className="mono small">{m.sourceNodeId}</div></td>
                  <td className="mono">{m.sourceType}</td>
                  <td className="mono">{m.targetType}</td>
                  <td className="mono">{m.targetNodeId}</td>
                  <td>{sfInfo?.placeholder ? <span className="tag tag-err" title={sfInfo.placeholderReason ?? ''}>子流程占位</span> : <ApiStatusTag status={m.apiStatus} />}</td>
                  <td className="small err-text">{m.missingFields ? JSON.parse(m.missingFields).join('；') : '—'}</td>
                  <td>
                    {info ? (
                      <div className="llm-pick">
                        <select value={choice} onChange={e => chooseLlm(m, e.target.value)}>
                          {choice !== '__new__' && !info.candidates.some(c => c.id === choice) && (
                            <option value={choice}>{chosenName ? `${chosenName}（复用中）` : '（复用中）'}</option>
                          )}
                          {info.candidates.map(c => (
                            <option key={c.id} value={c.id}>{`复用：${c.name || c.modelName}${c.modelName && c.modelName !== c.name ? `（${c.modelName}）` : ''}${c.score >= 85 ? ` · 相似 ${c.score}%` : ''}`}</option>
                          ))}
                          <option value="__new__">新建 2.0 配置（按 1.0 定义生成）</option>
                        </select>
                        <div className="small muted">
                          {choice === '__new__' ? '新建' : `复用 2.0：${chosenName ?? choice}`}
                          {info.matchedFrom === 'auto' && <span className="tag tag-warn">自动匹配</span>}
                          {info.matchedFrom === 'llmMap' && <span className="tag tag-ok">模型匹配</span>}
                          {info.matchedFrom === 'manual' && <span className="tag tag-ok">人工指定</span>}
                        </div>
                        {info.droppedParams && info.droppedParams.length > 0 && (
                          <div className="small" style={{ marginTop: 4 }}>
                            <span className="warn-text">丢弃/替代参数：</span>
                            {info.droppedParams.map((d, di) => (
                              <span key={`${d.name}-${di}`} className="tag tag-warn" title={d.reason} style={{ marginRight: 4 }}>{d.name}={d.value || '空'}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : <span className="muted">—</span>}
                  </td>
                  <td>
                    {apiInfo ? (
                      <div className="llm-pick">
                        <select value={apiCh} onChange={e => chooseApi(m, e.target.value)}>
                          {apiCh !== '__new__' && !apiInfo.candidates.some(c => c.id === apiCh) && (
                            <option value={apiCh}>{apiChosenName ? `${apiChosenName}（复用中）` : '（复用中）'}</option>
                          )}
                          {apiInfo.candidates.map(c => (
                            <option key={c.id} value={c.id}>{`复用：${c.name || c.path}${c.reason ? ` · ${c.reason}` : ''}${c.score >= 85 ? ` · ${c.score}%` : ''}`}</option>
                          ))}
                          <option value="__new__">新建 2.0 API 配置（按 1.0 定义生成）</option>
                        </select>
                        <div className="small muted">
                          {apiCh === '__new__' ? '新建' : `复用 2.0：${apiChosenName ?? apiCh}`}
                          {apiInfo.matchedFrom === 'auto' && <span className="tag tag-warn">自动匹配</span>}
                          {apiInfo.matchedFrom === 'manual' && <span className="tag tag-ok">人工指定</span>}
                        </div>
                      </div>
                    ) : <span className="muted">—</span>}
                  </td>
                  {hasSubflow && (
                    <td>
                      {sfInfo ? (
                        <div className="small">
                          <div>
                            {sfInfo.action === 'reuse' ? '复用 2.0：' : '新建：'}
                            <b>{sfInfo.reuseName ?? '—'}</b>
                            {sfInfo.reuseId && <span className="muted mono"> ({sfInfo.reuseId})</span>}
                          </div>
                          <div>
                            {sfInfo.placeholder
                              ? <span className="tag tag-err" title={sfInfo.placeholderReason ?? ''}>占位空壳</span>
                              : <span className="tag tag-ok">内容正常</span>}
                            {sfInfo.published === false && <span className="tag tag-warn">未发布</span>}
                            {sfInfo.nodeCount != null && <span className="muted"> {sfInfo.nodeCount} 节点</span>}
                          </div>
                          {sfInfo.placeholder && sfInfo.placeholderReason && <div className="err-text">{sfInfo.placeholderReason}</div>}
                        </div>
                      ) : <span className="muted">—</span>}
                    </td>
                  )}
                  <td>{m.apiStatus === 'none' ? <span className="muted">—</span> : m.confirmed ? <span className="ok-text">✓ 已确认</span> : <span className="warn-text">未确认</span>}</td>
                  <td className="nowrap">
                    <button className="btn-link" onClick={() => openEdit(m)}>编辑待写字段</button>
                    <button className="btn-link" onClick={() => setDirty(prev => new Map(prev).set(m.sourceNodeId, node?.data ?? {}))}>查看配置内容</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="head-actions">
        <span className="hint" style={{ marginBottom: 0 }}>已编辑 {dirty.size} 项（未保存，确认时一并提交）</span>
        <button className="btn" onClick={confirmAll} disabled={saving || localMappings.filter(m => m.apiStatus !== 'none').length === 0}>
          {saving ? '保存中…' : `保存编辑并全部确认（${flowCode}）`}
        </button>
      </div>

      {editing && (
        <Modal title={`编辑待写字段：${editing.sourceTitle || editing.sourceCode}（${editing.targetNodeId}）`} width={720}
          onClose={() => setEditing(null)}
          footer={<>
            <button className="btn btn-ghost" onClick={() => setEditing(null)}>取消</button>
            <button className="btn" onClick={saveEdit}>保存（待确认）</button>
          </>}>
          <div className="hint">这里是迁移时写入 2.0 节点的配置内容（JSON 格式）。只改确定要调整的字段即可，例如 apiName、body、pathOverride；服务和地址类信息建议先到「系统配置」核对。以 __ 开头的键是复用选择用的，不会写入节点。</div>
          <textarea className="json-editor mono" rows={18} value={editText} onChange={e => setEditText(e.target.value)} />
        </Modal>
      )}
    </div>
  );
}

// ============ 转换后的 2.0 画布：节点清单 + 身份说明 + DSL 查看 ============
function DslCanvasCard({ preview }: { preview: PreviewPayload }) {
  const [open, setOpen] = useState(false);
  const dsl = preview.dsl;
  if (!dsl) return null;
  const nodes: any[] = dsl.nodes ?? [];
  const edges: any[] = dsl.edges ?? [];
  const types: Record<string, number> = {};
  for (const n of nodes) types[n.type] = (types[n.type] ?? 0) + 1;
  const flowCode = preview.flow?.sourceCode ?? `工作流 #${preview.migration.flowId}`;
  const flowId = preview.flow?.id ?? preview.migration.flowId;
  const targetCode = preview.migration.targetCodeFinal ?? (preview.flow?.targetCode || preview.flow?.sourceCode) ?? '—';

  return (
    <div className="card flow-card" style={flowStyle(flowId)}>
      <div className="card-head">
        <h3>转换后的 2.0 画布（DSL）</h3>
        <span className="flow-chip" style={flowStyle(flowId)}><span className="flow-dot" />{flowCode}</span>
        {!preview.runConfigured && <span className="hint-inline">（对比测试的运行接口未配置，对比按钮会自动禁用）</span>}
      </div>
      <FlowIdentityBar flow={preview.flow} detail={preview.migration} compact />
      <div className="scope-note">
        整张画布都属于工作流「<b>{flowCode}</b>」：{nodes.length} 个节点、{edges.length} 条连线，发布到 2.0 的目标编码为 <b className="mono">{targetCode}</b>。
      </div>
      <div className="canvas-types">
        {Object.entries(types).map(([t, c]) => <span key={t} className="tag tag-muted">{t} × {c}</span>)}
      </div>
      <div className="canvas-nodes">
        {nodes.map(n => (
          <div key={n.id} className="canvas-node">
            <span className="node-type">{n.type}</span>
            <span className="node-name">{n.name || n.id}</span>
            <span className="node-id mono">{n.id}</span>
          </div>
        ))}
      </div>
      <button className="btn-link" onClick={() => setOpen(!open)}>{open ? '收起 DSL 原文' : '查看 DSL 原文（核对用，通常无需修改）'}</button>
      {open && <JsonView value={dsl} maxHeight={500} />}
    </div>
  );
}
