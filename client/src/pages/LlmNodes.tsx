// 系统配置 · 模型节点：2.0 大模型配置的添加/编辑/删除/调用测试/设为默认
// 参考 2.0 平台 /llm 页面；数据来自 BFF /api/llm/configs（真实模式转发 2.0，Mock 模式内存仿真）
import React, { useEffect, useState } from 'react';
import { api, LlmConfigList, LlmConfigRow, LlmTestResult } from '../api';
import { InfoTip, Modal, useToast } from '../components/ui';

const PASSWORD_MASK = '•••••••';

const emptyForm = { name: '', modelName: '', endpoint: '', apiKey: '', status: '1' };

function fmtTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function statusOff(v: unknown): boolean {
  const s = String(v ?? '').toLowerCase();
  return s === '0' || s === 'false' || s === 'disabled' || s === 'inactive' || s === '停用';
}

export function LlmNodesSection(props: { onChanged: () => void }) {
  const [list, setList] = useState<LlmConfigList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<{ row: LlmConfigRow | null; form: typeof emptyForm } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<LlmConfigRow | null>(null);
  const [defaultBusy, setDefaultBusy] = useState<string | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testMsg, setTestMsg] = useState('你好，请简单介绍你自己。');
  const [testResult, setTestResult] = useState<LlmTestResult | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [toast, push] = useToast();

  const load = async (silent = false) => {
    setLoading(true);
    try {
      const l = await api<LlmConfigList>('/api/llm/configs');
      setList(l);
      setErr(null);
      if (!silent) push(`已读取 ${l.rows.length} 个模型配置`);
    } catch (e: any) {
      setErr(e.message);
      if (!silent) push(`读取模型配置失败：${e.message}`, 'err');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const notifyParent = () => {
    props.onChanged();
    window.dispatchEvent(new Event('wmc:settings-saved'));
  };

  const openCreate = () => setEditing({ row: null, form: { ...emptyForm } });
  const openEdit = (row: LlmConfigRow) =>
    setEditing({
      row,
      form: {
        name: row.name ?? '',
        modelName: row.modelName ?? '',
        endpoint: typeof row.endpoint === 'string' ? row.endpoint : '',
        apiKey: '', // 编辑时留空=保持原密钥；原密钥以掩码展示，不回显
        status: String(row.status ?? '1'),
      },
    });

  const submit = async () => {
    if (!editing) return;
    const f = editing.form;
    if (!f.name.trim()) return push('配置名称必填', 'err');
    if (!f.modelName.trim()) return push('模型名称（modelName）必填', 'err');
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: f.name.trim(),
        modelName: f.modelName.trim(),
        endpoint: f.endpoint.trim(),
        status: Number(f.status) === 0 ? 0 : 1,
      };
      // 掩码/空值不带 apiKey：服务端同样会过滤，避免误清空已有密钥
      if (f.apiKey.trim() && f.apiKey.trim() !== PASSWORD_MASK) body.apiKey = f.apiKey.trim();
      if (editing.row) {
        await api(`/api/llm/configs/${editing.row.id}`, { method: 'PUT', body });
        push('模型配置已更新');
      } else {
        const r = await api<{ id: string }>('/api/llm/configs', { method: 'POST', body });
        push(`已添加模型配置（id: ${r.id}）`);
      }
      setEditing(null);
      await load(true);
      notifyParent();
    } catch (e: any) {
      push(e.message, 'err');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row: LlmConfigRow) => {
    if (!window.confirm(`确认删除模型配置「${row.name}」（${row.modelName}）？\n删除不可恢复，若被迁移/构建任务引用，相关节点会丢失模型配置。`)) return;
    try {
      await api(`/api/llm/configs/${row.id}`, { method: 'DELETE' });
      push(`已删除「${row.name}」`);
      await load(true);
      notifyParent();
    } catch (e: any) {
      push(e.message, 'err');
    }
  };

  const setDefault = async (row: LlmConfigRow) => {
    if (defaultBusy) return;
    setDefaultBusy(row.id);
    try {
      await api(`/api/llm/configs/${row.id}/default`, { method: 'POST' });
      push(`默认模型已设为「${row.name}」`);
      await load(true);
      notifyParent();
    } catch (e: any) {
      push(e.message, 'err');
    } finally {
      setDefaultBusy(null);
    }
  };

  const openTest = (row: LlmConfigRow) => {
    setTesting(row);
    setTestMsg('你好，请简单介绍你自己。');
    setTestResult(null);
    setTestErr(null);
  };

  const runTest = async () => {
    if (!testing) return;
    setTestBusy(true);
    setTestErr(null);
    setTestResult(null);
    try {
      const r = await api<LlmTestResult>(`/api/llm/configs/${testing.id}/test`, { method: 'POST', body: { message: testMsg } });
      setTestResult(r);
      if (!r.reply) push('调用返回成功，但未解析到模型回复文本，可展开原始响应核对', 'warn');
    } catch (e: any) {
      setTestErr(e.message);
    } finally {
      setTestBusy(false);
    }
  };

  const defaultRow = list?.rows.find(r => r.id === list.defaultId) ?? null;

  return (
    <div className="card" id="llm-nodes-card">
      <div className="card-head">
        <h3>模型节点（2.0 大模型配置）<InfoTip text="对应 2.0 平台「/llm 大模型配置」页面：在这里添加、编辑、删除模型配置，并可以直接「调用测试」看模型是否连通、返回多快、消耗多少 token。其中「设为默认」的模型会被 AgentFlow 对话构建默认选用。接口基于 2.0 /api/llm-configs（更新/删除/测试接口现场待确认，如与实际不符请修改服务端 constants.ts）。" /></h3>
        <div className="card-actions">
          <button className="btn btn-outline btn-sm" onClick={() => load()} disabled={loading}>{loading ? '读取中…' : '刷新列表'}</button>
          <button className="btn btn-sm" onClick={openCreate}>+ 添加模型</button>
        </div>
      </div>
      <div className="hint">
        模型的 <b>API 密钥（apiKey）</b>只在新增/编辑时输入一次，列表只显示掩码、原值不落本地日志与存储；编辑时留空即保持不变。
        添加或设为默认后，「模型匹配」与 AgentFlow 对话框会同步看到。
      </div>
      {err && (
        <div className="alert alert-err llm-source-note">
          <span><b>读取模型配置失败：</b>{err}。请确认上方 2.0 地址/账号已保存并登录（点右上角「测试连接与登录」）。</span>
          <button className="btn btn-outline btn-sm" onClick={() => load()} disabled={loading}>重试</button>
        </div>
      )}
      {list && !err && (
        <div className="llm-summary">
          <div className="llm-summary-count">
            <b>{list.rows.length}</b>
            <span>个模型配置</span>
          </div>
          <div className="llm-summary-default">
            <span className="llm-summary-k">默认模型</span>
            {defaultRow
              ? <b>{defaultRow.name}<span className="llm-summary-code mono">{defaultRow.modelName}</span></b>
              : <span className="muted">未设置（AgentFlow 对话构建将提示选择）</span>}
            {list.fetchedAt && <span className="llm-summary-time">{fmtTime(list.fetchedAt)} 拉取</span>}
          </div>
        </div>
      )}
      {list && list.rows.length > 0 && (
        <div className="llm-list">
          {list.rows.map(r => {
            const isDefault = r.id === list.defaultId;
            const off = statusOff(r.status);
            const initial = (r.name || r.modelName || '?').trim().charAt(0).toUpperCase();
            return (
              <div key={r.id} className={`llm-item${isDefault ? ' is-default' : ''}${off ? ' is-off' : ''}`}>
                <div className="llm-avatar" aria-hidden>{initial}</div>
                <div className="llm-main">
                  <div className="llm-title-row">
                    <span className="llm-name">{r.name}</span>
                    {isDefault && <span className="tag tag-info">★ 默认</span>}
                    <span className={off ? 'tag tag-muted' : 'tag tag-ok'}>{off ? '已停用' : '启用'}</span>
                  </div>
                  <div className="llm-meta">
                    <span className="llm-chip mono" title={`模型编码 ${r.modelName}`}>{r.modelName}</span>
                    <span className="llm-endpoint mono" title={r.endpoint || '未配置接口地址'}>{r.endpoint || '未配置接口地址'}</span>
                    <span className={`llm-key ${r.has_apiKey ? 'on' : 'off'}`} title={r.has_apiKey ? '已配置密钥（仅掩码展示，不回显）' : '未配置密钥'}>
                      {r.has_apiKey ? '密钥已配置' : '未配置密钥'}
                    </span>
                  </div>
                  <div className="llm-id mono" title="2.0 模型配置 ID">ID {r.id}</div>
                </div>
                <div className="llm-actions">
                  {!isDefault && (
                    <button className="btn btn-outline btn-sm" title="设为 AgentFlow 对话默认模型" disabled={defaultBusy === r.id} onClick={() => setDefault(r)}>
                      {defaultBusy === r.id ? '设置中…' : '☆ 设为默认'}
                    </button>
                  )}
                  <button className="btn btn-outline btn-sm" title="发送一条消息，验证模型连通与响应" onClick={() => openTest(r)}>调用测试</button>
                  <button className="btn btn-outline btn-sm" onClick={() => openEdit(r)}>编辑</button>
                  <button className="btn btn-outline btn-sm danger-text" title="删除模型配置（不可恢复）" onClick={() => remove(r)}>删除</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {list && list.rows.length === 0 && !err && (
        <div className="hint">暂无模型配置：点右上角「+ 添加模型」创建第一个，或到 2.0 平台 /llm 页面维护后点「刷新列表」。</div>
      )}

      {editing && (
        <Modal
          title={editing.row ? `编辑模型配置 · ${editing.row.name}` : '添加模型配置'}
          width={560}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setEditing(null)}>取消</button>
              <button className="btn" onClick={submit} disabled={saving}>{saving ? '保存中…' : '保存'}</button>
            </>
          }
        >
          <div className="field">
            <label>配置名称 *（如 DeepSeek-V3、通义千问）</label>
            <input value={editing.form.name} placeholder="展示名称" onChange={e => setEditing(x => x && { ...x, form: { ...x.form, name: e.target.value } })} />
          </div>
          <div className="field">
            <label>模型编码（modelName）*</label>
            <input value={editing.form.modelName} placeholder="如 deepseek-v3 / qwen-turbo" onChange={e => setEditing(x => x && { ...x, form: { ...x.form, modelName: e.target.value } })} />
          </div>
          <div className="field">
            <label>接口地址（endpoint）</label>
            <input value={editing.form.endpoint} placeholder="如 http://192.168.1.117:1880/v1/chat/completions" onChange={e => setEditing(x => x && { ...x, form: { ...x.form, endpoint: e.target.value } })} />
          </div>
          <div className="field">
            <label>API 密钥（apiKey）<span className="hint-inline">（编辑时留空 = 保持原密钥不变）</span></label>
            <input
              type="password"
              value={editing.form.apiKey}
              placeholder={editing.row?.has_apiKey ? `${PASSWORD_MASK}（保持不变）` : '输入密钥（保存后仅显示掩码）'}
              onChange={e => setEditing(x => x && { ...x, form: { ...x.form, apiKey: e.target.value } })}
            />
            <div className="field-note"><span className="muted small">密钥仅在本页面输入一次；保存后任何列表/日志都不会回显明文。</span></div>
          </div>
          <div className="field">
            <label>状态</label>
            <select value={editing.form.status} onChange={e => setEditing(x => x && { ...x, form: { ...x.form, status: e.target.value } })}>
              <option value="1">启用</option>
              <option value="0">停用</option>
            </select>
          </div>
          {!editing.row && (
            <div className="hint" style={{ marginBottom: 0 }}>
              保存后会自动写入 2.0 平台（/api/llm-configs），「模型匹配」下拉与 AgentFlow 对话构建即可选用。
            </div>
          )}
        </Modal>
      )}

      {testing && (
        <Modal
          title={`调用测试 · ${testing.name}（${testing.modelName}）`}
          width={720}
          onClose={() => setTesting(null)}
          footer={<button className="btn" onClick={() => setTesting(null)}>关闭</button>}
        >
          <div className="field">
            <label>测试消息</label>
            <div className="chat-input-row">
              <input value={testMsg} onChange={e => setTestMsg(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !testBusy) runTest(); }} placeholder="给模型发一句话…" />
              <button className="btn" onClick={runTest} disabled={testBusy}>{testBusy ? <><span className="spinner spinner-dark" />调用中…</> : '调用测试'}</button>
            </div>
          </div>
          {testErr && <div className="alert alert-err small">调用失败：{testErr}<br /><span className="muted small">若 2.0 侧未提供 /test 接口（现场待确认），请到 2.0 /llm 页面核对测试入口。</span></div>}
          {testResult && (
            <div className="llm-test-result">
              <div className="llm-test-meta">
                <span className="tag tag-ok">✓ 调用成功</span>
                {testResult.latencyMs != null && <span>耗时 <b>{testResult.latencyMs}ms</b></span>}
                {testResult.tokenUsage && (
                  <span>token：<b>{testResult.tokenUsage.total}</b>（输入 {testResult.tokenUsage.prompt} / 输出 {testResult.tokenUsage.completion}）</span>
                )}
                {testResult.modelName && <span className="muted">模型 {testResult.modelName}</span>}
              </div>
              <div className="llm-reply">{testResult.reply || '（无文本回复）'}</div>
              {testResult.rawPreview && (
                <details>
                  <summary>原始响应（已脱敏）</summary>
                  <pre className="json-view">{testResult.rawPreview}</pre>
                </details>
              )}
            </div>
          )}
          {!testErr && !testResult && (
            <div className="hint">输入一句话后点「调用测试」：验证该模型连通性、响应内容、耗时与 token 消耗。</div>
          )}
        </Modal>
      )}

      {toast}
    </div>
  );
}
