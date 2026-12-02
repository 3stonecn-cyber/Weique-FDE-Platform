// 「材料文书优化」场景模板（现场验收）：来源 2.0 工作流 test06_pxl_2（id 2124039233799892994）
// 11 节点 / 10 边：开始 → 逐附件OCR → 合并材料 → 材料是否可用(条件) → 优化意图确认(人工)
//   → 文书优化(LLM，标记格式输出) → 整理结果(脚本) → 优化小结 → 渲染优化文件(doc_render) → 完成提示
//   条件否分支 → 缺少材料提示。两种输入场景：附件 fileIds 与对话 query 在「合并材料」统一。
// 说明：转录时仅去除回复文案中的装饰符号，节点结构/提示词/脚本与现场一致。
export const MATERIAL_OPT_TEMPLATE: { nodes: any[]; edges: any[] } = {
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
      "type": "string",
      "required": false,
      "description": "直接录入需优化的内容"
     },
     {
      "name": "fileIds",
      "type": "array",
      "required": false,
      "description": "上传的附件"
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
    "arrayVariableName": "${start-pm.fileIds}",
    "count": 1,
    "workflowId": "2110617518405574657",
    "versionId": "2120417008307843073",
    "versionNumber": 11,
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
      "name": "source",
      "type": "string"
     }
    ],
    "script": "function main({ ocrResults, query }) {\n  var arr = Array.isArray(ocrResults) ? ocrResults : (ocrResults ? [ocrResults] : []);\n  var parts = [];\n  for (var i = 0; i < arr.length; i++) {\n    var r = arr[i];\n    var t = (r && typeof r === 'object' && r.result !== undefined) ? r.result : r;\n    if (typeof t === 'string' && t.trim()) parts.push('【附件' + (i + 1) + '】\\n' + t.trim());\n  }\n  var q = String(query || '').trim();\n  if (q) parts.push('【录入内容】\\n' + q);\n  var material = parts.join('\\n\\n');\n  return { material: material, hasMaterial: material ? '1' : '0',\n           preview: material.slice(0, 200), source: arr.length ? ('附件 ' + arr.length + ' 个') : '文字录入' };\n}"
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
   "id": "human-config",
   "type": "human",
   "name": "优化意图确认",
   "position": {
    "x": 1200,
    "y": -122
   },
   "data": {
    "formItems": [
     {
      "label": "材料预览（前200字）",
      "code": "preview",
      "type": "DISPLAY",
      "defaultValue": "${script-combine.preview}"
     },
     {
      "label": "优化类型",
      "code": "optType",
      "type": "SELECT",
      "required": true,
      "staticOptions": [
       {
        "label": "润色",
        "value": "润色"
       },
       {
        "label": "改写",
        "value": "改写"
       },
       {
        "label": "精简",
        "value": "精简"
       },
       {
        "label": "扩写",
        "value": "扩写"
       },
       {
        "label": "公文规范",
        "value": "公文规范"
       },
       {
        "label": "纠错",
        "value": "纠错"
       }
      ]
     },
     {
      "label": "优化风格",
      "code": "optStyle",
      "type": "SELECT",
      "required": false,
      "staticOptions": [
       {
        "label": "庄重规范",
        "value": "庄重规范"
       },
       {
        "label": "简洁明了",
        "value": "简洁明了"
       },
       {
        "label": "详实全面",
        "value": "详实全面"
       }
      ]
     },
     {
      "label": "补充要求（可选，不明确请补充）",
      "code": "extra",
      "type": "TEXTAREA",
      "required": false
     }
    ],
    "actions": [
     {
      "label": "开始优化",
      "value": "confirm",
      "variant": "primary"
     }
    ]
   }
  },
  {
   "id": "llm-optimize",
   "type": "llm",
   "name": "文书优化",
   "position": {
    "x": 1500,
    "y": -122
   },
   "data": {
    "model": "2104821940551671809",
    "messages": [
     {
      "role": "system",
      "content": "你是机关公文与法律文书写作优化专家。你根据用户指定的优化类型、风格和补充要求，对材料进行优化：保持原意与事实不变，不增删事实、不编造数据，优化表达、结构、格式与规范。"
     },
     {
      "role": "user",
      "content": "【待优化材料】\n${script-combine.material}\n\n【优化类型】${human-config.optType}\n【优化风格】${human-config.optStyle}\n【补充要求】${human-config.extra}\n\n【输出格式（严格遵守，不用 JSON）】\n【优化后正文】\n（优化后的完整正文，直接成文）\n【修改说明】\n1. （改动点与理由）\n2. （改动点与理由）\n只输出上述两个部分，不要其他说明。"
     }
    ],
    "modelParamValues": {
     "temperature": {
      "value": "0.4",
      "enabled": true
     },
     "max_tokens": {
      "value": "8192",
      "enabled": true
     }
    },
    "responseFormat": {
     "type": "text"
    },
    "errorStrategy": {
     "type": "continue"
    },
    "replyMessage": {
     "enabled": false
    }
   }
  },
  {
   "id": "script-format",
   "type": "script",
   "name": "整理结果",
   "position": {
    "x": 1800,
    "y": -164
   },
   "data": {
    "inputParams": [
     {
      "name": "llmOut",
      "value": "${llm-optimize.result}"
     }
    ],
    "outputParams": [
     {
      "name": "optimizedBody",
      "type": "string"
     },
     {
      "name": "changeNotes",
      "type": "string"
     },
     {
      "name": "stats",
      "type": "string"
     }
    ],
    "script": "function main({ llmOut }) {\n  var t = String(llmOut || '').replace(/```/g, '');\n  var body = '', notes = '';\n  var bi = t.indexOf('【优化后正文】');\n  var ni = t.indexOf('【修改说明】');\n  if (bi >= 0) {\n    body = (ni > bi ? t.slice(bi + 7, ni) : t.slice(bi + 7)).trim();\n    if (ni >= 0) notes = t.slice(ni + 7).trim();\n  } else {\n    body = t.trim();\n  }\n  body = body.replace(/^[：:]\\s*/, '');\n  var changed = (notes && notes.trim()) ? notes.split('\\n').filter(function(x){return x.trim();}).length : 0;\n  var stats = '优化完成：正文 ' + body.length + ' 字' + (changed ? '，修改说明 ' + changed + ' 条。' : '。');\n  return { optimizedBody: body || '（未生成）', changeNotes: notes || '（无）', stats: stats };\n}"
   }
  },
  {
   "id": "reply-summary",
   "type": "reply",
   "name": "优化小结",
   "position": {
    "x": 2100,
    "y": -122
   },
   "data": {
    "content": "## 文书优化结果\n\n**${script-format.stats}**\n\n### 优化后正文\n${script-format.optimizedBody}\n\n### 修改说明\n${script-format.changeNotes}"
   }
  },
  {
   "id": "doc-render",
   "type": "doc_render",
   "name": "渲染优化文件",
   "position": {
    "x": 2400,
    "y": -136
   },
   "data": {
    "renderMode": "variable_mapping",
    "templateId": "2124039233216884737",
    "outputFileName": "材料文书优化结果",
    "fieldMappings": {
     "title": "材料文书优化结果",
     "optimizedBody": "${script-format.optimizedBody}",
     "changeNotes": "${script-format.changeNotes}"
    }
   }
  },
  {
   "id": "reply-done",
   "type": "reply",
   "name": "完成提示",
   "position": {
    "x": 2700,
    "y": -122
   },
   "data": {
    "content": "✅ 优化完成，已生成《材料文书优化结果》文件，可下载留存；如需调整风格或继续精修，请再次提交并说明要求。"
   }
  },
  {
   "id": "reply-need-material",
   "type": "reply",
   "name": "缺少材料提示",
   "position": {
    "x": 1200,
    "y": 72
   },
   "data": {
    "content": "请先上传需要优化的文书（照片/PDF/Word），或直接在提问中输入待优化内容。"
   }
  }
 ],
 "edges": [
  {
   "id": "e1",
   "source": "start-pm",
   "target": "loop-ocr",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e2",
   "source": "loop-ocr",
   "target": "script-combine",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e3",
   "source": "script-combine",
   "target": "condition-material",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e4",
   "source": "condition-material",
   "target": "human-config",
   "sourceHandle": "source-0",
   "targetHandle": null
  },
  {
   "id": "e5",
   "source": "condition-material",
   "target": "reply-need-material",
   "sourceHandle": "source-1",
   "targetHandle": null
  },
  {
   "id": "e6",
   "source": "human-config",
   "target": "llm-optimize",
   "sourceHandle": "source-0",
   "targetHandle": null
  },
  {
   "id": "e7",
   "source": "llm-optimize",
   "target": "script-format",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e8",
   "source": "script-format",
   "target": "reply-summary",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e9",
   "source": "reply-summary",
   "target": "doc-render",
   "sourceHandle": null,
   "targetHandle": null
  },
  {
   "id": "e10",
   "source": "doc-render",
   "target": "reply-done",
   "sourceHandle": null,
   "targetHandle": null
  }
 ]
};
