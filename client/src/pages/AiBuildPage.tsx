// ============================================================
// 「AI 构建」：FDE 出提示词 → Agent 建+验 → 回传 JSON → FDE 登记
// 布局：左侧步骤导航（联动） + 右侧可折叠区块
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { GuideBar, HelpDot } from '../components/HelpUI';
import { humanizeError } from '../helpText';
import { useFolderSource } from './BuildPage';

interface AibuildRow {
  id: number; name: string; code: string; app_type: string; agent: string;
  status: string; verify_status: string; work_status: string;
  workflow_id: string | null; version_number: number | null;
  node_count: number | null; edge_count: number | null;
  doc_url: string; summary: string; created_at: string; updated_at: string;
}
interface TaskLite { id: number; name: string; code: string; appType: string }
interface TagLite { id: string; name: string; color?: string }
interface FolderLite { id: string; name: string }

const STATUS: Record<string, { label: string; cls: string }> = {
  prompt: { label: '已出提示词', cls: 'muted' },
  registered: { label: '已登记', cls: 'info' },
  verified: { label: '已验证通过', cls: 'ok' },
  failed: { label: '失败', cls: 'err' },
  needs_input: { label: '待补充', cls: 'warn' },
  suspicious: { label: '核验异常', cls: 'err' },
};
const AGENTS = ['DSH', 'WorkBuddy', 'Qoder', '其他 Agent'];
const REQ_TEMPLATES: Array<{ label: string; text: string }> = [
  { label: '文书优化', text: '支持上传附件或直接录入；先让用户确认优化类型与风格；生成优化后正文与修改说明；最后输出文件。' },
  { label: '文书审查', text: '上传文书或粘贴文本；按审查清单逐项检查，输出不合格/提醒/合格及条款依据；生成审查报告文件。' },
  { label: '材料脱敏', text: '支持附件或文本输入；规则+模型两级脱敏（姓名/手机/身份证/案号等）；输出脱敏小结与脱敏后文件。' },
  { label: '公文撰写', text: '先收集文种/事由/主送/发文机关等要求；AI 起草并展示初稿；人工审阅补充后定稿；输出红头或普通公文。' },
];
const SECS = [
  { id: 'basic', n: 1, label: '基本信息', hint: '名称/编号/类型/分组/标签' },
  { id: 'req', n: 2, label: '需求', hint: '输入·处理·交互·输出' },
  { id: 'prompt', n: 3, label: '提示词', hint: '复制给 Agent 执行' },
  { id: 'reg', n: 4, label: '登记', hint: '回传 JSON 登记' },
] as const;

const ICONS: Record<string, React.ReactNode> = {
  basic: <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="4" y="3" width="16" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.7"/><circle cx="12" cy="9.5" r="2.3" stroke="currentColor" strokeWidth="1.7"/><path d="M8.5 16c.7-1.6 2-2.4 3.5-2.4s2.8.8 3.5 2.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg>,
  req: <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16v4z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/><path d="M13 6l4 4" stroke="currentColor" strokeWidth="1.7"/></svg>,
  prompt: <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.7"/><path d="M7.5 9.5l2.5 2.5-2.5 2.5M12.5 14.5h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  reg: <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="5" y="4" width="14" height="17" rx="2.5" stroke="currentColor" strokeWidth="1.7"/><path d="M9 3h6v3H9z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/><path d="M9 12.5l2 2 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  table: <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.7"/><path d="M3.5 9.5h17M9.5 9.5v10" stroke="currentColor" strokeWidth="1.7"/></svg>,
};

const cls = (...a: Array<string | false | undefined>) => a.filter(Boolean).join(' ');

export default function AiBuildPage() {
  const [tip, setTip] = useState<{ msg: string; kind: 'ok' | 'err' | 'warn' } | null>(null);
  const toast = (msg: string, kind: 'ok' | 'err' | 'warn' = 'ok') => {
    // 错误类提示统一转成业务语言
    const text = kind === 'err' ? humanizeError(msg) : msg;
    setTip({ msg: text, kind }); window.setTimeout(() => setTip(null), 3600);
  };

  // 基本信息
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [appType, setAppType] = useState('chatbot');
  const [visibility, setVisibility] = useState(1);
  const [description, setDescription] = useState('');
  const [agent, setAgent] = useState(AGENTS[0]);
  const [folderId, setFolderId] = useState('');
  const [tagNames, setTagNames] = useState<string[]>(['通用任务']);
  const [allTags, setAllTags] = useState<TagLite[]>([]);

  // 需求
  // 需求三栏：人工录入 / AI 优化 / AI 规范化（保留历史，可追溯）
  const [reqRaw, setReqRaw] = useState('');
  const [reqPolished, setReqPolished] = useState('');
  const [reqNormalized, setReqNormalized] = useState('');
  const [reqSource, setReqSource] = useState<'raw' | 'polished' | 'normalized'>('raw');
  const [reqCompare, setReqCompare] = useState(false);
  const activeReq = reqSource === 'raw' ? reqRaw : reqSource === 'polished' ? reqPolished : reqNormalized;
  const setActiveReq = (v: string) => {
    if (reqSource === 'raw') setReqRaw(v);
    else if (reqSource === 'polished') setReqPolished(v);
    else setReqNormalized(v);
  };
  const [modelId, setModelId] = useState('');
  const [defaultModelId, setDefaultModelId] = useState('');
  const [models, setModels] = useState<Array<{ id: string; name?: string; modelName?: string }>>([]);
  const [optBusy, setOptBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  // 提示词
  const [prompt, setPrompt] = useState('');
  const [recordId, setRecordId] = useState<number | null>(null);
  const [skill, setSkill] = useState<{ name: string; content: string; source: string; path: string; tried?: string[] } | null>(null);
  const [skillOpen, setSkillOpen] = useState(false);
  const [skillMode, setSkillMode] = useState<'normalize' | 'polish'>('normalize');

  // 登记
  const [reportText, setReportText] = useState('');
  const [dragOn, setDragOn] = useState(false);
  const [regResult, setRegResult] = useState<any>(null);

  const [rows, setRows] = useState<AibuildRow[]>([]);
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [taskId, setTaskId] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);

  // 折叠 / 导航
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState<string>('basic');
  const [flash, setFlash] = useState<string | null>(null);
  const spyLock = useRef(0); // 点击后短暂锁定，避免滚动监听把高亮抢回去

  const reqRef = useRef<HTMLTextAreaElement>(null);
  const reportRef = useRef<HTMLTextAreaElement>(null);
  const { tree: folderTree, reload: reloadFolders } = useFolderSource();

  const toggle = (id: string) => setCollapsed(p => ({ ...p, [id]: !p[id] }));

  const load = async () => {
    try {
      const [rs, ts, ml, sk, tg] = await Promise.all([
        api<AibuildRow[]>('/api/aibuild/tasks').catch(() => []),
        api<any[]>('/api/build/tasks').catch(() => []),
        api<any>('/api/llm/configs').catch(() => null),
        api<any>('/api/aibuild/skill').catch(() => null),
        api<any>('/api/build/tags').catch(() => null),
      ]);
      setRows(rs ?? []);
      setTasks((ts ?? []).map((t: any) => ({ id: t.id, name: t.name, code: t.code, appType: t.appType })));
      if (ml) {
        const list = (ml.rows ?? []).map((m: any) => ({ id: m.id, name: m.name, modelName: m.modelName }));
        setModels(list);
        setDefaultModelId(ml.defaultId ?? '');
        setModelId(prev => prev || ml.defaultId || list[0]?.id || '');
      }
      if (sk) setSkill(sk);
      if (tg?.tags) setAllTags(tg.tags);
    } catch (e: any) { toast(e?.message ?? '加载失败', 'err'); }
  };

  const refreshTags = async () => {
    try {
      const tg = await api<{ tags: TagLite[] }>('/api/build/tags');
      setAllTags(tg?.tags ?? []);
      toast(`已从 AgentFlow 刷新 ${tg?.tags?.length ?? 0} 个标签`, 'ok');
    } catch (e: any) { toast(e?.message ?? '刷新标签失败', 'err'); }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line */ }, []);

  // 需求/JSON 框自适应
  useEffect(() => {
    for (const el of [reqRef.current, reportRef.current]) {
      if (!el) continue;
      el.style.height = 'auto';
      el.style.height = `${Math.min(Math.max(el.scrollHeight, 120), 460)}px`;
    }
  }, [activeReq, reportText]);

  // 滚动联动左侧导航：滚动容器是平台外壳的 .main（不是 window）
  useEffect(() => {
    const scroller = (document.querySelector('.pf-main, .main') as HTMLElement | null) ?? null;
    // ③ 在右栏常驻（sticky），永远"在顶部"，不参与滚动探测
    const SPY = ['basic', 'req', 'reg'] as const;
    const onScroll = () => {
      if (Date.now() < spyLock.current) return; // 点击后的平滑滚动期间不抢高亮
      const base = scroller ? scroller.getBoundingClientRect().top : 0;
      let cur: string = 'basic';
      let best = -Infinity;
      for (const id of SPY) {
        const el = document.getElementById(`sec-${id}`);
        if (!el) continue;
        const rel = el.getBoundingClientRect().top - base;
        if (rel <= 48 && rel > best) { best = rel; cur = id; }
      }
      setActive(cur);
    };
    if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => {
      if (scroller) scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Ctrl/Cmd + Enter 合成
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void compose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 分组（按应用类型过滤，取最新的 2.0 目录）
  const folders = useMemo(() => {
    const want = appType === 'chatbot' ? 2 : appType === 'subagent' ? 3 : 1;
    const out: FolderLite[] = [];
    const walk = (nodes: any[], depth: number) => {
      for (const n of nodes ?? []) {
        if (!n?.category || n.category === want) out.push({ id: n.id, name: (depth ? '　'.repeat(depth) : '') + n.name });
        if (n.children?.length) walk(n.children, depth + 1);
      }
    };
    walk(folderTree as any[], 0);
    return out;
  }, [folderTree, appType]);

  const stepDone = useMemo(() => ({
    basic: !!(name.trim() && code.trim()),
    req: !!activeReq.trim(),
    prompt: !!prompt,
    reg: !!regResult,
  }), [name, code, activeReq, prompt, regResult]);

  const jump = (id: string) => {
    setCollapsed(p => ({ ...p, [id]: false }));
    setActive(id); // 点击立即高亮，不等滚动结束
    spyLock.current = Date.now() + 1000; // 平滑滚动期间锁住探测
    if (id === 'prompt') {
      // ③ 提示词在右侧常驻面板：不滚动页面，改为高亮脉冲提示位置
      setFlash('prompt');
      window.setTimeout(() => setFlash(null), 1100);
      return;
    }
    requestAnimationFrame(() => {
      const el = document.getElementById(`sec-${id}`);
      if (!el) return;
      const scroller = document.querySelector('.pf-main, .main') as HTMLElement | null;
      if (scroller) {
        const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12;
        scroller.scrollTo({ top: Math.max(offset, 0), behavior: 'smooth' });
      } else {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const pickTask = (v: string) => {
    setTaskId(v);
    const t = tasks.find(x => String(x.id) === v);
    if (t) { setName(t.name); setCode(t.code); setAppType(t.appType); }
  };

  const optimize = async (mode: 'polish' | 'normalize') => {
    const base = reqRaw.trim() || activeReq.trim();
    if (!base) return toast('请先在「人工录入」写需求', 'warn');
    setOptBusy(true);
    try {
      const r = await api<{ text: string; engine: string; note?: string }>('/api/aibuild/optimize', {
        method: 'POST', body: { text: base, mode, modelId: modelId || defaultModelId || undefined },
      });
      // 写入对应栏并切换为「用它生成提示词」，三栏内容都保留
      if (mode === 'polish') { setReqPolished(r.text); setReqSource('polished'); }
      else { setReqNormalized(r.text); setReqSource('normalized'); }
      toast(r.engine === 'llm'
        ? (mode === 'polish' ? '已整理录入内容（通顺 + 补全）' : '已按规则规范化（五段结构）')
        : (r.note ?? '已原样返回'), r.engine === 'llm' ? 'ok' : 'warn');
    } catch (e: any) { toast(e?.message ?? '优化失败', 'err'); }
    finally { setOptBusy(false); }
  };

  const compose = async () => {
    if (!name.trim()) return toast('请填写名称', 'warn');
    if (!activeReq.trim()) return toast('请填写需求', 'warn');
    setBusy(true);
    try {
      const r = await api<{ id: number; prompt: string }>('/api/aibuild/prompt', {
        method: 'POST',
        body: {
          basic: { name, code, appType, visibility, description, tags: tagNames, folderId, folderName: folders.find(f => f.id === folderId)?.name ?? '' },
          requirement: activeReq.trim(),
          requirementVersions: { raw: reqRaw, polished: reqPolished, normalized: reqNormalized },
          requirementSource: reqSource,
          agent,
          env: { modelId: modelId || defaultModelId },
        },
      });
      setPrompt(r.prompt); setRecordId(r.id); setRegResult(null);
      setCollapsed(p => ({ ...p, prompt: false }));
      toast('已合成完整提示词', 'ok');
      await load();
      jump('prompt');
    } catch (e: any) { toast(e?.message ?? '合成失败', 'err'); }
    finally { setBusy(false); }
  };

  const copyPrompt = async () => {
    try { await navigator.clipboard.writeText(prompt); toast('提示词已复制，可发给 Agent', 'ok'); }
    catch { toast('复制失败，请手动选择', 'err'); }
  };
  const downloadPrompt = () => {
    const blob = new Blob([prompt], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${code || name || 'aibuild'}-prompt.md`;
    a.click(); URL.revokeObjectURL(a.href);
  };

  const register = async (payload?: { text?: string; file?: File }) => {
    const text = payload?.text ?? reportText;
    if (!payload?.file && !text.trim()) return toast('请粘贴或拖入 Agent 回传的 JSON', 'warn');
    setBusy(true);
    try {
      let r: any;
      // 登记时把当前表单的「基本信息 + 需求三栏 + 完整提示词」一并提交，保证后续回填有数据
      const ctx = {
        recordId: recordId ?? undefined,
        agent,
        basic: {
          name, code, appType, visibility, description, tags: tagNames, folderId,
          folderName: folders.find(f => f.id === folderId)?.name ?? '',
        },
        env: { modelId: modelId || defaultModelId },
        requirementVersions: { raw: reqRaw, polished: reqPolished, normalized: reqNormalized },
        requirementSource: reqSource,
        prompt,
      };
      if (payload?.file) {
        const form = new FormData(); form.append('file', payload.file);
        form.append('ctx', JSON.stringify(ctx));
        r = await api<any>('/api/aibuild/register', { method: 'POST', form });
      } else {
        r = await api<any>('/api/aibuild/register', { method: 'POST', body: { report: text, ...ctx } });
      }
      setRegResult(r);
      toast(`登记成功：${STATUS[r.status]?.label ?? r.status}`, r.status === 'verified' ? 'ok' : 'warn');
      await load();
    } catch (e: any) { toast(e?.message ?? '登记失败', 'err'); }
    finally { setBusy(false); }
  };

  const fillFromRecord = async (id: number) => {
    setBusy(true);
    try {
      const d = await api<any>(`/api/aibuild/tasks/${id}`);
      const m = d.meta ?? {}; const b = m.basic ?? {};
      setName(b.name ?? d.name ?? '');
      setCode(b.code ?? d.code ?? '');
      setAppType(b.appType ?? d.app_type ?? 'chatbot');
      setVisibility(Number(b.visibility ?? 1));
      setDescription(b.description ?? '');
      setTagNames(Array.isArray(b.tags) ? b.tags : []);
      setFolderId(b.folderId ?? '');
      const rv = d.requirementVersions ?? m.requirementVersions ?? {};
      const raw = String(rv.raw ?? m.requirement ?? d.requirement ?? '');
      const pol = String(rv.polished ?? '');
      const nor = String(rv.normalized ?? '');
      setReqRaw(raw); setReqPolished(pol); setReqNormalized(nor);
      // 还原来源；若该栏为空但其他栏有内容，回落到有内容的栏
      const want = (m.requirementSource as any) ?? (nor ? 'normalized' : pol ? 'polished' : 'raw');
      const hasAny = !!(raw.trim() || pol.trim() || nor.trim());
      const pick = (want === 'raw' ? raw : want === 'polished' ? pol : nor).trim()
        ? want : (nor.trim() ? 'normalized' : pol.trim() ? 'polished' : 'raw');
      setReqSource(pick);
      if (!hasAny) toast('该记录只登记了构建结果，没有保存需求内容（可回填基本信息与提示词）', 'warn');
      setAgent(m.agent ?? d.agent ?? AGENTS[0]);
      const env = m.env ?? {};
      if (env.modelId) setModelId(env.modelId);
      setRecordId(id); setPrompt(d.prompt ?? ''); setRegResult(null);
      toast(`已回填记录 #${id}（基本信息 / 需求三栏 / 提示词）`, 'ok');
      jump('req');
    } catch (e: any) { toast(e?.message ?? '回填失败', 'err'); }
    finally { setBusy(false); }
  };

  const openEdit = (r: AibuildRow) => setEdit({ ...r });

  const saveEdit = async () => {
    if (!edit) return;
    if (!String(edit.name ?? '').trim()) return toast('名称不能为空', 'warn');
    setBusy(true);
    try {
      await api(`/api/aibuild/tasks/${edit.id}`, {
        method: 'PUT',
        body: {
          name: edit.name, code: edit.code, app_type: edit.app_type, agent: edit.agent,
          workflow_id: edit.workflow_id ?? '', version_number: edit.version_number ?? '',
          node_count: edit.node_count ?? '', edge_count: edit.edge_count ?? '',
          doc_url: edit.doc_url ?? '', summary: edit.summary ?? '',
          verify_status: edit.verify_status ?? '', status: edit.status ?? '',
        },
      });
      toast('已保存', 'ok'); setEdit(null); await load();
    } catch (e: any) { toast(e?.message ?? '保存失败', 'err'); }
    finally { setBusy(false); }
  };

  const recheck = async (id: number) => {
    setBusy(true);
    try {
      const r = await api<any>(`/api/aibuild/tasks/${id}/recheck`, { method: 'POST' });
      toast(r.cross?.exists ? `核验通过（已发布 v${r.cross.publishedVersion ?? '-'}）` : '核验：平台未找到该工作流', r.cross?.exists ? 'ok' : 'warn');
      await load();
      if (detail && detail.id === id) await openDetail(id);
    } catch (e: any) { toast(e?.message ?? '核验失败', 'err'); }
    finally { setBusy(false); }
  };

  const removeRow = async (id: number) => {
    if (!window.confirm(`确认删除登记记录 #${id}？（只删本地记录，不影响平台工作流）`)) return;
    setBusy(true);
    try {
      await api(`/api/aibuild/tasks/${id}`, { method: 'DELETE' });
      toast('已删除', 'ok');
      if (detail?.id === id) setDetail(null);
      await load();
    } catch (e: any) { toast(e?.message ?? '删除失败', 'err'); }
    finally { setBusy(false); }
  };

  /** 转到「AgentFlow 构建」用同一 workflowId 迭代 */
  const goIterate = async (id: number) => {
    setBusy(true);
    try {
      const r = await api<any>(`/api/aibuild/tasks/${id}/to-build`, { method: 'POST' });
      toast(`已创建构建任务 #${r.taskId}（绑定工作流 ${r.workflowId}），正在跳转…`, 'ok');
      setDetail(null);
      window.setTimeout(() => { location.hash = '#/build'; }, 600);
    } catch (e: any) { toast(e?.message ?? '跳转失败', 'err'); }
    finally { setBusy(false); }
  };

  const openDetail = async (id: number) => {
    try { setDetail(await api<any>(`/api/aibuild/tasks/${id}`)); }
    catch (e: any) { toast(e?.message ?? '打开失败', 'err'); }
  };

  const openSkill = async (mode: 'normalize' | 'polish') => {
    setSkillMode(mode); setSkillOpen(true);
    try {
      const sk = await api<any>(`/api/aibuild/skill?mode=${mode}`);
      if (sk) setSkill(sk);
    } catch { /* 静默 */ }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragOn(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void register({ file: f });
  };

  return (
    <div className="aib">
      {tip && <div className={`aib-toast ${tip.kind}`}>{tip.msg}</div>}

      <div className="aib-hero">
        <h1>AI 构建</h1>
        <p>FDE 说清需求并合成提示词；Agent（DSH / WorkBuddy / Qoder…）在平台建好并验证，再把 JSON 回传登记。</p>
        <div className="aib-hero-actions">
          <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => { void load(); void reloadFolders(); toast('已刷新（含目录）', 'ok'); }}>刷新</button>
        </div>
      </div>

      <GuideBar id="aibuild" helpKey="guide.aibuild" />

      <div className="aib-shell">
        {/* 图标导航（未选中只有图标） */}
        <nav className="aib-rail">
          {SECS.map(sc => (
            <button key={sc.id} className={cls('aib-rail-item', active === sc.id && 'on', stepDone[sc.id as keyof typeof stepDone] && 'done')}
              onClick={() => jump(sc.id)} aria-label={sc.label}>
              {ICONS[sc.id]}
              <span className="aib-rail-tip">{sc.label}</span>
            </button>
          ))}
        </nav>

        {/* 左：录入 */}
        <div className="aib-col">
          {/* ① 基本信息 */}
          <section className={cls('aib-card', active === 'basic' && 'active')} id="sec-basic">
            <div className="aib-card-head aib-fold-head" onClick={() => toggle('basic')}>
              <span className={cls('aib-fold-caret', collapsed.basic && 'closed')}>▾</span>
              <span className={cls('aib-secicon', active === 'basic' && 'on', stepDone.basic && 'done')}>{ICONS.basic}</span>
              <div className="aib-headtext"><h3>基本信息</h3><span className="aib-hint">名称 · 编号 · 类型 · 分组 · 标签</span></div>
              <span className="aib-grow" />
              <span onClick={e => e.stopPropagation()}>
                <select className="aib-select aib-select-sm" style={{ width: 200 }} value={taskId} onChange={e => pickTask(e.target.value)}>
                  <option value="">— 从构建任务带入 —</option>
                  {tasks.map(t => <option key={t.id} value={t.id}>#{t.id} {t.name}</option>)}
                </select>
              </span>
            </div>
            {!collapsed.basic && (
              <div className="aib-card-body aib-card-body-tight">
                <div className="aib-grid-basic">
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 5' }}>
                    <span className="aib-label">名称 <i>*</i></span>
                    <input className="aib-input aib-input-sm" value={name} onChange={e => setName(e.target.value)} placeholder="如：材料文书优化" />
                  </label>
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 3' }}>
                    <span className="aib-label">编号</span>
                    <input className="aib-input aib-input-sm aib-mono" value={code} onChange={e => setCode(e.target.value)} placeholder="test06_pxl_2" />
                  </label>
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 2' }}>
                    <span className="aib-label">类型</span>
                    <select className="aib-select aib-select-sm" value={appType} onChange={e => setAppType(e.target.value)}>
                      <option value="chatbot">Chatbot</option><option value="workflow">WorkFlow</option><option value="subagent">SubAgent</option>
                    </select>
                  </label>
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 2' }}>
                    <span className="aib-label">权限</span>
                    <select className="aib-select aib-select-sm" value={visibility} onChange={e => setVisibility(Number(e.target.value))}>
                      <option value={1}>共享</option><option value={0}>私有</option>
                    </select>
                  </label>

                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 3' }}>
                    <span className="aib-label">执行 Agent</span>
                    <select className="aib-select aib-select-sm" value={agent} onChange={e => setAgent(e.target.value)}>
                      {AGENTS.map(a => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </label>
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 4' }}>
                    <span className="aib-label">分组 <span style={{ fontWeight: 400 }}>（取自 AgentFlow 目录）</span></span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <select className="aib-select aib-select-sm" style={{ flex: 1 }} value={folderId} onChange={e => setFolderId(e.target.value)}>
                        <option value="">不使用分组</option>
                        {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select>
                      <button className="aib-btn aib-btn-ghost aib-btn-sm" style={{ height: 34 }} onClick={() => reloadFolders()} title="从 2.0 重新拉取目录">↻</button>
                    </div>
                  </label>
                  <label className="aib-field aib-field-tight" style={{ gridColumn: 'span 5' }}>
                    <span className="aib-label">描述（≤200 字，可留空由 Agent 生成）</span>
                    <input className="aib-input aib-input-sm" maxLength={200} value={description} onChange={e => setDescription(e.target.value)} />
                  </label>

                  <div className="aib-field aib-field-tight" style={{ gridColumn: 'span 12' }}>
                    <span className="aib-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      标签 <span style={{ fontWeight: 400 }}>（取自 AgentFlow 标签库）</span>
                      <button className="aib-btn aib-btn-ghost aib-btn-sm" style={{ height: 22, padding: '0 8px' }} onClick={refreshTags} title="从 2.0 重新获取标签">↻ 刷新</button>
                    </span>
                    <div className="aib-tagbox">
                      {allTags.map(t => {
                        const on = tagNames.includes(t.name);
                        return (
                          <span key={t.id} className={cls('aib-tag', t.color || 'gray', on && 'on')}
                            onClick={() => setTagNames(on ? tagNames.filter(x => x !== t.name) : [...tagNames, t.name])}>
                            <span className="box" />{t.name}
                          </span>
                        );
                      })}
                      {!allTags.length && <span style={{ fontSize: 12, color: 'var(--muted)' }}>（未取到标签，点「↻ 刷新」重试）</span>}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ② 需求 */}
          <section className={cls('aib-card', active === 'req' && 'active')} id="sec-req">
            <div className="aib-card-head aib-fold-head" onClick={() => toggle('req')}>
              <span className={cls('aib-fold-caret', collapsed.req && 'closed')}>▾</span>
              <span className={cls('aib-secicon', active === 'req' && 'on', stepDone.req && 'done')}>{ICONS.req}</span>
              <div className="aib-headtext"><h3>需求</h3><span className="aib-hint">输入 · 处理 · 人工交互 · 输出</span></div>
              <span className="aib-grow" />
              <span style={{ display: 'flex', gap: 6 }} onClick={e => e.stopPropagation()}>
                <select className="aib-select aib-select-sm" style={{ width: 176 }} value={modelId} onChange={e => setModelId(e.target.value)} title="优化所用模型（系统配置 · 模型节点）">
                  {!models.length && <option value="">（无可用模型）</option>}
                  {models.map(m => <option key={m.id} value={m.id}>{(m.name || m.modelName || m.id)}{m.id === defaultModelId ? ' · 默认' : ''}</option>)}
                </select>
                <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => openSkill(skillMode)} title="查看优化规则">规则</button>
                <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={() => optimize('polish')} disabled={optBusy || !models.length}
                  title="只整理录入内容：补全 + 通顺，保持自然语言">✦ AI 优化需求</button>
                <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={() => optimize('normalize')} disabled={optBusy || !models.length}
                  title="按规则规范化：输入/处理/人工交互/输出/约束 五段">⊞ AI 规范化</button>
              </span>
            </div>
            {!collapsed.req && (
              <>
                <div className="aib-card-body">
                  <div className="aib-reqtabs">
                    {([
                      { k: 'raw', no: '1', label: '人工录入' },
                      { k: 'polished', no: '2', label: 'AI 优化需求' },
                      { k: 'normalized', no: '3', label: 'AI 规范化' },
                    ] as const).map(c => {
                      const val = c.k === 'raw' ? reqRaw : c.k === 'polished' ? reqPolished : reqNormalized;
                      return (
                        <button key={c.k} type="button" className={cls('aib-reqtab', reqSource === c.k && 'on')}
                          onClick={() => setReqSource(c.k)}>
                          <span className="n">{c.no}</span>{c.label}
                          <span className="c">{val.length}</span>
                          {val.trim() ? <span className="dot" title="已有内容" /> : null}
                        </button>
                      );
                    })}
                    <span style={{ flex: 1 }} />
                    <HelpDot helpKey="req.source" />
                    <button type="button" className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => setReqCompare(v => !v)}>
                      {reqCompare ? '收起对比' : '并排对比'}
                    </button>
                  </div>

                  {reqCompare ? (
                    <div className="aib-reqgrid">
                      {([
                        { k: 'raw', no: '1', label: '人工录入', val: reqRaw, ph: '例如：支持上传附件或直接录入；…' },
                        { k: 'polished', no: '2', label: 'AI 优化需求', val: reqPolished, ph: '点「✦ AI 优化需求」后保留优化结果。' },
                        { k: 'normalized', no: '3', label: 'AI 规范化', val: reqNormalized, ph: '点「⊞ AI 规范化」后保留五段结构。' },
                      ] as const).map(c => (
                        <div key={c.k} className={cls('aib-reqcell', reqSource === c.k && 'used')}>
                          <div className="aib-reqcell-h">
                            <span className="tagno">{c.no}</span><span>{c.label}</span>
                            <span className="src" onClick={() => setReqSource(c.k)}>{reqSource === c.k ? '✓ 当前' : '用它'}</span>
                          </div>
                          <textarea readOnly value={c.val} placeholder={c.ph} />
                          <div className="aib-reqcell-f">{c.val.length}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="aib-reqedit">
                      <textarea className="aib-textarea aib-textarea-auto" maxLength={4000} value={activeReq}
                        onChange={e => setActiveReq(e.target.value)}
                        placeholder={{
                          raw: '例如：支持上传附件或直接录入；先让用户确认优化类型与风格；生成优化后正文和修改说明；最后输出文件。',
                          polished: '点「✦ AI 优化需求」后，这里保留优化结果（补全 + 通顺，不套结构）。',
                          normalized: '点「⊞ AI 规范化」后，这里保留五段结构（输入/处理/人工交互/输出/约束）。',
                        }[reqSource]} />
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>快捷模板（写入①）：</span>
                    {REQ_TEMPLATES.map(t => (
                      <span key={t.label} className="aib-chip" onClick={() => { setReqRaw(t.text); setReqSource('raw'); }}>{t.label}</span>
                    ))}
                    <span style={{ flex: 1 }} />
                    <span className="aib-counter">提示词将使用：{{ raw: '① 人工录入', polished: '② AI 优化', normalized: '③ AI 规范化' }[reqSource]}</span>
                  </div>
                </div>
                <div className="aib-card-foot">
                  <button className="aib-btn aib-btn-primary" onClick={compose} disabled={busy}>{busy ? '合成中…' : '合成完整提示词'}</button>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>⌘/Ctrl + Enter</span>
                  {recordId && <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)' }}>记录 #{recordId}</span>}
                </div>
              </>
            )}
          </section>

          {/* ④ 登记 */}
          <section className={cls('aib-card', active === 'reg' && 'active')} id="sec-reg">
            <div className="aib-card-head aib-fold-head" onClick={() => toggle('reg')}>
              <span className={cls('aib-fold-caret', collapsed.reg && 'closed')}>▾</span>
              <span className={cls('aib-secicon', active === 'reg' && 'on', stepDone.reg && 'done')}>{ICONS.reg}</span>
              <div className="aib-headtext"><h3>登记 Agent 回传的 JSON</h3><span className="aib-hint">拖拽文件或粘贴内容</span></div>
              <span className="aib-grow" />
              <span className="aib-hint" style={{ marginRight: 4 }}>拖拽文件 / 粘贴</span>
            </div>
            {!collapsed.reg && (
              <div className="aib-card-body">
                <div className={cls('aib-drop', dragOn && 'on')}
                  onDragOver={e => { e.preventDefault(); setDragOn(true); }}
                  onDragLeave={() => setDragOn(false)}
                  onDrop={onDrop}
                  onClick={() => document.getElementById('aib-file')?.click()}>
                  <b>把 result.json 拖到这里</b>
                  <span>或点击选择文件（也可直接粘贴到下方）</span>
                  <input id="aib-file" type="file" accept=".json,application/json" style={{ display: 'none' }}
                    onChange={e => { const f = e.target.files?.[0]; if (f) void register({ file: f }); e.currentTarget.value = ''; }} />
                </div>
                <textarea ref={reportRef} className="aib-textarea aib-textarea-auto aib-mono" style={{ marginTop: 10, fontSize: 12 }}
                  value={reportText} onChange={e => setReportText(e.target.value)}
                  placeholder='{"schema":"aibuild-report@1","status":"success","workflowId":"...","versionNumber":1,"verify":{"status":"success"}}' />
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button className="aib-btn aib-btn-primary" onClick={() => register()} disabled={busy}>登记</button>
                </div>
                {regResult && (
                  <div className={cls('aib-verify', regResult.status === 'verified' ? 'ok' : 'err')} style={{ marginTop: 10 }}>
                    <div>状态：<b>{STATUS[regResult.status]?.label ?? regResult.status}</b></div>
                    {regResult.status === 'needs_input' && (
                      <div style={{ marginTop: 6, color: 'var(--warn)', fontWeight: 600 }}>
                        该 Agent 需要补充信息：请点上方「回填」后完善需求，再重新合成提示词。
                      </div>
                    )}
                    <div style={{ marginTop: 4 }}>
                      平台核验：{regResult.cross?.checked
                        ? (regResult.cross.exists
                          ? `工作流存在（已发布 v${regResult.cross.publishedVersion ?? '-'}${regResult.cross.versionMatch === false ? '，与回传版本不一致' : ''}）`
                          : `工作流不存在：${regResult.cross.error ?? ''}`)
                        : '未核验'}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

        </div>

        {/* 右：完整提示词（粘性） */}
        <aside className={cls('aib-panel', flash === 'prompt' && 'flash')}>
          {/* ③ 提示词 */}
          <section className={cls('aib-card', active === 'prompt' && 'active')} id="sec-prompt">
            <div className="aib-card-head aib-fold-head" onClick={() => toggle('prompt')}>
              <span className={cls('aib-fold-caret', collapsed.prompt && 'closed')}>▾</span>
              <span className={cls('aib-secicon', active === 'prompt' && 'on', stepDone.prompt && 'done')}>{ICONS.prompt}</span>
              <div className="aib-headtext"><h3>完整提示词</h3><span className="aib-hint">复制给 Agent 执行</span></div>
              <span className="aib-grow" />
              <span style={{ display: 'flex', gap: 6 }} onClick={e => e.stopPropagation()}>
                <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={copyPrompt} disabled={!prompt}>复制</button>
                <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={downloadPrompt} disabled={!prompt}>下载</button>
              </span>
            </div>
            {!collapsed.prompt && (
              <div className="aib-card-body">
                {prompt
                  ? <pre className="aib-code aib-code-auto">{prompt}</pre>
                  : (
                    <div className="aib-empty">
                      <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M6 3h9l4 4v14H6V3z" stroke="currentColor" strokeWidth="1.5" /><path d="M9 9h7M9 13h7M9 17h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                      <b>还没有提示词</b>
                      <span>填好基本信息与需求后，点「合成完整提示词」</span>
                    </div>
                  )}
              </div>
            )}
          </section>

        </aside>
      </div>

      <div className="aib-tablewrap">
          {/* 登记表 */}
          <section className="aib-card">
            <div className="aib-card-head">
              <span className="aib-secicon" style={{ background: 'color-mix(in srgb, var(--muted) 10%, transparent)', color: 'var(--muted)', borderColor: 'color-mix(in srgb, var(--muted) 18%, transparent)' }}>{ICONS.table}</span>
              <div className="aib-headtext"><h3>工作任务登记</h3><span className="aib-hint">Agent 回传结果 · 可回填 / 编辑 / 核验</span></div>
              <span className="aib-grow" />
              <span className="aib-hint">共 {rows.length} 条</span>
            </div>
            <table className="aib-table">
              <thead>
                <tr>{['#', '名称', '编号', '类型', 'Agent', '状态', '验证', '节点/边', '工作流', '更新时间', '操作'].map(h => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} onClick={() => void openDetail(r.id)}>
                    <td className="aib-mono">{r.id}</td>
                    <td>{r.name}</td>
                    <td className="aib-mono">{r.code || '—'}</td>
                    <td>{r.app_type}</td>
                    <td>{r.agent || '—'}</td>
                    <td><span className={cls('aib-pill', STATUS[r.status]?.cls ?? 'muted')}>{STATUS[r.status]?.label ?? r.status}</span></td>
                    <td>{r.verify_status || '—'}</td>
                    <td>{r.node_count ?? '—'}/{r.edge_count ?? '—'}</td>
                    <td className="aib-mono">{r.workflow_id || '—'}</td>
                    <td style={{ color: 'var(--muted)', fontSize: 12 }}>{r.updated_at}</td>
                    <td onClick={e => e.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                      <button className="aib-btn aib-btn-soft aib-btn-sm" onClick={() => fillFromRecord(r.id)} title="回填到左侧表单">回填</button>{' '}
                      <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={() => openEdit(r)}>编辑</button>{' '}
                      <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => recheck(r.id)}>核验</button>{' '}
                      <button className="aib-btn aib-btn-ghost aib-btn-sm" style={{ color: 'var(--err)' }} onClick={() => removeRow(r.id)}>删除</button>
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr><td colSpan={11}>
                    <div className="aib-empty">
                      <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.5" /><path d="M8 10h8M8 14h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                      <b>暂无登记记录</b>
                      <span>先合成提示词，再把 Agent 回传的 JSON 登记进来</span>
                    </div>
                  </td></tr>
                )}
              </tbody>
            </table>
          </section>
      </div>

      {/* 编辑抽屉 */}
      {edit && (
        <>
          <div className="aib-drawer-mask" onClick={() => setEdit(null)} />
          <aside className="aib-drawer">
            <div className="aib-drawer-head">
              <b>编辑登记 #{edit.id}</b>
              <span style={{ flex: 1 }} />
              <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => setEdit(null)}>取消</button>
              <button className="aib-btn aib-btn-primary aib-btn-sm" onClick={saveEdit} disabled={busy}>保存</button>
            </div>
            <div className="aib-drawer-body">
              <div className="aib-row">
                <label className="aib-field"><span className="aib-label">名称 <i>*</i></span>
                  <input className="aib-input" value={edit.name ?? ''} onChange={e => setEdit({ ...edit, name: e.target.value })} /></label>
                <label className="aib-field"><span className="aib-label">编号</span>
                  <input className="aib-input aib-mono" value={edit.code ?? ''} onChange={e => setEdit({ ...edit, code: e.target.value })} /></label>
              </div>
              <div className="aib-row-3" style={{ marginTop: 12 }}>
                <label className="aib-field"><span className="aib-label">类型</span>
                  <select className="aib-select" value={edit.app_type ?? 'chatbot'} onChange={e => setEdit({ ...edit, app_type: e.target.value })}>
                    <option value="chatbot">Chatbot</option><option value="workflow">WorkFlow</option><option value="subagent">SubAgent</option>
                  </select></label>
                <label className="aib-field"><span className="aib-label">Agent</span>
                  <input className="aib-input" value={edit.agent ?? ''} onChange={e => setEdit({ ...edit, agent: e.target.value })} /></label>
                <label className="aib-field"><span className="aib-label">状态</span>
                  <select className="aib-select" value={edit.status ?? 'registered'} onChange={e => setEdit({ ...edit, status: e.target.value })}>
                    {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select></label>
              </div>
              <div className="aib-row" style={{ marginTop: 12 }}>
                <label className="aib-field"><span className="aib-label">工作流 ID（可改挂其它流程）</span>
                  <input className="aib-input aib-mono" value={edit.workflow_id ?? ''} onChange={e => setEdit({ ...edit, workflow_id: e.target.value })} /></label>
                <label className="aib-field"><span className="aib-label">版本号</span>
                  <input className="aib-input" value={edit.version_number ?? ''} onChange={e => setEdit({ ...edit, version_number: e.target.value })} /></label>
              </div>
              <div className="aib-row-3" style={{ marginTop: 12 }}>
                <label className="aib-field"><span className="aib-label">节点数</span>
                  <input className="aib-input" value={edit.node_count ?? ''} onChange={e => setEdit({ ...edit, node_count: e.target.value })} /></label>
                <label className="aib-field"><span className="aib-label">连线数</span>
                  <input className="aib-input" value={edit.edge_count ?? ''} onChange={e => setEdit({ ...edit, edge_count: e.target.value })} /></label>
                <label className="aib-field"><span className="aib-label">验证状态</span>
                  <select className="aib-select" value={edit.verify_status ?? ''} onChange={e => setEdit({ ...edit, verify_status: e.target.value })}>
                    <option value="">—</option><option value="success">success</option><option value="failed">failed</option><option value="unknown">unknown</option>
                  </select></label>
              </div>
              <label className="aib-field" style={{ marginTop: 12 }}><span className="aib-label">文书地址</span>
                <input className="aib-input aib-mono" value={edit.doc_url ?? ''} onChange={e => setEdit({ ...edit, doc_url: e.target.value })} /></label>
              <label className="aib-field" style={{ marginTop: 12 }}><span className="aib-label">摘要</span>
                <textarea className="aib-textarea" style={{ minHeight: 70 }} value={edit.summary ?? ''} onChange={e => setEdit({ ...edit, summary: e.target.value })} /></label>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={() => recheck(edit.id)} disabled={busy || !edit.workflow_id}>重新核验</button>
                <button className="aib-btn aib-btn-ghost aib-btn-sm" style={{ color: 'var(--err)' }} onClick={() => removeRow(edit.id)}>删除记录</button>
              </div>
            </div>
          </aside>
        </>
      )}

      {/* 详情抽屉 */}
      {detail && (
        <>
          <div className="aib-drawer-mask" onClick={() => setDetail(null)} />
          <aside className="aib-drawer">
            <div className="aib-drawer-head">
              <b>#{detail.id} {detail.name}</b>
              <span className={cls('aib-pill', STATUS[detail.status]?.cls ?? 'muted')}>{STATUS[detail.status]?.label ?? detail.status}</span>
              <span style={{ flex: 1 }} />
              {detail.doc_url && <a className="aib-btn aib-btn-outline aib-btn-sm" href={detail.doc_url} target="_blank" rel="noreferrer">文书</a>}
              {detail.workflow_id && <button className="aib-btn aib-btn-outline aib-btn-sm" onClick={() => goIterate(detail.id)} disabled={busy}>去构建页迭代</button>}
              <button className="aib-btn aib-btn-soft aib-btn-sm" onClick={() => { setDetail(null); void fillFromRecord(detail.id); }}>回填</button>
              <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => setDetail(null)}>关闭</button>
            </div>
            <div className="aib-drawer-body">
              <div>
                <div className="aib-sec-title">关键信息</div>
                <dl className="aib-kv">
                  <dt>编号</dt><dd className="aib-mono">{detail.code || '—'}</dd>
                  <dt>类型</dt><dd>{detail.app_type}</dd>
                  <dt>Agent</dt><dd>{detail.agent || '—'}</dd>
                  <dt>工作流</dt><dd className="aib-mono">{detail.workflow_id || '—'}</dd>
                  <dt>版本</dt><dd>{detail.version_number ?? '—'}</dd>
                  <dt>节点/边</dt><dd>{detail.node_count ?? '—'} / {detail.edge_count ?? '—'}</dd>
                  <dt>验证</dt><dd>{detail.verify_status || '—'}</dd>
                  <dt>摘要</dt><dd>{detail.summary || '—'}</dd>
                </dl>
              </div>
              {(detail.report?.questions?.length ?? 0) > 0 && (
                <div>
                  <div className="aib-sec-title">Agent 待确认（{detail.report.questions.length}）</div>
                  <div className="aib-verify" style={{ marginBottom: 8 }}>
                    {detail.report.questions.map((q: string, i: number) => (
                      <div key={i} style={{ padding: '3px 0' }}>{i + 1}. {q}</div>
                    ))}
                    <button className="aib-btn aib-btn-soft aib-btn-sm" style={{ marginTop: 8 }}
                      onClick={() => { setDetail(null); void fillFromRecord(detail.id); }}>回填需求，补充后再合成</button>
                  </div>
                </div>
              )}
              <div><div className="aib-sec-title">提示词快照</div><pre className="aib-code">{detail.prompt || '（无）'}</pre></div>
              <div><div className="aib-sec-title">原始 JSON</div><pre className="aib-code">{detail.report ? JSON.stringify(detail.report, null, 2) : '（无）'}</pre></div>
              {detail.crossCheck && <div><div className="aib-sec-title">平台核验</div><pre className="aib-code">{JSON.stringify(detail.crossCheck, null, 2)}</pre></div>}
            </div>
          </aside>
        </>
      )}

      {/* 规则抽屉 */}
      {skillOpen && (
        <>
          <div className="aib-drawer-mask" onClick={() => setSkillOpen(false)} />
          <aside className="aib-drawer">
            <div className="aib-drawer-head">
              <b>优化规则</b>
              <button className={cls('aib-btn aib-btn-sm', skillMode === 'polish' ? 'aib-btn-primary' : 'aib-btn-outline')} onClick={() => openSkill('polish')}>整理规则</button>
              <button className={cls('aib-btn aib-btn-sm', skillMode === 'normalize' ? 'aib-btn-primary' : 'aib-btn-outline')} onClick={() => openSkill('normalize')}>规范化规则</button>
              <span className="aib-hint aib-mono">{skill?.name}</span>
              <span style={{ flex: 1 }} />
              <button className="aib-btn aib-btn-ghost aib-btn-sm" onClick={() => setSkillOpen(false)}>关闭</button>
            </div>
            <div className="aib-drawer-body">
              {skill?.source === 'file' && skill?.path && <div style={{ fontSize: 12, color: 'var(--muted)' }} className="aib-mono">{skill.path}</div>}
              {skill?.source !== 'file' && (
                <div className="aib-verify err">未找到规则文件，当前使用内置副本（功能正常，但不可编辑）</div>
              )}
              <pre className="aib-code" style={{ maxHeight: 'none' }}>{skill?.content ?? '（未加载）'}</pre>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>提示：编辑 skills/ 下的 Markdown 即可调整约定，下次调用生效。</div>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
