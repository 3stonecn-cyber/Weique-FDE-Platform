// ============================================================
// 场景蓝图：检察院讯问提纲生成（interrogation-outline）
//  - 现场无同名 2.0 工作流可对照，按用户验收要求设计；
//  - 强制人工交互：受案信息、嫌疑人清单/分案、双向梳理表确认；
//  - 固定法律依据内置于「讯问小结」与文书模板，不依赖模型自由生成；
//  - 依赖：OCR 子流程（现场已验收）、文书模板「讯问提纲（生成）」
//    id 2124000566662311937（2026-11-21 通过 /api/doc-templates/parse+confirm 创建）。
// ============================================================

export const INTERROGATION_LEGAL_REFS = `（一）讯问程序、权利告知与个别讯问
1.《中华人民共和国刑事诉讼法》第一百一十八条：讯问犯罪嫌疑人必须由人民检察院或者公安机关的侦查人员负责进行。讯问的时候，侦查人员不得少于二人。犯罪嫌疑人被送交看守所羁押以后，侦查人员对其进行讯问，应当在看守所内进行。
2.《中华人民共和国刑事诉讼法》第一百一十九条：对不需要逮捕、拘留的犯罪嫌疑人，可以传唤到犯罪嫌疑人所在市、县内的指定地点或者到他的住处进行讯问，但是应当出示人民检察院或者公安机关的证明文件。对在现场发现的犯罪嫌疑人，经出示工作证件，可以口头传唤，但应当在讯问笔录中注明。传唤、拘传持续的时间不得超过十二小时；案情特别重大、复杂，需要采取拘留、逮捕措施的，传唤、拘传持续的时间不得超过二十四小时。不得以连续传唤、拘传的形式变相拘禁犯罪嫌疑人。传唤、拘传犯罪嫌疑人，应当保证犯罪嫌疑人的饮食和必要的休息时间。
3.《中华人民共和国刑事诉讼法》第一百二十条：侦查人员在讯问犯罪嫌疑人的时候，应当首先讯问犯罪嫌疑人是否有犯罪行为，让他陈述有罪的情节或者无罪的辩解，然后向他提出问题。犯罪嫌疑人对侦查人员的提问，应当如实回答。但是对与本案无关的问题，有拒绝回答的权利。侦查人员在讯问犯罪嫌疑人的时候，应当告知犯罪嫌疑人享有的诉讼权利，如实供述自己罪行可以从宽处理和认罪认罚的法律规定。
4.《人民检察院刑事诉讼规则》第二百五十八条：人民检察院讯问犯罪嫌疑人时，应当首先查明犯罪嫌疑人的基本情况，依法告知犯罪嫌疑人诉讼权利和义务，以及认罪认罚的法律规定，听取其供述和辩解。犯罪嫌疑人翻供的，应当讯问其原因。犯罪嫌疑人申请排除非法证据的，应当告知其提供相关线索或者材料。犯罪嫌疑人检举揭发他人犯罪的，应当予以记录，并依照有关规定移送有关机关、部门处理。讯问犯罪嫌疑人应当制作讯问笔录，并交犯罪嫌疑人核对或者向其宣读。经核对无误后逐页签名或者盖章，并捺指印后附卷。犯罪嫌疑人请求自行书写供述的，应当准许，但不得以自行书写的供述代替讯问笔录。犯罪嫌疑人被羁押的，讯问应当在看守所讯问室进行。
5.《人民检察院刑事诉讼规则》第二百六十条：讯问犯罪嫌疑人，询问被害人、证人、鉴定人，听取辩护人、被害人及其诉讼代理人的意见，应当由检察人员负责进行。检察人员或者检察人员和书记员不得少于二人。讯问犯罪嫌疑人，询问证人、鉴定人、被害人，应当个别进行。
6.《中华人民共和国刑事诉讼法》第一百二十二条：讯问笔录应当交犯罪嫌疑人核对，对于没有阅读能力的，应当向他宣读。如果记载有遗漏或者差错，犯罪嫌疑人可以提出补充或者改正。犯罪嫌疑人承认笔录没有错误后，应当签名或者盖章。侦查人员也应当在笔录上签名。犯罪嫌疑人请求自行书写供述的，应当准许。必要的时候，侦查人员也可以要犯罪嫌疑人亲笔书写供词。
7.《中华人民共和国刑事诉讼法》第一百二十三条：侦查人员在讯问犯罪嫌疑人的时候，可以对讯问过程进行录音或者录像；对于可能判处无期徒刑、死刑的案件或者其他重大犯罪案件，应当对讯问过程进行录音或者录像。录音或者录像应当全程进行，保持完整性。

（二）认罪认罚与供述、辩解审查
8.《中华人民共和国刑事诉讼法》第十五条：犯罪嫌疑人、被告人自愿如实供述自己的罪行，承认指控的犯罪事实，愿意接受处罚的，可以依法从宽处理。
9.《人民检察院刑事诉讼规则》第二百六十九条（节选）：犯罪嫌疑人认罪认罚的，人民检察院应当告知其享有的诉讼权利和认罪认罚的法律规定，听取犯罪嫌疑人、辩护人或者值班律师、被害人及其诉讼代理人对下列事项的意见，并记录在案：（一）涉嫌的犯罪事实、罪名及适用的法律规定；（二）从轻、减轻或者免除处罚等从宽处罚的建议；（三）认罪认罚后案件审理适用的程序；（四）其他需要听取意见的事项。
10.《人民检察院刑事诉讼规则》第二百七十一条（节选）：审查起诉阶段，对于在侦查阶段认罪认罚的案件，人民检察院应当重点审查以下内容：（一）犯罪嫌疑人是否自愿认罪认罚，有无因受到暴力、威胁、引诱而违背意愿认罪认罚；（二）犯罪嫌疑人认罪认罚时的认知能力和精神状态是否正常；（三）犯罪嫌疑人是否理解认罪认罚的性质和可能导致的法律后果；（四）公安机关是否告知犯罪嫌疑人享有的诉讼权利，如实供述自己罪行可以从宽处理和认罪认罚的法律规定，并听取意见；（五）起诉意见书中是否写明犯罪嫌疑人认罪认罚情况；（六）犯罪嫌疑人是否真诚悔罪，是否向被害人赔礼道歉。

（三）证据审查与非法证据排除
11.《中华人民共和国刑事诉讼法》第五十二条：审判人员、检察人员、侦查人员必须依照法定程序，收集能够证实犯罪嫌疑人、被告人有罪或者无罪、犯罪情节轻重的各种证据。严禁刑讯逼供和以威胁、引诱、欺骗以及其他非法方法收集证据，不得强迫任何人证实自己有罪。必须保证一切与案件有关或者了解案情的公民，有客观地充分地提供证据的条件，除特殊情况外，可以吸收他们协助调查。
12.《中华人民共和国刑事诉讼法》第五十五条：对一切案件的判处都要重证据，重调查研究，不轻信口供。只有被告人供述，没有其他证据的，不能认定被告人有罪和处以刑罚；没有被告人供述，证据确实、充分的，可以认定被告人有罪和处以刑罚。证据确实、充分，应当符合以下条件：（一）定罪量刑的事实都有证据证明；（二）据以定案的证据均经法定程序查证属实；（三）综合全案证据，对所认定事实已排除合理怀疑。
13.《中华人民共和国刑事诉讼法》第五十六条：采用刑讯逼供等非法方法收集的犯罪嫌疑人、被告人供述和采用暴力、威胁等非法方法收集的证人证言、被害人陈述，应当予以排除。收集物证、书证不符合法定程序，可能严重影响司法公正的，应当予以补正或者作出合理解释；不能补正或者作出合理解释的，对该证据应当予以排除。在侦查、审查起诉、审判时发现有应当排除的证据的，应当依法予以排除，不得作为起诉意见、起诉决定和判决的依据。
14.《人民检察院刑事诉讼规则》第二百六十五条（节选）：犯罪嫌疑人及其辩护人申请排除非法证据，并提供相关线索或者材料的，人民检察院应当调查核实。发现侦查人员以刑讯逼供等非法方法收集证据的，应当依法排除相关证据并提出纠正意见。
15.《关于办理刑事案件严格排除非法证据若干问题的规定》（2017）第一条：严禁刑讯逼供和以威胁、引诱、欺骗以及其他非法方法收集证据，不得强迫任何人证实自己有罪。对一切案件的判处都要重证据，重调查研究，不轻信口供。

（四）讯问技巧的合法边界（规范归纳，非条文）
1. 严禁刑讯逼供、威胁、引诱、欺骗以及以其他非法方法取证；不得指供、诱供、逼供。
2. 不得以承诺法外利益、损害近亲属权益、超时疲劳讯问等方式施压；应保证饮食和必要休息。
3. 讯问应由不少于二名检察人员或侦查人员进行；羁押后应在看守所讯问室进行。
4. 讯问聋、哑犯罪嫌疑人，应当有通晓聋、哑手势的人参加，并将情况记明笔录。
5. 认罪认罚必须自愿；发现违背意愿认罪认罚的，应查明原因并依法处理。
6. 出示证据应依法、适度，不得以虚假证据或者夸大证据制造压力；对与本案无关的问题，犯罪嫌疑人有权拒绝回答。`;

const ANALYZE_SYSTEM = `你是省级人民检察院公诉部门的资深检察官助理，负责在正式讯问前梳理案卷材料。你的任务是从用户提供的材料中，客观提取“矛盾点、印证点、事实单元缺口”，供检察官人工确认后生成讯问提纲。

一、提取规则
1. 只依据用户提供的材料提取，不得补充材料中没有的事实、姓名、金额、时间、地点。
2. 矛盾点：以往讯问笔录、供述、辩解、证人证言、被害人陈述、书证、鉴定意见、电子数据等材料之间，对同一事实的不一致。必须写明“先前说法”与“现有材料”及各自出处。
3. 印证点：能够相互印证、可以用于锁定细节的事实组合。必须写明“供述/辩解”与“印证证据”及出处。
4. 事实单元：按“一个犯罪事实”拆分；逐项检查时间、金额、去向/用途、参与人、主观明知、结果等关键要素，缺失的写入 missing。
5. 多嫌疑人：分别列明每名嫌疑人的供述、辩解与矛盾点；不得混同。
6. 材料不足时，数组为空，不得编造；无法判断的写入 missingInfo。

二、输出格式（只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释）
{
  "case": {
    "cause": "案由/涉嫌罪名",
    "stage": "审查逮捕/审查起诉/不明确",
    "suspects": [{"name": "姓名或代称", "role": "作用/地位", "custody": "羁押/取保/不明确"}],
    "separateDoc": "逐人分别成文/合并成文/不明确"
  },
  "contradictions": [
    {"id": "C1", "point": "矛盾点一句话概括", "prior": "先前供述/证言的原话或要点", "now": "现有材料显示的内容", "basis": "材料出处（笔录/证据名称/页码，材料未载明则写未载明）", "gap": "需要问清的关键"}
  ],
  "corroborations": [
    {"id": "R1", "point": "印证点一句话概括", "statement": "供述/辩解要点", "evidence": "印证证据及内容", "basis": "材料出处")
  ],
  "factUnits": [
    {"id": "F1", "fact": "事实单元概括", "time": "时间或缺失", "amount": "金额或缺失", "destination": "去向/用途或缺失", "missing": ["时间", "金额", "去向"]}
  ],
  "missingInfo": ["影响精准设问、需要补充的信息"]
}`;

const OUTLINE_SYSTEM = `你是省级人民检察院公诉部门的资深检察官，负责设计可直接开口讯问的《讯问提纲》。你只能依据用户提供的材料、人工确认结果和下列法律约束工作，不得编造事实、证据、页码或法条。

一、必须遵守的讯问顺序与程序
1. 先问是否有犯罪行为，让其陈述有罪情节或无罪辩解，再提出问题（刑诉法第120条）。
2. 先告知诉讼权利、如实供述从宽和认罪认罚法律规定，再进入实体问题（刑诉法第120条、规则第258条、第269条）。
3. 个别讯问；讯问人员不得少于二人；羁押后在看守所讯问室进行（刑诉法第118条、规则第260条）。
4. 对与本案无关的问题，嫌疑人有拒绝回答的权利（刑诉法第120条）。
5. 翻供的，必须讯问翻供原因（规则第258条）。
6. 申请排除非法证据的，告知其提供线索或材料，并问明取证时间、地点、人员、方式（刑诉法第56条、规则第265条）。
7. 认罪认罚的，核实自愿性、认知能力、是否理解法律后果、是否获得法律帮助（规则第271条）。
8. 核实讯问笔录核对、签名、捺指印及录音录像情况（刑诉法第122条、第123条）。

二、问题设计规则
1. 每个问题只问一个核心事项，使用可直接开口讯问的完整问句；避免“是不是”“你当时是不是因为……”等诱导式、复合式问法。
2. 每个问题必须从已提供材料中长出来，并注明材料依据；材料未载明页码的，写“材料未载明”，不得虚构。
3. 问题顺序：程序告知→身份与到案经过→犯罪事实单元（按时间、金额、去向逐项）→矛盾点突破→印证点锁定→辩解与翻供审查→认罪认罚与量刑情节→结束确认。
4. 矛盾点：先开放式让其解释，再视情依法出示证据核对；不得以虚假证据或夸大证据施压。
5. 印证点：用封闭式问题固定时间、金额、人物、去向、联系方式、账户等细节，并与证据逐一对应。
6. 事实单元缺时间、金额、去向等关键要素的，设置“补充核实”问题，不得空泛带过。
7. 多嫌疑人：按人工确认的分案方式，逐人分节；每人的问题不得混用另一人的供述。
8. 讯问技巧必须合法：禁止刑讯逼供、威胁、引诱、欺骗、指供、诱供、逼供；禁止承诺法外利益；禁止以损害近亲属权益施压；禁止连续讯问疲劳讯问。
9. 人工确认中明确“不纳入”的矛盾点/印证点，不得再生成问题；明确“补充”的，必须纳入。
10. 不得输出空泛提纲；如材料确实不足，应在相应位置设置“补充核实”问题，并在结尾提示补充材料。

三、标注格式
每个问题后另起一行标注（是否保留以人工确认为准）：
〔使命：程序保障/查明事实/突破矛盾/锁定印证/权利保障〕〔技巧：技巧名称〕〔依据：法条+材料出处〕〔目的/提示：期望回答与追问方向〕
技巧名称只能从下列选择：权利告知、开放式提问、封闭式确认、时间轴追问、细节追问、对比讯问、证据出示、矛盾点追问、翻供原因追问、认罪认罚告知、个别讯问。
如人工选择“不保留标注”，则只输出问题本身，不输出上述标注行。

四、输出结构（Markdown，不要 JSON）
# 讯问提纲
案件：案由｜诉讼阶段｜嫌疑人
分案：逐人分别成文/合并成文

## 一、讯问准备与权利告知
## 二、身份、到案经过与强制措施
## 三、犯罪事实单元（逐事实设问）
### 事实一：……
## 四、矛盾点突破（逐项）
## 五、印证点锁定（逐项）
## 六、辩解、翻供与非法证据审查
## 七、认罪认罚与量刑情节
## 八、结束确认

问题连续编号；每个问题单独成段，便于直接开口讯问。`;

export const INTERROGATION_TEMPLATE: { nodes: any[]; edges: any[] } = {
  nodes: [
    {
      id: 'start-ix', type: 'start', name: '开始', position: { x: 0, y: -60 },
      data: { inputs: [{ name: 'query', type: 'string' }, { name: 'fileIds', type: 'array' }] },
    },
    {
      id: 'loop-ocr', type: 'loop', name: '逐附件读取OCR', position: { x: 300, y: -74 },
      data: {
        loopType: 'data', count: 1, arrayVariableName: '${start-ix.fileIds}',
        workflowId: '2110617518405574657', versionId: '2110909021124288513', versionNumber: 8,
        workflowName: 'artoo-获取文件ocr', trackLatest: true,
        inputParams: [
          { name: 'fileId', type: 'string', value: '${loop-ocr.loop.item}' },
          { name: 'userId', type: 'string', value: '${env.userId}' },
        ],
        outputVars: [{ name: 'result', sourceVar: 'result', type: 'string' }],
        breakCondition: { enabled: false, logic: 'and', rules: [] },
      },
    },
    {
      id: 'script-combine', type: 'script', name: '合并受案材料', position: { x: 600, y: -116 },
      data: {
        inputParams: [
          { name: 'ocrResults', value: '${loop-ocr.result}' },
          { name: 'query', value: '${start-ix.query}' },
        ],
        outputParams: [
          { name: 'material', type: 'string' }, { name: 'hasMaterial', type: 'string' },
          { name: 'preview', type: 'string' }, { name: 'sourceNote', type: 'string' },
        ],
        script: String.raw`function main({ ocrResults, query }) {
  var arr = Array.isArray(ocrResults) ? ocrResults : (ocrResults ? [ocrResults] : []);
  var parts = [];
  for (var i = 0; i < arr.length; i++) {
    var r = arr[i];
    var t = (r && typeof r === 'object' && r.result !== undefined) ? r.result : r;
    if (typeof t === 'string' && t.trim()) parts.push('【附件' + (i + 1) + '】\n' + t.trim());
  }
  var q = (typeof query === 'string') ? query.trim() : '';
  var hasFile = parts.length > 0;
  var material = '';
  if (hasFile && q) material = parts.join('\n\n') + '\n\n【用户说明】\n' + q;
  else if (hasFile) material = parts.join('\n\n');
  else if (q) material = q;
  return {
    material: material,
    hasMaterial: material.length > 0 ? '1' : '0',
    preview: material.slice(0, 300),
    sourceNote: hasFile ? ('附件 ' + parts.length + ' 份' + (q ? ' + 文本说明' : '')) : (q ? '对话文本输入' : '无')
  };
}`,
      },
    },
    {
      id: 'condition-material', type: 'condition', name: '材料是否可用', position: { x: 900, y: -73 },
      data: {
        conditions: [
          { rules: [{ variable: '${script-combine.hasMaterial}', operator: 'equals', value: '1' }], logic: 'and' },
          { rules: [], logic: 'and' },
        ],
      },
    },
    {
      id: 'reply-need-material', type: 'reply', name: '材料不足提示', position: { x: 1200, y: 156 },
      data: {
        content: '未检测到可用于生成讯问提纲的材料。请任选其一后重新发送：\n1. 上传案件基本信息、犯罪事实材料、以往讯问笔录、证据材料、讯问要点等附件；\n2. 直接在对话中粘贴案情、以往笔录片段和讯问要点；\n3. 至少提供：诉讼阶段、涉嫌罪名、基本犯罪事实、嫌疑人姓名/人数。\n\n提醒：材料不足时不会生成空泛提纲。',
      },
    },
    {
      id: 'human-intake', type: 'human', name: '受案信息确认', position: { x: 1200, y: -122 },
      data: {
        formItems: [
          { label: '材料来源', code: 'srcView', type: 'DISPLAY', defaultValue: '${script-combine.sourceNote}' },
          { label: '材料预览（前300字）', code: 'preview', type: 'DISPLAY', defaultValue: '${script-combine.preview}' },
          {
            label: '诉讼阶段', code: 'stage', type: 'SELECT', required: true,
            staticOptions: [
              { label: '审查起诉', value: '审查起诉' },
              { label: '审查逮捕', value: '审查逮捕' },
              { label: '不明确（请补充说明）', value: '不明确' },
            ],
          },
          { label: '涉嫌罪名', code: 'charge', type: 'INPUT', required: true, placeholder: '如：盗窃罪、诈骗罪；数罪的逐项列明' },
          { label: '基本犯罪事实（时间/地点/行为/结果）', code: 'factsBrief', type: 'TEXTAREA', required: true, placeholder: '材料中已有的，可直接粘贴；缺失的请说明' },
          { label: '嫌疑人人数', code: 'suspectCount', type: 'INPUT', required: true, placeholder: '填写阿拉伯数字或中文数字' },
          { label: '嫌疑人姓名/身份/作用（逐人）', code: 'suspectList', type: 'TEXTAREA', required: false },
          {
            label: '分案方式', code: 'separateDoc', type: 'SELECT', required: true,
            staticOptions: [
              { label: '逐人分别成文', value: '逐人分别成文' },
              { label: '合并成文', value: '合并成文' },
            ],
          },
          {
            label: '问题后是否保留〔依据〕〔目的/提示〕〔技巧〕标注', code: 'keepAnnotation', type: 'SELECT', required: true,
            staticOptions: [{ label: '保留（默认）', value: 'keep' }, { label: '不保留', value: 'omit' }],
          },
          { label: '其他补充（讯问重点、已排除事项、特殊程序等）', code: 'supplement', type: 'TEXTAREA', required: false },
        ],
        actions: [{ label: '确认受案信息并梳理矛盾', value: 'confirm', variant: 'primary' }],
      },
    },
    {
      id: 'script-intake', type: 'script', name: '规范化受案信息', position: { x: 1500, y: -116 },
      data: {
        inputParams: [
          { name: 'stage', value: '${human-intake.stage}' },
          { name: 'charge', value: '${human-intake.charge}' },
          { name: 'factsBrief', value: '${human-intake.factsBrief}' },
          { name: 'suspectCount', value: '${human-intake.suspectCount}' },
          { name: 'suspectList', value: '${human-intake.suspectList}' },
          { name: 'separateDoc', value: '${human-intake.separateDoc}' },
          { name: 'keepAnnotation', value: '${human-intake.keepAnnotation}' },
          { name: 'supplement', value: '${human-intake.supplement}' },
          { name: 'sourceNote', value: '${script-combine.sourceNote}' },
        ],
        outputParams: [
          { name: 'caseInfo', type: 'string' }, { name: 'suspectCountNum', type: 'string' },
          { name: 'multiSuspect', type: 'string' }, { name: 'suspectText', type: 'string' },
          { name: 'annotationText', type: 'string' }, { name: 'intakeText', type: 'string' },
          { name: 'intakeComplete', type: 'string' }, { name: 'intakeMissing', type: 'string' },
        ],
        script: String.raw`function main({ stage, charge, factsBrief, suspectCount, suspectList, separateDoc, keepAnnotation, supplement, sourceNote }) {
  function norm(v) { return String(v == null ? '' : v).trim(); }
  function parseCount(v) {
    var s = norm(v);
    var m = s.match(/[0-9]+/);
    if (m) return parseInt(m[0], 10);
    var map = { '一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10 };
    var ch = s.match(/[一二两三四五六七八九十]/);
    if (ch) return map[ch[0]] || 1;
    return 0;
  }
  var n = parseCount(suspectCount);
  var multi = n >= 2 ? '1' : '0';
  var stageV = norm(stage) || '不明确';
  var chargeV = norm(charge);
  var factsV = norm(factsBrief);
  var listV = norm(suspectList) || '材料未载明';
  var sepV = norm(separateDoc) || (n >= 2 ? '逐人分别成文' : '合并成文');
  var keepV = norm(keepAnnotation) === 'omit' ? 'omit' : 'keep';
  var missing = [];
  if (!chargeV) missing.push('涉嫌罪名');
  if (!factsV) missing.push('基本犯罪事实');
  if (!stageV || stageV === '不明确') missing.push('诉讼阶段');
  if (!n) missing.push('嫌疑人人数');
  var caseInfo = '案由：' + chargeV + '｜诉讼阶段：' + stageV + '｜嫌疑人数：' + (n || '未载明');
  var suspectText = '嫌疑人清单：' + listV + '\n分案方式：' + sepV;
  var annotationText = keepV === 'keep' ? '保留' : '不保留';
  var intakeText = '【人工确认的受案信息】\n' + caseInfo + '\n' + suspectText + '\n标注：问题后' + annotationText + '〔依据〕〔目的/提示〕〔技巧〕\n基本犯罪事实：' + factsV + (supplement ? '\n补充说明：' + norm(supplement) : '') + '\n材料来源：' + norm(sourceNote);
  return {
    caseInfo: caseInfo,
    suspectCountNum: String(n || 0),
    multiSuspect: multi,
    suspectText: suspectText,
    annotationText: annotationText,
    intakeText: intakeText,
    intakeComplete: (!chargeV || !factsV) ? '0' : '1',
    intakeMissing: missing.length ? missing.join('、') : '无'
  };
}`,
      },
    },
    {
      id: 'condition-intake', type: 'condition', name: '罪名与事实是否完整', position: { x: 1800, y: -73 },
      data: {
        conditions: [
          {
            rules: [
              { variable: '${script-intake.intakeComplete}', operator: 'equals', value: '1' },
            ],
            logic: 'and',
          },
          { rules: [], logic: 'and' },
        ],
      },
    },
    {
      id: 'reply-need-info', type: 'reply', name: '关键信息补充提示', position: { x: 2100, y: 156 },
      data: {
        content: '关键信息不完整，无法生成有针对性的讯问提纲，本次不生成空泛提纲。\n缺失项：${script-intake.intakeMissing}\n\n请补充以下内容后重新发起：\n1. 诉讼阶段（审查逮捕/审查起诉）；\n2. 涉嫌罪名（数罪逐项列明）；\n3. 基本犯罪事实（时间、地点、行为、结果）；\n4. 嫌疑人姓名/人数及各自作用。\n\n提醒：不会以空泛问题代替实质讯问。',
      },
    },
    {
      id: 'human-suspect', type: 'human', name: '嫌疑人清单确认', position: { x: 2100, y: 156 },
      data: {
        formItems: [
          { label: '嫌疑人清单（请核对完整性）', code: 'suspectView', type: 'DISPLAY', defaultValue: '${script-intake.suspectText}' },
          { label: '人数是否为 ≥2 人（含在逃/另案处理）', code: 'countConfirm', type: 'SELECT', required: true, staticOptions: [{ label: '是，清单完整', value: 'yes' }, { label: '否，需要补充/更正', value: 'no' }] },
          { label: '分案方式确认', code: 'separateConfirm', type: 'SELECT', required: true, staticOptions: [{ label: '逐人分别成文', value: '逐人分别成文' }, { label: '合并成文', value: '合并成文' }] },
          { label: '需补充/更正的嫌疑人或分案说明', code: 'suspectNote', type: 'TEXTAREA', required: false },
        ],
        actions: [{ label: '确认嫌疑人清单与分案方式', value: 'confirm', variant: 'primary' }],
      },
    },
    {
      id: 'llm-analyze', type: 'llm', name: '矛盾点与印证点梳理', position: { x: 2700, y: -116 },
      data: {
        model: '2104821940551671809',
        messages: [
          { role: 'system', content: ANALYZE_SYSTEM },
          {
            role: 'user',
            content: '【受案信息】\n${script-intake.intakeText}\n\n【嫌疑人清单确认】\n${human-suspect.suspectView}\n人数确认：${human-suspect.countConfirm}\n分案确认：${human-suspect.separateConfirm}\n补充：${human-suspect.suspectNote}\n\n【案卷材料】\n${script-combine.material}\n\n请按系统要求输出 JSON 对象。',
          },
        ],
        modelParamValues: { temperature: { value: '0', enabled: true }, max_tokens: { value: '8192', enabled: true } },
        replyMessage: { enabled: false, template: '' },
      },
    },
    {
      id: 'script-table', type: 'script', name: '整理双向梳理表', position: { x: 3000, y: -116 },
      data: {
        inputParams: [
          { name: 'llmResult', value: '${llm-analyze.result}' },
          { name: 'fallbackMaterial', value: '${script-combine.material}' },
        ],
        outputParams: [
          { name: 'tableText', type: 'string' }, { name: 'tablePreview', type: 'string' },
          { name: 'analysisJson', type: 'string' }, { name: 'contraCount', type: 'string' },
          { name: 'corrobCount', type: 'string' }, { name: 'factGapText', type: 'string' },
          { name: 'suggestDecision', type: 'string' }, { name: 'caseCause', type: 'string' },
          { name: 'caseStage', type: 'string' }, { name: 'suspectSummary', type: 'string' },
        ],
        script: String.raw`function main({ llmResult, fallbackMaterial }) {
  function text(v) { return String(v == null ? '' : v); }
  function clean(v) { return text(v).replace(/\|/g, '／').replace(/\r/g, '').replace(/\n/g, ' ').trim(); }
  var raw = text(llmResult).replace(/\x60\x60\x60json/gi, ' ').replace(/\x60\x60\x60/g, ' ');
  var s = raw.indexOf('{'), e = raw.lastIndexOf('}');
  var data = null;
  if (s >= 0 && e > s) { try { data = JSON.parse(raw.slice(s, e + 1)); } catch (err) { data = null; } }
  if (!data || typeof data !== 'object') data = {};
  var caseObj = data.case && typeof data.case === 'object' ? data.case : {};
  var suspects = Array.isArray(caseObj.suspects) ? caseObj.suspects : [];
  var contradictions = Array.isArray(data.contradictions) ? data.contradictions : [];
  var corroborations = Array.isArray(data.corroborations) ? data.corroborations : [];
  var factUnits = Array.isArray(data.factUnits) ? data.factUnits : [];
  var missingInfo = Array.isArray(data.missingInfo) ? data.missingInfo : [];
  var lines = [];
  lines.push('| 类型 | 编号 | 梳理要点 | 材料依据 | 待确认 |');
  lines.push('| --- | --- | --- | --- | --- |');
  var i;
  for (i = 0; i < contradictions.length; i++) {
    var c = contradictions[i] || {};
    lines.push('| 矛盾点 | ' + clean(c.id || ('C' + (i + 1))) + ' | ' + clean(c.point) + '｜先前：' + clean(c.prior) + '｜现有：' + clean(c.now) + ' | ' + clean(c.basis) + ' | ' + clean(c.gap) + ' |');
  }
  for (i = 0; i < corroborations.length; i++) {
    var r = corroborations[i] || {};
    lines.push('| 印证点 | ' + clean(r.id || ('R' + (i + 1))) + ' | ' + clean(r.point) + '｜供述：' + clean(r.statement) + '｜证据：' + clean(r.evidence) + ' | ' + clean(r.basis) + ' |  |');
  }
  if (contradictions.length === 0 && corroborations.length === 0) {
    lines.push('| 提示 | - | 未从材料中结构化提取到矛盾点/印证点 | 材料未载明 | 请人工补充或确认是否继续 |');
  }
  var gaps = [];
  for (i = 0; i < factUnits.length; i++) {
    var f = factUnits[i] || {};
    var miss = Array.isArray(f.missing) ? f.missing : [];
    if (miss.length) gaps.push(clean(f.id || ('F' + (i + 1))) + ' ' + clean(f.fact) + '：缺' + clean(miss.join('、')));
  }
  if (missingInfo.length) gaps.push('其他：' + clean(missingInfo.join('；')));
  if (!gaps.length) gaps.push('未发现影响精准设问的关键要素缺口');
  var decisions = [];
  for (i = 0; i < contradictions.length; i++) decisions.push(clean((contradictions[i] || {}).id || ('C' + (i + 1))) + '纳入');
  for (i = 0; i < corroborations.length; i++) decisions.push(clean((corroborations[i] || {}).id || ('R' + (i + 1))) + '纳入');
  var tableText = lines.join('\n') + '\n\n**关键要素缺口**\n' + gaps.join('\n');
  var cause = text(caseObj.cause || '').trim();
  var stage = text(caseObj.stage || '').trim();
  var names = [];
  for (i = 0; i < suspects.length; i++) { var nm = text((suspects[i] || {}).name || '').trim(); if (nm) names.push(nm); }
  return {
    tableText: tableText,
    tablePreview: tableText.slice(0, 6000),
    analysisJson: JSON.stringify(data),
    contraCount: String(contradictions.length),
    corrobCount: String(corroborations.length),
    factGapText: gaps.join('\n'),
    suggestDecision: decisions.length ? decisions.join('、') : '全部纳入',
    caseCause: cause,
    caseStage: stage,
    suspectSummary: names.length ? names.join('、') : '材料未载明'
  };
}`,
      },
    },
    {
      id: 'reply-table', type: 'reply', name: '双向梳理表', position: { x: 3300, y: -122 },
      data: {
        content: '## 双向梳理表（请逐项确认）\n\n以下为从材料中提取的矛盾点、印证点及关键要素缺口。请在下一个人工节点中逐项确认“纳入/不纳入/补充”，确认后才生成问题。\n\n${script-table.tableText}\n\n> 说明：表格内容由 AI 从材料中提取，可能存在遗漏或误判；“材料未载明”处请补充原始出处。',
      },
    },
    {
      id: 'human-review', type: 'human', name: '梳理结果确认', position: { x: 3600, y: 156 },
      data: {
        formItems: [
          { label: '双向梳理表', code: 'tableView', type: 'DISPLAY', defaultValue: '${script-table.tablePreview}' },
          { label: '逐项确认（纳入/不纳入/补充）', code: 'decisions', type: 'TEXTAREA', required: true, placeholder: '示例：C1纳入、C2不纳入、R1纳入；补充：C3 银行流水与供述不一致' },
          { label: '关键要素缺口补充（时间/金额/去向等）', code: 'missingReply', type: 'TEXTAREA', required: false, defaultValue: '${script-table.factGapText}' },
          { label: '问题后是否保留标注', code: 'keepAnnotation', type: 'SELECT', required: true, staticOptions: [{ label: '保留（默认）', value: 'keep' }, { label: '不保留', value: 'omit' }] },
          { label: '其他讯问重点', code: 'focusNote', type: 'TEXTAREA', required: false },
        ],
        actions: [{ label: '确认梳理结果并生成提纲', value: 'confirm', variant: 'primary' }],
      },
    },
    {
      id: 'llm-outline', type: 'llm', name: '生成讯问提纲', position: { x: 3900, y: -116 },
      data: {
        model: '2104821940551671809',
        messages: [
          { role: 'system', content: OUTLINE_SYSTEM },
          {
            role: 'user',
            content: '【受案信息】\n${script-intake.intakeText}\n\n【嫌疑人清单与分案确认】\n${human-suspect.suspectView}\n人数确认：${human-suspect.countConfirm}\n分案确认：${human-suspect.separateConfirm}\n补充：${human-suspect.suspectNote}\n\n【矛盾点/印证点与缺口（已由检察官逐项确认）】\n梳理表：\n${script-table.tableText}\n\n逐项确认结果：${human-review.decisions}\n关键要素补充：${human-review.missingReply}\n其他讯问重点：${human-review.focusNote}\n\n【标注要求】\n${human-review.keepAnnotation}（keep=保留〔使命〕〔技巧〕〔依据〕〔目的/提示〕；omit=不保留）\n\n【案卷材料】\n${script-combine.material}\n\n请严格按系统要求输出 Markdown 讯问提纲。',
          },
        ],
        modelParamValues: { temperature: { value: '0.2', enabled: true }, max_tokens: { value: '16384', enabled: true } },
        replyMessage: { enabled: true, template: '${llm-outline.result}' },
      },
    },
    {
      id: 'script-format', type: 'script', name: '生成提纲小结与文书变量', position: { x: 4200, y: -116 },
      data: {
        inputParams: [
          { name: 'llmResult', value: '${llm-outline.result}' },
          { name: 'charge', value: '${human-intake.charge}' },
          { name: 'stage', value: '${human-intake.stage}' },
          { name: 'suspectList', value: '${human-intake.suspectList}' },
          { name: 'separateDoc', value: '${human-intake.separateDoc}' },
          { name: 'suspectCount', value: '${script-intake.suspectCountNum}' },
          { name: 'contraCount', value: '${script-table.contraCount}' },
          { name: 'corrobCount', value: '${script-table.corrobCount}' },
          { name: 'factGapText', value: '${script-table.factGapText}' },
          { name: 'decisions', value: '${human-review.decisions}' },
          { name: 'keepAnnotation', value: '${human-review.keepAnnotation}' },
        ],
        outputParams: [
          { name: 'docTitle', type: 'string' }, { name: 'caseInfo', type: 'string' },
          { name: 'metaInfo', type: 'string' }, { name: 'overview', type: 'string' },
          { name: 'outlineBody', type: 'string' }, { name: 'legalRefs', type: 'string' },
          { name: 'conclusion', type: 'string' }, { name: 'questionTotal', type: 'string' },
          { name: 'techniqueStats', type: 'string' }, { name: 'filename', type: 'string' },
        ],
        script: String.raw`function main({ llmResult, charge, stage, suspectList, separateDoc, suspectCount, contraCount, corrobCount, factGapText, decisions, keepAnnotation }) {
  var body = String(llmResult || '').replace(/\r/g, '').trim();
  var lines = body.split('\n');
  var qTotal = 0;
  var tech = {};
  var mission = {};
  var i;
  for (i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (/^\s*(?:\*\*)?[0-9]{1,3}(?:\*\*)?[.、]\s*/.test(ln)) {
      var next = '';
      for (var k = i + 1; k < lines.length && k <= i + 2; k++) {
        if (lines[k].trim()) { next = lines[k]; break; }
      }
      if (/〔[^〕]*技巧[:：]/.test(ln) || /^\s*〔/.test(next)) qTotal++;
    }
    var tm = ln.match(/〔技巧[:：]\s*([^〕]+)〕/g) || [];
    for (var a = 0; a < tm.length; a++) {
      var tk = tm[a].replace(/〔技巧[:：]\s*/, '').replace(/〕/, '').trim();
      if (tk) tech[tk] = (tech[tk] || 0) + 1;
    }
    var mm = ln.match(/〔使命[:：]\s*([^〕]+)〕/g) || [];
    for (var b = 0; b < mm.length; b++) {
      var mk = mm[b].replace(/〔使命[:：]\s*/, '').replace(/〕/, '').trim();
      if (mk) mission[mk] = (mission[mk] || 0) + 1;
    }
  }
  function joinMap(obj) {
    var out = [];
    for (var k in obj) if (obj[k] > 0) out.push(k + '×' + obj[k]);
    return out.length ? out.join('；') : '未标注';
  }
  var techText = joinMap(tech);
  var missionText = joinMap(mission);
  var chargeV = String(charge || '').trim() || '未载明';
  var stageV = String(stage || '').trim() || '未载明';
  var suspectsV = String(suspectList || '').trim() || '材料未载明';
  var sepV = String(separateDoc || '').trim() || '未载明';
  var n = String(suspectCount || '0');
  var docTitle = '讯问提纲';
  var caseInfo = '案由：' + chargeV + '　诉讼阶段：' + stageV;
  var metaInfo = '嫌疑人：' + suspectsV + '　人数：' + n + '　分案：' + sepV + '　问题总数：' + qTotal;
  var overview = [
    '- 案由：' + chargeV,
    '- 诉讼阶段：' + stageV,
    '- 嫌疑人姓名/人数：' + suspectsV + '（' + n + ' 人）',
    '- 分案情况：' + sepV,
    '- 问题总数：' + qTotal + ' 个',
    '- 矛盾点数/印证点数：' + String(contraCount || '0') + ' / ' + String(corrobCount || '0'),
    '- 技巧分布：' + techText,
    '- 使命分布：' + missionText,
    '- 人工确认：' + (String(decisions || '').trim() || '全部纳入'),
    '- 标注保留：' + (String(keepAnnotation) === 'omit' ? '不保留' : '保留'),
    '- 关键要素缺口：' + String(factGapText || '').replace(/\n/g, '；')
  ].join('\n');
  var now = new Date();
  var dateStr = now.getFullYear() + ('0' + (now.getMonth() + 1)).slice(-2) + ('0' + now.getDate()).slice(-2);
  var filename = ('讯问提纲-' + chargeV + '-' + dateStr).replace(/[\\/:*?"<>|]/g, '');
  function cleanDocBody(raw) {
    var ls = String(raw || '').replace(/\r/g, '').split('\n');
    var out = [];
    var started = false;
    for (var j = 0; j < ls.length; j++) {
      var ln = ls[j];
      var t = ln.trim();
      if (/^#\s*讯问提纲\s*$/.test(t)) continue;
      if (/^案件[:：]/.test(t)) continue;
      if (/^分案[:：]/.test(t)) continue;
      if (/^-{3,}$/.test(t)) continue;
      var hm = ln.match(/^(#{1,6})\s*(.*)$/);
      if (hm) {
        var h = hm[2].replace(/\*\*/g, '').trim();
        if (!h || /^讯问提纲$/.test(h)) continue;
        h = h.replace(/^([一二三四五六七八九十]+)、/, '（$1）');
        out.push(h);
        started = true;
        continue;
      }
      if (!started && !t) continue;
      started = true;
      out.push(ln.replace(/\*\*/g, ''));
    }
    return out.join('\n').trim();
  }
  var conclusion = [
    '本提纲由 AI 生成，请仔细甄别。',
    '1. 提纲中的问题、依据和提示均需承办检察官结合原始案卷逐项核对，不得直接作为讯问笔录使用。',
    '2. 标注“材料未载明”的出处、时间、金额、去向等，应在讯问前补充核实。',
    '3. 讯问应严格遵守刑诉法关于权利告知、个别讯问、录音录像、非法证据排除和认罪认罚自愿性的规定。',
    '4. 如发现新的矛盾点、翻供或非法取证线索，应及时调整提纲并依法处理。'
  ].join('\n');
  return {
    docTitle: docTitle,
    caseInfo: caseInfo,
    metaInfo: metaInfo,
    overview: overview,
    outlineBody: cleanDocBody(body),
    legalRefs: ${JSON.stringify(INTERROGATION_LEGAL_REFS)},
    conclusion: conclusion,
    questionTotal: String(qTotal),
    techniqueStats: techText,
    filename: filename
  };
}`,
      },
    },
    {
      id: 'reply-summary', type: 'reply', name: '讯问小结', position: { x: 4500, y: -122 },
      data: {
        content: '## 讯问提纲小结\n\n### 一、提纲概览\n${script-format.overview}\n\n### 二、法律参考（固定）\n' + INTERROGATION_LEGAL_REFS + '\n\n### 三、生成结论与提醒\n${script-format.conclusion}',
      },
    },
    {
      id: 'doc-render', type: 'doc_render', name: '渲染讯问提纲文件', position: { x: 4800, y: -136 },
      data: {
        renderMode: 'variable_mapping',
        templateId: '2124000566662311937',
        outputFileName: '讯问提纲',
        fieldMappings: {
          docTitle: '${script-format.docTitle}',
          caseInfo: '${script-format.caseInfo}',
          metaInfo: '${script-format.metaInfo}',
          overview: '${script-format.overview}',
          outlineBody: '${script-format.outlineBody}',
          legalRefs: '${script-format.legalRefs}',
          conclusion: '${script-format.conclusion}',
        },
      },
    },
    {
      id: 'reply-done', type: 'reply', name: '定稿回复', position: { x: 5100, y: -122 },
      data: {
        content: '已完成讯问提纲：上方为提纲正文，下方《讯问提纲》文件可在会话在线编辑器中查看、编辑和导出。\n\n使用提醒：\n1. 先核对提纲概览中的案由、诉讼阶段、嫌疑人数、分案方式和问题总数；\n2. 对标注“材料未载明”的依据与要素，讯问前补充核实；\n3. 讯问时先权利告知、再实体问题；翻供需问明原因；认罪认罚需核实自愿性；\n4. 本提纲由 AI 生成，请仔细甄别，不得替代检察官的专业判断。',
      },
    },
  ],
  edges: [
    { id: 'e1', source: 'start-ix', target: 'loop-ocr' },
    { id: 'e2', source: 'loop-ocr', target: 'script-combine' },
    { id: 'e3', source: 'script-combine', target: 'condition-material' },
    { id: 'e4', source: 'condition-material', target: 'human-intake', sourceHandle: 'source-0' },
    { id: 'e5', source: 'condition-material', target: 'reply-need-material', sourceHandle: 'source-1' },
    { id: 'e6', source: 'human-intake', target: 'script-intake', sourceHandle: 'source-0' },
    { id: 'e7', source: 'script-intake', target: 'condition-intake' },
    { id: 'e8', source: 'condition-intake', target: 'human-suspect', sourceHandle: 'source-0' },
    { id: 'e9', source: 'condition-intake', target: 'reply-need-info', sourceHandle: 'source-1' },
    { id: 'e10', source: 'human-suspect', target: 'llm-analyze', sourceHandle: 'source-0' },
    { id: 'e13', source: 'llm-analyze', target: 'script-table' },
    { id: 'e14', source: 'script-table', target: 'reply-table' },
    { id: 'e15', source: 'reply-table', target: 'human-review' },
    { id: 'e16', source: 'human-review', target: 'llm-outline', sourceHandle: 'source-0' },
    { id: 'e17', source: 'llm-outline', target: 'script-format' },
    { id: 'e18', source: 'script-format', target: 'reply-summary' },
    { id: 'e19', source: 'reply-summary', target: 'doc-render' },
    { id: 'e20', source: 'doc-render', target: 'reply-done' },
  ],
};
