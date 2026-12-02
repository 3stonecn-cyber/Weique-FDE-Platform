// 系统配置页：1.0/2.0 双系统 + 模型匹配 + 运行接口模板 + 通用配置 + 治理/安全状态
import React, { useEffect, useState } from 'react';
import { api, SettingsShape, RunTemplate, LlmCandidates, LlmMapEntry, V10Captcha, SecurityStatus, GovernanceReport, DuplicateGroup } from '../api';
import { InfoTip, PageHeader, Steps, useToast, JsonView, copyText } from '../components/ui';
import { GLOSSARY_MAP } from '../help';
import { LlmNodesSection } from './LlmNodes';

const emptyRun: RunTemplate = { method: 'POST', pathTemplate: '', bodyTemplate: '', headersTemplate: '', responsePath: '' };
const emptyMap = { v10Code: '', v10Name: '', v20Id: '', v20Name: '' };

interface TestState { running: boolean; result: any; error: string | null }

export function SettingsPage() {
  const [s, setS] = useState<SettingsShape | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [lastTested, setLastTested] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<LlmCandidates | null>(null);
  const [candErr, setCandErr] = useState<string | null>(null);
  const [candLoading, setCandLoading] = useState(false);
  const [captcha, setCaptcha] = useState<V10Captcha | null>(null);
  const [captchaInput, setCaptchaInput] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaErr, setCaptchaErr] = useState<string | null>(null);
  const [captchaAt, setCaptchaAt] = useState<number | null>(null);
  const [captchaZoom, setCaptchaZoom] = useState(false);
  const [manualRows, setManualRows] = useState<Record<number, boolean>>({});
  const [toast, push] = useToast();

  useEffect(() => { api<SettingsShape>('/api/settings').then(setS).catch(e => setErr(e.message)); }, []);

  const loadCandidates = async (silent = false, captcha?: string) => {
    setCandLoading(true);
    setCandErr(null);
    try {
      const qs = captcha ? `?captcha=${encodeURIComponent(captcha)}` : '';
      const c = await api<LlmCandidates>(`/api/llm/candidates${qs}`);
      setCandidates(c);
      if (!silent) {
        if (!c.v10Error && !c.v20Error) {
          push(`已拉取：1.0 模型 ${c.v10.length} 个，2.0 LLM 配置 ${c.v20.length} 个`);
        } else if (c.v20Error) {
          push(`拉取失败：2.0 LLM 配置未取到（${c.v20Error}）`, 'warn');
        } else {
          push(`已获取 2.0 LLM 配置 ${c.v20.length} 个；1.0 请输入验证码后再拉取`);
        }
      }
      // 验证码一次性有效：失败或登录成功后都换一张，避免用户重复提交旧验证码
      if (!silent && (c.v10Error?.includes('验证码') || (captcha && !c.v10Error))) await refreshCaptcha();
    } catch (e: any) {
      setCandErr(e.message);
      if (!silent) push(`拉取模型列表失败：${e.message}`, 'err');
    } finally {
      setCandLoading(false);
    }
  };
  useEffect(() => { loadCandidates(true); }, []);

  // 1.0 登录验证码
  const refreshCaptcha = async (keepInput = false) => {
    setCaptchaLoading(true);
    setCaptchaErr(null);
    try {
      const c = await api<V10Captcha>('/api/test/captcha');
      setCaptcha(c);
      setCaptchaAt(Date.now());
      // 换图后旧验证码必然失效：主动刷新时清空输入；登录失败自动换图时保留输入，便于修正个别字符
      if (!keepInput) setCaptchaInput('');
    } catch (e: any) {
      setCaptchaErr(e.message);
      setCaptcha(null);
      setCaptchaAt(null);
    } finally {
      setCaptchaLoading(false);
    }
  };
  useEffect(() => { if (s) refreshCaptcha(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [s !== null]);

  const up = (patch: (draft: SettingsShape) => void) => {
    setS(prev => { if (!prev) return prev; const draft = structuredClone(prev); patch(draft); return draft; });
  };

  const save = async () => {
    if (!s) return;
    setSaving(true);
    try {
      await api('/api/settings', { method: 'PUT', body: s });
      const fresh = await api<SettingsShape>('/api/settings');
      setS(fresh);
      window.dispatchEvent(new Event('wmc:settings-saved'));
      push('设置已保存');
    } catch (e: any) { push(e.message, 'err'); }
    finally { setSaving(false); }
  };

  const runTest = async (system: 'v10' | 'v20') => {
    if (system === 'v10' && !captchaInput.trim()) {
      push('1.0 登录需要验证码：请识别下方验证码并输入后，再次点击测试', 'warn');
      await refreshCaptcha();
      return;
    }
    setTests(t => ({ ...t, [system]: { running: true, result: null, error: null } }));
    setLastTested(system);
    try {
      const r = await api('/api/test/connect', { method: 'POST', body: { system, captcha: system === 'v10' ? captchaInput : undefined } });
      setTests(t => ({ ...t, [system]: { running: false, result: r, error: null } }));
      if (system === 'v10') { setCaptcha(null); setCaptchaInput(''); }
      // 登录成功后顺手刷新候选（1.0 模型列表依赖登录态；2.0 地址/账号可能刚改过）
      loadCandidates(true);
    } catch (e: any) {
      setTests(t => ({ ...t, [system]: { running: false, result: null, error: e.message } }));
      if (system === 'v10') await refreshCaptcha(true);
    }
  };

  // 按名称/编码相似度自动建议 1.0→2.0 匹配（不改写已有行）
  const suggest = () => {
    if (!s || !candidates) return;
    const used = new Set(s.llmMap.filter(r => r.v10Code).map(r => r.v10Code));
    const added: LlmMapEntry[] = [];
    for (const m of candidates.v10) {
      if (used.has(m.code)) continue;
      const hit = candidates.v20.find(l => llmSimilar(m, l));
      if (hit) {
        added.push({ v10Code: m.code, v10Name: m.name, v20Id: hit.id, v20Name: hit.name || hit.modelName });
        used.add(m.code);
      }
    }
    if (!added.length) { push('未找到可自动匹配的模型，请手动选择'); return; }
    up(d => { d.llmMap.push(...added); });
    push(`已自动建议 ${added.length} 条匹配，请核对后保存`);
  };

  if (err) return <div className="page"><div className="alert alert-err">加载设置失败: {err}</div></div>;
  if (!s) return <div className="page">加载中…</div>;

  const sysLabel: Record<string, string> = { v10: '智能体 1.0（源系统）', v20: '智能体 2.0（目标系统）' };
  const v10List = candidates?.v10 ?? [];
  const v10Selectable = v10List.length > 0;
  /** 1.0 未登录属于正常待操作状态，不算拉取失败 */
  const v10NeedsLogin = Boolean(candidates?.v10Error && candidates.v10Error.includes('验证码'));

  const connCard = (
    <div className="card conn-card">
      <div className="card-head">
        <h3>连接状态总览<InfoTip text="这里显示两个系统是否已成功连接并登录。绿灯=可用；填好下方地址/账号密码后，点各系统卡片右上角「测试连接与登录」。" /></h3>
        <span className="hint" style={{ marginBottom: 0 }}>先填下方信息 → 再点各卡片右上角「测试连接与登录」</span>
      </div>
      {['v10', 'v20'].map(sys => {
        const st = tests[sys];
        return (
          <div className="conn-row" key={sys}>
            <div className="conn-row-main">
              <b>{sysLabel[sys]}</b>
              <StatusChip st={st} />
              {st?.result && !st.running && (
                <span className={st.result.ok ? 'ok-text' : 'muted'}>
                  {st.result.summary ?? ''} ｜ {st.result.durationMs ?? '?'}ms
                </span>
              )}
              {st?.error && !st.running && <span className="danger-text">{st.error}</span>}
              {!st && <span className="muted small">尚未测试。填好地址与账号后点右侧「测试连接与登录」。</span>}
            </div>
            {sys === 'v10' && (
              <div className="conn-row-main">
                <span className="muted small">1.0 登录需要图形验证码：测试前请先识别验证码。</span>
              </div>
            )}
            {lastTested === sys && !st?.running && st?.result?.responsePreview && (
              <JsonView value={st.result.responsePreview} maxHeight={140} />
            )}
          </div>
        );
      })}
    </div>
  );

  const ok10 = Boolean(tests['v10']?.result?.ok);
  const ok20 = Boolean(tests['v20']?.result?.ok);
  const configSteps: Array<{ title: string; desc: string; status: 'done' | 'current' | 'pending' }> = [
    {
      title: '填写地址与账号',
      desc: '1.0（旧）和 2.0（新）各填一组',
      status: (ok10 && ok20 ? 'done' : 'current'),
    },
    {
      title: '测试连接与登录',
      desc: '两个系统都要显示「成功」',
      status: (ok10 && ok20 ? 'done' : (ok10 || ok20 ? 'current' : 'pending')),
    },
    {
      title: '保存设置',
      desc: '改完点右上角「保存设置」',
      status: (ok10 && ok20 ? 'current' : 'pending'),
    },
  ];

  return (
    <div className="page">
      <PageHeader
        title="系统配置"
        desc="先在这里把「智能体 1.0（旧系统）」和「智能体 2.0（新系统）」的地址、账号填好并测试能登录；之后所有迁移操作都使用这套连接。"
      >
        <button className="btn" onClick={save} disabled={saving}>{saving ? '保存中…' : '保存设置'}</button>
      </PageHeader>

      <Steps steps={configSteps} />

      {connCard}

      <div className="grid-2">
        <div className="card" id="sys10-card">
          <div className="card-head">
            <h3>智能体 1.0（源系统 / 旧系统）<InfoTip text="迁移的来源。填 1.0 的访问地址与一个可登录账号；系统用该账号读取流程定义。若 1.0 无法登录，也可在迁移时改用「DSL 模式」上传导出的 JSON。" /></h3>
            <div className="card-actions">
              <StatusChip st={tests['v10']} />
              <button className="btn btn-outline btn-sm" onClick={() => runTest('v10')}>测试连接与登录</button>
            </div>
          </div>
          <Field label="前端地址" tip="1.0 门户/设计器地址，如 http://192.168.1.117:27011。用于打开流程设计页与获取验证码。"><input value={s.sys10.frontendUrl} placeholder="http://IP:端口" onChange={e => up(d => { d.sys10.frontendUrl = e.target.value; })} /></Field>
          <Field label="后端地址" tip="1.0 后端接口地址（通常与前端同主机不同端口）。登录、读取流程都走这里。"><input value={s.sys10.backendUrl} placeholder="http://IP:端口" onChange={e => up(d => { d.sys10.backendUrl = e.target.value; })} /></Field>
          <Field label="账号"><input value={s.sys10.username} onChange={e => up(d => { d.sys10.username = e.target.value; })} /></Field>
          <Field label="密码" tip="密码加密保存，不会明文写入日志或页面。显示为掩码时表示保持原密码不变。" hint="留空/掩码 = 保持不变；不落明文日志"><input type="password" value={s.sys10.password} placeholder="•••••••" onChange={e => up(d => { d.sys10.password = e.target.value; })} /></Field>
          <Field label="登录验证码" hint="1.0 登录需验证码；看不清可放大，过期/输错可点「刷新」更换" tip="1.0 登录接口要求图形验证码。输入图中字符后点「测试连接与登录」，或直接点「拉取模型列表」自动登录。验证码一次性有效；登录失败会自动换一张，但已输入的字符会保留，方便你修正。">
            <div className="captcha-row">
              {captcha ? (
                <img
                  key={captcha.checkKey}
                  className={`captcha-img ${captchaZoom ? 'captcha-img-zoom' : ''}`}
                  src={captcha.image}
                  alt="验证码（点击刷新）"
                  title="点击刷新验证码"
                  onClick={() => refreshCaptcha()}
                />
              ) : (
                <button className="btn btn-outline btn-sm" onClick={() => refreshCaptcha()} disabled={captchaLoading}>{captchaLoading ? '获取中…' : '获取验证码'}</button>
              )}
              <input className="captcha-input" value={captchaInput} placeholder="输入图中字符" onChange={e => setCaptchaInput(e.target.value)} disabled={!captcha} onKeyDown={e => { if (e.key === 'Enter') runTest('v10'); }} />
              {captcha && (
                <>
                  <button className="btn btn-outline btn-sm" onClick={() => setCaptchaZoom(z => !z)}>{captchaZoom ? '缩小' : '放大'}</button>
                  <button className="btn btn-outline btn-sm" onClick={() => refreshCaptcha()} disabled={captchaLoading}>刷新</button>
                </>
              )}
            </div>
            <div className="captcha-meta">
              {captcha?.mock && <span className="muted small">开发仿真模式：验证码为演示占位图，任意输入均可登录；连真实 1.0 时请勿启用 WMC_MOCK。</span>}
              {captcha && captchaAt && <span className="muted small">已获取 {new Date(captchaAt).toLocaleTimeString('zh-CN', { hour12: false })} · 一次性有效，登录成功后自动更换</span>}
              <span className="muted small">看不清点「放大」；输错或超时点「刷新」换一张。</span>
            </div>
            {captchaErr && <span className="danger-text" style={{ display: 'block', marginTop: 4 }}>获取验证码失败：{captchaErr}</span>}
          </Field>
        </div>

        <div className="card" id="sys20-card">
          <div className="card-head">
            <h3>智能体 2.0（目标系统 / 新系统）<InfoTip text="迁移的目标。迁移时会在 2.0 里复用/创建 API、大模型配置，创建工作流并发布。" /></h3>
            <div className="card-actions">
              <StatusChip st={tests['v20']} />
              <button className="btn btn-outline btn-sm" onClick={() => runTest('v20')}>测试连接与登录</button>
            </div>
          </div>
          <Field label="地址（前后端同源）" tip="2.0 平台地址，如 http://192.168.1.117:1881。前端页面与 API 使用同一个地址。"><input value={s.sys20.url} placeholder="http://IP:端口" onChange={e => up(d => { d.sys20.url = e.target.value; })} /></Field>
          <Field label="账号"><input value={s.sys20.username} onChange={e => up(d => { d.sys20.username = e.target.value; })} /></Field>
          <Field label="密码" tip="密码加密保存，不会明文写入日志。显示为掩码时表示保持原密码不变。"><input type="password" value={s.sys20.password} placeholder="•••••••" onChange={e => up(d => { d.sys20.password = e.target.value; })} /></Field>
          <Field label="默认服务地址 id" tip={GLOSSARY_MAP['服务地址']} hint="新建 API 时兜底使用"><input value={s.sys20.defaultServiceAddressId} placeholder="可留空；匹配不到时使用" onChange={e => up(d => { d.sys20.defaultServiceAddressId = e.target.value; })} /></Field>
          <div className="field-note">
            <span className="muted small">提示：填写后务必点右上角「保存设置」，否则重启后会丢失。</span>
          </div>
        </div>
      </div>

      <LlmNodesSection onChanged={() => loadCandidates(true)} />

      <div className="card" id="llm-map-card">
        <div className="card-head">
          <h3>模型匹配（1.0 模型 → 2.0 大模型配置）<InfoTip text={GLOSSARY_MAP['模型匹配']} /></h3>
          <div className="card-actions">
            <button className="btn btn-outline btn-sm" onClick={() => loadCandidates(false, captchaInput.trim() || undefined)} disabled={candLoading} aria-busy={candLoading}>
              {candLoading ? <><span className="spinner spinner-dark" />拉取中…</> : '拉取模型列表'}
            </button>
            <button className="btn btn-outline btn-sm" onClick={suggest} disabled={!v10Selectable || !(candidates?.v20.length)}>自动建议匹配</button>
          </div>
        </div>
        <div className="hint">
          1.0 和 2.0 的模型名称/编码通常不一样。在这里把 1.0 的模型对应到 2.0 已有的 LLM 配置后，
          迁移到大模型节点时会<b>自动换成 2.0 的对应配置</b>（直接复用，不重复新建）。此步可选，但强烈建议配置。
        </div>
        {candErr && <div className="alert alert-err" style={{ marginBottom: 8 }}>模型候选列表拉取失败：{candErr}</div>}
        {candidates && (
          <div className="cand-status">
            <span className={`tag ${candidates.v20Error ? 'tag-warn' : candidates.v10Error ? 'tag-muted' : 'tag-ok'}`}>
              {candidates.v20Error ? '部分失败' : v10NeedsLogin ? '2.0 已就绪' : '已拉取'}
            </span>
            <span>
              2.0 来源：<span className="mono">{candidates.v20Url || '—'}</span>
              ｜1.0 模型 {v10NeedsLogin ? <b className="muted">待登录</b> : <><b>{candidates.v10.length}</b> 个</>}，2.0 LLM 配置 <b>{candidates.v20.length}</b> 个
              {fmtTime(candidates.fetchedAt) && <span className="muted">｜{fmtTime(candidates.fetchedAt)} 拉取</span>}
            </span>
          </div>
        )}
        {candLoading && !candidates && <div className="hint">正在拉取模型列表，请稍候…</div>}
        {candidates?.v20Error && (
          <div className="alert alert-err llm-source-note">
            <span><b>2.0 模型列表拉取失败：</b>{candidates.v20Error}</span>
            <button className="btn btn-outline btn-sm" onClick={() => loadCandidates(false, captchaInput.trim() || undefined)} disabled={candLoading}>重试</button>
          </div>
        )}
        {candidates?.v10Error && !v10NeedsLogin && (
          <div className="alert alert-warn llm-source-note">
            <span><b>1.0 模型列表拉取失败：</b>{candidates.v10Error}</span>
            <button className="btn btn-outline btn-sm" onClick={() => loadCandidates(false, captchaInput.trim() || undefined)} disabled={candLoading}>重试</button>
          </div>
        )}
        {v10NeedsLogin && (
          <div className="hint" style={{ marginBottom: 8 }}>
            1.0 尚未登录：输入上方验证码后直接点「拉取模型列表」即可自动登录并读取 1.0 模型；也可先点 1.0 卡片的「测试连接与登录」。
          </div>
        )}
        {candidates && !candidates.v20Error && candidates.v20.length === 0 && (
          <div className="hint" style={{ marginBottom: 8 }}>
            2.0 暂未返回任何 LLM 配置：请确认上方 2.0 地址/账号正确并已「保存设置」，或先到 2.0 平台创建大模型配置后重新拉取。
          </div>
        )}
        <div className="llm-map-head">
          <span>1.0 模型（下拉选择）</span><span>1.0 模型名称（展示）</span><span>2.0 模型（替换目标）</span><span />
        </div>
        {s.llmMap.map((row, i) => (
          <div className="llm-map-row" key={i}>
            {v10Selectable && !manualRows[i] ? (
              <select
                value={row.v10Code && !v10List.some(m => m.code === row.v10Code) ? '__other__' : row.v10Code}
                onChange={e => up(d => {
                  const code = e.target.value;
                  if (code === '__other__') { setManualRows(m => ({ ...m, [i]: true })); d.llmMap[i].v10Code = ''; return; }
                  d.llmMap[i].v10Code = code;
                  const hit = v10List.find(m => m.code === code);
                  d.llmMap[i].v10Name = hit ? hit.name : '';
                })}
              >
                <option value="">— 选择 1.0 模型 —</option>
                {v10List.map(m => (
                  <option key={m.code} value={m.code}>{m.name}（{m.code}）{m.category ? `· ${m.category}` : ''}</option>
                ))}
                <option value="__other__">手动输入编码…</option>
              </select>
            ) : (
              <div className="manual-code">
                <input
                  list="v10-model-codes"
                  value={row.v10Code}
                  placeholder="如 deepseek-chat"
                  onChange={e => up(d => {
                    const code = e.target.value;
                    d.llmMap[i].v10Code = code;
                    const hit = v10List.find(m => m.code === code);
                    if (hit) d.llmMap[i].v10Name = hit.name;
                  })}
                />
                {v10Selectable && (
                  <button className="btn btn-outline btn-sm" title="返回下拉选择" onClick={() => setManualRows(m => ({ ...m, [i]: false }))}>▾</button>
                )}
              </div>
            )}
            <input
              value={row.v10Name}
              placeholder="如 DeepSeek-V3"
              onChange={e => up(d => { d.llmMap[i].v10Name = e.target.value; })}
            />
            <select
              value={row.v20Id}
              onChange={e => up(d => {
                const id = e.target.value;
                d.llmMap[i].v20Id = id;
                const hit = candidates?.v20.find(l => l.id === id);
                d.llmMap[i].v20Name = hit ? (hit.name || hit.modelName) : '';
              })}
            >
              <option value="">— 未匹配 —</option>
              {(candidates?.v20 ?? []).map(l => (
                <option key={l.id} value={l.id} title={l.endpoint ? `接口：${l.endpoint}` : undefined}>{llmOptionLabel(l)}</option>
              ))}
              {row.v20Id && !(candidates?.v20 ?? []).some(l => l.id === row.v20Id) && (
                <option value={row.v20Id}>⚠ 配置不存在：{row.v20Id}</option>
              )}
            </select>
            <button className="btn btn-outline btn-sm" title="删除此行" onClick={() => up(d => { d.llmMap.splice(i, 1); })}>删除</button>
          </div>
        ))}
        {s.llmMap.length === 0 && <div className="hint">尚未配置匹配；未匹配的 1.0 模型迁移时按 2.0 已有配置同名复用或新建占位。</div>}
        {candidates && !candidates.v20Error && s.llmMap.some(row => row.v20Id && !candidates.v20.some(l => l.id === row.v20Id)) && (
          <div className="hint danger-text" style={{ marginBottom: 8 }}>
            有匹配行指向当前 2.0 已不存在的配置（可能是旧数据），请重新选择或删除对应行后再保存。
          </div>
        )}
        <button className="btn btn-outline" style={{ marginTop: 8 }} onClick={() => up(d => { d.llmMap.push({ ...emptyMap }); })}>+ 添加匹配</button>
        <datalist id="v10-model-codes">
          {(candidates?.v10 ?? []).map(m => <option key={m.code} value={m.code}>{m.name}</option>)}
        </datalist>
      </div>

      <div className="card">
        <div className="card-head">
          <h3>运行接口模板（高级 · 对比测试用）<InfoTip text={GLOSSARY_MAP['运行接口模板']} /></h3>
          <span className="tag tag-muted">可跳过</span>
        </div>
        <div className="hint">
          只有「对比测试」需要它：告诉系统怎样把某个工作流跑起来。需要用实际环境的接口填写；
          <b>不填也不影响迁移与发布</b>，只是对比测试按钮会置灰。
          可用占位变量：<code>{s.runPlaceholders.join(' ')}</code>。
        </div>
        <div className="grid-2">
          <RunEditor title="1.0 运行模板（旧系统）" t={s.run10} onChange={t => up(d => { d.run10 = t; })} />
          <RunEditor title="2.0 运行模板（新系统）" t={s.run20} onChange={t => up(d => { d.run20 = t; })} />
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h3>通用配置<InfoTip text="环境标识用于报表命名；超时/重试/并发影响迁移速度与稳定性，一般保持默认即可。" /></h3>
          <span className="muted small">一般保持默认即可</span>
        </div>
        <div className="grid-2">
          <Field label="环境标识" tip={GLOSSARY_MAP['环境标识']} hint="报表文件名会带上"><input value={s.envLabel} placeholder="如 测试环境" onChange={e => up(d => { d.envLabel = e.target.value; })} /></Field>
          <Field label="请求超时 (毫秒)" tip="单次请求最多等多久。现场网络慢可适当调大（如 60000）。"><input type="number" value={s.general.timeoutMs} onChange={e => up(d => { d.general.timeoutMs = Number(e.target.value); })} /></Field>
          <Field label="失败重试次数" tip="网络抖动时自动重试的次数。一般 1~2 次即可。"><input type="number" value={s.general.retries} onChange={e => up(d => { d.general.retries = Number(e.target.value); })} /></Field>
          <Field label="批量并发数" tip="同时迁移多条流程的数量。现场环境较小时建议 1~2，避免压垮系统。"><input type="number" value={s.general.concurrency} onChange={e => up(d => { d.general.concurrency = Number(e.target.value); })} /></Field>
          <Field label="对比测试顺序执行" tip="先跑 1.0 再跑 2.0，避免两个系统同时处理同一批材料而互相影响。一般保持开启。">
            <div className="switch-row">
              <label className="switch"><input type="checkbox" checked={s.general.compareSequential} onChange={e => up(d => { d.general.compareSequential = e.target.checked; })} /><span /></label>
              <span className="muted">{s.general.compareSequential ? '已开启：依次执行' : '已关闭：并发执行'}</span>
            </div>
          </Field>
        </div>
      </div>

      <GovernanceCard onToast={push} />
      <SecurityCard onToast={push} />

        {toast}
    </div>
  );
}

/** 测试工作流治理：按「1.0 源 id + 目标编码」聚合，找出同一流程在 2.0 产生的多个工作流 */
function GovernanceCard(props: { onToast: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [report, setReport] = useState<GovernanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = async () => {
    setLoading(true); setErr(null);
    try { setReport(await api<GovernanceReport>('/api/governance/duplicates')); }
    catch (e: any) { setErr(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const mark = async (ids: number[], isTest: boolean) => {
    setBusy(ids[0] ?? -1);
    try {
      await api('/api/governance/mark-test', { method: 'POST', body: { migrationIds: ids, isTest } });
      props.onToast(isTest ? '已标记为测试产物（仅本地标记，不修改 2.0）' : '已取消测试标记');
      await load();
    } catch (e: any) { props.onToast(e.message, 'err'); }
    finally { setBusy(null); }
  };

  const copyChecklist = async () => {
    if (!report) return;
    const lines: string[] = [];
    lines.push('【2.0 测试工作流清理清单】');
    lines.push(`生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`);
    lines.push('说明：以下工作流由本迁移系统多次执行/测试产生。删除不可恢复，请先在 2.0 工作流列表按 id 核对名称与描述后再手工删除；本系统不会自动删除 2.0 工作流。');
    for (const g of report.groups) {
      lines.push('');
      lines.push(`■ ${g.sourceCode}${g.sourceName ? `（${g.sourceName}）` : ''} → 目标编码 ${g.targetCodes.join('、')}${g.duplicate ? `（2.0 存在 ${g.workflowIds.length} 个产物）` : ''}`);
      for (const e of g.entries) {
        lines.push(`  - 迁移记录 #${e.migrationId}｜${e.targetCode}｜2.0 工作流 ${e.targetWorkflowId || '—'}｜版本 ${e.versionNumber ?? '—'}｜状态 ${e.status}｜${e.updatedAt}${e.isTest ? '｜已标记测试' : ''}${e.remark ? `｜描述：${e.remark}` : ''}`);
      }
    }
    const okCopy = await copyText(lines.join('\n'));
    props.onToast(okCopy ? '清理清单已复制（不含密码/token）' : '复制失败，请手动选择复制', okCopy ? 'ok' : 'err');
  };

  return (
    <div className="card" id="governance-card">
      <div className="card-head">
        <h3>测试工作流治理<InfoTip text="同一 1.0 流程被多次迁移（例如调整规则后重跑、双模式验证）时，2.0 里可能留下多个工作流。这里按「1.0 源流程 id + 目标编码」聚合展示，便于识别测试产物并生成清理清单。本系统只做本地标记，不会自动删除 2.0 工作流。" /></h3>
        <div className="card-actions">
          <button className="btn btn-outline btn-sm" onClick={load} disabled={loading}>{loading ? '检测中…' : '重新检测'}</button>
          <button className="btn btn-outline btn-sm" onClick={copyChecklist} disabled={!report?.groups.length}>复制清理清单</button>
        </div>
      </div>
      <div className="hint">
        清理入口是「清单 + 人工确认」：复制清单后到 2.0 工作流列表按 id 核对删除（不可恢复）。
        删除前建议先在迁移系统里把测试产物标记出来，避免误删正式工作流。
      </div>
      {err && <div className="alert alert-err small">检测失败：{err}</div>}
      {report && (
        <div className="gov-summary">
          <span>迁移记录 <b>{report.totalMigrations}</b> 条</span>
          <span className={report.duplicateGroups ? 'warn-text' : 'ok-text'}>重复产物组 <b>{report.duplicateGroups}</b></span>
          <span>已标记测试 <b>{report.testMarked}</b> 条</span>
          <span className="muted small">检测时间 {fmtTime(report.checkedAt)}</span>
        </div>
      )}
      {report && report.groups.length === 0 && (
        <div className="alert alert-ok small">未发现重复产物或测试标记，当前很干净。</div>
      )}
      {report?.groups.map(g => <DuplicateGroupCard key={g.key} g={g} busy={busy} onMark={mark} />)}
    </div>
  );
}

function DuplicateGroupCard(props: { g: DuplicateGroup; busy: number | null; onMark: (ids: number[], isTest: boolean) => void }) {
  const { g } = props;
  return (
    <div className={`dup-group ${g.duplicate ? 'dup-warn' : ''}`}>
      <div className="dup-head">
        <b>{g.sourceCode}</b>
        <span className="muted">→ 目标编码</span> <b>{g.targetCodes.join('、')}</b>
        {g.duplicate && <span className="tag tag-warn">2.0 有 {g.workflowIds.length} 个产物</span>}
        {g.testCount > 0 && <span className="tag tag-muted">已标记测试 {g.testCount}</span>}
      </div>
      <div className="dup-wf mono small">2.0 工作流 id：{g.workflowIds.join('、') || '—'}</div>
      <table className="table small">
        <thead><tr><th>迁移记录</th><th>目标编码</th><th>2.0 工作流</th><th>版本</th><th>状态</th><th>更新时间</th><th>测试标记</th><th>操作</th></tr></thead>
        <tbody>
          {g.entries.map(e => (
            <tr key={e.migrationId} className={e.isTest ? 'row-warn' : ''}>
              <td className="mono">#{e.migrationId}</td>
              <td className="small">{e.targetCode}</td>
              <td className="mono small">{e.targetWorkflowId || '—'}</td>
              <td>{e.versionNumber ?? '—'}</td>
              <td><span className="small">{e.status}</span>{e.error && <span className="err-text small" title={e.error}>（有错误）</span>}</td>
              <td className="muted small">{fmtTime(e.updatedAt)}</td>
              <td>{e.isTest ? <span className="tag tag-warn">测试</span> : <span className="muted small">—</span>}</td>
              <td>
                <button className="btn-link" disabled={props.busy !== null} onClick={() => props.onMark([e.migrationId], !e.isTest)}>
                  {e.isTest ? '取消标记' : '标记为测试'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 安全与运维：密码加密状态、密钥文件信息、登录会话；备份/轮换说明 */
function SecurityCard(props: { onToast: (m: string, k?: 'ok' | 'err' | 'warn') => void }) {
  const [st, setSt] = useState<SecurityStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true); setErr(null);
    try { setSt(await api<SecurityStatus>('/api/security/status')); }
    catch (e: any) { setErr(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const copyInfo = async () => {
    if (!st) return;
    const txt = [
      '【密钥与会话状态】',
      `算法：${st.encryption.algorithm}`,
      `密钥文件：${st.key.path}（${st.key.exists ? `存在，权限 ${st.key.mode}，${st.key.size} 字节，指纹 ${st.key.keyId}` : '不存在'}）`,
      `密码存储：1.0 ${st.passwords.v10}；2.0 ${st.passwords.v20}`,
      `登录会话：1.0 ${st.sessions.v10.loggedIn ? `已登录 ${st.sessions.v10.loginAt ?? ''}` : '未登录'}；2.0 ${st.sessions.v20.loggedIn ? `已登录 ${st.sessions.v20.loginAt ?? ''}` : '未登录'}`,
    ].join('\n');
    const okCopy = await copyText(txt);
    props.onToast(okCopy ? '状态信息已复制（不含密钥内容）' : '复制失败，请手动复制', okCopy ? 'ok' : 'err');
  };

  return (
    <div className="card" id="security-card">
      <div className="card-head">
        <h3>安全与运维（密钥 / 登录会话）<InfoTip text="密码使用 AES-256-GCM 加密保存在本机数据目录，页面与日志只显示掩码，token 仅保存在服务进程内存。这里显示密钥文件位置、权限、指纹与登录会话状态，并给出备份/轮换说明。" /></h3>
        <div className="card-actions">
          <button className="btn btn-outline btn-sm" onClick={load} disabled={loading}>{loading ? '读取中…' : '刷新状态'}</button>
          <button className="btn btn-outline btn-sm" onClick={copyInfo} disabled={!st}>复制状态信息</button>
        </div>
      </div>
      {err && <div className="alert alert-err small">读取失败：{err}</div>}
      {st && (
        <>
          <div className="sec-grid">
            <div className="sec-item">
              <span className="sec-label">密码存储</span>
              <span className={st.encryption.plaintextOnDisk ? 'warn-text' : 'ok-text'}>1.0：{st.passwords.v10}</span>
              <span className={st.encryption.plaintextOnDisk ? 'warn-text' : 'ok-text'}>2.0：{st.passwords.v20}</span>
              <span className="muted small">算法 {st.encryption.algorithm}；日志脱敏：{st.encryption.logsRedacted ? '已开启' : '未开启'}</span>
            </div>
            <div className="sec-item">
              <span className="sec-label">密钥文件</span>
              <span className="mono small break">{st.key.path}</span>
              <span className={st.key.exists ? 'ok-text small' : 'err-text small'}>
                {st.key.exists ? `已存在 · 权限 ${st.key.mode ?? '—'} · ${st.key.size ?? '—'} 字节` : '未找到（服务启动时会自动生成）'}
              </span>
              {st.key.keyId && <span className="muted small">指纹 {st.key.keyId}{st.key.createdAt ? ` · 创建于 ${fmtTime(st.key.createdAt)}` : ''}</span>}
            </div>
            <div className="sec-item">
              <span className="sec-label">登录会话</span>
              <span className={st.sessions.v10.loggedIn ? 'ok-text small' : 'muted small'}>1.0：{st.sessions.v10.loggedIn ? `已登录${st.sessions.v10.loginAt ? `（${fmtTime(st.sessions.v10.loginAt)}）` : ''}` : '未登录'}</span>
              <span className={st.sessions.v20.loggedIn ? 'ok-text small' : 'muted small'}>2.0：{st.sessions.v20.loggedIn ? `已登录${st.sessions.v20.loginAt ? `（${fmtTime(st.sessions.v20.loginAt)}）` : ''}` : '未登录'}</span>
              <span className="muted small">token 仅存服务进程内存；重启服务或修改连接信息后需重新登录。</span>
            </div>
          </div>
          {st.key.exists && st.key.mode && st.key.mode !== '600' && (
            <div className="alert alert-warn small">
              密钥文件权限为 {st.key.mode}，建议收紧为 600：<code>chmod 600 {st.key.path}</code>
            </div>
          )}
          <details className="sec-notes">
            <summary>备份与轮换说明</summary>
            <p>{st.backupHint}</p>
            <p>{st.rotateHint}</p>
            <p className="muted small">注意：迁移系统的报表、日志与 API 响应均不包含明文密码或 token；如怀疑密钥泄露，请立即轮换并重设两个系统密码。</p>
          </details>
        </>
      )}
    </div>
  );
}

/** 服务端拉取时间 → 本地时分秒 */
function fmtTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

/** 2.0 LLM 配置下拉展示：名称（模型编码）· 已停用 */
function llmOptionLabel(l: { id: string; name: string; modelName: string; status?: unknown }): string {
  const base = l.name || l.modelName || l.id;
  const extra = l.modelName && l.modelName !== l.name ? `（${l.modelName}）` : '';
  const st = String(l.status ?? '').toLowerCase();
  const off = st === '0' || st === 'false' || st === 'disabled' || st === 'inactive' || st === '停用';
  return `${base}${extra}${off ? ' · 已停用' : ''}`;
}

/** 1.0 模型 ↔ 2.0 LLM 配置的相似度匹配（编码/名称，忽略大小写与符号） */
function llmSimilar(m: { code: string; name: string }, l: { name: string; modelName: string }): boolean {
  const norm = (x: string) => String(x ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  const mc = norm(m.code), mn = norm(m.name);
  const ln = norm(l.modelName || l.name), lnn = norm(l.name);
  const hit = (a: string, b: string) => a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a));
  return hit(mc, ln) || hit(mn, lnn) || hit(mn, ln);
}

function StatusChip({ st }: { st?: TestState }) {
  if (!st) return <span className="chip">未测试</span>;
  if (st.running) return <span className="chip">测试中…</span>;
  if (st.error) return <span className="chip chip-err">✗ 连接失败</span>;
  return st.result?.ok ? <span className="chip chip-ok">✓ 连接与登录成功</span> : <span className="chip chip-err">✗ 连接失败</span>;
}

function Field(props: { label: string; hint?: string; tip?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>{props.label}{props.tip && <InfoTip text={props.tip} />}{props.hint && <span className="hint-inline">（{props.hint}）</span>}</label>
      {props.children}
    </div>
  );
}

function RunEditor(props: { title: string; t: RunTemplate; onChange: (t: RunTemplate) => void }) {
  const { t } = props;
  const set = (patch: Partial<RunTemplate>) => props.onChange({ ...t, ...patch });
  return (
    <div className="run-editor">
      <h4>{props.title}</h4>
      <Field label="HTTP 方法">
        <select value={t.method} onChange={e => set({ method: e.target.value })}>
          {['POST', 'GET', 'PUT'].map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </Field>
      <Field label="路径模板" tip="运行接口的路径。用 ${...} 占位变量带入流程 id 等参数。"><input value={t.pathTemplate} placeholder={'/api/workflows/${workflowId}/run'} onChange={e => set({ pathTemplate: e.target.value })} /></Field>
      <Field label="请求体模板 (JSON)" tip="运行接口的请求体。用 ${inputs} 把测试输入传进去。"><textarea rows={4} value={t.bodyTemplate} placeholder={'{"inputs": ${inputs}}'} onChange={e => set({ bodyTemplate: e.target.value })} /></Field>
      <Field label="额外请求头 (JSON，可选)" tip="需要租户标识等自定义请求头时填写；没有可留空。"><input value={t.headersTemplate} placeholder={'{"X-Tenant": "abc"}'} onChange={e => set({ headersTemplate: e.target.value })} /></Field>
      <Field label="响应取值路径" hint="如 result.data / data.result" tip="从响应 JSON 的哪个字段取最终结果。留空则使用整个响应。"><input value={t.responsePath} placeholder="data.result" onChange={e => set({ responsePath: e.target.value })} /></Field>
    </div>
  );
}
