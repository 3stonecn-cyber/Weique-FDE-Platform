// 应用外壳（FDE 平台）：
//   非嵌入模式：顶栏（面包屑/⌘K 搜索/状态）+ 二级导航（工作台/流程迁移/构建/提示词/配置）+ 模块内容
//   嵌入模式（?embed=1 或 iframe）：沿用旧版精简外壳（顶栏 + 顶部导航），行为不变
import React, { useEffect, useRef, useState } from 'react';
import { SettingsPage } from './pages/SettingsPage';
import AiBuildPage from './pages/AiBuildPage';
import LoginPage from './pages/LoginPage';
import UsersPage from './pages/UsersPage';
import AuditLogPage from './pages/AuditPage2';
import BackupPage from './pages/BackupPage';
import { HelpDrawer } from './components/HelpUI';
import { HELP } from './helpText';
import { FlowsPage } from './pages/FlowsPage';
import { MigrationPage } from './pages/MigrationPage';
import { ResultsPage } from './pages/ResultsPage';
import { ComparePage } from './pages/ComparePage';
import { AuditPage } from './pages/AuditPage';
import { Workbench } from './pages/Workbench';
import { BuildPage } from './pages/BuildPage';
import { PromptVersionsPage } from './pages/PromptVersionsPage';
import { HelpModal } from './components/ui';
import { LogoMark } from './components/Logo';
import { CommandPalette } from './components/CommandPalette';
import type { PaletteItem } from './components/CommandPalette';
import { api } from './api';
import { SimplePage } from './simple/SimplePage';

type Page = 'flows' | 'migrate' | 'results' | 'compare' | 'audit' | 'settings';
type Module = 'home' | 'migrate' | 'build' | 'aibuild' | 'prompts' | 'users' | 'audit' | 'backup' | 'settings';

// 流程迁移模块的子页面（平台外壳下显示为模块条；嵌入模式下与系统配置一起作为顶部导航）
const NAV: Array<{ id: Page; label: string; sub: string }> = [
  { id: 'flows', label: '流程清单', sub: '导入要迁移的流程' },
  { id: 'migrate', label: '迁移执行', sub: '读取、核对、迁移发布' },
  { id: 'results', label: '结果与报表', sub: '查看结果、导出报表' },
  { id: 'compare', label: '对比测试', sub: '验证新旧结果一致' },
  { id: 'audit', label: '结果对比', sub: '双模式一致性核对' },
];

const EMBED_NAV: Array<{ id: Page; label: string }> = [
  ...NAV.map(n => ({ id: n.id, label: n.label })),
  { id: 'settings', label: '系统配置' },
];

const ROLE_LABEL: Record<string, string> = { admin: '管理员', operator: '操作员', viewer: '只读' };

const MODULES: Array<{ id: Module; label: string; badge?: string }> = [
  { id: 'home', label: '工作台' },
  { id: 'migrate', label: '流程迁移' },
  { id: 'build', label: 'AgentFlow 构建' },
  { id: 'aibuild', label: 'AI 构建' },
  { id: 'prompts', label: '提示词工场' },
  { id: 'settings', label: '系统配置' },
];

const MODULE_LABEL: Record<Module, string> = {
  home: '工作台', migrate: '流程迁移', build: 'AgentFlow 构建', aibuild: 'AI 构建', prompts: '提示词工场', users: '用户与角色', audit: '操作日志', backup: '备份管理', settings: '系统配置',
};

const PALETTE: PaletteItem[] = [
  { label: '工作台', desc: '平台首页', hash: '#/home' },
  { label: '流程清单', desc: '导入/选择要迁移的流程', hash: '#/flows' },
  { label: '迁移执行', desc: '读取、核对、迁移发布', hash: '#/migrate' },
  { label: '结果与报表', desc: '查看结果、导出报表', hash: '#/results' },
  { label: '对比测试', desc: '验证新旧结果一致', hash: '#/compare' },
  { label: '结果对比', desc: '双模式一致性核对', hash: '#/audit' },
  { label: '普通模式', desc: '四步向导（非 IT 人员）', hash: '#/simple' },
  { label: 'AgentFlow 构建', desc: '三步流水线：定义需求 → 审图发布 → 验证交付', hash: '#/build' },
  { label: 'AI 构建', desc: 'Agent 协作：导 job.json / 导 result.json', hash: '#/aibuild' },
  { label: '提示词工场', desc: '收集 · 台账 · 版本对比 · 变更跟踪', hash: '#/prompts' },
  { label: '系统配置', desc: '地址账号与连接测试', hash: '#/settings' },
];

function parseRoute(): { module: Module; page: Page; flowId?: number } {
  const h = location.hash.replace(/^#\/?/, '');
  const [part, queryPart] = h.split('?');
  const q = new URLSearchParams(queryPart ?? '');
  const flowId = Number(q.get('flow')) || undefined;
  if (!part || part === 'home' || part === '/') return { module: 'home', page: 'migrate', flowId };
  if (part === 'build') return { module: 'build', page: 'migrate', flowId };
  if (part === 'aibuild') return { module: 'aibuild', page: 'migrate', flowId };
  if (part === 'users') return { module: 'users', page: 'migrate', flowId };
  if (part === 'audit') return { module: 'audit', page: 'migrate', flowId };
  if (part === 'backup') return { module: 'backup', page: 'migrate', flowId };
  if (part === 'prompts') return { module: 'prompts', page: 'migrate', flowId };
  if (part === 'settings') return { module: 'settings', page: 'settings', flowId };
  const page = (NAV.some(n => n.id === part) ? part : 'migrate') as Page;
  return { module: 'migrate', page, flowId };
}

/** 嵌入模式：显式 ?embed=1 / 宿主注入 embed:true / 或页面处于 iframe 中 */
function detectEmbed(): boolean {
  try {
    const qs = new URLSearchParams(location.search);
    if (qs.get('embed') === '1') return true;
    if (window.__WMC_CONFIG__?.embed === true) return true;
    return window.self !== window.top;
  } catch {
    return false;
  }
}

/** 是否为普通模式路由（#/simple、#/simple/history） */
function isSimpleHash(): boolean {
  return location.hash.replace(/^#\/?/, '').startsWith('simple');
}

export function App() {
  const [route, setRoute] = useState(parseRoute());
  const [mode, setMode] = useState<'pro' | 'simple'>(() => (isSimpleHash() ? 'simple' : 'pro'));
  const [simpleView, setSimpleView] = useState<'wizard' | 'history'>(() =>
    location.hash.replace(/^#\/?/, '').includes('history') ? 'history' : 'wizard');
  const [env, setEnv] = useState<{ envLabel: string } | null>(null);
  const [conn, setConn] = useState<{ v10: { loggedIn: boolean; configured: boolean }; v20: { loggedIn: boolean; configured: boolean } } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  // 登录态：enabled=false 时（WMC_AUTH=off）跳过登录
  const [auth, setAuth] = useState<{ checked: boolean; enabled: boolean; user: { username: string; displayName: string; role: string } | null }>({ checked: false, enabled: true, user: null });
  const refreshAuth = async () => {
    try {
      const r = await fetch(`${(window as any).__WMC_CONFIG__?.apiBase ?? ''}/api/auth/status`, { credentials: 'include' });
      const j = await r.json();
      const d = j?.data ?? {};
      setAuth({ checked: true, enabled: !!d.enabled, user: d.user ?? null });
    } catch {
      setAuth({ checked: true, enabled: true, user: null });
    }
  };
  const [embed] = useState(detectEmbed);
  useEffect(() => { void refreshAuth(); }, []);
  // 主题：'light' | 'dark'，与 index.html 防闪烁脚本共用 localStorage 'wmc-theme'
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try { return localStorage.getItem('wmc-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  });
  const toggleTheme = () => {
    setTheme(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('wmc-theme', next); } catch { /* 忽略 */ }
      document.documentElement.setAttribute('data-theme', next);
      return next;
    });
  };
  // 日/月切换按钮（太阳 = 当前深色点击切亮，月亮 = 当前亮色点击切深）
  const ThemeToggle = (
    <button
      className={`pf-theme-btn ${embed ? 'pf-theme-embed' : ''}`}
      onClick={toggleTheme}
      title={theme === 'dark' ? '切换为白色界面' : '切换为深色界面'}
      aria-label={theme === 'dark' ? '切换到白色界面' : '切换到深色界面'}
    >
      {theme === 'dark' ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="4.4" stroke="currentColor" strokeWidth="1.8" />
          <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
          <path d="M20.2 14.2A8.4 8.4 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
  // 从流程清单点「开始迁移」时递增，用于让已挂载的迁移页切换到该流程
  const [migrateFocus, setMigrateFocus] = useState(0);
  const lastProHash = useRef<string>(isSimpleHash() ? '#/flows' : location.hash);
  const lastMigrateHash = useRef<string>('#/flows');

  useEffect(() => {
    const onHash = () => {
      if (isSimpleHash()) {
        setMode('simple');
        setSimpleView(location.hash.replace(/^#\/?/, '').includes('history') ? 'history' : 'wizard');
      } else {
        setMode('pro');
        const r = parseRoute();
        setRoute(r);
        lastProHash.current = location.hash || '#/home';
        if (r.module === 'migrate') lastMigrateHash.current = location.hash || '#/flows';
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const loadEnv = () => {
      api('/api/settings').then((s: any) => setEnv({ envLabel: s.envLabel })).catch(() => { });
    };
    loadEnv();
    // 系统配置页保存后同步环境标识
    window.addEventListener('wmc:settings-saved', loadEnv);
    return () => window.removeEventListener('wmc:settings-saved', loadEnv);
  }, []);

  // 顶栏「全链路在线」状态：30 秒轮询连接状态
  useEffect(() => {
    let alive = true;
    const load = () => {
      api('/api/connection/status').then((d: any) => { if (alive) setConn(d); }).catch(() => { });
    };
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // 全局 401：会话过期 → 回到登录页
  useEffect(() => {
    const orig = window.fetch;
    window.fetch = async (input: any, init?: any) => {
      const r = await orig(input, init);
      const url = typeof input === 'string' ? input : (input?.url ?? '');
      if (r.status === 401 && url.includes('/api/') && !url.includes('/api/auth/')) {
        setAuth(a => ({ ...a, user: null }));
      }
      return r;
    };
    return () => { window.fetch = orig; };
  }, []);

  const go = (page: Page, flowId?: number) => {
    if (page === 'migrate' && flowId) setMigrateFocus(n => n + 1);
    location.hash = flowId ? `#/${page}?flow=${flowId}` : `#/${page}`;
  };

  const goModule = (mo: Module) => {
    if (mo === 'home') location.hash = '#/home';
    else if (mo === 'migrate') location.hash = lastMigrateHash.current || '#/flows';
    else location.hash = `#/${mo}`;
  };

  const goHash = (hash: string) => { location.hash = hash; };

  const switchMode = (next: 'pro' | 'simple') => {
    try { localStorage.setItem('wmc-mode', next); } catch { /* 忽略 */ }
    if (next === 'simple') {
      location.hash = '#/simple';
    } else {
      location.hash = lastProHash.current || '#/home';
    }
  };

  const openSettings = () => {
    switchMode('pro');
    location.hash = '#/settings';
  };

  // ============ 登录门禁：启用鉴权且未登录 → 登录页 ============
  if (auth.checked && auth.enabled && !auth.user) {
    return <LoginPage onSuccess={() => { void refreshAuth(); }} />;
  }

  // ============ 普通模式：独立浅色外壳（含返回平台首页入口） ============
  if (mode === 'simple') {
    return <SimplePage view={simpleView} onSwitchToPro={() => switchMode('pro')} onOpenSettings={openSettings} />;
  }

  // ============ 嵌入模式：沿用旧版精简外壳（顶栏 + 顶部导航，无侧边栏） ============
  if (embed) {
    return (
      <div className="app app-embed">
        <div className="main-wrap">
          <header className="topbar">
            <div className="topbar-left">
              <span className="topbar-brand">
                <LogoMark size={22} />
                工作流迁移控制台
              </span>
              <nav className="topnav" aria-label="主导航">
                {EMBED_NAV.map(n => (
                  <button key={n.id} className={`topnav-item ${route.page === n.id ? 'active' : ''}`} onClick={() => go(n.id)}>{n.label}</button>
                ))}
              </nav>
            </div>
            <div className="topbar-right">
              <div className="mode-switch" role="group" aria-label="模式切换" title="普通模式：面向非 IT 人员的四步向导；专业模式：完整功能">
                <button className="mode-btn" onClick={() => switchMode('simple')}>普通</button>
                <button className="mode-btn active">专业</button>
              </div>
              {ThemeToggle}
              <button className="btn btn-outline btn-sm help-btn" onClick={() => setHelpOpen(true)} title="查看使用步骤与术语解释">? 使用指南</button>
              {env && (
                <span className="env-pill env-real" title="当前运行环境">
                  <span className="dot dot-ok" />
                  生产环境 · {env.envLabel || '未命名环境'}
                </span>
              )}
            </div>
          </header>
          <main className="main">
            {route.page === 'settings' && <SettingsPage />}
            {route.page === 'flows' && <FlowsPage onGoMigrate={id => go('migrate', id)} />}
            <div className={route.page === 'migrate' ? 'page-live' : 'page-parked'} aria-hidden={route.page !== 'migrate'}>
              <MigrationPage flowId={route.flowId} focusKey={migrateFocus} active={route.page === 'migrate'} />
            </div>
            {route.page === 'results' && <ResultsPage />}
            {route.page === 'compare' && <ComparePage />}
            {route.page === 'audit' && <AuditPage />}
          </main>
        </div>
        {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
      </div>
    );
  }

  // ============ 平台外壳（非嵌入） ============
  const pillCls = !conn ? 'pf-pill-muted'
    : (conn.v10.loggedIn && conn.v20.loggedIn) ? 'pf-pill-ok'
      : (conn.v10.configured || conn.v20.configured) ? 'pf-pill-warn' : 'pf-pill-muted';
  const pillText = !conn ? '检测中…'
    : (conn.v10.loggedIn && conn.v20.loggedIn) ? '全链路在线'
      : (conn.v10.configured || conn.v20.configured) ? '部分在线' : '未配置连接';
  const pillTitle = !conn ? '正在检测连接状态'
    : `1.0：${conn.v10.loggedIn ? '已登录' : conn.v10.configured ? '未登录' : '未配置'}；2.0：${conn.v20.loggedIn ? '已登录' : conn.v20.configured ? '未登录' : '未配置'}`;

  return (
    <div className="app app-platform">
      <header className="pf-topbar">
        <div className="pf-crumbs">
          <span className="pf-logo"><LogoMark size={20} /></span>
          <b>FDE 平台</b>
          <span className="pf-sep">/</span>
          <span className="pf-current">{MODULE_LABEL[route.module]}</span>
        </div>
        <CommandPalette items={PALETTE} onGo={goHash} />
        <span className="pf-bell" title="消息中心（规划中）">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6" stroke="currentColor" strokeWidth="1.7" /><path d="M10 19a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.7" /></svg>
          <span className="pf-bell-dot" />
        </span>
        <span className={`pf-pill ${pillCls}`} title={pillTitle}><i />{pillText}</span>
        {ThemeToggle}
        <div className="pf-user" ref={userMenuRef}>
          <button className="pf-user-chip" onClick={() => setUserMenuOpen(v => !v)}
            title={auth.user ? `${auth.user.displayName}（${ROLE_LABEL[auth.user.role] ?? auth.user.role}）` : 'FDE 工程师'}>
            <span className="pf-user-avatar">{(auth.user?.displayName ?? 'F').slice(0, 1).toUpperCase()}</span>
            <span className="pf-user-name-top">{auth.user?.displayName ?? 'FDE 工程师'}</span>
            <span className="pf-user-caret">▾</span>
          </button>
          {userMenuOpen && (
            <div className="pf-user-menu">
              <div className="pf-user-head">
                <div className="pf-user-name">{auth.user?.displayName ?? 'FDE 工程师'}</div>
                <div className="pf-user-meta">{auth.user ? `${auth.user.username} · ${ROLE_LABEL[auth.user.role] ?? auth.user.role}` : '未登录'}</div>
              </div>
              <button className="pf-user-item" onClick={() => { setUserMenuOpen(false); goModule('users'); }}>
                <span>用户与角色</span><span className="pf-user-hint">权限</span>
              </button>
              <button className="pf-user-item" onClick={() => { setUserMenuOpen(false); goModule('audit'); }}>
                <span>操作日志</span><span className="pf-user-hint">审计</span>
              </button>
              <button className="pf-user-item" onClick={() => { setUserMenuOpen(false); goModule('backup'); }}>
                <span>备份管理</span><span className="pf-user-hint">运维</span>
              </button>
              <button className="pf-user-item" onClick={() => { setUserMenuOpen(false); goModule('settings'); }}>
                <span>系统配置</span>
              </button>
              <div className="pf-user-sep" />
              <button className="pf-user-item danger" onClick={async () => {
                setUserMenuOpen(false);
                try { await fetch(`${(window as any).__WMC_CONFIG__?.apiBase ?? ''}/api/auth/logout`, { method: 'POST', credentials: 'include' }); } catch { /* ignore */ }
                setAuth(a => ({ ...a, user: null }));
              }}>退出登录</button>
            </div>
          )}
        </div>
      </header>

      <nav className="pf-nav" aria-label="平台导航">
        {MODULES.map(mo => (
          <a key={mo.id} className={route.module === mo.id ? 'active' : ''} onClick={() => goModule(mo.id)}>
            {mo.label}{mo.badge && <span className="pf-badge">{mo.badge}</span>}
          </a>
        ))}
      </nav>

      {route.module === 'migrate' && (
        <div className="pf-modbar">
          <div className="pf-modtabs">
            {NAV.map(n => (
              <button key={n.id} className={route.page === n.id ? 'active' : ''} onClick={() => go(n.id)} title={n.sub}>{n.label}</button>
            ))}
          </div>
          <div className="pf-mod-actions">
            <div className="mode-switch" role="group" aria-label="模式切换" title="普通模式：面向非 IT 人员的四步向导；专业模式：完整功能">
              <button className="mode-btn" onClick={() => switchMode('simple')}>普通</button>
              <button className="mode-btn active">专业</button>
            </div>
            <button className="btn btn-outline btn-sm help-btn" onClick={() => setHelpOpen(true)} title="查看使用步骤与术语解释">? 使用指南</button>
            {env && (
              <span className="env-pill env-real" title="当前运行环境">
                <span className="dot dot-ok" />
                生产环境 · {env.envLabel || '未命名环境'}
              </span>
            )}
          </div>
        </div>
      )}

      <main className="main pf-main">
        {route.module === 'home' && <Workbench onGo={goHash} onOpenHelp={() => setHelpOpen(true)} />}
        {route.module === 'migrate' && (
          <>
            {route.page === 'flows' && <FlowsPage onGoMigrate={id => go('migrate', id)} />}
            {/* 迁移执行页保持挂载：去系统配置处理登录/改参数后返回，已读取的映射、日志、确认状态不丢失 */}
            <div className={route.page === 'migrate' ? 'page-live' : 'page-parked'} aria-hidden={route.page !== 'migrate'}>
              <MigrationPage
                flowId={route.flowId}
                focusKey={migrateFocus}
                active={route.page === 'migrate'}
              />
            </div>
            {route.page === 'results' && <ResultsPage />}
            {route.page === 'compare' && <ComparePage />}
            {route.page === 'audit' && <AuditPage />}
          </>
        )}
        {route.module === 'build' && <BuildPage onGo={goHash} />}
        {route.module === 'aibuild' && <AiBuildPage />}
        {route.module === 'users' && <UsersPage />}
        {route.module === 'audit' && <AuditLogPage />}
        {route.module === 'backup' && <BackupPage />}
        {route.module === 'prompts' && <PromptVersionsPage onGo={goHash} />}
        {route.module === 'settings' && <SettingsPage />}
      </main>

      <button className="pf-help-fab" onClick={() => setHelpOpen(true)} title="使用帮助">?</button>
      {helpOpen && <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
