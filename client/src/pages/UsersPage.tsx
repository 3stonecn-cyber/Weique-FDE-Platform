// 用户与角色管理：用户来自 AgentFlow，角色/权限矩阵本地自定义
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';

interface UserRow {
  platformUserId: string; username: string; displayName: string;
  platformRole: string; status: number; role: string; enabled: number;
  grantedBy: string; lastLoginAt: string | null; registered: boolean;
}
interface RoleRow { id: string; name: string; description: string; perms: string[]; builtin: number; updatedAt: string }
interface PermItem { key: string; label: string }

export default function UsersPage() {
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [perms, setPerms] = useState<PermItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<{ m: string; k: 'ok' | 'err' } | null>(null);
  const [editing, setEditing] = useState<RoleRow | null>(null);
  const [loading, setLoading] = useState(true);

  const toast = (m: string, k: 'ok' | 'err' = 'ok') => { setTip({ m, k }); setTimeout(() => setTip(null), 3500); };

  const load = async () => {
    setLoading(true);
    try {
      const [u, r, p] = await Promise.all([
        api<UserRow[]>('/api/users').catch(() => []),
        api<RoleRow[]>('/api/roles').catch(() => []),
        api<PermItem[]>('/api/users/perms').catch(() => []),
      ]);
      setUsers(u ?? []); setRoles(r ?? []); setPerms(p ?? []);
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const setUserRole = async (u: UserRow, role: string) => {
    setBusy(true);
    try {
      await api(`/api/users/${encodeURIComponent(u.platformUserId)}`, {
        method: 'PUT',
        body: { role, username: u.username, displayName: u.displayName, enabled: u.enabled },
      });
      toast(`已设置 ${u.username} 为「${roles.find(r => r.id === role)?.name ?? role}」`);
      await load();
    } catch (e: any) { toast(e?.message ?? '设置失败', 'err'); }
    finally { setBusy(false); }
  };

  const toggleEnabled = async (u: UserRow) => {
    setBusy(true);
    try {
      await api(`/api/users/${encodeURIComponent(u.platformUserId)}`, {
        method: 'PUT',
        body: { role: u.role || 'viewer', username: u.username, displayName: u.displayName, enabled: u.enabled ? 0 : 1 },
      });
      toast(u.enabled ? `已停用 ${u.username}` : `已启用 ${u.username}`);
      await load();
    } catch (e: any) { toast(e?.message ?? '操作失败', 'err'); }
    finally { setBusy(false); }
  };

  const saveRole = async (r: RoleRow) => {
    setBusy(true);
    try {
      await api(`/api/roles/${r.id}`, { method: 'PUT', body: { name: r.name, description: r.description, perms: r.perms } });
      toast(`角色「${r.name}」已保存`);
      setEditing(null);
      await load();
    } catch (e: any) { toast(e?.message ?? '保存失败', 'err'); }
    finally { setBusy(false); }
  };

  const createRole = async () => {
    const id = window.prompt('角色标识（小写字母开头，如 reviewer）：')?.trim();
    if (!id) return;
    const name = window.prompt('角色名称（如 审查员）：')?.trim();
    if (!name) return;
    setBusy(true);
    try {
      await api('/api/roles', { method: 'POST', body: { id, name, perms: ['view'] } });
      toast(`已创建角色「${name}」`);
      await load();
    } catch (e: any) { toast(e?.message ?? '创建失败', 'err'); }
    finally { setBusy(false); }
  };

  const delRole = async (r: RoleRow) => {
    if (!window.confirm(`确认删除角色「${r.name}」？`)) return;
    setBusy(true);
    try {
      await api(`/api/roles/${r.id}`, { method: 'DELETE' });
      toast('已删除');
      await load();
    } catch (e: any) { toast(e?.message ?? '删除失败', 'err'); }
    finally { setBusy(false); }
  };

  const roleName = (id: string) => roles.find(r => r.id === id)?.name ?? (id || '未授权');
  const sortedPerms = useMemo(() => perms, [perms]);

  return (
    <div style={{ padding: 20, maxWidth: 1280, margin: '0 auto' }}>
      {tip && (
        <div style={{
          position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 99,
          padding: '9px 16px', borderRadius: 9, color: '#fff', fontSize: 13,
          background: tip.k === 'err' ? '#dc2626' : '#16a34a', boxShadow: '0 8px 24px -8px rgba(0,0,0,.4)',
        }}>{tip.m}</div>
      )}

      <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>用户与角色</h2>
      <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: 13 }}>
        用户身份来自 <b>AgentFlow</b>（不在此处新增/改密）；<b>角色与权限矩阵在本系统自定义</b>。修改后该用户需重新登录生效。
      </p>

      <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        {([['users', '用户权限'], ['roles', '角色与权限矩阵']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} style={{
            padding: '8px 16px', borderRadius: 9, fontSize: 13, fontWeight: 650, cursor: 'pointer',
            border: '1px solid ' + (tab === k ? '#4f46e5' : '#e3e8f0'),
            background: tab === k ? '#eef2ff' : '#fff', color: tab === k ? '#4338ca' : '#6b7686',
          }}>{label}</button>
        ))}
        <span style={{ flex: 1 }} />
        <button onClick={() => void load()} style={BTN}>刷新</button>
        {tab === 'roles' && <button onClick={createRole} style={{ ...BTN, ...BTN_P }}>＋ 新建角色</button>}
      </div>

      {tab === 'users' && (
        <div style={CARD}>
          <table style={TBL}>
            <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>
              {['用户', 'AgentFlow 角色', '本系统角色', '状态', '最后登录', '操作'].map(h => <th key={h} style={TH}>{h}</th>)}
            </tr></thead>
            <tbody>
              {users.map(u => (
                <tr key={u.platformUserId} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={TD}>
                    <div style={{ fontWeight: 650 }}>{u.displayName || u.username}</div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{u.username} · {u.platformUserId}</div>
                  </td>
                  <td style={TD}><span style={{ fontSize: 12, color: '#64748b' }}>{u.platformRole || '—'}</span></td>
                  <td style={TD}>
                    <select value={u.role || ''} onChange={e => void setUserRole(u, e.target.value)} disabled={busy}
                      style={{ height: 30, padding: '0 8px', borderRadius: 7, border: '1px solid #cbd5e1', fontSize: 12.5 }}>
                      <option value="">未授权</option>
                      {roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </td>
                  <td style={TD}>
                    <span style={{
                      padding: '2px 8px', borderRadius: 999, fontSize: 11.5, fontWeight: 650,
                      background: u.enabled ? 'rgba(22,163,74,.12)' : 'rgba(100,116,139,.14)',
                      color: u.enabled ? '#15803d' : '#64748b',
                    }}>{u.enabled ? '启用' : '停用'}</span>
                  </td>
                  <td style={{ ...TD, fontSize: 11.5, color: '#94a3b8' }}>{u.lastLoginAt || '—'}</td>
                  <td style={TD}>
                    <button onClick={() => void toggleEnabled(u)} disabled={busy} style={{ ...BTN_SM, color: u.enabled ? '#dc2626' : '#15803d' }}>
                      {u.enabled ? '停用' : '启用'}
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && !users.length && (
                <tr><td colSpan={6} style={{ ...TD, textAlign: 'center', color: '#94a3b8', padding: 28 }}>
                  暂无用户（请确认系统配置中的 AgentFlow 地址与账号可用）
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'roles' && (
        <div style={{ display: 'grid', gap: 12 }}>
          {roles.map(r => (
            <div key={r.id} style={CARD}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #e3e8f0' }}>
                <b style={{ fontSize: 14 }}>{r.name}</b>
                <span style={{ fontSize: 11.5, color: '#94a3b8' }}>{r.id}</span>
                {!!r.builtin && <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 999, background: '#eef2ff', color: '#4338ca' }}>内置</span>}
                <span style={{ flex: 1 }} />
                <span style={{ fontSize: 12, color: '#64748b' }}>{r.perms.length} / {perms.length} 项权限</span>
                <button onClick={() => setEditing(editing?.id === r.id ? null : { ...r, perms: [...r.perms] })} style={BTN_SM}>
                  {editing?.id === r.id ? '收起' : '编辑权限'}
                </button>
                {!r.builtin && <button onClick={() => void delRole(r)} style={{ ...BTN_SM, color: '#dc2626' }}>删除</button>}
              </div>

              {editing?.id === r.id ? (
                <div style={{ padding: 16 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
                    {sortedPerms.map(p => {
                      const on = editing.perms.includes(p.key);
                      return (
                        <label key={p.key} style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
                          border: '1px solid ' + (on ? '#4f46e5' : '#e3e8f0'), borderRadius: 8,
                          background: on ? '#f5f7ff' : '#fff', cursor: 'pointer', fontSize: 12.5,
                        }}>
                          <input type="checkbox" checked={on} onChange={() => {
                            const next = on ? editing.perms.filter(x => x !== p.key) : [...editing.perms, p.key];
                            setEditing({ ...editing, perms: next });
                          }} />
                          <span style={{ fontWeight: on ? 650 : 400 }}>{p.label}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 10.5, color: '#94a3b8', fontFamily: 'monospace' }}>{p.key}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => void saveRole(editing)} disabled={busy} style={{ ...BTN, ...BTN_P }}>保存</button>
                    <button onClick={() => setEditing(null)} style={BTN}>取消</button>
                  </div>
                </div>
              ) : (
                <div style={{ padding: '10px 16px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {r.perms.length ? r.perms.map(k => (
                    <span key={k} style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 6, background: '#f1f5f9', color: '#475569' }}>
                      {perms.find(p => p.key === k)?.label ?? k}
                    </span>
                  )) : <span style={{ fontSize: 12, color: '#94a3b8' }}>（无权限）</span>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const CARD: React.CSSProperties = { background: '#fff', border: '1px solid #e3e8f0', borderRadius: 14, overflow: 'hidden' };
const TBL: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
const TH: React.CSSProperties = { padding: '10px 12px', fontSize: 11.5, fontWeight: 650, color: '#64748b' };
const TD: React.CSSProperties = { padding: '10px 12px', verticalAlign: 'middle' };
const BTN: React.CSSProperties = { height: 32, padding: '0 13px', borderRadius: 9, border: '1px solid #e3e8f0', background: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' };
const BTN_P: React.CSSProperties = { background: 'linear-gradient(135deg,#6d28d9,#2563eb)', color: '#fff', borderColor: 'transparent' };
const BTN_SM: React.CSSProperties = { height: 26, padding: '0 9px', borderRadius: 7, border: '1px solid #e3e8f0', background: '#fff', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' };
