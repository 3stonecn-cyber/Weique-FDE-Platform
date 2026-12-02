// Phase 6 提示词版本：采集器纯函数单测（extractLlmRows / lineDiff / buildVersionDiff / buildNodeHistory / versionChangeStatus）
import { describe, it, expect, vi } from 'vitest';

// 内存替代 db 层：prompts 按 versionId 存储，versions 按 workflowId 存储
const mem = vi.hoisted(() => {
  const prompts = new Map<string, any[]>();
  const versions = new Map<string, any[]>();
  return {
    prompts, versions,
    listPwPrompts: (versionId: string) => prompts.get(versionId) ?? [],
    listPwVersions: (workflowId: string) => versions.get(workflowId) ?? [],
    listPwPromptsByWorkflow: (workflowId: string) => {
      const out: any[] = [];
      for (const [vid, rows] of prompts) for (const r of rows) if (r.workflowId === workflowId) out.push({ ...r, versionId: vid });
      return out;
    },
  };
});

vi.mock('../src/db', () => ({
  listPwPrompts: mem.listPwPrompts,
  listPwVersions: mem.listPwVersions,
  listPwPromptsByWorkflow: mem.listPwPromptsByWorkflow,
}));

import { extractLlmRows, lineDiff, buildVersionDiff, buildNodeHistory, versionChangeStatus, buildVersionChanges } from '../src/promptCollect';

/** 构造一条提示词行（与 db PwPrompt 行形状一致） */
function pr(versionId: string, nodeId: string, nodeName: string, role: string, content: string, model = 'm1') {
  return { id: 1, collectId: 1, workflowId: 'wf1', versionId, nodeId, nodeName, role, content, contentHash: content + '#h', contentLen: content.length, model, createdAt: '2026-11-21 00:00:00' };
}
function ver(id: string, versionNumber: number) {
  return { id, workflowId: 'wf1', versionNumber, publishDescription: null, versionStatus: 'published', createdAt: null, llmNodeCount: 0, promptCount: 0 };
}

describe('extractLlmRows（DSL llm 节点提示词抽取）', () => {
  it('抽取 llm 节点 system/user 消息并保留 nodeId/name/model', () => {
    const dsl = {
      nodes: [
        {
          id: 'llm-1', type: 'llm', name: '焦点组A', data: {
            model: 'model-deepseek',
            messages: [
              { role: 'system', content: '你是审查助手。' },
              { role: 'user', content: '请审查：\n${script.input}' },
            ],
          },
        },
        { id: 'intent-1', type: 'intent', name: '意图识别', data: { model: 'model-qwen', messages: [{ role: 'user', content: '识别意图' }] } },
        { id: 'llm-2', type: 'llm', name: '无消息节点', data: { model: 'm', messages: [] } },
        { id: 'llm-3', type: 'llm', name: '仅assistant', data: { model: 'm', messages: [{ role: 'assistant', content: '忽略我' }] } },
        { id: 'llm-4', type: 'llm', name: '内容非字符串', data: { messages: [{ role: 'user', content: { a: 1 } }] } },
      ],
      edges: [],
    };
    const rows = extractLlmRows(dsl);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ nodeId: 'llm-1', nodeName: '焦点组A', nodeType: 'llm', role: 'system', model: 'model-deepseek' });
    expect(rows[1].content).toContain('${script.input}');
    expect(rows[2]).toMatchObject({ nodeId: 'intent-1', role: 'user', model: 'model-qwen' });
    // assistant 被跳过、空 messages 跳过、非字符串 content 序列化
    expect(rows.find(r => r.nodeId === 'llm-2')).toBeUndefined();
    expect(rows.find(r => r.role === 'assistant')).toBeUndefined();
    expect(rows.find(r => r.nodeId === 'llm-4')?.content).toBe(JSON.stringify({ a: 1 }));
    // contentHash = sha1 前 16 位（相同内容一致、不同内容不同）
    expect(rows[0].contentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(rows[0].contentHash).not.toBe(rows[1].contentHash);
  });

  it('空 DSL / 非对象输入返回空数组', () => {
    expect(extractLlmRows(null)).toEqual([]);
    expect(extractLlmRows({})).toEqual([]);
    expect(extractLlmRows({ nodes: [{ id: 'x', type: 'start', data: {} }] })).toEqual([]);
  });

  it('兼容 messages 为 JSON 字符串、嵌套 config / modelConfig、human 角色', () => {
    const dsl = {
      nodes: [
        {
          id: 'a', type: 'llm', name: '字符串 messages', data: {
            messages: JSON.stringify([
              { role: 'system', content: '系统A' },
              { role: 'human', content: '用户A' },
            ]),
          },
        },
        {
          id: 'b', type: 'llm', name: '嵌套 config', data: {
            config: { messages: [{ role: 'user', content: '用户B' }] },
          },
        },
        {
          id: 'c', type: 'llm', name: '嵌套 modelConfig', data: {
            modelConfig: { messages: [{ role: 'SYSTEM', content: '系统C' }] },
          },
        },
      ],
    };
    const rows = extractLlmRows(dsl);
    expect(rows.map(r => `${r.nodeId}/${r.role}`)).toEqual(['a/system', 'a/user', 'b/user', 'c/system']);
    expect(rows.find(r => r.nodeId === 'a' && r.role === 'user')?.content).toBe('用户A');
  });

  it('多模态 content 压平为文本；重复内容去重', () => {
    const dsl = {
      nodes: [{
        id: 'm', type: 'llm', name: '多模态', data: {
          messages: [
            { role: 'system', content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] },
            { role: 'system', content: '第一段第二段' },
            { role: 'user', content: { text: '对象内容' } },
          ],
        },
      }],
    };
    const rows = extractLlmRows(dsl);
    // 两条 system 文本相同 → 去重为 1 条；user 对象取 text
    expect(rows.map(r => `${r.role}:${r.content}`)).toEqual(['system:第一段第二段', 'user:对象内容']);
  });

  it('无 messages 时回退显式 systemPrompt / userPrompt / prompt 字段', () => {
    const dsl = {
      nodes: [
        { id: 'p1', type: 'llm', name: '显式字段', data: { systemPrompt: '系统提示', userPrompt: '用户提示' } },
        { id: 'p2', type: 'llm', name: 'instructions', data: { instructions: '指令内容' } },
        { id: 'p3', type: 'llm', name: 'prompt 对象', data: { prompt: { system: 'S3', user: 'U3' } } },
        { id: 'p4', type: 'llm', name: '空白', data: { systemPrompt: '   ' } },
      ],
    };
    const rows = extractLlmRows(dsl);
    expect(rows.map(r => `${r.nodeId}/${r.role}:${r.content}`)).toEqual([
      'p1/system:系统提示', 'p1/user:用户提示',
      'p2/system:指令内容',
      'p3/system:S3', 'p3/user:U3',
    ]);
  });
});

describe('lineDiff（LCS 行级差异）', () => {
  it('新增/删除/相同行正确标注', () => {
    const d = lineDiff('a\nb\nc', 'a\nx\nc\nd');
    expect(d.map(l => `${l.type}:${l.text}`)).toEqual(['same:a', 'removed:b', 'added:x', 'same:c', 'added:d']);
  });
  it('完全相同 → 全部 same；完全不同 → removed+added', () => {
    // 行级 diff 现在带行号（fromLn/toLn），便于定位
    expect(lineDiff('x', 'x')).toEqual([{ type: 'same', text: 'x', fromLn: 1, toLn: 1 }]);
    const d = lineDiff('x', 'y');
    expect(d.map(l => l.type)).toEqual(['removed', 'added']);
  });
});

describe('buildVersionDiff（两版本提示词对比）', () => {
  it('modified / added / removed / unchanged 分类与行级 diff', () => {
    mem.prompts.set('v1', [
      pr('v1', 'n1', '节点一', 'system', '规则A\n规则B'),
      pr('v1', 'n1', '节点一', 'user', '输入'),
      pr('v1', 'n2', '节点二', 'system', '不变内容'),
    ]);
    mem.prompts.set('v2', [
      pr('v2', 'n1', '节点一', 'system', '规则A\n规则B2'),
      pr('v2', 'n1', '节点一', 'user', '输入'),
      pr('v2', 'n3', '节点三', 'system', '新节点内容'),
    ]);
    const diffs = buildVersionDiff('wf1', 'v1', 'v2');
    expect(diffs).toHaveLength(4);
    const byKey = Object.fromEntries(diffs.map(d => [d.key, d]));
    expect(byKey['n1/system'].status).toBe('modified');
    expect(byKey['n1/system'].diff).toBeDefined();
    expect(byKey['n1/system'].addedCount).toBe(1);
    expect(byKey['n1/system'].removedCount).toBe(1);
    expect(byKey['n1/system'].sameCount).toBe(1);
    expect(byKey['n1/user'].status).toBe('unchanged');
    expect(byKey['n3/system'].status).toBe('added');
    expect(byKey['n3/system'].contentFrom).toBeNull();
    expect(byKey['n2/system'].status).toBe('removed');
    expect(byKey['n2/system'].contentTo).toBeNull();
  });
});

describe('buildNodeHistory（节点提示词演化时间线）', () => {
  it('new → modified → unchanged 及 removed 补齐', () => {
    mem.versions.set('wf1', [ver('v1', 1), ver('v2', 2), ver('v3', 3)]);
    mem.prompts.set('v1', [pr('v1', 'n1', '节点一', 'system', '内容1')]);
    mem.prompts.set('v2', [pr('v2', 'n1', '节点一', 'system', '内容2'), pr('v2', 'n2', '节点二', 'user', '新加')]);
    mem.prompts.set('v3', [pr('v3', 'n1', '节点一', 'system', '内容2')]);
    const hist = buildNodeHistory('wf1');
    expect(hist).toHaveLength(2);
    const h1 = hist.find(h => h.nodeId === 'n1')!;
    expect(h1.versions.map(v => v.status)).toEqual(['new', 'modified', 'unchanged']);
    const h2 = hist.find(h => h.nodeId === 'n2')!;
    // n2 在 v2 新增、v3 移除 → v2:new、v3:removed（v1 未出现不标记）
    expect(h2.versions.map(v => v.status)).toEqual(['new', 'removed']);
    expect(h2.versions.map(v => v.versionNumber)).toEqual([2, 3]);
  });
});

describe('versionChangeStatus（相对上一版本变更判定）', () => {
  it('first / modified / unchanged / 未知版本 null', () => {
    mem.versions.set('wf1', [ver('v1', 1), ver('v2', 2), ver('v3', 3)]);
    mem.prompts.set('v1', [pr('v1', 'n1', 'n', 'system', 'A')]);
    mem.prompts.set('v2', [pr('v2', 'n1', 'n', 'system', 'A')]); // 与 v1 相同
    mem.prompts.set('v3', [pr('v3', 'n1', 'n', 'system', 'B')]); // 修改
    expect(versionChangeStatus('wf1', 'v1')).toBe('first');
    expect(versionChangeStatus('wf1', 'v2')).toBe('unchanged');
    expect(versionChangeStatus('wf1', 'v3')).toBe('modified');
    expect(versionChangeStatus('wf1', 'nope')).toBeNull();
  });
});

describe('buildVersionChanges（版本卡片 S/U 变更摘要）', () => {
  it('首版/修改/新增/移除/无变化 与 system/user 计数', () => {
    mem.versions.set('wf1', [ver('v1', 1), ver('v2', 2), ver('v3', 3)]);
    mem.prompts.set('v1', [
      pr('v1', 'n1', '节点一', 'system', 'A'),
      pr('v1', 'n1', '节点一', 'user', '输入1'),
      pr('v1', 'n2', '节点二', 'system', 'S'),
    ]);
    // v2：n1/user 修改、n2 移除、n3 新增
    mem.prompts.set('v2', [
      pr('v2', 'n1', '节点一', 'system', 'A'),
      pr('v2', 'n1', '节点一', 'user', '输入2'),
      pr('v2', 'n3', '节点三', 'system', '全新'),
    ]);
    mem.prompts.set('v3', [
      pr('v3', 'n1', '节点一', 'system', 'A'),
      pr('v3', 'n1', '节点一', 'user', '输入2'),
      pr('v3', 'n3', '节点三', 'system', '全新'),
    ]);
    const ch = buildVersionChanges('wf1');
    expect(ch.v1.status).toBe('first');
    expect(ch.v1.changed).toBe(0);
    expect(ch.v1).toMatchObject({ systemTotal: 2, userTotal: 1 });
    expect(ch.v2.status).toBe('modified');
    expect(ch.v2).toMatchObject({ modified: 1, added: 1, removed: 1, changed: 3, systemCount: 2, userCount: 1, systemTotal: 2, userTotal: 1, changedNodeCount: 3 });
    const statuses = Object.fromEntries(ch.v2.items.map(i => [`${i.nodeId}/${i.role}`, i.status]));
    expect(statuses).toMatchObject({ 'n1/user': 'modified', 'n2/system': 'removed', 'n3/system': 'new' });
    expect(ch.v3.status).toBe('unchanged');
    expect(ch.v3.changed).toBe(0);
  });
});
