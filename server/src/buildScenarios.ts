// ============================================================
// 场景蓝图编译器（确定性模板编译的场景扩展）
//  - 大模型上下文较小，长脚本/长提示词/法律条文不适合由模型逐字生成；
//    模型只负责识别场景与业务参数，场景蓝图负责产出经过现场验收的完整节点图。
//  - legal-doc-desense：公检法卷宗材料脱敏
//    数据来源：2026-11-21 抓取 2.0 真实工作流 test03_pxl_1（id 2120433755786227713）
//    已发布 v6（id 2120443942756593665）dslContent，与用户提供的 DSL 逐节点比对一致
//    （仅修正 llm-identify 用户提示词中 ${script-regex.masked}/ 的多余斜杠）。
//  - prosecution-review：起诉书 AI 质量评查
//    数据来源：用户提供的 Test01_PXL 真实工作流 DSL，10 节点/9 边原样内嵌。
//  - interrogation-outline：检察院讯问提纲生成（19 节点）
//  - material-opt：材料文书优化
//    数据来源：2026-11-21 抓取 2.0 真实工作流 test06_pxl_2（id 2124039233799892994）
//    11 节点/10 边，含「附件/文本」双输入场景、人工意图确认、标记格式 LLM 输出、doc_render。
//  - 依赖对象（OCR 子流程/文书模板/模型）默认沿用现场已验证值，可按需覆盖：
//    requirement.scenarioConfig.{ocr*, docTemplateId, reportTemplateId, originalTemplateId, materialOptTemplateId}
//    或 requirement.model
// ============================================================
import type { BuildRequirement } from './types';
import { PROSECUTION_REVIEW_TEMPLATE } from './buildScenariosProsecution';
import { INTERROGATION_TEMPLATE } from './buildScenariosInterrogation';
import { MATERIAL_OPT_TEMPLATE } from './buildScenariosMaterialOpt';

export const LEGAL_DESENSE_SCENARIO = 'legal-doc-desense';
export const PROSECUTION_REVIEW_SCENARIO = 'prosecution-review';
export const INTERROGATION_OUTLINE_SCENARIO = 'interrogation-outline';
export const MATERIAL_OPT_SCENARIO = 'material-opt';

/** 场景可覆盖的现场依赖（默认值来自已验收工作流，避免臆造） */
export interface ScenarioConfig {
  ocrWorkflowId?: string | null;
  ocrVersionId?: string | null;
  ocrVersionNumber?: number | null;
  ocrWorkflowName?: string | null;
  docTemplateId?: string | null;
  /** 起诉书评查：评查报告模板 id（缺省用 reportTemplateId / 现场默认值） */
  reportTemplateId?: string | null;
  /** 起诉书评查：起诉书原文排版模板 id */
  originalTemplateId?: string | null;
  /** 讯问提纲：提纲文书模板 id（缺省用现场创建的「讯问提纲（生成）」） */
  outlineTemplateId?: string | null;
  /** 材料文书优化：输出文书模板 id（缺省用现场创建的「材料文书优化模板」） */
  materialOptTemplateId?: string | null;
}

/** 默认依赖：2.0 现场真实存在（test03_pxl_1 v6 / Test01_PXL 引用） */
export const SCENARIO_DEFAULTS = {
  ocrWorkflowId: '2110617518405574657',
  ocrVersionId: '2110909021124288513',
  ocrVersionNumber: 8,
  ocrWorkflowName: 'artoo-获取文件ocr',
  docTemplateId: '2120433317535985665',
  reviewReportTemplateId: '2119983899057762306',
  originalTemplateId: '2120414260568961025',
  outlineTemplateId: '2124000566662311937',
  materialOptTemplateId: '2124039233216884737',
};

export interface ScenarioDef {
  id: string;
  name: string;
  keywords: RegExp;
  /** 需求层步骤（与生成的节点一一对应，便于表单核对） */
  steps: Array<{ id: string; title: string; kind: string; detail: string }>;
  inputs: Array<{ name: string; type: string; required: boolean; description?: string }>;
  interactions: BuildRequirement['interactions'];
  outputs: Array<{ name: string; description?: string }>;
  capabilities: string[];
  /** 验证用代表性输入（长耗时场景只跑 1 个用例，避免 3× 重复调用） */
  verifySample?: string;
  /** 场景验证断言（默认合并进需求 expect） */
  verifyExpect?: Record<string, string>;
}

export const SCENARIOS: ScenarioDef[] = [
  {
    id: LEGAL_DESENSE_SCENARIO,
    name: '公检法卷宗材料脱敏',
    keywords: /公检法|卷宗|案卷|司法文书|裁判文书/,
    inputs: [
      { name: 'query', type: 'string', required: true, description: '用户提问；可直接粘贴待脱敏正文' },
      { name: 'fileIds', type: 'array', required: false, description: '附件ID列表（doc/docx/pdf/txt）' },
    ],
    steps: [
      { id: 's1', title: '逐附件读取OCR', kind: 'loop', detail: '遍历 fileIds 调用 OCR 子流程，无附件时跳过' },
      { id: 's2', title: '合并材料', kind: 'script', detail: '合并附件OCR与用户粘贴文本，判断材料是否可用' },
      { id: 's3', title: '材料是否可用', kind: 'judge', detail: '无材料时提示补充，避免空跑' },
      { id: 's4', title: '需求确认', kind: 'manual', detail: '人工确认材料来源/预览、脱敏强度、保留词与补充词' },
      { id: 's5', title: '规则预脱敏', kind: 'script', detail: '正则处理身份证/手机号/固话/邮箱/银行卡/车牌' },
      { id: 's6', title: '语义实体识别', kind: 'analyze', detail: '大模型识别姓名/单位/地点/住址/案号等直接标识信息' },
      { id: 's7', title: '合并替换与小结', kind: 'script', detail: '按类别替换、生成明细/统计/结论/文件名' },
      { id: 's8', title: '脱敏小结', kind: 'reply', detail: '固定输出法律依据（法释〔2016〕19号、个人信息保护法）+ 明细 + 结论提醒' },
      { id: 's9', title: '渲染脱敏文件', kind: 'render', detail: '按源文件模板渲染，可在会话在线编辑器查看' },
      { id: 's10', title: '定稿回复', kind: 'reply', detail: '提示人工复核、原件保留、脱敏不可还原' },
    ],
    interactions: [
      {
        title: '需求确认',
        fields: [
          { label: '材料来源', code: 'srcView', type: 'DISPLAY', required: false },
          { label: '材料预览（前200字）', code: 'preview', type: 'DISPLAY', required: false },
          {
            label: '脱敏强度', code: 'strength', type: 'SELECT', required: false, options: [
              { label: '标准脱敏（姓名/单位/地点代称 + 号码遮蔽）', value: 'standard' },
              { label: '严格脱敏（含案号，代称更彻底）', value: 'strict' },
              { label: '仅标识类（只处理证件号/号码/账号）', value: 'minimal' },
            ],
          },
          { label: '需保留（不得脱敏）的词', code: 'keepWords', type: 'TEXTAREA', required: false },
          { label: '需补充脱敏的词或说明', code: 'addWords', type: 'TEXTAREA', required: false },
        ],
      },
    ],
    outputs: [
      { name: 'file', description: '脱敏后的文件（按源文件排版渲染，会话内在线编辑器呈现）' },
      { name: 'summary', description: '脱敏小结（法律依据/明细分项/结论与提醒）' },
    ],
    capabilities: ['附件OCR', '人工确认', '规则脱敏', '大模型实体识别', '文书渲染', '法律依据'],
  },
  {
    id: PROSECUTION_REVIEW_SCENARIO,
    name: '起诉书 AI 质量评查',
    keywords: /起诉书|公诉文书/,
    inputs: [
      { name: 'fileIds', type: 'array', required: true, description: '用户上传的起诉书附件（doc/docx/pdf，OCR 取正文）' },
      { name: 'query', type: 'string', required: false, description: '附加文本指令或评查要求（可为空）' },
    ],
    steps: [
      { id: 's1', title: '用户输入', kind: 'start', detail: '接收起诉书附件或附加文本指令' },
      { id: 's2', title: '明确评查意图', kind: 'manual', detail: '人工确认案件编号、补充说明/重点关注、评查范围' },
      { id: 's3', title: '进度提示', kind: 'reply', detail: '告知正在读取附件并逐条评查，预计 1-2 分钟' },
      { id: 's4', title: '逐附件读取OCR', kind: 'loop', detail: '遍历 fileIds 调用 OCR 子流程提取起诉书正文' },
      { id: 's5', title: '合并附件正文', kind: 'script', detail: '合并多个附件 OCR 结果；无附件时回退用户附加文本' },
      { id: 's6', title: '起诉书评查', kind: 'analyze', detail: '按 54 条规范指引 + 七大模块 + 全文一致性评查，流式输出 Markdown 报告' },
      { id: 's7', title: '整理评查结果', kind: 'script', detail: '解析评分、七模块修改对照表、原文排版字段，生成两套文书变量' },
      { id: 's8', title: '渲染评查报告', kind: 'render', detail: '按评查报告模板渲染（评分表、三列修改对照表）' },
      { id: 's9', title: '生成起诉书原文', kind: 'render', detail: '按正式排版模板渲染起诉书原文（标题/文号/正文/落款/附件）' },
      { id: 's10', title: '结束回复', kind: 'reply', detail: '提示两份文件已生成，可在会话在线编辑器中查看' },
    ],
    interactions: [
      {
        title: '明确评查意图',
        fields: [
          { label: '案件编号（可选）', code: 'caseNo', type: 'INPUT', required: false },
          { label: '补充说明/重点关注（可选）', code: 'extraNote', type: 'TEXTAREA', required: false },
          {
            label: '评查范围', code: 'scope', type: 'SELECT', required: false, options: [
              { label: '完整评查', value: 'full' },
              { label: '仅评查案件事实', value: 'facts' },
            ],
          },
        ],
      },
    ],
    outputs: [
      { name: '评查报告', description: '《起诉书质量评查报告》docx（评分表 + 七模块三列修改对照表）' },
      { name: '起诉书原文', description: '正式排版的起诉书原文 docx（标题/文号/正文/落款/附件）' },
    ],
    capabilities: ['附件OCR', '人工确认', '54条规则评查', '流式Markdown', '百分制评分', '双文书渲染'],
    verifyExpect: { totalScore: '非空', grade: '非空', docName: '非空', s1: '非空' },
    verifySample: `江苏省苏州市人民检察院
起诉书
苏检刑诉〔2026〕88号
被告人张明，男，1990年3月7日出生，汉族，初中文化，无业，住苏州市姑苏区人民路100号。因涉嫌盗窃罪，于2026年5月1日被苏州市公安局姑苏分局刑事拘留，同年6月1日经本院批准逮捕，同日由该局执行逮捕。
本案由苏州市公安局姑苏分局侦查终结，以被告人张明涉嫌盗窃罪，于2026年7月1日向本院移送审查起诉。本院受理后，于2026年7月2日已告知被告人有权委托辩护人和认罪认罚可能导致的法律后果，依法讯问了被告人，审查了全部案件材料。
经依法审查查明：2026年4月30日22时许，被告人张明窜至苏州市姑苏区人民路100号小区，采用技术开锁手段进入被害人李某某家中，窃得现金人民币5000元、手机一部（价值人民币3000元）。案发后，赃款赃物已追回并发还被害人。
上述事实，有被害人陈述、被告人供述、现场勘验笔录、价格鉴定意见等证据证实。
本院认为，被告人张明以非法占有为目的，入户盗窃他人财物，其行为触犯了《中华人民共和国刑法》第二百六十四条，犯罪事实清楚，证据确实、充分，应当以盗窃罪追究其刑事责任。被告人张明认罪认罚，依据《中华人民共和国刑事诉讼法》第十五条的规定，可以从宽处理。根据《中华人民共和国刑事诉讼法》第一百七十六条的规定，提起公诉，请依法判处。
此致
苏州市姑苏区人民法院
检察员：王五
2026年8月1日
附：1. 证据清单一份；2. 被告人张明现羁押于苏州市看守所。`,
  },
  {
    id: INTERROGATION_OUTLINE_SCENARIO,
    name: '检察院讯问提纲生成',
    keywords: /讯问|讯问提纲|讯问笔录/,
    inputs: [
      { name: 'query', type: 'string', required: true, description: '案情、以往笔录片段、讯问要点；可直接粘贴，不强制附件' },
      { name: 'fileIds', type: 'array', required: false, description: '案件基本信息、犯罪事实、以往讯问笔录、证据材料等附件' },
    ],
    steps: [
      { id: 's1', title: '用户输入', kind: 'start', detail: '接收附件或对话内粘贴的案情、笔录片段、讯问要点' },
      { id: 's2', title: '逐附件读取OCR', kind: 'loop', detail: '对上传附件调用 OCR 子流程；无附件时自动跳过' },
      { id: 's3', title: '合并受案材料', kind: 'script', detail: '合并附件 OCR 与对话文本，判断材料是否可用' },
      { id: 's4', title: '材料是否可用', kind: 'judge', detail: '无材料时提示补充，不生成空泛提纲' },
      { id: 's5', title: '受案信息确认', kind: 'manual', detail: '人工确认诉讼阶段、罪名、基本事实、嫌疑人数/清单、分案方式、标注保留' },
      { id: 's6', title: '规范化受案信息', kind: 'script', detail: '解析嫌疑人数、分案方式、标注策略，判断罪名/事实是否完整' },
      { id: 's7', title: '罪名与事实是否完整', kind: 'judge', detail: '罪名或基本事实为空时终止并请求补充' },
      { id: 's8', title: '嫌疑人清单确认', kind: 'manual', detail: '确认清单完整性、是否逐人分别成文；≥2 人时必须逐人核对并补充在逃/另案人员' },
      { id: 's10', title: '矛盾点与印证点梳理', kind: 'analyze', detail: '大模型从材料中提取矛盾点、印证点、事实单元缺口，输出 JSON' },
      { id: 's11', title: '整理双向梳理表', kind: 'script', detail: '生成双向表格、矛盾/印证计数、关键要素缺口与默认确认项' },
      { id: 's12', title: '双向梳理表', kind: 'reply', detail: '在会话中展示表格，供逐项确认' },
      { id: 's13', title: '梳理结果确认', kind: 'manual', detail: '逐项确认纳入/不纳入/补充，补充缺失要素，确认标注保留' },
      { id: 's14', title: '生成讯问提纲', kind: 'analyze', detail: '按讯问顺序生成可直接开口的问题，标注使命/技巧/依据/目的' },
      { id: 's15', title: '生成提纲小结与文书变量', kind: 'script', detail: '统计问题数/矛盾数/印证数/技巧分布，生成概览、固定法律依据与文书变量' },
      { id: 's16', title: '讯问小结', kind: 'reply', detail: '输出固定法律参考、提纲概览、结论与提醒' },
      { id: 's17', title: '渲染讯问提纲文件', kind: 'render', detail: '按「讯问提纲（生成）」模板渲染 docx，会话在线编辑器可查看' },
      { id: 's18', title: '定稿回复', kind: 'reply', detail: '提示核对概览、补充缺口、依法讯问与人工甄别' },
    ],
    interactions: [
      {
        title: '受案信息确认',
        fields: [
          { label: '材料来源', code: 'srcView', type: 'DISPLAY', required: false },
          { label: '材料预览（前300字）', code: 'preview', type: 'DISPLAY', required: false },
          { label: '诉讼阶段', code: 'stage', type: 'SELECT', required: true, options: [{ label: '审查起诉', value: '审查起诉' }, { label: '审查逮捕', value: '审查逮捕' }, { label: '不明确（请补充说明）', value: '不明确' }] },
          { label: '涉嫌罪名', code: 'charge', type: 'INPUT', required: true, defaultValue: '盗窃罪' },
          { label: '基本犯罪事实（时间/地点/行为/结果）', code: 'factsBrief', type: 'TEXTAREA', required: true, defaultValue: '2026年4月30日晚，张明、李强经预谋进入苏州市姑苏区某小区住户家中，窃得现金及手机。李强负责望风，张明实施开锁入户。' },
          { label: '嫌疑人人数', code: 'suspectCount', type: 'INPUT', required: true, defaultValue: '2' },
          { label: '嫌疑人姓名/身份/作用（逐人）', code: 'suspectList', type: 'TEXTAREA', required: false, defaultValue: '张明（主犯，入户开锁、取财）；李强（从犯，望风）' },
          { label: '分案方式', code: 'separateDoc', type: 'SELECT', required: true, options: [{ label: '逐人分别成文', value: '逐人分别成文' }, { label: '合并成文', value: '合并成文' }] },
          { label: '问题后是否保留标注', code: 'keepAnnotation', type: 'SELECT', required: true, options: [{ label: '保留（默认）', value: 'keep' }, { label: '不保留', value: 'omit' }] },
          { label: '其他补充（讯问重点、已排除事项、特殊程序等）', code: 'supplement', type: 'TEXTAREA', required: false, defaultValue: '重点突破二人关于入户后分工、赃款去向的供述矛盾' },
        ],
      },
      {
        title: '嫌疑人清单确认',
        fields: [
          { label: '嫌疑人清单', code: 'suspectView', type: 'DISPLAY', required: false },
          { label: '人数是否 ≥2 且清单完整', code: 'countConfirm', type: 'SELECT', required: true, options: [{ label: '是，清单完整', value: 'yes' }, { label: '否，需要补充/更正', value: 'no' }] },
          { label: '分案方式确认', code: 'separateConfirm', type: 'SELECT', required: true, options: [{ label: '逐人分别成文', value: '逐人分别成文' }, { label: '合并成文', value: '合并成文' }] },
          { label: '需补充/更正的说明', code: 'suspectNote', type: 'TEXTAREA', required: false },
        ],
      },
      {
        title: '梳理结果确认',
        fields: [
          { label: '双向梳理表', code: 'tableView', type: 'DISPLAY', required: false },
          { label: '逐项确认（纳入/不纳入/补充）', code: 'decisions', type: 'TEXTAREA', required: true, defaultValue: 'C1纳入、C2纳入、R1纳入' },
          { label: '关键要素缺口补充', code: 'missingReply', type: 'TEXTAREA', required: false },
          { label: '问题后是否保留标注', code: 'keepAnnotation', type: 'SELECT', required: true, options: [{ label: '保留（默认）', value: 'keep' }, { label: '不保留', value: 'omit' }] },
          { label: '其他讯问重点', code: 'focusNote', type: 'TEXTAREA', required: false },
        ],
      },
    ],
    outputs: [
      { name: '讯问提纲', description: '按讯问顺序排列、可直接开口的讯问问题（含使命/技巧/依据/目的标注）' },
      { name: '讯问提纲文件', description: '按专用模板渲染的 docx，会话在线编辑器中查看/编辑' },
    ],
    capabilities: ['附件OCR', '多轮人工确认', '矛盾/印证双向梳理', '讯问技巧约束', '固定法律依据', '文书渲染'],
    verifyExpect: { questionTotal: '非空', overview: '非空', legalRefs: '非空', docTitle: '非空' },
    verifySample: `【案件基本信息】案由：盗窃罪；诉讼阶段：审查起诉；嫌疑人：张明、李强，均羁押于苏州市看守所。
【起诉意见书认定】2026年4月30日22时许，张明、李强经预谋，至苏州市姑苏区人民路某小区，由李强在楼道望风，张明采用技术开锁进入被害人王某某家中，窃得现金人民币8000元、手机一部（价值3000元）。二人将现金平分，手机由张明拿走。
【以往讯问笔录】
张明第一次笔录：我一个人去的，李强不知道，现金只有5000元，手机我扔了。
张明第二次笔录：我和李强一起去的，李强在楼下等我，现金8000元，我分了4000元，手机给了李强。
李强第一次笔录：张明叫我一起去，我在楼下望风，不知道他偷了多少钱，也没分到钱。
李强第二次笔录：我分到2000元，手机张明拿走了。
【证据材料】
被害人王某某陈述：被盗现金8000元（其中5000元为连号新钞），手机一部。
现场勘验笔录：入户门锁有技术开锁痕迹，客厅抽屉被翻动。
监控视频：案发时段两名男子进入单元楼，一人在楼道停留，一人进入被害人家中；离开时两人各持一个袋子。
手机价格鉴定意见：价值人民币3000元。
【讯问要点】重点突破二人关于是否预谋、分工、现金数额及赃款去向的矛盾；核实手机去向；核实有无其他盗窃事实。`,
  },
  {
    id: MATERIAL_OPT_SCENARIO,
    name: '材料文书优化',
    keywords: /材料.{0,4}文书.{0,4}优化|文书优化|公文优化|材料优化|写作优化|润色|改写|精简|扩写|纠错/,
    inputs: [
      { name: 'query', type: 'string', required: false, description: '直接录入需优化的内容（文本场景）' },
      { name: 'fileIds', type: 'array', required: false, description: '上传的附件（照片/PDF/Word，附件场景）' },
    ],
    steps: [
      { id: 's1', title: '用户输入', kind: 'start', detail: '接收附件或对话内直接录入的待优化材料' },
      { id: 's2', title: '逐附件读取OCR', kind: 'loop', detail: '遍历 fileIds 调用 OCR 子流程；无附件时自动跳过' },
      { id: 's3', title: '合并材料', kind: 'script', detail: '合并附件 OCR 与对话文本，输出材料、是否可用、预览与来源' },
      { id: 's4', title: '材料是否可用', kind: 'judge', detail: '无材料时提示补充，不空跑优化' },
      { id: 's5', title: '优化意图确认', kind: 'manual', detail: '预览材料，确认优化类型/风格，补充不明确的要求' },
      { id: 's6', title: '文书优化', kind: 'analyze', detail: '按类型/风格/补充要求优化，输出【优化后正文】【修改说明】标记格式' },
      { id: 's7', title: '整理结果', kind: 'script', detail: '解析标记分隔结果，生成正文/修改说明/统计' },
      { id: 's8', title: '优化小结', kind: 'reply', detail: '会话中展示优化后正文与修改说明' },
      { id: 's9', title: '渲染优化文件', kind: 'render', detail: '按「材料文书优化模板」渲染 docx，会话在线编辑器可查看' },
      { id: 's10', title: '完成提示', kind: 'reply', detail: '提示下载留存与继续精修方式' },
      { id: 's11', title: '缺少材料提示', kind: 'reply', detail: '条件否分支：提示上传文书或直接录入内容' },
    ],
    interactions: [
      {
        title: '优化意图确认',
        fields: [
          { label: '材料预览（前200字）', code: 'preview', type: 'DISPLAY', required: false },
          {
            label: '优化类型', code: 'optType', type: 'SELECT', required: true, options: [
              { label: '润色', value: '润色' }, { label: '改写', value: '改写' }, { label: '精简', value: '精简' },
              { label: '扩写', value: '扩写' }, { label: '公文规范', value: '公文规范' }, { label: '纠错', value: '纠错' },
            ],
          },
          {
            label: '优化风格', code: 'optStyle', type: 'SELECT', required: false, options: [
              { label: '庄重规范', value: '庄重规范' }, { label: '简洁明了', value: '简洁明了' }, { label: '详实全面', value: '详实全面' },
            ],
          },
          { label: '补充要求（可选，不明确请补充）', code: 'extra', type: 'TEXTAREA', required: false },
        ],
      },
    ],
    outputs: [
      { name: '优化后正文', description: '保持原意与事实不变，优化表达、结构、格式后的完整正文' },
      { name: '修改说明', description: '逐条说明改动点与理由' },
      { name: '优化结果文件', description: '按「材料文书优化模板」渲染的 docx，会话在线编辑器中查看/下载' },
    ],
    capabilities: ['附件OCR', '双输入场景（附件/文本）', '人工意图确认', '标记格式输出', '文书渲染'],
    verifyExpect: { optimizedBody: '非空', changeNotes: '非空', stats: '非空' },
    verifySample: `关于召开会议的通知

各部门：
定于下周开个会，请大家参加。会议主要内容是总结前段时间工作，研究下一步怎么干。具体时间和地点到时候再说。请各部门准备好材料，准时参加，不得迟到。另外，参会人员名单请于会前报办公室。

特此通知。

办公室`,
  },
];

function scenarioDef(id: string | null | undefined): ScenarioDef | undefined {
  return SCENARIOS.find(s => s.id === id);
}

export function scenarioName(id: string | null | undefined): string {
  return scenarioDef(id)?.name ?? String(id ?? '');
}

/** 语义识别场景：仅命中法律/司法语境的完整建流需求，避免误伤普通模板 */
export function detectScenario(text: string): string | null {
  const t = String(text ?? '');
  if (/脱敏|去标识|匿名化|隐名/.test(t)) {
    if (/公检法|卷宗|案卷|司法文书|裁判文书|法律文书/.test(t)) return LEGAL_DESENSE_SCENARIO;
    if (/个人信息保护法|法释|最高人民法院|脱敏.{0,8}(规定|条例|办法)/.test(t)) return LEGAL_DESENSE_SCENARIO;
  }
  if (/起诉书/.test(t) && /评查|质量评查|评查报告|制作规范|54\s*条/.test(t)) return PROSECUTION_REVIEW_SCENARIO;
  if (/检察机关起诉书制作规范指引/.test(t)) return PROSECUTION_REVIEW_SCENARIO;
  if (/讯问/.test(t) && /提纲|笔录|供述|辩解|认罪认罚|翻供|审查逮捕|审查起诉|检察院/.test(t)) return INTERROGATION_OUTLINE_SCENARIO;
  // 材料文书优化：名称/显式优化词命中；「润色/改写」等泛词需伴随文书/材料语境
  if (/材料.{0,4}文书.{0,4}优化|文书优化|公文优化|材料优化|写作优化/.test(t)) return MATERIAL_OPT_SCENARIO;
  if (/润色|改写|精简|扩写|纠错/.test(t) && /文书|公文|材料|通知|报告|稿件|写作/.test(t)) return MATERIAL_OPT_SCENARIO;
  return null;
}

/** 需求增量：场景命中后用于补全输入/步骤/交互/输出（不覆盖用户已填名称等） */
export function scenarioRequirementPatch(scenarioId: string = LEGAL_DESENSE_SCENARIO): Partial<BuildRequirement> {
  const sc = scenarioDef(scenarioId);
  if (!sc) return {};
  return {
    scenario: sc.id,
    inputs: sc.inputs.map(i => ({ ...i })),
    steps: sc.steps.map(s => ({ ...s })),
    interactions: JSON.parse(JSON.stringify(sc.interactions)),
    outputs: sc.outputs.map(o => ({ ...o })),
    capabilities: [...sc.capabilities],
    ...(sc.verifyExpect ? { expect: { ...sc.verifyExpect } } : {}),
  };
}

/** 场景验证规格：代表性输入与断言（无则为空） */
export function scenarioVerifySpec(scenarioId: string | null | undefined): { sampleText: string | null; expect: Record<string, string> } {
  const sc = scenarioDef(scenarioId);
  return { sampleText: sc?.verifySample ?? null, expect: { ...(sc?.verifyExpect ?? {}) } };
}

/** 对话回复：说明场景命中的完整节点与内置依据 */
export function scenarioReply(scenarioId: string = LEGAL_DESENSE_SCENARIO): string {
  if (scenarioId === PROSECUTION_REVIEW_SCENARIO) {
    return [
      '已识别为「起诉书 AI 质量评查」场景，将生成 10 个节点的完整流程（非简化线性流程）：',
      '用户输入 → 明确评查意图（人工交互）→ 进度提示 → 逐附件读取OCR → 合并附件正文 → 起诉书评查（LLM 流式）→ 整理评查结果 → 渲染评查报告 → 生成起诉书原文 → 结束回复。',
      '内置：《检察机关起诉书制作规范指引》54 条规则原文；七大模块 + 全文一致性检查；9 项百分制评分与等次；七模块三列修改对照表；双文书模板绑定。',
      '说明：LLM 节点已开启 replyMessage.enabled，对话正文按 Markdown 渲染；两份 doc_render 分别产出评查报告与正式排版的起诉书原文。',
    ].join('\n');
  }
  if (scenarioId === INTERROGATION_OUTLINE_SCENARIO) {
    return [
      '已识别为「检察院讯问提纲生成」场景，将生成 19 个节点的完整流程（非简化线性流程）：',
      '开始 → 逐附件OCR → 合并受案材料 → 材料是否可用 → 受案信息确认（人工）→ 规范化受案信息 → 罪名/事实完整性判断 → 嫌疑人清单确认（人工，含≥2人核对与分案）→ 矛盾点/印证点梳理（LLM）→ 双向梳理表 → 梳理结果确认（人工）→ 生成讯问提纲（LLM 流式）→ 提纲小结与文书变量 → 讯问小结 → 渲染讯问提纲文件 → 定稿回复。',
      '内置：刑诉法第15/52/55/56/118/119/120/122/123条与《人民检察院刑事诉讼规则》第258/260/265/269/271条原文；讯问技巧合法边界；矛盾点/印证点双向梳理与逐项人工确认；固定法律依据随小结输出。',
      '强制交互：嫌疑人≥2人时确认清单与分案；梳理完成先出双向表再逐项确认；诉讼阶段/罪名/基本事实缺失时请求补充；事实单元缺时间/金额/去向时提示补充；确认是否保留问题后的〔依据〕〔目的/提示〕〔技巧〕标注（默认保留）。',
    ].join('\n');
  }
  const sc = scenarioDef(scenarioId);
  if (scenarioId === MATERIAL_OPT_SCENARIO) {
    return [
      '已识别为「材料文书优化」场景，将生成 11 个节点的完整流程（非简化线性流程）：',
      '开始 → 逐附件OCR → 合并材料 → 材料是否可用 → 优化意图确认（人工）→ 文书优化（LLM）→ 整理结果（脚本）→ 优化小结 → 渲染优化文件 → 完成提示；无材料分支 → 缺少材料提示。',
      '双输入场景：附件上传（fileIds）经 OCR 子流程，直接在对话里录入则走 query，两路在「合并材料」统一；无附件时 OCR 自动跳过。',
      '人工节点：展示材料预览，选择优化类型（润色/改写/精简/扩写/公文规范/纠错）与风格（庄重规范/简洁明了/详实全面），补充不明确的要求。',
      'LLM 输出采用【优化后正文】【修改说明】标记分隔（比 JSON 更稳），由脚本解析为正文/说明/统计；doc_render 按「材料文书优化模板」渲染 docx 并在会话在线编辑器呈现。',
      '说明：输出排版以绑定模板为准；若需与源文件版式完全一致，需以源文件另行制作并绑定模板。',
    ].join('\n');
  }
  return [
    `已识别为「${sc?.name ?? '场景蓝图'}」场景，将生成 12 个节点的完整流程（非简化线性流程）：`,
    '开始 → 逐附件读取OCR → 合并材料 → 材料是否可用（否→提示补充）→ 需求确认（人工交互）→ 规则预脱敏 → 语义实体识别 → 合并替换与小结 → 脱敏小结 → 渲染脱敏文件 → 定稿回复。',
    '内置：法释〔2016〕19号第八/九/十/十一条与《个人信息保护法》第四/二十八/五十一/七十三条原文；13 类标识识别提示词；OCR 子流程与文书模板绑定。',
    '说明：附件上传与“直接在提问中粘贴文件内容”两种入口都会先经「合并材料」统一处理；人工节点会确认脱敏强度与保留词。',
  ].join('\n');
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function scenarioTemplate(id: string): { nodes: any[]; edges: any[] } | null {
  if (id === LEGAL_DESENSE_SCENARIO) return LEGAL_DESENSE_TEMPLATE;
  if (id === PROSECUTION_REVIEW_SCENARIO) return PROSECUTION_REVIEW_TEMPLATE;
  if (id === INTERROGATION_OUTLINE_SCENARIO) return INTERROGATION_TEMPLATE;
  if (id === MATERIAL_OPT_SCENARIO) return MATERIAL_OPT_TEMPLATE;
  return null;
}

function applyOverrides(nodes: any[], req: BuildRequirement, scenarioId: string): void {
  const cfg: ScenarioConfig = req.scenarioConfig ?? {};
  for (const n of nodes) {
    if (n.id === 'loop-ocr' || n.id === 'loop-pxl') {
      // 优先保留模板内已验收的绑定；仅当显式传入或模板缺省时才回落到默认值。
      // （材料文书优化现场为 OCR v11，与脱敏模板默认 v8 不同）
      n.data.workflowId = cfg.ocrWorkflowId || n.data.workflowId || SCENARIO_DEFAULTS.ocrWorkflowId;
      n.data.versionId = cfg.ocrVersionId ?? n.data.versionId ?? SCENARIO_DEFAULTS.ocrVersionId;
      n.data.versionNumber = cfg.ocrVersionNumber ?? n.data.versionNumber ?? SCENARIO_DEFAULTS.ocrVersionNumber;
      n.data.workflowName = cfg.ocrWorkflowName || n.data.workflowName || SCENARIO_DEFAULTS.ocrWorkflowName;
    }
    if ((n.id === 'llm-identify' || n.id === 'llm-pxl' || n.id === 'llm-analyze' || n.id === 'llm-outline' || n.id === 'llm-optimize') && req.model) n.data.model = req.model;
    // 补齐现场 DSL 中「评查范围」采集了却未传给模型的问题（full=完整评查；facts=仅评查案件事实）
    if (scenarioId === PROSECUTION_REVIEW_SCENARIO && n.id === 'llm-pxl') {
      const user = (n.data.messages ?? []).find((m: any) => m.role === 'user');
      if (user && !String(user.content).includes('评查范围')) {
        user.content += '\n评查范围：${human-pxl.scope}（full=完整评查；facts=仅评查案件事实，其余模块注明“按范围跳过”）';
      }
    }
    if (scenarioId === LEGAL_DESENSE_SCENARIO && n.id === 'doc-render') {
      n.data.templateId = cfg.docTemplateId || SCENARIO_DEFAULTS.docTemplateId;
    }
    if (scenarioId === MATERIAL_OPT_SCENARIO && n.id === 'doc-render') {
      n.data.templateId = cfg.materialOptTemplateId || n.data.templateId || SCENARIO_DEFAULTS.materialOptTemplateId;
    }
    if (scenarioId === PROSECUTION_REVIEW_SCENARIO && n.id === 'docrender-pxl') {
      n.data.templateId = cfg.reportTemplateId || cfg.docTemplateId || SCENARIO_DEFAULTS.reviewReportTemplateId;
    }
    if (scenarioId === PROSECUTION_REVIEW_SCENARIO && n.id === 'docrender-rev') {
      n.data.templateId = cfg.originalTemplateId || SCENARIO_DEFAULTS.originalTemplateId;
    }
    if (scenarioId === INTERROGATION_OUTLINE_SCENARIO && n.id === 'doc-render') {
      n.data.templateId = cfg.outlineTemplateId || SCENARIO_DEFAULTS.outlineTemplateId;
    }
  }
}

/** 结构指纹：忽略布局/元数据/句柄未配置差异，用于识别「现场验收蓝图」DSL */
function dslSignature(dsl: { nodes: any[]; edges: any[] }): string {
  const ns = (dsl.nodes ?? []).map(n => `${n.id}:${n.type}`).sort().join('|');
  const es = (dsl.edges ?? []).map(e => `${e.source}>${e.target}@${e.sourceHandle || ''}`).sort().join('|');
  return `${ns}##${es}`;
}

/** 导入 DSL 时识别场景蓝图（节点集合 + 连线完全一致）。命中后可恢复场景名称与结构化需求。 */
export function matchScenarioByDsl(dsl: any): string | null {
  if (!Array.isArray(dsl?.nodes) || !dsl.nodes.length) return null;
  const target = dslSignature(dsl);
  for (const sc of SCENARIOS) {
    const tpl = scenarioTemplate(sc.id);
    if (tpl && dslSignature(tpl) === target) return sc.id;
  }
  return null;
}

/** 场景 → 完整节点图；未命中返回 null（回退通用线性编译器） */
export function buildScenarioIr(req: BuildRequirement): { nodes: any[]; edges: any[] } | null {
  const id = req.scenario || detectScenario([req.name, req.description, ...(req.steps ?? []).map(s => s.detail ?? s.title)].join(' '));
  if (!id) return null;
  const tpl = scenarioTemplate(id);
  if (!tpl) return null;
  const out = clone(tpl);
  applyOverrides(out.nodes, req, id);
  // DSL 契约：普通边显式写 sourceHandle:null（参考工作流抓包中省略该字段）
  // 保留模板里的 targetHandle（如 doc_render 的 target-0），仅补齐缺省值
  out.edges = out.edges.map((e: any) => ({ ...e, sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null }));
  return out;
}

// ============ 现场验收模板（勿手改；修改请对照 2.0 真实工作流） ============
const LEGAL_DESENSE_TEMPLATE: { nodes: any[]; edges: any[] } = 
{
 "nodes": [
  {
   "id": "start-pm",
   "type": "start",
   "name": "开始",
   "position": {
    "x": 0,
    "y": -60
   },
   "data": {
    "inputs": [
     {
      "name": "query",
      "type": "string"
     },
     {
      "name": "fileIds",
      "type": "array"
     }
    ]
   }
  },
  {
   "id": "loop-ocr",
   "type": "loop",
   "name": "逐附件读取OCR",
   "position": {
    "x": 300,
    "y": -74
   },
   "data": {
    "loopType": "data",
    "count": 1,
    "arrayVariableName": "${start-pm.fileIds}",
    "workflowId": "2110617518405574657",
    "versionId": "2110909021124288513",
    "versionNumber": 8,
    "workflowName": "artoo-获取文件ocr",
    "trackLatest": true,
    "inputParams": [
     {
      "name": "fileId",
      "type": "string",
      "value": "${loop-ocr.loop.item}"
     },
     {
      "name": "userId",
      "type": "string",
      "value": "${env.userId}"
     }
    ],
    "outputVars": [
     {
      "name": "result",
      "sourceVar": "result",
      "type": "string"
     }
    ],
    "breakCondition": {
     "enabled": false,
     "logic": "and",
     "rules": []
    }
   }
  },
  {
   "id": "script-combine",
   "type": "script",
   "name": "合并材料",
   "position": {
    "x": 600,
    "y": -116
   },
   "data": {
    "inputParams": [
     {
      "name": "ocrResults",
      "value": "${loop-ocr.result}"
     },
     {
      "name": "query",
      "value": "${start-pm.query}"
     }
    ],
    "outputParams": [
     {
      "name": "material",
      "type": "string"
     },
     {
      "name": "hasMaterial",
      "type": "string"
     },
     {
      "name": "preview",
      "type": "string"
     },
     {
      "name": "sourceNote",
      "type": "string"
     }
    ],
    "script": "function main({ ocrResults, query }) {\n  var arr = Array.isArray(ocrResults) ? ocrResults : (ocrResults ? [ocrResults] : []);\n  var parts = [];\n  for (var i = 0; i < arr.length; i++) {\n    var r = arr[i];\n    var t = (r && typeof r === 'object' && r.result !== undefined) ? r.result : r;\n    if (typeof t === 'string' && t.trim()) parts.push('【附件' + (i + 1) + '】\\n' + t.trim());\n  }\n  var q = (typeof query === 'string') ? query.trim() : '';\n  var hasFile = parts.length > 0;\n  var material = '';\n  if (hasFile && q) material = parts.join('\\n\\n') + '\\n\\n【用户说明】\\n' + q;\n  else if (hasFile) material = parts.join('\\n\\n');\n  else if (q) material = q;\n  else material = '';\n  return {\n    material: material,\n    hasMaterial: material.length > 0 ? '1' : '0',\n    preview: material.slice(0, 200),\n    sourceNote: hasFile ? ('附件 ' + parts.length + ' 份') : (q ? '文本输入' : '无')\n  };\n}"
   }
  },
  {
   "id": "condition-material",
   "type": "condition",
   "name": "材料是否可用",
   "position": {
    "x": 900,
    "y": -73
   },
   "data": {
    "conditions": [
     {
      "rules": [
       {
        "variable": "${script-combine.hasMaterial}",
        "operator": "equals",
        "value": "1"
       }
      ],
      "logic": "and"
     },
     {
      "rules": [],
      "logic": "and"
     }
    ]
   }
  },
  {
   "id": "reply-need-material",
   "type": "reply",
   "name": "材料不足提示",
   "position": {
    "x": 1200,
    "y": 156
   },
   "data": {
    "content": "未检测到需要脱敏的材料。请任选其一后重新发送：\n1. 直接粘贴需要脱敏的正文；\n2. 上传材料附件（doc / docx / pdf / txt）；\n3. 说明脱敏范围（姓名 / 单位 / 证件号 / 联系方式 / 住址）与强度要求。"
   }
  },
  {
   "id": "human-req",
   "type": "human",
   "name": "需求确认",
   "position": {
    "x": 1200,
    "y": -122
   },
   "data": {
    "formItems": [
     {
      "label": "材料来源",
      "code": "srcView",
      "type": "DISPLAY",
      "defaultValue": "${script-combine.sourceNote}"
     },
     {
      "label": "材料预览（前200字）",
      "code": "preview",
      "type": "DISPLAY",
      "defaultValue": "${script-combine.preview}"
     },
     {
      "label": "脱敏强度",
      "code": "strength",
      "type": "SELECT",
      "required": false,
      "staticOptions": [
       {
        "label": "标准脱敏（姓名/单位/地点代称 + 号码遮蔽）",
        "value": "standard"
       },
       {
        "label": "严格脱敏（含案号，代称更彻底）",
        "value": "strict"
       },
       {
        "label": "仅标识类（只处理证件号/号码/账号）",
        "value": "minimal"
       }
      ]
     },
     {
      "label": "需保留（不得脱敏）的词",
      "code": "keepWords",
      "type": "TEXTAREA",
      "required": false
     },
     {
      "label": "需补充脱敏的词或说明",
      "code": "addWords",
      "type": "TEXTAREA",
      "required": false
     }
    ],
    "actions": [
     {
      "label": "确认开始脱敏",
      "value": "confirm",
      "variant": "primary"
     }
    ]
   }
  },
  {
   "id": "script-regex",
   "type": "script",
   "name": "规则预脱敏",
   "position": {
    "x": 1500,
    "y": -164
   },
   "data": {
    "inputParams": [
     {
      "name": "materials",
      "value": "${script-combine.material}"
     }
    ],
    "outputParams": [
     {
      "name": "masked",
      "type": "string"
     },
     {
      "name": "hitCount",
      "type": "string"
     },
     {
      "name": "hitBrief",
      "type": "string"
     }
    ],
    "script": "function main({ materials }) {\n  var text = String(materials || '');\n  var hits = {}; var total = 0;\n  function bump(t) { if (!hits[t]) hits[t] = 0; hits[t] = hits[t] + 1; }\n  text = text.replace(/([0-9]{6})((19|20)[0-9]{2}(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01]))([0-9]{3}[0-9Xx])/g, function(m,a,b,c,d,e,f){ total++; bump('ID_CARD'); return a+'********'+f; });\n  text = text.replace(/(^|[^0-9])(1[3-9][0-9]{9})([^0-9]|$)/g, function(m,p,c,s){ total++; bump('PHONE'); return p+c.slice(0,3)+'****'+c.slice(-4)+s; });\n  text = text.replace(/(^|[^0-9])(0[0-9]{2,3}-?[0-9]{7,8})([^0-9]|$)/g, function(m,p,c,s){ total++; bump('TEL'); return p+c.slice(0,4)+'****'+s; });\n  text = text.replace(/([A-Za-z0-9._%+-]{1,})@([A-Za-z0-9.-]+\\.[A-Za-z]{2,})/g, function(m,u,d){ total++; bump('EMAIL'); var h=u.length>2?u.slice(0,2):'u'; return h+'***@'+d; });\n  text = text.replace(/(^|[^0-9])([0-9]{16,19})([^0-9]|$)/g, function(m,p,c,s){ total++; bump('BANK'); return p+c.slice(0,4)+'********'+c.slice(-4)+s; });\n  text = text.replace(/[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{4,5}[A-Z0-9挂学警港澳]/g, function(m){ total++; bump('PLATE'); return '××××××'; });\n  var names = { ID_CARD:'身份证号', PHONE:'手机号', TEL:'固定电话', EMAIL:'电子邮箱', BANK:'银行账号', PLATE:'车牌号' };\n  var parts = [];\n  for (var k in hits) if (hits[k] > 0) parts.push(names[k] + '×' + hits[k]);\n  return { masked: text, hitCount: String(total), hitBrief: parts.join('；') };\n}"
   }
  },
  {
   "id": "llm-identify",
   "type": "llm",
   "name": "语义实体识别",
   "position": {
    "x": 1800,
    "y": -122
   },
   "data": {
    "model": "2104821940551671809",
    "messages": [
     {
      "role": "system",
      "content": "你是司法文书与案卷材料的脱敏识别器。你的唯一任务是：从用户给出的文本中，找出属于【直接标识信息】的片段，并按规定类别输出。\n\n可识别的类别（只能用这些 code）：\nPERSON 自然人姓名（含当事人、代理人、证人、法官、书记员等）\nORG 单位/公司/机构名称\nLOC 具体地点（门牌、楼栋、村镇、小区等可定位的位置）\nID_CARD 身份证号\nPHONE 手机号\nTEL 固定电话\nEMAIL 电子邮箱\nBANK 银行卡号/支付账号\nACCOUNT 其他账号（社保号、工号、病历号、统一社会信用代码）\nPLATE 车牌号\nADDR 详细住址（含门牌号、单元号）\nMINOR 未成年人相关\nCASE_NO 具体案号\n\n严格规则：\n1. 金额、日期、法条条号、审级、法院与机关的规范全称、案由不属于脱敏对象，绝对不要输出。\n2. 已经出现在文本中形如「人物1」「单位1」「138****0000」「×××」的占位符，不要再输出。\n3. 只输出文本中【原样出现】的字符串，逐字照抄，不要改写、不要补充、不要推演。\n4. 无法确认是否属于上述类别的，宁可不输出。\n5. 同一字符串只输出一次。\n\n输出格式：只输出一个 JSON 数组，不要任何解释、不要 Markdown 代码围栏。数组元素形如 {\"type\":\"PERSON\",\"surface\":\"张明\"}。没有命中时输出 []。"
     },
     {
      "role": "user",
      "content": "待识别材料如下（其中号码类敏感字段可能已被规则预先替换为占位符，属正常现象）：\n\n${script-regex.masked}\n\n请按系统要求输出 JSON 数组。\n\n用户补充要求（需一并处理）：${human-req.addWords}\n用户指定保留（不得处理）：${human-req.keepWords}"
     }
    ],
    "modelParamValues": {
     "temperature": {
      "value": "0",
      "enabled": true
     },
     "max_tokens": {
      "value": "4096",
      "enabled": true
     }
    },
    "replyMessage": {
     "enabled": false,
     "template": ""
    }
   }
  },
  {
   "id": "script-merge",
   "type": "script",
   "name": "合并替换与小结",
   "position": {
    "x": 2100,
    "y": -248
   },
   "data": {
    "inputParams": [
     {
      "name": "masked",
      "value": "${script-regex.masked}"
     },
     {
      "name": "llmResult",
      "value": "${llm-identify.result}"
     },
     {
      "name": "strength",
      "value": "${human-req.strength}"
     },
     {
      "name": "keepWords",
      "value": "${human-req.keepWords}"
     },
     {
      "name": "addWords",
      "value": "${human-req.addWords}"
     },
     {
      "name": "hitBrief",
      "value": "${script-regex.hitBrief}"
     },
     {
      "name": "material",
      "value": "${script-combine.material}"
     }
    ],
    "outputParams": [
     {
      "name": "cleanText",
      "type": "string"
     },
     {
      "name": "hitList",
      "type": "string"
     },
     {
      "name": "stats",
      "type": "string"
     },
     {
      "name": "conclusion",
      "type": "string"
     },
     {
      "name": "filename",
      "type": "string"
     }
    ],
    "script": "function main({ masked, llmResult, strength, keepWords, addWords, hitBrief, material }) {\n  var text = String(masked || '');\n  var body = String(llmResult || '');\n  body = body.replace(/```json/gi,'```').replace(/```/g,' ');\n  var s = body.indexOf('['), e = body.lastIndexOf(']');\n  var arr = [];\n  if (s >= 0 && e > s) { try { arr = JSON.parse(body.slice(s, e+1)); } catch(err){ arr=[]; } }\n  if (Object.prototype.toString.call(arr) !== '[object Array]') arr = [];\n  var keepList = (keepWords || '').split(/[，,、\\n]/).map(function(x){return x.trim();}).filter(Boolean);\n  var maskOf = {\n    PERSON: function(x){ return x.length > 1 ? x.slice(0,1) + '某' : x + '某'; },\n    ORG: function(x){ return '××' + (x.length > 2 ? x.slice(-1) : '') + '单位'; },\n    LOC: function(x){ return '××××'; },\n    ADDR: function(x){ return '××××××'; },\n    ID_CARD: function(x){ return x.slice(0,6) + '********' + x.slice(-4); },\n    PHONE: function(x){ return x.slice(0,3) + '****' + x.slice(-4); },\n    TEL: function(x){ return x.slice(0,4) + '****'; },\n    EMAIL: function(x){ return 'xx***@' + x.split('@')[1]; },\n    BANK: function(x){ return x.slice(0,4) + '********' + x.slice(-4); },\n    ACCOUNT: function(x){ return '××' + '****'; },\n    PLATE: function(x){ return '××××××'; },\n    MINOR: function(x){ return '××（未成年人）'; },\n    CASE_NO: function(x){ var y=String(x); var ys=[]; y=y.replace(/[（(]\\d{4}[）)]/g, function(m){ var yr=m.slice(1,5); ys.push(yr.slice(0,2)); return m[0]+'·Y'+String.fromCharCode(65+ys.length-1)+'·'+m[m.length-1]; }); y=y.replace(/\\d+/g,'×××'); y=y.replace(/·Y([A-Z])·/g, function(m,i){ var idx=i.charCodeAt(0)-65; return ys[idx]+'××'; }); return y; }\n  };\n  var used = [];\n  var hits = [];\n  var sorted = arr.slice().sort(function(a,b){ return (b.surface||'').length - (a.surface||'').length; });\n  for (var i=0;i<sorted.length;i++) {\n    var it = sorted[i];\n    var sf = (it && it.surface) ? String(it.surface).trim() : '';\n    var tp = (it && it.type) ? String(it.type).toUpperCase() : '';\n    if (!sf || !tp) continue;\n    if (sf.indexOf('*') >= 0 || sf.indexOf('×') >= 0 || sf.indexOf('x') >= 0) continue;\n    if (keepList.indexOf(sf) >= 0) continue;\n    if (used.indexOf(sf) >= 0) continue;\n    var fn = maskOf[tp];\n    var rep = fn ? fn(sf) : '××';\n    var idx = text.indexOf(sf);\n    if (idx < 0) continue;\n    text = text.split(sf).join(rep);\n    used.push(sf);\n    hits.push({ type: tp, before: sf, after: rep });\n  }\n  var typeName = { PERSON:'姓名', ORG:'单位名称', LOC:'地点', ADDR:'住址', ID_CARD:'身份证号', PHONE:'手机号', TEL:'固定电话', EMAIL:'电子邮箱', BANK:'银行账号', ACCOUNT:'其他账号', PLATE:'车牌号', MINOR:'未成年人信息', CASE_NO:'案号' };\n  var hitLines = [];\n  for (var j=0;j<hits.length;j++) {\n    var h = hits[j];\n    hitLines.push((j+1) + '. ' + (typeName[h.type] || h.type) + '：' + h.before + ' → ' + h.after);\n  }\n  var hitList = hits.length ? hitLines.join('\\n') : '（未识别到需脱敏的标识信息）';\n  var stats = '共处理 ' + hits.length + ' 处标识信息' + (hitBrief ? '；规则命中：' + hitBrief : '');\n  var mbase = '脱敏材料';\n  var mls = (material || '').split('\\n');\n  for (var mi=0; mi<mls.length; mi++) {\n    var ln = (mls[mi] || '').trim();\n    if (!ln) continue;\n    if (ln.indexOf('案号') >= 0) continue;\n    if (ln.indexOf('【附件') === 0) continue;\n    if (ln.indexOf('（') >= 0 && ln.indexOf('号') >= 0) continue;\n    mbase = ln.replace(/[\\\\/:*?\"<>|]/g, '').slice(0, 20);\n    break;\n  }\n  var now = new Date();\n  var dateStr = now.getFullYear() + ('0'+(now.getMonth()+1)).slice(-2) + ('0'+now.getDate()).slice(-2);\n  var filename = mbase + '-脱敏-' + dateStr;\n  var conclusion = '结论：已按' + (strength === 'strict' ? '严格' : (strength === 'minimal' ? '仅标识类' : '标准')) + '强度完成脱敏，替换了 ' + hits.length + ' 处标识信息。\\n提醒：本结果由 AI 生成并自动替换，可能存在漏脱敏或误脱敏，请人工复核后再对外提供；原始材料请妥善保留，脱敏后文件不可还原。';\n  return { cleanText: text, hitList: hitList, stats: stats, conclusion: conclusion, filename: filename };\n}\n"
   }
  },
  {
   "id": "reply-summary",
   "type": "reply",
   "name": "脱敏小结",
   "position": {
    "x": 2400,
    "y": -122
   },
   "data": {
    "content": "## 材料脱敏小结\n\n### 一、法律参考依据（固定）\n《最高人民法院关于人民法院在互联网公布裁判文书的规定》（法释〔2016〕19号）\n第八条：应当对下列人员的姓名进行隐名处理：（一）婚姻家庭、继承纠纷案件中的当事人及其法定代理人；（二）刑事案件被害人及其法定代理人、附带民事诉讼原告人及其法定代理人、证人、鉴定人；（三）未成年人及其法定代理人。\n第九条：隐名处理应当保留姓氏，名字以\"某\"替代；少数民族姓名保留第一个字，其余以\"某\"替代。\n第十条：应当删除下列信息：（一）自然人的家庭住址、通讯方式、身份证号码、银行账号、健康状况、车牌号码、动产或不动产权属证书编号等个人信息；（二）法人以及其他组织的银行账号、车牌号码、动产或不动产权属证书编号等信息；（三）涉及商业秘密的信息；（四）涉及个人隐私的信息；（五）涉及技术侦查措施的信息。删除信息影响正确理解的，用符号\"×\"作部分替代。\n第十一条：应当保留当事人姓名、出生日期、性别、住所地所属县、区等。\n\n《中华人民共和国个人信息保护法》（2021年11月1日施行）\n第四条：个人信息是以电子或者其他方式记录的与已识别或者可识别的自然人有关的各种信息，不包括匿名化处理后的信息。\n第二十八条：敏感个人信息是一旦泄露或者非法使用，容易导致自然人的人格尊严受到侵害或者人身、财产安全受到危害的个人信息，包括生物识别、宗教信仰、特定身份、医疗健康、金融账户、行踪轨迹等信息，以及不满十四周岁未成年人的个人信息。\n第五十一条：个人信息处理者应当……（三）采取相应的加密、去标识化等安全技术措施。\n第七十三条：（三）去标识化，是指个人信息经过处理，使其在不借助额外信息的情况下无法识别特定自然人的过程；（四）匿名化，是指个人信息经过处理无法识别特定自然人且不能复原的过程。\n\n### 二、脱敏明细\n${script-merge.hitList}\n\n### 三、脱敏结论与提醒\n${script-merge.conclusion}\n\n（统计：${script-merge.stats}）"
   }
  },
  {
   "id": "doc-render",
   "type": "doc_render",
   "name": "渲染脱敏文件",
   "position": {
    "x": 2700,
    "y": -136
   },
   "data": {
    "renderMode": "variable_mapping",
    "templateId": "2120433317535985665",
    "outputFileName": "脱敏后文件",
    "fieldMappings": {
     "cleanBody": "${script-merge.cleanText}"
    }
   }
  },
  {
   "id": "reply-done",
   "type": "reply",
   "name": "定稿回复",
   "position": {
    "x": 3000,
    "y": -122
   },
   "data": {
    "content": "✅ 已完成脱敏。上方《脱敏后文件》为脱敏后的正文（可在在线编辑器中查看/编辑）；脱敏明细与提醒见上文小结。\n\n说明：仅替换标识信息，未改动事实、金额、日期与法条；脱敏后文件不可还原，请保留原始材料；对外提供前请人工复核。"
   }
  }
 ],
 "edges": [
  {
   "id": "e1",
   "source": "start-pm",
   "target": "loop-ocr"
  },
  {
   "id": "e2",
   "source": "loop-ocr",
   "target": "script-combine"
  },
  {
   "id": "e3",
   "source": "script-combine",
   "target": "condition-material"
  },
  {
   "id": "e4",
   "source": "condition-material",
   "target": "human-req",
   "sourceHandle": "source-0"
  },
  {
   "id": "e5",
   "source": "condition-material",
   "target": "reply-need-material",
   "sourceHandle": "source-1"
  },
  {
   "id": "e6",
   "source": "human-req",
   "target": "script-regex",
   "sourceHandle": "source-0"
  },
  {
   "id": "e7",
   "source": "script-regex",
   "target": "llm-identify"
  },
  {
   "id": "e8",
   "source": "llm-identify",
   "target": "script-merge"
  },
  {
   "id": "e9",
   "source": "script-merge",
   "target": "reply-summary"
  },
  {
   "id": "e10",
   "source": "reply-summary",
   "target": "doc-render"
  },
  {
   "id": "e11",
   "source": "doc-render",
   "target": "reply-done"
  }
 ]
};

// ============ 场景验收：脚本行为自测（供单测/诊断调用，不参与构建） ============
export function scenarioScripts(scenarioId: string = LEGAL_DESENSE_SCENARIO): Record<string, string> {
  const tpl = scenarioTemplate(scenarioId);
  const out: Record<string, string> = {};
  if (!tpl) return out;
  for (const n of tpl.nodes) if (n.type === 'script') out[n.id] = n.data.script;
  return out;
}
