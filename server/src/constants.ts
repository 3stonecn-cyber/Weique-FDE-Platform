// ============ 接口契约集中定义（现场可替换） ============
// 依据《智能体1.0→2.0工作流迁移·可复用提示词》附件，标注【待确认】的接口请现场核对后修改本文件。

export const CONTRACTS = {
  v10: {
    // 登录需验证码：GET /sys/randomImage/{checkKey} 取图，login body 带 captcha/checkKey
    login: { method: 'POST', path: '/sys/login', tokenPath: 'result.token' },
    captcha: { method: 'GET', path: '/sys/randomImage/{checkKey}' },
    authHeader: 'X-Access-Token',
    // 业务请求签名（复刻自 1.0 前端 JS）：X-Sign = MD5(按键排序的 query+body JSON 串 + signSecret)
    signSecret: 'dd05f1c54d63749eda95f9fa6d49v442a',
    getInfoById: { method: 'GET', path: '/bpm/aiBpmModel/getInfoById', metaPath: 'result.metaInfo' },
    // 1.0 流程列表（「从 1.0 选择流程」用）。现场实测：/bpm/aiBpmModel/list 仅接受 POST 且易超时；
    // 前端实际使用的是 GET /bpm/aiBpmModel/getSimpleModels，返回 result[]（id/code/name），
    // 目前现场返回全部 3062 条，由前端做搜索/筛选。若现场参数不同，只需改这里。
    flowList: { method: 'GET', path: '/bpm/aiBpmModel/getSimpleModels' },
    // 1.0 API 配置接口（已从 1.0 前端 flowDesign 页面 JS 逆向确认真实路径：/dcp-data-api/allList?status=1）
    // 响应: { success, code, message, result:[{id,name,code,path(完整URL),requestMethod,requestType,requestBody,headers,prevApi,remarks,...}] }
    apiConfigs: {
      list: { method: 'GET', path: '/dcp-data-api/allList?status=1' },
      get: { method: 'GET', path: '/dcp-data-api/allList?status=1' }, // 无详情接口，统一走列表按 id 过滤
    },
    // 1.0 模型配置接口（已从 1.0 前端 /modelSupplier 页面逆向确认：POST 分页 grid）
    models: {
      list: { method: 'POST', path: '/system/aiLlmProvider/grid' },
      // 请求体: { pages:{curPage:1,pageSize:50}, searchName, supplierCode }
      // 响应: { success, code, message, result:[{id,name,code,supplierCode,supplierCode_dictText,url,modelProps,...}], total }
    },
  },
  v20: {
    login: { method: 'POST', path: '/api/auth/login', tokenPath: 'data.token' },
    authHeader: 'Authorization', // 值格式: Bearer <token>
    createWorkflow: { method: 'POST', path: '/api/workflows' },
    listWorkflows: { method: 'GET', path: '/api/workflows' },
    getWorkflow: { method: 'GET', path: '/api/workflows/{id}' },
    saveDraft: { method: 'PUT', path: '/api/workflows/{id}/draft' },
    // 发布：bundle 逆向 EX(e,t) → POST /workflows/{id}/publish，body 可带 {publishDescription}（≤200 字）
    publish: { method: 'POST', path: '/api/workflows/{id}/publish' },
    versions: { method: 'GET', path: '/api/workflows/{id}/versions' },
    // 2026-11-21 真实环境 1881 实测（scripts/probe-versions.ts）+ bundle 逆向（CA/Xb）：
    // GET /api/workflows/{id}/versions?pageNum=1&pageSize=20 → data.{records,total,size,current,pages}
    //   记录: {id, versionNumber, publishDescription, createdBy, createdByName, createdAt}
    // GET /api/workflows/{id}/versions/{versionId} → data.{id, versionNumber, publishDescription,
    //   createdBy, createdByName, createdAt, versionStatus('published'), dslContent(JSON 字符串)}
    versionDetail: { method: 'GET', path: '/api/workflows/{id}/versions/{versionId}' },
    // 工作流列表 GET /api/workflows 查询参数（2026-11-21 实测 + bundle 逆向 SSe）：
    //   pageNum/pageSize/category(1=workflow 2=chatbot 3=subagent)/folderId/includeDescendants/
    //   name(关键词)/tagIds/sortBy/sortDir/scope/anomalyWindow；data.{records,total,size,current,pages}
    //   记录: {id, workflowCode, name, description, icon, category, folderId, favorite, folderPath,
    //   visibility, status, publishedVersion, createdBy, creatorName, createdAt, updatedAt,
    //   tags:[{id,name,color}], abnormalCount, lastRunStatus, lastRunAt}
    // 删除工作流【待确认】：与 getWorkflow 同资源（/api/workflows/{id}）用 DELETE，普通模式“删除结果”勾选时调用；
    // 若现场删除接口路径/方法不同，只需改这里。
    deleteWorkflow: { method: 'DELETE', path: '/api/workflows/{id}' },
    // 构建模块：调试与人工节点续跑【依据《AgentFlow 构建方法总结》现场实测记录；响应为 SSE 流】
    debug: { method: 'POST', path: '/api/workflows/debug' },
    resume: { method: 'POST', path: '/api/chatbot/conversations/resume' },
    apiConfigs: {
      create: { method: 'POST', path: '/api/api-configs' },
      list: { method: 'GET', path: '/api/api-configs' },
      get: { method: 'GET', path: '/api/api-configs/{id}' },
    },
    llmConfigs: {
      create: { method: 'POST', path: '/api/llm-configs' },
      list: { method: 'GET', path: '/api/llm-configs' },
      get: { method: 'GET', path: '/api/llm-configs/{id}' },
      // 编辑回显：2026-11-21 从 2.0 前端 bundle 逆向（F8 → GET /api/llm-configs/{id}/edit）。
      // 与 get 不同，该接口返回未掩码的 apiKey，仅允许服务端在“按配置直连模型推理”时读取，
      // 禁止转发前端、禁止写入日志或落盘。
      edit: { method: 'GET', path: '/api/llm-configs/{id}/edit' },
      // 更新/删除【待确认】：2.0 平台 /llm 页面提供编辑、删除，接口路径与方法未经现场抓包确认，按 REST 惯例推断。
      // 连通测试：2026-11-21 从 2.0 前端 bundle（/assets/index-BL0uvwQa.js）逆向实测，
      //   真实路径为 POST /api/llm-configs/{id}/test-connection，无请求体（旧推断的 /test 会返回 404）。
      update: { method: 'PUT', path: '/api/llm-configs/{id}' },
      delete: { method: 'DELETE', path: '/api/llm-configs/{id}' },
      test: { method: 'POST', path: '/api/llm-configs/{id}/test-connection' },
    },
    serviceAddresses: { list: { method: 'GET', path: '/api/service-addresses' } }, // 【以实际为准】
    // 文件夹树：2026-11-21 真实环境 1881 实测（scripts/probe-folders.ts）：
    // GET /api/folders/tree 无参返回全部文件夹（顶层数组，含子项时带 children）；
    // category 为数字枚举 1=workflow 2=chatbot 3=subagent，可作查询参数过滤；传字符串会返回业务码 999。
    // 文件夹对象: {id,name,category,parentId,childFolderCount,workflowCount,directWorkflowCount,...}
    folders: {
      tree: { method: 'GET', path: '/api/folders/tree' },
    },
    // 工作流归入文件夹（来源：真实前端 bundle /assets/index-BL0uvwQa.js 逆向 wX，body {folderId}）
    setWorkflowFolder: { method: 'PUT', path: '/api/workflows/{id}/folder' },
    // 标签：2026-11-21 真实前端 bundle /assets/index-BL0uvwQa.js 逆向实测（nx/LH/QH）：
    // GET /api/tags 列表（对象 {id,name,color}）；POST /api/tags body {name,color} 新建；
    // PUT /api/tags/{id} 修改 / DELETE /api/tags/{id} 删除；
    // PUT /api/tags/workflow/{workflowId} body {tagIds:[...]} 设置工作流标签（创建工作流时也可直接带 tagIds）。
    // color 枚举（8 色）：blue #3B82F6 / green #22C55E / red #EF4444 / yellow #EAB308 /
    //   purple #A855F7 / pink #EC4899 / orange #F97316 / cyan #06B6D4
    tags: {
      list: { method: 'GET', path: '/api/tags' },
      create: { method: 'POST', path: '/api/tags' },
      setWorkflowTags: { method: 'PUT', path: '/api/tags/workflow/{id}' },
    },
    // 创建工作流 POST /api/workflows 请求体字段（2026-11-21 bundle 逆向实测）：
    // {name, workflowCode, description(≤200), icon/iconFileId, category, folderId, tagIds[], visibility(0私有/1共享)}
    apiCategories: { list: { method: 'GET', path: '/api/api-categories' } },
  },
  // 2.0 业务错误也返回 HTTP 200：body.code 200/400/999/401 判定成败
  bizCodes: { ok: 200, paramErr: 400, sysErr: 999, unauth: 401 },
  // 1.0 → 2.0 节点类型映射
  nodeMap: {
    StartNode: 'start',
    EndNode: 'end',
    ApiNode: 'api',
    ModelNode: 'llm',
    ScriptNode: 'script',
    SubProcessNode: 'sub_workflow',
    GatewayNode: 'parallel',
    parallel: 'parallel',
    aggregate: 'aggregate',
    JudgeNode: 'condition',
    KnowledgeNode: 'knowledge',
    PluginNode: 'toolset',
    // 2.0 节点面板新类型自映射（导入 2.0 原生 DSL 时按原类型保留）
    intent: 'intent',
    react: 'react',
    webhook: 'webhook',
    cron: 'cron',
  } as Record<string, string>,
  // 2.0 各节点输出字段名约定
  outputs: {
    script: 'response',
    api: 'body',
    llm: 'result',
    sub_workflow: 'result',
    loop: 'result',
    // 以下输出字段名未经现场抓包，按平台惯例给出，发布后需在 2.0 画布核对【待确认】
    intent: 'result',
    react: 'result',
    parallel: 'result',
    aggregate: 'result',
  } as Record<string, string>,
  // 2.0 节点面板契约（2026-11-21 真实前端 bundle /assets/index-BL0uvwQa.js 逆向实测，17 种节点类型）：
  // 字段 {type,label,category,categoryLabel,color,targetHandles,sourceHandles}；targetHandles=0 表示入口节点（无入边）。
  // basic 基础节点：start 开始 #22c55e(0/1) · end 结束 #ef4444(1/0)
  // trigger 触发器：webhook #10b981(0/1) · cron 定时触发 #10b981(0/1) —— 替代开始节点作为工作流入口
  // flow-control 流程控制：condition 条件 #f59e0b(1/3) · loop 循环(1/1) · parallel 并行(1/3) · aggregate 聚合(1/1) · sub_workflow 子流程(1/1)
  // ai AI 能力：llm #8b5cf6(1/1) · intent 意图分类(1/1) · react ReAct(1/1)
  // integration 集成：api/script/human/doc_render #3b82f6(1/1) · reply 消息回复 #10b981(1/1)
  nodePalette: {
    start: { type: 'start', label: '开始', category: 'basic', categoryLabel: '基础节点', color: '#22c55e', targetHandles: 0, sourceHandles: 1 },
    end: { type: 'end', label: '结束', category: 'basic', categoryLabel: '基础节点', color: '#ef4444', targetHandles: 1, sourceHandles: 0 },
    webhook: { type: 'webhook', label: 'Webhook', category: 'trigger', categoryLabel: '触发器', color: '#10b981', targetHandles: 0, sourceHandles: 1 },
    cron: { type: 'cron', label: '定时触发', category: 'trigger', categoryLabel: '触发器', color: '#10b981', targetHandles: 0, sourceHandles: 1 },
    condition: { type: 'condition', label: '条件', category: 'flow-control', categoryLabel: '流程控制', color: '#f59e0b', targetHandles: 1, sourceHandles: 3 },
    loop: { type: 'loop', label: '循环', category: 'flow-control', categoryLabel: '流程控制', color: '#f59e0b', targetHandles: 1, sourceHandles: 1 },
    parallel: { type: 'parallel', label: '并行', category: 'flow-control', categoryLabel: '流程控制', color: '#f59e0b', targetHandles: 1, sourceHandles: 3 },
    aggregate: { type: 'aggregate', label: '聚合', category: 'flow-control', categoryLabel: '流程控制', color: '#f59e0b', targetHandles: 1, sourceHandles: 1 },
    sub_workflow: { type: 'sub_workflow', label: '子流程', category: 'flow-control', categoryLabel: '流程控制', color: '#f59e0b', targetHandles: 1, sourceHandles: 1 },
    llm: { type: 'llm', label: 'LLM', category: 'ai', categoryLabel: 'AI 能力', color: '#8b5cf6', targetHandles: 1, sourceHandles: 1 },
    intent: { type: 'intent', label: '意图分类', category: 'ai', categoryLabel: 'AI 能力', color: '#8b5cf6', targetHandles: 1, sourceHandles: 1 },
    react: { type: 'react', label: 'ReAct', category: 'ai', categoryLabel: 'AI 能力', color: '#8b5cf6', targetHandles: 1, sourceHandles: 1 },
    api: { type: 'api', label: 'API', category: 'integration', categoryLabel: '集成', color: '#3b82f6', targetHandles: 1, sourceHandles: 1 },
    script: { type: 'script', label: '脚本', category: 'integration', categoryLabel: '集成', color: '#3b82f6', targetHandles: 1, sourceHandles: 1 },
    human: { type: 'human', label: '人工交互', category: 'integration', categoryLabel: '集成', color: '#3b82f6', targetHandles: 1, sourceHandles: 1 },
    doc_render: { type: 'doc_render', label: '文书渲染', category: 'integration', categoryLabel: '集成', color: '#3b82f6', targetHandles: 1, sourceHandles: 1 },
    reply: { type: 'reply', label: '消息回复', category: 'integration', categoryLabel: '集成', color: '#10b981', targetHandles: 1, sourceHandles: 1 },
  } as Record<string, { type: string; label: string; category: string; categoryLabel: string; color: string; targetHandles: number; sourceHandles: number }>,
  // 面板可用性（2026-11-21 用户提供的真实节点面板截图对照）：
  // Chatbot 面板：start | condition/loop/parallel/aggregate/sub_workflow | llm/intent/react | api/script/human/doc_render/reply（无 end/触发器）
  // WorkFlow 面板：start/end | webhook/cron | condition/loop/parallel/aggregate/sub_workflow | llm/intent/react | api/script（无 human/doc_render/reply）
  // SubAgent 面板截图未提供，按 WorkFlow 规则处理。
  nodeAvailability: {
    chatbot: ['start', 'condition', 'loop', 'parallel', 'aggregate', 'sub_workflow', 'llm', 'intent', 'react', 'api', 'script', 'human', 'doc_render', 'reply'],
    workflow: ['start', 'end', 'webhook', 'cron', 'condition', 'loop', 'parallel', 'aggregate', 'sub_workflow', 'llm', 'intent', 'react', 'api', 'script'],
  } as Record<string, string[]>,
};

// 1.0 类型前缀（用于 id 生成时去前缀）
export const NODE_TYPE_PREFIX = /^[A-Za-z]+_?/;

// 运行接口占位变量
export const RUN_PLACEHOLDERS = ['${workflowId}', '${workflowCode}', '${inputs}', '${versionId}'];

// 运行接口候选示例（README 说明，不硬编码）
export const RUN_TEMPLATE_CANDIDATES = {
  v20: [
    { label: '示例：工作流运行接口（待确认）', method: 'POST', path: '/api/workflows/${workflowId}/run', body: '{"inputs": ${inputs}}', responsePath: 'data' },
  ],
  v10: [
    { label: '示例：1.0 流程运行接口（待确认）', method: 'POST', path: '/bpm/aiBpmModel/run', body: '{"flowId": "${workflowId}", "params": ${inputs}}', responsePath: 'result.data' },
  ],
};

// 默认配置（来自人工操作文档「输入参数 A」）
export const DEFAULT_SETTINGS = {
  envLabel: '192.168.1.117 现场环境',
  sys10: {
    frontendUrl: 'http://192.168.1.117:27011',
    backendUrl: 'http://192.168.1.117:27010',
    username: 'admin',
    password: 'llm@Weique360',
  },
  sys20: {
    url: 'http://192.168.1.117:1881',
    username: 'admin',
    password: 'admin123',
    defaultServiceAddressId: '2116503638029217793',
  },
  run10: {
    method: 'POST',
    pathTemplate: '/bpm/aiBpmModel/run',
    bodyTemplate: '{"flowId": "${workflowId}", "params": ${inputs}}',
    headersTemplate: '{}',
    responsePath: 'result.data',
  },
  run20: {
    method: 'POST',
    pathTemplate: '/api/workflows/${workflowId}/run',
    bodyTemplate: '{"inputs": ${inputs}}',
    headersTemplate: '{}',
    responsePath: 'data',
  },
  general: {
    timeoutMs: 30000,
    retries: 2,
    concurrency: 2,
    compareSequential: true,
  },
  // 1.0 模型 → 2.0 模型匹配（迁移时 LLM 节点自动替换；在「系统配置」页维护）
  llmMap: [],
  // 默认模型（2.0 LLM 配置 id；模型节点管理页可「设为默认」，AgentFlow 对话构建默认选择）
  llmDefaultId: '',
};

export const PASSWORD_MASK = '•••••••';

/**
 * 开发/自动化测试用的内置仿真环境。
 * 仅当进程以 WMC_MOCK=1 启动时启用；正式环境不提供任何开关，避免误用模拟数据。
 */
export const isMockMode = (): boolean => process.env.WMC_MOCK === '1';
