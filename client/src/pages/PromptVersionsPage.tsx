// 提示词工场模块：收集 2.0（WorkFlow/ChatBot 二模式）各文件夹工作流的各版本 LLM 节点 System/User 提示词，
// 台账 + 版本时间线 + 提示词查看 + 版本对比 diff + 节点变更跟踪。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type FolderNode } from '../api';
import { fmtTime, Spinner, useToast, useMigrationEvents, copyText } from '../components/ui';
import { useFolderSource, type FolderSourceMeta } from './BuildPage';

// ============ 类型 ============
interface CollectStats { folders: number; workflows: number; versions: number; llmNodes: number; prompts: number; skippedVersions: number; errors: Array<{ id: string; name: string; message: string }> }
interface CollectInfo { collectId: number; mode: string; status: string; incremental: boolean; startedAt: string; finishedAt: string | null; sourceUrl: string; error: string | null; stats: CollectStats; operatorName?: string }
interface PwModeStats { workflows: number; versions: number; prompts: number; llmNodes: number; lastCollectAt: string | null }
interface LatestResp { byMode: Record<string, CollectInfo>; running: boolean; stats: Record<string, PwModeStats> }
interface PwCollectRow {
  id: number; mode: string; status: string; incremental: number; error: string | null;
  statsJson: string; sourceUrl: string | null; startedAt: string; finishedAt: string | null; operatorName: string;
}
interface PwWfRow { id: string; mode: string; category: number; folderId: string | null; folderPath: string | null; name: string; code: string; description: string; publishedVersion: number; lastCollectId: number | null; updatedAt: string | null; collectedVersions: number; llmNodeCount: number; promptCount: number }
interface PwVerRow { id: string; workflowId: string; versionNumber: number; publishDescription: string | null; versionStatus: string | null; createdAt: string | null; llmNodeCount: number; promptCount: number; createdByName?: string }
interface PwPromptRow { id: number; nodeId: string; nodeName: string; role: string; content: string; contentHash: string; contentLen: number; model: string | null; createdAt: string }
interface DiffRow { key: string; nodeId: string; nodeName: string; role: string; model: string | null; status: 'unchanged' | 'modified' | 'added' | 'removed'; contentFrom: string | null; contentTo: string | null; diff?: DiffLine2[]; sameCount?: number; addedCount?: number; removedCount?: number }
interface DiffLine2 { type: 'same' | 'added' | 'removed'; text: string; fromLn?: number | null; toLn?: number | null }
interface DiffResp { from: { id: string; versionNumber: number; createdByName?: string; createdAt?: string | null }; to: { id: string; versionNumber: number; createdByName?: string; createdAt?: string | null }; between?: Array<{ id: string; versionNumber: number; createdByName: string; createdAt: string | null }>; diffs: DiffRow[]; summary: { total: number; unchanged: number; modified: number; added: number; removed: number } }
interface NodeHistVersion { versionId: string; versionNumber: number; content: string; contentHash: string; status: 'new' | 'unchanged' | 'modified' | 'removed'; model: string | null }
interface NodeHist { nodeId: string; nodeName: string; role: string; versions: NodeHistVersion[] }
interface NodeCard { nodeId: string; nodeName: string; model: string | null; system: PwPromptRow | null; user: PwPromptRow | null }
interface VerChangeItem { nodeId: string; nodeName: string; role: string; status: 'new' | 'modified' | 'removed' }
interface VerChange { status: 'first' | 'unchanged' | 'modified'; modified: number; added: number; removed: number; changed: number; systemCount: number; userCount: number; systemTotal: number; userTotal: number; changedNodeCount: number; items: VerChangeItem[] }

const MODES = [
  { value: 'workflow', label: 'WorkFlow', hint: '工作流应用', category: 1 },
  { value: 'chatbot', label: 'ChatBot', hint: '对话应用', category: 2 },
] as const;

const STATUS_META: Record<string, { label: string; cls: string }> = {
  new: { label: '新增', cls: 'pv-st-new' },
  added: { label: '新增', cls: 'pv-st-new' },
  modified: { label: '修改', cls: 'pv-st-mod' },
  removed: { label: '移除', cls: 'pv-st-del' },
  unchanged: { label: '未变化', cls: 'pv-st-same' },
  first: { label: '初版', cls: 'pv-st-same' },
};

/** 提示词中的引用变量（实测 2.0 写法为 ${node.key}），渲染为高亮标签与普通文本区分 */
function renderPromptText(text: string): React.ReactNode {
  if (!text.includes('${')) return text;
  return text.split(/(\$\{[^}]+\})/).map((seg, i) => {
    if (seg.startsWith('${') && seg.endsWith('}')) {
      const name = seg.slice(2, -1);
      return (
        <span key={i} className="pv-var" title={`引用变量：${seg}`}>
          <span className="pv-var-ico">{'{}'}</span>{name}
        </span>
      );
    }
    return <React.Fragment key={i}>{seg}</React.Fragment>;
  });
}

function countPromptVars(text: string): number {
  return (text.match(/\$\{[^}]+\}/g) ?? []).length;
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="#c9a227" opacity=".85" />
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2-2V7z" stroke="#a16207" strokeWidth="1.2" />
    </svg>
  );
}

/** 折叠栏用图标：展开 / 工作流 / 机器人 */
function RailExpandIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="3.2" stroke="currentColor" strokeWidth="1.7" />
      <path d="M9.2 4.5v15" stroke="currentColor" strokeWidth="1.7" />
      <path d="M13 9.4 15.6 12 13 14.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RailFlowIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="5.5" cy="6" r="2.4" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="18.5" cy="18" r="2.4" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7.9 6h6.1a3.2 3.2 0 0 1 3.2 3.2v6.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function RailBotIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="7.5" width="16" height="12" rx="3.4" stroke="currentColor" strokeWidth="1.7" />
      <path d="M12 3.2v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="2.6" r="1.3" fill="currentColor" />
      <circle cx="9.2" cy="13" r="1.35" fill="currentColor" />
      <circle cx="14.8" cy="13" r="1.35" fill="currentColor" />
      <path d="M9.4 16.6h5.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function flattenFolders(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap(n => [n, ...flattenFolders(n.children ?? [])]);
}

// ============ 页面 ============
export function PromptVersionsPage(_props: { onGo: (hash: string) => void }) {
  const [mode, setMode] = useState<'workflow' | 'chatbot'>('workflow');
  const [latest, setLatest] = useState<LatestResp | null>(null);
  const [wfRows, setWfRows] = useState<PwWfRow[]>([]);
  const [wfLoading, setWfLoading] = useState(false);
  const [q, setQ] = useState('');
  const [folderSel, setFolderSel] = useState<string>('all'); // all | null | folderId
  const [selWfId, setSelWfId] = useState<string | null>(null);
  // 左右两栏可折叠，把空间让给提示词区
  const [foldFolder, setFoldFolder] = useState(() => {
    try { return localStorage.getItem('pv-fold-folder') === '1'; } catch { return false; }
  });
  const [foldList, setFoldList] = useState(() => {
    try { return localStorage.getItem('pv-fold-list') === '1'; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem('pv-fold-folder', foldFolder ? '1' : '0'); } catch { /* ignore */ } }, [foldFolder]);
  useEffect(() => { try { localStorage.setItem('pv-fold-list', foldList ? '1' : '0'); } catch { /* ignore */ } }, [foldList]);
  const [toastEl, toast] = useToast();
  // 采集记录弹层
  const [collectsOpen, setCollectsOpen] = useState(false);
  const [collects, setCollects] = useState<PwCollectRow[] | null>(null);
  const [collectsLoading, setCollectsLoading] = useState(false);
  const openCollects = useCallback(() => {
    setCollectsOpen(true);
    setCollectsLoading(true);
    api<PwCollectRow[]>('/api/prompts/collects?limit=200')
      .then(setCollects)
      .catch(() => setCollects([]))
      .finally(() => setCollectsLoading(false));
  }, []);
  const { tree: folderTree, meta: folderMeta, reload: reloadFolders } = useFolderSource();
  const busyRef = useRef(false);
  // 「全量采集」下拉：选择 WorkFlow 或 ChatBot 作为采集范围
  const [collectMenu, setCollectMenu] = useState(false);
  const collectMenuRef = useRef<HTMLDivElement>(null);

  const cur = latest?.byMode?.[mode] ?? null;
  const running = !!cur && cur.status === 'running';
  const modeStats = latest?.stats?.[mode] ?? null;

  // 切模式时旧请求可能后到：用序号丢弃过期响应，避免「模式已是 ChatBot、列表还是 WorkFlow 280 条」
  // 同时：切模式立刻进入 loading（隐藏旧模式列表），请求 12s 超时 + 自动重试一次
  const ledgerSeq = useRef(0);
  const refreshLedger = useCallback(() => {
    const seq = ++ledgerSeq.current;
    setWfLoading(true);
    const run = (attempt: number) => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      api<PwWfRow[]>(`/api/prompts/workflows?mode=${mode}`, { signal: ctl.signal })
        .then(rows => {
          if (seq !== ledgerSeq.current) return;
          setWfRows(rows);
          setWfLoading(false);
        })
        .catch(() => {
          if (seq !== ledgerSeq.current) return;
          if (attempt === 0) { run(1); return; }
          setWfRows([]);
          setWfLoading(false);
        })
        .finally(() => clearTimeout(timer));
    };
    run(0);
  }, [mode]);

  const refreshLatest = useCallback(() => {
    api<LatestResp>('/api/prompts/latest')
      .then(setLatest)
      .catch(() => { /* 服务不可用：保持现状 */ });
  }, []);

  useEffect(() => { refreshLatest(); refreshLedger(); }, [refreshLatest, refreshLedger]);

  // 点击空白处关闭「全量采集」下拉
  useEffect(() => {
    if (!collectMenu) return;
    const onDoc = (e: MouseEvent) => {
      if (collectMenuRef.current && !collectMenuRef.current.contains(e.target as Node)) setCollectMenu(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') setCollectMenu(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onEsc);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onEsc); };
  }, [collectMenu]);
  // 轮询：采集运行中每 2s 刷新进度；空闲时 15s 刷新一次（其他页面清空数据后保持同步）
  useEffect(() => {
    const t = setInterval(() => {
      refreshLatest();
      if (running) refreshLedger();
    }, running ? 2000 : 15000);
    return () => clearInterval(t);
  }, [running, refreshLatest, refreshLedger]);

  // SSE 进度：bus 'prompts' 事件（完成/失败/取消时刷新台账）
  useMigrationEvents(useCallback((e: any) => {
    if (e?.event !== 'prompts') return;
    if (e.mode === mode) {
      refreshLatest();
      if (e.type === 'done' || e.type === 'error' || e.type === 'cancelled') refreshLedger();
    }
  }, [mode, refreshLatest, refreshLedger]));

  const doCollect = async (full: boolean, target: 'workflow' | 'chatbot' = mode) => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (target !== mode) {
      // 采集另一个应用类型时同步切换视图，进度条/台账跟随目标模式
      setMode(target);
      setFolderSel('all');
      setSelWfId(null);
    }
    const label = MODES.find(m => m.value === target)?.label ?? target;
    try {
      const r = await api<{ collectId: number }>('/api/prompts/collect', { method: 'POST', body: { mode: target, full } });
      toast(`已启动「${label}」${full ? '全量采集' : '增量采集'}，请留意进度`, 'ok');
      void r;
      refreshLatest();
    } catch (e: any) {
      toast(e?.message ?? '启动采集失败', 'err');
    } finally {
      busyRef.current = false;
    }
  };

  const doFullCollect = (target: 'workflow' | 'chatbot') => {
    setCollectMenu(false);
    const label = MODES.find(m => m.value === target)?.label ?? target;
    const hint = MODES.find(m => m.value === target)?.hint ?? '';
    if (window.confirm(`全量采集「${label}」（${hint}）？将清空该模式既有采集数据，重新拉取所有工作流全部已发布版本的提示词。`)) {
      void doCollect(true, target);
    }
  };

  const doCancel = async () => {
    if (!cur?.collectId) return;
    await api(`/api/prompts/collects/${cur.collectId}/cancel`, { method: 'POST' }).catch(() => { });
    refreshLatest();
  };

  const doReset = async () => {
    if (!window.confirm(`确认清空「${MODES.find(m => m.value === mode)?.label}」模式的全部采集数据？清空后需重新采集。`)) return;
    await api('/api/prompts/reset', { method: 'POST', body: { mode } }).catch(e => toast(e?.message ?? '清空失败', 'err'));
    setSelWfId(null);
    toast('已清空采集数据', 'ok');
    refreshLatest();
    refreshLedger();
  };

  // 文件夹树（按模式 category 过滤）
  const flatFolders = useMemo(() => flattenFolders(folderTree).filter(n => n.category === MODES.find(m => m.value === mode)?.category), [folderTree, mode]);
  // 折叠态竖排信息栏用的文案
  const folderLabel = folderSel === 'all' ? '全部工作流'
    : folderSel === 'null' ? '未分组'
      : (flatFolders.find(f => f.id === folderSel)?.name ?? '文件夹');
  const selWfName = wfRows.find(w => w.id === selWfId)?.name ?? '';

  const countOf = (folderId: string | null) => wfRows.filter(w => w.folderId === folderId).length;
  const folderCount = folderSel === 'all' ? wfRows.length : countOf(folderSel === 'null' ? null : folderSel);
  const filtered = useMemo(() => {
    let rows = wfRows;
    if (folderSel !== 'all') rows = rows.filter(w => w.folderId === (folderSel === 'null' ? null : folderSel));
    const t = q.trim().toLowerCase();
    if (t) rows = rows.filter(w => w.name.toLowerCase().includes(t) || w.code.toLowerCase().includes(t));
    return rows;
  }, [wfRows, folderSel, q]);

  const selWf = wfRows.find(w => w.id === selWfId) ?? null;

  return (
    <div className="pv">
      <div className="pv-head">
        <div>
          <h2>提示词工场</h2>
          <p>从智能体 2.0 收集 WorkFlow / ChatBot 各文件夹工作流各版本的 LLM 节点 System / User 提示词，跟踪版本变更与迭代。</p>
        </div>
        <div className="pv-head-right">
          <button className="btn btn-ghost" onClick={() => doCollect(false)} disabled={running || busyRef.current}>
            {running ? <Spinner /> : modeStats && modeStats.workflows > 0 ? `更新 ${MODES.find(m => m.value === mode)?.label} 采集` : '开始采集'}
          </button>
          <div className={`pv-split ${collectMenu ? 'open' : ''}`} ref={collectMenuRef}>
            <button
              className="btn btn-ghost pv-split-main"
              onClick={() => setCollectMenu(o => !o)}
              disabled={running || busyRef.current}
              aria-haspopup="menu"
              aria-expanded={collectMenu}
              title="按应用类型全量采集：清空所选模式既有数据后重新拉取所有已发布版本"
            >
              全量采集
              <svg className="pv-split-caret" width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {collectMenu && (
              <div className="pv-menu" role="menu" aria-label="选择全量采集范围">
                <div className="pv-menu-title">全量采集应用类型</div>
                {MODES.map(m => (
                  <button key={m.value} role="menuitem" onClick={() => doFullCollect(m.value)}>
                    <span className="pv-menu-main">
                      <b>{m.label}</b>
                      <em>{m.hint}（category {m.category}）</em>
                    </span>
                    {mode === m.value && <span className="pv-menu-tag">当前</span>}
                  </button>
                ))}
                <div className="pv-menu-foot">全量采集会清空该模式既有数据，再重新拉取全部已发布版本。</div>
              </div>
            )}
          </div>
          <button className="btn btn-ghost" onClick={openCollects} title="查看历次采集批次：时间、操作人、范围、归档数量与失败原因">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ marginRight: 4 }}>
              <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M12 7.5V12l3 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            采集记录
          </button>
          <button className="btn btn-ghost pv-danger" onClick={doReset} disabled={running}>清空数据</button>
        </div>
      </div>

      {/* 采集状态条 */}
      {running && (
        <div className="pv-runbar">
          <Spinner />
          <div className="pv-runbar-text">
            正在采集 {MODES.find(m => m.value === mode)?.label}
            {cur!.operatorName ? <span className="pv-operator">by {cur!.operatorName}</span> : null}
            ：{cur!.stats.workflows} 个工作流 · 已归档 {cur!.stats.versions} 个版本 / {cur!.stats.prompts} 条提示词
            {cur!.stats.skippedVersions > 0 ? `（跳过已采集 ${cur!.stats.skippedVersions} 个版本）` : ''}
          </div>
          <button className="pv-runbar-cancel" onClick={doCancel}>取消</button>
        </div>
      )}
      {!running && cur && cur.status === 'failed' && (
        <div className="pv-runbar pv-runbar-err">
          采集失败：{cur.error ?? '未知错误'}
          <button className="pv-link" style={{ marginLeft: 8 }} onClick={openCollects}>查看采集记录</button>
        </div>
      )}

      <div className={`pv-body ${foldFolder ? 'fold-folder' : ''} ${foldList ? 'fold-list' : ''}`}>
        {/* 左：文件夹树 */}
        <aside className="pv-side">
          {foldFolder ? (
            <div className="pv-rail" role="group" aria-label="文件夹栏（已折叠）"
              onClick={() => setFoldFolder(false)}
              title={`点击展开文件夹栏 · 当前：${folderLabel}（${folderCount} 个工作流）`}>
              <div className="pv-rail-acts" role="group" aria-label="文件夹栏操作与应用模式">
                <button className="pv-rail-big" aria-label="展开文件夹栏" aria-expanded={false}
                  onClick={e => { e.stopPropagation(); setFoldFolder(false); }}>
                  <RailExpandIcon />
                  <span>展开</span>
                </button>
                <button className={`pv-rail-big${mode === 'workflow' ? ' on' : ''}`}
                  onClick={e => { e.stopPropagation(); setMode('workflow'); setFolderSel('all'); setSelWfId(null); }}
                  title={`切到 WorkFlow（${latest?.stats?.workflow?.workflows ?? 0} 个工作流）`}>
                  <RailFlowIcon />
                  <span>WF</span>
                </button>
                <button className={`pv-rail-big${mode === 'chatbot' ? ' on' : ''}`}
                  onClick={e => { e.stopPropagation(); setMode('chatbot'); setFolderSel('all'); setSelWfId(null); }}
                  title={`切到 ChatBot（${latest?.stats?.chatbot?.workflows ?? 0} 个工作流）`}>
                  <RailBotIcon />
                  <span>BOT</span>
                </button>
              </div>
              <div className="pv-rail-bottom">
                <span className="pv-rail-ico"><FolderIcon /></span>
                <span className="pv-rail-txt">{folderLabel}</span>
                <span className="pv-rail-n">{folderCount}</span>
              </div>
            </div>
          ) : (
          <>
          {/* 模式切换与下方文件夹树联动（category 1=WorkFlow / 2=ChatBot） */}
          <div className="pv-modes pv-modes-side" role="tablist" aria-label="应用模式">
            {MODES.map(m => (
              <button key={m.value} className={mode === m.value ? 'active' : ''} onClick={() => { setMode(m.value); setFolderSel('all'); setSelWfId(null); }}
                title={`${m.label}（${m.hint}）：切换后左侧文件夹与工作流台账同步切换`}>
                {m.label}
                <span className="pv-mode-n">{latest?.stats?.[m.value]?.workflows ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="pv-side-head">
            <span>文件夹</span>
            <button className="pv-fold" onClick={() => setFoldFolder(v => !v)}
              aria-label={foldFolder ? '展开文件夹栏' : '折叠文件夹栏'}
              aria-expanded={!foldFolder}
              title={foldFolder ? '展开文件夹栏' : '折叠文件夹栏，给提示词更多空间'}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.2" y="4.6" width="17.6" height="14.8" rx="3.2" stroke="currentColor" strokeWidth="1.6" /><path d="M9.4 4.6v14.8" stroke="currentColor" strokeWidth="1.6" /><path d="M16.6 9.6 14.2 12l2.4 2.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <button className="pv-refresh" onClick={reloadFolders} disabled={folderMeta.loading} title="重新从 2.0 拉取目录">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={folderMeta.loading ? 'pv-spin' : ''}>
                <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <div className={`pv-folder-src ${folderMeta.error ? 'pv-folder-src-err' : ''}`}>
            {folderMeta.error ? `目录读取失败：${folderMeta.error}` : `目录来自 ${folderMeta.source?.label ?? '智能体 2.0'}`}
          </div>
          <ul className="pv-tree">
            <li>
              <button className={folderSel === 'all' ? 'active' : ''} onClick={() => setFolderSel('all')}>
                <FolderIcon /><span className="pv-tree-name">全部工作流</span><span className="pv-tree-n">{wfRows.length}</span>
              </button>
            </li>
            {countOf(null) > 0 && (
              <li>
                <button className={folderSel === 'null' ? 'active' : ''} onClick={() => setFolderSel('null')}>
                  <FolderIcon /><span className="pv-tree-name">未分组</span><span className="pv-tree-n">{countOf(null)}</span>
                </button>
              </li>
            )}
            {flatFolders.map(f => (
              <li key={f.id}>
                <button className={folderSel === f.id ? 'active' : ''} onClick={() => setFolderSel(f.id)} title={f.name}>
                  <FolderIcon /><span className="pv-tree-name">{f.name}</span><span className="pv-tree-n">{countOf(f.id)}</span>
                </button>
              </li>
            ))}
            {flatFolders.length === 0 && <li className="pv-tree-empty">暂无目录（2.0 未配置或读取失败）</li>}
          </ul>
          <div className="pv-side-foot">
            已采集 {modeStats?.workflows ?? 0} 个工作流 · {modeStats?.versions ?? 0} 个版本
          </div>
          </>
          )}
        </aside>

        {/* 中：工作流台账 */}
        <section className="pv-list">
          {foldList ? (
            <div className="pv-rail" role="button" tabIndex={0} aria-label="展开工作流列表"
              onClick={() => setFoldList(false)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFoldList(false); } }}
              title={`点击展开工作流列表 · ${filtered.length} 条${selWfName ? ` · 当前：${selWfName}` : ''}`}>
              <div className="pv-rail-acts">
                <button className="pv-rail-big" aria-label="展开工作流列表" aria-expanded={false}
                  onClick={e => { e.stopPropagation(); setFoldList(false); }}>
                  <RailExpandIcon />
                  <span>展开</span>
                </button>
              </div>
              <div className="pv-rail-bottom">
                <span className="pv-rail-ico" aria-hidden="true">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M8 6h12M8 12h12M8 18h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="4" cy="6" r="1.5" fill="currentColor" /><circle cx="4" cy="12" r="1.5" fill="currentColor" /><circle cx="4" cy="18" r="1.5" fill="currentColor" /></svg>
                </span>
                <span className="pv-rail-txt">{selWfName || '工作流'}</span>
                <span className="pv-rail-n">{filtered.length}</span>
              </div>
            </div>
          ) : (
          <>
          <div className="pv-list-head">
            <input className="pv-search" placeholder="搜索工作流名称 / 编码" value={q} onChange={e => setQ(e.target.value)} />
            <span className="pv-list-count">{wfLoading ? '…' : `${filtered.length} 条`}</span>
            <button className="pv-fold" onClick={() => setFoldList(v => !v)}
              aria-label={foldList ? '展开工作流列表' : '折叠工作流列表'}
              aria-expanded={!foldList}
              title={foldList ? '展开工作流列表' : '折叠工作流列表，给提示词更多空间'}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.2" y="4.6" width="17.6" height="14.8" rx="3.2" stroke="currentColor" strokeWidth="1.6" /><path d="M9.4 4.6v14.8" stroke="currentColor" strokeWidth="1.6" /><path d="M16.6 9.6 14.2 12l2.4 2.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </div>
          {wfLoading && (
            <div className="pv-loading">
              <Spinner />
              <span>正在加载 {mode === 'workflow' ? 'WorkFlow' : 'ChatBot'} 工作流…</span>
            </div>
          )}
          {!wfLoading && wfRows.length === 0 && (
            <div className="pv-empty">
              <div className="pv-empty-title">暂无采集数据</div>
              <p>点击右上角「开始采集」，从 2.0 收集该模式下所有工作流的版本提示词。</p>
            </div>
          )}
          {!wfLoading && wfRows.length > 0 && filtered.length === 0 && (
            <div className="pv-empty"><div className="pv-empty-title">无匹配结果</div><p>换个关键词或文件夹试试。</p></div>
          )}
          {!wfLoading && <div className="pv-list-scroll">
          {filtered.map(w => (
            <div key={w.id} className={`pv-card ${selWfId === w.id ? 'active' : ''}`} onClick={() => setSelWfId(w.id)}>
              <div className="pv-card-title">
                <span className="pv-card-name">{w.name}</span>
                {w.publishedVersion !== w.collectedVersions && <span className="pv-badge-warn" title="2.0 侧版本数与已采集不一致，可执行增量更新">待更新</span>}
              </div>
              <div className="pv-card-code">{w.code || '（无编码）'}{w.folderPath ? <span className="pv-card-folder"> · {w.folderPath}</span> : w.folderId == null ? <span className="pv-card-folder"> · 未分组</span> : null}</div>
              {w.description && <div className="pv-card-desc">{w.description}</div>}
              <div className="pv-card-meta">
                <span><b>{w.collectedVersions}</b> 版本</span>
                <span title="已采集版本中出现的 LLM 节点（按节点去重）"><b>{w.llmNodeCount}</b> LLM 节点</span>
                <span title="已采集的 System / User 提示词条数"><b>{w.promptCount}</b> 条提示词</span>
                <span>2.0 已发布 <b>{w.publishedVersion}</b> 版</span>
                {w.updatedAt && <span className="pv-muted">{fmtTime(w.updatedAt)}</span>}
              </div>
              {w.promptCount === 0 && (
                <div className="pv-card-hint" title="已采集的已发布版本里没有 LLM 节点或 System/User 提示词。若刚在 2.0 画布新增提示词，需先发布，再点详情中的「重新采集」。">
                  未采集到 LLM 提示词，右侧可检查平台画布并重新采集
                </div>
              )}
            </div>
          ))}
          </div>}
          </>
          )}
        </section>

        {/* 右：详情 */}
        <section className="pv-detail">
          {!selWf ? (
            <div className="pv-empty">
              <div className="pv-empty-title">选择左侧工作流</div>
              <p>查看该工作流各版本的 LLM 节点 System / User 提示词、版本对比与变更跟踪。</p>
            </div>
          ) : (
            <WorkflowDetail key={selWf.id + mode} wf={selWf} onDeleted={() => setSelWfId(null)} onChanged={refreshLedger} />
          )}
        </section>
      </div>
      {collectsOpen && (
        <div className="modal-mask" onClick={() => setCollectsOpen(false)}>
          <div className="modal pv-collects" role="dialog" aria-modal="true" aria-label="采集记录"
            onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <span>采集记录{collects ? ` · 共 ${collects.length} 条` : ''}</span>
              <button className="pv-link" onClick={() => setCollectsOpen(false)}>关闭</button>
            </div>
            <div className="modal-body pv-collects-body">
              {collectsLoading && <div className="pv-collects-empty"><Spinner /><span>正在读取采集记录…</span></div>}
              {!collectsLoading && (collects?.length ?? 0) === 0 && (
                <div className="pv-collects-empty">还没有采集记录。点右上角「更新采集」或「全量采集」后会在这里留痕。</div>
              )}
              {!collectsLoading && (collects ?? []).map(r => {
                const st = r.status === 'running' ? { t: '进行中', c: 'run' }
                  : r.status === 'failed' ? { t: '失败', c: 'err' }
                    : r.status === 'cancelled' ? { t: '已取消', c: 'cancel' } : { t: '完成', c: 'ok' };
                let stats: CollectStats | null = null;
                try { stats = r.statsJson ? JSON.parse(r.statsJson) as CollectStats : null; } catch { stats = null; }
                const errCount = stats?.errors?.length ?? 0;
                return (
                  <div key={r.id} className="pv-cr">
                    <div className="pv-cr-top">
                      <span className={`pv-cr-dot ${st.c}`} aria-hidden="true" />
                      <b className="pv-cr-time">{fmtTime(r.finishedAt ?? r.startedAt)}</b>
                      <span className="pv-cr-tag">{r.mode === 'chatbot' ? 'ChatBot' : 'WorkFlow'}</span>
                      <span className="pv-cr-tag pv-cr-tag-scope">{r.incremental ? '增量' : '全量'}</span>
                      <span className={`pv-cr-st ${st.c}`}>{st.t}</span>
                      <span style={{ flex: 1 }} />
                      <span className="pv-cr-who" title="执行人">
                        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="2.4" /><path d="M4.5 20c1.6-3.6 4.2-5.4 7.5-5.4s5.9 1.8 7.5 5.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                        {r.operatorName || '—'}
                      </span>
                    </div>
                    <div className="pv-cr-meta">
                      {stats
                        ? <>归档 {stats.workflows ?? 0} 个工作流 · {stats.versions ?? 0} 个版本 · {stats.prompts ?? 0} 条提示词{stats.skippedVersions ? ` · 跳过 ${stats.skippedVersions} 个已采集版本` : ''}{errCount > 0 ? ` · ${errCount} 个对象失败` : ''}</>
                        : <span className="pv-muted">无统计信息</span>}
                      {r.sourceUrl && <span className="pv-cr-src"> · 来源 {r.sourceUrl}</span>}
                    </div>
                    {r.error && <div className="pv-cr-err">失败原因：{r.error}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {toastEl}
    </div>
  );
}

// ============ 工作流详情（版本时间线 + 提示词 + 对比 + 跟踪） ============
function WorkflowDetail(props: { wf: PwWfRow; onDeleted: () => void; onChanged?: () => void }) {
  const { wf } = props;
  const [tab] = useState<'prompts' | 'diff' | 'history'>('prompts');
  const [versions, setVersions] = useState<PwVerRow[]>([]);
  const [changes, setChanges] = useState<Record<string, VerChange>>({});
  const [selVerId, setSelVerId] = useState<string | null>(null);
  const [selNodeId, setSelNodeId] = useState<string | null>(null);
  // 统一视图：节点条是「目录」——点击滚动定位、滚动跟随高亮（不做过滤）
  const [actNodeId, setActNodeId] = useState<string | null>(null);
  const nodeAnchors = useRef<Map<string, HTMLDivElement>>(new Map());
  const tabBodyRef = useRef<HTMLDivElement | null>(null);
  const stickyHeadRef = useRef<HTMLDivElement | null>(null);
  const [verData, setVerData] = useState<{ version: PwVerRow; prompts: PwPromptRow[]; changeStatus: string | null } | null>(null);
  const [verLoading, setVerLoading] = useState(false);
  const [prevPrompts, setPrevPrompts] = useState<PwPromptRow[] | null>(null);
  const [diff, setDiff] = useState<DiffResp | null>(null);
  const [diffFrom, setDiffFrom] = useState<string>('');
  // 显示开关（记住用户选择）
  const [showLineNo, setShowLineNo] = useState(() => {
    try { return localStorage.getItem('pv-show-lineno') !== '0'; } catch { return true; }
  });
  // 对比视图内的展示模式：对比（行级差异）/ 并排（左右两版）
  // 三视图：统一（当前版本全文）/ 差异（行级对比）/ 并排（左右两版）
  // 提示词字号比例（80–160，步进 10）：只作用于正文与行号，标签列固定
  const [promptScale, setPromptScale] = useState(() => {
    try {
      const v = Number(localStorage.getItem('pv-font-scale'));
      return Number.isFinite(v) && v >= 80 && v <= 160 ? v : 100;
    } catch { return 100; }
  });
  useEffect(() => { try { localStorage.setItem('pv-font-scale', String(promptScale)); } catch { /* ignore */ } }, [promptScale]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === '+' || e.key === '=') { e.preventDefault(); setPromptScale(v => Math.min(160, v + 10)); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); setPromptScale(v => Math.max(80, v - 10)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // 版本卡区域可折叠：折叠后只留一条紧凑版本条，把高度让给提示词
  const [foldVersions, setFoldVersions] = useState(() => {
    try { return localStorage.getItem('pv-fold-versions') === '1'; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem('pv-fold-versions', foldVersions ? '1' : '0'); } catch { /* ignore */ } }, [foldVersions]);
  const [diffMode, setDiffMode] = useState<'unified' | 'diff' | 'side'>('unified');
  const [sbsHl, setSbsHl] = useState(true);
  // 只看变更段（统一/并排共用，同一语义：跳过「未变」段）
  // 默认关闭：保持「统一=完整全文」「并排=整节点对照」的原有语义；用户开启后记忆
  const [onlyChanged, setOnlyChanged] = useState(() => {
    try { return localStorage.getItem('pv-only-changed') === '1'; } catch { return false; }
  });
  // 并排视图：每段的折叠状态；未命中时按状态给默认值（变更段展开、未变段收起）
  const [sbsOpen, setSbsOpen] = useState<Record<string, boolean>>({});
  const [showTags, setShowTags] = useState(() => {
    try { return localStorage.getItem('pv-show-tags') !== '0'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem('pv-show-lineno', showLineNo ? '1' : '0'); } catch { /* ignore */ } }, [showLineNo]);
  useEffect(() => { try { localStorage.setItem('pv-show-tags', showTags ? '1' : '0'); } catch { /* ignore */ } }, [showTags]);
  useEffect(() => { try { localStorage.setItem('pv-only-changed', onlyChanged ? '1' : '0'); } catch { /* ignore */ } }, [onlyChanged]);
  // 各版本提示词（供「复制 vN」使用）
  const [promptsByVersion, setPromptsByVersion] = useState<Record<string, Record<string, string>>>({});
  const [diffTo, setDiffTo] = useState<string>('');
  const [history, setHistory] = useState<NodeHist[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [recollecting, setRecollecting] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspect, setInspect] = useState<{ nodeCount: number; edgeCount: number; llmNodes: Array<{ id: string; name: string; type: string; prompts: Array<{ role: string; content: string }> }>; promptCount: number } | null>(null);
  const [inspectErr, setInspectErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  useEffect(() => {
    setVersions([]); setChanges({}); setSelVerId(null); setSelNodeId(null); setVerData(null); setPrevPrompts(null); setDiff(null); setHistory(null);
    api<{ workflow: unknown; versions: PwVerRow[]; changes?: Record<string, VerChange> }>(`/api/prompts/workflows/${wf.id}`)
      .then(d => {
        setVersions(d.versions);
        setChanges(d.changes ?? {});
        const first = d.versions[0];
        if (first) setSelVerId(first.id);
      })
      .catch(() => setVersions([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wf.id, reloadKey]);

  // 版本提示词 + 前一版本提示词（用于逐项变更标记）
  useEffect(() => {
    if (!selVerId) return;
    setVerLoading(true);
    api<{ version: PwVerRow; prompts: PwPromptRow[]; changeStatus: string | null }>(`/api/prompts/workflows/${wf.id}/versions/${selVerId}`)
      .then(d => {
        setVerData(d);
        const idx = versions.findIndex(v => v.id === selVerId);
        const prev = versions[idx + 1];
        if (prev) {
          api<{ prompts: PwPromptRow[] }>(`/api/prompts/workflows/${wf.id}/versions/${prev.id}`)
            .then(p => setPrevPrompts(p.prompts))
            .catch(() => setPrevPrompts(null));
        } else {
          setPrevPrompts(null);
        }
        // 默认对比：上一版本 → 当前版本；切换版本后重置，避免 from==to 显示"完全一致"
        setDiffTo(selVerId);
        setDiffFrom(prev ? prev.id : selVerId);
      })
      .catch(() => setVerData(null))
      .finally(() => setVerLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selVerId, wf.id]);

  // 版本对比时预取两侧版本提示词，供「复制 vN」使用
  useEffect(() => {
    if (tab !== 'diff') return;
    const need = [diffFrom, diffTo].filter(Boolean).filter(id => !promptsByVersion[id]);
    if (!need.length) return;
    void Promise.all(need.map(id =>
      api<{ prompts: PwPromptRow[] }>(`/api/prompts/workflows/${wf.id}/versions/${id}`)
        .then(d => {
          const map: Record<string, string> = {};
          for (const p of d.prompts ?? []) map[`${p.nodeId}/${p.role}`] = p.content;
          return [id, map] as const;
        })
        .catch(() => null),
    )).then(list => {
      const add: Record<string, Record<string, string>> = {};
      for (const x of list) if (x && !promptsByVersion[x[0]]) add[x[0]] = x[1];
      if (Object.keys(add).length) setPromptsByVersion(prev => ({ ...prev, ...add }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, diffFrom, diffTo, wf.id]);

  useEffect(() => {
    if (diffFrom && diffTo) {
      api<DiffResp>(`/api/prompts/workflows/${wf.id}/diff?from=${diffFrom}&to=${diffTo}`)
        .then(setDiff)
        .catch(() => setDiff(null));
    }
  }, [tab, diffFrom, diffTo, wf.id]);

  // 变化链要用历史接口：进详情就预取（原先只在 tab==='history' 时拉，而 tab 恒为 prompts）
  useEffect(() => {
    if (history == null) {
      api<NodeHist[]>(`/api/prompts/workflows/${wf.id}/history`)
        .then(setHistory)
        .catch(() => setHistory([]));
    }
  }, [history, wf.id]);

  // 逐项变更状态（相对前一版本）
  const statusOf = (p: PwPromptRow): 'new' | 'unchanged' | 'modified' | 'removed' | null => {
    if (!prevPrompts) return null;
    const prev = prevPrompts.find(x => x.nodeId === p.nodeId && x.role === p.role);
    if (!prev) return 'new';
    return prev.contentHash === p.contentHash ? 'unchanged' : 'modified';
  };
  const removedKeys = useMemo(() => {
    if (!prevPrompts || !verData) return new Set<string>();
    const cur = new Set(verData.prompts.map(p => `${p.nodeId}/${p.role}`));
    return new Set(prevPrompts.filter(p => !cur.has(`${p.nodeId}/${p.role}`)).map(p => `${p.nodeId}/${p.role}`));
  }, [prevPrompts, verData]);

  // 按节点聚合提示词卡片
  const nodeCards = useMemo<NodeCard[]>(() => {
    if (!verData) return [];
    const map = new Map<string, NodeCard>();
    for (const p of verData.prompts) {
      const k = p.nodeId;
      const cur = map.get(k) ?? { nodeId: p.nodeId, nodeName: p.nodeName, model: p.model, system: null, user: null };
      cur.model = cur.model ?? p.model;
      if (p.role === 'system') cur.system = p;
      else if (p.role === 'user') cur.user = p;
      map.set(k, cur);
    }
    return [...map.values()];
  }, [verData]);

  // 版本对比用：可选版本（含 from/to 的作者信息）
  const diffVersions = useMemo(() => {
    return versions.slice().sort((a, b) => b.versionNumber - a.versionNumber)
      .map(v => ({ id: v.id, versionNumber: v.versionNumber, createdByName: v.createdByName ?? '' }));
  }, [versions]);
  // 差异段数与「复制所有」文本
  const diffChanged = useMemo(() => (diff?.diffs ?? []).filter(d => d.status !== 'unchanged'), [diff]);
  const nodeDiffCount = diffChanged.length;
  const allDiffText = useMemo(
    () => diffChanged.map(d => `【${d.nodeName} · ${d.role}】\n${d.contentTo ?? d.contentFrom ?? ''}`).join('\n\n'),
    [diffChanged],
  );

  // ===== 跨版本变化链（多版本对比时，标明中间各版本改了什么） =====
  const histMap = useMemo(() => {
    const m = new Map<string, NodeHist>();
    for (const h of history ?? []) m.set(`${h.nodeId}/${h.role}`, h);
    return m;
  }, [history]);
  const rangeLo = Math.min(diff?.from.versionNumber ?? 0, diff?.to.versionNumber ?? 0);
  const rangeHi = Math.max(diff?.from.versionNumber ?? 0, diff?.to.versionNumber ?? 0);
  // 某段在 (from, to] 区间内发生变化的版本（new/modified）；不含两端相同的版本
  const chainOf = (d: DiffRow) => {
    const h = histMap.get(d.key);
    if (!h || rangeHi - rangeLo < 1) return [] as NodeHistVersion[];
    return h.versions
      .filter(v => v.versionNumber > rangeLo && v.versionNumber <= rangeHi
        && (v.status === 'modified' || v.status === 'new'))
      .sort((a, b) => a.versionNumber - b.versionNumber);
  };
  // 途经的中间版本（对比条上展示，可点进「当次改动」）
  const viaVersions = useMemo(() => (diff?.between ?? []).slice().sort((a, b) => a.versionNumber - b.versionNumber), [diff]);
  // 区间内的累计改动次数（同一段每个版本改一次算一次），用于解释「净差异 < 改动次数」
  const cumChanges = useMemo(() => {
    if (!diff) return 0;
    return diff.diffs.reduce((n, d) => n + chainOf(d).length, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff, histMap]);
  // 两端一致、但中间版本改过的段（净差异为 0，差异视图默认看不到）
  const netZeroSegs = useMemo(() => {
    if (!diff || rangeHi - rangeLo < 1) return [] as DiffRow[];
    return diff.diffs.filter(d => d.status === 'unchanged' && chainOf(d).length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff, histMap]);

  // 跳到「某版本相对上一版本」的对比
  const jumpToVersion = (versionNumber: number) => {
    const asc = versions.slice().sort((a, b) => a.versionNumber - b.versionNumber);
    const idx = asc.findIndex(v => v.versionNumber === versionNumber);
    if (idx < 0) return;
    const target = asc[idx];
    const prev = idx > 0 ? asc[idx - 1] : null;
    setDiffFrom(prev ? prev.id : target.id);
    setDiffTo(target.id);
    setSelVerId(target.id);
  };

  // 统一视图：当前版本全文（去掉「已删除」段）；「只看变更段」时跳过未变段
  const unifiedSegs = useMemo(() => (diff?.diffs ?? [])
    .filter(d => d.status !== 'removed' && (!onlyChanged || d.status !== 'unchanged')), [diff, onlyChanged]);
  const unifiedTotal = useMemo(() => (diff?.diffs ?? []).filter(d => d.status !== 'removed').length, [diff]);

  // 统一视图滚动跟随：以「段头越过吸顶节点条」判定当前阅读位置
  useEffect(() => {
    if (diffMode !== 'unified') return;
    const box = tabBodyRef.current;
    if (!box) return;
    let raf = 0;
    const pick = () => {
      // 吸顶头（对比条 + 节点条）实际高度，随窗口宽度换行会变，所以每次实测
      const headH = stickyHeadRef.current?.getBoundingClientRect().height ?? 56;
      // 阈值比跳转落点(头高+8)再宽 8px，避免刚跳过去时高亮慢一拍
      const line = box.getBoundingClientRect().top + headH + 16;
      let best: string | null = null;
      for (const [nodeId, el] of nodeAnchors.current) {
        if (el.getBoundingClientRect().top <= line) best = nodeId;
      }
      // 滚到底部时最后一段无法顶到吸顶条，直接判为最后一个节点
      if (nodeAnchors.current.size && box.scrollTop + box.clientHeight >= box.scrollHeight - 8) {
        best = [...nodeAnchors.current.keys()].pop() ?? best;
      }
      setActNodeId(prev => (prev === best ? prev : best));
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; pick(); });
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    pick();
    return () => {
      box.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffMode, unifiedSegs.length, wf.id]);

  // 统一视图点节点 → 滚到该节点段首；该节点被「只看变更段」过滤掉时给出提示
  const gotoNode = (nodeId: string) => {
    setActNodeId(nodeId);
    const el = nodeAnchors.current.get(nodeId);
    const box = tabBodyRef.current;
    if (el && box) {
      // 手动算偏移：吸顶头高度 + 8px 余量，避免被对比条盖住
      const headH = stickyHeadRef.current?.getBoundingClientRect().height ?? 56;
      const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.scrollTo({ top: box.scrollTop + delta - headH - 8, behavior: 'smooth' });
      setActionMsg(null);
    } else {
      setActionMsg('该节点在当前过滤条件下没有可显示的提示词段（关掉「只看变更段」可查看全部）');
    }
  };
  // 并排视图：全部节点逐段对照；节点条点了某节点时只看该节点
  const sideSegs = useMemo(() => {
    const list = (diff?.diffs ?? []).filter(d => !onlyChanged || d.status !== 'unchanged');
    return selNodeId ? list.filter(d => d.nodeId === selNodeId) : list;
  }, [diff, onlyChanged, selNodeId]);

  // 并排视图的行配对：有行级 diff 用它，否则左右按行号对齐整段
  const sbsRows = (d: DiffRow): Array<{ type: 'same' | 'added' | 'removed'; left: string | null; right: string | null; lnL: number | null; lnR: number | null }> => {
    if (d.diff && d.diff.length) {
      return d.diff.map(l => ({
        type: l.type,
        left: l.type === 'added' ? null : l.text,
        right: l.type === 'removed' ? null : l.text,
        lnL: l.fromLn ?? null,
        lnR: l.toLn ?? null,
      }));
    }
    const L = (d.contentFrom ?? '').split('\n');
    const R = (d.contentTo ?? '').split('\n');
    if (d.status === 'added') return R.map((t, i) => ({ type: 'added' as const, left: null, right: t, lnL: null, lnR: i + 1 }));
    if (d.status === 'removed') return L.map((t, i) => ({ type: 'removed' as const, left: t, right: null, lnL: i + 1, lnR: null }));
    const n = Math.max(L.length, R.length);
    return Array.from({ length: n }, (_, i) => ({
      type: 'same' as const,
      left: i < L.length ? L[i] : null,
      right: i < R.length ? R[i] : null,
      lnL: i < L.length ? i + 1 : null,
      lnR: i < R.length ? i + 1 : null,
    }));
  };

  const segStatus = (d: DiffRow): string => {
    if (d.status === 'modified') return `修改 +${d.addedCount ?? 0} −${d.removedCount ?? 0}`;
    return STATUS_META[d.status]?.label ?? d.status;
  };

  // 节点页签上的变化标记：统计该节点内变化的 System/User 提示词项数
  const nodeTone = (c: NodeCard): { tone: 'same' | 'mod' | 'new'; count: number } => {
    const sts = [c.system, c.user].filter((p): p is PwPromptRow => !!p).map(p => statusOf(p));
    const mod = sts.filter(s => s === 'modified').length;
    const nw = sts.filter(s => s === 'new').length;
    const count = mod + nw;
    return { tone: mod ? 'mod' : nw ? 'new' : 'same', count };
  };

  const verLabel = (v: PwVerRow) => `v${v.versionNumber}`;

  // 版本卡片悬浮说明：与上一版本相比哪些节点/角色的提示词有变化
  const changeTitle = (v: PwVerRow, i: number) => {
    const base = v.publishDescription ? `v${v.versionNumber}：${v.publishDescription}` : `v${v.versionNumber}`;
    const ch = changes[v.id];
    if (!ch || ch.status === 'first') return base;
    if (ch.status === 'unchanged') return `${base}\n与上一版本相比：提示词无变化`;
    const prev = versions[i + 1];
    const lines = ch.items.map(it => `${it.nodeName} · ${it.role === 'system' ? 'System' : 'User'} ${it.status === 'new' ? '新增' : it.status === 'modified' ? '修改' : '移除'}`);
    return `${base}\n相对 ${prev ? verLabel(prev) : '上一版本'} 变更 ${ch.changed} 项：\n${lines.join('\n')}`;
  };

  // 卡片逐行展示 System / User 的变更状态（tone 决定颜色）
  const roleState = (ch: VerChange | undefined, role: 'system' | 'user'): { tone: 'none' | 'first' | 'same' | 'new' | 'mod' | 'del'; text: string } => {
    if (!ch) return { tone: 'none', text: '—' };
    const total = role === 'system' ? ch.systemTotal : ch.userTotal;
    if (!total) return { tone: 'none', text: '无此项' };
    if (ch.status === 'first') return { tone: 'first', text: '初始' };
    const its = ch.items.filter(i => i.role === role);
    if (!its.length) return { tone: 'same', text: '' };
    const n = (s: string) => its.filter(i => i.status === s).length;
    const parts: string[] = [];
    if (n('removed')) parts.push(`移除 ${n('removed')}`);
    if (n('modified')) parts.push(`修改 ${n('modified')}`);
    if (n('new')) parts.push(`新增 ${n('new')}`);
    const tone = n('removed') ? 'del' : n('modified') ? 'mod' : 'new';
    return { tone, text: parts.join(' · ') };
  };

  const jumpDiff = () => {
    const idx = versions.findIndex(v => v.id === selVerId);
    const prev = idx >= 0 ? versions[idx + 1] : null;
    if (prev && selVerId) { setDiffFrom(prev.id); setDiffTo(selVerId); }
    setDiffMode('diff');
  };

  // 重新采集本工作流：忽略增量标记，刷新全部已发布版本（发布新提示词后使用）
  const doRecollect = async () => {
    if (recollecting) return;
    setRecollecting(true);
    setActionMsg(null);
    try {
      const r = await api<{ versions: number; llmNodes: number; prompts: number }>(`/api/prompts/workflows/${wf.id}/collect`, { method: 'POST' });
      setActionMsg(`已重新采集：${r.versions} 个版本 · ${r.llmNodes} 个 LLM 节点 · ${r.prompts} 条提示词`);
      setInspect(null);
      setHistory(null);
      setReloadKey(k => k + 1);
      props.onChanged?.();
    } catch (e: any) {
      setActionMsg(`重新采集失败：${e?.message ?? e}`);
    } finally {
      setRecollecting(false);
    }
  };

  // 只读检查 2.0 平台当前画布 DSL（不写平台），用于定位“平台有提示词但采集不到”
  const doInspect = async () => {
    if (inspecting) return;
    setInspecting(true);
    setInspectErr(null);
    setInspect(null);
    try {
      const r = await api<{ nodeCount: number; edgeCount: number; llmNodes: Array<{ id: string; name: string; type: string; prompts: Array<{ role: string; content: string }> }>; promptCount: number }>(`/api/prompts/workflows/${wf.id}/inspect`);
      setInspect(r);
    } catch (e: any) {
      setInspectErr(e?.message ?? '检查失败');
    } finally {
      setInspecting(false);
    }
  };

  return (
    <div className="pv-detail-inner">
      <div className="pv-detail-head">
        <div>
          <div className="pv-detail-name">{wf.name}</div>
          <div className="pv-detail-code">
            {wf.code || '（无编码）'} · 共 {wf.collectedVersions} 个版本 · {wf.llmNodeCount} 个 LLM 节点 · {wf.promptCount ?? 0} 条提示词
          </div>
        </div>
        <div className="pv-detail-side">
          <div className="pv-detail-actions">
            <button className="btn btn-outline btn-sm" onClick={doRecollect} disabled={recollecting || inspecting} title="忽略增量标记，重新拉取本工作流全部已发布版本的提示词">
              {recollecting ? <Spinner /> : '重新采集'}
            </button>
            <button className="btn btn-outline btn-sm" onClick={doInspect} disabled={inspecting || recollecting} title="只读读取 2.0 当前画布 DSL，检查 LLM 节点与 System/User 提示词（不修改平台）">
              {inspecting ? <Spinner /> : '检查画布'}
            </button>
          </div>
        </div>
      </div>

      {actionMsg && <div className="pv-actionmsg">{actionMsg}</div>}
      {inspectErr && <div className="pv-actionmsg pv-actionmsg-err">检查画布失败：{inspectErr}</div>}
      {inspect && (
        <div className="pv-inspect">
          <div className="pv-inspect-head">
            <b>2.0 平台当前画布</b>
            <span className="pv-muted">{inspect.nodeCount} 个节点 · {inspect.edgeCount} 条连线 · {inspect.llmNodes.length} 个 LLM 节点 · {inspect.promptCount} 条 System/User 提示词</span>
            <button className="pv-link" onClick={() => setInspect(null)}>关闭</button>
          </div>
          {inspect.llmNodes.length === 0 && (
            <div className="pv-inspect-empty">
              平台当前画布未发现 LLM 节点或 System/User 提示词。若刚在 2.0 画布新增提示词，请先点击发布，再执行「重新采集」；未发布的草稿内容不会出现在版本采集中。
            </div>
          )}
          {inspect.llmNodes.map(n => (
            <div key={n.id} className="pv-inspect-node">
              <div className="pv-inspect-node-head">
                <span className="pv-node-name">{n.name || n.id}</span>
                <span className="pv-node-model">{n.type}</span>
              </div>
              {n.prompts.length === 0 && <div className="pv-inspect-empty">该节点未发现 System/User 提示词</div>}
              {n.prompts.map((p, i) => (
                <div key={i} className="pv-inspect-prompt">
                  <span className="pv-hist-role">{p.role === 'system' ? 'System' : 'User'}</span>
                  <span className="pv-inspect-len">{p.content.length} 字</span>
                  <pre className="pv-pre">{renderPromptText(p.content.slice(0, 600))}{p.content.length > 600 ? '\n…' : ''}</pre>
                </div>
              ))}
            </div>
          ))}
          {inspect.llmNodes.length > 0 && wf.promptCount === 0 && (
            <div className="pv-inspect-empty">当前画布存在提示词但采集版本中没有：通常说明画布内容尚未发布，发布后点「重新采集」即可。</div>
          )}
        </div>
      )}

      {/* 版本条（紧凑横排，替代大卡片） */}
      <div className={`pv2-vstrip${foldVersions ? ' pv2-vstrip-fold' : ''}`}>
        <div className="pv2-vsh">
          <span className="pv2-vsh-lb">版本（{versions.length}）{foldVersions ? '' : ' · 点击切换'}</span>
          <span className="pv2-vsh-note">{versions[0] ? `v${versions[0].versionNumber} 为最新` : ''}</span>
          <button className="pv2-vfold" onClick={() => setFoldVersions(v => !v)}
            aria-label={foldVersions ? '展开版本卡' : '折叠版本卡'} aria-expanded={!foldVersions}
            title={foldVersions ? '展开版本卡（显示提交人/时间/变更数）' : '折叠版本卡，把高度让给提示词'}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d={foldVersions ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6'} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        {foldVersions ? (
          <div className="pv2-vmini">
            {versions.map((v, i) => {
              const mod = changes[v.id]?.status === 'modified';
              return (
                <button key={v.id} className={`pv2-vmini-c${v.id === selVerId ? ' on' : ''}`}
                  onClick={() => setSelVerId(v.id)} title={changeTitle(v, i)}>
                  {verLabel(v)}
                  {mod && <i className="pv2-vmini-d" aria-hidden="true" />}
                </button>
              );
            })}
            {versions.length === 0 && <span className="pv-empty-sm">尚无已采集版本</span>}
          </div>
        ) : (
        <div className="pv2-vrow">
        {versions.map((v, i) => {
          const isSel = v.id === selVerId;
          const ch = changes[v.id];
          return (
            <button key={v.id} className={`pv2-vcard ${isSel ? 'on' : ''}`}
              onClick={() => setSelVerId(v.id)} title={changeTitle(v, i)}>
              <div className="pv2-vt">
                <span className="pv2-vn">{verLabel(v)}</span>
                {i === 0 && <span className="pv2-vlatest">最新</span>}
                {ch?.status === 'modified' && <span className="pv2-chg">改{ch.changed}</span>}
              </div>
              <div className="pv2-rl"><span className={`pv2-rd ${ch?.status === 'modified' ? 'm' : 's'}`} />System</div>
              <div className="pv2-rl"><span className={`pv2-rd ${ch?.status === 'modified' ? 'm' : 'u'}`} />User</div>
              <div className="pv2-ft">
                <span>{v.llmNodeCount > 0 ? `${v.llmNodeCount} 节点` : '—'}{v.promptCount > 0 ? ` · ${v.promptCount} 条` : ''}</span>
              </div>
              <div className="pv2-ft2">
                <span className={`pv2-who${v.createdByName ? '' : ' pv2-who-none'}`} title={v.createdByName ? `提交人：${v.createdByName}` : '历史遗留版本（平台已删除该用户）'}>
                  {v.createdByName && (
                    <i className="pv2-av" aria-hidden="true">
                      <svg width="8" height="8" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="2.4" /><path d="M4.5 20c1.6-3.6 4.2-5.4 7.5-5.4s5.9 1.8 7.5 5.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                    </i>
                  )}
                  {v.createdByName || '历史遗留'}
                </span>
                {v.createdAt && (
                  <span className="pv2-when" title={`提交时间：${fmtTime(v.createdAt)}`}>
                    {fmtTime(v.createdAt).slice(0, 11)}
                  </span>
                )}
              </div>
            </button>
          );
        })}
        {versions.length === 0 && <div className="pv-empty-sm" style={{ padding: 8 }}>尚无已采集版本</div>}
        </div>
        )}
      </div>

      {(
        <div className="pv-tab-body" ref={tabBodyRef}
          style={{
            ['--pv2-fs' as string]: `${(10.5 * promptScale / 100).toFixed(2)}px`,
            ['--pv2-lns' as string]: `${Math.round(26 * promptScale / 100)}px`,
          } as React.CSSProperties}>
          <div className="pv2-stickyhead" ref={stickyHeadRef}>
          <div className="pv2-cmp">
            <span className="pv2-lb">对比</span>
            <select className="pv2-sel" value={diffFrom} onChange={e => setDiffFrom(e.target.value)}>
              {versions.map(v => <option key={v.id} value={v.id}>{verLabel(v)}</option>)}
            </select>
            <span className="pv2-ar">→</span>
            <select className="pv2-sel" value={diffTo} onChange={e => setDiffTo(e.target.value)}>
              {versions.map(v => <option key={v.id} value={v.id}>{verLabel(v)}</option>)}
            </select>
            {diff && (
              <>
                <span className="pv2-sc2 pv2-cm">修改&nbsp;{diff.summary.modified}</span>
                <span className="pv2-sc2 pv2-ca">新增&nbsp;{diff.summary.added}</span>
                <span className="pv2-sc2 pv2-cd">删除&nbsp;{diff.summary.removed}</span>
                <span className="pv2-sc2 pv2-cu">未变&nbsp;{diff.summary.unchanged}</span>
                {viaVersions.length > 0 && (
                  <span className="pv2-via">
                    <span className="pv2-via-lb">途经</span>
                    {viaVersions.length <= 5 ? viaVersions.map(v => (
                      <button key={v.id} className="pv2-via-v"
                        title={`v${v.versionNumber} · ${v.createdByName || '历史遗留'} · 点击查看当次改动`}
                        onClick={() => jumpToVersion(v.versionNumber)}>v{v.versionNumber}</button>
                    )) : (
                      <select className="pv2-via-sel" value="" title="跳到某个中间版本的「当次改动」"
                        onChange={e => { const n = Number(e.target.value); if (n) jumpToVersion(n); e.currentTarget.value = ''; }}>
                        <option value="">{viaVersions.length} 个版本…</option>
                        {viaVersions.map(v => (
                          <option key={v.id} value={v.versionNumber}>v{v.versionNumber} · {v.createdByName || '历史遗留'}</option>
                        ))}
                      </select>
                    )}
                    <span className="pv2-via-n" title="同一段每被改一次算一次；净差异（修改数）只比较两端">累计改动 {cumChanges} 处</span>
                  </span>
                )}
              </>
            )}
            <span style={{ marginLeft: 'auto' }} />
            <span className="pv2-vtabs" role="tablist" aria-label="视图切换">
              <button role="tab" aria-selected={diffMode === 'unified'} className={diffMode === 'unified' ? 'on' : ''} onClick={() => setDiffMode('unified')} title="查看当前版本完整提示词">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="4" y="3.5" width="16" height="17" rx="2.5" stroke="currentColor" strokeWidth="1.8"/><path d="M8 9h8M8 13h8M8 17h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                统一
              </button>
              <button role="tab" aria-selected={diffMode === 'diff'} className={diffMode === 'diff' ? 'on' : ''} onClick={() => setDiffMode('diff')} title="逐行对比两个版本">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M9 4v16M15 4v16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M4 8h3M4 16h3M17 8h3M17 16h3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                差异
              </button>
              <button role="tab" aria-selected={diffMode === 'side'} className={diffMode === 'side' ? 'on' : ''} onClick={() => setDiffMode('side')} title="左右两版并排对照">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="7.5" height="16" rx="1.8" stroke="currentColor" strokeWidth="1.8"/><rect x="13.5" y="4" width="7.5" height="16" rx="1.8" stroke="currentColor" strokeWidth="1.8"/></svg>
                并排
              </button>
            </span>
          </div>
          {/* LLM 节点条：统一视图=目录（点击滚动定位、滚动跟随高亮）；差异/并排=节点过滤 */}
          {(nodeCards.length > 0 || !!diff) && (
            <div className={`pv2-nodes${diffMode === 'unified' ? ' pv2-nodes-dir' : ''}`}>
              <div className="pv2-nodes-chips">
              {diffMode !== 'unified' && (
                <button className={`pv2-nd ${selNodeId === null ? 'on' : ''}`} onClick={() => setSelNodeId(null)} title="不按节点过滤">
                  <span className="pv2-d" />全部
                </button>
              )}
              {nodeCards.map(n => {
                const ns = nodeTone(n);
                const active = diffMode === 'unified' ? actNodeId === n.nodeId : selNodeId === n.nodeId;
                return (
                  <button key={n.nodeId} className={`pv2-nd ${active ? 'on' : ''}`}
                    onClick={() => diffMode === 'unified' ? gotoNode(n.nodeId) : setSelNodeId(selNodeId === n.nodeId ? null : n.nodeId)}
                    title={diffMode === 'unified' ? `${n.nodeName}（跳到该节点）` : `${n.nodeName}（再次点击取消过滤）`}>
                    <span className={`pv2-d ${ns.tone === 'mod' ? 'm' : ns.tone === 'new' ? 'n' : ''}`} />
                    {n.nodeName}
                    {n.system && <span className="pv2-mi pv2-mi-s">S</span>}
                    {n.user && <span className="pv2-mi pv2-mi-u">U</span>}
                  </button>
                );
              })}
              </div>
              <span className="pv-zoom" role="group" aria-label="提示词字号">
                <button className="pv-zoom-btn" disabled={promptScale <= 80}
                  onClick={() => setPromptScale(v => Math.max(80, v - 10))}
                  title="缩小提示词字号（⌘/Ctrl + −）" aria-label="缩小字号">A−</button>
                <button className="pv-zoom-val" onClick={() => setPromptScale(100)}
                  title={`当前 ${promptScale}% · 点击恢复 100%`} aria-label={`提示词字号 ${promptScale}%，点击恢复 100%`}>{promptScale}%</button>
                <button className="pv-zoom-btn" disabled={promptScale >= 160}
                  onClick={() => setPromptScale(v => Math.min(160, v + 10))}
                  title="放大提示词字号（⌘/Ctrl + +）" aria-label="放大字号">A+</button>
              </span>
              <span className="pv2-switches pv2-nodes-sw">
                <label className="pv2-sw" title={`只显示相对 v${diff?.from.versionNumber ?? '—'} 有变更的段；关掉可看全部`}><input type="checkbox" checked={onlyChanged} onChange={e => setOnlyChanged(e.target.checked)} style={{display:'none'}} /><i style={{background: onlyChanged ? '#16a34a' : '#cbd5e1'}} />只看变更段</label>
                <label className="pv2-sw"><input type="checkbox" checked={showLineNo} onChange={e => setShowLineNo(e.target.checked)} style={{display:'none'}} /><i style={{background: showLineNo ? '#16a34a' : '#cbd5e1'}} />行号</label>
                <label className="pv2-sw"><input type="checkbox" checked={showTags} onChange={e => setShowTags(e.target.checked)} style={{display:'none'}} /><i style={{background: showTags ? '#16a34a' : '#cbd5e1'}} />标签</label>
              </span>
            </div>
          )}
          </div>

          {diffMode === 'unified' && (
            <>
              {unifiedSegs.length === 0 && (
                <div className="pv-empty">
                  <div className="pv-empty-title">
                    {unifiedTotal === 0
                      ? (diff && diff.summary.removed > 0
                        ? `这 ${diff.summary.removed} 段提示词已在 v${diff.to.versionNumber} 被删除，切到「差异」可看原文`
                        : '当前版本没有提示词')
                      : onlyChanged
                        ? `v${diff?.to.versionNumber} 相对 v${diff?.from.versionNumber} 没有提示词变化`
                        : '没有可显示的提示词段'}
                  </div>
                  {unifiedTotal > 0 && onlyChanged && <p>共 {unifiedTotal} 段提示词均未变更，关掉「只看变更段」可查看全部。</p>}
                </div>
              )}
              {unifiedSegs.map((d, di) => {
                const isAnchor = unifiedSegs.findIndex(x => x.nodeId === d.nodeId) === di;
                return (
                <div key={`u-${d.key}`}
                  ref={el => { if (isAnchor) { if (el) nodeAnchors.current.set(d.nodeId, el); else nodeAnchors.current.delete(d.nodeId); } }}
                  className={`pv2-seg-wrap${isAnchor ? ' pv2-seg-anchor' : ''}`}
                  data-node-id={d.nodeId}>
                  <div className="pv2-ph2">
                    <span className="pv2-nm">{d.nodeName}</span>
                    <span className={`pv2-pill ${d.role === 'system' ? 'pv2-s' : 'pv2-u'}`}>{d.role === 'system' ? 'SYSTEM' : 'USER'}</span>
                    <span className="pv2-pill pv2-c">v{diff?.to.versionNumber}{(d.contentTo ?? '').length ? ` · ${(d.contentTo ?? '').length} 字` : ''}</span>
                    {d.status !== 'unchanged' && <span className="pv2-pill pv2-chg">{segStatus(d)}</span>}
                    <span style={{ flex: 1 }} />
                    {di === 0 && <span className="pv2-segcount">变更 {diffChanged.length} / 共 {unifiedTotal} 段</span>}
                    <div className="pv2-copywrap">
                      <button onClick={() => { void navigator.clipboard.writeText(d.contentTo ?? ''); }}>复制提示词</button>
                    </div>
                  </div>
                  <div className="pv2-seg">
                    {(d.contentTo ?? '').split('\n').map((line, li) => (
                      <div key={li} className="pv2-dl pv2-same">
                        {showLineNo && <span className="pv2-ln">{li + 1}</span>}
                        <span className="pv2-tx">{line ? renderPromptText(line) : ' '}</span>
                      </div>
                    ))}
                  </div>
                </div>
                );
              })}
            </>
          )}

          {/* 并排模式：全部节点逐段对照（整节点列表，不再只对照当前节点） */}
          {diffMode === 'side' && diff && (
            <div className="pv2-sbswrap">
              <div className="pv2-sbsbar">
                <span className="pv2-sbsbar-nm">并排对照</span>
                <span className="pv2-sbsbar-chg">{sideSegs.length} 段</span>
                {selNodeId && <span className="pv2-sbsbar-filter">只看节点 · 点「全部」取消</span>}
                <span className="pv2-sbsbar-acts">
                  <label className="pv2-sw"><input type="checkbox" checked={sbsHl} onChange={e => setSbsHl(e.target.checked)} style={{ display: 'none' }} /><i style={{ background: sbsHl ? '#16a34a' : '#cbd5e1' }} />高亮差异</label>
                  <span className="pv2-sbsbar-tip">左 v{diff.from.versionNumber} · 右 v{diff.to.versionNumber}</span>
                </span>
              </div>

              {/* 版本头：两栏对齐，全局只渲染一次 */}
              <div className="pv2-sbshead2">
                <div className="pv2-sbshead2-l">v{diff.from.versionNumber} · {diff.from.createdByName || '历史遗留'}{diff.from.createdAt ? ` · ${fmtTime(diff.from.createdAt)}` : ''}</div>
                <div className="pv2-sbshead2-r">v{diff.to.versionNumber} · {diff.to.createdByName || '历史遗留'}{diff.to.createdAt ? ` · ${fmtTime(diff.to.createdAt)}` : ''}</div>
              </div>

              {sideSegs.length === 0 && (
                <div className="pv-empty">
                  <div className="pv-empty-title">{onlyChanged ? '两个版本没有提示词变化' : '没有可对照的提示词段'}</div>
                  {onlyChanged && <p>关掉「只看变更段」可逐段对照全部提示词。</p>}
                </div>
              )}

              {sideSegs.map(d => {
                const open = sbsOpen[d.key] ?? d.status !== 'unchanged';
                const rows = sbsRows(d);
                const changedRows = rows.filter(r => r.type !== 'same').length;
                return (
                  <div key={d.key} className={`pv2-sbsseg pv2-sbsseg-${d.status}`}>
                    <div className="pv2-sbsseg-h">
                      <button className="pv2-sbsseg-tg" onClick={() => setSbsOpen(s => ({ ...s, [d.key]: !open }))}
                        title={open ? '收起本段' : '展开本段'} aria-expanded={open}>
                        <i className={`pv2-sbsseg-ar ${open ? 'on' : ''}`}>▸</i>
                        <span className="pv2-sbsseg-nm">{d.nodeName}</span>
                        <span className={`pv2-pill ${d.role === 'system' ? 'pv2-s' : 'pv2-u'}`}>{d.role === 'system' ? 'SYSTEM' : 'USER'}</span>
                        <span className={`pv2-pill pv2-sbsseg-st pv2-st-${d.status}`}>{segStatus(d)}</span>
                        <span className="pv2-sbsseg-cnt">{rows.length} 行{changedRows ? ` · 变更 ${changedRows}` : ''}</span>
                      </button>
                      <span style={{ flex: 1 }} />
                      <span className="pv2-sbsseg-copy" role="button" tabIndex={0}
                        onClick={() => { void navigator.clipboard.writeText(d.contentTo ?? ''); }}
                        onKeyDown={e => { if (e.key === 'Enter') void navigator.clipboard.writeText(d.contentTo ?? ''); }}
                        title="复制本段当前版本内容">复制</span>
                    </div>
                    {open && (
                      <div className="pv2-sbsgrid">
                        {rows.map((r, i) => (
                          <div key={i} className={`pv2-sbsline ${sbsHl && r.type !== 'same' ? `pv2-sbsline-${r.type}` : ''}`}>
                            <div className="pv2-sbscell pv2-sbscell-l">
                              <span className="pv2-sbsln">{r.lnL ?? ''}</span>
                              <span className="pv2-sbstext">{sbsHl && r.type === 'removed' ? <mark>{r.left}</mark> : (r.left ?? '')}</span>
                            </div>
                            <div className="pv2-sbscell pv2-sbscell-r">
                              <span className="pv2-sbsln">{r.lnR ?? ''}</span>
                              <span className="pv2-sbstext">{sbsHl && r.type === 'added' ? <mark>{r.right}</mark> : (r.right ?? '')}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {diffMode === 'diff' && diff && (
          <>
          {diffChanged.filter(d => !selNodeId || d.nodeId === selNodeId).map(d => (
            <div key={d.key} className={`pv-node pv-diff-node pv-diff-${d.status}`}>
              <div className="pv-node-head">
                <span className="pv-node-name">{d.nodeName}</span>
                <span className={`pv-role-badge pv-role-${d.role}`}>{d.role === 'system' ? 'System' : 'User'}</span>
                <span className={`pv-ver-badge ${STATUS_META[d.status].cls}`}>{STATUS_META[d.status].label}</span>
                {d.status === 'modified' && (
                  <span className="pv-diff-counts">
                    <i className="pv-dc-add">+{d.addedCount ?? 0}</i>
                    <i className="pv-dc-del">−{d.removedCount ?? 0}</i>
                  </span>
                )}
                {(() => {
                  const ch = chainOf(d);
                  if (!ch.length) return null;
                  return (
                    <span className="pv2-chain" title="该段在对比区间内的修改记录（点版本看当次改动）">
                      {ch.map(v => (
                        <button key={v.versionNumber} className={`pv2-chain-v pv2-chain-${v.status}`}
                          title={`v${v.versionNumber} ${v.status === 'new' ? '新增' : '修改'} · 点击查看当次改动`}
                          onClick={() => jumpToVersion(v.versionNumber)}>v{v.versionNumber}</button>
                      ))}
                    </span>
                  );
                })()}
                <span style={{ flex: 1 }} />
                {/* 行级差异的版本与作者标识 */}
                <span className="pv-diff-side-label pv-side-from">
                  v{diff.from.versionNumber} · {diff.from.createdByName || '历史遗留'}
                </span>
                <span className="pv-diff-side-arrow">→</span>
                <span className="pv-diff-side-label pv-side-to">
                  v{diff.to.versionNumber} · {diff.to.createdByName || '历史遗留'}
                </span>
                <CopyMenu
                  disabled={false}
                  items={[
                    { key: 'cur', label: '复制提示词', hint: '本段当前内容', text: d.contentTo ?? '' },
                    { key: 'sep' },
                    { key: 'all', label: '复制所有', hint: `全部 ${nodeDiffCount} 段差异`, text: allDiffText },
                    ...(diffVersions.length ? [{ key: 'sep' as const }] : []),
                    ...diffVersions.map(v => ({
                      key: `v-${v.id}`, label: `复制 v${v.versionNumber}`,
                      hint: v.createdByName || '', text: (promptsByVersion[v.id] ?? {})[d.key] ?? '',
                    })),
                  ]}
                />
              </div>

              {d.status === 'modified' && d.diff && (
                <div className="pv-diff-lines">
                  {d.diff.map((l, i) => (
                    <div key={i} className={`pv2-dl pv2-${l.type}`}>
                      {showTags && (
                        <span className={`pv2-tagc ${l.type === 'same' ? 'pv2-is-same' : ''}`}>
                          <span className={`pv2-tag pv2-${l.type === 'added' ? 'add' : l.type === 'removed' ? 'del' : 'same'}`}>
                            <i className="pv2-tag-ico" aria-hidden="true" />
                            {l.type === 'added' ? `新增 · v${diff.to.versionNumber}`
                              : l.type === 'removed' ? `删除 · v${diff.from.versionNumber}`
                              : '未变'}
                          </span>
                        </span>
                      )}
                      {showLineNo && <span className="pv2-ln">{l.fromLn ?? ''}</span>}
                      {showLineNo && <span className="pv2-ln">{l.toLn ?? ''}</span>}
                      <span className="pv2-mk">{l.type === 'added' ? '+' : l.type === 'removed' ? '−' : ' '}</span>
                      <span className="pv2-tx">{l.text ? renderPromptText(l.text) : ' '}</span>
                    </div>
                  ))}
                </div>
              )}

              {d.status === 'added' && (
                <>
                  <div className="pv-diff-added-banner">新增于 v{diff.to.versionNumber}（{diff.to.createdByName || '历史遗留'}）</div>
                  <pre className="pv-pre">{renderPromptText(d.contentTo ?? '')}</pre>
                </>
              )}
              {d.status === 'removed' && (
                <>
                  <div className="pv-diff-removed-banner">已于 v{diff.to.versionNumber} 删除（原属 v{diff.from.versionNumber} · {diff.from.createdByName || '历史遗留'}）</div>
                  <pre className="pv-pre pv-pre-removed">{renderPromptText(d.contentFrom ?? '')}</pre>
                </>
              )}
            </div>
          ))}
          {netZeroSegs.length > 0 && (
            <div className="pv2-netzero">
              <div className="pv2-netzero-h">
                跨版本提示：{netZeroSegs.length} 段在中间版本改过，但两端内容一致（净差异 0，所以上面没有它们的行）
              </div>
              {netZeroSegs.map(d => (
                <div key={`nz-${d.key}`} className="pv2-netzero-row">
                  <span className="pv2-netzero-nm">{d.nodeName}</span>
                  <span className={`pv2-pill ${d.role === 'system' ? 'pv2-s' : 'pv2-u'}`}>{d.role === 'system' ? 'SYSTEM' : 'USER'}</span>
                  <span className="pv2-netzero-tip">两端一致 · 中间改过：</span>
                  <span className="pv2-chain">
                    {chainOf(d).map(v => (
                      <button key={v.versionNumber} className={`pv2-chain-v pv2-chain-${v.status}`}
                        title={`v${v.versionNumber} ${v.status === 'new' ? '新增' : '修改'} · 点击查看当次改动`}
                        onClick={() => jumpToVersion(v.versionNumber)}>v{v.versionNumber}</button>
                    ))}
                  </span>
                  <span className="pv2-netzero-tip2">点版本可看当次改了什么</span>
                </div>
              ))}
            </div>
          )}
          </>
          )}
        </div>
      )}

    </div>
  );
}

// ============ 子组件 ============
/** 节点提示词阅读器：System / User 页签切换（长文本一次只占一块区域），带逐项变更标记 */
function NodePrompts(props: {
  system: PwPromptRow | null;
  user: PwPromptRow | null;
  statusOf: (p: PwPromptRow) => 'new' | 'unchanged' | 'modified' | 'removed' | null;
  onJumpDiff: () => void;
}) {
  const [role, setRole] = useState<'system' | 'user'>('system');
  const [open, setOpen] = useState(false);
  const roles = useMemo(() => {
    const list: Array<{ role: 'system' | 'user'; label: string; prompt: PwPromptRow }> = [];
    if (props.system) list.push({ role: 'system', label: 'System', prompt: props.system });
    if (props.user) list.push({ role: 'user', label: 'User', prompt: props.user });
    return list;
  }, [props.system, props.user]);
  if (roles.length === 0) {
    return <div className="pv-pb pv-pb-none"><div className="pv-pb-head"><span className="pv-pb-label">该版本无提示词</span></div></div>;
  }
  const cur = roles.find(r => r.role === role) ?? roles[0];
  const status = props.statusOf(cur.prompt);
  const long = cur.prompt.contentLen > 480;
  const varCount = countPromptVars(cur.prompt.content);
  return (
    <div className="pv-node-prompts">
      {roles.length > 1 ? (
        <div className="pv-roles" role="tablist" aria-label="提示词角色">
          {roles.map(r => {
            const st = props.statusOf(r.prompt);
            return (
              <button key={r.role} role="tab" aria-selected={cur.role === r.role}
                className={cur.role === r.role ? 'active' : ''}
                onClick={() => { setRole(r.role); setOpen(false); }}>
                {r.label}
                <span className="pv-role-len">{r.prompt.contentLen} 字</span>
                {st && st !== 'unchanged' && (
                  <span className={`pv-ver-badge ${STATUS_META[st].cls}`}>{STATUS_META[st].label}</span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="pv-pb-head pv-pb-head-plain">
          <span className="pv-pb-label">{cur.label} 提示词</span>
          {status && status !== 'unchanged' && (
            <span className={`pv-ver-badge ${STATUS_META[status].cls}`}>{STATUS_META[status].label}</span>
          )}
        </div>
      )}
      <div className="pv-reader-head">
        <span className="pv-pb-len">{cur.label} · {cur.prompt.contentLen} 字</span>
        {varCount > 0 && <span className="pv-var-count"><span className="pv-var-ico">{'{}'}</span>{varCount} 个变量</span>}
        <span className="pv-pb-spacer" />
        {(status === 'modified' || status === 'new') && <button className="pv-link" onClick={props.onJumpDiff}>与上一版本对比</button>}
        {long && <button className="pv-link" onClick={() => setOpen(o => !o)}>{open ? '收起' : '展开全部'}</button>}
        <button className="pv-link" onClick={() => copyText(cur.prompt.content)}>复制</button>
      </div>
      <pre className={`pv-pre pv-reader ${open ? 'pv-reader-open' : ''}`}>{renderPromptText(cur.prompt.content)}</pre>
    </div>
  );
}

function NodeHistoryRow(props: { n: NodeHist; versions: PwVerRow[] }) {
  const { n, versions } = props;
  const [sel, setSel] = useState<string | null>(null);
  const selEntry = n.versions.find(v => v.versionId === sel) ?? null;
  return (
    <div className="pv-hist">
      <div className="pv-hist-head">
        <span className="pv-node-name">{n.nodeName}</span>
        <span className="pv-hist-role">{n.role === 'system' ? 'System' : 'User'}</span>
      </div>
      <div className="pv-hist-versions">
        {versions.map(v => {
          const entry = n.versions.find(x => x.versionNumber === v.versionNumber);
          const st = entry ? entry.status : 'removed';
          const cls = entry ? STATUS_META[entry.status]?.cls : STATUS_META.removed.cls;
          const label = entry ? STATUS_META[entry.status]?.label : '未出现';
          return (
            <button key={v.id} className={`pv-hist-v ${sel === v.id ? 'active' : ''}`} onClick={() => setSel(sel === v.id ? null : v.id)} title={label}>
              v{v.versionNumber}
              <i className={`pv-hist-dot ${cls}`} />
            </button>
          );
        })}
      </div>
      {selEntry && (
        <div className="pv-hist-body">
          {selEntry.status === 'removed' ? (
            <div className="pv-pb-empty">该版本中此提示词已移除</div>
          ) : (
            <pre className="pv-pre">{renderPromptText(selEntry.content)}</pre>
          )}
        </div>
      )}
    </div>
  );
}

export default PromptVersionsPage;


// ============================================================
// 「复制提示词」多级按钮
// 一级：复制提示词（当前段）
// 二级：复制所有 / 复制 vN（各版本该段内容）
// ============================================================
type CopyItem = { key: string; label?: string; hint?: string; text?: string };

function CopyMenu(props: { items: CopyItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const first = props.items.find(i => i.key === 'cur');
  const sub = props.items.filter(i => i.key !== 'cur');

  const copy = async (item: CopyItem) => {
    const text = item.text ?? '';
    if (!text.trim()) { setDone('empty'); setTimeout(() => setDone(''), 1500); return; }
    try {
      await navigator.clipboard.writeText(text);
      setDone(item.key);
      setTimeout(() => setDone(''), 1500);
      setOpen(false);
    } catch { setDone('fail'); setTimeout(() => setDone(''), 1800); }
  };

  return (
    <div className="pv-copymenu" ref={ref}>
      <div className="pv-copymenu-main">
        <button type="button" className="pv-copy-primary" disabled={props.disabled}
          onClick={() => void copy(first ?? props.items[0])}
          title={first?.hint ?? '复制本段提示词'}>
          {done === first?.key ? '已复制' : (first?.label ?? '复制提示词')}
        </button>
        <button type="button" className="pv-copy-caret" disabled={props.disabled}
          onClick={() => setOpen(v => !v)} title="更多复制选项">▾</button>
      </div>
      {open && (
        <div className="pv-copymenu-pop">
          {sub.map(it => it.key === 'sep'
            ? <div key={`sep-${Math.random()}`} className="pv-copymenu-sep" />
            : (
              <button key={it.key} type="button" className="pv-copymenu-item"
                onClick={() => void copy(it)} title={it.text ? '' : '该版本无此段内容'}>
                <span>{it.label}</span>
                {it.hint ? <i>{it.hint}</i> : null}
                {done === it.key ? <b>✓</b> : null}
              </button>
            ))}
        </div>
      )}
      {done === 'empty' && <span className="pv-copy-toast">该版本无此段内容</span>}
      {done === 'fail' && <span className="pv-copy-toast err">复制失败，请手动选择</span>}
    </div>
  );
}
