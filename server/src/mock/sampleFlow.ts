// Mock 示例数据：1.0 示例流程（覆盖 start/api/loop/script/llm/sub_workflow/judge/parallel/end + 内联与注册两种 API）
import type { FlowJSON10 } from '../types';

export const SAMPLE_FLOW_ID = '4b3db89e41616ec706cde67e5968adff';

export const sampleFlow: FlowJSON10 = {
  nodes: [
    {
      id: 'n1', code: 'StartNode_abc123', x: 80, y: 260, type: 'StartNode',
      properties: {
        nodeBase: { code: 'StartNode_abc123', title: '开始', version: '1.0.0' },
        option: {
          paramList: [
            { name: '材料文件ID', key: 'fileId', type: 'string' },
            { name: '案件编号', key: 'caseNo', type: 'string' },
            { name: '材料文件ID列表', key: 'fileIds', type: 'array' },
          ],
        },
      },
    },
    {
      id: 'n2', code: 'ApiNode_ocr001', x: 320, y: 260, type: 'ApiNode',
      properties: {
        nodeBase: { code: 'ApiNode_ocr001', title: '获取材料OCR', version: '1.0.0' },
        option: {
          method: 'GET', path: '/ocr/material',
          url: 'http://192.168.3.10:8080/ocr/material',
          requestType: 'GET',
          paramJson: '{"fileId":"${bizVars.fileId}"}',
          headers: [{ key: 'Content-Type', value: 'application/json' }],
          loop: true, loopVariable: 'fileId', loopList: '${bizVars.fileIds}',
        },
      },
    },
    {
      id: 'n3', code: 'ScriptNode_9DK9K9', x: 560, y: 260, type: 'ScriptNode',
      properties: {
        nodeBase: { code: 'ScriptNode_9DK9K9', title: '组装提示词', version: '1.0.0' },
        option: {
          scriptContent: `function buildPrompt(fileId, ocrText) {
  var prompt = "你是检察官助理，请分析材料：" + ocrText;
  return prompt;
}`,
        },
      },
    },
    {
      id: 'n4', code: 'ModelNode_llm001', x: 800, y: 260, type: 'ModelNode',
      properties: {
        nodeBase: { code: 'ModelNode_llm001', title: '大模型分析', version: '1.0.0' },
        option: {
          modelCode: 'deepseek-chat',
          prompt: '你是检察官助理，请分析材料：${svcVars.ScriptNode_9DK9K9.response}',
          params: { temperature: 0.7, maxTokens: 4096 },
        },
      },
    },
    {
      id: 'n5', code: 'SubProcessNode_sub001', x: 1040, y: 260, type: 'SubProcessNode',
      properties: {
        nodeBase: { code: 'SubProcessNode_sub001', title: '文书校验', version: '1.0.0' },
        option: {
          subProcessId: 'sub-wenshu-001', subProcessName: '文书校验',
          inputParams: [{ name: 'text', type: 'string', value: '${svcVars.ModelNode_llm001.result}' }],
        },
      },
    },
    {
      id: 'n6', code: 'JudgeNode_judge01', x: 1280, y: 260, type: 'JudgeNode',
      properties: {
        nodeBase: { code: 'JudgeNode_judge01', title: '条件判断', version: '1.0.0' },
        option: {
          conditions: [
            { label: '校验通过', expression: '${svcVars.SubProcessNode_sub001.response.ok} == true' },
            { label: '校验不通过', expression: '${svcVars.SubProcessNode_sub001.response.ok} == false' },
          ],
        },
      },
    },
    {
      id: 'n7', code: 'GatewayNode_gw01', x: 1520, y: 140, type: 'GatewayNode',
      properties: {
        nodeBase: { code: 'GatewayNode_gw01', title: '并行网关', version: '1.0.0' },
        option: {},
      },
    },
    {
      id: 'n8', code: 'ApiNode_api1001', x: 1760, y: 60, type: 'ApiNode',
      properties: {
        nodeBase: { code: 'ApiNode_api1001', title: '获取案件信息', version: '1.0.0' },
        option: { apiId: 'api-1001', apiCode: 'JC_API_CASEINFO' },
      },
    },
    {
      id: 'n9', code: 'ApiNode_ocr002', x: 1760, y: 220, type: 'ApiNode',
      properties: {
        nodeBase: { code: 'ApiNode_ocr002', title: '获取卷宗列表', version: '1.0.0' },
        option: {
          method: 'POST', path: '/case/documents',
          url: 'http://192.168.3.11:8080/case/documents',
          requestType: 'POST',
          body: '{"caseNo":"${bizVars.caseNo}"}',
          headers: [{ key: 'Content-Type', value: 'application/json' }],
        },
      },
    },
    {
      id: 'n10', code: 'ScriptNode_merge01', x: 2000, y: 140, type: 'ScriptNode',
      properties: {
        nodeBase: { code: 'ScriptNode_merge01', title: '汇总结果', version: '1.0.0' },
        option: {
          scriptContent: `function mergeResult(caseInfo, docs) {
  var merged = { case: caseInfo, documents: docs };
  return JSON.stringify(merged);
}`,
        },
      },
    },
    {
      id: 'n11', code: 'EndNode_end001', x: 2240, y: 260, type: 'EndNode',
      properties: {
        nodeBase: { code: 'EndNode_end001', title: '结束', version: '1.0.0' },
        option: {
          paramList: [
            { key: 'result', value: '${svcVars.SubProcessNode_sub001.response}' },
            { key: 'merge', value: '${svcVars.ScriptNode_merge01.response}' },
          ],
        },
      },
    },
  ],
  edges: [
    { id: 'e1', sourceNodeId: 'n1', targetNodeId: 'n2' },
    { id: 'e2', sourceNodeId: 'n2', targetNodeId: 'n3' },
    { id: 'e3', sourceNodeId: 'n3', targetNodeId: 'n4' },
    { id: 'e4', sourceNodeId: 'n4', targetNodeId: 'n5' },
    { id: 'e5', sourceNodeId: 'n5', targetNodeId: 'n6' },
    { id: 'e6', sourceNodeId: 'n6', targetNodeId: 'n7', type: '校验通过' },
    { id: 'e7', sourceNodeId: 'n6', targetNodeId: 'n11', type: '校验不通过' },
    { id: 'e8', sourceNodeId: 'n7', targetNodeId: 'n8' },
    { id: 'e9', sourceNodeId: 'n7', targetNodeId: 'n9' },
    { id: 'e10', sourceNodeId: 'n8', targetNodeId: 'n10' },
    { id: 'e11', sourceNodeId: 'n9', targetNodeId: 'n10' },
    { id: 'e12', sourceNodeId: 'n10', targetNodeId: 'n11' },
    { id: 'e13', sourceNodeId: 'n1', targetNodeId: 'n3', type: 'data' },
  ],
};

export const SAMPLE_SUBFLOW_ID = 'sub-wenshu-001';

export const sampleSubflow: FlowJSON10 = {
  nodes: [
    {
      id: 's1', code: 'StartNode_subStart', x: 80, y: 120, type: 'StartNode',
      properties: {
        nodeBase: { code: 'StartNode_subStart', title: '开始', version: '1.0.0' },
        option: { paramList: [{ name: '文本内容', key: 'text', type: 'string' }] },
      },
    },
    {
      id: 's2', code: 'ScriptNode_check01', x: 320, y: 120, type: 'ScriptNode',
      properties: {
        nodeBase: { code: 'ScriptNode_check01', title: '文书校验', version: '1.0.0' },
        option: {
          scriptContent: `function check(text) {
  var ok = text && text.length > 0;
  return JSON.stringify({ ok: ok, length: (text || "").length });
}`,
        },
      },
    },
    {
      id: 's3', code: 'EndNode_subEnd', x: 560, y: 120, type: 'EndNode',
      properties: {
        nodeBase: { code: 'EndNode_subEnd', title: '结束', version: '1.0.0' },
        option: { paramList: [{ key: 'result', value: '${svcVars.ScriptNode_check01.response}' }] },
      },
    },
  ],
  edges: [
    { id: 'se1', sourceNodeId: 's1', targetNodeId: 's2' },
    { id: 'se2', sourceNodeId: 's2', targetNodeId: 's3' },
  ],
};

export const SAMPLE_FLOW2_ID = 'case-info-demo-001';

/** 第二条示例流程（批量演示用）：start → api(已注册) → script → end */
export const sampleFlow2: FlowJSON10 = {
  nodes: [
    {
      id: 'm1', code: 'StartNode_xyz', x: 80, y: 160, type: 'StartNode',
      properties: {
        nodeBase: { code: 'StartNode_xyz', title: '开始', version: '1.0.0' },
        option: { paramList: [{ name: '案件编号', key: 'caseNo', type: 'string' }] },
      },
    },
    {
      id: 'm2', code: 'ApiNode_api1001b', x: 320, y: 160, type: 'ApiNode',
      properties: {
        nodeBase: { code: 'ApiNode_api1001b', title: '获取案件信息', version: '1.0.0' },
        option: { apiId: 'api-1001', apiCode: 'JC_API_CASEINFO', paramJson: '{"caseNo":"${bizVars.caseNo}"}' },
      },
    },
    {
      id: 'm3', code: 'ScriptNode_fmt01', x: 560, y: 160, type: 'ScriptNode',
      properties: {
        nodeBase: { code: 'ScriptNode_fmt01', title: '格式化结果', version: '1.0.0' },
        option: {
          scriptContent: `function fmtCase(info) {
  return JSON.stringify({ code: info && info.code ? info.code : "UNKNOWN" });
}`,
        },
      },
    },
    {
      id: 'm5', code: 'ModelNode_llm002', x: 800, y: 160, type: 'ModelNode',
      properties: {
        nodeBase: { code: 'ModelNode_llm002', title: '案情摘要大模型', version: '1.0.0' },
        option: {
          modelCode: 'qwen-turbo',
          messages: [{ role: 'system', content: '请总结以下案件信息：${svcVars.ScriptNode_fmt01.response}' }],
        },
      },
    },
    {
      id: 'm4', code: 'EndNode_xyz', x: 1040, y: 160, type: 'EndNode',
      properties: {
        nodeBase: { code: 'EndNode_xyz', title: '结束', version: '1.0.0' },
        option: { paramList: [{ key: 'result', value: '${svcVars.ModelNode_llm002.response}' }] },
      },
    },
  ],
  edges: [
    { id: 'me1', sourceNodeId: 'm1', targetNodeId: 'm2' },
    { id: 'me2', sourceNodeId: 'm2', targetNodeId: 'm3' },
    { id: 'me3', sourceNodeId: 'm3', targetNodeId: 'm5' },
    { id: 'me4', sourceNodeId: 'm5', targetNodeId: 'm4' },
  ],
};

/** 1.0 已注册 API 配置 */
export const mockV10ApiConfigs = [
  {
    id: 'api-1001', code: 'JC_API_CASEINFO', name: '获取案件信息',
    method: 'GET', path: '/case/info', url: 'http://192.168.3.11:8080/case/info',
    headers: [], body: '', authType: 'NONE',
  },
];

/** 1.0 大模型配置（真实结构：POST /system/aiLlmProvider/grid 响应行，13 条与现场一致） */
export const mockV10Models = [
  { id: 'mdl-001', name: 'Qwen3-32B', code: 'Qwen3-32B', supplierCode: 'private', supplierCode_dictText: '私有化部署模型', url: 'http://143.74.16.220:8904/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '32768', value: '4000', desc: '最大输出 token', isUse: 1 }, { name: 'temperature', code: 'temperature', dataType: '1', min: '0', max: '2', value: '0.7', desc: '采样温度', isUse: 1 }]) },
  { id: 'mdl-002', name: 'Qwen3-72B', code: 'Qwen3-72B', supplierCode: 'private', supplierCode_dictText: '私有化部署模型', url: 'http://143.74.16.220:8903/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '32768', value: '4000', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-003', name: 'Qwen2.5-14B', code: 'Qwen2.5-14B', supplierCode: 'private', supplierCode_dictText: '私有化部署模型', url: 'http://143.74.16.220:8902/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '16384', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-004', name: 'Qwen2.5-7B', code: 'Qwen2.5-7B', supplierCode: 'private', supplierCode_dictText: '私有化部署模型', url: 'http://143.74.16.220:8901/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '16384', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-005', name: 'DeepSeek-V3', code: 'deepseek-chat', supplierCode: 'ds', supplierCode_dictText: 'DeepSeek', url: 'https://api.deepseek.com/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '4096', desc: '最大输出 token', isUse: 1 }, { name: 'temperature', code: 'temperature', dataType: '1', min: '0', max: '2', value: '0.7', desc: '采样温度', isUse: 1 }]) },
  { id: 'mdl-006', name: 'DeepSeek-R1', code: 'deepseek-reasoner', supplierCode: 'ds', supplierCode_dictText: 'DeepSeek', url: 'https://api.deepseek.com/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '4096', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-007', name: '通义千问-qwen-turbo', code: 'qwen-turbo', supplierCode: 'ali', supplierCode_dictText: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-008', name: '智谱清言-glm-4', code: 'glm-4', supplierCode: 'zhipu', supplierCode_dictText: '智谱AI', url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-009', name: '文心一言-ERNIE-Bot-turbo', code: 'ERNIE-Bot-turbo', supplierCode: 'baidu', supplierCode_dictText: '百度千帆', url: 'https://qianfan.baidubce.com/v2/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '4096', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-010', name: '讯飞星火-generalv3.5', code: 'generalv3.5', supplierCode: 'xf', supplierCode_dictText: '讯飞开放平台', url: 'https://spark-api-open.xf-yun.com/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-011', name: '通义法睿', code: 'fa-rui', supplierCode: 'ali', supplierCode_dictText: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '4096', desc: '最大输出 token', isUse: 1 }, { name: 'temperature', code: 'temperature', dataType: '1', min: '0', max: '1', value: '0.3', desc: '采样温度', isUse: 1 }]) },
  { id: 'mdl-012', name: '混元-turbo', code: 'hunyuan-turbo', supplierCode: 'tencent', supplierCode_dictText: '腾讯混元', url: 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
  { id: 'mdl-013', name: 'Kimi-Moonshot-V1', code: 'moonshot-v1-8k', supplierCode: 'moonshot', supplierCode_dictText: '月之暗面', url: 'https://api.moonshot.cn/v1/chat/completions', modelProps: JSON.stringify([{ name: 'max_tokens', code: 'max_tokens', dataType: '0', min: '0', max: '8192', value: '2048', desc: '最大输出 token', isUse: 1 }]) },
];

/** 2.0 预置 LLM 配置（固定 id，供模型匹配演示） */
export const mockV20LlmConfigs = [
  // apiKey 为演示掩码用（假值）：列表读取时前端只见 •••••••，原值不回显不落盘
  { id: 'llm-deepseek', name: 'DeepSeek-V3', modelName: 'deepseek-v3', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', apiKey: 'sk-mock-demo-0000000000000000000000', status: 1 },
  { id: 'llm-qwen', name: '通义千问', modelName: 'qwen-turbo', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', status: 1 },
  { id: 'llm-glm', name: '智谱清言', modelName: 'glm-4', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', status: 1 },
  { id: 'llm-spark', name: '讯飞星火', modelName: 'generalv3.5', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', status: 1 },
  { id: 'llm-ernie', name: '文心一言', modelName: 'ERNIE-Bot-turbo', endpoint: 'http://192.168.1.117:1880/v1/chat/completions', status: 1 },
];

/** 2.0 预置 API 配置（供 API 复用候选演示；对齐真实 2.0 的 JC_08_22_* 占位配置与案件服务） */
export const mockV20ApiConfigs = [
  { id: 'api-seed-caseinfo', name: '获取案件信息', method: 'GET', path: '/case/info', url: 'http://192.168.3.11:8080/case/info', apiCode: 'JC_API_CASEINFO', serviceAddressId: '2116503638029217794' },
  { id: 'api-seed-ocr', name: 'JC_08_22_OCR内容', method: 'POST', path: '/placeholder/ocr', url: 'http://192.168.3.10:8080/placeholder/ocr', serviceAddressId: '2116503638029217793' },
  { id: 'api-seed-material', name: 'JC_08_22_材料匹配', method: 'POST', path: '/placeholder/material', url: 'http://192.168.3.10:8080/placeholder/material', serviceAddressId: '2116503638029217793' },
  { id: 'api-seed-fact', name: 'JC_08_22_罪名事实', method: 'POST', path: '/placeholder/fact', url: 'http://192.168.3.10:8080/placeholder/fact', serviceAddressId: '2116503638029217793' },
];

/** Mock 运行接口响应样例（含 token 用量，供对比测试展示） */
export function mockRunResponse(system: 'v10' | 'v20', inputs: unknown) {
  const inner = {
    success: true,
    result: {
      status: 'COMPLETED',
      output: {
        summary: `${system === 'v10' ? '1.0' : '2.0'} 运行成功`,
        inputEcho: inputs,
        analysis: '材料分析完成：未发现异常要素。',
        ok: true,
        length: 128,
      },
    },
    usage: { promptTokens: 512, completionTokens: 96, totalTokens: 608 },
  };
  // 1.0 约定 result.*；2.0 约定 data.*（与两系统契约一致）
  if (system === 'v10') {
    return { result: { data: inner }, requestId: `mock-run-${Date.now()}` };
  }
  return { code: 200, message: 'success', data: inner, requestId: `mock-run-${Date.now()}` };
}
