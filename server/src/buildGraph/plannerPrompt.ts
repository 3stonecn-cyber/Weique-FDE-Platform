// ============================================================
// 规划器提示词：把「自然语言 → 图操作」的对话协议
// 与旧 buildLlmChatPrompt 的差异：
//  旧：只输出需求字段补丁 {reply, patch:{steps,outputs,...}}
//  新：只输出 GraphPatch {ops:[add_fragment...], explanation, clarifications}
// ============================================================
import type { ChatMessage } from '../buildChat';
import { SnippetRegistry } from './snippetRegistry';
import type { GraphPatch, IrGraph } from './types';

/** 当前图快照（只给规划器看，避免它幻觉节点） */
function graphSnapshot(graph: IrGraph | null): string {
  if (!graph || graph.nodes.length === 0) return '空图（还没有节点）';
  const nodes = graph.nodes.map(n => `${n.id}:${n.type}(${n.name})`).join(' → ');
  const edges = graph.edges.map(e => `${e.source}${e.sourceHandle ? '[' + e.sourceHandle + ']' : ''}→${e.target}`);
  return `节点：${nodes}\n连线：${edges.join('；')}`;
}

/** 片段目录（只暴露 id/名称/参数，占 token 少） */
function snippetCatalog(registry: SnippetRegistry): string {
  return registry
    .list()
    .map(s => {
      const params = s.params
        .map(p => `${p.name}${p.required ? '*' : ''}:${p.type}`)
        .join(', ');
      return `- ${s.id} ｜ ${s.name}${params ? ' ｜ 参数: ' + params : ''}`;
    })
    .join('\n');
}

/**
 * 构造规划器提示词。
 * @param messages 完整对话历史（含最新用户消息）
 * @param graph 当前 IR 图（可为空）
 * @param registry 片段库
 */
export function buildPlannerPrompt(
  messages: ChatMessage[],
  graph: IrGraph | null,
  registry: SnippetRegistry = new SnippetRegistry(),
): string {
  const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  const history = messages
    .slice(0, -1)
    .slice(-2)
    .map(m => `${m.role === 'user' ? '用户' : '助手'}：${m.content.slice(0, 200)}`)
    .join('\n');

  const head = [
    '你是 AgentFlow 流程编排器。你把用户需求翻译成「图操作」（GraphPatch），不是需求字段。',
    '',
    '【可用片段（只能从这里选，禁止自造节点类型）】',
    snippetCatalog(registry),
    '',
    '【输出格式：只输出一个 JSON，不要代码块、不要解释】',
    '{"ops":[{"op":"add_fragment","fragmentId":"ocr-combine","params":{"ocrWorkflowId":"..."},"after":{"nodeId":"start-pm","handle":"source-0"}},{"op":"update_node","nodeId":"human-config","patch":{"formItems":[...]}},{"op":"insert_before","nodeId":"doc-render","fragmentId":"reply-summary","params":{...}}],"explanation":"中文一句话说明改了什么","clarifications":["如果缺关键信息，放这里；没有就空数组"]}',
    '',
    '【op 白名单】',
    'add_fragment（组合片段）/ add_node（仅当片段库没有时才用，尽量不用）/ add_edge / update_node / remove_node / insert_before / replace_region',
    '',
    '【变量引用约定】引用格式 ${nodeId.field}；常用输出：',
    '- start-pm.query / start-pm.fileIds；loop-ocr.result；script-combine.material/hasMaterial/preview',
    '- llm-process 的可用输出在 script-format 上：${script-format.optimizedBody} / ${script-format.changeNotes} / ${script-format.stats}',
    '- 引用必须指向图中真实存在的节点与字段，禁止编造（如 llm-optimize.optimizedText 这种字段不存在）',
    '',
    '【规则】',
    '1. 组合用 add_fragment；after 指向要接在哪个节点之后；第一个片段不写 after。',
    '2. 有文件输出必须有 doc-render 片段；需要用户确认必须有 human-confirm 片段。',
    '3. 修改已存在节点用 update_node，不要 remove 后重建。',
    '4. 参数从用户需求抽取；缺失的关键信息放 clarifications，不要编造。',
    '5. 不要在 ops 里写节点 data 的完整结构（片段会生成）；只写必要参数。',
    '6. 文书模板的字体/颜色/背景属于 DOCX 模板，不能通过图操作修改；遇到此类要求，在 explanation 中说明需改模板。',
    '',
    `【当前图】\n${graphSnapshot(graph)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const userLine = `用户：${lastUser.slice(0, 600)}`;
  // 先截断固定说明，再拼用户原话，确保模型总能看到当前请求
  return `${head.slice(0, 1600)}${history ? '\n历史：\n' + history : ''}\n${userLine}`;
}

/** 解析规划器输出为 GraphPatch（容错：去围栏、取首个 JSON 对象） */
export function parsePlannerOutput(text: string): GraphPatch | null {
  const raw = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj: any;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || !Array.isArray(obj.ops)) return null;
  return {
    ops: obj.ops,
    explanation: String(obj.explanation || ''),
    clarifications: Array.isArray(obj.clarifications) ? obj.clarifications.map((x: any) => String(x)) : [],
  };
}
