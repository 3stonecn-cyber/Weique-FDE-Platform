// 工作台首页：环境状态 + 模块入口 + 迁移统计 + 最近动态（数据来自 /api/workbench/summary）
import React, { useEffect, useState } from 'react';
import { api, BUILD_STATUS_LABEL } from '../api';
import { fmtTime, Spinner } from '../components/ui';

interface Summary {
  envLabel: string;
  checkedAt: string;
  migrations: {
    total: number; success: number; needFill: number; failed: number;
    passRate: number | null; today: number; running: number;
    trend: Array<{ label: string; count: number }>;
    latest: null | {
      sourceCode: string; sourceName: string; targetCode: string; targetWorkflowId: string | null;
      status: string; stage: string | null; outcome: string; fillCount: number; updatedAt: string;
    };
  };
  builds: {
    total: number; published: number; delivered: number;
    trend: Array<{ label: string; count: number }>;
    latest: null | { id: number; name: string; status: string; updatedAt: string };
  };
  activity: Array<{ id: number; kind: string; title: string; sub: string; time: string }>;
  env: {
    v10: { label: string; address: string; configured: boolean; loggedIn: boolean; latencyMs: number | null };
    v20: { label: string; address: string; configured: boolean; loggedIn: boolean; latencyMs: number | null; workflowCount: number | null };
    security: { algorithm: string; keyReady: boolean };
  };
}

const STAGE_ORDER = ['read_source', 'parse', 'extract_deps', 'match_address', 'create_deps', 'create_workflow', 'save_draft', 'publish', 'verify'];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 18) return '下午好';
  return '晚上好';
}

function dateLine(): string {
  const d = new Date();
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 星期${wd}`;
}

/** 迷你走势图：近 7 日迁移次数 */
function Spark({ data }: { data: Array<{ label: string; count: number }> }) {
  const max = Math.max(1, ...data.map(d => d.count));
  const pts = data.map((d, i) => {
    const x = 6 + (i * 108) / (data.length - 1);
    const y = 24 - (d.count / max) * 20;
    return `${x},${y}`;
  }).join(' ');
  const bars = data.map((d, i) => {
    const x = 6 + (i * 108) / (data.length - 1);
    const h = Math.max(2, (d.count / max) * 20);
    return <rect key={i} x={x - 2} y={24 - h} width="4" height={h} rx="1.5" fill="currentColor" opacity={d.count > 0 ? 0.9 : 0.25} />;
  });
  return (
    <svg width="100%" height="26" viewBox="0 0 120 26" preserveAspectRatio="none" aria-hidden="true">
      {bars}
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.5" />
    </svg>
  );
}

function EnvCard(props: {
  label: string; address: string; configured: boolean; loggedIn: boolean; latencyMs: number | null;
  icon: React.ReactNode; iconCls: string; extra?: string; right?: React.ReactNode;
}) {
  const online = props.latencyMs != null;
  let tag: React.ReactNode;
  if (!props.configured) tag = <span className="wb-tag wb-tag-warn">未配置</span>;
  else if (!online) tag = <span className="wb-tag wb-tag-off">不可达</span>;
  else if (!props.loggedIn) tag = <span className="wb-tag wb-tag-warn">未登录</span>;
  else tag = <span className="wb-tag wb-tag-on">在线</span>;
  return (
    <div className="wb-env-card">
      <span className={`wb-icon ${props.iconCls}`}>{props.icon}</span>
      <div className="wb-env-main">
        <div className="wb-env-name">{props.label}</div>
        <div className="wb-env-addr">{props.address || '未设置地址'}{props.extra ? ` · ${props.extra}` : ''}</div>
      </div>
      <div className="wb-env-right">
        <div className="wb-env-lat">{props.right ?? (online ? <>延迟 <b>{props.latencyMs} ms</b></> : <span className="wb-env-off">—</span>)}</div>
        {tag}
      </div>
    </div>
  );
}

export function Workbench(props: { onGo: (hash: string) => void; onOpenHelp: () => void }) {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<Summary>('/api/workbench/summary')
      .then(d => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tick]);

  const m = data?.migrations;
  const b = data?.builds;
  const envOk = (data?.env.v10.latencyMs != null || data?.env.v10.configured === false)
    && (data?.env.v20.latencyMs != null || data?.env.v20.configured === false)
    && data?.env.security.keyReady;
  const heroEnv = data ? (envOk ? '环境稳定' : '环境需关注') : '检测中…';

  // 迁移当前任务进度：published=100%；否则按阶段序推进度
  let progress = 0, pctText = '—', statusLabel = '暂无迁移任务', statusCls = 'tag-muted';
  if (m?.latest) {
    const l = m.latest;
    if (l.status === 'published') { progress = 100; pctText = '100%'; statusLabel = l.outcome === 'success' ? '已完成' : `需补全 ${l.fillCount} 项`; statusCls = l.outcome === 'success' ? 'tag-ok' : 'tag-warn'; }
    else if (l.status === 'failed') { progress = 100; pctText = '—'; statusLabel = '上次失败'; statusCls = 'tag-err'; }
    else {
      const idx = STAGE_ORDER.indexOf(l.stage ?? '');
      progress = Math.round(((idx >= 0 ? idx : 0) + 1) / STAGE_ORDER.length * 100);
      pctText = `${progress}%`;
      statusLabel = '迁移中';
      statusCls = 'tag-info';
    }
  }

  // 构建最近任务：状态标签与进度
  const buildLatest = b?.latest ?? null;
  let bProgress = 0, bPct = '—';
  const bTagCls = buildLatest ? ({ draft: 'tag-muted', confirmed: 'tag-info', drafted: 'tag-info', published: 'tag-ok', verified: 'tag-ok', delivered: 'tag-ok', failed: 'tag-err' } as Record<string, string>)[buildLatest.status] ?? 'tag-muted' : 'tag-muted';
  const bLabel = buildLatest ? (BUILD_STATUS_LABEL[buildLatest.status] ?? buildLatest.status) : '暂无任务';
  if (buildLatest) {
    bProgress = ({ draft: 10, confirmed: 33, drafted: 66, published: 100, verified: 100, delivered: 100, failed: 100 } as Record<string, number>)[buildLatest.status] ?? 0;
    bPct = buildLatest.status === 'failed' ? '—' : `${bProgress}%`;
  }

  return (
    <div className="wb">
      {/* ===== Hero ===== */}
      <section className="wb-hero">
        <div className="wb-hero-glow" /><div className="wb-hero-glow2" />
        <div className="wb-hero-date">{dateLine()}<br />{heroEnv}</div>
        <div className="wb-hero-left">
          <div className="wb-hero-label">✦ ENGINEERING COMMAND CENTER</div>
          <h1>{greeting()}，FDE 工程师</h1>
          <p className="wb-hero-sub">统一构建、迁移与治理你的 AgentFlow 工作流。</p>
          <div className="wb-hero-card">
            <b>让复杂的 AgentFlow 构建变得简单。</b>
            <p>自然语言提需求 → 节点图预览 → 强校验 → 一键发布 → 自动验证，全程可干预、全链路留痕。</p>
          </div>
          <div className="wb-hero-btns">
            <button className="wb-btn wb-btn-white" onClick={() => props.onGo('#/build')}>新建 AgentFlow 构建 →</button>
            <button className="wb-btn wb-btn-ghost" onClick={() => props.onGo('#/flows')}>发起流程迁移</button>
          </div>
        </div>
        <div className="wb-hero-art" aria-hidden="true">
          <div className="wb-art-orbit" style={{ width: 300, height: 300, margin: '-150px 0 0 -150px' }} />
          <div className="wb-art-orbit" style={{ width: 190, height: 190, margin: '-95px 0 0 -95px', borderStyle: 'dashed' }} />
          <div className="wb-art-core">
            <svg width="46" height="46" viewBox="0 0 24 24" fill="none"><circle cx="5" cy="12" r="2.2" fill="#fff" /><circle cx="19" cy="5" r="2.2" fill="#fff" opacity=".85" /><circle cx="19" cy="19" r="2.2" fill="#fff" opacity=".7" /><path d="M7 11.2 16.8 5.8M7 12.8 16.8 18.2" stroke="#fff" strokeWidth="1.4" opacity=".8" /></svg>
          </div>
          <div className="wb-art-chip" style={{ width: 46, height: 46, left: 6, top: 74 }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M4 6h16v11H4z" stroke="#fff" strokeWidth="1.6" /><path d="M7 14l3-3 3 3 4-5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </div>
          <div className="wb-art-chip" style={{ width: 46, height: 46, right: 2, top: 44 }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M20 13 11 6v14l9-7z" fill="#fff" /></svg>
          </div>
          <div className="wb-art-chip" style={{ width: 46, height: 46, right: 30, bottom: 26 }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </div>
        </div>
      </section>

      {loading && <div className="wb-loading"><Spinner /> 正在加载工作台数据…</div>}
      {error && <div className="wb-loading">工作台数据加载失败：{error}（<a href="#" onClick={e => { e.preventDefault(); setTick(t => t + 1); }}>重试</a>）</div>}

      {data && !loading && (
        <>
          {/* ===== 指标卡 ===== */}
          <section className="wb-metrics">
            <div className="wb-metric">
              <div className="wb-metric-head">
                <span className="wb-metric-icon wb-mi-purple">
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M3 7h5l2 3h11v8H3V7z" fill="currentColor" /><path d="M3 12h18" stroke="#fff" strokeWidth="1.4" /></svg>
                </span>
                <span className="wb-trend wb-trend-up">{m!.today > 0 ? `+${m!.today} 今日` : '累计'}</span>
              </div>
              <div className="wb-metric-value">{m!.total} <small>次</small></div>
              <div className="wb-metric-label">累计迁移（{m!.running > 0 ? `${m!.running} 个进行中` : '当前无执行中任务'}）</div>
              <div style={{ color: '#7c3aed' }}><Spark data={m!.trend} /></div>
            </div>
            <div className="wb-metric">
              <div className="wb-metric-head">
                <span className="wb-metric-icon wb-mi-blue">
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" /><circle cx="12" cy="12" r="3" fill="currentColor" /><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2" stroke="currentColor" strokeWidth="1.7" /></svg>
                </span>
                <span className={`wb-trend ${b!.delivered > 0 ? 'wb-trend-up' : 'wb-trend-flat'}`}>{b!.delivered > 0 ? `+${b!.delivered} 已交付` : b!.total > 0 ? '进行中' : '暂无任务'}</span>
              </div>
              <div className="wb-metric-value">{b!.total} <small>个</small></div>
              <div className="wb-metric-label">构建任务（{b!.published} 个已发布 · {b!.delivered} 个已交付）</div>
              <div style={{ color: '#2f6bff' }}><Spark data={b!.trend} /></div>
            </div>
            <div className="wb-metric">
              <div className="wb-metric-head">
                <span className="wb-metric-icon wb-mi-green">
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" /><rect x="13" y="3" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" /><rect x="3" y="13" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" /><rect x="13" y="13" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" /></svg>
                </span>
                <span className="wb-trend wb-trend-up">{data.env.v20.workflowCount != null ? '2.0 实时' : data.env.v20.configured ? '需登录 2.0' : '未连接 2.0'}</span>
              </div>
              <div className="wb-metric-value">{data.env.v20.workflowCount ?? '—'} <small>个</small></div>
              <div className="wb-metric-label">生产工作流（AgentFlow 2.0）</div>
              <div style={{ color: '#16a34a' }}><Spark data={[{ label: '', count: 1 }, { label: '', count: 1 }, { label: '', count: 1 }, { label: '', count: 1 }, { label: '', count: 1 }, { label: '', count: 1 }, { label: '', count: 1 }]} /></div>
            </div>
            <div className="wb-metric">
              <div className="wb-metric-head">
                <span className="wb-metric-icon wb-mi-green">
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <span className={`wb-trend ${(m!.passRate ?? 100) >= 95 ? 'wb-trend-up' : 'wb-trend-warn'}`}>{(m!.passRate ?? 100) >= 95 ? '稳定' : '需关注'}</span>
              </div>
              <div className="wb-metric-value">{m!.passRate != null ? m!.passRate : '—'}{m!.passRate != null && <small>%</small>}</div>
              <div className="wb-metric-label">验证通过率（{m!.success} 成功 / {m!.needFill} 补全 / {m!.failed} 失败）</div>
              <div style={{ color: '#16a34a' }}><Spark data={[{ label: '', count: 2 }, { label: '', count: 2 }, { label: '', count: 3 }, { label: '', count: 2 }, { label: '', count: 3 }, { label: '', count: 3 }, { label: '', count: 3 }]} /></div>
            </div>
          </section>

          {/* ===== 核心工作区 + 最近动态 ===== */}
          <section className="wb-split">
            <div className="wb-panel">
              <div className="wb-panel-head">
                <h3>核心工作区<span className="sub">继续处理最近的工作流任务</span></h3>
              </div>
              <div className="wb-item">
                <span className="wb-icon wb-mi-purple">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M3 7h5l2 3h11v8H3V7z" fill="currentColor" /><path d="M3 12h18" stroke="#fff" strokeWidth="1.4" /></svg>
                </span>
                <div className="wb-main">
                  <div className="wb-title-row"><span className="wb-title">流程迁移</span><span className="wb-sub">智能体 1.0 → AgentFlow 2.0</span></div>
                  <div className="wb-task">
                    {m!.latest
                      ? <>当前任务：<b>{m!.latest.sourceCode || m!.latest.targetCode}</b>{m!.latest.targetWorkflowId ? ` · 2.0 工作流 #${m!.latest.targetWorkflowId.slice(-6)}` : ''}</>
                      : <>还没有迁移记录，从流程清单选择流程开始</>}
                  </div>
                  <div className="wb-progress">
                    <div className="wb-bar"><div className={m!.latest && m!.latest.status === 'failed' ? 'wb-bar-fill' : 'wb-bar-fill'} style={{ width: `${progress}%` }} /></div>
                    <span className="wb-pct">{pctText}</span>
                  </div>
                  <div className="wb-links"><a onClick={() => props.onGo('#/simple')}>进入普通模式</a><span>|</span><a onClick={() => props.onGo('#/migrate')}>进入专业模式</a></div>
                </div>
                <div className="wb-side"><span className={`tag ${statusCls}`}>{statusLabel}</span></div>
              </div>
              <div className="wb-item">
                <span className="wb-icon wb-mi-blue">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" /><circle cx="12" cy="12" r="3" fill="currentColor" /><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2" stroke="currentColor" strokeWidth="1.7" /></svg>
                </span>
                <div className="wb-main">
                  <div className="wb-title-row"><span className="wb-title">AgentFlow 构建</span><span className="wb-sub">自然语言 → 可运行工作流</span></div>
                  <div className="wb-task">
                    {buildLatest
                      ? <>最近任务：<b>{buildLatest.name}</b>{buildLatest.status === 'delivered' ? ' · 已交付' : ''}</>
                      : <>还没有构建任务，三步完成：定义需求 → 审图发布 → 验证交付</>}
                  </div>
                  <div className="wb-progress">
                    <div className="wb-bar"><div className="wb-bar-fill" style={{ width: `${bProgress}%` }} /></div>
                    <span className="wb-pct">{bPct}</span>
                  </div>
                  <div className="wb-links"><a onClick={() => props.onGo('#/build')}>进入构建工作台</a><span>|</span><a onClick={() => props.onGo('#/build')}>导入 DSL</a></div>
                </div>
                <div className="wb-side"><span className={`tag ${bTagCls}`}>{bLabel}</span></div>
              </div>
              <div className="wb-item">
                <span className="wb-icon wb-mi-gray">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M7 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6a2 2 0 0 1 2-2z" stroke="currentColor" strokeWidth="1.7" /><path d="M9 9h6M9 13h4" stroke="currentColor" strokeWidth="1.7" /></svg>
                </span>
                <div className="wb-main">
                  <div className="wb-title-row"><span className="wb-title">提示词工场</span><span className="wb-sub">采集 · 版本对比 · 变更跟踪</span></div>
                  <div className="wb-task">从智能体 2.0 采集 WorkFlow / ChatBot 各版本的 LLM 节点 System / User 提示词</div>
                  <div className="wb-progress"><div className="wb-bar"><div className="wb-bar-gray" style={{ width: '100%' }} /></div><span className="wb-pct">—</span></div>
                  <div className="wb-links"><a onClick={() => props.onGo('#/prompts')}>进入提示词工场</a><span>|</span><a onClick={() => props.onGo('#/prompts')}>按应用类型采集</a></div>
                </div>
                <div className="wb-side"><span className="tag tag-ok">已上线</span></div>
              </div>
            </div>

            <div className="wb-panel">
              <div className="wb-panel-head">
                <h3>最近动态<span className="sub">实时任务与系统事件</span></h3>
              </div>
              {data.activity.length === 0 && <div className="wb-empty">暂无迁移记录，去「流程迁移」发起第一次迁移吧</div>}
              {data.activity.map(a => {
                const iconBg = a.kind === 'success' ? { background: '#e6f6ec', color: '#16a34a' }
                  : a.kind === 'need_fill' ? { background: '#fdf1e0', color: '#d97706' }
                  : { background: '#fdeaea', color: '#dc2626' };
                return (
                  <div className="wb-act" key={a.id}>
                    <span className="wb-act-icon" style={iconBg}>
                      {a.kind === 'success'
                        ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        : a.kind === 'need_fill'
                          ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" /><path d="M12 7.5v5l3 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                          : <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 8v5M12 16.5v.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" /></svg>}
                    </span>
                    <div className="wb-act-main">
                      <div className="wb-act-title">{a.title}</div>
                      <div className="wb-act-sub">{a.sub}</div>
                    </div>
                    <span className="wb-act-time">{fmtTime(a.time)}</span>
                  </div>
                );
              })}
              <div className="wb-act-foot"><a onClick={() => props.onGo('#/results')}>查看完整活动日志 →</a></div>
            </div>
          </section>

          {/* ===== 环境健康 ===== */}
          <section className="wb-panel wb-env">
            <div className="wb-env-head">
              <h3>环境健康</h3>
              <span className={`wb-env-ok ${envOk ? 'wb-tag-on' : 'wb-tag-warn'}`} style={{ background: envOk ? '#e6f6ec' : '#fdf1e0', color: envOk ? '#16a34a' : '#d97706' }}>
                <i style={{ background: envOk ? '#16a34a' : '#d97706' }} />
                {envOk ? '所有服务均正常运行' : '部分服务需关注'}
              </span>
              <span className="wb-sub" style={{ marginLeft: 'auto' }}>
                检查时间 {data.checkedAt ? fmtTime(data.checkedAt) : '—'} · <a onClick={() => setTick(t => t + 1)} style={{ color: '#7c3aed', cursor: 'pointer' }}>刷新状态</a>
              </span>
            </div>
            <div className="wb-env-grid">
              <EnvCard label={data.env.v10.label} address={data.env.v10.address} configured={data.env.v10.configured}
                loggedIn={data.env.v10.loggedIn} latencyMs={data.env.v10.latencyMs} iconCls="wb-mi-purple"
                icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="13" rx="2" stroke="currentColor" strokeWidth="1.7" /><path d="M8 21h8M12 17v4" stroke="currentColor" strokeWidth="1.7" /></svg>} />
              <EnvCard label={data.env.v20.label} address={data.env.v20.address} configured={data.env.v20.configured}
                loggedIn={data.env.v20.loggedIn} latencyMs={data.env.v20.latencyMs} iconCls="wb-mi-blue"
                extra={data.env.v20.workflowCount != null ? `${data.env.v20.workflowCount} 个工作流` : undefined}
                icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" /><circle cx="12" cy="12" r="3" fill="currentColor" /></svg>} />
              <EnvCard label="密钥与会话" address={data.env.security.algorithm} configured={data.env.security.keyReady}
                loggedIn={data.env.security.keyReady} latencyMs={data.env.security.keyReady ? 0 : null} iconCls="wb-mi-green"
                extra={data.env.security.keyReady ? '密钥文件已就绪' : '密钥文件缺失'}
                right={<span className="wb-env-lat">安全 <b style={{ color: '#16a34a' }}>正常</b></span>}
                icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" stroke="currentColor" strokeWidth="1.7" /><path d="M9 12l2 2 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>} />
            </div>
          </section>
        </>
      )}
      <button className="pf-fab" title="使用指南（5 分钟上手）" onClick={props.onOpenHelp}>?</button>
    </div>
  );
}
