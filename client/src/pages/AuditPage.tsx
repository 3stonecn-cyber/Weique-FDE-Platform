// 迁移结果对比：把「1.0 接口读取」与「DSL 上传」两种方式产出的结果做结构化核对
// 展示：源 JSON 哈希 / DSL 结构 diff / 依赖 diff / 读回校验 diff
import React, { useEffect, useMemo, useState } from 'react';
import { api, AuditCandidate, MigrationAudit } from '../api';
import { copyText, EmptyState, fmtTime, InfoTip, PageHeader, Spinner, useToast } from '../components/ui';

const MODE_LABEL: Record<string, string> = { v10: '1.0 接口', dsl: 'DSL 上传' };

function candidateLabel(c: AuditCandidate): string {
  return `#${c.migrationId} · ${c.sourceCode} → ${c.targetCode} · ${MODE_LABEL[c.sourceMode] ?? c.sourceMode} · ${c.versionNumber != null ? `v${c.versionNumber}` : c.status}${c.isTest ? ' · 测试' : ''}`;
}

export function AuditPage() {
  const [cands, setCands] = useState<AuditCandidate[] | null>(null);
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const [audit, setAudit] = useState<MigrationAudit | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, push] = useToast();

  const loadCands = async () => {
    setErr(null);
    try {
      const list = await api<AuditCandidate[]>('/api/audit/candidates');
      setCands(list);
      // 默认选同一源流程的两种方式；找不到就取最近两条
      const bySource = new Map<string, AuditCandidate[]>();
      for (const c of list) {
        const key = c.sourceId || c.sourceCode;
        bySource.set(key, [...(bySource.get(key) ?? []), c]);
      }
      const pair = [...bySource.values()].find(g => g.some(x => x.sourceMode === 'v10') && g.some(x => x.sourceMode === 'dsl'))
        ?? [...bySource.values()].find(g => g.length >= 2);
      if (pair) {
        const v10 = pair.find(x => x.sourceMode === 'v10') ?? pair[0];
        const dsl = pair.find(x => x.sourceMode === 'dsl' && x.migrationId !== v10.migrationId) ?? pair.find(x => x.migrationId !== v10.migrationId);
        setA(prev => prev ?? v10.migrationId);
        setB(prev => prev ?? dsl?.migrationId ?? null);
      } else if (list.length) {
        setA(prev => prev ?? list[0].migrationId);
        setB(prev => prev ?? list[1]?.migrationId ?? null);
      }
    } catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { loadCands(); }, []);

  const run = async () => {
    if (!a || !b) return;
    if (a === b) { push('请选择两条不同的迁移记录', 'warn'); return; }
    setLoading(true); setErr(null); setAudit(null);
    try {
      setAudit(await api<MigrationAudit>(`/api/audit/migrations/compare?a=${a}&b=${b}`));
    } catch (e: any) { setErr(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (a && b && a !== b) run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [a, b]);

  const candA = useMemo(() => cands?.find(c => c.migrationId === a), [cands, a]);
  const candB = useMemo(() => cands?.find(c => c.migrationId === b), [cands, b]);

  const copyConclusion = async () => {
    if (!audit) return;
    const lines = [
      '【双模式迁移结果对比】',
      `A：#${audit.a.migrationId} ${audit.a.sourceCode} → ${audit.a.targetCode}（${MODE_LABEL[audit.a.sourceMode] ?? audit.a.sourceMode}，2.0 工作流 ${audit.a.targetWorkflowId ?? '—'}）`,
      `B：#${audit.b.migrationId} ${audit.b.sourceCode} → ${audit.b.targetCode}（${MODE_LABEL[audit.b.sourceMode] ?? audit.b.sourceMode}，2.0 工作流 ${audit.b.targetWorkflowId ?? '—'}）`,
      `结论：${audit.consistent ? '一致' : '存在差异，请人工确认'}`,
      `源 JSON 哈希：A ${audit.source.hashA} / B ${audit.source.hashB}（${audit.source.equal ? '相同' : '不同'}）`,
      `DSL：A ${audit.dsl.aNodes} 节点/${audit.dsl.aEdges} 边，B ${audit.dsl.bNodes} 节点/${audit.dsl.bEdges} 边；仅 A ${audit.dsl.nodesOnlyA.length + audit.dsl.edgesOnlyA.length} 项，仅 B ${audit.dsl.nodesOnlyB.length + audit.dsl.edgesOnlyB.length} 项`,
      `依赖：API 仅A ${audit.deps.apisOnlyA.length}/仅B ${audit.deps.apisOnlyB.length}；LLM 仅A ${audit.deps.llmsOnlyA.length}/仅B ${audit.deps.llmsOnlyB.length}；子流程 仅A ${audit.deps.subflowsOnlyA.length}/仅B ${audit.deps.subflowsOnlyB.length}`,
      `校验：${audit.verify.available ? (audit.verify.equal ? '字段一致' : `${audit.verify.diffs.length} 项差异`) : '缺少校验记录'}`,
      '',
      ...audit.verify.diffs.map(d => `- 校验差异 ${d.field}：A=${String(d.a)} / B=${String(d.b)}`),
      ...audit.dsl.nodesOnlyA.map(x => `- 仅 A 节点：${x}`),
      ...audit.dsl.nodesOnlyB.map(x => `- 仅 B 节点：${x}`),
      ...audit.dsl.edgesOnlyA.map(x => `- 仅 A 边：${x}`),
      ...audit.dsl.edgesOnlyB.map(x => `- 仅 B 边：${x}`),
    ];
    const okCopy = await copyText(lines.join('\n'));
    push(okCopy ? '对比结论已复制' : '复制失败，请手动选择复制', okCopy ? 'ok' : 'err');
  };

  return (
    <div className="page">
      <PageHeader
        title="迁移结果对比"
        desc="把同一个 1.0 流程的两种读源方式（1.0 接口读取 / DSL 上传）产出的结果放在一起核对：源数据是否一致、2.0 画布结构是否一致、依赖复用是否一致、读回校验是否一致。"
      >
        <button className="btn btn-outline" onClick={loadCands}>刷新列表</button>
        <button className="btn btn-outline" onClick={copyConclusion} disabled={!audit}>复制结论</button>
      </PageHeader>

      <div className="guide-inline">
        <span className="guide-inline-title">怎么用</span>
        <span className="guide-inline-step">选 A、B 两条迁移记录</span>
        <span className="guide-inline-arrow">→</span>
        <span className="guide-inline-step">看顶部结论</span>
        <span className="guide-inline-arrow">→</span>
        <span className="guide-inline-step">有差异时逐项核对</span>
        <InfoTip text="推荐选择同一源流程（源流程 id 相同）分别用「1.0 接口」和「DSL 上传」迁移的两条记录。节点 id 与坐标由各次生成，对比时已忽略，只比较节点类型/名称与连线语义。" />
      </div>

      <div className="card">
        <div className="card-head"><h3>选择对比对象</h3><span className="muted small">A 通常选 1.0 接口读取，B 选 DSL 上传</span></div>
        {err && <div className="alert alert-err small">{err}</div>}
        {!cands && <div className="muted" style={{ padding: 12 }}><Spinner /> 正在读取迁移记录…</div>}
        {cands && cands.length === 0 && (
          <EmptyState icon="⚖" title="还没有可对比的迁移记录" desc="先在「迁移执行」里完成至少一次迁移，再来这里对比。" />
        )}
        {cands && cands.length > 0 && (
          <>
            <div className="audit-select">
              <label>A 侧</label>
              <select value={a ?? ''} onChange={e => setA(Number(e.target.value) || null)}>
                <option value="">— 选择迁移记录 —</option>
                {cands.map(c => <option key={c.migrationId} value={c.migrationId}>{candidateLabel(c)}</option>)}
              </select>
              <button className="btn btn-outline btn-sm" onClick={() => { const x = a; setA(b); setB(x); }} disabled={!a || !b}>交换</button>
            </div>
            <div className="audit-select">
              <label>B 侧</label>
              <select value={b ?? ''} onChange={e => setB(Number(e.target.value) || null)}>
                <option value="">— 选择迁移记录 —</option>
                {cands.map(c => <option key={c.migrationId} value={c.migrationId}>{candidateLabel(c)}</option>)}
              </select>
              <button className="btn btn-sm" onClick={run} disabled={!a || !b || a === b || loading}>{loading ? '对比中…' : '重新对比'}</button>
            </div>
            {candA && candB && candA.sourceId !== candB.sourceId && (
              <div className="alert alert-warn small">A、B 的 1.0 源流程 id 不同（{candA.sourceId || '空'} / {candB.sourceId || '空'}），对比结果仅供参考。</div>
            )}
          </>
        )}
      </div>

      {loading && <div className="card"><div className="muted" style={{ padding: 16 }}><Spinner /> 正在对比两条迁移记录…</div></div>}

      {audit && (
        <>
          <div className={`card audit-verdict ${audit.consistent ? 'audit-ok' : 'audit-diff'}`}>
            <div className="audit-verdict-main">
              <span className={`tag ${audit.consistent ? 'tag-ok' : 'tag-warn'}`}>{audit.consistent ? '两种方式结果一致' : '存在差异，需人工确认'}</span>
              <span className="muted small">{audit.source.note}</span>
            </div>
            <div className="audit-verdict-grid">
              <AuditSideCard title="A 侧" side={audit.a} />
              <AuditSideCard title="B 侧" side={audit.b} />
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h3>源 JSON 哈希<InfoTip text="把 1.0 源 JSON 按字段名排序后再做 SHA-256（取前 16 位），排除键顺序影响。两条记录源数据完全一致时哈希相同。" /></h3><span className={`tag ${audit.source.equal ? 'tag-ok' : 'tag-err'}`}>{audit.source.equal ? '相同' : '不同'}</span></div>
              <div className="hash-row"><span className="muted">A</span><code>{audit.source.hashA}</code></div>
              <div className="hash-row"><span className="muted">B</span><code>{audit.source.hashB}</code></div>
              {!audit.source.equal && <div className="alert alert-warn small">源数据不一致：请确认 B 侧上传的 DSL 是否与 A 侧读取的是同一版流程（导出后是否又被编辑过）。</div>}
            </div>

            <div className="card">
              <div className="card-head"><h3>读回校验<InfoTip text="迁移发布后自动读回 2.0 工作流做校验：节点/边数量、残留变量、未绑定 API/模型等。这里逐字段比较两次迁移的校验结果。" /></h3><span className={`tag ${!audit.verify.available ? 'tag-muted' : audit.verify.equal ? 'tag-ok' : 'tag-warn'}`}>{!audit.verify.available ? '缺少记录' : audit.verify.equal ? '一致' : `${audit.verify.diffs.length} 项差异`}</span></div>
              {!audit.verify.available && <div className="muted small">至少一侧还没执行到「读回校验」阶段。</div>}
              {audit.verify.available && (
                <table className="table small">
                  <thead><tr><th>字段</th><th>A</th><th>B</th></tr></thead>
                  <tbody>
                    {audit.verify.diffs.length === 0 && <tr><td colSpan={3} className="ok-text center">所有校验字段一致</td></tr>}
                    {audit.verify.diffs.map(d => (
                      <tr key={d.field} className="row-warn"><td>{d.field}</td><td>{String(d.a)}</td><td>{String(d.b)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h3>2.0 画布结构<InfoTip text="按「节点类型 + 名称」比较节点，按「边的两端节点名称」比较连线，忽略每次生成的不同 id 与坐标，以及 metadata.name。" /></h3>
              <span className={`tag ${!audit.dsl.available ? 'tag-muted' : audit.dsl.equal ? 'tag-ok' : 'tag-warn'}`}>{!audit.dsl.available ? '缺少 DSL' : audit.dsl.equal ? '一致' : '有差异'}</span>
            </div>
            <div className="dsl-stat-grid">
              <div className="dsl-stat"><span className="muted small">节点（A / B）</span><b>{audit.dsl.aNodes} / {audit.dsl.bNodes}</b><span className="muted small">匹配 {audit.dsl.matchedNodes}</span></div>
              <div className="dsl-stat"><span className="muted small">边（A / B）</span><b>{audit.dsl.aEdges} / {audit.dsl.bEdges}</b><span className="muted small">匹配 {audit.dsl.matchedEdges}</span></div>
            </div>
            <div className="grid-2">
              <DiffList title="仅 A 有" nodes={audit.dsl.nodesOnlyA} edges={audit.dsl.edgesOnlyA} />
              <DiffList title="仅 B 有" nodes={audit.dsl.nodesOnlyB} edges={audit.dsl.edgesOnlyB} />
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>{audit.dsl.note}</div>
          </div>

          <div className="card">
            <div className="card-head"><h3>依赖复用<InfoTip text="比较两侧 API / 大模型 / 子流程分别复用了 2.0 的哪个配置（或标记为新建）。同一源流程的两次迁移，依赖复用结果应一致。" /></h3><span className={`tag ${audit.deps.equal ? 'tag-ok' : 'tag-warn'}`}>{audit.deps.equal ? '一致' : '有差异'}</span></div>
            <table className="table small">
              <thead><tr><th>类型</th><th>仅 A 使用</th><th>仅 B 使用</th></tr></thead>
              <tbody>
                <DepRow label="API" a={audit.deps.apisOnlyA} b={audit.deps.apisOnlyB} />
                <DepRow label="大模型" a={audit.deps.llmsOnlyA} b={audit.deps.llmsOnlyB} />
                <DepRow label="子流程" a={audit.deps.subflowsOnlyA} b={audit.deps.subflowsOnlyB} />
              </tbody>
            </table>
          </div>
        </>
      )}

      {toast}
    </div>
  );
}

function AuditSideCard(props: { title: string; side: MigrationAudit['a'] }) {
  const s = props.side;
  return (
    <div className="audit-side">
      <div className="audit-side-head"><b>{props.title}</b><span className="tag tag-muted">{MODE_LABEL[s.sourceMode] ?? s.sourceMode}</span></div>
      <div className="small"><b>{s.sourceCode}</b> → {s.targetCode}</div>
      <div className="muted small">迁移 #{s.migrationId} · {s.status} · {fmtTime(s.updatedAt)}</div>
      <div className="muted small mono">2.0 工作流 {s.targetWorkflowId ?? '—'}{s.versionNumber != null ? ` · v${s.versionNumber}` : ''}</div>
    </div>
  );
}

function DiffList(props: { title: string; nodes: string[]; edges: string[] }) {
  const total = props.nodes.length + props.edges.length;
  return (
    <div className="diff-list">
      <div className="diff-list-head">{props.title}（{total} 项）</div>
      {total === 0 && <div className="ok-text small">无</div>}
      {props.nodes.length > 0 && (
        <div className="diff-group">
          <span className="muted small">节点</span>
          {props.nodes.slice(0, 40).map(x => <div key={x} className="diff-item">{x}</div>)}
          {props.nodes.length > 40 && <div className="muted small">…等 {props.nodes.length} 项</div>}
        </div>
      )}
      {props.edges.length > 0 && (
        <div className="diff-group">
          <span className="muted small">边</span>
          {props.edges.slice(0, 40).map(x => <div key={x} className="diff-item">{x}</div>)}
          {props.edges.length > 40 && <div className="muted small">…等 {props.edges.length} 项</div>}
        </div>
      )}
    </div>
  );
}

function DepRow(props: { label: string; a: string[]; b: string[] }) {
  return (
    <tr className={props.a.length || props.b.length ? 'row-warn' : ''}>
      <td>{props.label}</td>
      <td>{props.a.length ? props.a.join('、') : <span className="muted">—</span>}</td>
      <td>{props.b.length ? props.b.join('、') : <span className="muted">—</span>}</td>
    </tr>
  );
}
