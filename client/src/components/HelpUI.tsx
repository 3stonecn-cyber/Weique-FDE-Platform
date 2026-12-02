// 帮助相关通用组件：引导条 / 字段问号 / 帮助抽屉
import { useEffect, useState } from 'react';
import { HELP } from '../helpText';

/** 页内引导条（可关闭，记忆在 localStorage） */
export function GuideBar(props: { id: string; helpKey: string }) {
  const storageKey = `wmc-guide-${props.id}`;
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
  });
  const h = HELP[props.helpKey];
  if (!h || closed) return null;
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 14px', marginBottom: 14,
      borderRadius: 11, border: '1px solid #c7d2fe',
      background: 'linear-gradient(135deg, rgba(109,40,217,.06), rgba(14,165,233,.06))',
    }}>
      <span style={{ fontSize: 15 }}>💡</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 650, color: '#4338ca' }}>{h.title}</div>
        <div style={{ fontSize: 12.5, color: '#475569', marginTop: 2, lineHeight: 1.6 }}>{h.body}</div>
      </div>
      <button onClick={() => { setClosed(true); try { localStorage.setItem(storageKey, '1'); } catch { /* ignore */ } }}
        style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', fontSize: 14 }} title="不再显示">✕</button>
    </div>
  );
}

/** 字段问号：hover 显示说明与示例 */
export function HelpDot(props: { helpKey: string }) {
  const h = HELP[props.helpKey];
  const [open, setOpen] = useState(false);
  if (!h) return null;
  return (
    <span style={{ position: 'relative', display: 'inline-flex', marginLeft: 4 }}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <span style={{
        width: 14, height: 14, borderRadius: '50%', display: 'grid', placeItems: 'center',
        fontSize: 10, fontWeight: 800, cursor: 'help',
        background: 'rgba(37,99,235,.12)', color: '#2563eb',
      }}>?</span>
      {open && (
        <div style={{
          position: 'absolute', left: 20, top: -4, zIndex: 80, width: 280, padding: '10px 12px',
          background: '#1f2733', color: '#e2e8f0', borderRadius: 9, fontSize: 12, lineHeight: 1.65,
          boxShadow: '0 12px 30px -10px rgba(0,0,0,.5)',
        }}>
          <div style={{ fontWeight: 700, color: '#fff', marginBottom: 3 }}>{h.title}</div>
          <div>{h.body}</div>
          {h.example && (
            <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,.15)', color: '#93c5fd', fontSize: 11.5 }}>
              示例：{h.example}
            </div>
          )}
        </div>
      )}
    </span>
  );
}

/** 帮助抽屉：按分类列出所有帮助条目 */
export function HelpDrawer(props: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  useEffect(() => { if (!props.open) setQ(''); }, [props.open]);
  if (!props.open) return null;
  const entries = Object.entries(HELP).filter(([k, v]) => {
    if (k.startsWith('err.')) return false;
    if (!q.trim()) return true;
    return (v.title + v.body + (v.example ?? '')).toLowerCase().includes(q.toLowerCase());
  });
  return (
    <>
      <div onClick={props.onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.4)', zIndex: 900 }} />
      <aside style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(560px, 94vw)', zIndex: 901,
        background: '#fff', borderLeft: '1px solid #e3e8f0', display: 'flex', flexDirection: 'column',
        boxShadow: '-20px 0 50px -20px rgba(15,23,42,.35)',
      }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #e3e8f0', display: 'flex', alignItems: 'center', gap: 10 }}>
          <b style={{ fontSize: 15 }}>使用帮助</b>
          <span style={{ flex: 1 }} />
          <button onClick={props.onClose} style={{ border: 'none', background: 'transparent', fontSize: 16, color: '#94a3b8', cursor: 'pointer' }}>✕</button>
        </div>
        <div style={{ padding: '10px 18px', borderBottom: '1px solid #f1f5f9' }}>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索：需求怎么写 / 编号规则 / 校验门禁…"
            style={{ width: '100%', height: 34, padding: '0 11px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12.5 }} />
        </div>
        <div style={{ flex: 1, overflow: 'auto', padding: '12px 18px' }}>
          {entries.map(([k, v]) => (
            <div key={k} style={{ marginBottom: 14, paddingBottom: 12, borderBottom: '1px solid #f1f5f9' }}>
              <div style={{ fontSize: 13, fontWeight: 650, color: '#1f2733' }}>{v.title}</div>
              <div style={{ fontSize: 12.5, color: '#475569', marginTop: 3, lineHeight: 1.7 }}>{v.body}</div>
              {v.example && (
                <div style={{ marginTop: 6, padding: '7px 10px', borderRadius: 7, background: '#f8fafc', fontSize: 12, color: '#334155', fontFamily: 'ui-monospace, monospace' }}>
                  {v.example}
                </div>
              )}
            </div>
          ))}
          {!entries.length && <div style={{ color: '#94a3b8', fontSize: 13, textAlign: 'center', padding: 30 }}>没有匹配的帮助内容</div>}
        </div>
      </aside>
    </>
  );
}
