import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestWithAuth = vi.fn();

vi.mock('../src/httpClient', () => ({
  redact: (s: string) => s,
  truncate: (s: string) => s,
}));

vi.mock('../src/auth', () => ({
  requestWithAuth: (...args: unknown[]) => requestWithAuth(...(args as [])),
  extractPath: (obj: any, path: string) => path.split('.').reduce((cur, seg) => (cur == null ? undefined : cur[seg]), obj),
}));

import { readFlowById } from '../src/api10';

describe('api10.readFlowById', () => {
  beforeEach(() => requestWithAuth.mockReset());

  it('使用 rowId 参数读取流程（1.0 前端 flowDesign 的实际约定）', async () => {
    const flow = { nodes: [{ id: 'n1' }], edges: [] };
    requestWithAuth.mockResolvedValue({
      ok: true, httpStatus: 200, bizCode: 200, method: 'GET', url: '',
      body: { success: true, result: { metaInfo: JSON.stringify(flow) } },
      text: '{}',
    });
    const out = await readFlowById('abc123');
    expect(out.flow).toEqual(flow);
    const path = requestWithAuth.mock.calls[0][1] as string;
    expect(path).toContain('rowId=abc123');
    expect(path).not.toContain('?id=');
  });

  it('result 为空时给出可排查的错误信息', async () => {
    requestWithAuth.mockResolvedValue({
      ok: true, httpStatus: 200, bizCode: 200, method: 'GET', url: '',
      body: { success: true, message: '查询详情成功！', result: null },
      text: '{}',
    });
    await expect(readFlowById('abc123')).rejects.toThrow(/result\.metaInfo.*查询详情成功/);
  });
});
