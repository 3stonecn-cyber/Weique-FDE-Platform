// 登录页：用 AgentFlow 账号密码登录（FDE 侧只做校验转发 + 本地权限）
import { useState } from 'react';
import { api } from '../api';

export default function LoginPage(props: { onSuccess: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async () => {
    if (!username.trim() || !password) { setErr('请输入账号与密码'); return; }
    setBusy(true); setErr('');
    try {
      await api('/api/auth/login', { method: 'POST', body: { username: username.trim(), password } });
      props.onSuccess();
    } catch (e: any) {
      setErr(e?.message ?? '登录失败');
    } finally { setBusy(false); }
  };

  return (
    <div style={{
      minHeight: '100vh', display: 'grid', placeItems: 'center',
      background: 'linear-gradient(135deg,#0e1a4d 0%,#1c2567 32%,#3b1d7a 62%,#5720a8 85%,#6d28d9 100%)',
    }}>
      <div style={{
        width: 380, background: '#fff', borderRadius: 18, padding: '32px 30px',
        boxShadow: '0 24px 60px -20px rgba(0,0,0,.5)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <span style={{
            width: 36, height: 36, borderRadius: 10, display: 'grid', placeItems: 'center',
            background: 'linear-gradient(135deg,#6d28d9,#2563eb)', color: '#fff', fontWeight: 800,
          }}>F</span>
          <div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>FDE 平台</div>
            <div style={{ fontSize: 11.5, color: '#6b7686' }}>智能体工作流迁移控制台</div>
          </div>
        </div>
        <p style={{ fontSize: 12.5, color: '#6b7686', margin: '10px 0 18px', lineHeight: 1.6 }}>
          使用 <b>AgentFlow 平台账号</b>登录；权限由本系统管理员分配。
        </p>

        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 5 }}>账号</label>
        <input value={username} onChange={e => setUsername(e.target.value)} autoFocus
          onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
          style={I} placeholder="AgentFlow 用户名" />

        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', margin: '14px 0 5px' }}>密码</label>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
          style={I} placeholder="AgentFlow 密码" />

        {err && <div style={{ marginTop: 12, padding: '8px 11px', borderRadius: 8, background: '#fef2f2', color: '#b91c1c', fontSize: 12.5 }}>{err}</div>}

        <button onClick={submit} disabled={busy} style={{
          marginTop: 20, width: '100%', height: 42, borderRadius: 11, border: 'none', cursor: busy ? 'not-allowed' : 'pointer',
          background: 'linear-gradient(135deg,#6d28d9,#2563eb)', color: '#fff', fontSize: 14.5, fontWeight: 650,
          boxShadow: '0 10px 24px -12px rgba(79,70,229,.8)', opacity: busy ? .7 : 1,
        }}>{busy ? '登录中…' : '登录'}</button>

        <div style={{ marginTop: 14, fontSize: 11.5, color: '#94a3b8', textAlign: 'center' }}>
          账号由 AgentFlow 统一管理，本系统不存储密码
        </div>
      </div>
    </div>
  );
}

const I: React.CSSProperties = {
  width: '100%', height: 38, padding: '0 12px', borderRadius: 9,
  border: '1px solid #cbd5e1', fontSize: 13.5, outline: 'none', boxSizing: 'border-box',
};
