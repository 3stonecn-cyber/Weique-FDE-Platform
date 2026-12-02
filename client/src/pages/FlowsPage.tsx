// 流程清单页：CRUD、模板导出、Excel 导入（分阶段进度 + 行级状态 + 错误报告）
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, downloadUrl, FlowRow, ImportPreview, ImportRow, SourceReadResult, V10FlowItem, V10FlowList } from '../api';
import { EmptyState, InfoTip, Modal, PageHeader, StatusTag, useAsync, useToast } from '../components/ui';
import { GLOSSARY_MAP } from '../help';

const emptyForm = { sourceCode: '', sourceName: '', sourceId: '', targetCode: '', targetName: '', targetFolder: '', visibility: 0, remark: '' };

// 「最近使用」的 1.0 流程（仅浏览器本地记忆，不上传）
const RECENT_KEY = 'wmc:v10-recent';
const RECENT_MAX = 8;
function loadRecent(): V10FlowItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(x => x && x.id).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}
function rememberRecent(f: V10FlowItem) {
  try {
    const next = [f, ...loadRecent().filter(x => x.id !== f.id)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* 隐私模式等场景忽略 */ }
}

export function FlowsPage(props: { onGoMigrate: (flowId: number) => void }) {
  const { data: flows, error, loading, reload } = useAsync<FlowRow[]>(() => api('/api/flows'), []);
  const [editing, setEditing] = useState<FlowRow | null | null>(null); // null=关闭, {} 形态用 form 区分
  const [form, setForm] = useState({ ...emptyForm });
  const [importing, setImporting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [toast, push] = useToast();

  const openAdd = () => { setForm({ ...emptyForm }); setEditing({} as FlowRow); };
  const openEdit = (f: FlowRow) => { setForm({ sourceCode: f.sourceCode, sourceName: f.sourceName, sourceId: f.sourceId, targetCode: f.targetCode, targetName: f.targetName, targetFolder: f.targetFolder, visibility: f.visibility, remark: f.remark }); setEditing(f); };

  const saveForm = async () => {
    if (!form.sourceCode.trim()) { push('请先填写「源编码」', 'err'); return; }
    if (!form.sourceId.trim()) { push('请先填写「源流程 id」', 'err'); return; }
    try {
      if ((editing as FlowRow)?.id) {
        await api(`/api/flows/${(editing as FlowRow).id}`, { method: 'PUT', body: form });
      } else {
        await api('/api/flows', { method: 'POST', body: form });
      }
      setEditing(null);
      reload();
      push('已保存');
    } catch (e: any) { push(e.message, 'err'); }
  };

  const remove = async (f: FlowRow) => {
    if (!confirm(`删除清单条目「${f.sourceCode}」？（不会删除 2.0 里已迁移的工作流）`)) return;
    await api(`/api/flows/${f.id}`, { method: 'DELETE' });
    reload();
  };

  /** 从 1.0 列表直接加入清单：已存在则提示，不重复入库 */
  const addFromV10 = async (f: V10FlowItem) => {
    if ((flows ?? []).some(x => x.sourceId === f.id)) {
      push(`流程 ${f.code || f.id} 已在清单中`, 'warn');
      return;
    }
    try {
      await api('/api/flows', {
        method: 'POST',
        body: {
          sourceCode: f.code || f.id, sourceName: f.name || '', sourceId: f.id,
          targetCode: '', targetName: '', targetFolder: '', visibility: 0, remark: '',
        },
      });
      rememberRecent(f);
      reload();
      push(`已加入清单：${f.code || f.id}`);
    } catch (e: any) { push(e.message, 'err'); }
  };

  return (
    <div className="page">
      <PageHeader
        title="流程清单与导入"
        desc="这里管理“要迁移哪些 1.0 流程”。可以逐条新增，也可以下载 Excel 模板批量填写后上传导入；导入完成后点「开始迁移」进入下一步。"
      >
        <button className="btn btn-outline" onClick={() => downloadUrl('/api/export/template')}>① 下载 Excel 模板</button>
        <button className="btn btn-outline" onClick={() => setImporting(true)}>② 上传模板导入</button>
        <button className="btn btn-outline" onClick={() => setPickerOpen(true)}>③ 从 1.0 选择流程</button>
        <button className="btn btn-ghost" onClick={openAdd}>+ 手动新增</button>
      </PageHeader>

      <div className="guide-inline">
        <span className="guide-inline-title">最快方式</span>
        <span className="guide-inline-step">导出模板</span>
        <span className="guide-inline-arrow">→</span>
        <span className="guide-inline-step">按「填写说明」填好</span>
        <span className="guide-inline-arrow">→</span>
        <span className="guide-inline-step">上传导入</span>
        <span className="guide-inline-arrow">→</span>
        <span className="guide-inline-step">在行末点「开始迁移」</span>
        <InfoTip text="模板包含「填写说明」和「流程清单」两个 sheet。只有「源编码」「源流程 id」是必填项；目标编码留空会自动沿用源编码。" />
      </div>

      <div className="card table-card">
        {loading && <div className="muted" style={{ padding: 12 }}>加载中…</div>}
        {error && <div className="alert alert-err">{error}</div>}

        {flows && flows.length === 0 && (
          <EmptyState
            icon="📥"
            title="还没有要迁移的流程"
            desc="下载 Excel 模板批量填写导入，或手动新增一条。导入后即可在「迁移执行」里读取并转换。"
          >
            <button className="btn" onClick={() => setImporting(true)}>上传 Excel 模板</button>
            <button className="btn btn-outline" onClick={openAdd}>手动新增</button>
          </EmptyState>
        )}

        {flows && flows.length > 0 && (
          <table className="table">
            <thead><tr>
              <th>源编码<InfoTip text={GLOSSARY_MAP['源编码 / 源流程 id']} /></th>
              <th>源名称</th>
              <th>源流程 id</th>
              <th>目标编码<InfoTip text={GLOSSARY_MAP['目标编码']} /></th>
              <th>目标名称</th>
              <th>目标文件夹</th>
              <th>权限</th>
              <th>迁移状态<InfoTip text="每条流程当前迁移到哪一步：未开始 / 映射完成 / 已发布 / 失败。点击行末「开始迁移」继续。" /></th>
              <th>操作</th>
            </tr></thead>
            <tbody>
              {flows.map(f => (
                <tr key={f.id}>
                  <td><b>{f.sourceCode}</b></td>
                  <td>{f.sourceName || '—'}</td>
                  <td className="mono">{f.sourceId}</td>
                  <td>{f.targetCode || f.sourceCode}</td>
                  <td>{f.targetName || f.sourceName || '—'}</td>
                  <td>{f.targetFolder || <span className="muted">未归入</span>}</td>
                  <td>{f.visibility === 1 ? '共享' : '私有'}</td>
                  <td>{f.migration ? <StatusTag status={f.migration.status} /> : <span className="tag tag-muted">未开始</span>}</td>
                  <td className="nowrap">
                    <button className="btn btn-sm" onClick={() => props.onGoMigrate(f.id)}>开始迁移</button>
                    <button className="btn-link" onClick={() => openEdit(f)}>编辑</button>
                    <button className="btn-link danger" onClick={() => remove(f)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing !== null && (
        <Modal title={(editing as FlowRow)?.id ? '编辑流程' : '新增流程'} width={700}
          onClose={() => setEditing(null)}
          footer={<>
            <button className="btn btn-ghost" onClick={() => setEditing(null)}>取消</button>
            <button className="btn" onClick={saveForm}>保存</button>
          </>}>
          <div className="modal-hint">
            带 <span className="req">*</span> 的为必填。源编码和源流程 id 都能在 1.0 的流程详情里找到；
            目标编码留空时沿用源编码，重名会自动加后缀。
          </div>
          <div className="grid-2">
            <Field label="源编码 *" tip={GLOSSARY_MAP['源编码 / 源流程 id']}><input value={form.sourceCode} placeholder="如 JC_08_22" onChange={e => setForm({ ...form, sourceCode: e.target.value })} /></Field>
            <Field label="源名称"><input value={form.sourceName} placeholder="如 刑事案件材料审查" onChange={e => setForm({ ...form, sourceName: e.target.value })} /></Field>
            <Field label="源流程 id *" tip="1.0 系统内部的唯一标识，不是流程编码。可在 1.0 流程设计页地址栏的 id= 参数中看到。"><input value={form.sourceId} placeholder="1.0 流程设计页地址中的 id" onChange={e => setForm({ ...form, sourceId: e.target.value })} /></Field>
            <Field label="目标编码" tip={GLOSSARY_MAP['目标编码']} hint="留空沿用源编码"><input value={form.targetCode} placeholder="留空 = 同源编码" onChange={e => setForm({ ...form, targetCode: e.target.value })} /></Field>
            <Field label="目标名称" hint="留空沿用源名称"><input value={form.targetName} onChange={e => setForm({ ...form, targetName: e.target.value })} /></Field>
            <Field label="目标文件夹" hint="留空 = 未归入" tip="2.0 工作流列表里的分组文件夹名称，用于归类展示。可留空。"><input value={form.targetFolder} onChange={e => setForm({ ...form, targetFolder: e.target.value })} /></Field>
            <Field label="权限" tip="私有：仅自己可见；共享：同团队可见。按 2.0 的实际权限习惯选择。">
              <select value={form.visibility} onChange={e => setForm({ ...form, visibility: Number(e.target.value) })}>
                <option value={0}>私有（仅自己可见）</option><option value={1}>共享（团队可见）</option>
              </select>
            </Field>
            <Field label="描述" hint="写入目标工作流的「描述」栏" tip="会写进 2.0 目标工作流的描述栏，方便日后识别这条工作流是做什么的。留空则写入“Deepseek建立”。">
              <input value={form.remark} placeholder="如 迁移系统测试建立用" onChange={e => setForm({ ...form, remark: e.target.value })} />
            </Field>
          </div>
        </Modal>
      )}

      {importing && <ImportWizard onClose={() => { setImporting(false); reload(); }} onToast={push} />}
      {pickerOpen && (
        <V10FlowPicker
          onClose={() => setPickerOpen(false)}
          onAdd={addFromV10}
          onCreateManual={(sourceId) => { setPickerOpen(false); setForm({ ...emptyForm, sourceId }); setEditing({} as FlowRow); }}
        />
      )}
      {toast}
    </div>
  );
}

function Field(props: { label: string; hint?: string; tip?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>{props.label}{props.tip && <InfoTip text={props.tip} />}{props.hint && <span className="hint-inline">（{props.hint}）</span>}</label>
      {props.children}
    </div>
  );
}

// ============ 从 1.0 选择流程 ============
// 现场 1.0 流程有数千条，逐条粘贴 id 不现实。这里：搜索 / 前缀筛选 / 最近使用 / 粘贴 id 兜底。
function V10FlowPicker(props: {
  onClose: () => void;
  onAdd: (f: V10FlowItem) => Promise<void>;
  onCreateManual: (sourceId: string) => void;
}) {
  const [list, setList] = useState<V10FlowList | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [prefix, setPrefix] = useState('all');
  const [recent, setRecent] = useState<V10FlowItem[]>(loadRecent());
  const [adding, setAdding] = useState<string | null>(null);
  const [pasteId, setPasteId] = useState('');
  const [probeCode, setProbeCode] = useState('');
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<SourceReadResult | null>(null);
  const [probeErr, setProbeErr] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const r = await api<V10FlowList>('/api/v10/flows');
      setList(r);
    } catch (e: any) {
      setList({ available: false, flows: [], total: 0, error: e.message });
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const flows = list?.flows ?? [];
  const prefixes = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of flows) {
      const p = (f.code || '').split(/[_-]/)[0] || '其他';
      m.set(p, (m.get(p) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [flows]);

  const filtered = flows.filter(f => {
    if (prefix !== 'all' && !(f.code || '').startsWith(prefix)) return false;
    const s = q.trim().toLowerCase();
    if (!s) return true;
    return [f.code, f.name, f.id].some(x => String(x ?? '').toLowerCase().includes(s));
  });

  const add = async (f: V10FlowItem) => {
    setAdding(f.id);
    try { await props.onAdd(f); setRecent(loadRecent()); }
    finally { setAdding(null); }
  };

  const probeById = async () => {
    const id = pasteId.trim();
    if (!id) return;
    setProbing(true); setProbe(null); setProbeErr(null);
    try {
      const r = await api<SourceReadResult>('/api/source/read-by-id', { method: 'POST', body: { sourceId: id } });
      setProbe(r);
      setProbeCode(id);
    } catch (e: any) {
      setProbeErr(e.message);
    } finally { setProbing(false); }
  };

  const addProbed = async () => {
    if (!probe) return;
    const code = probeCode.trim() || probe.sourceId;
    await add({ id: probe.sourceId, code, name: '', updatedAt: '' });
    rememberRecent({ id: probe.sourceId, code, name: '', updatedAt: '' });
    setProbe(null); setPasteId(''); setProbeCode('');
  };

  return (
    <Modal title="从 1.0 选择流程" width={900} onClose={props.onClose}
      footer={<button className="btn btn-ghost" onClick={props.onClose}>关闭</button>}>
      <div className="modal-hint">
        直接勾选 1.0 里已有的流程加入清单，源编码/源流程 id 会自动带过来，不用再手工抄。
        接口不可用时，用下方「粘贴流程 id」仍可继续。
      </div>

      {loading && <div className="muted" style={{ padding: 16 }}>正在读取 1.0 流程列表…</div>}

      {!loading && list && list.available && (
        <>
          <div className="picker-toolbar">
            <input className="picker-search" placeholder="搜索流程编码 / 名称 / id" value={q} onChange={e => setQ(e.target.value)} />
            <span className="muted small">共 {list.total} 条，匹配 {filtered.length} 条</span>
          </div>
          <div className="picker-chips">
            <button className={`chip ${prefix === 'all' ? 'chip-on' : ''}`} onClick={() => setPrefix('all')}>全部</button>
            {prefixes.map(([p, n]) => (
              <button key={p} className={`chip ${prefix === p ? 'chip-on' : ''}`} onClick={() => setPrefix(p)}>{p}（{n}）</button>
            ))}
          </div>
          {recent.length > 0 && (
            <div className="picker-recent">
              <span className="muted small">最近使用：</span>
              {recent.map(f => (
                <button key={f.id} className="chip chip-recent" disabled={adding === f.id} onClick={() => add(f)}>
                  {f.code || f.id}{adding === f.id ? ' …' : ''}
                </button>
              ))}
            </div>
          )}
          <div className="table-card scroll picker-list">
            <table className="table">
              <thead><tr><th>流程编码</th><th>流程名称</th><th>流程 id</th><th>更新时间</th><th>操作</th></tr></thead>
              <tbody>
                {filtered.slice(0, 500).map(f => (
                  <tr key={f.id}>
                    <td><b>{f.code || '—'}</b></td>
                    <td>{f.name || '—'}</td>
                    <td className="mono small">{f.id}</td>
                    <td className="muted small">{f.updatedAt || '—'}</td>
                    <td><button className="btn btn-sm" disabled={adding === f.id} onClick={() => add(f)}>{adding === f.id ? '加入中…' : '加入清单'}</button></td>
                  </tr>
                ))}
                {filtered.length === 0 && <tr><td colSpan={5} className="muted center">没有匹配的流程，试试改搜索词或前缀</td></tr>}
                {filtered.length > 500 && <tr><td colSpan={5} className="muted center small">仅展示前 500 条，请输入搜索词缩小范围</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {!loading && list && !list.available && (
        <div className="alert alert-warn small">
          1.0 流程列表接口不可用：{list.error || '未知原因'}
          {list.hint && <div className="muted small">{list.hint}</div>}
          <div className="muted small">可在 server/src/constants.ts 调整 flowList 路径；或直接用下方「粘贴流程 id」方式继续。</div>
        </div>
      )}

      <div className="picker-paste">
        <div className="picker-paste-title">粘贴流程 id 直接读取 <InfoTip text="1.0 流程设计页地址栏里 rowId= 或 id= 后面的那串数字/字符。读取成功后确认节点数/边数，再从清单里迁移。" /></div>
        <div className="picker-paste-row">
          <input value={pasteId} placeholder="例如 1234567890123456789" onChange={e => setPasteId(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') probeById(); }} />
          <button className="btn btn-outline" disabled={probing || !pasteId.trim()} onClick={probeById}>{probing ? '读取中…' : '读取'}</button>
        </div>
        {probeErr && (
          <div className="alert alert-err small">
            <div>读取失败：{probeErr}</div>
            <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(probeErr); }}>复制诊断信息</button>
          </div>
        )}
        {probe && (
          <div className="picker-probe-ok">
            <div className="ok-text small">
              读取成功：{probe.parsedSummary.nodeCount} 个节点 / {probe.parsedSummary.edgeCount} 条边
              {probe.parsedSummary.unknownTypes.length > 0 && `（未知类型：${probe.parsedSummary.unknownTypes.join('、')}）`}
            </div>
            <div className="picker-paste-row">
              <input value={probeCode} placeholder="源编码（留空用流程 id）" onChange={e => setProbeCode(e.target.value)} />
              <button className="btn" disabled={adding !== null} onClick={addProbed}>加入清单</button>
              <button className="btn btn-ghost" onClick={() => props.onCreateManual(probe.sourceId)}>手工补充信息</button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ============ 导入向导 ============
const PHASES = ['解析文件', '表头校验', '逐行校验', '预览确认', '写入清单'];

function ImportWizard(props: { onClose: () => void; onToast: (m: string, k?: 'ok' | 'err') => void }) {
  const [phase, setPhase] = useState(0);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [filter, setFilter] = useState<string>('all');
  const [commitResult, setCommitResult] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setBusy(true);
    setPreview(null);
    setCommitResult(null);
    // 分阶段进度：解析 → 表头 → 逐行 → 预览（服务端同步返回，前端按阶段推进展示）
    setPhase(1);
    const fd = new FormData();
    fd.append('file', file);
    const timer = setInterval(() => setPhase(p => Math.min(p + 1, 4)), 260);
    try {
      const r = await api<ImportPreview>('/api/import/preview', { method: 'POST', form: fd });
      setPhase(4);
      setPreview(r);
    } catch (e: any) {
      props.onToast(e.message, 'err');
      setPhase(0);
    } finally {
      clearInterval(timer);
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    setPhase(5);
    try {
      const okRows = preview.rows.filter(r => r.status === '通过' || r.status === '警告').map(r => r.rowNo);
      const r = await api('/api/import/commit', { method: 'POST', body: { sessionId: preview.sessionId, rowNos: okRows } });
      setCommitResult(r);
      props.onToast(`导入完成：成功 ${r.imported}，失败 ${r.failed}，跳过 ${r.skipped}`);
    } catch (e: any) {
      props.onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const filtered = preview?.rows.filter(r => filter === 'all' || r.status === filter) ?? [];

  return (
    <Modal title="Excel 模板导入" width={980} onClose={props.onClose}
      footer={preview && !commitResult ? (<>
        <button className="btn btn-outline" onClick={() => downloadUrl(`/api/export/import-errors/${preview.sessionId}`)}>下载错误报告</button>
        <button className="btn btn-ghost" onClick={props.onClose}>取消</button>
        <button className="btn" onClick={commit} disabled={busy || !preview.rows.some(r => r.status === '通过' || r.status === '警告')}>
          {busy ? '导入中…' : `确认导入 ${preview.rows.filter(r => r.status === '通过' || r.status === '警告').length} 行`}
        </button>
      </>) : commitResult ? (
        <button className="btn" onClick={props.onClose}>完成</button>
      ) : undefined}>
      {/* 分阶段进度条 */}
      <div className="phases">
        {PHASES.map((p, i) => (
          <div key={p} className={`phase ${i < phase ? 'done' : ''} ${i === phase ? 'active' : ''}`}>
            <span className="phase-dot" /><span>{p}</span>
          </div>
        ))}
      </div>

      {phase < 4 && (
        <div className="drop-zone" onClick={() => !busy && fileRef.current?.click()}>
          <input ref={fileRef} type="file" accept=".xlsx" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
          <div className="drop-icon" aria-hidden="true">⬆</div>
          <p className="drop-title">{busy ? '处理中…' : '点击选择 .xlsx 文件'}</p>
          <p className="hint">请使用本系统「① 下载 Excel 模板」导出的文件（含「填写说明」与「流程清单」两个 sheet）。</p>
          <p className="hint">校验规则：源编码 / 源流程 id 必填；目标编码查重；权限需为 0 或 1；不合法的行不会阻断其它行入库。</p>
        </div>
      )}

      {preview && !commitResult && (
        <>
          <div className="import-summary">
            <span className="muted">文件：{preview.fileName}</span>
            <span className="muted">总行数：{preview.total}</span>
            <span className={preview.headerOk ? 'ok-text' : 'err-text'}>表头：{preview.headerOk ? '通过' : '异常 ' + (preview.headerIssues?.join('；') ?? '')}</span>
            <span className="ok-text">通过：{preview.rows.filter(r => r.status === '通过').length}</span>
            <span className="warn-text">警告：{preview.rows.filter(r => r.status === '警告').length}</span>
            <span className="err-text">失败：{preview.rows.filter(r => r.status === '失败').length}</span>
            <span className="muted">跳过：{preview.rows.filter(r => r.status === '跳过').length}</span>
            <select value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="all">全部状态</option>
              {['通过', '警告', '失败', '跳过'].map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="alert alert-warn small">
            「通过」和「警告」的行会被导入；「失败」的行不会写入。警告行的原因见「问题描述」列，可先导入再在迁移时补全。
          </div>
          <div className="table-card scroll">
            <table className="table">
              <thead><tr><th>原行号</th><th>源编码</th><th>源名称</th><th>源流程 id</th><th>目标编码</th><th>目标名称</th><th>权限</th><th>状态</th><th>问题描述</th></tr></thead>
              <tbody>
                {filtered.map(r => <ImportRowView key={r.rowNo} r={r} />)}
                {filtered.length === 0 && <tr><td colSpan={9} className="muted center">该状态下没有行</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {commitResult && (
        <div className="alert alert-ok">
          导入完成：成功入库 {commitResult.imported} 行 ｜ 失败 {commitResult.failed} ｜ 跳过 {commitResult.skipped}
        </div>
      )}
    </Modal>
  );
}

function ImportRowView({ r }: { r: ImportRow }) {
  const cls = { '通过': 'ok', '警告': 'warn', '失败': 'err', '跳过': 'muted', '已导入': 'ok' }[r.status] ?? 'muted';
  return (
    <tr className={r.status === '失败' ? 'row-err' : r.status === '警告' ? 'row-warn' : ''}>
      <td className="mono">{r.rowNo}</td>
      <td>{r.fields['源编码'] ?? ''}</td>
      <td>{r.fields['源名称'] ?? ''}</td>
      <td className="mono">{r.fields['源流程 id'] ?? ''}</td>
      <td>{r.fields['目标编码'] ?? ''}</td>
      <td>{r.fields['目标名称'] ?? ''}</td>
      <td>{r.fields['权限'] ?? ''}</td>
      <td><span className={`tag tag-${cls}`}>{r.status}</span></td>
      <td className="err-text small">{r.issues.join('；')}</td>
    </tr>
  );
}
