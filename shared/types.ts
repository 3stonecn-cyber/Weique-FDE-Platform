// 前后端共用类型：client/src/api.ts 与 server/src/types.ts 同时引用，避免双份维护漂移。
// 约束：本文件不得引入任何运行时依赖（保持纯类型，客户端打包会被擦除）。

/** 迁移日志（迁移执行过程逐条记录，含 HTTP 明细） */
export interface MigrationLog {
  id: number;
  migrationId: number;
  stage: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  httpStatus: number | null;
  bizCode: number | null;
  durationMs: number | null;
  requestSummary: string | null;
  responsePreview: string | null;
  raw: string | null;
  createdAt: string;
}

/** 边展开审计：1.0 源边 ↔ 2.0 目标边（匹配 / 新增 / 移除） */
export interface EdgeAuditRow {
  kind: 'matched' | 'added' | 'removed';
  sourceEdgeId: string | null;
  sourceEdge: string | null;
  targetEdgeId: string | null;
  targetEdge: string | null;
  note: string;
}

/** 对比测试用例 */
export interface TestCase { id: number; name: string; inputsText: string; createdAt: string }

/** 单套系统的运行结果（对比页展示用） */
export interface RunResult {
  system: 'v10' | 'v20';
  requestMethod: string;
  requestPath: string;
  requestBody: unknown;
  httpStatus: number | null;
  bizCode: number | null;
  durationMs: number | null;
  response: unknown;
  responseRaw: string;
  error: string | null;
  tokenUsage: unknown | null;
}
