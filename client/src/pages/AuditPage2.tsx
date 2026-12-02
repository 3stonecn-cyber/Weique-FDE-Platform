// 操作日志（审计）
import { useEffect, useState } from 'react';
import { api } from '../api';

interface Row { id: number; at: string; username: string; action: string; actionLabel: string; targetType: string; targetId: string; status: string; ip: string; detail: string }

export default function AuditPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [actions, setActions] = useState<Array<{ key: string; label: string }>>([]);
  const [f, setF] = useState({ from: '', to: '', username: '', action: '', limit: 50, offset: 0 });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = async (next = f) => {
    setBusy(true);
    try {
      const qs = new URLSearchParams();
      if (next.from) qs.set('from', next.from);
      if (next.to) qs.set('to', next.to);
      if (next.username) qs.set('username', next.username);
      if (next.action) qs.set('action', next.action);
      qs.set('limit', String(next.limit)); qs.set('offset', String(next.offset));
      const r = await api<any>(`/api/audit?${qs.toString()}`);
      setRows(r.rows ?? []); setTotal(r.total ?? 0); setActions(r.actions ?? []);
    } catch (e: any) { setMsg(e?.message ?? '加载失败'); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line */ }, []);

  const page = Math.floor(f.offset / f.limit) + 1;
  const pages = Math.max(Math.ceil(total / f.limit), 1);

  return (
    <div style={{ padding: 20, maxWidth: 1360, margin: '0 auto' }}>
      <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>操作日志</h2>
      <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: 13 }}>
        记录登录、发布、验证、改配置、用户与角色变更、备份等关键动作（密码/token 已脱敏）。
      </p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value, offset: 0 })} style={I} />
        <input type="date" value={f.to} onChange={e => setF({ ...f, to: e.target.value, offset: 0 })} style={I} />
        <input placeholder="用户名" value={f.username} onChange={e => setF({ ...f, username: e.target.value, offset: 0 })} style={{ ...I, width: 130 }} />
        <select value={f.action} onChange={e => setF({ ...f, action: e.target.value, offset: 0 })} style={{ ...I, width: 170 }}>
          <option value="">全部动作</option>
          {actions.map(a => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
        <button onClick={() => void load()} disabled={busy} style={{ ...BTN, ...BTNP }}>{busy ? '查询中…' : '查询'}</button>
        <button onClick={() => { const d = { from: '', to: '', username: '', action: '', limit: 50, offset: 0 }; setF(d); void load(d); }} style={BTN}>重置</button>
      </div>

      {msg && <div style={{ marginBottom: 10, padding: '8px 11px', borderRadius: 8, background: '#fef2f2', color: '#b91c1c', fontSize: 12.5 }}>{msg}</div>}

      <div style={{ ...CARD }}>
        <table style={TBL}>
          <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>
            {['时间', '用户', '动作', '对象', '状态', 'IP', '详情'].map(h => <th key={h} style={TH}>{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                <td style={{ ...TD, fontSize: 12, color: '#64748b', whiteSpace: 'nowrap' }}>{r.at}</td>
                <td style={{ ...TD, fontWeight: 600 }}>{r.username || '—'}</td>
                <td style={TD}>{r.actionLabel || r.action}</td>
                <td style={{ ...TD, fontSize: 12, color: '#64748b' }}>{r.targetType}{r.targetId ? ` #${r.targetId}` : ''}</td>
                <td style={TD}>
                  <span style={{
                    padding: '2px 8px', borderRadius: 999, fontSize: 11.5, fontWeight: 650,
                    background: r.status === 'ok' ? 'rgba(22,163,74,.12)' : 'rgba(220,38,38,.12)',
                    color: r.status === 'ok' ? '#15803d' : '#b91c1c',
                  }}>{r.status === 'ok' ? '成功' : '失败'}</span>
                </td>
                <td style={{ ...TD, fontSize: 11.5, color: '#94a3b8', fontFamily: 'monospace' }}>{r.ip || '—'}</td>
                <td style={{ ...TD, fontSize: 11.5, color: '#64748b', maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.detail}>{r.detail || '—'}</td>
              </tr>
            ))}
            {!rows.length && !busy && <tr><td colSpan={7} style={{ ...TD, textAlign: 'center', color: '#94a3b8', padding: 28 }}>暂无记录</td></tr>}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 12.5, color: '#64748b' }}>
        <span>共 {total} 条 · 第 {page}/{pages} 页</span>
        <span style={{ flex: 1 }} />
        <button onClick={() => { const n = { ...f, offset: Math.max(f.offset - f.limit, 0) }; setF(n); void load(n); }} disabled={f.offset === 0 || busy} style={BTN}>上一页</button>
        <button onClick={() => { const n = { ...f, offset: f.offset + f.limit }; setF(n); void load(n); }} disabled={page >= pages || busy} style={BTN}>下一页</button>
      </div>
    </div>
  );
}

const CARD: React.CSSProperties = { background: '#fff', border: '1px solid #e3e8f0', borderRadius: 14, overflow: 'hidden' };
const TBL: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
const TH: React.CSSProperties = { padding: '10px 12px', fontSize: 11.5, fontWeight: 650, color: '#64748b' };
const TD: React.CSSProperties = { padding: '9px 12px', verticalAlign: 'middle' };
const I: React.CSSProperties = { height: 32, padding: '0 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12.5 };
const BTN: React.CSSProperties = { height: 32, padding: '0 13px', borderRadius: 9, border: '1px solid #e3e8f0', background: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' };
const BTNP: React.CSSProperties = { background: 'linear-gradient(135deg,#6d28d9,#2563eb)', color: '#fff', borderColor: 'transparent' };
