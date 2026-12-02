// 循环拆分：1.0 ApiNode.option.loop=true → 2.0 loop 节点 + 循环体子流程
//
// 真实 1.0 结构（flowData 1.0.json 实测）：
//   option.loopVariable = { value: '${svcVars.ScriptNode_X.response}', key: 'item' }
//   option.paramJson    = '{\n  "fileId": "${item}"\n}'          ← ${item} 引用循环项
//   option.apiId        = '0af5abab...'                          ← 引用型 API（多个循环可共享）
//
// 真实 2.0 生产结构（JC_08_22 / JC_08_22_OCR_SUB 实测）：
//   loop 节点 data: { loopType:'data', count:1, arrayVariableName:'${script-X.response}',
//     workflowId, versionId, versionNumber, workflowName, trackLatest:true,
//     inputParams:[{name:'fileId', type:'string', value:'${loop-8HDD06.loop.item}'}],
//     outputVars:[{name:'result', type:'array'}] }
//   循环体子流程: start{inputs:[{name:'fileId'}]} → api{body:'{"fileId":"${start-ocr.fileId}"}'}
//     → end{outputs:[{name:'content', value:'${api-ocr.body}'}]}
import type { FlowNode10, FlowJSON10 } from '../types';
import { findBizVars } from './variableRewrite';

export interface LoopBodyInfo {
  key: string;            // 去重键（同 apiId 的循环共享一个循环体）
  bodyName: string;       // 循环体名称
  bodyFlow: FlowJSON10;   // 循环体流程（start → api → end）
  /** 循环项传递参数名（如 fileId）：循环体 start 的第一个入参，对应 paramJson 中的 ${item} 引用 */
  passName: string;
  /** 循环体 start 入参键列表（passName + 体内引用的其他 bizVars） */
  passParams: string[];
  /** 循环列表来源原始表达式（如 ${svcVars.ScriptNode_X.response}），供 loop 节点 arrayVariableName */
  sourceExpr: string;
}

/** 解析 loopVariable：真实 1.0 为 {value,key} 对象，兼容旧字符串形态（legacy：字符串本身即循环项变量名） */
export function parseLoopVariable(option: Record<string, any>): { value: string; key: string; legacy: boolean } {
  const lv = option.loopVariable;
  if (lv && typeof lv === 'object') {
    return { value: String(lv.value ?? ''), key: String(lv.key ?? 'item'), legacy: false };
  }
  if (typeof lv === 'string' && lv) return { value: String(option.loopList ?? ''), key: lv, legacy: true };
  return { value: String(option.loopList ?? ''), key: 'item', legacy: false };
}

/** 从 paramJson/formData 中推导循环项传递参数名（值为 ${item}/${key} 的字段名） */
export function derivePassName(option: Record<string, any>, itemKey: string): string {
  const tokens = [`\${${itemKey}}`];
  if (itemKey !== 'item') tokens.push('${item}');
  for (const field of [String(option.paramJson ?? ''), String(option.formData ?? '')]) {
    if (!field) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(field); } catch { continue; }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const s = typeof v === 'string' ? v : JSON.stringify(v);
        if (tokens.some(t => s.includes(t))) return k;
      }
    }
  }
  return 'item';
}

/** 将循环体内 ${item}/${key} 引用改写为 ${bizVars.passName} */
function rewriteLoopVar(raw: unknown, itemKey: string, passName: string): unknown {
  if (typeof raw !== 'string') return raw;
  let out = raw;
  if (itemKey !== 'item') out = out.split(`\${${itemKey}}`).join(`\${bizVars.${passName}}`);
  return out.split('${item}').join(`\${bizVars.${passName}}`);
}

/** 从含 loop 的 ApiNode 构造循环体流程 JSON */
export function buildLoopBody(node: FlowNode10): LoopBodyInfo | null {
  const option = (node.properties?.option ?? {}) as Record<string, any>;
  const { value: sourceExpr, key: itemKey, legacy } = parseLoopVariable(option);
  // 旧字符串形态：循环项变量名即传递参数名；对象形态：从 paramJson 中 ${item}/${key} 引用推导
  const passName = legacy ? itemKey : derivePassName(option, itemKey);
  const title = node.properties?.nodeBase?.title ?? node.code;

  // 循环体内 api 副本：${item}/${key} → ${bizVars.passName}，去掉 loop 相关字段
  const rewrittenOption: Record<string, any> = {
    ...option,
    loop: false,
    loopVariable: undefined,
    loopList: undefined,
  };
  if (typeof rewrittenOption.paramJson === 'string') rewrittenOption.paramJson = rewriteLoopVar(rewrittenOption.paramJson, itemKey, passName);
  if (typeof rewrittenOption.formData === 'string') rewrittenOption.formData = rewriteLoopVar(rewrittenOption.formData, itemKey, passName);

  const apiCopy: FlowNode10 = {
    ...node,
    id: `${node.id}-bodyapi`,
    code: node.code,
    properties: {
      nodeBase: { ...(node.properties?.nodeBase ?? { code: node.code, title }) },
      option: rewrittenOption,
    },
  };

  // 循环体 start 入参：passName + 体内引用的其他 bizVars（如 ${bizVars.caseId}）
  const bodyText = JSON.stringify(rewrittenOption);
  const bizVars = findBizVars(bodyText).filter(v => v !== passName);
  const passParams = [passName, ...bizVars];
  const startParams = passParams.map(v => ({ name: v, key: v, type: 'string' }));
  const startNode: FlowNode10 = {
    id: `${node.id}-loopstart`,
    code: 'StartNode_loopStart',
    x: node.x - 200, y: node.y,
    type: 'StartNode',
    properties: {
      nodeBase: { code: 'StartNode_loopStart', title: '开始' },
      option: { paramList: startParams },
    },
  };
  const endNode: FlowNode10 = {
    id: `${node.id}-loopend`,
    code: 'EndNode_loopEnd',
    x: node.x + 200, y: node.y,
    type: 'EndNode',
    properties: {
      nodeBase: { code: 'EndNode_loopEnd', title: '结束' },
      // 生产参考：end 输出名 content，值为 api 节点的响应体输出
      option: { paramList: [{ key: 'content', value: `\${svcVars.${apiCopy.code}.response}` }] },
    },
  };

  // 去重键：引用型 API（apiId）优先——同 API 的多个循环共享一个循环体（生产实测 4 个 OCR 循环共用 1 个循环体）
  const apiId = String(option.apiId ?? '');
  const method = String(option.method ?? 'GET').toUpperCase();
  const url = String(option.url ?? option.path ?? '');
  const key = apiId ? `loopbody|api:${apiId}` : `loopbody|inline:${method}:${url}`;

  return {
    key,
    bodyName: `${title}循环体`,
    passName,
    passParams,
    sourceExpr,
    bodyFlow: {
      nodes: [startNode, apiCopy, endNode],
      edges: [
        { id: `le-${node.id}-1`, sourceNodeId: startNode.id, targetNodeId: apiCopy.id },
        { id: `le-${node.id}-2`, sourceNodeId: apiCopy.id, targetNodeId: endNode.id },
      ],
    },
  };
}
