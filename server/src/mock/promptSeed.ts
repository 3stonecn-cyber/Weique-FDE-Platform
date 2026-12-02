// Mock 仿真数据：2.0「提示词版本」采集所需的工作流/版本/DSL（真实信封形状）
// 真实契约见 server/src/promptCollect.ts 头部注释；此处字段名与真实 1881 实测一致。
// 提示词内容为演示用合成数据，跨版本演化便于验证 diff 与变更跟踪。

export interface MockPromptVersion {
  id: string;
  versionNumber: number;
  publishDescription: string;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  versionStatus: 'published';
  dslContent: string;
}

export interface MockPromptFlow {
  id: string;
  workflowCode: string;
  name: string;
  description: string;
  icon: string;
  category: number;
  folderId: string | null;
  favorite: boolean;
  folderPath: string | null;
  visibility: number;
  status: number;
  publishedVersion: number;
  createdBy: number;
  creatorName: string;
  createdAt: string;
  updatedAt: string;
  tags: Array<{ id: string; name: string; color: string }>;
  versions: MockPromptVersion[];
}

const mkLlm = (id: string, name: string, model: string, system: string, user: string) => ({
  id,
  type: 'llm',
  name,
  position: { x: 0, y: 0 },
  data: { model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] },
});

const mkDsl = (nodes: any[]) => JSON.stringify({
  nodes: [
    { id: 'start', type: 'start', name: '开始', position: { x: 0, y: -100 }, data: { inputs: [] } },
    ...nodes,
    { id: 'end', type: 'end', name: '结束', position: { x: 0, y: 100 }, data: {} },
  ],
  edges: [],
  globalVariables: [],
  metadata: { viewport: { x: 0, y: 0, zoom: 1 } },
});

const MODEL_A = 'mock-model-deepseek';
const MODEL_B = 'mock-model-qwen';

/** 争议焦点审查（多 LLM 节点，跨版本演化：v2 改规则、v3 改 user、v4 新增焦点组D） */
function flowZyjdsc(): MockPromptFlow {
  const sysA1 = '你是卷宗结构化审查助手。只整理输入中可核验的裁判和申请书，不作新的法律判断。\n\n只核对 requiredIssues 中接口已返回的焦点与关联事实。key 和 facts[].key 是内部配对编号，必须原样使用。\n输出使用逐行记录格式，每行只写一条记录。';
  const sysA2 = '你是卷宗结构化审查助手。只整理输入中可核验的裁判和申请书，不作新的法律判断。\n\n只核对 requiredIssues 中接口已返回的焦点与关联事实。key 和 facts[].key 是内部配对编号，必须原样使用。严禁发现、新增、合并或改写接口焦点和事实。\n输出使用逐行记录格式，每行只写一条记录。';
  const sysA3 = sysA2 + '\n\n输出前检查每种记录列数：I=3、A=4、F=5、C=5、T=4、R=5、E=12、Q=6、X=5。X 最后一列必须是已采用的真实 refs。';
  const userA1 = '${script-tj-zyjdsc-a.modelInputA}\n请按规则输出审查记录。';
  const userA2 = '${script-tj-zyjdsc-a.modelInputA}\n请按规则输出审查记录，未命中焦点时输出 EMPTY。';
  const v1 = (_n: number) => mkDsl([
    mkLlm('llm-tj-zyjdsc-a', '审查焦点组A', MODEL_A, sysA1, userA1),
    mkLlm('llm-tj-zyjdsc-b', '审查焦点组B', MODEL_A, sysA1, userA1),
    mkLlm('llm-tj-zyjdsc-c', '审查焦点组C', MODEL_A, sysA1, userA1),
  ]);
  const v2 = (_n: number) => mkDsl([
    mkLlm('llm-tj-zyjdsc-a', '审查焦点组A', MODEL_A, sysA2, userA1),
    mkLlm('llm-tj-zyjdsc-b', '审查焦点组B', MODEL_A, sysA2, userA1),
    mkLlm('llm-tj-zyjdsc-c', '审查焦点组C', MODEL_A, sysA2, userA1),
  ]);
  const v3 = (_n: number) => mkDsl([
    mkLlm('llm-tj-zyjdsc-a', '审查焦点组A', MODEL_A, sysA3, userA2),
    mkLlm('llm-tj-zyjdsc-b', '审查焦点组B', MODEL_A, sysA3, userA2),
    mkLlm('llm-tj-zyjdsc-c', '审查焦点组C', MODEL_A, sysA3, userA2),
  ]);
  const v4 = (_n: number) => mkDsl([
    mkLlm('llm-tj-zyjdsc-a', '审查焦点组A', MODEL_A, sysA3, userA2),
    mkLlm('llm-tj-zyjdsc-b', '审查焦点组B', MODEL_A, sysA3, userA2),
    mkLlm('llm-tj-zyjdsc-c', '审查焦点组C', MODEL_A, sysA3, userA2),
    mkLlm('llm-tj-zyjdsc-d', '审查焦点组D', MODEL_B, '你是争议焦点复核助手。仅复核焦点组 D 的输出格式与引用编号一致性。', '${script-tj-zyjdsc-d.modelInputD}'),
  ]);
  return {
    id: 'pw-wf-zyjdsc', workflowCode: 'zyjdsc', name: '争议焦点审查',
    description: '【联调假数据】对裁判文书与监督申请按争议焦点分组审查，输出结构化核对记录。',
    icon: 'workflow', category: 1, folderId: 'folder-2', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 4, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-04 13:55:34', updatedAt: '2026-11-21 02:22:29',
    tags: [{ id: 'tag-tj', name: '天津-通用', color: 'cyan' }],
    versions: [
      { id: 'pw-ver-zyjdsc-1', versionNumber: 1, publishDescription: '初始版本：三个焦点组并行审查', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-04 14:02:10', versionStatus: 'published', dslContent: v1(1) },
      { id: 'pw-ver-zyjdsc-2', versionNumber: 2, publishDescription: '系统提示词补充「严禁发现、新增、合并或改写接口焦点和事实」约束', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-10 09:31:44', versionStatus: 'published', dslContent: v2(2) },
      { id: 'pw-ver-zyjdsc-3', versionNumber: 3, publishDescription: '输出列数自检规则 + user 提示词未命中焦点时输出 EMPTY', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-15 16:20:05', versionStatus: 'published', dslContent: v3(3) },
      { id: 'pw-ver-zyjdsc-4', versionNumber: 4, publishDescription: '新增审查焦点组D（复核格式与引用一致性，独立模型）', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-20 17:46:19', versionStatus: 'published', dslContent: v4(4) },
    ],
  };
}

/** 经审查认定的事实（单 LLM 节点，system 跨版本改写） */
function flowScrd(): MockPromptFlow {
  const s1 = '你是民事检察审查认定的草稿整理助手。只根据本次输入的两类业务记录完成指定栏目，输出供办案人员复核的候选草稿。\n输入 sourceJson 含 inputStates 和 records。';
  const s2 = '你是民事检察审查认定的草稿整理助手。只根据本次输入的两类业务记录完成指定栏目，输出供办案人员复核的候选草稿。不得新增输入之外的认定内容。\n输入 sourceJson 含 inputStates 和 records。';
  const s3 = s2 + '\n如 factConsistency 为 true，需与裁判文书逐项比对一致性；false 或省略时仅处理原审查记录及反馈。';
  return {
    id: 'pw-wf-scrd', workflowCode: 'scrd_scrdss', name: '经审查认定的事实',
    description: '【联调假数据】汇总审查记录生成「经审查认定的事实」候选草稿。',
    icon: 'workflow', category: 1, folderId: 'folder-2', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 3, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-05 10:11:20', updatedAt: '2026-11-21 02:21:42',
    tags: [], versions: [
      { id: 'pw-ver-scrd-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-05 10:20:01', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-tj-scrd', '生成经审查认定的事实草稿', MODEL_A, s1, '根据以下本次显式传入业务数据完成指定栏目。\n${prepare-tj-scrd.sourceJson}')]) },
      { id: 'pw-ver-scrd-2', versionNumber: 2, publishDescription: '补充「不得新增输入之外的认定内容」约束', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-12 11:40:33', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-tj-scrd', '生成经审查认定的事实草稿', MODEL_A, s2, '根据以下本次显式传入业务数据完成指定栏目。\n${prepare-tj-scrd.sourceJson}')]) },
      { id: 'pw-ver-scrd-3', versionNumber: 3, publishDescription: '兼容原入参，factConsistency 改为可选布尔值', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-20 17:46:19', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-tj-scrd', '生成经审查认定的事实草稿', MODEL_A, s3, '根据以下本次显式传入业务数据完成指定栏目。\n${prepare-tj-scrd.sourceJson}')]) },
    ],
  };
}

/** 文书校验（单版本，验证「首版本」展示） */
function flowWsjy(): MockPromptFlow {
  return {
    id: 'pw-wf-wsjy', workflowCode: 'wsjy_zjsj', name: '文书校验助手',
    description: '【联调假数据】对生成文书做格式与要素校验。',
    icon: 'workflow', category: 1, folderId: 'folder-3', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 1, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-08 08:30:00', updatedAt: '2026-11-08 08:30:00',
    tags: [{ id: 'tag-jx', name: '减刑', color: 'purple' }],
    versions: [
      { id: 'pw-ver-wsjy-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-08 08:35:12', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-wsjy', '文书校验', MODEL_B, '你是法律文书校验助手。逐项检查格式、当事人名称、案号与日期的一致性。', '请校验：\n${doc-render-wsjy.doc}')]) },
    ],
  };
}

/** 行刑反向衔接（user 提示词演化） */
function flowXzhx(): MockPromptFlow {
  const u1 = '请审查：${script-xzhx.input}';
  const u2 = '请审查：${script-xzhx.input}\n输出格式：问题清单（编号 + 问题 + 依据 + 建议）。';
  return {
    id: 'pw-wf-xzhx', workflowCode: 'xzhx_sc', name: '行刑反向衔接审查',
    description: '【联调假数据】行刑反向衔接线索审查。',
    icon: 'workflow', category: 1, folderId: 'folder-1', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 2, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-06 14:00:00', updatedAt: '2026-11-14 10:00:00',
    tags: [{ id: 'tag-xzfx', name: '行刑反向衔接', color: 'orange' }],
    versions: [
      { id: 'pw-ver-xzhx-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-06 14:10:00', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-xzhx', '线索审查', MODEL_B, '你是行刑反向衔接线索审查助手。识别可衔接的刑罚执行与行政处罚线索。', u1)]) },
      { id: 'pw-ver-xzhx-2', versionNumber: 2, publishDescription: '输出改为问题清单格式', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-14 10:05:00', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-xzhx', '线索审查', MODEL_B, '你是行刑反向衔接线索审查助手。识别可衔接的刑罚执行与行政处罚线索。', u2)]) },
    ],
  };
}

/** 对话办案助手（chatbot，双 LLM 节点演化） */
function flowCbDhfa(): MockPromptFlow {
  const sys1 = '你是检察办案助手。回答需引用输入卷宗中的事实，不得虚构。';
  const sys2 = '你是检察办案助手。回答需引用输入卷宗中的事实，不得虚构。涉及法律适用时注明依据条款。';
  const sys3 = sys2 + '\n用户要求查看具体文书时，给出文书编号与页码。';
  return {
    id: 'pw-cb-dhfa', workflowCode: 'dhfa_bans', name: '对话办案助手',
    description: '【联调假数据】卷宗问答对话应用。',
    icon: 'chatbot', category: 2, folderId: 'folder-4', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 3, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-07 09:00:00', updatedAt: '2026-11-19 15:30:00',
    tags: [{ id: 'tag-ban', name: '办案任务', color: 'red' }],
    versions: [
      { id: 'pw-ver-dhfa-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-07 09:10:00', versionStatus: 'published', dslContent: mkDsl([
        mkLlm('llm-dhfa-intent', '意图识别', MODEL_B, '你负责识别用户意图，输出 intent 与参数 JSON。', '${start-dhfa.question}'),
        mkLlm('llm-dhfa-answer', '生成回答', MODEL_A, sys1, '问题：${start-dhfa.question}\n卷宗：${api-dhfa-jz.body}'),
      ]) },
      { id: 'pw-ver-dhfa-2', versionNumber: 2, publishDescription: '回答提示词补充法律依据要求', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-12 17:20:00', versionStatus: 'published', dslContent: mkDsl([
        mkLlm('llm-dhfa-intent', '意图识别', MODEL_B, '你负责识别用户意图，输出 intent 与参数 JSON。', '${start-dhfa.question}'),
        mkLlm('llm-dhfa-answer', '生成回答', MODEL_A, sys2, '问题：${start-dhfa.question}\n卷宗：${api-dhfa-jz.body}'),
      ]) },
      { id: 'pw-ver-dhfa-3', versionNumber: 3, publishDescription: '文书引用补充编号与页码', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-19 15:40:00', versionStatus: 'published', dslContent: mkDsl([
        mkLlm('llm-dhfa-intent', '意图识别', MODEL_B, '你负责识别用户意图，输出 intent 与参数 JSON。', '${start-dhfa.question}'),
        mkLlm('llm-dhfa-answer', '生成回答', MODEL_A, sys3, '问题：${start-dhfa.question}\n卷宗：${api-dhfa-jz.body}'),
      ]) },
    ],
  };
}

/** 答疑资料机器人（chatbot，单版本） */
function flowCbDyzl(): MockPromptFlow {
  return {
    id: 'pw-cb-dyzl', workflowCode: 'dyzl_jq', name: '答疑资料机器人',
    description: '【联调假数据】常见问题答疑。',
    icon: 'chatbot', category: 2, folderId: 'folder-4', favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 1, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-09 10:00:00', updatedAt: '2026-11-09 10:00:00',
    tags: [], versions: [
      { id: 'pw-ver-dyzl-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-09 10:05:00', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-dyzl', '答疑生成', MODEL_B, '你是检察业务答疑助手。回答简洁准确，不清楚时明确说明。', '${start-dyzl.question}')]) },
    ],
  };
}

/** 未分组对话（folderId=null，验证「未分组」展示） */
function flowCbWfz(): MockPromptFlow {
  return {
    id: 'pw-cb-wfz', workflowCode: 'wfz_dh', name: '未分组对话应用',
    description: '【联调假数据】未归入文件夹的对话应用。',
    icon: 'chatbot', category: 2, folderId: null, favorite: false, folderPath: null,
    visibility: 0, status: 1, publishedVersion: 2, createdBy: 1, creatorName: 'admin',
    createdAt: '2026-11-10 11:00:00', updatedAt: '2026-11-16 09:00:00',
    tags: [], versions: [
      { id: 'pw-ver-wfz-1', versionNumber: 1, publishDescription: '初始版本', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-10 11:05:00', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-wfz', '应答', MODEL_B, '你是通用应答助手。', '${start-wfz.question}')]) },
      { id: 'pw-ver-wfz-2', versionNumber: 2, publishDescription: '语气调整', createdBy: 1, createdByName: 'admin', createdAt: '2026-11-16 09:05:00', versionStatus: 'published', dslContent: mkDsl([mkLlm('llm-wfz', '应答', MODEL_B, '你是通用应答助手。语气亲和、专业。', '${start-wfz.question}')]) },
    ],
  };
}

export function buildPromptFlows(): MockPromptFlow[] {
  return [flowZyjdsc(), flowScrd(), flowWsjy(), flowXzhx(), flowCbDhfa(), flowCbDyzl(), flowCbWfz()];
}
