// ⌘K 全局搜索/命令面板：输入关键词过滤页面入口，回车或点击跳转
import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface PaletteItem {
  label: string;
  desc: string;
  hash: string;
  badge?: string;
}

export function CommandPalette({ items, onGo }: { items: PaletteItem[]; onGo: (hash: string) => void }) {
  const [open, setOpen] = useState(false);
  const [kw, setKw] = useState('');
  const [sel, setSel] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const k = kw.trim().toLowerCase();
    if (!k) return items;
    return items.filter(it => it.label.toLowerCase().includes(k) || it.desc.toLowerCase().includes(k));
  }, [kw, items]);

  useEffect(() => {
    setSel(0);
  }, [kw]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(o => !o);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => { window.removeEventListener('mousedown', close); clearTimeout(t); };
  }, [open]);

  const pick = (it: PaletteItem) => {
    setOpen(false);
    setKw('');
    onGo(it.hash);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(s + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (filtered[sel]) pick(filtered[sel]); }
  };

  return (
    <div className="pf-search" ref={boxRef} onClick={() => setOpen(true)}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" /><path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      <input
        ref={inputRef}
        placeholder="搜索工作流、任务、功能…"
        value={kw}
        onChange={e => setKw(e.target.value)}
        onKeyDown={onKeyDown}
        onClick={e => { e.stopPropagation(); setOpen(true); }}
        aria-label="全局搜索（⌘K）"
      />
      <span className="pf-kbd">⌘ K</span>
      {open && (
        <div className="pf-palette" role="listbox" onClick={e => e.stopPropagation()}>
          <div className="pf-palette-head">页面导航（↑↓ 选择 · 回车跳转 · Esc 关闭）</div>
          {filtered.length === 0 && <div className="pf-palette-empty">没有匹配「{kw}」的入口</div>}
          {filtered.map((it, i) => (
            <div key={it.hash + it.label} role="option" aria-selected={i === sel}
              className={`pf-palette-item ${i === sel ? 'sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => pick(it)}>
              <span className="k">#{i + 1}</span>
              <span>{it.label}</span>
              {it.badge && <span className="pf-badge">{it.badge}</span>}
              <span className="d">{it.desc}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
