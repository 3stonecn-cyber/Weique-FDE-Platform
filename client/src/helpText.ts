// 帮助文案中心：页内引导 / 字段提示 / 错误映射，统一在此维护（改文案不改组件）

export interface HelpItem { title: string; body: string; example?: string }

export const HELP: Record<string, HelpItem> = {
  // —— 页内引导 ——
  'guide.build': {
    title: '三步上手 AgentFlow 构建',
    body: '① 填基本信息 → ② 写需求（或选场景模板）→ ③ 生成节点图 → 审图 → 发布 → 验证。命中场景时会直接用现场验收过的蓝图。',
  },
  'guide.aibuild': {
    title: '三步上手 AI 构建',
    body: '① 填基本信息 → ② 写需求并合成提示词 → ③ 交给 Agent（DSH/Qoder）构建，回传 JSON 登记。系统会先校验结构再登记。',
  },
  'guide.prompts': {
    title: '提示词工场怎么用',
    body: '先从 AgentFlow 采集工作流与提示词，再按版本比对、跟踪变更；支持导出与批量查看。',
  },

  // —— 字段提示 ——
  'req.raw': {
    title: '① 人工录入',
    body: '用你自己的话说清要做什么，不用考虑节点。建议写清：输入什么、怎么处理、要不要人工确认、输出什么。',
    example: '支持上传附件或直接录入；先让用户确认优化类型与风格；生成优化后正文与修改说明；最后输出文件。',
  },
  'req.polished': {
    title: '② AI 优化需求',
    body: '点「✦ AI 优化需求」后生成：只做补全指代、消除口语、合理分段，保持自然语言，不套固定结构。',
  },
  'req.normalized': {
    title: '③ AI 规范化',
    body: '点「⊞ AI 规范化」后生成：强制五段结构（输入/处理/人工交互/输出/约束），适合复杂需求。',
  },
  'req.compare': {
    title: '并排对比',
    body: '想确认 AI 改了什么时点这里，三栏只读并排显示；点某一栏可切回编辑并设为「用它」。',
  },
  'req.source': {
    title: '用哪一栏生成提示词',
    body: '当前选中的页签就是「用它」。切换页签即可改变提示词来源，三栏内容都会随记录保存，可追溯。',
  },
  'basic.code': {
    title: '编号（workflowCode）',
    body: '必须字母开头，3–64 位，仅字母/数字/下划线/连字符。编码在 AgentFlow 全局唯一，冲突会自动加 _2/_3。',
    example: 'test06_pxl_2',
  },
  'aibuild.gate': {
    title: '登记前的校验门禁',
    body: 'Agent 回传 status=success 并不代表结构正确。系统会把回传的 DSL 拉回来跑静态校验与 Guard（分支数、版本是否存在等），通过才登记为「已验证」。',
  },
  'aibuild.agent': {
    title: '执行 Agent',
    body: '选择由哪个 Agent 执行构建。提示词会把需求、材料、依赖与交付要求（含回传 JSON 必须带 dsl）一并写清楚。',
  },
  'build.scenario': {
    title: '场景蓝图',
    body: '命中场景（如材料脱敏、文书优化、起诉书评查）时，直接使用现场验收过的完整节点图，比通用编译更可靠。',
  },
};

/** 技术错误 id → 业务语言 */
export const ERRORS: Record<string, string> = {
  'API_UNCONFIGURED': '接口还没绑定。请在「依赖」里选择对应的 AgentFlow 接口配置。',
  'API_PATH_PARAM_UNFILLED': '接口路径里的参数（如 {kb_id}）没有填值，请求会失败。请补上具体值。',
  'SUBFLOW_UNSET': '这个节点还没选子流程。请在依赖里指定要调用的工作流。',
  'SUBFLOW_VERSION': '子流程版本在平台上找不到（可能已删除或版本号填错）。请重新选择版本。',
  'FANOUT_MATCH': '并行分支数与后续聚合/条件的数量对不上，会导致部分分支跑不到。请对齐数量。',
  'CONDITION_MATCH': '条件分支数与后续节点数不匹配，某些分支永远走不到。请对齐数量。',
  'SCRIPT_OUTPUT_MISMATCH': '脚本声明的输出字段与 return 里的键不一致，运行时会拿不到值。请让两者完全一致。',
  'SCRIPT_RETURN_NOT_INLINE': '脚本必须 return 一个对象字面量（不能 return 变量），否则无法静态检查输出。',
  'EDGE_CYCLE': '节点图里有环，执行会死循环。请检查连线。',
  'MULTI_IN_EDGE': '有节点被多条线指向，但只有「聚合」节点支持多入边。请改成独立节点或加聚合。',
  'END_IN_CHATBOT': 'Chatbot 不能有结束节点，请改用「回复 / 文书渲染」收尾。',
  'CODE_INVALID': '编号格式不合法：需字母开头、3–64 位、仅字母数字下划线连字符。',
  'FILENAME_VAR': '输出文件名不支持变量，会被当字面量。请改成固定文件名。',
  'LLM_JSON_RISK': '模型输出 JSON 容易因引号未转义解析失败，建议改用「字段: 值」行分隔格式。',
  'MAX_TOKENS': 'max_tokens 偏小，长输出会被截断。建议提高到 8192 以上。',
  'verify.drafted': '任务还只是草稿，需要先发布（模式选「构建并发布」）才能验证。',
  'verify.notVerified': '必须先验证通过才能交付。',
  'login.failed': '账号或密码错误。账号由 AgentFlow 统一管理，请用 AgentFlow 的密码登录。',
  'login.disabled': '该账号已被停用，请联系管理员在「用户与角色」中启用。',
  'login.unreachable': '无法连接 AgentFlow。请确认网络与「系统配置」里的平台地址。',
};

/** 技术错误文案 → 业务语言 */
export function humanizeError(text: string): string {
  if (!text) return '';
  for (const id of Object.keys(ERRORS)) {
    if (text.includes(id)) return ERRORS[id];
  }
  if (/未登录|会话已过期/.test(text)) return '登录已过期，请重新登录。';
  if (/没有权限/.test(text)) return text; // 权限错误已可读
  return text;
}
