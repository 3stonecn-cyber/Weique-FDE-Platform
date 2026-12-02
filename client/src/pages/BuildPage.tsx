// AgentFlow 构建模块：三步流水线（定义需求 → 审图发布 → 验证交付）+ DSL 导入导出 + 构建规范
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildApi, downloadUrl, apiUrl, api, BUILD_STATUS_LABEL,
  type BuildTask, type BuildRequirement, type BuildCheck, type BuildTemplates,
  type BuildGenerateResult, type BuildReqField, type BuildReqStep, type BuildReqInteraction,
  type LlmConfigList, type BuildChatResult, type BuildChatMessage, type ChatMsg, type ChatPatch, type FolderNode, type BuildTag,
  type BuildPlan, type BuildRepairResult, type BuildDocTemplate,
  type PlatformWorkflow, type PlatformWorkflowImportInfo, type BuildVersionRow, type BuildVersionDetail,
} from '../api';
import { fmtTime, Spinner, useToast, useMigrationEvents, copyText } from '../components/ui';

// ============ 常量 ============
const NODE_W = 200, NODE_H = 64;
// 颜色/标签与真实 2.0 节点面板契约一致（constants.ts CONTRACTS.nodePalette，bundle 逆向实测）
const NODE_COLOR: Record<string, string> = {
  start: '#22c55e', end: '#ef4444',
  webhook: '#10b981', cron: '#10b981',
  condition: '#f59e0b', loop: '#f59e0b', parallel: '#f59e0b', aggregate: '#f59e0b', sub_workflow: '#f59e0b',
  llm: '#8b5cf6', intent: '#8b5cf6', react: '#8b5cf6',
  api: '#3b82f6', script: '#3b82f6', human: '#3b82f6', doc_render: '#3b82f6',
  reply: '#10b981',
  knowledge: '#8b5cf6',
};
const NODE_TYPE_LABEL: Record<string, string> = {
  start: '开始', end: '结束',
  webhook: 'Webhook', cron: '定时触发',
  condition: '条件', loop: '循环', parallel: '并行', aggregate: '聚合', sub_workflow: '子流程',
  llm: 'LLM', intent: '意图分类', react: 'ReAct',
  api: 'API', script: '脚本', human: '人工交互', doc_render: '文书渲染',
  reply: '消息回复', knowledge: '知识库',
};
const INPUT_TYPES = ['string', 'number', 'boolean', 'array', 'object'];
const FORM_TYPES = ['TEXT_INPUT', 'TEXTAREA', 'SELECT', 'RADIO', 'CHECKBOX', 'FILE_UPLOAD', 'DISPLAY'];

const EMPTY_REQ = (): BuildRequirement => ({
  appType: 'chatbot', name: '', code: '', description: '', category: 2, folderId: null, visibility: 1,
  tags: [],
  model: null, modelName: null,
  inputs: [{ name: 'query', type: 'string', required: true, description: '文本输入' }],
  steps: [], interactions: [], outputs: [],
});

// 2.0 标签 8 色（真实 bundle 实测：blue/green/red/yellow/purple/pink/orange/cyan）
const TAG_COLOR_HEX: Record<string, string> = {
  blue: '#3B82F6', green: '#22C55E', red: '#EF4444', yellow: '#EAB308',
  purple: '#A855F7', pink: '#EC4899', orange: '#F97316', cyan: '#06B6D4',
};
const TAG_COLOR_LABEL: Record<string, string> = {
  blue: '蓝色', green: '绿色', red: '红色', yellow: '黄色',
  purple: '紫色', pink: '粉色', orange: '橙色', cyan: '青色',
};
const TAG_COLOR_ORDER = ['blue', 'green', 'red', 'yellow', 'purple', 'pink', 'orange', 'cyan'];

const PITFALLS: Array<{ id: string; level: 'error' | 'warn'; title: string; fix: string }> = [
  { id: 'END_IN_CHATBOT', level: 'error', title: 'Chatbot 误用 end 节点', fix: 'Chatbot 必须用 reply/doc_render 收尾' },
  { id: 'CHATBOT_FILEIDS_MISSING', level: 'error', title: 'Chatbot 开始节点缺少 fileIds', fix: '平台硬校验：开始节点必须含 fileIds(array)；生成/发布时自动补齐' },
  { id: 'CODE_INVALID', level: 'error', title: '工作流编码非法', fix: '字母开头，字母/数字/下划线/连字符，3-64 位' },
  { id: 'SCRIPT_RETURN_NOT_INLINE', level: 'error', title: '脚本 return 不是内联对象', fix: 'return { response: … } 形式' },
  { id: 'HANDLE_MISSING', level: 'error', title: '人工/条件出边缺 sourceHandle', fix: '人工 source-0；条件 source-0/1/2' },
  { id: 'OPTIONS_INVALID', level: 'error', title: 'SELECT 选项非对象数组', fix: 'staticOptions: [{label,value}]' },
  { id: 'VAR_UNDEFINED', level: 'error', title: '变量引用找不到定义', fix: '严格 ${nodeId.field}，先定义后引用' },
  { id: 'COND_NO_ELSE', level: 'error', title: '条件末条未留空 ELSE', fix: '最后一条 rules: [] 兜底' },
  { id: 'MULTI_IN_EDGE', level: 'error', title: '节点存在多条入边', fix: '引擎不支持，各分支独立收尾' },
  { id: 'LLM_JSON_RISK', level: 'warn', title: 'LLM JSON 输出转义风险', fix: '改「字段: 值」行分隔格式（实测最稳）' },
  { id: 'MAX_TOKENS', level: 'warn', title: 'max_tokens 偏小', fix: '≥ 8192 并保持 errorStrategy:continue' },
  { id: 'FILENAME_VAR', level: 'warn', title: '文书文件名用了变量', fix: 'outputFileName 不支持 ${…}' },
  { id: 'LOOP_VERSION', level: 'warn', title: '循环子流程版本过期风险', fix: 'trackLatest:true 或最新版本 ID' },
  { id: 'API_UNCONFIGURED', level: 'warn', title: 'API 节点未绑定配置', fix: '绑定 2.0 已有 apiId' },
  { id: 'SUBFLOW_UNSET', level: 'warn', title: '子流程未绑定', fix: '绑定 workflowId' },
  { id: 'TRIGGER_IN_EDGE', level: 'error', title: '触发器有入边', fix: 'webhook/cron 是入口（targetHandles=0），必须放最前且无入边' },
  { id: 'ENTRY_DUP', level: 'warn', title: 'start 与触发器并存', fix: '触发器会替代开始节点，删除其一避免双入口' },
  { id: 'TRIGGER_IN_CHATBOT', level: 'warn', title: 'Chatbot 面板无触发器', fix: 'webhook/cron 仅 WorkFlow 面板提供，改应用类型或用开始节点' },
  { id: 'CHAT_ONLY_IN_WORKFLOW', level: 'warn', title: 'WorkFlow 面板无对话类节点', fix: 'human/doc_render/reply 属 Chatbot 面板，改 script/end 或换应用类型' },
  { id: 'PARALLEL_BRANCHES', level: 'warn', title: '并行节点分支不足', fix: '并行需 ≥2 条出边（source-0/1），在 2.0 画布补充分支' },
  { id: 'INTENT_UNSET', level: 'warn', title: '意图分类未定义类别', fix: '配置多个意图分支（名称/描述）用于路由' },
  { id: 'EDGE_ENDPOINT', level: 'error', title: '连线端点不存在', fix: '删除悬空连线或恢复被删节点' },
  { id: 'EDGE_CYCLE', level: 'error', title: '节点图存在环', fix: '断开回边；循环请用 loop 节点实现' },
  { id: 'NO_OUT_EDGE', level: 'error', title: '非终止节点缺少出边', fix: '连接下一节点，或改用 end/reply/doc_render 收尾' },
  { id: 'TEMPLATE_FIELDS', level: 'warn', title: '文书模板占位符未完全映射', fix: '在 doc_render 补齐 fieldMappings' },
  { id: 'TEMPLATE_UNSET', level: 'warn', title: '文书节点未绑定模板', fix: '绑定 2.0 模板 templateId，或先本地登记模板' },
  { id: 'LLM_MODEL_DEFAULT', level: 'warn', title: 'LLM 节点使用默认模型', fix: '为关键节点选择 2.0 LLM 配置' },
];

// ============ 节点图（SVG） ============
function NodeGraph(props: {
  nodes: any[]; edges: any[]; selNode: string | null; errNodes: Set<string>;
  onSelect: (id: string | null) => void;
}) {
  const { nodes, edges } = props;
  if (!nodes?.length) return <div className="bd-empty">暂无节点图：请先在「定义需求」补充业务步骤后生成</div>;
  const pad = 40;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const x = n.position?.x ?? 0, y = n.position?.y ?? 0;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + NODE_W); maxY = Math.max(maxY, y + NODE_H);
  }
  const W = maxX - minX + pad * 2, H = maxY - minY + pad * 2;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const cx = (n: any) => (n.position?.x ?? 0) - minX + pad + NODE_W / 2;
  const cy = (n: any) => (n.position?.y ?? 0) - minY + pad + NODE_H / 2;
  return (
    <div className={`bd-graph ${W > 980 ? 'bd-graph-wide' : ''}`}>
      <svg viewBox={`0 0 ${W} ${H}`} width={Math.max(W, 720)} height={H} preserveAspectRatio="xMinYMid meet" style={{ minHeight: 360 }}>
        <defs>
          <marker id="bd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="#94a3b8" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const a = byId.get(e.source), b = byId.get(e.target);
          if (!a || !b) return null;
          const x1 = cx(a) + NODE_W / 2 - 6, y1 = cy(a), x2 = cx(b) - NODE_W / 2 + 6, y2 = cy(b);
          const mx = (x1 + x2) / 2;
          const label = e.sourceHandle === 'source-0' ? '是' : e.sourceHandle === 'source-1' ? '否' : '';
          return (
            <g key={i}>
              <path d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" stroke="#94a3b8" strokeWidth="1.6" markerEnd="url(#bd-arrow)" />
              {label && (
                <text x={mx + 4} y={(y1 + y2) / 2 - 6} fontSize="11" fill="#b45309" fontWeight="600">{label}</text>
              )}
            </g>
          );
        })}
        {nodes.map(n => {
          const x = (n.position?.x ?? 0) - minX + pad, y = (n.position?.y ?? 0) - minY + pad;
          const color = NODE_COLOR[n.type] ?? '#7c3aed';
          const err = props.errNodes.has(n.id);
          const sel = props.selNode === n.id;
          return (
            <g key={n.id} onClick={() => props.onSelect(sel ? null : n.id)} style={{ cursor: 'pointer' }}>
              <rect x={x} y={y} width={NODE_W} height={NODE_H} rx="10"
                fill={err ? '#fef2f2' : '#fff'} stroke={err ? '#dc2626' : sel ? color : '#cbd5e1'} strokeWidth={err || sel ? 2 : 1.4} />
              <rect x={x} y={y} width="5" height={NODE_H} rx="2.5" fill={color} />
              <text x={x + 14} y={y + 24} fontSize="12.5" fontWeight="700" fill="#334155">{NODE_TYPE_LABEL[n.type] ?? n.type}</text>
              <text x={x + 14} y={y + 42} fontSize="11" fill="#64748b">{n.name ?? ''}</text>
              <text x={x + 14} y={y + 57} fontSize="9.5" fill="#94a3b8">{n.id}</text>
              {err && <circle cx={x + NODE_W - 12} cy={y + 12} r="7" fill="#dc2626"><title>存在校验错误</title></circle>}
            </g>
          );
        })}
      </svg>
      {W > 980 && (
        <div className="bd-graph-scroll-tip">← 左右滚动查看完整流程（{nodes.length} 个节点）→</div>
      )}
      {props.selNode && (
        <div className="bd-graph-tip">
          <b>{props.selNode}</b> · 点击节点查看；再次点击取消选中。节点参数修改请用下方「高级：编辑 DSL」
        </div>
      )}
    </div>
  );
}

// ============ 校验面板 ============
function ChecksPanel(props: { checks: BuildCheck[]; onLocate: (nodeId: string | null) => void; hasDsl?: boolean }) {
  const errors = props.checks.filter(c => c.level === 'error');
  const warns = props.checks.filter(c => c.level === 'warn');
  return (
    <div className="bd-checks">
      <div className="bd-checks-sum">
        <span className={`bd-sum-pill ${errors.length ? 'bd-sum-err' : 'bd-sum-ok'}`}>错误 {errors.length}</span>
        <span className="bd-sum-pill bd-sum-warn">提醒 {warns.length}</span>
        <span className="bd-sum-pill bd-sum-total">共 {props.checks.length} 项检查</span>
      </div>
      {props.checks.length === 0 && <div className="bd-empty-sm">{props.hasDsl ? '校验通过：未发现阻断错误或提醒' : '暂无校验项（尚未生成节点图）'}</div>}
      {[...errors, ...warns].map(c => (
        <div key={c.id} className={`bd-check bd-check-${c.level}`}>
          <div className="bd-check-head">
            <span className="bd-check-level">{c.level === 'error' ? '✕ 错误' : '⚠ 提醒'}</span>
            <span className="bd-check-title">{c.title}</span>
            {c.nodeId && <button className="bd-check-locate" onClick={() => props.onLocate(c.nodeId)}>定位节点</button>}
          </div>
          <div className="bd-check-detail">{c.detail}</div>
          {c.fix && <div className="bd-check-fix"><b>修正建议：</b>{c.fix}</div>}
        </div>
      ))}
    </div>
  );
}

// ============ 运行日志 ============
function LogPanel(props: { logs: Array<{ level: string; message: string; time: string }>; busy: boolean; title: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [props.logs.length]);
  return (
    <div className="bd-log">
      <div className="bd-log-head">{props.title}{props.busy && <Spinner />}</div>
      <div className="bd-log-box" ref={boxRef}>
        {props.logs.length === 0 && !props.busy && <div className="bd-empty-sm">暂无日志：点击「验证」开始全流程调试</div>}
        {props.logs.map((l, i) => (
          <div key={i} className={`bd-log-line bd-log-${l.level}`}>
            <span className="bd-log-time">{l.time}</span>
            <span className="bd-log-level">[{l.level === 'success' ? '完成' : l.level === 'error' ? '错误' : l.level === 'warn' ? '注意' : '信息'}]</span>
            <span>{l.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============ 主页面 ============
export function BuildPage(_props: { onGo: (hash: string) => void }) {
  const [tab, setTab] = useState<'tasks' | 'wizard' | 'chat' | 'help'>('tasks');
  const [taskId, setTaskId] = useState<number | null>(null);
  const [toastEl, toast] = useToast();
  const [templates, setTemplates] = useState<BuildTemplates | null>(null);

  useEffect(() => {
    buildApi<BuildTemplates>('/templates').then(setTemplates).catch(() => { });
  }, []);

  // 深链：?task=<id> 直接打开该任务的工作台（对话为主，结构化核对按需切换）
  useEffect(() => {
    const q = new URLSearchParams((location.hash.split('?')[1] ?? ''));
    const tid = Number(q.get('task'));
    if (tid) { setTaskId(tid); setTab('chat'); }
  }, []);

  return (
    <div className="bd">
      <div className="bd-head">
        <div>
          <h2>AgentFlow 构建</h2>
          <p>通过多轮对话构建、修改、完善工作流：左侧对话提需求，右侧实时查看节点图、发布状态与验证结果。</p>
        </div>
        <div className="bd-tabs" role="tablist">
          <button className={tab === 'tasks' ? 'active' : ''} onClick={() => { setTab('tasks'); }}>构建任务</button>
          <button className={tab === 'chat' ? 'active' : ''} onClick={() => taskId != null && setTab('chat')} disabled={taskId == null} title={taskId == null ? '先从任务列表打开或新建一个构建任务' : '用多轮对话构建/修改工作流'}>AI 对话</button>
          <button className={tab === 'wizard' ? 'active' : ''} onClick={() => taskId != null && setTab('wizard')} disabled={taskId == null} title={taskId == null ? '先从任务列表打开或新建一个构建任务' : '逐项核对结构化需求（高级）'}>结构化核对</button>
          <button className={tab === 'help' ? 'active' : ''} onClick={() => setTab('help')}>构建规范</button>
        </div>
      </div>
      {toastEl}
      {tab === 'tasks' && (
        <TasksTab
          onOpen={t => { setTaskId(t.id); setTab('chat'); }}
          onNew={(t, _mode) => { setTaskId(t.id); setTab('chat'); }}
          toast={toast} />
      )}
      {tab === 'wizard' && taskId != null && (
        <Wizard key={taskId} taskId={taskId} templates={templates} toast={toast}
          onBackToList={() => { setTab('tasks'); setTaskId(null); }}
          onGoChat={() => setTab('chat')} />
      )}
      {tab === 'chat' && taskId != null && (
        <ChatTab key={taskId} taskId={taskId} toast={toast}
          onGoWizard={() => setTab('wizard')}
          onBackToList={() => { setTab('tasks'); setTaskId(null); }} />
      )}
      {tab === 'help' && <HelpTab />}
    </div>
  );
}

// ============ 任务清单 ============
const SOURCE_LABEL: Record<string, string> = { form: '三步向导', chat: 'AI 对话', import: '导入', platform: '平台迭代' };

/** 文件夹图标（无 emoji） */
function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="#c9a227" opacity=".85" />
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="#a16207" strokeWidth="1.2" />
    </svg>
  );
}

function flattenFolders(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap(n => [n, ...flattenFolders(n.children ?? [])]);
}

// ============ 文件夹来源（智能体 2.0 目标地址实时拉取 + 可刷新） ============
export interface FolderSourceMeta {
  loading: boolean;
  error: string | null;
  fetchedAt: string | null;
  source: { label: string; url: string } | null;
}

export function useFolderSource() {
  const [tree, setTree] = useState<FolderNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [source, setSource] = useState<{ label: string; url: string } | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // BFF 每次实时转发 2.0 GET /api/folders/tree（不缓存）；失败保留旧树并提示
      const d = await api<{ tree: FolderNode[]; fetchedAt?: string; source?: { label: string; url: string } }>('/api/folders');
      setTree(Array.isArray(d.tree) ? d.tree : []);
      setFetchedAt(d.fetchedAt ?? new Date().toISOString());
      setSource(d.source ?? null);
    } catch (e: any) {
      setError(e?.message ?? '读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  return { tree, meta: { loading, error, fetchedAt, source } as FolderSourceMeta, reload };
}

/** 目录来源提示 + 刷新按钮（下拉上方展示：来自哪个系统地址、何时拉取、失败提示） */
function FolderSourceHint(props: { meta: FolderSourceMeta; onRefresh: () => void; compact?: boolean }) {
  const { meta } = props;
  return (
    <div className={`bd-folder-src ${props.compact ? 'bd-folder-src-compact' : ''}`}>
      <span className={`bd-folder-src-text ${meta.error ? 'bd-folder-src-err' : ''}`}>
        {meta.loading ? `正在从${meta.source?.label ?? '智能体 2.0'}拉取目录…`
          : meta.error ? `读取失败：${meta.error}`
            : <>目录来自{meta.source?.label ?? '智能体 2.0'}{meta.source?.url ? <span className="bd-mono">（{meta.source.url}）</span> : null}{meta.fetchedAt ? ` · 更新于 ${fmtTime(meta.fetchedAt)}` : ''}</>}
      </span>
      <button type="button" className="bd-refresh" onClick={props.onRefresh} disabled={meta.loading}
        title="重新从 2.0 拉取目录（在 2.0 新建/修改目录后点此刷新）">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={meta.loading ? 'bd-spin' : ''}>
          <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        刷新
      </button>
    </div>
  );
}

/** 新建构建任务：先录基本信息（应用类型/名称/编码/可见性/归属文件夹/需求描述），创建后直接进入 AI 对话工作台 */
function NewTaskModal(props: {
  tree: FolderNode[];
  treeMeta: FolderSourceMeta;
  onRefreshTree: () => void;
  onCreate: (input: { name: string; code: string; appType: 'chatbot' | 'workflow' | 'subagent'; visibility: number; folderId: string | null; description: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [appType, setAppType] = useState<'chatbot' | 'workflow' | 'subagent'>('chatbot');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [visibility, setVisibility] = useState(1);
  const [folderId, setFolderId] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const category = APP_TYPE_META.find(m => m.value === appType)?.category ?? 2;
  const folderOptions = flattenFolders(props.tree).filter(n => n.category === category);

  const submit = async () => {
    const n = name.trim(), c = code.trim();
    if (!n) { setErr('请填写应用名称'); return; }
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]{2,63}$/.test(c)) { setErr('工作流编码需字母或下划线开头，字母/数字/下划线/连字符，3-64 位'); return; }
    setBusy(true); setErr(null);
    try {
      await props.onCreate({ name: n, code: c, appType, visibility, folderId: folderId || null, description: description.trim() });
    } catch (e: any) {
      setErr(e?.message ?? '创建失败');
    } finally { setBusy(false); }
  };

  return (
    <div className="bd-modal-mask" onClick={props.onClose}>
      <div className="bd-modal bd-modal-wide" onClick={e => e.stopPropagation()}>
        <div className="bd-modal-head">
          <b>新建构建任务</b>
          <button className="bd-modal-x" onClick={props.onClose} aria-label="关闭">×</button>
        </div>
        <div className="bd-modal-body">
          <div className="bd-modal-label">基本信息（发布时写入智能体 2.0）</div>
          <div className="bd-intro-label">应用类型 <i>必选</i></div>
          <div className="bd-intro-modes">
            {APP_TYPE_META.map(m => (
              <button key={m.value} type="button" className={`bd-intro-mode ${appType === m.value ? 'sel' : ''}`} onClick={() => { setAppType(m.value); setFolderId(''); }}>
                <b>{m.label}</b>
                <p>{m.desc}</p>
              </button>
            ))}
          </div>
          <div className="bd-intro-grid">
            <label className="bd-modal-label">应用名称 <i>必选</i>
              <input className="bd-modal-input" value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="如：讯问提纲生成" autoFocus />
            </label>
            <label className="bd-modal-label">工作流编码 <i>必选</i>
              <input className="bd-modal-input bd-mono" value={code} onChange={e => setCode(e.target.value)} maxLength={64} placeholder="如：test04_pxl_2" />
              <span className="bd-intro-hint">跨环境稳定的对外唯一标识，发布后不可与平台已有编码重复</span>
            </label>
          </div>
          <div className="bd-intro-label">可见性 <i>必选</i></div>
          <div className="bd-intro-vis">
            <button type="button" className={`bd-vis-card ${visibility === 0 ? 'sel' : ''}`} onClick={() => setVisibility(0)}>
              <span className="bd-vis-body"><b>私有</b><p>仅自己可编辑和查看</p></span>
            </button>
            <button type="button" className={`bd-vis-card ${visibility === 1 ? 'sel' : ''}`} onClick={() => setVisibility(1)}>
              <span className="bd-vis-body"><b>共享</b><p>他人可只读查看</p></span>
            </button>
          </div>
          <label className="bd-modal-label">归属文件夹 <i>可选 · 智能体 2.0 目录</i>
            <select className="bd-modal-input" value={folderId} onChange={e => setFolderId(e.target.value)}>
              <option value="">— 不指定（默认位置）—</option>
              {folderOptions.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select>
            <FolderSourceHint meta={props.treeMeta} onRefresh={props.onRefreshTree} compact />
          </label>
          <label className="bd-modal-label">需求描述 <i>可选 · 也可在对话中补充</i>
            <textarea className="bd-modal-input" rows={4} maxLength={200} value={description} onChange={e => setDescription(e.target.value)}
              placeholder="简述这个工作流要解决的问题、输入与期望输出（≤200 字）" />
          </label>
          <div className="bd-modal-hint">创建后进入 AI 对话工作台：左侧多轮描述/修改需求，右侧实时审图、发布与验证。也可从「查找平台工作流」导入既有流程迭代为新版本。</div>
          {err && <div className="bd-error">{err}</div>}
          <div className="bd-modal-actions">
            <button className="btn btn-outline" onClick={props.onClose}>取消</button>
            <button className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? '创建中…' : '创建并进入 AI 对话'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============ 查找平台既有工作流（迭代基线） ============
const PLATFORM_CATEGORY_LABEL: Record<number, string> = { 1: 'WorkFlow', 2: 'Chatbot', 3: 'SubAgent' };

function PlatformPicker(props: {
  onImported: (t: BuildTask, info: PlatformWorkflowImportInfo) => void;
  onClose: () => void;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [category, setCategory] = useState(2);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PlatformWorkflow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [importing, setImporting] = useState<string | null>(null);

  const load = useCallback(async (kw: string, cat: number) => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ category: String(cat) });
      if (kw.trim()) qs.set('q', kw.trim());
      const d = await buildApi<{ workflows: PlatformWorkflow[]; fetchedAt: string }>(`/platform/workflows?${qs.toString()}`);
      setRows(Array.isArray(d.workflows) ? d.workflows : []);
      setFetchedAt(d.fetchedAt ?? new Date().toISOString());
    } catch (e: any) {
      setError(e?.message ?? '读取失败');
      setRows([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load('', category); }, [category, load]);

  const doImport = async (w: PlatformWorkflow) => {
    setImporting(w.id);
    try {
      const t = await buildApi<BuildTask & { importInfo: PlatformWorkflowImportInfo }>('/tasks/from-platform', {
        method: 'POST', body: { workflowId: w.id },
      });
      props.toast(`已导入「${t.name}」作为迭代基线（${t.importInfo.nodeCount} 节点 · ${t.importInfo.versionNumber != null ? `平台 v${t.importInfo.versionNumber}` : '未发布'}）；后续发布将形成平台新版本`, 'ok');
      props.onImported(t, t.importInfo);
    } catch (e: any) {
      props.toast(e?.message ?? '导入失败', 'err');
    } finally { setImporting(null); }
  };

  return (
    <div className="bd-modal-mask" onClick={props.onClose}>
      <div className="bd-modal bd-modal-wide bd-platform-modal" onClick={e => e.stopPropagation()}>
        <div className="bd-modal-head">
          <b>查找平台工作流 · 迭代为新版本</b>
          <button className="bd-modal-x" onClick={props.onClose} aria-label="关闭">×</button>
        </div>
        <div className="bd-modal-body">
          <div className="bd-platform-filter">
            <div className="bd-tabs bd-tabs-sm">
              {[1, 2, 3].map(c => (
                <button key={c} className={category === c ? 'active' : ''} onClick={() => setCategory(c)}>{PLATFORM_CATEGORY_LABEL[c]}</button>
              ))}
            </div>
            <input className="bd-modal-input" value={q} placeholder="按名称搜索平台工作流…" onChange={e => setQ(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void load(q, category); }} />
            <button className="btn btn-outline btn-sm" onClick={() => void load(q, category)} disabled={loading}>{loading ? '读取中…' : '搜索'}</button>
          </div>
          <div className="bd-platform-source">
            来源：智能体 2.0 GET /api/workflows（category={category}）{fetchedAt ? ` · ${fmtTime(fetchedAt)}` : ''} · 导入后会还原为结构化需求，发布时在平台形成新版本
          </div>
          {error && <div className="bd-error">{error}</div>}
          {loading && <div className="bd-loading"><Spinner /> 正在读取平台工作流…</div>}
          {!loading && rows && rows.length === 0 && !error && <div className="bd-empty-sm">没有匹配的工作流（检查类型页签或关键词）</div>}
          {!loading && rows && rows.length > 0 && (
            <div className="bd-platform-list">
              {rows.map(w => (
                <div key={w.id} className="bd-platform-row">
                  <div className="bd-platform-main">
                    <b>{w.name}</b>
                    <span className="bd-mono">{w.workflowCode || '—'}</span>
                    <span className={`bd-status ${Number(w.publishedVersion) > 0 ? 'bd-t-ok' : 'bd-t-draft'}`}>{Number(w.publishedVersion) > 0 ? `v${w.publishedVersion}` : '无发布版本'}</span>
                  </div>
                  <div className="bd-platform-meta">
                    <span>{PLATFORM_CATEGORY_LABEL[w.category] ?? w.category}</span>
                    {w.folderPath && <span>目录：{w.folderPath}</span>}
                    {w.tagNames.length > 0 && <span>标签：{w.tagNames.join('、')}</span>}
                    <span className="bd-muted">#{w.id.slice(-8)}</span>
                  </div>
                  {w.description && <div className="bd-platform-desc">{w.description}</div>}
                  <div className="bd-platform-actions">
                    <button className="btn btn-sm btn-primary" onClick={() => doImport(w)} disabled={!!importing}>
                      {importing === w.id ? '导入中…' : '导入并迭代'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="bd-modal-hint">说明：导入会把平台 DSL 还原为结构化需求，已有工作流作为迭代基线；发布时通过「写入草稿 + 发布」形成平台新版本，不覆盖历史版本。平台工作流名称/描述/可见性的更新接口尚未确认（【待确认】），本模块只同步目录与标签。</div>
        </div>
      </div>
    </div>
  );
}

function TasksTab(props: {
  onOpen: (t: BuildTask) => void;
  onNew: (t: BuildTask, mode: 'form' | 'chat') => void;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const [tasks, setTasks] = useState<BuildTask[] | null>(null);
  const { tree, meta: treeMeta, reload: reloadTree } = useFolderSource();
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [folderTab, setFolderTab] = useState<'all' | 1 | 2 | 3>('all');
  const [filter, setFilter] = useState<string>('all');
  const [newOpen, setNewOpen] = useState(false);
  const [platformOpen, setPlatformOpen] = useState(false);
  const [pubBusy, setPubBusy] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    buildApi<BuildTask[]>('/tasks').then(setTasks).catch(e => setError(e?.message ?? String(e)));
  }, [tick]);

  const flat = flattenFolders(tree);
  const folderName = (id: string | null): string => (id ? (flat.find(n => n.id === id)?.name ?? '—') : '—');
  const countOf = (id: string) => (tasks ?? []).filter(t => t.folderId === id).length;
  const inTab = (t: BuildTask) => folderTab === 'all' || t.category === folderTab;
  const visible = (tasks ?? []).filter(t => inTab(t) && (filter === 'all' || t.folderId === filter));
  const tabFolders = flat.filter(n => folderTab === 'all' || n.category === folderTab);
  const countByCategory = (c: number) => (tasks ?? []).filter(t => t.category === c).length;

  const switchTab = (next: 'all' | 1 | 2 | 3) => {
    setFolderTab(next);
    setFilter('all');
    // 切换类型页签即重新拉取最新目录（各页签可独立刷新）
    if (next !== 'all') void reloadTree();
  };

  const create = async (input: { name: string; code: string; appType: 'chatbot' | 'workflow' | 'subagent'; visibility: number; folderId: string | null; description: string }) => {
    try {
      const category = APP_TYPE_META.find(m => m.value === input.appType)?.category ?? 2;
      const t = await buildApi<BuildTask>('/tasks', {
        method: 'POST',
        body: { name: input.name, code: input.code, appType: input.appType, source: 'chat', folderId: input.folderId },
      });
      const saved = await buildApi<BuildTask>(`/tasks/${t.id}`, {
        method: 'PUT',
        body: {
          name: input.name, code: input.code, appType: input.appType, category,
          folderId: input.folderId, visibility: input.visibility, description: input.description, intro: true,
        },
      });
      setNewOpen(false);
      setTick(x => x + 1);
      props.onNew(saved, 'chat');
    } catch (e: any) { props.toast(e?.message ?? '新建失败', 'err'); }
  };

  const importFile = async (f: File) => {
    const fd = new FormData();
    fd.append('file', f);
    try {
      const t = await buildApi<BuildTask>('/import', { form: fd });
      props.toast(`已导入「${t.name}」（${t.ir?.nodes.length ?? 0} 个节点）`, 'ok');
      setTick(x => x + 1);
      props.onNew(t, 'chat');
    } catch (e: any) { props.toast(e?.message ?? '导入失败', 'err'); }
  };

  const importedFromPlatform = (t: BuildTask, info: PlatformWorkflowImportInfo) => {
    setPlatformOpen(false);
    setTick(x => x + 1);
    if (info.scenario) props.toast(`命中场景蓝图「${info.scenario}」：重新生成可完整还原脚本/提示词`, 'ok');
    props.onNew(t, 'chat');
  };

  const del = async (t: BuildTask) => {
    if (!confirm(`删除构建任务「${t.name}」？\n仅删除本地任务记录，不影响 2.0 上的工作流。`)) return;
    try {
      await buildApi(`/tasks/${t.id}`, { method: 'DELETE' });
      props.toast('已删除本地任务记录', 'ok');
      setTick(x => x + 1);
    } catch (e: any) { props.toast(e?.message ?? '删除失败', 'err'); }
  };

  // 列表直接发布（两种构建模式共用同一发布链路；发布后读回 2.0 版本号）
  const publish = async (t: BuildTask) => {
    if (!t.dsl) { props.toast('该任务尚未生成节点图：请先进入任务「生成节点图」后再发布', 'warn'); return; }
    if (t.status === 'published' || t.status === 'verified' || t.status === 'delivered') {
      if (!confirm(`「${t.name}」已发布过，再次发布会覆盖 2.0 上的当前版本。确认发布？`)) return;
    }
    setPubBusy(t.id);
    try {
      const r = await buildApi<BuildTask>(`/tasks/${t.id}/publish`, { method: 'POST', body: { mode: 'publish' } });
      props.toast(`「${r.name}」已发布到 2.0（v${r.versionNumber ?? '—'}）`, 'ok');
      setTick(x => x + 1);
    } catch (e: any) { props.toast(e?.message ?? '发布失败', 'err'); }
    finally { setPubBusy(null); }
  };

  const statusTag = (s: string) => {
    const map: Record<string, string> = { draft: 'bd-t-draft', confirmed: 'bd-t-confirmed', drafted: 'bd-t-drafted', published: 'bd-t-pub', verified: 'bd-t-ok', delivered: 'bd-t-ok', failed: 'bd-t-err' };
    return <span className={`bd-status ${map[s] ?? 'bd-t-draft'}`}>{BUILD_STATUS_LABEL[s] ?? s}</span>;
  };

  return (
    <div className="bd-tasks-layout">
      <aside className="bd-folderbar">
        <div className="bd-folderbar-head">
          <span>文件夹</span>
          <button type="button" className="bd-folderbar-refresh" onClick={reloadTree} disabled={treeMeta.loading}
            title="重新从智能体 2.0 拉取最新目录">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={treeMeta.loading ? 'bd-spin' : ''}>
              <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <div className="bd-folder-tabs" role="tablist">
          {([['all', '全部'], [1, '工作流'], [2, 'Chatbot'], [3, '子代理']] as Array<['all' | 1 | 2 | 3, string]>).map(([v, label]) => (
            <button key={String(v)} role="tab" className={folderTab === v ? 'active' : ''} onClick={() => switchTab(v)}>
              {label}
              <span className="bd-folder-tab-count">{v === 'all' ? (tasks ?? []).length : countByCategory(v)}</span>
            </button>
          ))}
        </div>
        <button className={`bd-folder-item ${filter === 'all' ? 'sel' : ''}`} onClick={() => setFilter('all')}>
          <FolderIcon />
          <span className="bd-folder-name">{folderTab === 'all' ? '全部构建任务' : `全部${folderTab === 1 ? '工作流' : folderTab === 2 ? ' Chatbot' : '子代理'}任务`}</span>
          <span className="bd-folder-count">{(tasks ?? []).filter(inTab).length}</span>
        </button>
        {tabFolders.length > 0 && (
          <div className="bd-folder-group">
            {tabFolders.map(n => (
              <button key={n.id} className={`bd-folder-item ${filter === n.id ? 'sel' : ''}`} onClick={() => setFilter(n.id)} title={n.name}>
                <FolderIcon />
                <span className="bd-folder-name">{n.name}</span>
                <span className="bd-folder-count">{countOf(n.id)}</span>
              </button>
            ))}
          </div>
        )}
        {tabFolders.length === 0 && !treeMeta.loading && (
          <div className="bd-folderbar-empty">{treeMeta.error ? '2.0 目录读取失败，点右上角 ↻ 重试' : '该类型下 2.0 暂无文件夹（连接真实环境后自动同步）'}</div>
        )}
        <div className="bd-folderbar-tip">目录来自智能体 2.0（{treeMeta.source?.url ? <span className="bd-mono">{treeMeta.source.url}</span> : '开发仿真'}）{treeMeta.fetchedAt ? ` · ${fmtTime(treeMeta.fetchedAt)}` : ''}；切换类型页签或点 ↻ 会重新拉取最新目录。发布时工作流自动归入所选文件夹</div>
      </aside>

      <div className="bd-tasks-main">
        <div className="bd-toolbar">
          <button className="btn btn-primary" onClick={() => setNewOpen(true)}>+ 新建构建</button>
          <button className="btn btn-outline" onClick={() => setPlatformOpen(true)}>查找平台工作流</button>
          <button className="btn btn-outline" onClick={() => fileRef.current?.click()}>⇪ 导入 DSL 文件</button>
          <input ref={fileRef} type="file" accept=".json" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ''; }} />
          <span className="bd-toolbar-tip">已在智能体 2.0 的工作流可作为迭代基线导入，发布形成新版本；导出文件为 .wmc-dsl.json</span>
        </div>
        {error && <div className="bd-error">{error}</div>}
        {tasks == null && !error && <div className="bd-loading"><Spinner /> 加载构建任务…</div>}
        {tasks && tasks.length === 0 && (
          <div className="bd-empty">
            <div className="bd-empty-title">还没有构建任务</div>
            <div>点击「新建构建」录入基本信息开始对话，或「查找平台工作流」导入既有流程迭代。</div>
          </div>
        )}
        {tasks && tasks.length > 0 && visible.length === 0 && (
          <div className="bd-empty">
            <div className="bd-empty-title">该范围暂无任务</div>
            <div><button className="bd-link" onClick={() => { setFilter('all'); setFolderTab('all'); }}>← 查看全部构建任务</button></div>
          </div>
        )}
        {tasks && tasks.length > 0 && visible.length > 0 && (
          <div className="bd-table-wrap">
          <table className="bd-table">
            <thead>
              <tr><th>任务名称</th><th>编码</th><th>工作流类型</th><th>来源</th><th>文件夹</th><th>版本</th><th>状态</th><th>2.0 工作流</th><th>更新时间</th><th>操作</th></tr>
            </thead>
            <tbody>
              {visible.map(t => (
                <tr key={t.id} onClick={() => props.onOpen(t)}>
                  <td><b>{t.name}</b></td>
                  <td className="bd-mono">{t.code || '—'}</td>
                  <td><span className="bd-apptype">{t.appType === 'chatbot' ? 'Chatbot' : t.appType === 'workflow' ? 'WorkFlow' : 'SubAgent'}</span></td>
                  <td><span className={`bd-source bd-source-${t.source}`}>{SOURCE_LABEL[t.source] ?? t.source}</span></td>
                  <td>{t.folderId ? folderName(t.folderId) : '—'}</td>
                  <td>{t.versionNumber != null ? <span className="bd-version">v{t.versionNumber}</span> : <span className="bd-muted">—</span>}</td>
                  <td>{statusTag(t.status)}{t.error && <span className="bd-err-inline" title={t.error}>!</span>}</td>
                  <td className="bd-mono">{t.workflowId ? `#${t.workflowId.slice(-8)}` : '—'}</td>
                  <td className="bd-muted">{fmtTime(t.updatedAt)}</td>
                  <td onClick={e => e.stopPropagation()}>
                    <button className="bd-link" onClick={() => publish(t)} disabled={pubBusy === t.id} title={t.dsl ? '构建并发布到 2.0（覆盖当前版本）' : '尚未生成节点图，请先进入任务生成'}>
                      {pubBusy === t.id ? '发布中…' : '发布'}
                    </button>
                    <span className="bd-sep">·</span>
                    <button className="bd-link" onClick={() => downloadUrl(`/api/build/tasks/${t.id}/export`)} disabled={!t.dsl}>导出</button>
                    <span className="bd-sep">·</span>
                    <button className="bd-link bd-link-danger" onClick={() => del(t)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {newOpen && (
        <NewTaskModal tree={tree} treeMeta={treeMeta} onRefreshTree={reloadTree} onClose={() => setNewOpen(false)} onCreate={create} />
      )}
      {platformOpen && (
        <PlatformPicker onImported={importedFromPlatform} onClose={() => setPlatformOpen(false)} toast={props.toast} />
      )}
    </div>
  );
}

// ============ AI 对话构建 ============
interface ChatLine extends ChatMsg {
  patch?: ChatPatch | null;
  applied?: boolean;
  suggestions?: string[];
  usedModel?: { id: string; name: string } | null;
  clarifications?: Array<{ id: string; question: string; answer?: string }>;
  engine?: 'llm' | 'rules';
  modelError?: string | null;
}

const PATCH_LABEL: Record<string, string> = {
  name: '应用名称', code: '工作流编码', description: '用途描述', appType: '应用类型',
  visibility: '可见性', modelName: '大模型', tagNames: '标签', inputs: '输入字段',
  steps: '业务步骤', interactions: '人工交互点', outputs: '输出物', capabilities: '能力标签', expect: '验证期望', scenario: '场景模板',
};

/** 把需求增量渲染成可读字段差异（避免直接展示 JSON） */
function patchSummary(patch: ChatPatch, req: BuildRequirement | null): Array<{ key: string; label: string; value: string }> {
  const rows: Array<{ key: string; label: string; value: string }> = [];
  const oldNew = (key: 'name' | 'code' | 'description', val?: string) => {
    if (val == null || val === '') return;
    const old = (req as any)?.[key] as string | undefined;
    rows.push({ key, label: PATCH_LABEL[key], value: old && old !== val ? `${old} → ${val}` : val });
  };
  oldNew('name', patch.name);
  oldNew('code', patch.code);
  oldNew('description', patch.description);
  if (patch.appType) rows.push({ key: 'appType', label: PATCH_LABEL.appType, value: patch.appType === 'chatbot' ? 'Chatbot' : patch.appType === 'workflow' ? 'WorkFlow' : 'SubAgent' });
  const scenarioLabel: Record<string, string> = {
    'legal-doc-desense': '公检法卷宗材料脱敏（12 节点场景蓝图：OCR/条件/人工/规则/LLM/渲染）',
    'prosecution-review': '起诉书 AI 质量评查（10 节点场景蓝图：人工/OCR/54条评查/双文书渲染）',
    'interrogation-outline': '检察院讯问提纲生成（19 节点场景蓝图：受案确认/双向梳理/逐项确认/提纲渲染）',
  };
  if (patch.scenario && scenarioLabel[patch.scenario]) rows.push({ key: 'scenario', label: PATCH_LABEL.scenario, value: scenarioLabel[patch.scenario] });
  if (patch.visibility != null) rows.push({ key: 'visibility', label: PATCH_LABEL.visibility, value: patch.visibility === 1 ? '共享' : '私有' });
  if (patch.modelName || patch.model) rows.push({ key: 'modelName', label: PATCH_LABEL.modelName, value: patch.modelName ?? patch.model ?? '' });
  if (patch.tagNames?.length) rows.push({ key: 'tagNames', label: PATCH_LABEL.tagNames, value: patch.tagNames.join('、') });
  if (patch.inputs) rows.push({ key: 'inputs', label: PATCH_LABEL.inputs, value: patch.inputs.length ? patch.inputs.map(i => `${i.name}（${i.type}${i.required ? '，必填' : ''}）`).join('、') : '清空' });
  if (patch.steps) rows.push({ key: 'steps', label: PATCH_LABEL.steps, value: patch.steps.length ? patch.steps.map((s, i) => `${i + 1}. ${s.title}（${s.kind}）`).join('  ') : '清空' });
  if (patch.interactions) rows.push({ key: 'interactions', label: PATCH_LABEL.interactions, value: patch.interactions.length ? patch.interactions.map(it => `${it.title}（${it.fields.length} 个字段）`).join('、') : '清空' });
  if (patch.outputs) rows.push({ key: 'outputs', label: PATCH_LABEL.outputs, value: patch.outputs.length ? patch.outputs.map(o => o.name).join('、') : '清空' });
  if (patch.capabilities?.length) rows.push({ key: 'capabilities', label: PATCH_LABEL.capabilities, value: patch.capabilities.join('、') });
  if (patch.expect && Object.keys(patch.expect).length) rows.push({ key: 'expect', label: PATCH_LABEL.expect, value: Object.entries(patch.expect).map(([k, v]) => `${k}: ${v}`).join('、') });
  return rows;
}

// ============ 对话构建：模型选择器（参照 Qoder 输入工具条交互：logo + 名称 + 徽标 + 菜单） ============

/** 模型徽标：DeepSeek 用鲸鱼造型，其余用品牌色首字圆标 */
function ModelLogo({ m, size = 18 }: { m: { name: string; modelName?: string | null } | null; size?: number }) {
  const key = `${m?.modelName ?? ''} ${m?.name ?? ''}`.toLowerCase();
  if (m && /deepseek/.test(key)) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="11" fill="#4D6BFE" />
        <path d="M6.2 11.6c1.7-3.1 4.6-4.7 7.1-4.2 2.3.4 3.9 2.2 4.5 4.4.3 1.3.1 2.7-.6 3.9l2.2 3.2c-3-.4-5.3-1.5-7-3.2-1.1.4-2.4.6-3.7.3-1.9-.4-3.2-1.9-2.9-3.7.1-.9.5-1.5.4-.7z" fill="#fff" opacity=".95" />
        <circle cx="7.2" cy="11.9" r=".95" fill="#4D6BFE" />
      </svg>
    );
  }
  const label = (m?.name ?? '模型').replace(/\s+/g, '').slice(0, 1).toUpperCase();
  const palette = ['#7c3aed', '#0d9488', '#d97706', '#2563eb', '#db2777', '#059669', '#4f46e5'];
  let h = 0;
  for (const ch of m?.name ?? '模型') h = (h * 31 + ch.charCodeAt(0)) % 997;
  const bg = palette[h % palette.length];
  return (
    <span className="mp-logo" style={{ width: size, height: size, background: bg, fontSize: Math.max(9, size * 0.52) }} aria-hidden="true">
      {label}
    </span>
  );
}

/** 模型选择器：按钮显示当前模型（logo+名称+徽标），点击弹出菜单 */
function ModelPicker(props: {
  models: LlmConfigList | null; value: string; defaultId: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const rows = props.models?.rows ?? [];
  const cur = rows.find(m => m.id === props.value) ?? null;
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  return (
    <div className="mp" ref={ref}>
      <button type="button" className="mp-btn" onClick={() => setOpen(o => !o)} title="构建所用模型（来自系统配置 → 模型节点）">
        {cur
          ? (<>
              <ModelLogo m={cur} />
              <span className="mp-name">{cur.name}</span>
              {cur.id === props.defaultId && <span className="mp-tag">默认</span>}
              {cur.modelName && cur.modelName !== cur.name && <span className="mp-code">{cur.modelName}</span>}
            </>)
          : <span className="mp-name mp-muted">选择模型</span>}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" className="mp-caret"><path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="mp-menu">
          <div className="mp-menu-head">选择构建模型（系统配置 → 模型节点）</div>
          {rows.map(m => (
            <button key={m.id} type="button" className={`mp-item ${m.id === props.value ? 'sel' : ''}`} onClick={() => { props.onChange(m.id); setOpen(false); }}>
              <ModelLogo m={m} size={20} />
              <span className="mp-name">{m.name}</span>
              {m.modelName && m.modelName !== m.name && <span className="mp-code">{m.modelName}</span>}
              {m.id === props.defaultId && <span className="mp-tag">默认</span>}
              {m.id === props.value && (
                <svg className="mp-check" width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
              )}
            </button>
          ))}
          {rows.length === 0 && <div className="mp-empty">尚未配置模型：到「系统配置 → 模型节点」添加后即可选择</div>}
        </div>
      )}
    </div>
  );
}

/** 结构化描述模板（参考人工提示词格式：模式/名称/编号/类型/描述/标签 + 要求） */
const CHAT_TEMPLATE = `模式：Chatbot
名称：材料脱敏
编号：test03_pxl_1
类型：共享
描述：Agent自动构建，适用公检法卷宗材料脱敏
标签：通用任务

要求：
1、先找法律法规对公检法材料脱敏的相关条款和原文
2、流程初始输入考虑两种场景：附件上传 / 提问时已存在需要脱敏的文件
3、输出脱敏小结：法律参考（文件名、条款、原文）、脱敏类型与原内容对照、脱敏结论和提醒
4、输出脱敏后文件，用文件渲染节点保持与源文件排版一致，并在会话中调用在线编辑器呈现
5、最终通过流程调用与效果验收`;

// ============ AI 对话必录项（参考真实「创建工作流」弹窗：模式/名称/编号/类型/描述/分组/标签） ============
const APP_TYPE_META: Array<{ value: 'chatbot' | 'workflow' | 'subagent'; label: string; desc: string; category: number }> = [
  { value: 'chatbot', label: 'Chatbot', desc: '对话式应用，供用户在线问答', category: 2 },
  { value: 'workflow', label: 'WorkFlow', desc: '按编码被外部系统调用的流程', category: 1 },
  { value: 'subagent', label: 'Sub Agent', desc: '供其他智能体调用的子代理', category: 3 },
];

function ChatIntroForm(props: {
  task: BuildTask;
  tree: FolderNode[];
  treeMeta: FolderSourceMeta;
  onRefreshTree: () => void;
  tags: BuildTag[];
  onTags: (tags: BuildTag[]) => void;
  onSaved: (t: BuildTask) => void;
  onCancel: () => void;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const req = props.task.requirement ?? EMPTY_REQ();
  const [appType, setAppType] = useState<'chatbot' | 'workflow' | 'subagent'>(req.appType ?? 'chatbot');
  const [name, setName] = useState(props.task.name || req.name || '');
  const [code, setCode] = useState(props.task.code || req.code || '');
  const [vis, setVis] = useState(req.visibility ?? 1);
  const [desc, setDesc] = useState(req.description || props.task.description || '');
  const [folderId, setFolderId] = useState(props.task.folderId ?? '');
  const [tagIds, setTagIds] = useState<string[]>(Array.isArray(req.tags) && req.tags.length ? req.tags : (props.task.tags ?? []));
  const [newTag, setNewTag] = useState('');
  const [newColor, setNewColor] = useState('blue');
  const [newOpen, setNewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [descBusy, setDescBusy] = useState(false);

  const groups: Array<{ label: string; nodes: FolderNode[] }> = [
    { label: '工作流', nodes: flattenFolders(props.tree).filter(n => n.category === 1) },
    { label: 'Chatbot', nodes: flattenFolders(props.tree).filter(n => n.category === 2) },
    { label: '子代理', nodes: flattenFolders(props.tree).filter(n => n.category === 3) },
  ].filter(g => g.nodes.length > 0);
  const meta = APP_TYPE_META.find(m => m.value === appType)!;

  const toggleTag = (id: string) => setTagIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));

  const createTag = async () => {
    const n = newTag.trim();
    if (!n) { props.toast('请输入标签名', 'warn'); return; }
    try {
      const tag = await buildApi<BuildTag>('/tags', { method: 'POST', body: { name: n, color: newColor } });
      if (!props.tags.some(t => t.id === tag.id)) props.onTags([...props.tags, tag]);
      setTagIds(prev => (prev.includes(tag.id) ? prev : [...prev, tag.id]));
      setNewTag('');
      setNewOpen(false);
      props.toast(`已新建标签「${tag.name}」并选中`, 'ok');
    } catch (e: any) { props.toast(e?.message ?? '新建标签失败', 'err'); }
  };

  const genDesc = async () => {
    setDescBusy(true);
    try {
      const r = await buildApi<{ description: string; engine?: string }>(`/tasks/${props.task.id}/describe`, { method: 'POST', body: { name, appType } });
      setDesc(r.description ?? '');
      props.toast(r.engine === 'llm' ? '已用模型生成描述（可再编辑）' : '未配置可用模型：已按规则生成描述，定义完需求后可在对话中让 AI 再优化', 'ok');
    } catch (e: any) { props.toast(e?.message ?? '生成失败', 'err'); }
    finally { setDescBusy(false); }
  };

  const save = async () => {
    const n = name.trim();
    const c = code.trim();
    if (!n) { props.toast('名称必填', 'err'); return; }
    if (!c) { props.toast('编号必填：跨环境稳定的对外唯一标识，外部系统可用它替代工作流 ID 调用', 'err'); return; }
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]{2,40}$/.test(c)) { props.toast('编号需字母开头，字母/数字/下划线/连字符，3-64 位', 'err'); return; }
    setBusy(true);
    try {
      const t = await buildApi<BuildTask>(`/tasks/${props.task.id}`, {
        method: 'PUT',
        body: { name: n, code: c, appType, category: meta.category, folderId: folderId || null, visibility: vis, description: desc, tags: tagIds, intro: true },
      });
      props.onSaved(t);
    } catch (e: any) { props.toast(e?.message ?? '保存失败', 'err'); }
    finally { setBusy(false); }
  };

  return (
    <div className="bd-chat-main">
      <div className="bd-intro">
        <div className="bd-intro-head">
          <div>
            <b>必录项 · 创建工作流</b>
            <p>AI 对话构建前先确认基本信息：模式、名称、编号、类型；描述、分组、标签可选（描述可等定义后 AI 生成）。保存后即可开始对话定义需求。</p>
          </div>
        </div>

        <div className="bd-intro-label">模式 <i>必选</i></div>
        <div className="bd-intro-modes">
          {APP_TYPE_META.map(m => (
            <button key={m.value} type="button" className={`bd-intro-mode ${appType === m.value ? 'sel' : ''}`} onClick={() => setAppType(m.value)}>
              <b>{m.label}</b>
              <p>{m.desc}</p>
            </button>
          ))}
        </div>

        <div className="bd-intro-grid">
          <label className="bd-modal-label">名称 <i>必选</i>
            <input className="bd-modal-input" value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="如：材料脱敏" />
          </label>
          <label className="bd-modal-label">编号 <i>必选</i>
            <input className="bd-modal-input bd-mono" value={code} onChange={e => setCode(e.target.value)} maxLength={64} placeholder="如：test03_pxl_1" />
            <span className="bd-intro-hint">跨环境稳定的对外唯一标识，外部系统可用它替代工作流 ID 调用</span>
          </label>
        </div>

        <div className="bd-intro-label">类型 <i>必选</i></div>
        <div className="bd-intro-vis">
          <button type="button" className={`bd-vis-card ${vis === 0 ? 'sel' : ''}`} onClick={() => setVis(0)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="5" y="10.5" width="14" height="9.5" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" stroke="currentColor" strokeWidth="1.8" />
              <circle cx="12" cy="15" r="1.4" fill="currentColor" />
            </svg>
            <span className="bd-vis-body"><b>私有</b><p>仅自己可编辑和查看</p></span>
          </button>
          <button type="button" className={`bd-vis-card ${vis === 1 ? 'sel' : ''}`} onClick={() => setVis(1)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3.5 12h17M12 3.5c2.5 2.3 3.8 5.2 3.8 8.5S14.5 18.2 12 20.5C9.5 18.2 8.2 15.3 8.2 12S9.5 5.8 12 3.5z" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <span className="bd-vis-body"><b>共享</b><p>他人可只读查看</p></span>
          </button>
        </div>

        <div className="bd-intro-label">描述 <i>可选 · 可等定义后 AI 生成</i></div>
        <div className="bd-desc-row">
          <textarea className="bd-modal-input" rows={3} maxLength={200} value={desc} onChange={e => setDesc(e.target.value)} placeholder="输入工作流的描述（≤200 字）" />
          <button className="btn btn-outline" onClick={genDesc} disabled={descBusy} title="调用所选模型生成描述">{descBusy ? '生成中…' : 'AI 生成'}</button>
        </div>
        <span className="bd-intro-hint">{desc.length}/200</span>

        <div className="bd-intro-label">分组 <i>可选 · 智能体 2.0 目录</i></div>
        <select className="bd-modal-input bd-intro-folder" value={folderId} onChange={e => setFolderId(e.target.value)}>
          <option value="">— 不指定（默认位置）—</option>
          {groups.map(g => (
            <optgroup key={g.label} label={g.label}>
              {g.nodes.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
            </optgroup>
          ))}
        </select>
        <FolderSourceHint meta={props.treeMeta} onRefresh={props.onRefreshTree} compact />

        <div className="bd-intro-label">标签 <i>可选</i></div>
        <div className="bd-tag-chips">
          {props.tags.map(t => (
            <button key={t.id} type="button" className={`bd-tag-chip ${tagIds.includes(t.id) ? 'sel' : ''}`} onClick={() => toggleTag(t.id)} title={`标签：${t.name}`}>
              <span className="bd-tag-dot" style={{ background: TAG_COLOR_HEX[t.color] ?? '#64748b' }} />
              {t.name}
            </button>
          ))}
          <button type="button" className="bd-tag-chip bd-tag-new" onClick={() => setNewOpen(o => !o)}>+ 新建标签</button>
        </div>
        {newOpen && (
          <div className="bd-tag-newrow">
            <input className="bd-modal-input bd-tag-name" value={newTag} maxLength={20} placeholder="标签名（≤20 字）"
              onChange={e => setNewTag(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); createTag(); } }} />
            <div className="bd-tag-colors">
              {TAG_COLOR_ORDER.map(c => (
                <button key={c} type="button" className={`bd-tag-color ${newColor === c ? 'sel' : ''}`} style={{ background: TAG_COLOR_HEX[c] }} title={TAG_COLOR_LABEL[c]} aria-label={TAG_COLOR_LABEL[c]} onClick={() => setNewColor(c)} />
              ))}
            </div>
            <button className="btn btn-sm btn-primary" onClick={createTag}>创建</button>
          </div>
        )}

        <div className="bd-intro-actions">
          <span className="bd-toolbar-tip">必录项同步到「三步向导 → 定义需求」；发布时写入 2.0（模式/类型/标签/分组）</span>
          <button className="btn btn-outline" onClick={props.onCancel}>返回列表</button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? '保存中…' : '保存必录项，开始对话'}</button>
        </div>
      </div>
    </div>
  );
}

const STEP_KIND_LABEL: Record<string, string> = {
  start: '开始', end: '结束', reply: '会话回复', render: '文书渲染', doc_render: '文书渲染',
  analyze: 'AI 分析', judge: '条件判断', manual: '人工交互', script: '脚本',
  api: '接口调用', loop: '循环', subflow: '子流程', parallel: '并行', aggregate: '聚合',
  intent: '意图分类', react: 'ReAct', webhook: 'Webhook', cron: '定时触发',
  knowledge: '知识库', toolset: '工具集',
};

/** 右键工作区：概览 / 审图发布 / 验证交付 / 版本历史（对话为主，成果在右侧实时呈现） */
function WorkPanel(props: {
  task: BuildTask;
  req: BuildRequirement;
  tags: BuildTag[];
  logs: Array<{ level: string; message: string; time: string }>;
  onTask: (t: BuildTask) => void;
  onEditInfo: () => void;
  onOpenWizard: () => void;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const { task, req } = props;
  const [tab, setTab] = useState<'overview' | 'publish' | 'verify' | 'versions'>('overview');
  const [action, setAction] = useState<string | null>(null);
  const [plan, setPlan] = useState<BuildPlan | null>(task.plan ?? null);
  const [planOpen, setPlanOpen] = useState(false);
  const [repairLog, setRepairLog] = useState<BuildRepairResult | null>(null);
  const [dslOpen, setDslOpen] = useState(false);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [versions, setVersions] = useState<BuildVersionRow[] | null>(null);
  const [verErr, setVerErr] = useState<string | null>(null);
  const [verBusy, setVerBusy] = useState(false);
  const [verSel, setVerSel] = useState<BuildVersionDetail | null>(null);

  useEffect(() => { setPlan(task.plan ?? null); }, [task.plan]);
  useEffect(() => { setRepairLog(null); }, [task.id]);

  const nodes = task.ir?.nodes ?? [];
  const edges = task.ir?.edges ?? [];
  const checks = task.checks ?? [];
  const errorCount = checks.filter(c => c.level === 'error').length;
  const baselineUnchanged = !!task.baselineDsl && task.dsl === task.baselineDsl;
  const errNodes = new Set(checks.filter(c => c.level === 'error' && c.nodeId).map(c => c.nodeId!));

  const reload = async () => {
    try { const t = await buildApi<BuildTask>(`/tasks/${task.id}`); props.onTask(t); } catch { /* 保持当前展示 */ }
  };

  const doGenerate = async () => {
    if (task.source === 'platform' && !req.scenario
      && !confirm('该任务来自平台既有工作流。重新生成会按当前结构化需求重建节点图，非场景化流程可能丢失原有自定义提示词与分支。\n建议先「导出 DSL」备份。确认继续？')) return;
    setAction('生成节点图…');
    try {
      const g = await buildApi<BuildGenerateResult>(`/tasks/${task.id}/generate`, { method: 'POST' });
      props.onTask(g.task);
      props.toast(`节点图已生成：${g.ir.nodes.length} 个节点 · 错误 ${g.errorCount} · 提醒 ${g.warnCount}`, g.errorCount ? 'warn' : 'ok');
      setTab('publish');
    } catch (e: any) { props.toast(e?.message ?? '生成失败', 'err'); }
    finally { setAction(null); }
  };

  const doPlan = async () => {
    setAction('生成构建计划…');
    try {
      const r = await buildApi<{ plan: BuildPlan; errorCount: number; warnCount: number }>(`/tasks/${task.id}/plan`, { method: 'POST' });
      setPlan(r.plan);
      setPlanOpen(true);
      props.toast(`计划已生成：${r.plan.ops.length} 个节点 · ${r.errorCount} 阻断 · ${r.warnCount} 提醒`, r.errorCount ? 'warn' : 'ok');
    } catch (e: any) { props.toast(e?.message ?? '计划生成失败', 'err'); }
    finally { setAction(null); }
  };

  const doRepair = async () => {
    setAction('自动修复…');
    try {
      const r = await buildApi<BuildRepairResult>(`/tasks/${task.id}/repair`, { method: 'POST', body: { apply: true } });
      setRepairLog(r);
      if (r.task) props.onTask(r.task);
      props.toast(r.fixes.length
        ? `自动修复 ${r.fixes.length} 项：阻断错误 ${r.before.errorCount} → ${r.after.errorCount}`
        : '没有可自动修复的机械性问题，请按校验建议人工处理',
        r.fixes.length ? (r.after.errorCount ? 'warn' : 'ok') : 'warn');
    } catch (e: any) { props.toast(e?.message ?? '自动修复失败', 'err'); }
    finally { setAction(null); }
  };

  const doPublish = async (mode: 'draft' | 'publish') => {
    if (!task.dsl) { props.toast('尚未生成节点图：先「重新生成」或在对话中应用修改', 'warn'); return; }
    if (mode === 'publish' && !baselineUnchanged && errorCount > 0) {
      props.toast(`存在 ${errorCount} 项阻断性错误，不能发布。请按校验面板修正后重新生成`, 'err');
      return;
    }
    if (mode === 'publish') {
      const msg = baselineUnchanged && task.source === 'platform'
        ? `将把平台工作流「${task.name}」的现有节点图原样发布为新版本（不修改内容）。确认？`
        : task.workflowId
          ? `「${task.name}」已关联平台工作流，发布会在 2.0 生成新版本（历史版本保留）。确认发布？`
          : `将在 2.0 创建工作流并发布「${task.name}」。确认？`;
      if (!confirm(msg)) return;
    }
    setAction(mode === 'draft' ? '保存草稿…' : '发布中…');
    try {
      const t = await buildApi<BuildTask>(`/tasks/${task.id}/publish`, { method: 'POST', body: { mode } });
      props.onTask(t);
      props.toast(mode === 'draft' ? '已保存到 2.0 草稿' : `已发布到 2.0${t.versionNumber != null ? `（v${t.versionNumber}）` : ''}`, 'ok');
      if (mode === 'publish') setTab('verify');
      void reload();
    } catch (e: any) { props.toast(e?.message ?? '发布失败', 'err'); }
    finally { setAction(null); }
  };

  const doVerify = async () => {
    if (!task.workflowId) { props.toast('请先发布到 2.0 再验证', 'warn'); return; }
    if (!confirm('验证会真实调用 2.0 调试运行全流程，复杂流程可能需要数分钟，人工节点将按需求默认值自动续跑。开始验证？')) return;
    setAction('验证中（全流程调试）…');
    try {
      const r = await buildApi<{ verify: BuildTask['verify']; report: string; task: BuildTask }>(`/tasks/${task.id}/verify`, { method: 'POST' });
      props.onTask(r.task);
      props.toast(r.verify?.status === 'success' ? '验证通过：全流程跑通' : '验证未通过：请查看右侧日志与断言明细', r.verify?.status === 'success' ? 'ok' : 'err');
    } catch (e: any) { props.toast(e?.message ?? '验证失败', 'err'); }
    finally { setAction(null); }
  };

  const doDeliver = async () => {
    try {
      const t = await buildApi<BuildTask>(`/tasks/${task.id}/deliver`, { method: 'POST' });
      props.onTask(t);
      props.toast('已交付', 'ok');
    } catch (e: any) { props.toast(e?.message ?? '交付失败', 'err'); }
  };

  const loadVersions = useCallback(async () => {
    setVerBusy(true); setVerErr(null);
    try {
      const d = await buildApi<{ versions: BuildVersionRow[] }>(`/tasks/${task.id}/versions`);
      setVersions(d.versions ?? []);
    } catch (e: any) {
      setVerErr(e?.message ?? '读取失败'); setVersions([]);
    } finally { setVerBusy(false); }
  }, [task.id]);

  useEffect(() => {
    if (tab === 'versions' && versions == null) void loadVersions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const openVersion = async (v: BuildVersionRow) => {
    setVerBusy(true);
    try {
      const d = await buildApi<BuildVersionDetail>(`/tasks/${task.id}/versions/${v.id}`);
      setVerSel(d);
    } catch (e: any) { props.toast(e?.message ?? '读取版本详情失败', 'err'); }
    finally { setVerBusy(false); }
  };

  const verify = task.verify;
  const published = !!task.workflowId;

  return (
    <div className="bd-work">
      <div className="bd-work-tabs" role="tablist">
        {([['overview', '概览'], ['publish', '审图发布'], ['verify', '验证交付'], ['versions', '版本历史']] as Array<['overview' | 'publish' | 'verify' | 'versions', string]>).map(([v, label]) => (
          <button key={v} role="tab" className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{label}</button>
        ))}
        <span className="bd-work-badges">
          <span className={`bd-status ${task.status === 'failed' ? 'bd-t-err' : ['published', 'verified', 'delivered'].includes(task.status) ? 'bd-t-ok' : 'bd-t-drafted'}`}>{BUILD_STATUS_LABEL[task.status] ?? task.status}</span>
          {task.versionNumber != null && <span className="bd-version">v{task.versionNumber}</span>}
        </span>
      </div>
      {action && <div className="bd-busybar"><Spinner /> {action}</div>}

      <div className="bd-work-body">
        {tab === 'overview' && (
          <div className="bd-work-scroll">
            <div className="bd-work-card">
              <div className="bd-work-card-head"><h4>基本信息</h4><button className="bd-link" onClick={props.onEditInfo}>编辑</button></div>
              <dl className="bd-kv">
                <dt>应用名称</dt><dd>{req.name || '未命名'}</dd>
                <dt>工作流编码</dt><dd className="bd-mono">{req.code || '—'}</dd>
                <dt>应用类型</dt><dd>{req.appType === 'chatbot' ? 'Chatbot' : req.appType === 'workflow' ? 'WorkFlow' : 'SubAgent'}</dd>
                <dt>可见性</dt><dd>{req.visibility === 0 ? '私有' : '共享'}</dd>
                <dt>归属文件夹</dt><dd>{task.folderId ? `#${task.folderId.slice(-8)}` : '—'}</dd>
                <dt>标签</dt><dd>{req.tags?.length ? req.tags.map(id => props.tags.find(t => t.id === id)?.name ?? id).join('、') : '—'}</dd>
                <dt>需求描述</dt><dd>{req.description || '—'}</dd>
              </dl>
            </div>
            {task.source === 'platform' && (
              <div className={`bd-work-note ${baselineUnchanged ? 'warn' : ''}`}>
                <b>平台迭代基线</b>
                <p>以平台工作流 <span className="bd-mono">#{task.workflowId?.slice(-8) ?? '—'}</span> 为基线，发布会在 2.0 生成新版本，历史版本保留。</p>
                {baselineUnchanged && <p>当前节点图与导入基线一致：直接发布会把原图作为新版本发布；先在左侧对话修改需求并重新生成，才会产生内容更新。</p>}
                {req.scenario && <p>已命中场景蓝图，重新生成会完整还原经过现场验证的脚本与提示词。</p>}
                {!req.scenario && <p className="bd-warn-text">非场景化流程重新生成时，可能丢失平台原有的自定义提示词/分支；建议先导出 DSL 备份。</p>}
              </div>
            )}
            <div className="bd-work-card">
              <div className="bd-work-card-head"><h4>结构化需求</h4><span className="bd-muted small">{req.steps.length} 步 · {req.inputs.length} 输入 · {req.outputs.length} 输出</span></div>
              {req.steps.length === 0 && <div className="bd-empty-sm">还没有业务步骤：在左侧对话里描述流程，应用修改后重新生成</div>}
              <ol className="bd-req-steps">
                {req.steps.map((s, i) => (
                  <li key={s.id || i}><span className="bd-req-kind">{STEP_KIND_LABEL[s.kind] ?? s.kind}</span><b>{s.title}</b></li>
                ))}
              </ol>
              {req.inputs.length > 0 && <div className="bd-req-line">输入：{req.inputs.map(i => `${i.name}（${i.type}${i.required ? '，必填' : ''}）`).join('、')}</div>}
              {req.outputs.length > 0 && <div className="bd-req-line">输出：{req.outputs.map(o => o.name).join('、')}</div>}
            </div>
            <div className="bd-work-actions">
              <button className="btn btn-primary btn-sm" onClick={doGenerate} disabled={!!action}>生成节点图</button>
              <button className="btn btn-outline btn-sm" onClick={() => setTab('publish')} disabled={!task.dsl}>去审图发布</button>
              <button className="btn btn-outline btn-sm" onClick={props.onOpenWizard}>结构化核对</button>
              <button className="btn btn-outline btn-sm" onClick={() => downloadUrl(`/api/build/tasks/${task.id}/export`)} disabled={!task.dsl}>导出 DSL</button>
            </div>
          </div>
        )}

        {tab === 'publish' && (
          <div className="bd-work-scroll">
            {!task.dsl && (
              <div className="bd-empty">
                <div className="bd-empty-title">尚未生成节点图</div>
                <div>在左侧继续完善需求后点「生成节点图」；生成后可在此查看节点图、校验并发布。</div>
                <button className="btn btn-primary btn-sm" onClick={doGenerate} disabled={!!action}>生成节点图</button>
              </div>
            )}
            {task.dsl && (
              <>
                <div className="bd-work-actions">
                  <button className="btn btn-outline btn-sm" onClick={doGenerate} disabled={!!action}>重新生成</button>
                  <button className="btn btn-outline btn-sm" onClick={doPlan} disabled={!!action}>计划预览</button>
                  {errorCount > 0 && <button className="btn btn-ai btn-sm" onClick={doRepair} disabled={!!action}>自动修复</button>}
                  <span className="bd-spacer" />
                  <button className="btn btn-outline btn-sm" onClick={() => doPublish('draft')} disabled={!!action}>仅存草稿</button>
                  <button className="btn btn-primary btn-sm" onClick={() => doPublish('publish')}
                    disabled={!!action || (!baselineUnchanged && errorCount > 0)}
                    title={!baselineUnchanged && errorCount > 0 ? `存在 ${errorCount} 项阻断性错误` : published ? '发布新版本' : '创建工作流并发布'}>
                    {published ? '发布新版本' : '构建并发布'}
                  </button>
                </div>
                {baselineUnchanged && task.source === 'platform' && <div className="bd-work-note warn">节点图与平台基线一致：直接发布会把原图作为新版本发布。</div>}
                {!baselineUnchanged && errorCount > 0 && <div className="bd-publish-hint">存在 {errorCount} 项阻断性错误：请按校验面板修正或使用自动修复后再发布。</div>}
                <NodeGraph nodes={nodes} edges={edges} selNode={selNode} errNodes={errNodes} onSelect={setSelNode} />
                <ChecksPanel checks={checks} onLocate={id => setSelNode(id)} hasDsl={!!task.dsl} />
                {repairLog && repairLog.fixes.length > 0 && (
                  <details className="bd-repair-log" open={repairLog.after.errorCount > 0}>
                    <summary>自动修复：{repairLog.fixes.length} 项（{repairLog.before.errorCount} → {repairLog.after.errorCount} 阻断错误）</summary>
                    {repairLog.rounds.map(r => (
                      <div key={r.round} className="bd-repair-round">
                        <b>第 {r.round} 轮</b>
                        {r.fixes.map((f, i) => <div key={i} className="bd-repair-fix">{f.action}</div>)}
                      </div>
                    ))}
                  </details>
                )}
                <button className="bd-link" onClick={() => setDslOpen(o => !o)}>{dslOpen ? '收起' : '查看'}当前 DSL（只读，修改请用对话或结构化核对）</button>
                {dslOpen && <pre className="bd-dsl-view">{task.dsl}</pre>}
              </>
            )}
          </div>
        )}

        {tab === 'verify' && (
          <div className="bd-work-scroll">
            <div className="bd-work-card">
              <div className="bd-work-card-head"><h4>验证与交付</h4></div>
              <p className="bd-work-hint">验证会发起真实全流程调试，逐节点跑通；人工节点按需求中的默认选项自动续跑。复杂流程可能需要数分钟。</p>
              <div className="bd-work-actions">
                <button className="btn btn-primary btn-sm" onClick={doVerify} disabled={!!action || !published}>{published ? '开始验证' : '请先发布'}</button>
                <button className="btn btn-outline btn-sm" onClick={doDeliver} disabled={task.status !== 'verified'}>交付</button>
                {verify?.cases?.length ? <span className="bd-muted small">用例 {verify.passedCases ?? 0}/{verify.totalCases ?? verify.cases.length} 通过</span> : null}
              </div>
              {verify && (
                <div className={`bd-verify-sum ${verify.status === 'success' ? 'bd-v-ok' : 'bd-v-err'}`}>
                  {verify.status === 'success' ? '验证通过' : '验证未通过'}
                  {verify.resumeCount > 0 && ` · 自动续跑人工节点 ${verify.resumeCount} 处`}
                  {verify.durationMs != null && ` · ${Math.round(verify.durationMs / 1000)}s`}
                  {verify.workflowRunId && <span className="bd-muted"> · run #{String(verify.workflowRunId).slice(-8)}</span>}
                </div>
              )}
            </div>
            {verify?.cases?.length ? (
              <div className="bd-cases">
                {verify.cases.map(c => (
                  <details key={c.name} className={`bd-case ${c.status === 'success' ? 'ok' : 'err'}`} open={c.status !== 'success'}>
                    <summary>
                      <span className={`bd-case-dot ${c.status}`} />
                      {c.name}
                      <span className="bd-case-meta">{c.status === 'success' ? '通过' : '未通过'}{c.durationMs ? ` · ${Math.round(c.durationMs / 1000)}s` : ''}</span>
                    </summary>
                    <div className="bd-case-inputs">输入：{JSON.stringify(c.inputs)}</div>
                    {c.assertions.map((a, i) => (
                      <div key={i} className={`bd-assert ${a.passed ? 'ok' : 'err'}`}>
                        <span>{a.passed ? '✓' : '✕'}</span>
                        <span className="bd-assert-name">{a.name}</span>
                        <span className="bd-assert-actual">实际：{a.actual ?? '—'}</span>
                      </div>
                    ))}
                    {c.error && <div className="bd-case-err">{c.error}</div>}
                  </details>
                ))}
              </div>
            ) : null}
            <LogPanel logs={props.logs} busy={!!action} title="验证运行日志（SSE 实时）" />
            {verify && Object.keys(verify.outputs ?? {}).length > 0 && (
              <div className="bd-work-card">
                <div className="bd-work-card-head"><h4>关键节点输出</h4></div>
                {Object.entries(verify.outputs).map(([k, v]) => (
                  <div key={k} className="bd-out-row"><span className="bd-mono">{k}</span><span>{String(v).slice(0, 160)}</span></div>
                ))}
              </div>
            )}
            {task.report && (
              <details className="bd-report" open={false}>
                <summary>交付报告</summary>
                <pre>{task.report}</pre>
              </details>
            )}
          </div>
        )}

        {tab === 'versions' && (
          <div className="bd-work-scroll">
            <div className="bd-work-card">
              <div className="bd-work-card-head">
                <h4>平台版本历史</h4>
                <button className="bd-link" onClick={loadVersions} disabled={verBusy}>{verBusy ? '读取中…' : '刷新'}</button>
              </div>
              <p className="bd-work-hint">每次发布都会在智能体 2.0 形成新版本，历史版本只读保留。版本数据来自平台 <span className="bd-mono">/api/workflows/{task.workflowId ? task.workflowId.slice(-8) : '{id}'}/versions</span>。</p>
              {!published && <div className="bd-empty-sm">任务尚未关联 2.0 工作流，发布后这里会显示版本历史。</div>}
              {published && verErr && <div className="bd-error">{verErr}</div>}
              {published && versions && versions.length === 0 && !verErr && !verBusy && <div className="bd-empty-sm">平台暂无版本记录</div>}
              {published && versions && versions.length > 0 && (
                <div className="bd-ver-list">
                  {versions.map(v => (
                    <button key={v.id} className={`bd-ver-row ${verSel?.id === v.id ? 'sel' : ''}`} onClick={() => openVersion(v)}>
                      <span className="bd-ver-no">v{v.versionNumber ?? '—'}</span>
                      <span className="bd-ver-main">
                        <span className="bd-ver-title">
                          <b>{v.publishDescription || v.autoDescription || '（无发布说明）'}</b>
                          {!v.publishDescription && v.autoDescription && <span className="bd-auto-tag" title="平台未填写发布说明，按该版本 DSL 与上一版对比自动生成">自动摘要</span>}
                        </span>
                        <span className="bd-muted small">{v.createdByName || v.createdBy || '—'} · {v.createdAt || '—'}</span>
                      </span>
                      <span className={`bd-status ${v.versionStatus && v.versionStatus !== 'published' ? 'bd-t-draft' : 'bd-t-ok'}`}>{v.versionStatus && v.versionStatus !== 'published' ? v.versionStatus : '已发布'}</span>
                    </button>
                  ))}
                </div>
              )}
              {verSel && (
                <div className="bd-ver-detail">
                  <div className="bd-work-card-head"><h4>v{verSel.versionNumber ?? '—'} 详情</h4><button className="bd-link" onClick={() => setVerSel(null)}>关闭</button></div>
                  <dl className="bd-kv">
                    <dt>发布说明</dt><dd>{verSel.publishDescription || verSel.autoDescription || '—'}{!verSel.publishDescription && verSel.autoDescription && <span className="bd-auto-tag">自动摘要</span>}</dd>
                    <dt>发布人</dt><dd>{verSel.createdByName || verSel.createdBy || '—'}</dd>
                    <dt>发布时间</dt><dd>{verSel.createdAt || '—'}</dd>
                    <dt>节点 / 连线</dt><dd>{verSel.nodeCount ?? '—'} / {verSel.edgeCount ?? '—'}</dd>
                  </dl>
                  <div className="bd-toolbar-tip">该版本 DSL 只读；如需回退，请在左侧描述「以 v{verSel.versionNumber} 为基础继续修改」，应用修改后重新生成并发布为新版本。</div>
                </div>
              )}
              <div className="bd-toolbar-tip">平台工作流名称/描述/可见性的更新接口尚未确认（【待确认】）；发布时仅同步 DSL、目录与标签。</div>
            </div>
          </div>
        )}
      </div>

      {planOpen && plan && (
        <div className="bd-modal-mask" onClick={() => setPlanOpen(false)}>
          <div className="bd-modal bd-plan-modal" onClick={e => e.stopPropagation()}>
            <div className="bd-modal-head"><b>构建计划预览</b><button className="bd-modal-x" onClick={() => setPlanOpen(false)} aria-label="关闭">×</button></div>
            <div className="bd-modal-body">
              <div className="bd-plan-meta">
                <span>入口：<b>{plan.entry}</b></span>
                <span>节点：<b>{plan.ops.length}</b></span>
                <span className="bd-muted">{plan.createdAt}</span>
              </div>
              <table className="bd-table bd-plan-table">
                <thead><tr><th style={{ width: 40 }}>#</th><th style={{ width: 130 }}>节点</th><th style={{ width: 70 }}>op</th><th>输入引用</th><th>输出</th></tr></thead>
                <tbody>
                  {plan.ops.map((o, i) => (
                    <tr key={`${o.nodeId}-${i}`}>
                      <td>{i + 1}</td>
                      <td><b>{o.title}</b><span className="bd-plan-type">{o.type}</span></td>
                      <td><code>{o.op}</code></td>
                      <td className="bd-plan-refs">{o.input.length ? o.input.map(r => `\${${r}}`).join('、') : '—'}</td>
                      <td>{o.output.length ? o.output.join('、') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="bd-plan-actions">
                <button className="btn btn-outline" onClick={() => setPlanOpen(false)}>关闭</button>
                <button className="btn btn-primary" onClick={() => { setPlanOpen(false); doGenerate(); }} disabled={!!action}>确认并生成节点图</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ChatTab(props: {
  taskId: number; toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
  onGoWizard: () => void; onBackToList: () => void;
}) {
  const [task, setTask] = useState<BuildTask | null>(null);
  const [req, setReq] = useState<BuildRequirement | null>(null);
  const [models, setModels] = useState<LlmConfigList | null>(null);
  const [modelId, setModelId] = useState('');
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [graphBusy, setGraphBusy] = useState(false);
  const [graphDiff, setGraphDiff] = useState<{ addedN: string[]; removedN: string[]; addedE: string[]; removedE: string[] } | null>(null);
  const [tags, setTags] = useState<BuildTag[]>([]);
  const { tree, meta: treeMeta, reload: reloadTree } = useFolderSource();
  const [introOpen, setIntroOpen] = useState(false);
  const [logs, setLogs] = useState<Array<{ level: string; message: string; time: string }>>([]);
  const bodyRef = useRef<HTMLDivElement>(null);

  // 发布/验证事件（SSE）：右侧「验证交付」实时显示
  useMigrationEvents(e => {
    if (e.event === 'build' && e.taskId === props.taskId) {
      const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      setLogs(prev => [...prev.slice(-299), { level: e.level ?? 'info', message: e.message ?? '', time }]);
    }
  });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [t, ml, tg, hist] = await Promise.all([
          buildApi<BuildTask>(`/tasks/${props.taskId}`),
          api<LlmConfigList>('/api/llm/configs').catch(() => null),
          buildApi<{ tags: BuildTag[] }>('/tags').then(d => (Array.isArray(d.tags) ? d.tags : [])).catch(() => []),
          buildApi<BuildChatMessage[]>(`/tasks/${props.taskId}/chat`).catch(() => []),
        ]);
        if (!alive) return;
        const r = t.requirement ?? EMPTY_REQ();
        setTask(t);
        setReq(r);
        setModels(ml);
        setTags(tg);
        setModelId(r.model ?? ml?.defaultId ?? '');
        // AI 对话模式：必录项未填（无编号）时先确认基本信息，再开始对话
        setIntroOpen(t.source === 'chat' && !(t.code || '').trim());
        const intro: ChatLine = {
          role: 'assistant',
          content:
            `当前任务「${t.name}」${t.source === 'platform' ? '（以平台既有工作流为迭代基线）' : ''}。直接描述要构建或修改的内容，例如：\n` +
            `• 「做一个文书审查助手，上传文书后逐项检查」\n` +
            `• 「删除第 2 步」「把第 1 步改成人工确认」\n\n` +
            `变更先点「应用修改」写入需求，再点「重新生成节点图」；右侧同步显示节点图、校验与发布结果。意图不明确时我会追问。`,
          suggestions: ['帮我做一个文书审查助手', '用模板格式描述需求', '添加步骤：调用案件接口', '输出：审查报告'],
        };
        // 刷新恢复：优先使用服务端持久化的对话历史（M0）
        setLines(hist.length
          ? [
              intro,
              ...hist.map(m => ({
                role: m.role, content: m.content,
                patch: m.patch ?? undefined,
                clarifications: m.clarifications ?? [],
                engine: m.engine,
                usedModel: m.usedModel ? { id: '', name: m.usedModel } : null,
              } as ChatLine)),
            ]
          : [intro]);
      } catch (e: any) {
        if (alive) props.toast(e?.message ?? '加载失败', 'err');
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.taskId]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [lines, busy]);

  const send = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || busy || !req) return;
    const nextLines: ChatLine[] = [...lines, { role: 'user', content }];
    setLines(nextLines);
    setInput('');
    setBusy(true);
    try {
      const r = await buildApi<BuildChatResult>('/chat', {
        method: 'POST',
        body: { taskId: props.taskId, messages: nextLines.map(l => ({ role: l.role, content: l.content })), requirement: req, modelId },
      });
      setLines([...nextLines, {
        role: 'assistant', content: r.reply, patch: r.patch, suggestions: r.suggestions,
        usedModel: r.usedModel, clarifications: r.clarifications ?? [], engine: r.engine === 'llm' ? 'llm' : 'rules',
        modelError: r.modelError ?? null,
      }]);
      if (r.usedModel?.id) setModelId(r.usedModel.id);
    } catch (e: any) {
      setLines([...nextLines, { role: 'assistant', content: `抱歉，处理失败：${e?.message ?? String(e)}` }]);
    } finally {
      setBusy(false);
    }
  };

  /** 图补丁：用「片段组合」生成节点图（与「重新生成节点图」的线性编译互补） */
  const graphPatch = async () => {
    if (busy || graphBusy) return;
    const tail = input.trim();
    const lastUser = [...lines].reverse().find(l => l.role === 'user')?.content ?? '';
    const text = tail || lastUser;
    if (!text) { props.toast('请先在对话里描述需求（或直接在输入框输入）', 'warn'); return; }
    setGraphBusy(true);
    const before = { nodes: (task?.ir?.nodes ?? []).map((n: any) => n.id), edges: (task?.ir?.edges ?? []).map((e: any) => `${e.source}->${e.target}`) };
    try {
      const msgs = [
        ...lines.map(l => ({ role: l.role, content: l.content })),
        ...(tail ? [{ role: 'user' as const, content: tail }] : []),
      ];
      const r = await buildApi<any>(`/tasks/${props.taskId}/graph-patch`, {
        method: 'POST',
        body: { messages: msgs, modelId },
      });
      if (r.task) { setTask(r.task); setReq(r.task.requirement ?? EMPTY_REQ()); }
      const nodeN = r.graph?.nodes?.length ?? 0;
      const edgeN = r.graph?.edges?.length ?? 0;
      // 图差异（P1-6）：对比补丁前后的节点/连线集合
      {
        const afterNodes = (r.graph?.nodes ?? []).map((n: any) => n.id);
        const afterEdges = (r.graph?.edges ?? []).map((e: any) => `${e.source}->${e.target}`);
        const addedN = afterNodes.filter((id: string) => !before.nodes.includes(id));
        const removedN = before.nodes.filter((id: string) => !afterNodes.includes(id));
        const addedE = afterEdges.filter((k: string) => !before.edges.includes(k));
        const removedE = before.edges.filter((k: string) => !afterEdges.includes(k));
        setGraphDiff({ addedN, removedN, addedE, removedE });
      }
      const errs = (r.checks ?? []).filter((c: any) => c.level === 'error');
      const warns = (r.checks ?? []).filter((c: any) => c.level === 'warn');
      const out = [
        `已按图补丁生成节点图：**${nodeN} 节点 / ${edgeN} 连线**。`,
        r.patchSummary ? `动作：${r.patchSummary}` : '',
        `校验：${errs.length} 个阻断错误、${warns.length} 个提醒。`,
        errs.length ? `阻断项：${errs.map((c: any) => c.title).join('；')}` : '',
        (r.applyErrors ?? []).length ? `应用告警：${r.applyErrors.map((e: any) => e.message).join('；')}` : '',
      ].filter(Boolean).join('\n');
      setLines(prev => [...prev, { role: 'assistant', content: out, suggestions: [] } as ChatLine]);
      setInput('');
      props.toast(errs.length ? '已生成，但有阻断错误，请查看右侧校验' : '已按图补丁生成节点图', errs.length ? 'warn' : 'ok');
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setLines(prev => [...prev, { role: 'assistant', content: `图补丁生成失败：${msg}`, suggestions: [] } as ChatLine]);
      props.toast('图补丁生成失败', 'err');
    } finally {
      setGraphBusy(false);
    }
  };

  const applyPatch = async (i: number) => {
    const line = lines[i];
    if (!line?.patch || !req) return;
    const merged: BuildRequirement = { ...req, ...line.patch };
    if (line.patch.appType) merged.category = line.patch.appType === 'chatbot' ? 2 : line.patch.appType === 'workflow' ? 1 : 3;
    // 模板「标签：…」按名称匹配 2.0 标签 id（未匹配的标签忽略并在回复中提示）
    if (line.patch.tagNames?.length) {
      const hit = line.patch.tagNames.map(n => tags.find(x => x.name === n)?.id).filter(Boolean) as string[];
      merged.tags = [...new Set([...(merged.tags ?? []), ...hit])];
      const miss = line.patch.tagNames.filter(n => !tags.some(x => x.name === n));
      if (miss.length) props.toast(`标签「${miss.join('、')}」在 2.0 中不存在，未写入；可在必录项里新建`, 'warn');
    }
    try {
      const t = await buildApi<BuildTask>(`/tasks/${props.taskId}`, { method: 'PUT', body: { requirement: merged, tags: merged.tags, chatEdited: true } });
      setTask(t);
      setReq(t.requirement ?? EMPTY_REQ());
      setLines(prev => prev.map((l, j) => (j === i ? { ...l, applied: true } : l)));
      props.toast('修改已应用到需求（「定义需求」表单已同步）', 'ok');
    } catch (e: any) {
      props.toast(e?.message ?? '应用失败', 'err');
    }
  };

  const regenerate = async () => {
    if (task?.source === 'platform' && !req?.scenario
      && !confirm('该任务来自平台既有工作流。重新生成会按当前结构化需求重建节点图，非场景化流程可能丢失原有自定义提示词与分支。\n建议先导出 DSL 备份。确认继续？')) return;
    setRegenerating(true);
    try {
      const g = await buildApi<BuildGenerateResult>(`/tasks/${props.taskId}/generate`, { method: 'POST' });
      setTask(g.task);
      props.toast(`节点图已生成：${g.ir.nodes.length} 个节点 · 错误 ${g.errorCount} · 提醒 ${g.warnCount}`, g.errorCount ? 'warn' : 'ok');
    } catch (e: any) {
      props.toast(e?.message ?? '生成失败', 'err');
    } finally {
      setRegenerating(false);
    }
  };

  const resetChat = async () => {
    try { await buildApi(`/tasks/${props.taskId}/chat`, { method: 'DELETE' }); } catch { /* 本地重置仍继续 */ }
    setLines([{
      role: 'assistant',
      content: '对话已重置（服务端历史已清空）。需求内容保持不变；继续描述你想构建或修改的内容即可。',
      suggestions: ['帮我做一个文书审查助手', '用模板格式描述需求', '添加步骤：调用案件接口'],
    }]);
  };

  // 结构化模板：一键填入输入框（修改后发送，服务端会解析模式/名称/编号/类型/描述等字段）
  const fillTemplate = () => {
    setInput(CHAT_TEMPLATE);
    props.toast('模板已填入输入框：按需修改后直接发送，我会一次解析并填入需求表单', 'ok');
  };

  if (!task || !req) return <div className="bd-loading"><Spinner /> 加载任务…</div>;

  const lastSuggestions = [...lines].reverse().find(l => l.role === 'assistant' && l.suggestions?.length)?.suggestions ?? [];

  return (
    <div className="bd-chat-wrap">
      <div className="bd-chat-head">
        <div className="bd-chat-head-left">
          <b>{task.name}</b>
          <span className={`bd-status ${task.status === 'failed' ? 'bd-t-err' : ['published', 'verified', 'delivered'].includes(task.status) ? 'bd-t-ok' : 'bd-t-drafted'}`}>
            {BUILD_STATUS_LABEL[task.status] ?? task.status}
          </span>
          {task.versionNumber != null && <span className="bd-version">v{task.versionNumber}</span>}
          {task.source === 'platform' && <span className="bd-source bd-source-platform">平台迭代</span>}
          <span className="bd-toolbar-tip">多轮对话修改需求 → 应用修改 → 重新生成 → 发布新版本</span>
        </div>
        <div className="bd-wizard-right">
          <button className="bd-link" onClick={() => setIntroOpen(true)}>编辑基本信息</button>
          <button className="bd-link" onClick={resetChat}>重置对话</button>
          <button className="bd-link" onClick={props.onGoWizard}>结构化核对</button>
          <button className="bd-link" onClick={props.onBackToList}>← 返回任务列表</button>
        </div>
      </div>

      <div className="bd-workbench">
        <section className="bd-chat-col">
          <div className="bd-chat-col-head">
            <div>
              <b>AgentFlow 构建助手</b>
              <span className="muted small"> 多轮对话 · 修改即迭代</span>
            </div>
            <span className="muted small">
              {models && models.rows.length === 0 ? '未配置模型：规则引擎仍可构建' : models ? '模型在输入框下方选择' : '模型列表暂不可用'}
            </span>
          </div>
          <details className="bd-chat-help">
            <summary>构建说明与帮助</summary>
            <ul>
              <li>直接描述要构建或修改的工作流；我会解析成结构化需求，逐条列出变更。</li>
              <li>每条变更先点「应用修改」，再点「重新生成节点图」，右侧同步更新。</li>
              <li>分条列出要求（法律依据/输入场景/输出小结/文件渲染），流程单独描述更准确。</li>
              <li>需要人工把关的环节，说「把第 X 步改成人工确认」。</li>
              <li>已发布的工作流再次发布会形成平台新版本，历史版本保留。</li>
            </ul>
          </details>
          <div className="bd-chat-messages" ref={bodyRef}>
            {lines.map((l, i) => (
              <div key={i} className={`chat-msg ${l.role}`}>
                <div className="chat-bubble">{l.content}</div>
                {l.role === 'assistant' && ((l.clarifications?.length ?? 0) > 0 || l.patch || l.usedModel || l.engine) && (
                  <div className="chat-msg-meta">
                    {l.engine && <span className={`chat-engine ${l.engine}`}>{l.engine === 'llm' ? '大模型抽取' : '规则引擎'}</span>}
                    {l.usedModel && <span>模型：{l.usedModel.name}</span>}
                    {l.engine === 'rules' && l.modelError && <span className="chat-model-err" title={l.modelError}>模型调用失败，已回退规则引擎</span>}
                  </div>
                )}
                {l.role === 'assistant' && (l.clarifications?.length ?? 0) > 0 && (
                  <div className="chat-clarify">
                    <div className="chat-clarify-head">需要你补充确认</div>
                    {l.clarifications!.map(c => (
                      <button key={c.id} className="chat-clarify-q" onClick={() => setInput(`关于「${c.question}」：`)} title="点击填入输入框作答">
                        {c.question}
                      </button>
                    ))}
                  </div>
                )}
                {l.role === 'assistant' && l.patch && (() => {
                  const rows = patchSummary(l.patch, req);
                  return (
                    <details className="chat-patch" open={!l.applied}>
                      <summary>{l.applied ? '✓ 已应用 · 查看字段变更' : `需求变更 ${rows.length} 项（点「应用修改」写入表单）`}</summary>
                      <div className="chat-patch-diff">
                        {rows.map(r => (
                          <div key={r.key} className="chat-patch-row">
                            <span className="chat-patch-key">{r.label}</span>
                            <span className="chat-patch-val">{r.value}</span>
                          </div>
                        ))}
                        {rows.length === 0 && <div className="bd-empty-sm">本次修改仅包含模型/内部字段</div>}
                      </div>
                      <div className="chat-patch-actions">
                        {l.applied
                          ? <span className="tag tag-ok">已应用到需求表单</span>
                          : <button className="btn btn-sm" onClick={() => applyPatch(i)}>应用此修改</button>}
                        <button className="btn btn-outline btn-sm" onClick={regenerate} disabled={regenerating}>
                          {regenerating ? '生成中…' : '重新生成节点图'}
                        </button>
                      </div>
                    </details>
                  );
                })()}
              </div>
            ))}
            {busy && (
              <div className="chat-msg assistant">
                <div className="chat-bubble"><Spinner /> 正在思考…</div>
              </div>
            )}
          </div>
          {lastSuggestions.length > 0 && !busy && (
            <div className="chat-suggest">
              {lastSuggestions.map(sg => (
                <button key={sg} className="chip" onClick={() => { if (sg === '用模板格式描述需求') fillTemplate(); else send(sg); }}>{sg}</button>
              ))}
            </div>
          )}
          <div className="chat-foot">
            <textarea
              rows={4}
              value={input}
              placeholder={'描述想构建或修改的内容，支持多行输入（Enter 发送，Shift+Enter 换行）…\n例：「帮我做一个文书审查助手：用户上传文书文件，按审查规则逐项检查，输出问题清单与审查结论；需要人工确认审查范围。」'}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              disabled={busy}
            />
            <div className="chat-toolbar">
              <div className="chat-toolbar-left">
                <button type="button" className="chat-tool" onClick={fillTemplate} title="把结构化模板（模式/名称/编号/类型/描述 + 要求）填入输入框，修改后发送">模板</button>
                <button type="button" className="chat-tool" onClick={regenerate} disabled={regenerating || busy}
                  title="按当前需求重新生成节点图（右侧审图同步更新）">
                  {regenerating ? '生成中…' : '重新生成节点图'}
                </button>
                <button type="button" className="chat-tool" onClick={graphPatch} disabled={graphBusy || busy}
                  title="按对话生成「图补丁」：由片段库组合节点（支持分支/循环），而不是按需求线性编译">
                  {graphBusy ? '图中…' : '按图补丁生成'}
                </button>
              </div>
              {graphDiff && (
                <div className="chat-diff" title="最近一次图补丁的变更">
                  <span className="chat-diff-t">图差异</span>
                  <span className="ok">+{graphDiff.addedN.length} 节点</span>
                  <span className="bad">-{graphDiff.removedN.length} 节点</span>
                  <span className="ok">+{graphDiff.addedE.length} 边</span>
                  <span className="bad">-{graphDiff.removedE.length} 边</span>
                  <button type="button" onClick={() => setGraphDiff(null)} title="清除">✕</button>
                </div>
              )}
              <div className="chat-toolbar-right">
                <ModelPicker
                  models={models}
                  value={modelId}
                  defaultId={models?.defaultId ?? ''}
                  onChange={setModelId}
                />
                <button className="chat-send" onClick={() => send()} disabled={busy || !input.trim()} title="发送" aria-label="发送">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 19V6M6.5 11.5 12 6l5.5 5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              </div>
            </div>
          </div>
        </section>

        <WorkPanel
          task={task}
          req={req}
          tags={tags}
          logs={logs}
          onTask={t => { setTask(t); setReq(t.requirement ?? EMPTY_REQ()); }}
          onEditInfo={() => setIntroOpen(true)}
          onOpenWizard={props.onGoWizard}
          toast={props.toast}
        />
      </div>

      {introOpen && (
        <div className="bd-modal-mask" onClick={() => setIntroOpen(false)}>
          <div className="bd-modal bd-intro-modal" onClick={e => e.stopPropagation()}>
            <ChatIntroForm
              task={task}
              tree={tree}
              treeMeta={treeMeta}
              onRefreshTree={reloadTree}
              tags={tags}
              onTags={setTags}
              onSaved={t => { setTask(t); setReq(t.requirement ?? EMPTY_REQ()); setIntroOpen(false); props.toast('基本信息已保存', 'ok'); }}
              onCancel={() => setIntroOpen(false)}
              toast={props.toast} />
          </div>
        </div>
      )}
    </div>
  );
}

// ============ 三步向导 ============
type WizardStep = 1 | 2 | 3;

function Wizard(props: { taskId: number; templates: BuildTemplates | null; toast: (m: string, k?: 'ok' | 'err' | 'warn') => void; onBackToList: () => void; onGoChat: () => void }) {
  const [task, setTask] = useState<BuildTask | null>(null);
  const [step, setStep] = useState<WizardStep>(1);
  const [gen, setGen] = useState<BuildGenerateResult | null>(null);
  const [req, setReq] = useState<BuildRequirement | null>(null);
  const [dslText, setDslText] = useState<string>('');
  const [dslOpen, setDslOpen] = useState(false);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<Array<{ level: string; message: string; time: string }>>([]);
  const [verifyResult, setVerifyResult] = useState<BuildTask['verify']>(null);
  const [plan, setPlan] = useState<BuildPlan | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [repairLog, setRepairLog] = useState<BuildRepairResult | null>(null);
  const [docTpls, setDocTpls] = useState<BuildDocTemplate[]>([]);
  const [tplId, setTplId] = useState('');
  const [tplNewOpen, setTplNewOpen] = useState(false);
  const [tplNew, setTplNew] = useState({ name: '', platformTemplateId: '', placeholders: '' });
  const logBox = useRef<Array<{ level: string; message: string; time: string }>>([]);
  logBox.current = logs;

  const load = async () => {
    try {
      const [t, tpls] = await Promise.all([
        buildApi<BuildTask>(`/tasks/${props.taskId}`),
        buildApi<BuildDocTemplate[]>('/doc-templates').catch(() => []),
      ]);
      setTask(t);
      setReq(t.requirement ?? EMPTY_REQ());
      setVerifyResult(t.verify);
      setPlan(t.plan ?? null);
      setDocTpls(Array.isArray(tpls) ? tpls : []);
      if (t.status === 'published' || t.status === 'verified' || t.status === 'delivered') setStep(3);
      else if (t.dsl) setStep(2);
      else setStep(1);
    } catch (e: any) { props.toast(e?.message ?? '加载任务失败', 'err'); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [props.taskId]);

  // SSE：订阅本任务的构建事件（发布/验证日志）
  useMigrationEvents(e => {
    if (e.event === 'build' && e.taskId === props.taskId) {
      const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      setLogs(prev => [...prev.slice(-199), { level: e.level ?? 'info', message: e.message ?? '', time }]);
      if (e.status === 'published' || e.status === 'verified') load();
    }
  });

  const saveReq = async (next: Partial<BuildRequirement>, opts?: { generate?: boolean; nl?: string }): Promise<BuildRequirement | null> => {
    if (!req) return null;
    setBusy(opts?.generate ? '生成节点图…' : '保存需求…');
    try {
      const body: any = { requirement: { ...req, ...next } };
      if (opts?.nl) body.nl = opts.nl;
      const t = await buildApi<BuildTask>(`/tasks/${props.taskId}`, { method: 'PUT', body });
      setTask(t);
      setReq(t.requirement ?? EMPTY_REQ());
      if (opts?.generate) {
        const g = await buildApi<BuildGenerateResult>(`/tasks/${props.taskId}/generate`, { method: 'POST' });
        setGen(g);
        setTask(g.task);
        setDslText(JSON.stringify(g.dsl, null, 2));
        props.toast(`节点图已生成：${g.ir.nodes.length} 个节点 · 错误 ${g.errorCount} · 提醒 ${g.warnCount}`, g.errorCount ? 'warn' : 'ok');
        setStep(2);
      } else {
        props.toast('需求已保存', 'ok');
      }
      return t.requirement;
    } catch (e: any) { props.toast(e?.message ?? '保存失败', 'err'); return null; }
    finally { setBusy(null); }
  };

  const doGenerate = async () => {
    setBusy('生成节点图…');
    try {
      const g = await buildApi<BuildGenerateResult>(`/tasks/${props.taskId}/generate`, { method: 'POST' });
      setGen(g); setTask(g.task);
      setDslText(JSON.stringify(g.dsl, null, 2));
      props.toast(`节点图已重新生成：错误 ${g.errorCount} · 提醒 ${g.warnCount}`, g.errorCount ? 'warn' : 'ok');
    } catch (e: any) { props.toast(e?.message ?? '生成失败', 'err'); }
    finally { setBusy(null); }
  };

  const doPlan = async () => {
    setBusy('生成构建计划…');
    try {
      const r = await buildApi<{ plan: BuildPlan; checks: BuildCheck[]; errorCount: number; warnCount: number }>(`/tasks/${props.taskId}/plan`, { method: 'POST' });
      setPlan(r.plan);
      setPlanOpen(true);
      props.toast(`计划已生成：${r.plan.ops.length} 个节点 · ${r.errorCount} 阻断 · ${r.warnCount} 提醒`, r.errorCount ? 'warn' : 'ok');
    } catch (e: any) { props.toast(e?.message ?? '计划生成失败', 'err'); }
    finally { setBusy(null); }
  };

  const doRepair = async () => {
    setRepairing(true);
    try {
      const r = await buildApi<BuildRepairResult>(`/tasks/${props.taskId}/repair`, { method: 'POST', body: { apply: true } });
      setRepairLog(r);
      if (r.task) {
        setTask(r.task);
        setReq(r.task.requirement ?? req);
        setPlan(r.task.plan ?? null);
        setGen({
          ir: { nodes: r.dsl.nodes, edges: r.dsl.edges }, dsl: r.dsl as any,
          checks: r.remaining, errorCount: r.after.errorCount, warnCount: r.after.warnCount, task: r.task,
        });
        setDslText(JSON.stringify(r.dsl, null, 2));
      }
      props.toast(
        r.fixes.length ? `自动修复 ${r.fixes.length} 项：阻断错误 ${r.before.errorCount} → ${r.after.errorCount}` : '没有可自动修复的机械性问题，请按校验建议人工处理',
        r.fixes.length ? (r.after.errorCount ? 'warn' : 'ok') : 'warn',
      );
    } catch (e: any) { props.toast(e?.message ?? '自动修复失败', 'err'); }
    finally { setRepairing(false); }
  };

  const createTpl = async () => {
    if (!tplNew.name.trim()) { props.toast('请填写模板名称', 'warn'); return; }
    try {
      const tpl = await buildApi<BuildDocTemplate>('/doc-templates', {
        method: 'POST', body: { name: tplNew.name.trim(), platformTemplateId: tplNew.platformTemplateId.trim(), placeholders: tplNew.placeholders },
      });
      setDocTpls(prev => [tpl, ...prev.filter(t => t.id !== tpl.id)]);
      setTplId(tpl.id);
      setTplNewOpen(false);
      setTplNew({ name: '', platformTemplateId: '', placeholders: '' });
      props.toast('文书模板已登记（仅本地，平台解析接口待确认）', 'ok');
    } catch (e: any) { props.toast(e?.message ?? '登记失败', 'err'); }
  };

  const bindTemplate = async () => {
    const tpl = docTpls.find(t => t.id === tplId);
    if (!tpl) { props.toast('请先选择模板', 'warn'); return; }
    let dsl: any;
    try { dsl = JSON.parse(dslText || task?.dsl || ''); } catch { props.toast('当前 DSL 无法解析，请先生成节点图', 'err'); return; }
    const renders = (dsl.nodes ?? []).filter((n: any) => n.type === 'doc_render');
    if (!renders.length) { props.toast('当前节点图没有文书渲染节点：请在输出物中声明文件/文书后重新生成', 'warn'); return; }
    setBusy('绑定文书模板…');
    try {
      for (const n of renders) {
        const map: Record<string, string> = { ...(n.data?.fieldMappings ?? {}) };
        for (const ph of tpl.placeholders) if (!(ph in map)) map[ph] = '';
        n.data = { ...(n.data ?? {}), templateId: tpl.platformTemplateId || tpl.id, templatePlaceholders: tpl.placeholders, fieldMappings: map };
      }
      const g = await buildApi<BuildGenerateResult>(`/tasks/${props.taskId}/generate`, { method: 'POST', body: { dsl } });
      setGen(g); setTask(g.task); setDslText(JSON.stringify(g.dsl, null, 2));
      props.toast(`已绑定模板「${tpl.name}」（${tpl.placeholders.length} 个占位符；映射值可在高级 DSL 中调整）`, 'ok');
    } catch (e: any) { props.toast(e?.message ?? '绑定失败', 'err'); }
    finally { setBusy(null); }
  };

  const doPublish = async (mode: 'draft' | 'publish') => {
    if (mode === 'publish' && gen && gen.errorCount > 0) {
      props.toast(`存在 ${gen.errorCount} 项阻断性错误，不能发布。请按校验面板修正后重新生成`, 'err');
      return;
    }
    setBusy(mode === 'draft' ? '保存草稿中…' : '发布中…');
    setLogs([]);
    try {
      const t = await buildApi<BuildTask>(`/tasks/${props.taskId}/publish`, { method: 'POST', body: { mode } });
      setTask(t);
      props.toast(mode === 'draft' ? '已保存到 2.0 草稿' : '已发布到 2.0', 'ok');
      if (mode === 'publish') setStep(3);
      else load();
    } catch (e: any) {
      props.toast(e?.message ?? '发布失败', 'err');
      load();
    } finally { setBusy(null); }
  };

  const doVerify = async () => {
    setBusy('验证中（全流程调试）…');
    setLogs([]);
    try {
      const r = await buildApi<{ verify: BuildTask['verify']; report: string; task: BuildTask }>(`/tasks/${props.taskId}/verify`, { method: 'POST' });
      setTask(r.task);
      setVerifyResult(r.verify);
      props.toast(r.verify?.status === 'success' ? '验证通过：全流程跑通' : '验证未通过：请查看日志定位', r.verify?.status === 'success' ? 'ok' : 'err');
    } catch (e: any) { props.toast(e?.message ?? '验证失败', 'err'); }
    finally { setBusy(null); }
  };

  const doDeliver = async () => {
    try {
      const t = await buildApi<BuildTask>(`/tasks/${props.taskId}/deliver`, { method: 'POST' });
      setTask(t);
      props.toast('已交付', 'ok');
    } catch (e: any) { props.toast(e?.message ?? '交付失败', 'err'); }
  };

  const saveDslEdit = async () => {
    setBusy('保存 DSL 并重新校验…');
    try {
      const parsed = JSON.parse(dslText);
      const g = await buildApi<BuildGenerateResult>(`/tasks/${props.taskId}/generate`, { method: 'POST', body: { dsl: parsed } });
      setGen(g);
      setTask(g.task);
      setDslText(JSON.stringify(g.dsl, null, 2));
      props.toast(`DSL 已保存并重新校验：错误 ${g.errorCount} · 提醒 ${g.warnCount}`, g.errorCount ? 'warn' : 'ok');
    } catch (e: any) { props.toast(`DSL 无效：${e?.message ?? 'JSON 解析失败'}`, 'err'); }
    finally { setBusy(null); }
  };

  if (!task || !req) return <div className="bd-loading"><Spinner /> 加载任务…</div>;

  const errNodes = new Set((gen?.checks ?? task.checks ?? []).filter(c => c.level === 'error' && c.nodeId).map(c => c.nodeId!));
  const nodes = gen?.ir?.nodes ?? task.ir?.nodes ?? [];
  const edges = gen?.ir?.edges ?? task.ir?.edges ?? [];
  const checks = gen?.checks ?? task.checks ?? [];
  const errCount = checks.filter(c => c.level === 'error').length;

  return (
    <div className="bd-wizard">
      <div className="bd-stepper">
        {([1, 2, 3] as WizardStep[]).map((s, i) => (
          <React.Fragment key={s}>
            <button className={`bd-step ${step === s ? 'active' : ''} ${(s < step) ? 'done' : ''}`}
              onClick={() => { if (s <= step) { setStep(s); } }}>
              <span className="bd-step-no">{s < step ? '✓' : s}</span>
              <span className="bd-step-name">{['定义需求', '审图发布', '验证交付'][i]}</span>
            </button>
            {i < 2 && <span className="bd-step-line" />}
          </React.Fragment>
        ))}
        <div className="bd-wizard-right">
          <span className={`bd-status ${task.status === 'failed' ? 'bd-t-err' : task.status === 'published' || task.status === 'verified' || task.status === 'delivered' ? 'bd-t-ok' : 'bd-t-drafted'}`}>
            {BUILD_STATUS_LABEL[task.status] ?? task.status}
          </span>
          <button className="bd-link" title="用多轮对话构建/修改需求（模型来自系统配置的模型节点）" onClick={props.onGoChat}>AI 对话构建</button>
          <button className="bd-link" onClick={props.onBackToList}>← 返回任务列表</button>
        </div>
      </div>
      {/* 流水线轨迹（M5）：需求 → 计划 → 校验 → 发布 → 验证 → 交付 */}
      <div className="bd-pipe" aria-label="构建流水线进度">
        {[
          { key: '需求', done: !!(req.name && req.steps.length) },
          { key: '计划', done: !!(plan ?? task.plan) },
          { key: '校验', done: !!task.dsl && errCount === 0 },
          { key: '发布', done: !!task.workflowId },
          { key: '验证', done: verifyResult?.status === 'success' },
          { key: '交付', done: task.status === 'delivered' },
        ].map((p, i, arr) => (
          <React.Fragment key={p.key}>
            <span className={`bd-pipe-node ${p.done ? 'done' : ''}`}><i>{p.done ? '✓' : i + 1}</i>{p.key}</span>
            {i < arr.length - 1 && <span className={`bd-pipe-line ${p.done ? 'done' : ''}`} />}
          </React.Fragment>
        ))}
        {repairLog?.fixes.length ? <span className="bd-pipe-extra">自动修复 {repairLog.fixes.length} 项 · {task.attempts ?? 0} 轮</span> : null}
      </div>
      {busy && <div className="bd-busybar"><Spinner /> {busy}</div>}

      {step === 1 && <Step1 req={req} setReq={setReq} templates={props.templates} onSave={saveReq} toast={props.toast} />}

      {step === 2 && (
        <div className="bd-step2">
          <div className="bd-step2-left">
            <NodeGraph nodes={nodes} edges={edges} selNode={selNode} errNodes={errNodes} onSelect={setSelNode} />
            <button className="bd-link" onClick={() => setDslOpen(o => !o)}>{dslOpen ? '收起' : '展开'}高级：直接编辑 DSL（JSON）</button>
            {dslOpen && (
              <div className="bd-dsl-editor">
                <textarea value={dslText} onChange={e => setDslText(e.target.value)} spellCheck={false} rows={16} />
                <div className="bd-dsl-actions">
                  <span className="bd-toolbar-tip">编辑后保存；再次「重新生成」会以需求为准覆盖 DSL</span>
                  <button className="btn btn-outline btn-sm" onClick={saveDslEdit}>保存 DSL</button>
                </div>
              </div>
            )}
          </div>
          <div className="bd-step2-right">
            <div className="bd-plan-bar">
              <button className="btn btn-outline btn-sm" onClick={doPlan} disabled={!!busy}>计划预览</button>
              <span className="bd-toolbar-tip">{plan ? `最近计划：${plan.ops.length} 个 op · ${plan.createdAt}` : '先看计划（op 序列）再确认生成'}</span>
            </div>
            <ChecksPanel checks={checks} onLocate={id => setSelNode(id)} hasDsl={!!task.dsl} />
            {errCount > 0 && (
              <div className="bd-repair-bar">
                <button className="btn btn-ai btn-sm" onClick={doRepair} disabled={!!busy || repairing}>
                  {repairing ? <><span className="spinner spinner-dark" />修复中…</> : '自动修复机械性问题'}
                </button>
                <span className="bd-toolbar-tip">仅修复句柄/选项/end 误用/编码等确定性问题（≤3 轮），语义问题仍需人工</span>
              </div>
            )}
            {repairLog && repairLog.fixes.length > 0 && (
              <details className="bd-repair-log" open={repairLog.after.errorCount > 0}>
                <summary>自动修复：{repairLog.fixes.length} 项（{repairLog.before.errorCount} → {repairLog.after.errorCount} 阻断错误）</summary>
                {repairLog.rounds.map(r => (
                  <div key={r.round} className="bd-repair-round">
                    <b>第 {r.round} 轮</b>
                    {r.fixes.map((f, i) => <div key={i} className="bd-repair-fix">{f.action}</div>)}
                  </div>
                ))}
                {repairLog.after.errorCount > 0 && <div className="bd-repair-rest">仍有 {repairLog.after.errorCount} 项需人工处理：{repairLog.remaining.filter(c => c.level === 'error').map(c => c.title).join('；')}</div>}
              </details>
            )}
            <div className="bd-publish-bar">
              <button className="btn btn-outline" onClick={doGenerate} disabled={!!busy}>重新生成</button>
              <button className="btn btn-outline" onClick={() => setStep(1)}>← 修改需求</button>
              <button className="btn btn-outline" onClick={() => doPublish('draft')} disabled={!!busy}>仅存草稿</button>
              <button className="btn btn-primary" onClick={() => doPublish('publish')} disabled={!!busy || errCount > 0}
                title={errCount > 0 ? `存在 ${errCount} 项阻断性错误，不能发布` : '创建（或更新）2.0 工作流并发布'}>
                构建并发布
              </button>
            </div>
            {errCount > 0 && <div className="bd-publish-hint">存在 {errCount} 项阻断性错误：请先修正需求或 DSL，重新生成后再发布（阻断错误不可跳过）。</div>}
            <div className="bd-doc-tpl">
              <div className="bd-doc-tpl-head">
                <b>文书模板绑定（本地登记）</b>
                <button className="bd-link" onClick={() => setTplNewOpen(o => !o)}>{tplNewOpen ? '收起' : '+ 新增模板'}</button>
              </div>
              <div className="bd-doc-tpl-row">
                <select value={tplId} onChange={e => setTplId(e.target.value)}>
                  <option value="">— 选择已登记模板 —</option>
                  {docTpls.map(t => <option key={t.id} value={t.id}>{t.name}{t.placeholders.length ? `（${t.placeholders.length} 占位符）` : ''}</option>)}
                </select>
                <button className="btn btn-outline btn-sm" onClick={bindTemplate} disabled={!tplId || !!busy}>绑定到文书渲染节点</button>
              </div>
              <div className="bd-toolbar-tip">平台模板解析/确认接口【待确认】：当前按本地登记的占位符生成字段映射，绑定后可在高级 DSL 中填写映射值。</div>
              {tplNewOpen && (
                <div className="bd-doc-tpl-new">
                  <input value={tplNew.name} onChange={e => setTplNew({ ...tplNew, name: e.target.value })} placeholder="模板名称" />
                  <input value={tplNew.platformTemplateId} onChange={e => setTplNew({ ...tplNew, platformTemplateId: e.target.value })} placeholder="2.0 模板 ID（可选）" />
                  <textarea rows={2} value={tplNew.placeholders} onChange={e => setTplNew({ ...tplNew, placeholders: e.target.value })} placeholder="占位符（换行/逗号分隔），如：caseNo、partyName" />
                  <button className="btn btn-sm" onClick={createTpl}>登记</button>
                </div>
              )}
            </div>
            {logs.length > 0 && <LogPanel logs={logs} busy={!!busy} title="发布过程日志" />}
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="bd-step3">
          <div className="bd-step3-info">
            <div className="bd-step3-card">
              <h3>已发布信息</h3>
              <dl>
                <dt>应用名称</dt><dd>{task.name}</dd>
                <dt>工作流编码</dt><dd className="bd-mono">{task.code || '—'}</dd>
                <dt>2.0 工作流 ID</dt><dd className="bd-mono">{task.workflowId ?? '—'}</dd>
                <dt>当前版本</dt><dd>{task.versionNumber != null ? `v${task.versionNumber}` : '草稿（未发布）'}</dd>
              </dl>
              <div className="bd-step3-actions">
                <button className="btn btn-outline" onClick={() => setStep(2)}>← 回到审图</button>
                <button className="btn btn-outline" onClick={() => downloadUrl(`/api/build/tasks/${task.id}/export`)}>导出 DSL 文件</button>
                <button className="btn btn-outline" onClick={() => copyText(JSON.stringify(JSON.parse(dslText || task.dsl || '{}'), null, 2)).then(ok => props.toast(ok ? 'DSL 已复制到剪贴板' : '复制失败', ok ? 'ok' : 'err'))}>复制 DSL</button>
              </div>
            </div>
            <div className="bd-step3-card">
              <h3>验证交付</h3>
              <p className="bd-step3-tip">
                「验证」将发起全流程调试：逐节点跑通，人工节点自动以「定义需求」中的默认选项续跑。
                {task.status === 'verified' && ' 验证通过后可点击「交付」。'}
              </p>
              <div className="bd-step3-actions">
                <button className="btn btn-primary" onClick={doVerify} disabled={!!busy || !task.workflowId}
                  title={!task.workflowId ? '请先发布' : '发起全流程调试验证'}>▶ 开始验证</button>
                <button className="btn btn-outline" onClick={doDeliver} disabled={task.status !== 'verified'}>✓ 交付</button>
              </div>
              {verifyResult && (
                <div className={`bd-verify-sum ${verifyResult.status === 'success' ? 'bd-v-ok' : 'bd-v-err'}`}>
                  {verifyResult.status === 'success' ? '验证通过' : '验证未通过'}
                  {verifyResult.totalCases != null && ` · 用例 ${verifyResult.passedCases ?? 0}/${verifyResult.totalCases} 通过`}
                  {verifyResult.resumeCount > 0 && ` · 自动续跑人工节点 ${verifyResult.resumeCount} 处`}
                  {verifyResult.durationMs != null && ` · ${Math.round(verifyResult.durationMs / 1000)}s`}
                  {verifyResult.workflowRunId && <span className="bd-muted"> · run #{String(verifyResult.workflowRunId).slice(-8)}</span>}
                </div>
              )}
              {verifyResult?.cases?.length ? (
                <div className="bd-cases">
                  {verifyResult.cases.map(c => (
                    <details key={c.name} className={`bd-case ${c.status === 'success' ? 'ok' : 'err'}`} open={c.status !== 'success'}>
                      <summary>
                        <span className={`bd-case-dot ${c.status}`} />
                        {c.name}
                        <span className="bd-case-meta">{c.status === 'success' ? '通过' : '未通过'}{c.durationMs ? ` · ${Math.round(c.durationMs / 1000)}s` : ''}</span>
                      </summary>
                      <div className="bd-case-inputs">输入：{JSON.stringify(c.inputs)}</div>
                      {c.assertions.map((a, i) => (
                        <div key={i} className={`bd-assert ${a.passed ? 'ok' : 'err'}`}>
                          <span>{a.passed ? '✓' : '✕'}</span>
                          <span className="bd-assert-name">{a.name}</span>
                          <span className="bd-assert-actual">实际：{a.actual ?? '—'}</span>
                        </div>
                      ))}
                      {c.error && <div className="bd-case-err">{c.error}</div>}
                    </details>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          <LogPanel logs={logs} busy={!!busy} title="验证运行日志（SSE 实时）" />
          {verifyResult && Object.keys(verifyResult.outputs ?? {}).length > 0 && (
            <div className="bd-step3-outputs">
              <h3>关键节点输出</h3>
              {Object.entries(verifyResult.outputs).map(([k, v]) => (
                <div key={k} className="bd-out-row"><span className="bd-mono">{k}</span><span>{String(v).slice(0, 120)}</span></div>
              ))}
            </div>
          )}
          {task.report && (
            <div className="bd-report">
              <h3>交付报告</h3>
              <pre>{task.report}</pre>
            </div>
          )}
        </div>
      )}

      {planOpen && plan && (
        <div className="bd-modal-mask" onClick={() => setPlanOpen(false)}>
          <div className="bd-modal bd-plan-modal" onClick={e => e.stopPropagation()}>
            <div className="bd-modal-head">
              <b>构建计划预览</b>
              <button className="bd-modal-x" onClick={() => setPlanOpen(false)} aria-label="关闭">×</button>
            </div>
            <div className="bd-modal-body">
              <div className="bd-plan-meta">
                <span>入口：<b>{plan.entry}</b></span>
                <span>编译方式：<b>{plan.source === 'template' ? '确定性模板编译' : plan.source === 'scenario' ? '场景蓝图编译（现场验收模板）' : plan.source}</b></span>
                <span>节点：<b>{plan.ops.length}</b></span>
                <span className="bd-muted">{plan.createdAt}</span>
              </div>
              <table className="bd-table bd-plan-table">
                <thead><tr><th style={{ width: 40 }}>#</th><th style={{ width: 110 }}>节点</th><th style={{ width: 80 }}>op</th><th>输入引用</th><th>输出</th></tr></thead>
                <tbody>
                  {plan.ops.map((o, i) => (
                    <tr key={`${o.nodeId}-${i}`}>
                      <td>{i + 1}</td>
                      <td><b>{o.title}</b><span className="bd-plan-type">{o.type}</span></td>
                      <td><code>{o.op}</code></td>
                      <td className="bd-plan-refs">{o.input.length ? o.input.map(r => `\${${r}}`).join('、') : '—'}</td>
                      <td>{o.output.length ? o.output.join('、') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {plan.warnings.length > 0 && (
                <div className="bd-plan-warns">
                  <b>校验提醒（{plan.warnings.length}）</b>
                  {plan.warnings.map((w, i) => <div key={i}>· {w}</div>)}
                </div>
              )}
              <div className="bd-plan-actions">
                <span className="bd-toolbar-tip">确认后按此计划生成节点图与 DSL，并进入「审图发布」。</span>
                <button className="btn btn-outline" onClick={() => setPlanOpen(false)}>取消</button>
                <button className="btn btn-primary" onClick={() => { setPlanOpen(false); doGenerate(); }} disabled={!!busy}>确认并生成节点图</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============ 第一步：定义需求 ============
function Step1(props: {
  req: BuildRequirement; setReq: (r: BuildRequirement) => void;
  templates: BuildTemplates | null;
  onSave: (next: Partial<BuildRequirement>, opts?: { generate?: boolean; nl?: string }) => Promise<BuildRequirement | null>;
  toast: (m: string, k?: 'ok' | 'err' | 'warn') => void;
}) {
  const { req, setReq } = props;
  const [nl, setNl] = useState('');
  const [nlNote, setNlNote] = useState<string | null>(null);
  const [nlModel, setNlModel] = useState('');
  const [models, setModels] = useState<LlmConfigList | null>(null);
  const [nlBusy, setNlBusy] = useState(false);
  const { tree: folderTree, meta: folderMeta, reload: reloadFolders } = useFolderSource();
  const up = (patch: Partial<BuildRequirement>) => setReq({ ...req, ...patch });

  // 模型选择来自「系统配置 → 模型节点」已配置模型；默认选中系统默认模型
  useEffect(() => {
    api<LlmConfigList>('/api/llm/configs')
      .then(d => { setModels(d); setNlModel(m => m || d.defaultId || ''); })
      .catch(() => { /* 模型列表不可用：AI 优化时由服务端按默认模型兜底 */ });
  }, []);

  const flatFolders = flattenFolders(folderTree);
  const folderGroups: Array<{ label: string; nodes: FolderNode[] }> = [
    { label: '工作流文件夹', nodes: flatFolders.filter(n => n.category === 1) },
    { label: 'Chatbot 文件夹', nodes: flatFolders.filter(n => n.category === 2) },
    { label: '子代理文件夹', nodes: flatFolders.filter(n => n.category === 3) },
  ].filter(g => g.nodes.length > 0);

  const applyTemplate = (tid: string) => {
    const t = props.templates?.templates.find(x => x.id === tid);
    if (!t) return;
    setReq({
      ...EMPTY_REQ(), appType: t.appType as any, category: t.appType === 'workflow' ? 1 : 2,
      name: t.name, code: t.code, description: t.description,
    });
    setNl(t.nl);
    props.toast(`已带入模板「${t.name}」，可修改后解析需求`, 'ok');
  };

  const runParse = async (text: string) => {
    if (!text.trim()) { props.toast('请先输入需求描述', 'warn'); return; }
    const r = await props.onSave({}, { nl: text });
    if (r) setNlNote('已按自然语言解析：请核对下方结构化结果（名称/类型/输入/步骤），确认无误后生成节点图。');
  };
  const parseNl = () => runParse(nl);

  const optimizeNl = async () => {
    if (!nl.trim()) { props.toast('请先输入需求描述，再点 AI 优化', 'warn'); return; }
    setNlBusy(true);
    try {
      const d = await api<{ optimized: string; modelId: string; modelName: string; latencyMs: number | null; engine: string }>(
        '/api/build/optimize-nl', { method: 'POST', body: { text: nl, modelId: nlModel } },
      );
      setNl(d.optimized);
      props.toast(`AI 已优化描述（${d.modelName}${d.latencyMs != null ? ` · ${d.latencyMs}ms` : ''}），并自动解析`, 'ok');
      await runParse(d.optimized);
    } catch (e: any) {
      props.toast(`AI 优化失败：${e?.message ?? e}`, 'err');
    } finally {
      setNlBusy(false);
    }
  };

  const setInput = (i: number, patch: Partial<BuildReqField>) => {
    const inputs = [...req.inputs]; inputs[i] = { ...inputs[i], ...patch }; up({ inputs });
  };
  const setStep = (i: number, patch: Partial<BuildReqStep>) => {
    const steps = [...req.steps]; steps[i] = { ...steps[i], ...patch }; up({ steps });
  };
  const setInteraction = (i: number, patch: Partial<BuildReqInteraction>) => {
    const its = [...req.interactions]; its[i] = { ...its[i], ...patch }; up({ interactions: its });
  };
  const setIField = (i: number, j: number, patch: Partial<BuildReqInteraction['fields'][number]>) => {
    const its = [...req.interactions];
    const fields = [...its[i].fields]; fields[j] = { ...fields[j], ...patch };
    its[i] = { ...its[i], fields }; up({ interactions: its });
  };
  const opts2arr = (text: string) => text.split('\n').map(s => s.trim()).filter(Boolean).map(line => {
    const [value, ...rest] = line.split(/[|｜]/);
    return { value: value.trim(), label: (rest.join('|') || value).trim() };
  });
  const arr2opts = (opts?: Array<{ label: string; value: string }>) => (opts ?? []).map(o => `${o.value}|${o.label}`).join('\n');

  return (
    <div className="bd-step1">
      <div className="bd-s1-card">
        <h3>① 基本信息</h3>
        <div className="bd-form-grid">
          <label>应用类型
            <select value={req.appType} onChange={e => up({ appType: e.target.value as any, category: e.target.value === 'chatbot' ? 2 : 1 })}>
              <option value="chatbot">Chatbot（对话式，reply 收尾）</option>
              <option value="workflow">WorkFlow（数据流，end 输出）</option>
              <option value="subagent">SubAgent（子代理，end 输出）</option>
            </select>
          </label>
          <label>应用名称 <input value={req.name} onChange={e => up({ name: e.target.value })} placeholder="如：文书智能审查助手" /></label>
          <label>工作流编码 <input value={req.code} onChange={e => up({ code: e.target.value })} placeholder="字母开头，如 wenshu_review" /></label>
          <label>可见性
            <select value={req.visibility} onChange={e => up({ visibility: Number(e.target.value) })}>
              <option value={0}>私有</option><option value={1}>共享</option>
            </select>
          </label>
          <label>归属文件夹
            <select value={req.folderId ?? ''} onChange={e => up({ folderId: e.target.value || null })} title="来自智能体 2.0 真实目录（发布时自动归入）">
              <option value="">— 不指定（默认位置）—</option>
              {folderGroups.map(g => (
                <optgroup key={g.label} label={g.label}>
                  {g.nodes.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
                </optgroup>
              ))}
            </select>
            <FolderSourceHint meta={folderMeta} onRefresh={reloadFolders} compact />
          </label>
          <label className="bd-span2">需求描述 <textarea rows={2} value={req.description} onChange={e => up({ description: e.target.value })} placeholder="一句话说明用途（作为 LLM 系统提示词）" /></label>
        </div>
      </div>

      <div className="bd-s1-card">
        <h3>② 用一句话描述需求（解析为结构化需求）</h3>
        <textarea className="bd-nl-box" rows={5} value={nl} onChange={e => setNl(e.target.value)} placeholder={'例：做一个文书智能审查助手：用户上传文书文件，系统按审查规则逐项检查，发现问题列出问题清单，最后输出审查结论；需要人工确认审查范围。'} />
        <div className="bd-s1-actions">
          <select className="bd-nl-model" value={nlModel} onChange={e => setNlModel(e.target.value)} title="AI 优化所用模型，来自「系统配置 → 模型节点」已配置模型；留空使用默认模型">
            <option value="">— 选择模型（留空用默认）—</option>
            {(models?.rows ?? []).map(m => (
              <option key={m.id} value={m.id}>{m.name}{m.modelName && m.modelName !== m.name ? `（${m.modelName}）` : ''}</option>
            ))}
          </select>
          <button className="btn btn-ai" onClick={optimizeNl} disabled={nlBusy} title="调用所选模型把需求描述改写得更清晰、结构化，然后自动解析">
            {nlBusy
              ? <><span className="spinner spinner-dark" />AI 优化中…</>
              : <><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l1.85 5.65 5.65 1.85-5.65 1.85L12 17.5l-1.85-5.65L4.5 10l5.65-1.85L12 2.5z" /><path d="M19 15l.9 2.6 2.6.9-2.6.9L19 22l-.9-2.6-2.6-.9 2.6-.9L19 15z" opacity=".7" /></svg>AI 优化描述</>}
          </button>
          <button className="btn btn-outline" onClick={parseNl}>解析需求</button>
          <span className="bd-toolbar-tip">自然语言只是辅助：结构化表单才是最终依据，解析后请逐项核对；「AI 优化」调用所选模型改写描述并自动重新解析</span>
        </div>
        {nlNote && <div className="bd-note">{nlNote}</div>}
        {props.templates && (
          <div className="bd-tpl-row">
            <span className="bd-toolbar-tip">常用模板：</span>
            {props.templates.templates.map(t => (
              <button key={t.id} className="bd-tpl" onClick={() => applyTemplate(t.id)} title={t.description}>{t.name}</button>
            ))}
          </div>
        )}
      </div>

      <div className="bd-s1-card">
        <h3>③ 输入字段（start 节点）</h3>
        {req.inputs.map((f, i) => (
          <div className="bd-row" key={i}>
            <input value={f.name} onChange={e => setInput(i, { name: e.target.value })} placeholder="字段名" className="bd-w-sm" />
            <select value={f.type} onChange={e => setInput(i, { type: e.target.value })}>{INPUT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select>
            <label className="bd-check"><input type="checkbox" checked={!!f.required} onChange={e => setInput(i, { required: e.target.checked })} />必填</label>
            <input value={f.description ?? ''} onChange={e => setInput(i, { description: e.target.value })} placeholder="说明" className="bd-w-lg" />
            <button className="bd-link bd-link-danger" onClick={() => up({ inputs: req.inputs.filter((_, j) => j !== i) })}>删除</button>
          </div>
        ))}
        <button className="bd-link" onClick={() => up({ inputs: [...req.inputs, { name: '', type: 'string', required: false, description: '' }] })}>+ 添加输入字段</button>
      </div>

      <div className="bd-s1-card">
        <h3>④ 业务步骤（自动生成节点，按顺序连接）</h3>
        {req.steps.length === 0 && <div className="bd-empty-sm">还没有业务步骤：添加步骤或先「解析需求」自动生成</div>}
        {req.steps.map((s, i) => (
          <div className="bd-row bd-row-step" key={s.id}>
            <span className="bd-step-idx">{i + 1}</span>
            <select value={s.kind} onChange={e => setStep(i, { kind: e.target.value })}>
              {(props.templates?.stepKinds ?? []).map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <input value={s.title} onChange={e => setStep(i, { title: e.target.value })} placeholder="步骤名称" className="bd-w-md" />
            <input value={s.detail ?? ''} onChange={e => setStep(i, { detail: e.target.value })} placeholder="详细说明（作为 LLM 提示词）" className="bd-w-lg" />
            <button className="bd-link" onClick={() => { const list = [...req.steps]; list.splice(i, 1); up({ steps: list }); }}>删除</button>
          </div>
        ))}
        <button className="bd-link" onClick={() => up({ steps: [...req.steps, { id: `s${Date.now()}`, title: '', kind: 'analyze', detail: '' }] })}>+ 添加业务步骤</button>
        <div className="bd-toolbar-tip" style={{ marginTop: 8 }}>判断类步骤用「条件判断」，确认类用「人工确认」；子流程/接口/文书渲染在生成后于 2.0 或 DSL 中绑定具体对象</div>
      </div>

      <div className="bd-s1-card">
        <h3>⑤ 人工交互点（human 节点表单，验证时按默认值自动续跑）</h3>
        {req.interactions.length === 0 && <div className="bd-empty-sm">暂无交互点：业务步骤中有「人工确认」时自动生成；此处可补充</div>}
        {req.interactions.map((it, i) => (
          <div className="bd-inter" key={i}>
            <div className="bd-row">
              <input value={it.title} onChange={e => setInteraction(i, { title: e.target.value })} placeholder="交互点名称（与步骤名一致时自动关联）" className="bd-w-lg" />
              <button className="bd-link bd-link-danger" onClick={() => up({ interactions: req.interactions.filter((_, j) => j !== i) })}>删除交互点</button>
            </div>
            {it.fields.map((f, j) => (
              <div className="bd-row" key={j}>
                <input value={f.label} onChange={e => setIField(i, j, { label: e.target.value })} placeholder="字段名" className="bd-w-sm" />
                <input value={f.code} onChange={e => setIField(i, j, { code: e.target.value })} placeholder="编码" className="bd-w-sm" />
                <select value={f.type} onChange={e => setIField(i, j, { type: e.target.value })}>{FORM_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select>
                <label className="bd-check"><input type="checkbox" checked={!!f.required} onChange={e => setIField(i, j, { required: e.target.checked })} />必填</label>
                {(f.type === 'SELECT' || f.type === 'RADIO' || f.type === 'CHECKBOX') && (
                  <textarea rows={2} className="bd-w-lg" value={arr2opts(f.options)} onChange={e => setIField(i, j, { options: opts2arr(e.target.value) })} placeholder={'选项（每行一个：值|标签）\nstd|标准\nstrict|严格'} />
                )}
                <button className="bd-link" onClick={() => setIField(i, j, {})}>—</button>
              </div>
            ))}
            <button className="bd-link" onClick={() => setInteraction(i, { title: it.title, fields: [...it.fields, { label: '', code: '', type: 'TEXT_INPUT', required: false }] })}>+ 添加字段</button>
          </div>
        ))}
        <button className="bd-link" onClick={() => up({ interactions: [...req.interactions, { title: '', fields: [{ label: '确认', code: 'confirm', type: 'SELECT', required: true, options: [{ label: '确认', value: 'confirm' }] }] }] })}>+ 添加交互点</button>
      </div>

      <div className="bd-s1-card">
        <h3>⑥ 输出物（Chatbot 展示给用户；WorkFlow 作为 end 输出）</h3>
        {req.outputs.map((o, i) => (
          <div className="bd-row" key={i}>
            <input value={o.name} onChange={e => { const l = [...req.outputs]; l[i] = { ...l[i], name: e.target.value }; up({ outputs: l }); }} placeholder="输出名（如：审查结论 / file）" className="bd-w-md" />
            <input value={o.description ?? ''} onChange={e => { const l = [...req.outputs]; l[i] = { ...l[i], description: e.target.value }; up({ outputs: l }); }} placeholder="说明" className="bd-w-lg" />
            <button className="bd-link bd-link-danger" onClick={() => up({ outputs: req.outputs.filter((_, j) => j !== i) })}>删除</button>
          </div>
        ))}
        <button className="bd-link" onClick={() => up({ outputs: [...req.outputs, { name: '', description: '' }] })}>+ 添加输出物</button>
        <div className="bd-toolbar-tip" style={{ marginTop: 8 }}>输出名含「文书/Word/文件」时，Chatbot 会自动插入「文书渲染」节点并生成下载文件</div>
      </div>

      <div className="bd-s1-card">
        <h3>⑦ 验证期望与能力标签（M2）</h3>
        <label className="bd-span2">验证期望（每行 `输出字段: 非空 | HTTP 200 | 包含:关键词`）
          <textarea rows={3} value={Object.entries(req.expect ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n')}
            onChange={e => {
              const expect: Record<string, string> = {};
              for (const line of e.target.value.split('\n')) {
                const m = line.match(/^\s*([^:：]+)\s*[:：]\s*(.+)\s*$/);
                if (m) expect[m[1].trim()] = m[2].trim();
              }
              up({ expect });
            }}
            placeholder={'result: 非空\ndocFileUrl: HTTP 200'} />
        </label>
        <label className="bd-span2">能力标签（逗号分隔，用于计划提示）
          <input value={(req.capabilities ?? []).join('、')}
            onChange={e => up({ capabilities: e.target.value.split(/[，,、\s]+/).map(s => s.trim()).filter(Boolean) })}
            placeholder="文档生成、人工确认、接口调用" />
        </label>
        <div className="bd-toolbar-tip">未填写验证期望时，验证默认检查流程成功与文书地址可访问（HTTP 200）；多用例会分别断言。</div>
      </div>

      <div className="bd-s1-footer">
        <button className="btn btn-outline" onClick={() => props.onSave({}, {})} disabled={false}>保存需求</button>
        <button className="btn btn-primary" onClick={() => props.onSave({}, { generate: true })}>生成节点图 → 审图</button>
        <span className="bd-toolbar-tip">生成后可反复回来修改需求重新生成；阻断性错误必须修正后才能发布</span>
      </div>
    </div>
  );
}

// ============ 构建规范（帮助） ============
function HelpTab() {
  return (
    <div className="bd-help">
      <section className="bd-help-card">
        <h3>三步流水线</h3>
        <div className="bd-help-steps">
          <div><b>① 定义需求</b><p>选模板或自然语言描述，核对结构化表单（应用类型/输入/步骤/交互点/输出物/能力/验收预期）。自然语言只是辅助，表单才是权威。</p></div>
          <div><b>② 审图发布</b><p>先生成「计划预览」（节点顺序/输入输出引用），确认后生成 DSL；支持 ≤3 轮确定性自动修复并留痕；坑清单校验（错误阻断发布、提醒可放行）；可绑定文书模板并填入占位符映射。创建成功即回写 2.0 工作流 ID，写草稿/发布失败后重试覆盖更新、不会重复创建；编码被占用时自动改用 _2/_3… 并回显。</p></div>
          <div><b>③ 验证交付</b><p>按标准/长文本/边界 2–3 个用例跑全流程 debug，人工节点自动续跑；逐用例断言（非空/数值/包含/HTTP 200/文书可下载），输出结构化验证报告与交付报告。</p></div>
        </div>
      </section>

      <section className="bd-help-card">
        <h3>AI 对话构建</h3>
        <p className="muted small">对话只负责把自然语言转成结构化需求补丁（严格 JSON，失败自动回退规则引擎）；节点图仍由确定性编译器生成，避免模型臆造配置。</p>
        <ul className="bd-help-list">
          <li>服务端持久化对话历史，刷新/重进任务可恢复；可一键重置。</li>
          <li>每次回复标注引擎（大模型抽取 / 规则引擎），并展示可读的需求变更差异。</li>
          <li>缺失关键信息时给出澄清卡，点击即填入对应字段。</li>
          <li>需求变更后依次走：计划预览 → 校验 → 自动修复 → 发布 → 多用例验证。</li>
        </ul>
      </section>

      <section className="bd-help-card">
        <h3>场景蓝图（复杂工作流不靠模型逐字生成）</h3>
        <p className="muted small">模型上下文有限，无法稳定产出几千字的脚本、长提示词和法律条文。命中场景后只由模型识别场景与参数，节点图由场景蓝图确定性编译。</p>
        <ul className="bd-help-list">
          <li><b>公检法卷宗材料脱敏</b>（legal-doc-desense）：12 节点 —— 附件OCR → 合并材料 → 材料判断 → 需求确认（人工）→ 规则预脱敏 → LLM 实体识别 → 合并替换与小结 → 脱敏小结（内置法释〔2016〕19号与《个人信息保护法》条文）→ 文书渲染 → 定稿回复。</li>
          <li><b>起诉书 AI 质量评查</b>（prosecution-review）：10 节点 —— 明确评查意图（人工）→ 进度提示 → 附件OCR → 合并正文 → LLM 流式评查（内置54条规则）→ 整理结果 → 渲染评查报告 → 生成起诉书原文 → 结束回复；双文书模板绑定。</li>
          <li><b>检察院讯问提纲生成</b>（interrogation-outline）：19 节点 —— 受案信息确认（人工）→ 罪名/事实完整性判断 → 嫌疑人清单确认（≥2人）→ LLM 矛盾/印证梳理 → 双向梳理表 → 逐项确认（人工）→ 讯问提纲生成 → 固定法律依据小结 → 提纲文书渲染 → 定稿回复。</li>
          <li><b>材料文书优化</b>（material-opt）：11 节点 —— 附件OCR → 合并材料 → 材料是否可用 → 优化意图确认（人工：预览+优化类型/风格+补充要求）→ LLM 文书优化（【优化后正文】【修改说明】标记格式）→ 整理结果（脚本）→ 优化小结 → 文书渲染 → 完成提示；无材料分支提示补充。两种输入（fileIds/query）在「合并材料」统一。</li>
          <li>输入兼容：附件上传（OCR 子流程）或直接在提问中粘贴正文；两者统一经「合并材料/合并正文」处理。</li>
          <li>OCR 子流程 / 文书模板 / 模型使用现场已验收默认值，也可在需求 scenarioConfig 或 DSL 中覆盖。</li>
          <li>计划预览会标注「场景蓝图编译（现场验收模板）」；生成后与 2.0 已发布版本逐节点一致。</li>
        </ul>
      </section>

      <section className="bd-help-card">
        <h3>坑清单（自动校验 · {PITFALLS.length} 项）</h3>
        <table className="bd-table">
          <thead><tr><th style={{ width: 60 }}>级别</th><th style={{ width: 260 }}>检查项</th><th>修正建议</th></tr></thead>
          <tbody>
            {PITFALLS.map(p => (
              <tr key={p.id}>
                <td><span className={`bd-check-level ${p.level === 'error' ? 'bd-check-error' : 'bd-check-warn'}`}>{p.level === 'error' ? '✕ 阻断' : '⚠ 提醒'}</span></td>
                <td>{p.title}</td>
                <td>{p.fix}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="bd-help-card">
        <h3>节点手册</h3>
        <table className="bd-table">
          <thead><tr><th style={{ width: 130 }}>节点</th><th style={{ width: 170 }}>用途</th><th>关键配置</th></tr></thead>
          <tbody>
            <tr><td><b>start</b> 开始</td><td>定义输入字段</td><td>inputs：[{'{'}name,type,required,description{'}'}]；Chatbot 必须含 fileIds(array)（平台硬校验）</td></tr>
            <tr><td><b>llm</b> 大模型</td><td>分析/抽取/生成</td><td>model 配置 id、modelParamValues（temperature/max_tokens）、messages、errorStrategy:continue</td></tr>
            <tr><td><b>condition</b> 条件判断</td><td>分支路由</td><td>conditions 数组末条 rules:[] 兜底；出边 source-0/1/2</td></tr>
            <tr><td><b>human</b> 人工确认</td><td>人机交互、审批</td><td>formItems（label/code/type/staticOptions）+ actions；出边必须 source-0</td></tr>
            <tr><td><b>script</b> 脚本</td><td>数据转换</td><td>return 内联对象；outputParams 与 return 键一致；出参约定 response</td></tr>
            <tr><td><b>api</b> 调用接口</td><td>调用 2.0 已配置接口</td><td>apiId 绑定 2.0 API 配置；输出字段 body</td></tr>
            <tr><td><b>loop</b> 循环/子流程</td><td>批量处理、循环调用</td><td>workflowId + trackLatest:true；数组源 arrayVariableName</td></tr>
            <tr><td><b>sub_workflow</b> 子流程</td><td>复用已发布工作流</td><td>workflowId（按编码匹配复用）</td></tr>
            <tr><td><b>reply</b> 回复输出</td><td>Chatbot 最终回复</td><td>content 支持 Markdown 与变量</td></tr>
            <tr><td><b>doc_render</b> 文书渲染</td><td>渲染 Word 文书</td><td>templateId 绑定 2.0 模板；outputFileName 用静态名</td></tr>
            <tr><td><b>end</b> 结束</td><td>WorkFlow/SubAgent 收尾</td><td>outputs 定义输出参数（Chatbot 禁用）</td></tr>
            <tr><td><b>webhook</b> Webhook</td><td>WorkFlow/SubAgent 入口触发器（替代开始）</td><td>Content-Type json / form-urlencoded / multipart；无入边</td></tr>
            <tr><td><b>cron</b> 定时触发</td><td>WorkFlow/SubAgent 定时入口（替代开始）</td><td>预设频率（每分钟/每小时/每天/每周/每月）或 5 位 Cron 表达式 + 时区</td></tr>
            <tr><td><b>parallel</b> 并行</td><td>并行分支</td><td>聚合策略 ALL/ANY；≥2 条出边（出边必须 sourceHandle）</td></tr>
            <tr><td><b>aggregate</b> 聚合</td><td>汇合多分支</td><td>唯一支持多入边的节点；输出 result</td></tr>
            <tr><td><b>intent</b> 意图分类</td><td>按意图路由分支</td><td>模型 + 意图类别（名称/描述）+ 输入变量</td></tr>
            <tr><td><b>react</b> ReAct</td><td>自主推理 + 工具调用</td><td>模型 + 目标 goal + 最大步数 maxSteps</td></tr>
          </tbody>
        </table>
        <div className="bd-toolbar-tip" style={{ marginTop: 10 }}>变量语法：$&#123;nodeId.field&#125;，如 $&#123;node-s2.result&#125;；环境/系统变量为 $&#123;env.xxx&#125;、$&#123;sys.xxx&#125;、$&#123;loop.xxx&#125;；循环节点元素为 $&#123;loopNodeId.loop.item&#125;</div>
      </section>

      <section className="bd-help-card">
        <h3>节点面板（与真实 2.0 一致）</h3>
        <p>共 17 种节点类型，颜色与名称按 2026-11-21 真实前端 bundle 逆向实测对齐；导入导出与生成器全链路支持。</p>
        <table className="bd-table">
          <thead><tr><th style={{ width: 110 }}>面板</th><th style={{ width: 90 }}>分类</th><th>节点</th></tr></thead>
          <tbody>
            <tr><td rowSpan={4}><b>Chatbot</b></td><td>基础节点</td><td>开始 <i>(#22c55e)</i></td></tr>
            <tr><td>流程控制</td><td>条件 · 循环 · 并行 · 聚合 · 子流程 <i>(#f59e0b)</i></td></tr>
            <tr><td>AI 能力</td><td>LLM · 意图分类 · ReAct <i>(#8b5cf6)</i></td></tr>
            <tr><td>集成</td><td>API · 脚本 · 人工交互 · 文书渲染 · 消息回复 <i>(#3b82f6 / #10b981)</i></td></tr>
            <tr><td rowSpan={5}><b>WorkFlow</b></td><td>基础节点</td><td>开始 · 结束 <i>(#22c55e / #ef4444)</i></td></tr>
            <tr><td>触发器</td><td>Webhook · 定时触发 <i>(#10b981)</i> —— 替代开始作为入口</td></tr>
            <tr><td>流程控制</td><td>条件 · 循环 · 并行 · 聚合 · 子流程 <i>(#f59e0b)</i></td></tr>
            <tr><td>AI 能力</td><td>LLM · 意图分类 · ReAct <i>(#8b5cf6)</i></td></tr>
            <tr><td>集成</td><td>API · 脚本 <i>(#3b82f6)</i></td></tr>
          </tbody>
        </table>
        <div className="bd-toolbar-tip" style={{ marginTop: 10 }}>
          SubAgent 面板截图未提供，按 WorkFlow 规则处理。Chatbot 不含结束/触发器；触发器节点有入边会报错；Chatbot 误用 end 会阻断发布（材料脱敏实录证实）。
        </div>
      </section>

      <section className="bd-help-card">
        <h3>DSL 导出 / 导入（问题修正 · 异网迁移）</h3>
        <p>导出：任务列表或验证交付页点「导出 DSL 文件」，得到 <code>编码.wmc-dsl.json</code>，内含完整节点图与元信息。</p>
        <p>导入：任务列表点「导入 DSL 文件」，支持本平台导出格式与 2.0 原生 DSL；导入后自动还原需求、交互点与节点图，可直接进入审图发布。</p>
        <p>适用场景：A 网构建 → 导出 → B 网导入发布；现场调试发现问题 → 导出修改 → 重新导入发布；版本留档。</p>
      </section>

      <section className="bd-help-card">
        <h3>常见问题</h3>
        <p><b>发布报「编码已存在」？</b> 修改工作流编码后重新发布（同一任务重复发布会自动更新已有工作流）。</p>
        <p><b>节点参数（接口/模型/模板/子流程）如何绑定？</b> 生成后可在 2.0 画布绑定具体对象，或展开「高级：编辑 DSL」直接写入 apiId/model/templateId/workflowId 后保存。</p>
        <p><b>验证卡在人工节点？</b> 验证会自动按交互点默认选项续跑；真实环境若仍停住，检查 human 出边是否带 source-0。</p>
        <p><b>删除构建任务会影响 2.0 吗？</b> 不会。删除仅清理本地记录；2.0 工作流删除不可逆，须在流程迁移模块勾选授权后才会执行。</p>
      </section>
    </div>
  );
}
