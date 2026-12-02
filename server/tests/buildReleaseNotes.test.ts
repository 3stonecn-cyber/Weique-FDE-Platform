import { describe, it, expect } from 'vitest';
import { summarizeVersionDsl } from '../src/buildReleaseNotes';

const dsl = (nodes: any[], edges: any[] = []) => ({ nodes, edges });

describe('发布说明自动摘要', () => {
  it('首个版本给出节点/连线与关键类型概况', () => {
    const cur = dsl([
      { id: 's', name: '开始', type: 'start' },
      { id: 'l1', name: '生成提纲', type: 'llm' },
      { id: 'h1', name: '确认', type: 'human' },
      { id: 'd1', name: '渲染文书', type: 'doc_render' },
    ], [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }]);
    const s = summarizeVersionDsl(cur, null);
    expect(s).toContain('4 节点');
    expect(s).toContain('3 连线');
    expect(s).toContain('1 个LLM');
    expect(s).toContain('1 个人工确认');
    expect(s).toContain('1 个文书渲染');
  });

  it('对比上一版输出新增/移除/调整与连线变化', () => {
    const prev = dsl([
      { id: 's', name: '开始', type: 'start' },
      { id: 'a', name: '合并材料', type: 'script', data: { x: 1 } },
      { id: 'b', name: '生成提纲', type: 'llm', data: { prompt: 'v1' } },
    ], [{ id: 'e1' }, { id: 'e2' }]);
    const cur = dsl([
      { id: 's', name: '开始', type: 'start' },
      { id: 'b', name: '生成提纲', type: 'llm', data: { prompt: 'v2' } },
      { id: 'c', name: '讯问小结', type: 'reply' },
      { id: 'd', name: '渲染', type: 'doc_render' },
    ], [{ id: 'e1' }, { id: 'e3' }, { id: 'e4' }]);
    const s = summarizeVersionDsl(cur, prev, { previousVersionNumber: 6 });
    expect(s).toContain('较 v6');
    expect(s).toContain('新增 2 个节点');
    expect(s).toContain('「讯问小结」');
    expect(s).toContain('移除 1 个（「合并材料」）');
    expect(s).toContain('调整 1 个节点配置');
    expect(s).toContain('连线 +1');
  });

  it('与上一版完全一致时明确说明未变更', () => {
    const cur = dsl([{ id: 's', name: '开始', type: 'start' }], [{ id: 'e1' }]);
    expect(summarizeVersionDsl(cur, cur)).toContain('内容未变更');
  });

  it('无效 DSL 返回空串，超长摘要截断到 200 字以内', () => {
    expect(summarizeVersionDsl(null, null)).toBe('');
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, name: `非常长的节点名称第${i}号用于测试截断`, type: 'llm' }));
    const s = summarizeVersionDsl(dsl(many, []), dsl([], []));
    expect(s.length).toBeLessThanOrEqual(200);
  });
});
