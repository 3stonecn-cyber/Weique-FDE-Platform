// 回归测试：锁定 2026-11-22 修复的两个缺陷
//  ① SCRIPT_OUTPUT_MISMATCH 对嵌套 return / ES6 简写的误报
//  ② importDslPayload 对「format:'wmc-dsl' + 顶层 nodes」的丢图
import { describe, it, expect } from 'vitest';
import { validateBuild, importDslPayload } from '../src/build';
import type { BuildRequirement } from '../src/types';

const req = {
  appType: 'workflow', name: 't', code: 't1', description: '',
  category: 1, folderId: null, visibility: 1, tags: [], model: null, modelName: null,
  inputs: [], steps: [], interactions: [], outputs: [],
  capabilities: [], clarifications: [], expect: {}, scenario: null,
} as unknown as BuildRequirement;

/** 构造「start → script → end」最小图，脚本输出 result/code/items */
function graphWith(script: string) {
  return {
    nodes: [
      { id: 'start', type: 'start', name: '开始', position: { x: 0, y: 0 }, data: { inputs: [] } },
      {
        id: 's1', type: 'script', name: '脚本', position: { x: 200, y: 0 },
        data: {
          inputParams: [],
          outputParams: [{ name: 'result', type: 'object' }, { name: 'code', type: 'string' }, { name: 'items', type: 'array' }],
          script,
        },
      },
      { id: 'end', type: 'end', name: '结束', position: { x: 400, y: 0 }, data: { outputs: [{ name: 'out', type: 'string', value: '${s1.code}' }] } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 's1', sourceHandle: 'source-0', targetHandle: 'target-0' },
      { id: 'e2', source: 's1', target: 'end', sourceHandle: 'source-0', targetHandle: 'target-0' },
    ],
  };
}

const mismatch = (dsl: any) => validateBuild(req, dsl as any).checks.filter(c => c.id === 'SCRIPT_OUTPUT_MISMATCH');

describe('SCRIPT_OUTPUT_MISMATCH：return 键解析', () => {
  it('嵌套对象字面量不误报', () => {
    expect(mismatch(graphWith('function main() { return { result: {}, code: "x", items: [] }; }'))).toHaveLength(0);
  });

  it('深层嵌套 + 字符串内的花括号不误报', () => {
    expect(mismatch(graphWith('function main() { return { result: { a: { b: 1 } }, code: "}", items: [1, 2] }; }'))).toHaveLength(0);
  });

  it('ES6 简写键被正确识别', () => {
    expect(mismatch(graphWith('function main() { var result = {}, code = "x", items = []; return { result, code, items }; }'))).toHaveLength(0);
  });

  it('真正缺键仍然报错（不能因修复而漏判）', () => {
    const errors = mismatch(graphWith('function main() { return { result: {}, code: "x" }; }'));
    expect(errors).toHaveLength(1);
    expect(errors[0].detail).toContain('items');
  });
});

describe('importDslPayload：两种导出形态', () => {
  const nodes = [
    { id: 'start', type: 'start', name: '开始', position: { x: 0, y: 0 }, data: { inputs: [] } },
    { id: 'end', type: 'end', name: '结束', position: { x: 200, y: 0 }, data: { outputs: [] } },
  ];
  const edges = [{ id: 'e1', source: 'start', target: 'end', sourceHandle: 'source-0', targetHandle: 'target-0' }];

  it('官方形态：图在 data.dsl 下', () => {
    const r = importDslPayload({ format: 'wmc-dsl', name: 'A', dsl: { nodes, edges } });
    expect(r.ir?.nodes.length).toBe(2);
    expect(r.ir?.edges.length).toBe(1);
    expect(r.name).toBe('A');
  });

  it('兼容形态：带 format 但 nodes 在顶层（此前会丢图）', () => {
    const r = importDslPayload({ format: 'wmc-dsl', nodes, edges });
    expect(r.ir?.nodes.length).toBe(2);
    expect(r.ir?.edges.length).toBe(1);
  });

  it('裸 2.0 DSL：无 format', () => {
    const r = importDslPayload({ nodes, edges });
    expect(r.ir?.nodes.length).toBe(2);
    expect(r.requirement.appType).toBe('workflow');
  });
});
