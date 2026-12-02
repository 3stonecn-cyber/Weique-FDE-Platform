// 共享 UI 小组件：Modal、提示气泡、使用指南、状态标签、JSON 视图、阶段条、步骤引导
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiUrl } from '../api';
import { API_STATUS_HELP, API_STATUS_LABEL, GUIDE_STEPS, GLOSSARY, STAGE_HELP, STATUS_HELP } from '../help';

export function Modal(props: { title: string; width?: number; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') props.onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="modal" style={{ maxWidth: props.width ?? 860 }} role="dialog" aria-modal="true">
        <div className="modal-head">
          <span>{props.title}</span>
          <button className="btn-ghost btn-icon" onClick={props.onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

/**
 * 信息提示：点击问号弹出通俗说明（悬浮也可预览）。
 * 使用 portal 渲染，避免被表格滚动容器裁剪；键盘可访问。
 */
export function InfoTip({ text, label = '查看说明' }: { text: string; label?: string }) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) { setOpen(false); return; }
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(340, window.innerWidth - 24);
    const left = Math.min(Math.max(12, r.left + r.width / 2 - width / 2), window.innerWidth - width - 12);
    const above = r.bottom + 150 > window.innerHeight;
    setPos({ top: above ? r.top - 8 : r.bottom + 8, left, above });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <button ref={btnRef} type="button" className={`infotip ${open ? 'open' : ''}`} aria-label={label} title={label} onClick={toggle}>?</button>
      {open && pos && createPortal(
        <div
          className="infotip-pop"
          role="tooltip"
          style={{ top: pos.top, left: pos.left, transform: pos.above ? 'translateY(-100%)' : undefined }}
          onClick={e => e.stopPropagation()}
        >
          {text}
        </div>,
        document.body,
      )}
    </>
  );
}

/** 页面标题区：标题 + 一句通俗说明 + 操作区 */
export function PageHeader(props: { title: string; desc?: string; children?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div className="page-head-text">
        <h2>{props.title}</h2>
        {props.desc && <p className="page-desc">{props.desc}</p>}
      </div>
      {props.children && <div className="head-actions">{props.children}</div>}
    </div>
  );
}

/** 空状态：图标 + 说明 + 可选操作 */
export function EmptyState(props: { icon?: string; title: string; desc?: string; children?: React.ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden="true">{props.icon ?? '📋'}</div>
      <div className="empty-title">{props.title}</div>
      {props.desc && <div className="empty-desc">{props.desc}</div>}
      {props.children && <div className="empty-actions">{props.children}</div>}
    </div>
  );
}

/** 步骤引导条：让基础操作者一眼知道“现在到哪一步、下一步做什么” */
export function Steps(props: {
  steps: Array<{ title: string; desc?: string; status: 'done' | 'current' | 'pending'; onClick?: () => void }>;
}) {
  return (
    <div className="steps">
      {props.steps.map((s, i) => (
        <button
          key={i}
          type="button"
          className={`step step-${s.status} ${s.onClick ? 'clickable' : ''}`}
          onClick={s.onClick}
          disabled={!s.onClick}
          title={s.desc}
        >
          <span className="step-no">{s.status === 'done' ? '✓' : i + 1}</span>
          <span className="step-text">
            <span className="step-title">{s.title}</span>
            {s.desc && <span className="step-desc">{s.desc}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/** 「使用指南」弹窗：步骤 + 术语速查 */
export function HelpModal({ onClose }: { onClose: () => void }) {
  const terms = useMemo(() => GLOSSARY, []);
  return (
    <Modal title="使用指南 · 5 分钟上手" width={860} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>我知道了</button>}>
      <div className="guide-intro">
        这个控制台帮你把「智能体 1.0」的流程迁移到「智能体 2.0」。按下面的顺序操作即可，每一步都有提示；
        遇到不认识的词，点旁边的 <span className="infotip demo">?</span> 就能看到通俗解释。
      </div>
      <div className="guide-steps">
        {GUIDE_STEPS.map((s, i) => (
          <div key={i} className="guide-step">
            <div className="guide-step-no">{i + 1}</div>
            <div className="guide-step-body">
              <b>{s.title.replace(/^\d+\.\s*/, '')}</b>
              <p>{s.desc}</p>
            </div>
            {s.action && (
              <button className="btn btn-outline btn-sm" onClick={() => { location.hash = s.action!.hash; onClose(); }}>
                {s.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
      <h4 className="guide-sub">术语速查</h4>
      <div className="guide-glossary">
        {terms.map(t => (
          <div key={t.term} className="guide-term">
            <div className="guide-term-name">{t.term}</div>
            <div className="guide-term-plain">{t.plain}</div>
          </div>
        ))}
      </div>
      <div className="guide-foot-note">
        小提示：不确定的操作用「试运行」先走一遍，它不会在 2.0 留下任何东西；正式迁移失败时点「断点续跑」即可接着做。
      </div>
    </Modal>
  );
}

export function StatusTag({ status }: { status: string }) {
  const cls = { published: 'ok', written: 'ok', mapped: 'info', read_ok: 'info', deps_ready: 'info', failed: 'err', not_started: 'muted' }[status] ?? 'muted';
  const label = { published: '已发布', written: '已写入', mapped: '映射完成', read_ok: '读取成功', deps_ready: '占位完成', failed: '失败', not_started: '未开始' }[status] ?? status;
  return <span className={`tag tag-${cls}`} title={STATUS_HELP[status] ?? ''}>{label}</span>;
}

export function ApiStatusTag({ status }: { status: string }) {
  const cls = { mapped: 'ok', degraded: 'warn', failed: 'err', none: 'muted' }[status] ?? 'muted';
  return <span className={`tag tag-${cls}`} title={API_STATUS_HELP[status] ?? ''}>{API_STATUS_LABEL[status] ?? status}</span>;
}

export function JsonView({ value, maxHeight = 360 }: { value: unknown; maxHeight?: number }) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return <pre className="json-view" style={{ maxHeight }}>{text ?? 'null'}</pre>;
}

export function Spinner() {
  return <span className="spinner" />;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fn()
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick(t => t + 1) };
}

/** 订阅 SSE 迁移事件 */
export function useMigrationEvents(onEvent: (e: any) => void) {
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    const es = new EventSource(apiUrl('/api/events'));
    es.onmessage = (msg) => {
      try { cb.current(JSON.parse(msg.data)); } catch { /* ignore */ }
    };
    return () => es.close();
  }, []);
}

/** 阶段时间线条：STAGE_ORDER + 状态/耗时 */
export function StageTimeline(props: {
  stages: Array<{ stage: string; status: 'done' | 'running' | 'error' | 'pending'; durationMs: number | null }>;
  onSelect?: (stage: string) => void;
  selected?: string;
}) {
  return (
    <div className="stage-timeline">
      {props.stages.map(s => (
        <div key={s.stage} className={`stage-item st-${s.status} ${props.selected === s.stage ? 'selected' : ''}`}
          onClick={() => props.onSelect?.(s.stage)}
          title={`${STAGE_HELP[s.stage] ?? s.stage}${s.durationMs != null ? `（耗时 ${fmtMs(s.durationMs)}）` : ''}`}>
          <span className="stage-dot" />
          <span className="stage-name">{STAGE_LABEL_TEXT[s.stage] ?? s.stage}</span>
          {s.durationMs != null && <span className="stage-ms">{fmtMs(s.durationMs)}</span>}
        </div>
      ))}
    </div>
  );
}

const STAGE_LABEL_TEXT: Record<string, string> = {
  read_source: '读取源', parse: '解析', extract_deps: '抽取映射', match_address: '地址匹配',
  create_deps: '依赖创建', create_workflow: '建工作流', save_draft: '存draft', publish: '发布', verify: '读回校验',
};

export function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 只显示时分秒（设置页/模型页用），与 fmtTime 区分：不带日期 */
export function fmtClock(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

export function fmtTime(s: string): string {
  if (!s) return '';
  const d = new Date(s);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 复制文本（兼容非 https / 旧浏览器）：成功返回 true */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const okCopy = document.execCommand('copy');
    ta.remove();
    return okCopy;
  } catch {
    return false;
  }
}

export function useToast(): [React.ReactNode, (msg: string, kind?: 'ok' | 'err' | 'warn') => void] {
  const [items, setItems] = useState<Array<{ id: number; msg: string; kind: string }>>([]);
  const idRef = useRef(0);
  const push = (msg: string, kind: 'ok' | 'err' | 'warn' = 'ok') => {
    const id = ++idRef.current;
    // 相同提示不重复堆叠；最多同时展示 3 条，避免刷屏
    setItems(prev => prev.some(t => t.msg === msg) ? prev : [...prev, { id, msg, kind }].slice(-3));
    setTimeout(() => setItems(prev => prev.filter(t => t.id !== id)), 3500);
  };
  const icon = { ok: '✓ ', err: '✕ ', warn: '! ' };
  const node = (
    <div className="toast-wrap">
      {items.map(t => <div key={t.id} className={`toast toast-${t.kind}`}>{icon[t.kind as 'ok' | 'err' | 'warn'] ?? ''}{t.msg}</div>)}
    </div>
  );
  return [node, push];
}
