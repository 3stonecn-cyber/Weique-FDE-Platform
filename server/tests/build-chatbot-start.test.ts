import { describe, it, expect } from 'vitest';
import { emptyRequirement, generateIr, buildDsl, validateBuild, normalizeChatbotStartInputs } from '../src/build';
import type { Dsl } from '../src/build';

function chatbotReq() {
  const req = emptyRequirement();
  req.name = '测试对话助手';
  req.code = 'test_chat_1';
  req.appType = 'chatbot';
  req.inputs = [{ name: 'query', type: 'string', required: true, description: '文本输入' }];
  req.steps = [{ id: 's1', title: '处理', kind: 'analyze', detail: '处理输入' }];
  return req;
}

describe('Chatbot 开始节点 fileIds（2.0 平台硬校验）', () => {
  it('buildDsl 自动补齐 query + fileIds，且不改动原输入语义', () => {
    const req = chatbotReq();
    const dsl = buildDsl(req, generateIr(req));
    const start: any = dsl.nodes.find(n => n.type === 'start');
    expect(start).toBeTruthy();
    expect(start.data.inputs.map((i: any) => i.name)).toEqual(['query', 'fileIds']);
    expect(start.data.inputs.find((i: any) => i.name === 'query').required).toBe(true);
    expect(start.data.inputs.find((i: any) => i.name === 'fileIds').type).toBe('array');
  });

  it('归一化幂等：重复执行不产生重复参数', () => {
    const req = chatbotReq();
    const dsl = buildDsl(req, generateIr(req));
    const again = normalizeChatbotStartInputs(JSON.parse(JSON.stringify(dsl)), 'chatbot');
    const start: any = again.nodes.find(n => n.type === 'start');
    expect(start.data.inputs.filter((i: any) => i.name === 'fileIds')).toHaveLength(1);
    expect(start.data.inputs.filter((i: any) => i.name === 'query')).toHaveLength(1);
  });

  it('WorkFlow 不受影响（仅 Chatbot 需要 fileIds）', () => {
    const req = { ...chatbotReq(), appType: 'workflow' as const };
    req.steps = [{ id: 's1', title: '结束', kind: 'end', detail: '' } as any];
    const dsl = buildDsl(req as any, generateIr(req as any));
    const start: any = dsl.nodes.find(n => n.type === 'start');
    expect(start.data.inputs.map((i: any) => i.name)).toEqual(['query']);
  });

  it('validateBuild 对缺失 fileIds 的 DSL 给出阻断错误', () => {
    const req = chatbotReq();
    const dsl: Dsl = {
      nodes: [{ id: 'start', type: 'start', name: '开始', position: { x: 0, y: 0 }, data: { inputs: [{ name: 'query', type: 'string', required: true, description: '' }] } }],
      edges: [],
      globalVariables: [],
      metadata: { name: '测试' },
    } as unknown as Dsl;
    const v = validateBuild(req, dsl);
    const c = v.checks.find(x => x.id === 'CHATBOT_FILEIDS_MISSING');
    expect(c?.level).toBe('error');
    expect(c?.detail).toContain('fileIds');
  });
});
