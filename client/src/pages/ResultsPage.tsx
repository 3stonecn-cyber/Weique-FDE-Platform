// 结果与报表页：结果总表 / 占位汇总 / 待回填 / 残留问题 + 多格式导出
import React, { useState } from 'react';
import { api, DepRecord, downloadUrl, FlowRow, MigrationRecord, STATUS_LABEL } from '../api';
import { EmptyState, InfoTip, PageHeader, StatusTag, useAsync, fmtTime } from '../components/ui';
import { API_STATUS_LABEL, GLOSSARY_MAP } from '../help';

type Tab = 'results' | 'placeholders' | 'tofill' | 'residual';

const TABS: Array<{ id: Tab; label: string; desc: string }> = [
  { id: 'results', label: '结果总表', desc: '每条流程迁到了哪个工作流、版本号与校验结果' },
  { id: 'placeholders', label: '依赖汇总', desc: '迁移时复用/新建的 API、大模型、子流程清单' },
  { id: 'tofill', label: '待补全清单', desc: '需要人工补充的配置（迁移不会因此失败）' },
  { id: 'residual', label: '残留问题', desc: '失败记录与需要处理的问题' },
];

export function ResultsPage() {
  const [tab, setTab] = useState<Tab>('results');
  const [fmt, setFmt] = useState<'xlsx' | 'csv' | 'md'>('xlsx');
  const { data: migrations, loading, error } = useAsync<MigrationRecord[]>(() => api('/api/migrate/list'), [tab]);
  const { data: flows } = useAsync<FlowRow[]>(() => api('/api/flows'), []);
  const { data: deps } = useAsync<DepRecord[]>(() => api('/api/deps'), []);

  const flowOf = (id: number) => flows?.find(f => f.id === id);
  const exportKind = { results: 'results', placeholders: 'placeholders', tofill: 'to-fill', residual: 'residual' }[tab];

  const residualRows = (migrations ?? []).flatMap(m => {
    const flow = flowOf(m.flowId);
    const warnings: string[] = JSON.parse(m.warnings || '[]');
    const problems = warnings.filter(w => /残留|死节点|未接线|无法解析|无法映射|待确认|缺失/.test(w));
    const rows = problems.map(p => ({ id: `${m.id}-${p}`, 流程编码: flow?.sourceCode ?? '', 迁移记录: `#${m.id}`, 状态: STATUS_LABEL[m.status] ?? m.status, 问题: p }));
    if (m.error) rows.push({ id: `${m.id}-err`, 流程编码: flow?.sourceCode ?? '', 迁移记录: `#${m.id}`, 状态: STATUS_LABEL[m.status] ?? m.status, 问题: `执行失败: ${m.error}` });
    return rows;
  });

  return (
    <div className="page">
      <PageHeader
        title="结果与报表"
        desc="迁移完成后在这里核对结果：每条流程建成了哪个 2.0 工作流、发布版本、节点/连线是否与源一致；需要人工补的配置也会集中列在这里。"
      >
        <span className="hint">导出格式：</span>
        <select value={fmt} onChange={e => setFmt(e.target.value as any)}>
          <option value="xlsx">Excel (.xlsx)</option>
          <option value="csv">CSV</option>
          <option value="md">Markdown</option>
        </select>
        <button className="btn" onClick={() => downloadUrl(`/api/export/${exportKind}?fmt=${fmt}`)}>导出当前表</button>
      </PageHeader>

      <div className="tabs tabs-rich">
        {TABS.map(t => (
          <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)} title={t.desc}>
            <span className="tab-label">{t.label}</span>
            <span className="tab-desc">{t.desc}</span>
          </button>
        ))}
      </div>

      {loading && <div className="muted">加载中…</div>}
      {error && <div className="alert alert-err">{error}</div>}

      {tab === 'results' && (
        <div className="card table-card">
          <table className="table">
            <thead><tr>
              <th>源编码</th>
              <th>目标编码<InfoTip text="迁移后在 2.0 使用的工作流编码。带 * 表示因重名自动加了后缀。" /></th>
              <th>工作流 id<InfoTip text="2.0 里这条工作流的内部 id。可复制到 2.0 工作流列表搜索定位。" /></th>
              <th>发布版本<InfoTip text="发布成功后 2.0 生成的版本号；— 表示尚未发布。" /></th>
              <th>节点数（目标/源）<InfoTip text="读回校验结果：迁移后 2.0 的节点数 / 1.0 源的节点数，两者应一致。" /></th>
              <th>边数（目标/源）<InfoTip text="连线数量对比。目标可能略多于源，因为系统会补充变量引用所需的连线；源控制边不应丢失。" /></th>
              <th>API 状态<InfoTip text={GLOSSARY_MAP['已匹配 / 需补全 / 失败']} /></th>
              <th>状态<InfoTip text={GLOSSARY_MAP['残留变量 / 待补全']} /></th>
              <th>更新时间</th>
            </tr></thead>
            <tbody>
              {(migrations ?? []).length === 0 && <tr><td colSpan={9} className="muted center" style={{ padding: 0 }}><EmptyState icon="📊" title="暂无迁移记录" desc="先在「迁移执行」里完成一次迁移，结果会显示在这里。" /></td></tr>}
              {(migrations ?? []).map(m => {
                const flow = flowOf(m.flowId);
                const api = m.apiMappingSummary ? JSON.parse(m.apiMappingSummary) : null;
                const parsed = m.parsedSummary ? JSON.parse(m.parsedSummary) : null;
                const verify = m.verifySummary ? JSON.parse(m.verifySummary) : null;
                return (
                  <tr key={m.id} className={m.status === 'failed' ? 'row-err' : ''}>
                    <td><b>{flow?.sourceCode ?? ''}</b></td>
                    <td>{m.targetCodeFinal ?? flow?.targetCode ?? flow?.sourceCode ?? ''}{m.codeSuffixed ? ' *' : ''}</td>
                    <td className="mono">{m.targetWorkflowId ?? '—'}</td>
                    <td>{m.versionNumber ?? '—'}</td>
                    <td>{verify ? `${verify.target.nodeCount}/${verify.source.nodeCount}` : (parsed?.nodeCount ?? '—')}</td>
                    <td>{verify ? `${verify.target.edgeCount}/${verify.source.edgeCount}` : (parsed?.edgeCount ?? '—')}</td>
                    <td className="nowrap">
                      {api ? (
                        <span className="api-stats">
                          <span className="tag tag-ok">已匹配 {api.mapped}</span>
                          {api.degraded > 0 && <span className="tag tag-warn">需补全 {api.degraded}</span>}
                          {api.failed > 0 && <span className="tag tag-err">失败 {api.failed}</span>}
                        </span>
                      ) : '—'}
                    </td>
                    <td><StatusTag status={m.status} /></td>
                    <td className="small">{fmtTime(m.updatedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'placeholders' && (
        <div className="card table-card">
          <div className="table-note">迁移时用到的 API、大模型、子流程配置：绿色 id 表示复用了 2.0 已有配置，其他为系统新建。</div>
          <table className="table">
            <thead><tr>
              <th>类型</th>
              <th>2.0 配置 id</th>
              <th>版本 id</th>
              <th>名称</th>
              <th>已补全？<InfoTip text="否 = 该配置是系统新建的占位，需要到 2.0 里补全地址、密钥等字段后再使用。" /></th>
              <th>缺失内容</th>
            </tr></thead>
            <tbody>
              {(deps ?? []).filter(d => d.kind !== 'loopbody').length === 0 && (
                <tr><td colSpan={6} style={{ padding: 0 }}><EmptyState icon="🧩" title="暂无依赖登记" desc="完成一次迁移后，这里会列出流程用到的 API、大模型与子流程。" /></td></tr>
              )}
              {(deps ?? []).filter(d => d.kind !== 'loopbody').map(d => (
                <tr key={d.id} className={d.toFill ? 'row-warn' : ''}>
                  <td><span className="tag tag-info">{KIND_LABEL[d.kind] ?? d.kind}</span></td>
                  <td className="mono">{d.targetId ?? <span className="muted">（未创建）</span>}</td>
                  <td className="mono">{d.versionId ?? '—'}</td>
                  <td>{d.name}</td>
                  <td>{d.toFill ? <span className="warn-text">需补全</span> : <span className="ok-text">已就绪</span>}</td>
                  <td className="small err-text">{d.missingFields ? JSON.parse(d.missingFields).join('；') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'tofill' && (
        <div className="card table-card">
          <div className="table-note">这里列出「能迁移但需要人工补充」的配置，按清单到 2.0 里补全即可，不影响已发布的工作流。</div>
          <table className="table">
            <thead><tr><th>类型</th><th>名称</th><th>2.0 目标 id</th><th>待补全内容</th><th>登记时间</th></tr></thead>
            <tbody>
              {(deps ?? []).filter(d => d.toFill === 1).length === 0 && (
                <tr><td colSpan={5} style={{ padding: 0 }}><EmptyState icon="✅" title="没有待补全项" desc="所有依赖配置都已就绪，可以直接在 2.0 里使用。" /></td></tr>
              )}
              {(deps ?? []).filter(d => d.toFill === 1).map(d => (
                <tr key={d.id} className="row-warn">
                  <td>{KIND_LABEL[d.kind] ?? d.kind}</td>
                  <td>{d.name}</td>
                  <td className="mono">{d.targetId ?? '—'}</td>
                  <td className="small">{d.missingFields ? JSON.parse(d.missingFields).join('；') : '—'}</td>
                  <td className="small">{fmtTime(d.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'residual' && (
        <div className="card table-card">
          <div className="table-note">失败记录与残留问题。修复后可回到「迁移执行」对该流程点「断点续跑」。</div>
          <table className="table">
            <thead><tr><th>流程编码</th><th>迁移记录</th><th>状态</th><th>问题</th></tr></thead>
            <tbody>
              {residualRows.length === 0 && (
                <tr><td colSpan={4} style={{ padding: 0 }}><EmptyState icon="✅" title="没有残留问题" desc="所有迁移记录都没有发现待处理的问题。" /></td></tr>
              )}
              {residualRows.map(r => (
                <tr key={r.id}>
                  <td>{r.流程编码}</td><td className="mono">{r.迁移记录}</td><td>{r.状态}</td><td className="err-text small">{r.问题}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { api: 'API', llm: '大模型', subflow: '子流程', loopbody: '循环体' };
