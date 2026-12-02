// 对比测试页：测试用例、新旧双系统运行、结构化 diff、人工判定、历史、批量
import React, { useEffect, useMemo, useState } from 'react';
import {
  api, CompareRecord, CompareRunResult, DiffItem, downloadUrl, FlowRow, PreviewPayload,
  RunResultShape, TestCase,
} from '../api';
import { EmptyState, InfoTip, JsonView, Modal, PageHeader, Spinner, useAsync, useToast, fmtMs, fmtTime } from '../components/ui';

export function ComparePage() {
  const { data: flows, reload: reloadFlows } = useAsync<FlowRow[]>(() => api('/api/flows'), []);
  const { data: testCases, reload: reloadCases } = useAsync<TestCase[]>(() => api('/api/testcases'), []);
  const { data: records, reload: reloadRecords } = useAsync<CompareRecord[]>(() => api('/api/compare/records'), []);
  const [flowId, setFlowId] = useState<number | null>(null);
  const [runConfigured, setRunConfigured] = useState(false);
  const [inputsText, setInputsText] = useState('{\n  "fileId": "F001",\n  "caseNo": "C2026-001",\n  "fileIds": ["F001", "F002"]\n}');
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<CompareRunResult | null>(null);
  const [verdict, setVerdict] = useState<string>('');
  const [note, setNote] = useState('');
  const [viewRecord, setViewRecord] = useState<CompareRecord | null>(null);
  const [caseName, setCaseName] = useState('');
  const [batchIds, setBatchIds] = useState<Set<number>>(new Set());
  const [batchResult, setBatchResult] = useState<any>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [toast, push] = useToast();

  const published = useMemo(() => (flows ?? []).filter(f => f.migration?.status === 'published'), [flows]);

  // 选中流程 → 检查运行接口是否已配置
  useEffect(() => {
    if (!flowId) { setRunConfigured(false); return; }
    api<PreviewPayload>(`/api/migrate/preview/${flowId}`)
      .then(p => setRunConfigured(p.runConfigured))
      .catch(() => setRunConfigured(false));
  }, [flowId]);

  const parseInputs = (): any => {
    const t = inputsText.trim();
    if (!t) return {};
    try { return JSON.parse(t); } catch (e: any) { throw new Error(`测试输入 JSON 解析失败: ${e.message}`); }
  };

  const runCompare = async () => {
    if (!flowId) return;
    setRunning(true);
    setLastRun(null);
    try {
      const r = await api<CompareRunResult>('/api/compare/run', { method: 'POST', body: { flowId, inputs: parseInputs() } });
      setLastRun(r);
      setVerdict('');
      setNote('');
      reloadRecords();
    } catch (e: any) { push(e.message, 'err'); }
    finally { setRunning(false); }
  };

  const saveVerdict = async () => {
    if (!lastRun) return;
    try {
      await api('/api/compare/verdict', { method: 'POST', body: { recordId: lastRun.recordId, verdict, note } });
      reloadRecords();
      push('判定已保存');
    } catch (e: any) { push(e.message, 'err'); }
  };

  const saveCase = async () => {
    if (!caseName.trim()) { push('请填写用例名称', 'err'); return; }
    try {
      parseInputs();
      await api('/api/testcases', { method: 'POST', body: { name: caseName.trim(), inputsText } });
      setCaseName('');
      reloadCases();
      push('测试用例已保存');
    } catch (e: any) { push(e.message, 'err'); }
  };

  const rerun = async (r: CompareRecord) => {
    setInputsText(r.inputsText);
    setViewRecord(null);
    setFlowId(r.flowId);
    setRunning(true);
    try {
      const res = await api<CompareRunResult>('/api/compare/run', { method: 'POST', body: { flowId: r.flowId, inputs: JSON.parse(r.inputsText || '{}'), testCaseId: r.testCaseId } });
      setLastRun(res);
      reloadRecords();
    } catch (e: any) { push(e.message, 'err'); }
    finally { setRunning(false); }
  };

  const runBatch = async () => {
    const ids = batchIds.size ? [...batchIds].filter(id => published.some(f => f.id === id)) : published.map(f => f.id);
    if (!ids.length) { push('无可对比的已发布流程', 'err'); return; }
    setBatchRunning(true);
    setBatchResult(null);
    try {
      const r = await api('/api/compare/batch', { method: 'POST', body: { flowIds: ids, inputs: parseInputs() } });
      setBatchResult(r);
      reloadRecords();
    } catch (e: any) { push(e.message, 'err'); }
    finally { setBatchRunning(false); }
  };

  return (
    <div className="page">
      <PageHeader
        title="对比测试"
        desc="用同一份输入，分别在新旧系统各跑一次，并排查看结果差异，再由人工判断是否一致。建议迁移发布后，先抽 1~2 条流程对比一次。"
      >
        <button className="btn btn-outline" onClick={() => downloadUrl('/api/export/compare?fmt=xlsx')}>导出对比记录</button>
      </PageHeader>

      <div className="grid-compare">
        {/* 左侧：输入区 */}
        <div className="card">
          <h3>① 选择流程与输入<InfoTip text="只列出已发布的流程。测试输入必须是合法 JSON，会分别传给 1.0 和 2.0 的运行接口。" /></h3>
          <div className="field">
            <label>已迁移流程（仅已发布）</label>
            <select value={flowId ?? ''} onChange={e => setFlowId(Number(e.target.value) || null)}>
              <option value="" disabled>点击选择</option>
              {published.map(f => <option key={f.id} value={f.id}>{f.sourceCode}（v{f.migration!.versionNumber ?? '?'}）</option>)}
            </select>
          </div>
          {!published.length && (
            <EmptyState
              icon="🔁"
              title="还没有已发布的流程"
              desc="对比测试只针对已经迁移并发布到 2.0 的流程。请先到「迁移执行」完成一次正式迁移。"
            >
              <button className="btn" onClick={() => { location.hash = '#/migrate'; }}>去迁移</button>
            </EmptyState>
          )}
          {published.length > 0 && flowId && !runConfigured && (
            <div className="alert alert-warn">
              运行接口未配置，暂时不能发起点对点对比。请到「系统配置 → 运行接口模板」按实际环境填写；
              未配置时「运行对比」按钮会置灰，避免误调接口。
            </div>
          )}

          <div className="field">
            <label>测试输入（JSON）<InfoTip text="传给工作流的输入参数 JSON。可先用示例，再按实际材料 id / 案号替换。" /></label>
            <textarea className="json-editor mono" rows={8} value={inputsText} onChange={e => setInputsText(e.target.value)} spellCheck={false} />
          </div>
          <div className="head-actions">
            <button className="btn" onClick={runCompare} disabled={!flowId || !runConfigured || running}>
              {running ? <Spinner /> : '② 运行对比（新旧各一次）'}
            </button>
          </div>
          <h4>测试用例（可保存复用）</h4>
          <div className="case-save">
            <input placeholder="给这组输入起个名字" value={caseName} onChange={e => setCaseName(e.target.value)} />
            <button className="btn btn-outline" onClick={saveCase}>保存为用例</button>
          </div>
          <div className="case-list">
            {(testCases ?? []).length === 0 && <div className="muted small">还没有保存的用例。输入 JSON 后点「保存为用例」，下次可一键套用。</div>}
            {(testCases ?? []).map(c => (
              <div key={c.id} className="case-item">
                <button className="btn-link" onClick={() => setInputsText(c.inputsText)}>{c.name}</button>
                <span className="muted small">{fmtTime(c.createdAt)}</span>
                <button className="btn-link danger" onClick={async () => { await api(`/api/testcases/${c.id}`, { method: 'DELETE' }); reloadCases(); }}>删除</button>
              </div>
            ))}
          </div>
        </div>

        {/* 右侧：结果并排 + diff + 判定 */}
        <div className="card">
          <h3>② 查看结果与判定</h3>
          {!lastRun && (
            <EmptyState
              icon="📊"
              title="运行后在这里看结果"
              desc="左侧选好流程、点「运行对比」，这里会并排显示 1.0 和 2.0 的请求、响应与差异项。"
            />
          )}
          {lastRun && (
            <>
              <div className="run-side">
                <RunPanel title="智能体 1.0（源）" r={lastRun.r10} />
                <RunPanel title="智能体 2.0（目标）" r={lastRun.r20} />
              </div>
              <h4>结构化差异（{lastRun.diff.length} 项）<InfoTip text="自动比较两边响应的字段结构：added=2.0 多出的字段；removed=2.0 缺失的字段；changed=值不同；typeChanged=类型不同。差异不一定都是错误。" /></h4>
              <DiffList diff={lastRun.diff} />
              <h4>③ 人工判定<InfoTip text="一致：结果可视为相同；预期差异：差异在预期内（如新增时间戳），备注原因；需修复：差异不正确，需要修改后重测。" /></h4>
              <div className="verdict-row">
                {['一致', '预期差异', '需修复'].map(v => (
                  <button key={v} className={`btn btn-outline ${verdict === v ? 'selected' : ''}`} onClick={() => setVerdict(v)}>{v}</button>
                ))}
                <input placeholder="备注（可解释差异原因，便于复核）" value={note} onChange={e => setNote(e.target.value)} />
                <button className="btn" onClick={saveVerdict} disabled={!verdict}>保存判定</button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 批量对比 */}
      <div className="card">
        <div className="card-head">
          <h3>批量对比（多条流程 + 同一组输入）<InfoTip text="一次对多条已发布流程跑同一组输入，适合迁移后整体验收。不勾选则默认全部已发布流程。" /></h3>
        </div>
        <div className="batch-head">
          <div className="batch-selects">
            {published.map(f => (
              <label key={f.id} className="chip">
                <input type="checkbox" checked={batchIds.has(f.id)} onChange={e => {
                  const next = new Set(batchIds);
                  if (e.target.checked) next.add(f.id); else next.delete(f.id);
                  setBatchIds(next);
                }} />
                {f.sourceCode}
              </label>
            ))}
          </div>
          <button className="btn btn-outline" onClick={runBatch} disabled={batchRunning || !runConfigured || !published.length}>
            {batchRunning ? <Spinner /> : '批量运行（勾选/全部）'}
          </button>
        </div>
        {batchResult && (
          <div className="batch-summary">
            <span>总数 {batchResult.consistency.total}</span>
            <span>人工判定一致 {batchResult.consistency.verdictConsistent}（{batchResult.consistency.rate}）</span>
            <span>自动 diff 相同 {batchResult.consistency.autoSame}（{batchResult.consistency.autoRate}）</span>
            <table className="table">
              <thead><tr><th>流程</th><th>记录</th><th>diff 项数</th><th>错误</th></tr></thead>
              <tbody>
                {batchResult.results.map((r: any) => (
                  <tr key={r.flowId}>
                    <td>{r.flow?.sourceCode ?? r.flowId}</td>
                    <td>{r.recordId > 0 ? `#${r.recordId}` : '—'}</td>
                    <td>{r.diff?.length ?? 0}</td>
                    <td className="err-text small">{r.r10?.error || r.r20?.error || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 历史记录 */}
      <div className="card table-card">
        <h3>对比测试历史（修正 → 再测闭环）<InfoTip text="每一次对比都会留档。修复问题后可点「再次运行」用相同输入复测，并重新判定。" /></h3>
        <table className="table">
          <thead><tr><th>记录</th><th>流程</th><th>时间</th><th>判定</th><th>备注</th><th>操作</th></tr></thead>
          <tbody>
            {(records ?? []).length === 0 && <tr><td colSpan={6} style={{ padding: 0 }}><EmptyState icon="🗂" title="暂无对比记录" desc="完成一次对比后，记录会保存在这里，方便复核与导出。" /></td></tr>}
            {(records ?? []).map(r => {
              const f = flows?.find(x => x.id === r.flowId);
              return (
                <tr key={r.id}>
                  <td className="mono">#{r.id}</td>
                  <td>{f?.sourceCode ?? r.flowId}</td>
                  <td className="small">{fmtTime(r.createdAt)}</td>
                  <td><VerdictTag v={r.verdict} /></td>
                  <td className="small">{r.note || '—'}</td>
                  <td className="nowrap">
                    <button className="btn-link" onClick={() => setViewRecord(r)}>查看</button>
                    <button className="btn-link" onClick={() => rerun(r)}>再次运行</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {viewRecord && <RecordModal r={viewRecord} flowName={flows?.find(x => x.id === viewRecord.flowId)?.sourceCode ?? ''} onClose={() => setViewRecord(null)} />}
      {toast}
    </div>
  );
}

function VerdictTag({ v }: { v: string }) {
  const cls = { '一致': 'ok', '预期差异': 'info', '需修复': 'err' }[v] ?? 'muted';
  return <span className={`tag tag-${cls}`}>{v || '未判定'}</span>;
}

function RunPanel({ title, r }: { title: string; r: RunResultShape }) {
  const [tab, setTab] = useState<'response' | 'request'>('response');
  const okText = r.error ? 'err-text' : (r.httpStatus && r.httpStatus >= 200 && r.httpStatus < 300 ? 'ok-text' : 'err-text');
  return (
    <div className="run-panel">
      <h4>{title}</h4>
      <div className="kv">
        <span>HTTP <b className={okText}>{r.httpStatus ?? '—'}</b></span>
        <span>业务 code <b>{r.bizCode ?? '—'}</b></span>
        <span>耗时 <b>{fmtMs(r.durationMs)}</b></span>
        {r.tokenUsage != null && <span>token 用量 <b className="mono small">{JSON.stringify(r.tokenUsage)}</b></span>}
      </div>
      {r.error && <div className="alert alert-err small">{r.error}</div>}
      <div className="mini-tabs">
        <button className={tab === 'response' ? 'active' : ''} onClick={() => setTab('response')}>响应</button>
        <button className={tab === 'request' ? 'active' : ''} onClick={() => setTab('request')}>请求</button>
      </div>
      {tab === 'response'
        ? <JsonView value={r.responseRaw || JSON.stringify(r.response, null, 2)} maxHeight={260} />
        : <JsonView value={{ method: r.requestMethod, path: r.requestPath, body: r.requestBody }} maxHeight={260} />}
    </div>
  );
}

const DIFF_TYPE_LABEL: Record<string, string> = {
  added: '2.0 多出',
  removed: '2.0 缺失',
  changed: '值不同',
  typeChanged: '类型不同',
};

function DiffList({ diff }: { diff: DiffItem[] }) {
  if (!diff.length) return <div className="alert alert-ok">两系统响应结构完全一致（没有发现差异）。</div>;
  return (
    <div className="diff-list">
      {diff.map((d, i) => (
        <div key={i} className={`diff-item diff-${d.type}`}>
          <span className="tag">{DIFF_TYPE_LABEL[d.type] ?? d.type}</span>
          <span className="mono diff-path">{d.path}</span>
          <div className="diff-vals">
            {d.oldValue !== undefined && <div className="diff-old mono small">- {JSON.stringify(d.oldValue)}</div>}
            {d.newValue !== undefined && <div className="diff-new mono small">+ {JSON.stringify(d.newValue)}</div>}
            {d.similarity !== undefined && <span className="muted small">长文本相似度 {(d.similarity * 100).toFixed(1)}%</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function RecordModal({ r, flowName, onClose }: { r: CompareRecord; flowName: string; onClose: () => void }) {
  const run10: RunResultShape = JSON.parse(r.result10 || '{}');
  const run20: RunResultShape = JSON.parse(r.result20 || '{}');
  const diff: DiffItem[] = JSON.parse(r.diffJson || '[]');
  return (
    <Modal title={`对比记录 #${r.id}（${flowName}）`} width={1080} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>关闭</button>}>
      <dl className="kv">
        <dt>时间</dt><dd>{fmtTime(r.createdAt)}</dd>
        <dt>判定</dt><dd><VerdictTag v={r.verdict} /></dd>
        <dt>备注</dt><dd>{r.note || '—'}</dd>
        <dt>输入</dt><dd className="mono small">{r.inputsText}</dd>
      </dl>
      <div className="run-side">
        <RunPanel title="智能体 1.0（源）" r={run10} />
        <RunPanel title="智能体 2.0（目标）" r={run20} />
      </div>
      <h4>结构化 diff（{diff.length} 项）</h4>
      <DiffList diff={diff} />
    </Modal>
  );
}
