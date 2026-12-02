// Mock 2.0 标签接口单测（契约与真实前端 bundle 逆向一致：GET/POST /api/tags、PUT /api/tags/workflow/{id}）
import { describe, it, expect, beforeEach } from 'vitest';
import { MockSystem, mockState, resetMock } from '../src/mock/mockSystem';

const AUTH = { 'Authorization': 'Bearer mock-token-v20-test' };

async function v20(method: string, path: string, body?: unknown) {
  const r = await MockSystem.handle('v20', method, `http://mock20${path}`, body, AUTH, 50);
  expect(r.ok).toBe(true);
  return r.body;
}

describe('Mock 2.0 标签接口', () => {
  beforeEach(() => { resetMock(); });

  it('GET /api/tags 返回预置标签（含 通用任务 green，8 色枚举）', async () => {
    const body = await v20('GET', '/api/tags');
    expect(Array.isArray(body.data)).toBe(true);
    const general = body.data.find((t: any) => t.name === '通用任务');
    expect(general?.color).toBe('green');
    expect(body.data.length).toBeGreaterThanOrEqual(8);
  });

  it('POST /api/tags 新建标签；同名复用已有标签', async () => {
    const b1 = await v20('POST', '/api/tags', { name: '脱敏测试', color: 'cyan' });
    expect(b1.data.name).toBe('脱敏测试');
    expect(b1.data.id).toBeTruthy();
    const b2 = await v20('POST', '/api/tags', { name: '脱敏测试', color: 'pink' });
    expect(b2.data.id).toBe(b1.data.id); // 去重复用，不重复建
    const b3 = await MockSystem.handle('v20', 'POST', 'http://mock20/api/tags', { name: '', color: 'blue' }, AUTH, 50);
    expect(b3.ok).toBe(false); // 空名拒绝（业务码 400）
    expect(b3.bizCode).toBe(400);
  });

  it('创建工作流带 tagIds；PUT /api/tags/workflow/{id} 覆盖设置标签', async () => {
    const create = await v20('POST', '/api/workflows', {
      name: '材料脱敏', workflowCode: 'test03_pxl_1', category: 2,
      folderId: 'folder-4', visibility: 1, description: 'Agent自动构建',
      tagIds: ['tag-general'],
    });
    const wfId = String(create.result.id);
    const wf = mockState.v20Workflows.find(w => w.id === wfId)!;
    expect(wf.tagIds).toEqual(['tag-general']);

    const put = await v20('PUT', `/api/tags/workflow/${wfId}`, { tagIds: ['tag-general', 'tag-jcy'] });
    expect(put.code).toBe(200);
    expect(wf.tagIds).toEqual(['tag-general', 'tag-jcy']);

    // 读回工作流详情也带 tagIds（真实 GET /api/workflows/{id}）
    const read = await v20('GET', `/api/workflows/${wfId}`);
    expect(read.result.tagIds).toEqual(['tag-general', 'tag-jcy']);
  });
});
