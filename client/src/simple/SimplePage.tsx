// 普通模式：面向非 IT 人员的四步迁移向导 + 历史记录（浅色友好界面）
// 术语一律用通俗语言，每个操作都有提醒与解释；删除默认只删本地，勾选后才删 2.0 工作流。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, downloadUrl, STAGE_LABEL } from '../api';
import type { FlowRow, ImportPreview, ConnectionStatus, V10Captcha, V10FlowList, MigrationLog, NodeMapping } from '../api';
import { Modal, Spinner, useToast, fmtTime, useMigrationEvents, EmptyState } from '../components/ui';
import { LogoMark } from '../components/Logo';

// ============ 类型 ============
interface HistoryEntry {
  id: number; flowId: number;
  sourceCode: string; sourceName: string; targetCode: string;
  targetWorkflowId: string | null; versionNumber: number | null;
  status: string; stage: string | null;
  outcome: 'success' | 'need_fill' | 'failed';
  fillCount: number; detail: string; error: string | null;
  startedAt: string; updatedAt: string;
  deletedAt: string | null; deletedScope: string | null; deletedBy: string | null;
}

interface DetailRecord {
  id: number; status: string; stage: string | null;
  targetWorkflowId: string | null; versionNumber: number | null;
  error: string | null; apiMappingSummary: string | null; verifySummary: string | null;
  targetCodeFinal: string | null; codeSuffixed: number;
  startedAt: string; updatedAt: string;
  mappings: NodeMapping[];
  logs: MigrationLog[];
}

const OUTCOME_META: Record<HistoryEntry['outcome'], { label: string; icon: string; cls: string }> = {
  success: { label: '成功', icon: '✓', cls: 'ok' },
  need_fill: { label: '需补全', icon: '!', cls: 'warn' },
  failed: { label: '失败', icon: '✕', cls: 'err' },
};

const STEP_DEFS = [
  { title: '流程清单', desc: '要迁移哪些流程' },
  { title: '登录与读取方式', desc: '从哪里拿数据' },
  { title: '一键迁移', desc: '自动完成迁移' },
  { title: '迁移结果', desc: '查看结果与处理' },
];

// ============ 小工具 ============
function Tag({ cls, children, title }: { cls: string; children: React.ReactNode; title?: string }) {
  return <span className={`s-tag s-tag-${cls}`} title={title}>{children}</span>;
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="s-hint">{children}</p>;
}

function Explain({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="s-explain">
      <span className="s-explain-icon">i</span>
      <div>
        <b>{title}</b>
        <p>{children}</p>
      </div>
    </div>
  );
}

// ============ 主组件 ============
export function SimplePage(props: { view: 'wizard' | 'history'; onSwitchToPro: () => void; onOpenSettings: () => void }) {
  const [step, setStep] = useState(1);
  const [toastNode, push] = useToast();
  const flows = useAsyncFlows();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const uncheckedRef = useRef<Set<number>>(new Set()); // 用户手动取消勾选的流程（刷新后保持取消）
  const conn = useAsyncConn();
  const [sourceMode, setSourceMode] = useState<'v10' | 'dsl' | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // 流程清单加载后默认全选；新导入/新加入的流程也自动选中；手动取消勾选的保持取消
  useEffect(() => {
    if (!flows.data) return;
    setSelected(new Set(flows.data.map(f => f.id).filter(id => !uncheckedRef.current.has(id))));
  }, [flows.data]);

  // 进入第 2 步时刷新登录状态
  useEffect(() => { if (step === 2) conn.reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [step]);

  const selectedFlows = useMemo(
    () => (flows.data ?? []).filter(f => selected.has(f.id)),
    [flows.data, selected],
  );

  const toggleFlow = (id: number) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) { next.delete(id); uncheckedRef.current.add(id); }
      else { next.add(id); uncheckedRef.current.delete(id); }
      return next;
    });
  };

  const afterReload = () => flows.reload();

  const goHistory = () => { location.hash = '#/simple/history'; };
  const goWizard = () => { location.hash = '#/simple'; };
  const goHome = () => { location.hash = '#/home'; };

  // 主题切换（与专业模式共用 localStorage 'wmc-theme' / html[data-theme]）
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try { return localStorage.getItem('wmc-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  });
  const toggleTheme = () => {
    setTheme(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('wmc-theme', next); } catch { /* 忽略 */ }
      document.documentElement.setAttribute('data-theme', next);
      return next;
    });
  };

  const header = (
    <header className="s-topbar">
      <div className="s-brand">
        <span className="s-brand-logo"><LogoMark size={30} /></span>
        <div className="s-brand-text">
          <b>工作流迁移</b>
          <small>普通模式 · 跟着提示一步步做即可</small>
        </div>
      </div>
      <div className="s-topbar-right">
        <button className="s-link-btn" onClick={goHome} title="返回 FDE 平台工作台首页">平台首页</button>
        {props.view === 'wizard'
          ? <button className="s-link-btn" onClick={goHistory}>历史记录</button>
          : <button className="s-link-btn" onClick={goWizard}>返回向导</button>}
        <button className="s-link-btn" onClick={() => setHelpOpen(true)}>使用说明</button>
        <button className="s-link-btn" onClick={props.onOpenSettings}>系统配置</button>
        <button
          className="pf-theme-btn"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换为白色界面' : '切换为深色界面'}
          aria-label={theme === 'dark' ? '切换到白色界面' : '切换到深色界面'}
        >
          {theme === 'dark' ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="4.4" stroke="currentColor" strokeWidth="1.8" />
              <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <path d="M20.2 14.2A8.4 8.4 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
          )}
        </button>
        <div className="s-mode-switch" role="group" aria-label="模式切换">
          <button className="s-mode-btn active">普通</button>
          <button className="s-mode-btn" onClick={props.onSwitchToPro} title="高级功能：映射预览、批量治理、报表导出等">专业</button>
        </div>
      </div>
    </header>
  );

  return (
    <div className="simple-app">
      {header}
      {props.view === 'wizard' ? (
        <div className="s-wrap">
          <WizardSteps step={step} onStep={s => { if (s < step) setStep(s); }} />
          <main className="s-main">
            {step === 1 && (
              <Step1
                flows={flows.data ?? []} loading={flows.loading} error={flows.error}
                selected={selected} onToggle={toggleFlow}
                onReload={afterReload}
                onNext={() => { if (selected.size) setStep(2); }}
                push={push}
              />
            )}
            {step === 2 && (
              <Step2
                selectedFlows={selectedFlows}
                conn={conn.data} onReloadConn={conn.reload}
                sourceMode={sourceMode} onModeChange={setSourceMode}
                onReloadFlows={() => flows.reload()}
                onBack={() => setStep(1)}
                onNext={() => setStep(3)}
                onOpenSettings={props.onOpenSettings}
                push={push}
              />
            )}
            {step === 3 && (
              <Step3
                selectedFlows={selectedFlows}
                onBack={() => setStep(2)}
                onDone={() => setStep(4)}
                push={push}
              />
            )}
            {step === 4 && (
              <Step4
                selectedFlows={selectedFlows}
                onRestart={() => { flows.reload(); setStep(1); }}
                onViewHistory={goHistory}
                push={push}
              />
            )}
          </main>
        </div>
      ) : (
        <div className="s-wrap">
          <main className="s-main">
            <HistoryView push={push} />
          </main>
        </div>
      )}
      {helpOpen && <SimpleHelp onClose={() => setHelpOpen(false)} />}
      {toastNode}
    </div>
  );
}

// ============ 通用数据加载 ============
function useAsyncFlows() {
  const [data, setData] = useState<FlowRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api<FlowRow[]>('/api/flows')
      .then(d => { if (alive) { setData(d); setError(null); } })
      .catch((e: any) => { if (alive) setError(e?.message ?? String(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [tick]);
  return { data, error, loading, reload: () => setTick(t => t + 1) };
}

function useAsyncConn() {
  const [data, setData] = useState<ConnectionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api<ConnectionStatus>('/api/connection/status')
      .then(d => { if (alive) { setData(d); setError(null); } })
      .catch((e: any) => { if (alive) setError(e?.message ?? String(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [tick]);
  return { data, error, loading, reload: () => setTick(t => t + 1) };
}

// ============ 步骤条 ============
function WizardSteps(props: { step: number; onStep: (s: number) => void }) {
  return (
    <div className="s-steps" role="list">
      {STEP_DEFS.map((d, i) => {
        const n = i + 1;
        const status = n < props.step ? 'done' : n === props.step ? 'current' : 'pending';
        return (
          <button
            key={n}
            role="listitem"
            type="button"
            className={`s-step s-step-${status}`}
            disabled={n >= props.step}
            onClick={() => props.onStep(n)}
            title={n < props.step ? `返回「${d.title}」` : undefined}
          >
            <span className="s-step-no">{status === 'done' ? '✓' : n}</span>
            <span className="s-step-text">
              <b>{d.title}</b>
              <small>{d.desc}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function NavButtons(props: { onBack?: () => void; onNext: () => void; nextLabel?: string; nextDisabled?: boolean; hint?: string }) {
  return (
    <div className="s-nav">
      {props.hint && <p className="s-nav-hint">{props.hint}</p>}
      <div className="s-nav-btns">
        {props.onBack && <button className="s-btn s-btn-ghost" onClick={props.onBack}>← 上一步</button>}
        <button className="s-btn s-btn-primary" onClick={props.onNext} disabled={props.nextDisabled}>
          {props.nextLabel ?? '下一步 →'}
        </button>
      </div>
    </div>
  );
}

// ============ 第 1 步：流程清单与模板导入 ============
function Step1(props: {
  flows: FlowRow[]; loading: boolean; error: string | null;
  selected: Set<number>; onToggle: (id: number) => void;
  onReload: () => void;
  onNext: () => void;
  push: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (f: File) => {
    const fd = new FormData();
    fd.append('file', f);
    try {
      const r = await api<ImportPreview>('/api/import/preview', { method: 'POST', form: fd });
      setPreview(r);
    } catch (e: any) {
      props.push(e?.message ?? '上传解析失败', 'err');
    }
  };

  const okCount = props.flows.length;

  return (
    <section className="s-panel">
      <h2 className="s-panel-title">第 1 步：准备流程清单</h2>
      <p className="s-panel-desc">这一步决定「要迁移哪些流程」。有两种方式，任选其一，也可以都使用：</p>

      <div className="s-grid2">
        <div className="s-card">
          <div className="s-card-head"><b>方式一：下载模板，填写后上传</b><Tag cls="muted">适合批量</Tag></div>
          <Hint>下载 Excel 模板 → 按里面的说明填写「源编码、源流程 id」等列 → 保存后上传，系统会自动检查内容并导入。</Hint>
          <div className="s-card-actions">
            <button className="s-btn s-btn-outline" onClick={() => downloadUrl('/api/export/template')}>① 下载模板</button>
            <button className="s-btn s-btn-outline" onClick={() => fileRef.current?.click()}>② 上传填好的清单</button>
            <input ref={fileRef} type="file" accept=".xlsx" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
          </div>
        </div>
        <div className="s-card">
          <div className="s-card-head"><b>方式二：从 1.0 系统直接挑选</b><Tag cls="muted">适合少量</Tag></div>
          <Hint>输入流程名称或编码的关键词搜索 1.0 系统里的流程，选中后点「加入清单」。（需要 1.0 系统可以访问，登录在第 2 步处理）</Hint>
          <div className="s-card-actions">
            <button className="s-btn s-btn-outline" onClick={() => setPickOpen(true)}>打开 1.0 流程搜索</button>
          </div>
        </div>
      </div>

      <div className="s-card s-card-list">
        <div className="s-card-head">
          <b>当前清单（已选 {props.selected.size} / 共 {okCount} 条）</b>
          <span className="s-card-head-actions">
            {okCount > 0 && (
              <button className="s-link-btn"
                onClick={() => {
                  const all = props.selected.size === okCount;
                  const ids = props.flows.map(f => f.id);
                  if (all) ids.forEach(id => props.selected.has(id) && props.onToggle(id));
                  else ids.forEach(id => { if (!props.selected.has(id)) props.onToggle(id); });
                }}>
                {props.selected.size === okCount ? '取消全选' : '全选'}
              </button>
            )}
          </span>
        </div>
        <Hint>勾选的流程会进入后续步骤。不需要的流程可以取消勾选，或点「移除」从清单中删掉（不影响 1.0 里的原流程）。</Hint>
        {props.loading && <div className="s-center"><Spinner /></div>}
        {props.error && <div className="s-error-box">清单加载失败：{props.error}</div>}
        {!props.loading && !props.error && okCount === 0 && (
          <EmptyState icon="📋" title="清单还是空的" desc="用上面的「方式一」或「方式二」把要迁移的流程加进来。" />
        )}
        {okCount > 0 && (
          <table className="s-table">
            <thead>
              <tr><th style={{ width: 44 }}>选择</th><th>源编码</th><th>流程名称</th><th>源流程 id</th><th>最近迁移</th><th style={{ width: 70 }}></th></tr>
            </thead>
            <tbody>
              {props.flows.map(f => (
                <tr key={f.id} className={props.selected.has(f.id) ? '' : 's-row-off'}>
                  <td><input type="checkbox" checked={props.selected.has(f.id)} onChange={() => props.onToggle(f.id)} aria-label={`选择 ${f.sourceCode}`} /></td>
                  <td><b>{f.sourceCode}</b></td>
                  <td>{f.sourceName || '—'}</td>
                  <td className="s-mono">{f.sourceId}</td>
                  <td>
                    {f.migration
                      ? <Tag cls={f.migration.status === 'failed' ? 'err' : f.migration.status === 'published' ? 'ok' : 'info'} title={f.migration.error ?? undefined}>
                          {f.migration.status === 'published' ? '已迁移过' : f.migration.status === 'failed' ? '上次失败' : '进行中'}
                        </Tag>
                      : <span className="s-muted">未迁移</span>}
                  </td>
                  <td>
                    <button className="s-link-btn s-danger" onClick={() => removeFlow(f, props.push, props.onReload)}>移除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <NavButtons onNext={props.onNext} nextDisabled={props.selected.size === 0}
        hint={props.selected.size === 0 ? '请先勾选至少一条流程（默认已全选）。' : `下一步将确认登录和读取方式（共 ${props.selected.size} 条流程）。`} />

      {preview && <ImportModal preview={preview} onClose={() => setPreview(null)} onDone={props.onReload} push={props.push} />}
      {pickOpen && <Pick10Modal onClose={() => setPickOpen(false)} flows={props.flows} onAdded={() => { props.onReload(); }} push={props.push} />}
    </section>
  );
}

async function removeFlow(f: FlowRow, push: (m: string, k?: 'ok' | 'err' | 'warn') => void, reload: () => void) {
  if (!window.confirm(`确定把「${f.sourceCode}」从清单中移除吗？\n（只移除本清单，不影响 1.0 系统里的原流程）`)) return;
  try {
    await api(`/api/flows/${f.id}`, { method: 'DELETE' });
    push(`已移除「${f.sourceCode}」`);
    reload();
  } catch (e: any) {
    push(e?.message ?? '移除失败', 'err');
  }
}

// ============ 导入预览弹窗 ============
function ImportModal(props: { preview: ImportPreview; onClose: () => void; onDone: () => void; push: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [busy, setBusy] = useState(false);
  const okRows = props.preview.rows.filter(r => r.status === '通过' || r.status === '警告').map(r => r.rowNo);
  const badRows = props.preview.rows.filter(r => r.status === '失败');
  const commit = async () => {
    setBusy(true);
    try {
      const r = await api<{ imported: number; skipped: number; failed: number }>('/api/import/commit', {
        method: 'POST', body: { sessionId: props.preview.sessionId, rowNos: okRows },
      });
      props.push(`导入完成：成功 ${r.imported} 条，跳过 ${r.skipped} 条，失败 ${r.failed} 条`);
      props.onDone();
      props.onClose();
    } catch (e: any) {
      props.push(e?.message ?? '导入失败', 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="清单预览与确认" width={860} onClose={props.onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={props.onClose}>取消</button>
        <button className="btn" onClick={commit} disabled={busy || okRows.length === 0}>
          {busy ? '导入中…' : `确认导入 ${okRows.length} 条`}
        </button>
      </>}>
      <Explain title={`文件「${props.preview.fileName}」解析完成`}>
        共 {props.preview.total} 行。绿色/黄色行的内容没问题，会导入；{badRows.length > 0 ? `有 ${badRows.length} 行存在错误（标红），不会被导入。` : '没有发现错误行。'}
      </Explain>
      {props.preview.headerIssues.length > 0 && (
        <div className="s-error-box">表头问题：{props.preview.headerIssues.join('；')}</div>
      )}
      <table className="s-table s-table-preview">
        <thead>
          <tr><th style={{ width: 50 }}>行</th><th>源编码</th><th>源流程 id</th><th>检查结果</th></tr>
        </thead>
        <tbody>
          {props.preview.rows.map(r => (
            <tr key={r.rowNo} className={r.status === '失败' ? 's-row-bad' : ''}>
              <td>{r.rowNo}</td>
              <td>{r.fields['源编码'] ?? ''}</td>
              <td className="s-mono">{r.fields['源流程 id'] ?? ''}</td>
              <td>
                <Tag cls={r.status === '通过' ? 'ok' : r.status === '警告' ? 'warn' : 'err'}>{r.status}</Tag>
                {r.issues.length > 0 && <span className="s-issues"> {r.issues.join('；')}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

// ============ 从 1.0 选择流程弹窗 ============
function Pick10Modal(props: { onClose: () => void; flows: FlowRow[]; onAdded: () => void; push: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [keyword, setKeyword] = useState('');
  const [searchedKw, setSearchedKw] = useState('');
  const [list, setList] = useState<V10FlowList | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const existingIds = useMemo(() => new Set(props.flows.map(f => f.sourceId)), [props.flows]);

  // 1.0 列表接口返回全量，按本次搜索的关键词在本地过滤编码/名称
  const filtered = useMemo(() => {
    if (!list?.flows) return [];
    const k = searchedKw.trim().toLowerCase();
    if (!k) return [];
    return list.flows.filter(f =>
      f.code.toLowerCase().includes(k) || f.name.toLowerCase().includes(k));
  }, [list, searchedKw]);

  const search = async () => {
    const kw = keyword.trim();
    if (!kw) return;
    setBusy(true);
    try {
      const r = await api<V10FlowList>(`/api/v10/flows?keyword=${encodeURIComponent(kw)}`);
      setList(r);
      setSearchedKw(kw);
    } catch (e: any) {
      props.push(e?.message ?? '搜索失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const add = async (it: { id: string; code: string; name: string }) => {
    setAdding(it.id);
    try {
      await api('/api/flows', {
        method: 'POST',
        body: { sourceCode: it.code, sourceName: it.name, sourceId: it.id, targetCode: it.code, targetName: it.name, remark: '普通模式：从 1.0 选择' },
      });
      props.push(`已加入清单：「${it.code}」`);
      props.onAdded();
    } catch (e: any) {
      props.push(e?.message ?? '加入失败', 'err');
    } finally {
      setAdding(null);
    }
  };

  return (
    <Modal title="从 1.0 系统选择流程" width={760} onClose={props.onClose}>
      <Explain title="怎么选流程？">
        输入流程名称或编码的一部分（例如「刑事」或「JC」），点搜索。找到要迁移的流程后点「加入清单」。
        搜索结果来自 1.0 系统，如果搜索报错，说明 1.0 暂时连不上或尚未登录——可以先关闭本窗口，到第 2 步完成登录后再试。
      </Explain>
      <div className="s-search-row">
        <input className="s-input" value={keyword} placeholder="输入关键词，如流程名称/编码的一部分"
          onChange={e => setKeyword(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') search(); }} />
        <button className="s-btn s-btn-primary" onClick={search} disabled={busy || !keyword.trim()}>搜索</button>
      </div>
      {busy && <div className="s-center"><Spinner /></div>}
      {list && !list.available && (
        <div className="s-error-box">
          {list.error ?? '1.0 流程列表接口不可用'}
          <div className="s-muted">{list.hint ?? ''}</div>
        </div>
      )}
      {list?.available && (
        <>
          {searchedKw && filtered.length > 0 && (
            <div className="s-muted s-filter-note">按「{searchedKw}」筛选出 {filtered.length} 条匹配结果（全量 {list.flows.length} 条）</div>
          )}
          <table className="s-table">
            <thead><tr><th>编码</th><th>名称</th><th>更新时间</th><th style={{ width: 100 }}></th></tr></thead>
            <tbody>
              {filtered.slice(0, 30).map(f => (
                <tr key={f.id}>
                  <td><b>{f.code}</b></td>
                  <td>{f.name}</td>
                  <td className="s-muted">{fmtTime(f.updatedAt) || '—'}</td>
                  <td>
                    {existingIds.has(f.id)
                      ? <span className="s-muted">已在清单</span>
                      : <button className="s-btn s-btn-sm s-btn-outline" disabled={adding === f.id} onClick={() => add(f)}>
                          {adding === f.id ? '加入中…' : '加入清单'}
                        </button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <EmptyState icon="🔍" title={`没有找到包含「${searchedKw}」的流程`} desc="换个关键词试试，例如流程编码前缀（如 JC、DB）。" />
          )}
        </>
      )}
    </Modal>
  );
}

// ============ 第 2 步：登录与读取方式 ============
function Step2(props: {
  selectedFlows: FlowRow[];
  conn: ConnectionStatus | null;
  onReloadConn: () => void;
  sourceMode: 'v10' | 'dsl' | null;
  onModeChange: (m: 'v10' | 'dsl') => void;
  onReloadFlows: () => void;
  onBack: () => void; onNext: () => void;
  onOpenSettings: () => void;
  push: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [loginSystem, setLoginSystem] = useState<'v10' | 'v20' | null>(null);
  const { conn, sourceMode } = props;

  const v20Ok = !!conn?.v20.loggedIn;
  const v10Ok = !!conn?.v10.loggedIn;
  const dslReady = sourceMode === 'dsl' && props.selectedFlows.length > 0
    && props.selectedFlows.every(f => f.sourceJsonName);
  const canNext = v20Ok && (sourceMode === 'v10' ? v10Ok : dslReady);

  const chooseMode = async (m: 'v10' | 'dsl') => {
    props.onModeChange(m);
    // 把读源方式同步到所选流程（失败不阻断，给出提示）
    let failed = 0;
    for (const f of props.selectedFlows) {
      try { await api(`/api/flows/${f.id}/source-mode`, { method: 'PUT', body: { mode: m } }); }
      catch { failed++; }
    }
    props.onReloadFlows();
    if (failed) props.push(`${failed} 条流程的读取方式保存失败，请重试`, 'warn');
    else props.push(m === 'v10' ? '已选择：自动从 1.0 读取' : '已选择：上传 1.0 导出的 JSON 文件', 'ok');
  };

  return (
    <section className="s-panel">
      <h2 className="s-panel-title">第 2 步：确认登录与读取方式</h2>
      <p className="s-panel-desc">迁移 = 从「智能体 1.0（旧系统）」读数据，写入「智能体 2.0（新系统）」。请确认两边都能连上：</p>

      <div className="s-card">
        <div className="s-card-head"><b>系统登录状态</b><button className="s-link-btn" onClick={props.onReloadConn}>刷新状态</button></div>
        <Hint>显示「已登录」才能继续。未配置过账号的话，请点「系统配置」先填好两个系统的地址和账号。</Hint>
        {conn && (
          <div className="s-login-grid">
            <ConnRow label="智能体 1.0（旧系统）" role="源系统：从它读取流程数据" ok={v10Ok}
              configured={conn.v10.configured} address={conn.v10.address} username={conn.v10.username}
              onLogin={() => setLoginSystem('v10')} onSettings={props.onOpenSettings} />
            <ConnRow label="智能体 2.0（新系统）" role="目标系统：把迁移结果写进去" ok={v20Ok}
              configured={conn.v20.configured} address={conn.v20.address} username={conn.v20.username}
              onLogin={() => setLoginSystem('v20')} onSettings={props.onOpenSettings} />
          </div>
        )}
      </div>

      <div className="s-card">
        <div className="s-card-head"><b>读取方式（二选一）</b></div>
        <Hint>两种方式结果一样，区别只是「流程数据从哪来」。推荐方式一；1.0 登不上或拿不到验证码时用方式二。</Hint>
        <div className="s-radio-cards">
          <button type="button" className={`s-radio-card ${sourceMode === 'v10' ? 'active' : ''}`} onClick={() => chooseMode('v10')}>
            <span className="s-radio-dot" />
            <span>
              <b>方式一：自动读取（推荐）</b>
              <small>系统自动从 1.0 读取每个流程的数据，不用自己准备文件。要求上面「1.0（旧系统）」显示已登录。</small>
            </span>
            {v10Ok ? <Tag cls="ok">1.0 已登录</Tag> : <Tag cls="warn">1.0 未登录</Tag>}
          </button>
          <button type="button" className={`s-radio-card ${sourceMode === 'dsl' ? 'active' : ''}`} onClick={() => chooseMode('dsl')}>
            <span className="s-radio-dot" />
            <span>
              <b>方式二：上传导出文件</b>
              <small>从 1.0 的流程设计页把每个流程「导出 JSON」存下来，在这里逐一上传。无需登录 1.0。</small>
            </span>
            <Tag cls={dslReady ? 'ok' : 'muted'}>{dslReady ? '全部已上传' : `${props.selectedFlows.filter(f => f.sourceJsonName).length}/${props.selectedFlows.length} 已上传`}</Tag>
          </button>
        </div>

        {sourceMode === 'dsl' && (
          <div className="s-upload-list">
            <Hint>为下面每条流程上传对应的 1.0 导出 JSON 文件（文件名以「流程编码.json」为准，避免传错）：</Hint>
            {props.selectedFlows.map(f => (
              <div key={f.id} className="s-upload-row">
                <div className="s-upload-info">
                  <b>{f.sourceCode}</b>
                  <small>{f.sourceName || ''}</small>
                </div>
                {f.sourceJsonName
                  ? <Tag cls="ok" title={f.sourceJsonName}>已上传</Tag>
                  : <Tag cls="warn">未上传</Tag>}
                <UploadBtn flow={f} push={props.push} onDone={props.onReloadFlows} />
              </div>
            ))}
          </div>
        )}
      </div>

      <NavButtons onBack={props.onBack} onNext={props.onNext}
        nextDisabled={!canNext}
        hint={
          !v20Ok ? '请先让「智能体 2.0（新系统）」显示已登录。'
            : sourceMode === 'v10' && !v10Ok ? '「方式一」需要 1.0 已登录，点上面的「去登录」即可。'
            : sourceMode === 'dsl' && !dslReady ? '请为每条流程都上传好 JSON 文件。'
            : '都已就绪，可以进入下一步。'
        } />

      {loginSystem && (
        <LoginModal system={loginSystem} onClose={() => setLoginSystem(null)}
          onOk={() => { setLoginSystem(null); props.onReloadConn(); }} push={props.push} />
      )}
    </section>
  );
}

function ConnRow(props: {
  label: string; role: string; ok: boolean; configured: boolean; address: string; username: string;
  onLogin: () => void; onSettings: () => void;
}) {
  return (
    <div className="s-conn-row">
      <div className="s-conn-main">
        <b>{props.label}</b>
        <small>{props.role}</small>
      </div>
      <div className="s-conn-meta">
        <span className="s-mono">{props.address || '未配置地址'}</span>
        <span className="s-muted">账号：{props.username || '未配置'}</span>
      </div>
      {props.ok
        ? <Tag cls="ok">已登录 ✓</Tag>
        : props.configured
          ? <button className="s-btn s-btn-sm s-btn-outline" onClick={props.onLogin}>去登录</button>
          : <button className="s-btn s-btn-sm s-btn-outline" onClick={props.onSettings}>去配置</button>}
    </div>
  );
}

function UploadBtn(props: { flow: FlowRow; onDone: () => void; push: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const up = async (f: File) => {
    setBusy(true);
    const fd = new FormData();
    fd.append('file', f);
    try {
      await api(`/api/flows/${props.flow.id}/source-json`, { method: 'POST', form: fd });
      props.push(`「${props.flow.sourceCode}」的 JSON 已上传`);
      props.onDone();
    } catch (e: any) {
      props.push(e?.message ?? '上传失败', 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="s-btn s-btn-sm s-btn-outline" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? '上传中…' : props.flow.sourceJsonName ? '重新上传' : '上传 JSON'}
      </button>
      <input ref={ref} type="file" accept=".json,application/json" style={{ display: 'none' }}
        onChange={e => { const f = e.target.files?.[0]; if (f) up(f); e.target.value = ''; }} />
    </>
  );
}

// ============ 登录弹窗（1.0 需验证码 / 2.0 自动登录） ============
function LoginModal(props: { system: 'v10' | 'v20'; onClose: () => void; onOk: () => void; push: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [busy, setBusy] = useState(false);
  const [cap, setCap] = useState<V10Captcha | null>(null);
  const [capText, setCapText] = useState('');
  const [capBusy, setCapBusy] = useState(false);
  const isV10 = props.system === 'v10';

  const loadCaptcha = async () => {
    setCapBusy(true);
    try {
      const r = await api<V10Captcha>('/api/test/captcha');
      setCap(r);
      setCapText('');
    } catch (e: any) {
      props.push(e?.message ?? '获取验证码失败', 'err');
    } finally {
      setCapBusy(false);
    }
  };
  useEffect(() => { if (isV10) loadCaptcha(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const doLogin = async () => {
    setBusy(true);
    try {
      const r = await api<{ ok: boolean; summary: string; error?: string }>('/api/test/connect', {
        method: 'POST', body: { system: props.system, ...(isV10 && cap ? { captcha: capText } : {}) },
      });
      if (r.ok) {
        props.push(`${isV10 ? '智能体 1.0' : '智能体 2.0'} 登录成功（${r.summary}）`);
        props.onOk();
      } else {
        props.push(`登录失败：${r.error ?? r.summary}`, 'err');
        if (isV10) loadCaptcha(); // 验证码一次性，失败后刷新
      }
    } catch (e: any) {
      props.push(e?.message ?? '登录失败', 'err');
      if (isV10) loadCaptcha();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isV10 ? '登录智能体 1.0（旧系统）' : '登录智能体 2.0（新系统）'} width={520} onClose={props.onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={props.onClose}>取消</button>
        <button className="btn" onClick={doLogin} disabled={busy || (isV10 && !capText.trim())}>
          {busy ? '登录中…' : '登录'}
        </button>
      </>}>
      {isV10 ? (
        <>
          <Hint>1.0 系统登录需要图片验证码。看不清可以点图片换一张；账号密码已在「系统配置」中保存，这里只需输入验证码。</Hint>
          {cap && (
            <div className="s-captcha-row">
              <button className="s-captcha-img" onClick={loadCaptcha} disabled={capBusy} title="点击换一张">
                {capBusy ? <Spinner /> : <img src={cap.image} alt="验证码" />}
              </button>
              <input className="s-input" placeholder="输入图片中的验证码" value={capText} autoFocus
                onChange={e => setCapText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && capText.trim()) doLogin(); }} />
            </div>
          )}
          {!cap && <div className="s-center"><Spinner /></div>}
        </>
      ) : (
        <Explain title="自动登录">
          2.0 系统无需验证码。点击「登录」后，系统会用「系统配置」里保存的账号自动登录。
        </Explain>
      )}
    </Modal>
  );
}

// ============ 第 3 步：一键迁移 ============
interface FlowProgress { status: string; message: string; error?: string }

function Step3(props: {
  selectedFlows: FlowRow[];
  onBack: () => void; onDone: () => void;
  push: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [progress, setProgress] = useState<Record<number, FlowProgress>>({});
  const [batch, setBatch] = useState<{ total: number; done: number; running: boolean; finished: boolean; message: string }>({ total: 0, done: 0, running: false, finished: false, message: '' });
  const [busy, setBusy] = useState(false);
  const startedRef = useRef(false);
  const flowIds = props.selectedFlows.map(f => f.id);

  // 页面刷新后恢复运行中状态
  useEffect(() => {
    let alive = true;
    api<{ running: number[]; batchRunning: boolean }>('/api/migrate/status')
      .then(r => {
        if (!alive) return;
        const mine = r.running.filter(id => flowIds.includes(id));
        if (mine.length) {
          startedRef.current = true;
          setBatch(b => ({ ...b, total: flowIds.length, done: 0, running: true }));
          setProgress(Object.fromEntries(flowIds.map(id => [id, { status: 'running', message: '执行中（页面刷新前已开始）' }])));
        }
      })
      .catch(() => { });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useMigrationEvents(ev => {
    if (!startedRef.current) return;
    if (ev.event === 'flow' && flowIds.includes(Number(ev.flowId))) {
      const flowId = Number(ev.flowId);
      setProgress(p => ({ ...p, [flowId]: { status: ev.status ?? 'running', message: ev.message ?? '', error: ev.error ?? undefined } }));
    }
    if (ev.event === 'batch') {
      setBatch(b => ({
        total: ev.total ?? b.total,
        done: ev.done ?? b.done,
        running: (ev.done ?? b.done) < (ev.total ?? b.total),
        finished: ev.message === '批量执行结束',
        message: ev.message ?? '',
      }));
    }
  });

  useEffect(() => {
    if (batch.finished) {
      props.push('本批迁移已全部结束，请查看结果。');
      props.onDone();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.finished]);

  const start = async () => {
    setBusy(true);
    startedRef.current = true;
    setBatch({ total: flowIds.length, done: 0, running: true, finished: false, message: '正在启动…' });
    setProgress(Object.fromEntries(flowIds.map(id => [id, { status: 'waiting', message: '排队等待中…' }])));
    try {
      await api('/api/migrate/run', { method: 'POST', body: { flowIds, batch: true } });
      props.push('迁移已开始，页面会实时显示进度。');
    } catch (e: any) {
      startedRef.current = false;
      setBatch({ total: 0, done: 0, running: false, finished: false, message: '' });
      setProgress({});
      props.push(e?.message ?? '启动失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const donePct = batch.total ? Math.round(batch.done / batch.total * 100) : 0;
  const running = batch.running;

  return (
    <section className="s-panel">
      <h2 className="s-panel-title">第 3 步：开始迁移</h2>
      <p className="s-panel-desc">点击按钮后，系统会自动完成全部工作：读取数据 → 转换格式 → 在 2.0 创建流程 → 发布 → 读回校验。</p>

      <div className="s-card s-card-run">
        <Explain title="开始前请确认">
          本批共 <b>{flowIds.length}</b> 条流程：{props.selectedFlows.map(f => f.sourceCode).join('、') || '—'}。
          迁移过程中请不要关闭或刷新页面（刷新后进度会自动恢复，但建议不要中断）。有流程失败不会影响其他流程。
        </Explain>
        {!running && !batch.finished && (
          <button className="s-btn s-btn-primary s-btn-big" onClick={start} disabled={busy || flowIds.length === 0}>
            {busy ? '正在启动…' : `🚀 开始迁移（${flowIds.length} 条）`}
          </button>
        )}
        {(running || batch.finished) && (
          <div className="s-progress-box">
            <div className="s-progress-head">
              <b>{batch.finished ? '迁移已全部结束' : `正在迁移… 第 ${Math.min(batch.done + 1, batch.total)} / ${batch.total} 条`}</b>
              <span>{donePct}%</span>
            </div>
            <div className="s-progress"><div className="s-progress-bar" style={{ width: `${batch.finished ? 100 : donePct}%` }} /></div>
            {batch.message && <p className="s-muted">{batch.message}</p>}
          </div>
        )}
      </div>

      {(running || batch.finished) && (
        <div className="s-card">
          <div className="s-card-head"><b>每条流程的进度</b></div>
          <div className="s-flow-progress-list">
            {props.selectedFlows.map(f => {
              const p = progress[f.id];
              const status = p?.status ?? 'waiting';
              const cls = status === 'published' || status === 'skipped' ? 'ok' : status === 'failed' ? 'err' : status === 'waiting' ? 'muted' : 'info';
              const label = status === 'published' ? '成功' : status === 'skipped' ? '已发布（跳过）' : status === 'failed' ? '失败'
                : status === 'running' ? '执行中' : '等待中';
              return (
                <div key={f.id} className="s-flow-progress-row">
                  <span className={`s-dot-pulse s-dot-${cls}`} />
                  <div className="s-flow-progress-main">
                    <b>{f.sourceCode}</b>
                    <small>{f.sourceName || ''}</small>
                  </div>
                  <Tag cls={cls}>{label}</Tag>
                  <span className="s-flow-progress-msg">{p?.error ? `错误：${p.error}` : p?.message ?? ''}</span>
                </div>
              );
            })}
          </div>
          {batch.finished && (
            <div className="s-nav-btns">
              <button className="s-btn s-btn-primary" onClick={props.onDone}>查看结果 →</button>
            </div>
          )}
        </div>
      )}

      {!running && !batch.finished && (
        <div className="s-nav">
          <div className="s-nav-btns">
            <button className="s-btn s-btn-ghost" onClick={props.onBack}>← 上一步</button>
          </div>
        </div>
      )}
    </section>
  );
}

// ============ 第 4 步：结果 ============
function Step4(props: {
  selectedFlows: FlowRow[];
  onRestart: () => void; onViewHistory: () => void;
  push: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [delEntry, setDelEntry] = useState<HistoryEntry | null>(null);

  useEffect(() => {
    let alive = true;
    api<HistoryEntry[]>('/api/migrate/history')
      .then(d => { if (alive) { setEntries(d); setError(null); } })
      .catch((e: any) => { if (alive) setError(e?.message ?? String(e)); });
    return () => { alive = false; };
  }, [tick]);

  const rows = useMemo(() => {
    if (!entries) return [];
    // 每个所选流程取最新一条记录（已删除的也算，用于展示状态）
    const byFlow = new Map<number, HistoryEntry>();
    for (const e of entries) {
      if (!props.selectedFlows.some(f => f.id === e.flowId)) continue;
      const cur = byFlow.get(e.flowId);
      if (!cur || e.id > cur.id) byFlow.set(e.flowId, e);
    }
    return props.selectedFlows.map(f => {
      const e = byFlow.get(f.id);
      return e ?? null; // 可能还没迁移
    });
  }, [entries, props.selectedFlows]);

  const summary = {
    success: rows.filter(r => r && !r.deletedAt && r.outcome === 'success').length,
    needFill: rows.filter(r => r && !r.deletedAt && r.outcome === 'need_fill').length,
    failed: rows.filter(r => r && !r.deletedAt && r.outcome === 'failed').length,
    none: rows.filter(r => !r).length,
  };

  return (
    <section className="s-panel">
      <h2 className="s-panel-title">第 4 步：迁移结果</h2>
      <p className="s-panel-desc">绿色 = 成功，可直接使用；黄色 = 已发布，但还有几处需要人工补全；红色 = 失败，可查看原因后重试或删除。</p>

      <div className="s-summary-row">
        <div className="s-summary s-summary-ok"><b>{summary.success}</b><small>成功</small></div>
        <div className="s-summary s-summary-warn"><b>{summary.needFill}</b><small>需补全</small></div>
        <div className="s-summary s-summary-err"><b>{summary.failed}</b><small>失败</small></div>
        {summary.none > 0 && <div className="s-summary"><b>{summary.none}</b><small>未迁移</small></div>}
      </div>

      {error && <div className="s-error-box">读取结果失败：{error}</div>}
      {!entries && !error && <div className="s-center"><Spinner /></div>}

      {rows.length > 0 && (
        <div className="s-result-list">
          {rows.map((e, i) => {
            const f = props.selectedFlows[i];
            if (!e) {
              return (
                <div key={f.id} className="s-result-card">
                  <div className="s-result-main">
                    <b>{f.sourceCode}</b><small>{f.sourceName || ''}</small>
                    <Tag cls="muted">未迁移</Tag>
                    <span className="s-muted">这条流程还没有迁移记录，请回到第 3 步执行。</span>
                  </div>
                </div>
              );
            }
            const meta = e.deletedAt
              ? { label: '已删除', icon: '–', cls: 'muted' as const }
              : OUTCOME_META[e.outcome];
            return (
              <div key={e.id} className={`s-result-card s-result-${meta.cls}`}>
                <div className="s-result-icon">{meta.icon}</div>
                <div className="s-result-main">
                  <div className="s-result-title">
                    <b>{e.sourceCode}</b>
                    <small>{e.sourceName || ''}</small>
                    <Tag cls={e.deletedAt ? 'muted' : meta.cls}>{e.deletedAt ? '已删除' : meta.label}</Tag>
                    {!e.deletedAt && e.outcome === 'need_fill' && <Tag cls="warn">需补全 {e.fillCount} 项</Tag>}
                  </div>
                  <p className="s-result-detail">{e.deletedAt ? `已删除${e.deletedScope === 'remote' ? '（2.0 工作流已一并删除）' : '（仅本地记录，2.0 工作流保留）'}：${fmtTime(e.deletedAt!)}` : e.detail}</p>
                  <div className="s-result-meta">
                    <span>2.0 工作流 id：<span className="s-mono">{e.targetWorkflowId ?? '—'}</span></span>
                    <span>版本：{e.versionNumber ?? '—'}</span>
                    <span>时间：{fmtTime(e.updatedAt)}</span>
                  </div>
                </div>
                <div className="s-result-actions">
                  <button className="s-btn s-btn-sm s-btn-outline" onClick={() => setDetailId(e.id)}>查看详情</button>
                  {!e.deletedAt && e.outcome !== 'success' && (
                    <button className="s-btn s-btn-sm s-btn-danger" onClick={() => setDelEntry(e)}>删除</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="s-nav">
        <p className="s-nav-hint">需要再迁移一批？点「再迁移一批」回到第 1 步；所有批次的结果都保存在「历史记录」里。</p>
        <div className="s-nav-btns">
          <button className="s-btn s-btn-ghost" onClick={props.onRestart}>再迁移一批</button>
          <button className="s-btn s-btn-outline" onClick={props.onViewHistory}>查看历史记录</button>
        </div>
      </div>

      {detailId != null && <DetailDrawer migrationId={detailId} onClose={() => setDetailId(null)} />}
      {delEntry && (
        <DeleteModal entry={delEntry} onClose={() => setDelEntry(null)}
          onDeleted={() => { setDelEntry(null); setTick(t => t + 1); }} push={props.push} />
      )}
    </section>
  );
}

// ============ 历史记录 ============
function HistoryView(props: { push: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [filter, setFilter] = useState<'all' | 'success' | 'need_fill' | 'failed' | 'deleted'>('all');
  const [kw, setKw] = useState('');
  const [detailId, setDetailId] = useState<number | null>(null);
  const [delEntry, setDelEntry] = useState<HistoryEntry | null>(null);

  useEffect(() => {
    let alive = true;
    api<HistoryEntry[]>('/api/migrate/history')
      .then(d => { if (alive) { setEntries(d); setError(null); } })
      .catch((e: any) => { if (alive) setError(e?.message ?? String(e)); });
    return () => { alive = false; };
  }, [tick]);

  const rows = useMemo(() => {
    if (!entries) return [];
    return entries.filter(e => {
      if (filter === 'deleted' && !e.deletedAt) return false;
      if (filter !== 'all' && filter !== 'deleted' && e.deletedAt) return false;
      if (filter !== 'all' && filter !== 'deleted' && e.outcome !== filter) return false;
      if (kw.trim()) {
        const k = kw.trim().toLowerCase();
        if (!e.sourceCode.toLowerCase().includes(k) && !e.sourceName.toLowerCase().includes(k) && !e.targetCode.toLowerCase().includes(k)) return false;
      }
      return true;
    });
  }, [entries, filter, kw]);

  return (
    <section className="s-panel">
      <h2 className="s-panel-title">历史记录</h2>
      <p className="s-panel-desc">每次迁移的结果都保存在这里，可随时查看详情、删除不需要的记录。删除默认只删本地记录（2.0 里的工作流保留），勾选「同时删除 2.0 工作流」才会真正删除。</p>

      <div className="s-card">
        <div className="s-filter-row">
          <select className="s-input s-select" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
            <option value="all">全部结果</option>
            <option value="success">成功</option>
            <option value="need_fill">需补全</option>
            <option value="failed">失败</option>
            <option value="deleted">已删除</option>
          </select>
          <input className="s-input" placeholder="按编码 / 名称搜索" value={kw} onChange={e => setKw(e.target.value)} />
          <button className="s-btn s-btn-outline" onClick={() => setTick(t => t + 1)}>刷新</button>
        </div>
        {error && <div className="s-error-box">读取失败：{error}</div>}
        {entries && rows.length === 0 && <EmptyState icon="🗂" title="没有符合条件的记录" desc="换个筛选条件试试，或先到向导里完成一次迁移。" />}
        {rows.length > 0 && (
          <table className="s-table">
            <thead>
              <tr>
                <th>时间</th><th>源编码</th><th>流程名称</th><th>结果</th><th>2.0 工作流</th><th>版本</th><th>删除状态</th><th style={{ width: 150 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(e => {
                const meta = e.deletedAt
                  ? { label: '已删除', icon: '–', cls: 'muted' as const }
                  : OUTCOME_META[e.outcome];
                return (
                  <tr key={e.id} className={e.deletedAt ? 's-row-deleted' : ''}>
                    <td className="s-muted">{fmtTime(e.updatedAt)}</td>
                    <td><b>{e.sourceCode}</b></td>
                    <td>{e.sourceName || '—'}</td>
                    <td>
                      <Tag cls={e.deletedAt ? 'muted' : meta.cls} title={e.detail}>{e.deletedAt ? '已删除' : meta.label}</Tag>
                      {!e.deletedAt && e.outcome === 'need_fill' && <Tag cls="warn">补全 {e.fillCount}</Tag>}
                    </td>
                    <td className="s-mono">{e.targetWorkflowId ?? '—'}</td>
                    <td>{e.versionNumber ?? '—'}</td>
                    <td>
                      {e.deletedAt
                        ? <span className="s-muted">已删除{e.deletedScope === 'remote' ? '（含 2.0）' : '（本地）'} · {fmtTime(e.deletedAt)}</span>
                        : <span className="s-muted">—</span>}
                    </td>
                    <td>
                      <button className="s-link-btn" onClick={() => setDetailId(e.id)}>详情</button>
                      {!e.deletedAt && e.outcome !== 'success' && (
                        <button className="s-link-btn s-danger" onClick={() => setDelEntry(e)}>删除</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {detailId != null && <DetailDrawer migrationId={detailId} onClose={() => setDetailId(null)} />}
      {delEntry && (
        <DeleteModal entry={delEntry} onClose={() => setDelEntry(null)}
          onDeleted={() => { setDelEntry(null); setTick(t => t + 1); }} push={props.push} />
      )}
    </section>
  );
}

// ============ 详情抽屉 ============
function DetailDrawer(props: { migrationId: number; onClose: () => void }) {
  const [rec, setRec] = useState<DetailRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<DetailRecord>(`/api/migrate/${props.migrationId}`)
      .then(d => { if (alive) { setRec(d); setError(null); } })
      .catch((e: any) => { if (alive) setError(e?.message ?? String(e)); });
    return () => { alive = false; };
  }, [props.migrationId]);

  const outcome = useMemo(() => {
    if (!rec) return null;
    if (rec.status === 'failed') return OUTCOME_META.failed;
    if (rec.status !== 'published') return OUTCOME_META.failed;
    const apiSum = (() => { try { return JSON.parse(rec.apiMappingSummary ?? '{}'); } catch { return {}; } })();
    const verify = (() => { try { return JSON.parse(rec.verifySummary ?? '{}'); } catch { return {}; } })();
    const fill = Number(apiSum.degraded ?? 0) + Number(apiSum.failed ?? 0) + (Array.isArray(verify.residual) ? verify.residual.length : 0);
    return fill > 0 ? OUTCOME_META.need_fill : OUTCOME_META.success;
  }, [rec]);

  const verify = useMemo(() => { try { return JSON.parse(rec?.verifySummary ?? '{}'); } catch { return {}; } }, [rec]);
  const apiSum = useMemo(() => { try { return JSON.parse(rec?.apiMappingSummary ?? '{}'); } catch { return {}; } }, [rec]);
  const residual: string[] = Array.isArray(verify.residual) ? verify.residual : [];
  const degradedMappings = (rec?.mappings ?? []).filter(m => m.apiStatus === 'degraded' || m.apiStatus === 'failed');
  const apiLabel: Record<string, string> = { mapped: '已匹配', degraded: '降级（需补全）', failed: '未匹配（需补全）', none: '无' };

  return (
    <Modal title="迁移详情" width={900} onClose={props.onClose}>
      {error && <div className="s-error-box">读取失败：{error}</div>}
      {!rec && !error && <div className="s-center"><Spinner /></div>}
      {rec && (
        <>
          <div className="s-detail-head">
            <Tag cls={outcome?.cls ?? 'muted'}>{outcome?.label ?? rec.status}</Tag>
            <b>2.0 工作流 id：<span className="s-mono">{rec.targetWorkflowId ?? '—'}</span></b>
            <span>版本：{rec.versionNumber ?? '—'}</span>
            <span className="s-muted">开始 {fmtTime(rec.startedAt)} · 更新 {fmtTime(rec.updatedAt)}</span>
          </div>
          {rec.error && <div className="s-error-box">错误信息：{rec.error}</div>}

          {(apiSum.degraded || apiSum.failed) ? (
            <div className="s-detail-block">
              <b>需要人工补全的项目</b>
              <p className="s-hint">以下配置已写入 2.0 但内容不完整（例如服务地址、密钥未填），请到 2.0 系统里补全后即可正常使用。这不会影响已发布的工作流本身。</p>
              <table className="s-table">
                <thead><tr><th>节点</th><th>类型</th><th>匹配情况</th></tr></thead>
                <tbody>
                  {degradedMappings.map(m => (
                    <tr key={m.id}>
                      <td><b>{m.sourceCode || m.sourceNodeId}</b></td>
                      <td>{m.sourceType}</td>
                      <td><Tag cls={m.apiStatus === 'failed' ? 'err' : 'warn'}>{apiLabel[m.apiStatus] ?? m.apiStatus}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="s-detail-block">
              <b>API 匹配情况</b>
              <p className="s-hint">全部 {apiSum.mapped ?? rec.mappings.length} 个接口/模型引用都已正确匹配，无需人工补全。</p>
            </div>
          )}

          {residual.length > 0 && (
            <div className="s-detail-block">
              <b>残留的 1.0 变量引用（{residual.length} 处）</b>
              <p className="s-hint">以下位置仍引用了 1.0 的旧变量写法，可能导致运行时取不到值。建议到 2.0 里检查对应节点：</p>
              <div className="s-residual-list">
                {residual.slice(0, 20).map((r, i) => <div key={i} className="s-mono">{r}</div>)}
                {residual.length > 20 && <div className="s-muted">…共 {residual.length} 处</div>}
              </div>
            </div>
          )}

          <div className="s-detail-block">
            <b>执行日志（按时间）</b>
            <div className="s-log-list">
              {rec.logs.length === 0 && <p className="s-muted">暂无日志。</p>}
              {rec.logs.map((l, i) => (
                <div key={i} className={`s-log-row s-log-${l.level}`}>
                  <span className="s-muted">{fmtTime(l.createdAt)}</span>
                  <Tag cls={l.level === 'success' ? 'ok' : l.level === 'error' ? 'err' : l.level === 'warn' ? 'warn' : 'muted'}>{STAGE_LABEL[l.stage] ?? l.stage}</Tag>
                  <span>{l.message}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

// ============ 删除确认弹窗 ============
function DeleteModal(props: {
  entry: HistoryEntry;
  onClose: () => void;
  onDeleted: () => void;
  push: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [deleteRemote, setDeleteRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const e = props.entry;

  const doDelete = async () => {
    setBusy(true);
    try {
      const r = await api<{ deleted: boolean; remoteDeleted: boolean }>(`/api/migrations/${e.id}`, {
        method: 'DELETE', body: { deleteRemote },
      });
      props.push(r.remoteDeleted
        ? `已删除：本地记录 + 2.0 工作流「${e.targetCode}」`
        : `已删除本地记录（2.0 工作流「${e.targetCode}」保留）`);
      props.onDeleted();
    } catch (err: any) {
      props.push(err?.message ?? '删除失败', 'err');
      setBusy(false);
    }
  };

  return (
    <Modal title="删除迁移结果" width={560} onClose={props.onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={props.onClose}>取消</button>
        <button className="btn btn-danger" onClick={doDelete} disabled={busy}>{busy ? '删除中…' : '确认删除'}</button>
      </>}>
      <Explain title="删除前请确认">
        将删除「<b>{e.sourceCode || e.targetCode || '#' + e.id}</b>」的这条迁移结果记录（{fmtTime(e.updatedAt)}）。
        默认<b>只删除本地记录</b>，2.0 系统里已经建好的工作流会保留。
      </Explain>
      <label className="s-checkbox-row">
        <input type="checkbox" checked={deleteRemote} onChange={ev => setDeleteRemote(ev.target.checked)} />
        <span>
          <b>同时删除 2.0 系统里的工作流</b>
          <small>不可恢复！只有确定这个流程在 2.0 里也不用了，才勾选此项。</small>
        </span>
      </label>
      {deleteRemote && e.targetWorkflowId && (
        <div className="s-error-box">将删除 2.0 工作流 id：<span className="s-mono">{e.targetWorkflowId}</span>（编码 {e.targetCode}）。此操作不可恢复，请再次确认。</div>
      )}
      {deleteRemote && !e.targetWorkflowId && (
        <div className="s-error-box">这条记录没有 2.0 工作流 id，无法删除远端。请取消勾选，仅删除本地记录。</div>
      )}
    </Modal>
  );
}

// ============ 使用说明弹窗 ============
function SimpleHelp(props: { onClose: () => void }) {
  return (
    <Modal title="普通模式使用说明" width={720} onClose={props.onClose}
      footer={<button className="btn" onClick={props.onClose}>我知道了</button>}>
      <div className="s-help-steps">
        {[
          ['第 1 步 · 流程清单', '决定要迁移哪些流程。可以下载 Excel 模板填好后上传，也可以直接搜索 1.0 系统里的流程加入清单。勾选的流程才会被迁移。'],
          ['第 2 步 · 登录与读取方式', '确认「1.0（旧系统）」和「2.0（新系统）」都显示已登录（未登录点「去登录」，1.0 需要输入图片验证码）。再选读取方式：自动读取（推荐）或上传 1.0 导出的 JSON 文件。'],
          ['第 3 步 · 一键迁移', '点「开始迁移」后全自动完成，页面实时显示每条流程的进度。中途失败不影响其他流程，结束后可到第 4 步查看结果。'],
          ['第 4 步 · 结果与处理', '绿色=成功可用；黄色=已发布但有几处需到 2.0 人工补全；红色=失败可查看原因。不需要的结果可以删除（默认只删本地记录，勾选后才删 2.0 工作流）。'],
          ['历史记录', '所有批次的迁移结果都会保留在「历史记录」里，可以按结果筛选、搜索、查看详情和删除。'],
        ].map(([t, d], i) => (
          <div key={i} className="s-help-row">
            <span className="s-help-no">{i + 1}</span>
            <div><b>{t}</b><p>{d}</p></div>
          </div>
        ))}
      </div>
      <div className="s-help-note">
        提示：顶部可以随时切回「专业」模式，那里提供映射预览、批量治理、报表导出等高级功能。
      </div>
    </Modal>
  );
}
