// 备份管理
import { useEffect, useState } from 'react';
import { api } from '../api';

interface Bk { name: string; dir: string; at: string; dbBytes: number }

export default function BackupPage() {
  const [dir, setDir] = useState('');
  const [list, setList] = useState<Bk[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; k: 'ok' | 'err' } | null>(null);

  const load = async () => {
    try {
      const r = await api<any>('/api/backup/list');
      setDir(r.dir ?? ''); setList(r.backups ?? []);
    } catch (e: any) { setMsg({ t: e?.message ?? '加载失败', k: 'err' }); }
  };
  useEffect(() => { void load(); }, []);

  const run = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/api/backup/run', { method: 'POST' });
      setMsg({ t: `备份成功：${(r.dbBytes / 1024 / 1024).toFixed(1)}MB → ${r.dir}`, k: 'ok' });
      await load();
    } catch (e: any) { setMsg({ t: e?.message ?? '备份失败', k: 'err' }); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ padding: 20, maxWidth: 1100, margin: '0 auto' }}>
      <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>备份管理</h2>
      <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: 13 }}>
        每日 <b>02:30</b> 自动备份（SQLite 一致性快照 + 数据文件），保留最近 14 份。
        <br /><span style={{ color: '#b45309' }}>注意：<code>.wmc.key</code> 已随包备份——缺少它加密的密码将无法解密。</span>
      </p>

      {msg && (
        <div style={{ marginBottom: 12, padding: '9px 12px', borderRadius: 9, fontSize: 12.5,
          background: msg.k === 'ok' ? '#f0fdf4' : '#fef2f2', color: msg.k === 'ok' ? '#15803d' : '#b91c1c' }}>
          {msg.t}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 14, alignItems: 'center' }}>
        <button onClick={run} disabled={busy} style={{ height: 34, padding: '0 16px', borderRadius: 9, border: 'none', cursor: busy ? 'not-allowed' : 'pointer',
          background: 'linear-gradient(135deg,#6d28d9,#2563eb)', color: '#fff', fontSize: 13, fontWeight: 650 }}>
          {busy ? '备份中…' : '立即备份'}
        </button>
        <button onClick={() => void load()} style={{ height: 34, padding: '0 13px', borderRadius: 9, border: '1px solid #e3e8f0', background: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>刷新</button>
        <span style={{ fontSize: 12, color: '#94a3b8', marginLeft: 'auto', fontFamily: 'monospace' }}>{dir}</span>
      </div>

      <div style={{ background: '#fff', border: '1px solid #e3e8f0', borderRadius: 14, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>
            {['备份时间', '数据库大小', '路径'].map(h => <th key={h} style={{ padding: '10px 12px', fontSize: 11.5, fontWeight: 650, color: '#64748b' }}>{h}</th>)}
          </tr></thead>
          <tbody>
            {list.map(b => (
              <tr key={b.name} style={{ borderTop: '1px solid #f1f5f9' }}>
                <td style={{ padding: '9px 12px', fontWeight: 600 }}>{b.at}</td>
                <td style={{ padding: '9px 12px', color: '#64748b' }}>{(b.dbBytes / 1024 / 1024).toFixed(1)} MB</td>
                <td style={{ padding: '9px 12px', fontSize: 11.5, color: '#94a3b8', fontFamily: 'monospace' }}>{b.dir}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={3} style={{ padding: 28, textAlign: 'center', color: '#94a3b8' }}>暂无备份，点「立即备份」创建第一份</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
