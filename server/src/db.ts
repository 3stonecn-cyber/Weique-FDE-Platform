// SQLite 持久化（node:sqlite，Node 22.5+ 内置）
import { DatabaseSync } from 'node:sqlite';
import * as path from 'node:path';
import { DEFAULT_SETTINGS } from './constants';
import { encrypt, decrypt } from './crypto';
import type { AppSettings, FlowRow, MigrationRecord, MigrationLog, DepRecord, NodeMapping, TestCase, CompareRecord, ImportSession, BuildTask, BuildChatMessage, DocTemplate } from './types';

let db: DatabaseSync;

export function initDb(dataDir: string) {
  db = new DatabaseSync(path.join(dataDir, 'wmc.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS flows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_code TEXT NOT NULL, source_name TEXT DEFAULT '', source_id TEXT NOT NULL,
      target_code TEXT DEFAULT '', target_name TEXT DEFAULT '', target_folder TEXT DEFAULT '',
      visibility INTEGER DEFAULT 0, remark TEXT DEFAULT '',
      source_mode TEXT DEFAULT 'v10',
      source_json TEXT,
      source_json_name TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_started',
      stage TEXT,
      source_json TEXT,
      parsed_summary TEXT,
      dsl TEXT,
      warnings TEXT DEFAULT '[]',
      api_mapping_summary TEXT,
      target_code_final TEXT,
      code_suffixed INTEGER DEFAULT 0,
      target_workflow_id TEXT,
      version_id TEXT,
      version_number INTEGER,
      verify_summary TEXT,
      last_dry_run INTEGER DEFAULT 0,
      error TEXT,
      started_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS migration_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      migration_id INTEGER NOT NULL,
      stage TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      http_status INTEGER, biz_code INTEGER, duration_ms INTEGER,
      request_summary TEXT, response_preview TEXT, raw TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS deps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      source TEXT DEFAULT '',
      target_id TEXT, version_id TEXT,
      status TEXT NOT NULL DEFAULT 'planned',
      missing_fields TEXT DEFAULT '[]',
      to_fill INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_deps_kind_key ON deps(kind, key);
    CREATE TABLE IF NOT EXISTS node_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      migration_id INTEGER NOT NULL,
      source_node_id TEXT NOT NULL, source_code TEXT, source_type TEXT, source_title TEXT,
      target_node_id TEXT, target_type TEXT,
      api_status TEXT DEFAULT 'none',
      missing_fields TEXT DEFAULT '[]',
      llm TEXT,
      api TEXT,
      subflow TEXT,
      confirmed INTEGER DEFAULT 0,
      edits TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS test_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      inputs_text TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS compare_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id INTEGER NOT NULL,
      test_case_id INTEGER,
      inputs_text TEXT NOT NULL,
      result10 TEXT NOT NULL, result20 TEXT NOT NULL,
      diff_json TEXT DEFAULT '[]',
      verdict TEXT DEFAULT '',
      note TEXT DEFAULT '',
      operator TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS import_sessions (
      id TEXT PRIMARY KEY,
      file_name TEXT, total INTEGER DEFAULT 0,
      rows TEXT DEFAULT '[]',
      header_ok INTEGER DEFAULT 0,
      header_issues TEXT DEFAULT '[]',
      committed INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS build_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT DEFAULT '',
      app_type TEXT DEFAULT 'chatbot',
      category INTEGER DEFAULT 2,
      folder_id TEXT,
      visibility INTEGER DEFAULT 1,
      description TEXT DEFAULT '',
      tags TEXT DEFAULT '[]',
      requirement TEXT,
      ir TEXT,
      dsl TEXT,
      baseline_dsl TEXT,
      checks TEXT DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      workflow_id TEXT,
      version_id TEXT,
      version_number INTEGER,
      verify_json TEXT,
      report TEXT,
      source TEXT DEFAULT 'form',
      error TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS pw_collects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      incremental INTEGER DEFAULT 0,
      error TEXT,
      stats_json TEXT DEFAULT '{}',
      source_url TEXT,
      started_at TEXT DEFAULT (datetime('now','localtime')),
      finished_at TEXT,
      operator_name TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS pw_workflows (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      category INTEGER DEFAULT 1,
      folder_id TEXT,
      folder_path TEXT,
      name TEXT DEFAULT '',
      code TEXT DEFAULT '',
      description TEXT DEFAULT '',
      published_version INTEGER DEFAULT 0,
      last_collect_id INTEGER,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS pw_versions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      publish_description TEXT,
      version_status TEXT,
      created_at TEXT,
      llm_node_count INTEGER DEFAULT 0,
      prompt_count INTEGER DEFAULT 0,
      created_by_name TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS pw_prompts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collect_id INTEGER,
      workflow_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_name TEXT DEFAULT '',
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      content_len INTEGER DEFAULT 0,
      model TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_pw_versions_wf ON pw_versions(workflow_id, version_number);
    CREATE INDEX IF NOT EXISTS idx_pw_prompts_ver ON pw_prompts(version_id);
    CREATE INDEX IF NOT EXISTS idx_pw_prompts_wf ON pw_prompts(workflow_id);
    CREATE TABLE IF NOT EXISTS build_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      patch TEXT,
      clarifications TEXT DEFAULT '[]',
      used_model TEXT,
      engine TEXT DEFAULT 'rules',
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_build_chat_task ON build_chat_messages(task_id, id);
    CREATE TABLE IF NOT EXISTS doc_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform_template_id TEXT DEFAULT '',
      placeholders TEXT DEFAULT '[]',
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    -- 操作审计日志
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      user_id TEXT DEFAULT '', username TEXT DEFAULT '',
      action TEXT NOT NULL,
      target_type TEXT DEFAULT '', target_id TEXT DEFAULT '',
      method TEXT DEFAULT '', path TEXT DEFAULT '', ip TEXT DEFAULT '',
      status TEXT DEFAULT 'ok', detail TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(username, at DESC);

    -- 用户权限映射（身份来自 AgentFlow，这里只管角色/权限）
    CREATE TABLE IF NOT EXISTS user_perms (
      platform_user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'viewer',
      enabled INTEGER NOT NULL DEFAULT 1,
      granted_by TEXT DEFAULT '',
      last_login_at TEXT,
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      platform_user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      ip TEXT DEFAULT '',
      user_agent TEXT DEFAULT ''
    );
    -- 角色权限矩阵（可自定义）
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      perms_json TEXT NOT NULL DEFAULT '[]',
      builtin INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS aibuild_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT DEFAULT '',
      app_type TEXT DEFAULT 'chatbot',
      agent TEXT DEFAULT '',
      status TEXT DEFAULT 'prompt',
      verify_status TEXT DEFAULT '',
      work_status TEXT DEFAULT '',
      requirement TEXT DEFAULT '',
      prompt TEXT DEFAULT '',
      report_json TEXT,
      workflow_id TEXT,
      version_number INTEGER,
      node_count INTEGER,
      edge_count INTEGER,
      doc_url TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      cross_check TEXT DEFAULT '',
      meta_json TEXT,
      task_id INTEGER,
      require_raw TEXT,
      require_polished TEXT,
      require_normalized TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS aibuild_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      name TEXT NOT NULL,
      code TEXT DEFAULT '',
      app_type TEXT DEFAULT 'chatbot',
      agent TEXT DEFAULT 'dsh',
      status TEXT DEFAULT 'draft',
      job_json TEXT,
      result_json TEXT,
      dsl TEXT,
      checks TEXT DEFAULT '[]',
      workflow_id TEXT,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS snippets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT DEFAULT 'process',
      params TEXT DEFAULT '[]',
      builtin INTEGER DEFAULT 0,
      validated INTEGER DEFAULT 0,
      version INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
  `);
  // 兼容旧库：node_mappings 增加 llm 列（2.0 已有 LLM 复用信息）
  try { db.exec('ALTER TABLE aibuild_tasks ADD COLUMN meta_json TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE aibuild_tasks ADD COLUMN task_id INTEGER'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE pw_versions ADD COLUMN created_by_name TEXT DEFAULT \'\''); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE pw_collects ADD COLUMN operator_name TEXT DEFAULT \'\''); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE aibuild_tasks ADD COLUMN require_raw TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE aibuild_tasks ADD COLUMN require_polished TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE aibuild_tasks ADD COLUMN require_normalized TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE node_mappings ADD COLUMN llm TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：node_mappings 增加 api 列（2.0 已有 API 配置复用信息）
  try { db.exec('ALTER TABLE node_mappings ADD COLUMN api TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：node_mappings 增加 subflow 列（2.0 已有子流程复用/占位信息）
  try { db.exec('ALTER TABLE node_mappings ADD COLUMN subflow TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：flows 增加 DSL 读源模式列（source_mode/source_json/source_json_name）
  try { db.exec("ALTER TABLE flows ADD COLUMN source_mode TEXT DEFAULT 'v10'"); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE flows ADD COLUMN source_json TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE flows ADD COLUMN source_json_name TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：migrations 增加测试产物标记（仅本地治理用）
  try { db.exec('ALTER TABLE migrations ADD COLUMN is_test INTEGER DEFAULT 0'); } catch { /* 已存在 */ }
  // 兼容旧库：migrations 增加软删除字段（普通模式“删除结果”仅标记，不物理删除，便于历史追溯）
  try { db.exec('ALTER TABLE migrations ADD COLUMN deleted_at TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE migrations ADD COLUMN deleted_scope TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE migrations ADD COLUMN deleted_by TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：build_tasks 增加 tags 列（2.0 标签 id 列表，必录项选择）
  try { db.exec("ALTER TABLE build_tasks ADD COLUMN tags TEXT DEFAULT '[]'"); } catch { /* 已存在 */ }
  // 兼容旧库：平台导入的原始 DSL（未重新生成前发布不做强校验）
  try { db.exec('ALTER TABLE build_tasks ADD COLUMN baseline_dsl TEXT'); } catch { /* 已存在 */ }
  // 兼容旧库：build_tasks 增加 plan（IR 计划）与 attempts（自动修复轮次）
  try { db.exec('ALTER TABLE build_tasks ADD COLUMN plan TEXT'); } catch { /* 已存在 */ }
  try { db.exec('ALTER TABLE build_tasks ADD COLUMN attempts INTEGER DEFAULT 0'); } catch { /* 已存在 */ }
}

// ---------- settings ----------
// 仅供开发仿真（WMC_MOCK=1）自测：清空业务数据（保留 settings），使测试可重复执行
export function resetConsoleData() {
  db.exec(`
    DELETE FROM migration_logs;
    DELETE FROM node_mappings;
    DELETE FROM migrations;
    DELETE FROM flows;
    DELETE FROM deps;
    DELETE FROM compare_records;
    DELETE FROM test_cases;
    DELETE FROM import_sessions;
    DELETE FROM build_tasks;
    DELETE FROM pw_prompts;
    DELETE FROM pw_versions;
    DELETE FROM pw_workflows;
    DELETE FROM pw_collects;
  `);
}

export function getSettings(): AppSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('app') as { value: string } | undefined;
  if (!row) {
    const s = structuredClone(DEFAULT_SETTINGS);
    saveSettings(s);
    return s;
  }
  const parsed = JSON.parse(row.value) as AppSettings;
  // 密码在磁盘上必须是密文；读出来时解密给调用方使用（历史明文在首次读取时自动升级）
  const decoded: AppSettings = {
    ...parsed,
    sys10: { ...parsed.sys10, password: decrypt(parsed.sys10?.password ?? '') },
    sys20: { ...parsed.sys20, password: decrypt(parsed.sys20?.password ?? '') },
  };
  const hasPlaintext = [parsed.sys10?.password, parsed.sys20?.password]
    .some(pwd => Boolean(pwd) && !String(pwd).startsWith('enc:'));
  if (hasPlaintext) saveSettings(decoded);
  // 兼容旧版本设置：缺少 llmMap / llmDefaultId 时补默认
  return { ...decoded, llmMap: Array.isArray(parsed.llmMap) ? parsed.llmMap : [], llmDefaultId: typeof parsed.llmDefaultId === 'string' ? parsed.llmDefaultId : '' };
}

/** 密码落盘形态（只读原值、不解密）：encrypted / plaintext / empty / unknown */
export function passwordStorageStatus(): { v10: string; v20: string } {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('app') as { value: string } | undefined;
  const classify = (v: unknown) => {
    const s = String(v ?? '');
    if (!s) return 'empty';
    return s.startsWith('enc:') ? 'encrypted' : 'plaintext';
  };
  if (!row) return { v10: 'empty', v20: 'empty' };
  try {
    const p = JSON.parse(row.value);
    return { v10: classify(p.sys10?.password), v20: classify(p.sys20?.password) };
  } catch {
    return { v10: 'unknown', v20: 'unknown' };
  }
}

export function saveSettings(s: AppSettings) {  // 落盘前统一加密，保证 settings 表里不出现明文密码
  const stored: AppSettings = {
    ...s,
    sys10: { ...s.sys10, password: encrypt(s.sys10?.password ?? '') },
    sys20: { ...s.sys20, password: encrypt(s.sys20?.password ?? '') },
  };
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('app', JSON.stringify(stored));
}

// ---------- flows ----------
const flowFromRow = (r: any): FlowRow => ({
  id: r.id, sourceCode: r.source_code, sourceName: r.source_name, sourceId: r.source_id,
  targetCode: r.target_code, targetName: r.target_name, targetFolder: r.target_folder,
  visibility: r.visibility, remark: r.remark,
  sourceMode: r.source_mode === 'dsl' ? 'dsl' : 'v10',
  sourceJson: r.source_json ?? null, sourceJsonName: r.source_json_name ?? null,
  createdAt: r.created_at,
});

export function listFlows(): FlowRow[] {
  return (db.prepare('SELECT * FROM flows ORDER BY id').all() as any[]).map(flowFromRow);
}
export function getFlow(id: number): FlowRow | undefined {
  const r = db.prepare('SELECT * FROM flows WHERE id = ?').get(id) as any;
  return r ? flowFromRow(r) : undefined;
}
/** 切换读源模式（v10 接口读取 / dsl 上传 JSON） */
export function setFlowSourceMode(id: number, mode: 'v10' | 'dsl') {
  db.prepare('UPDATE flows SET source_mode=? WHERE id=?').run(mode, id);
}
/** DSL 模式：保存上传的 1.0 导出 JSON（自动切换为 dsl 模式） */
export function setFlowSourceJson(id: number, json: string, name: string) {
  db.prepare("UPDATE flows SET source_json=?, source_json_name=?, source_mode='dsl' WHERE id=?").run(json, name, id);
}
/** DSL 模式：清空上传 JSON（切回 v10 模式时调用） */
export function clearFlowSourceJson(id: number) {
  db.prepare("UPDATE flows SET source_json=NULL, source_json_name=NULL WHERE id=?").run(id);
}
type FlowRowInput = Omit<FlowRow, 'id' | 'createdAt' | 'sourceMode' | 'sourceJson' | 'sourceJsonName'> & Partial<Pick<FlowRow, 'sourceMode' | 'sourceJson' | 'sourceJsonName'>>;

export function insertFlow(f: FlowRowInput): number {
  const r = db.prepare(`INSERT INTO flows(source_code,source_name,source_id,target_code,target_name,target_folder,visibility,remark,source_mode,source_json,source_json_name)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(f.sourceCode, f.sourceName, f.sourceId, f.targetCode, f.targetName, f.targetFolder, f.visibility, f.remark, f.sourceMode ?? 'v10', f.sourceJson ?? null, f.sourceJsonName ?? null);
  return Number(r.lastInsertRowid);
}
export function updateFlow(id: number, f: FlowRowInput) {
  // source_mode/source_json 未传入时保留现值（PUT /flows/:id 编辑基本信息不得清空已上传的 DSL 源）
  const cur = getFlow(id);
  db.prepare(`UPDATE flows SET source_code=?,source_name=?,source_id=?,target_code=?,target_name=?,target_folder=?,visibility=?,remark=?,source_mode=?,source_json=?,source_json_name=? WHERE id=?`)
    .run(f.sourceCode, f.sourceName, f.sourceId, f.targetCode, f.targetName, f.targetFolder, f.visibility, f.remark,
      f.sourceMode ?? cur?.sourceMode ?? 'v10',
      f.sourceJson !== undefined ? f.sourceJson : cur?.sourceJson ?? null,
      f.sourceJsonName !== undefined ? f.sourceJsonName : cur?.sourceJsonName ?? null,
      id);
}
export function deleteFlow(id: number) {
  db.prepare('DELETE FROM flows WHERE id=?').run(id);
}
export function findFlowByTargetCode(code: string, excludeId?: number): FlowRow | undefined {
  const rows = listFlows().filter(f => f.targetCode === code && f.id !== excludeId);
  return rows[0];
}

// ---------- migrations ----------
export function getLatestMigration(flowId: number): MigrationRecord | undefined {
  const r = db.prepare('SELECT * FROM migrations WHERE flow_id=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1').get(flowId) as any;
  return r ? migrationFromRow(r) : undefined;
}
export function getMigration(id: number): MigrationRecord | undefined {
  const r = db.prepare('SELECT * FROM migrations WHERE id=?').get(id) as any;
  return r ? migrationFromRow(r) : undefined;
}
export function listMigrations(): MigrationRecord[] {
  return (db.prepare('SELECT * FROM migrations WHERE deleted_at IS NULL ORDER BY id DESC').all() as any[]).map(migrationFromRow);
}
/** 历史全量（含已删除记录，供普通模式历史查询） */
export function listMigrationsAll(): MigrationRecord[] {
  return (db.prepare('SELECT * FROM migrations ORDER BY id DESC').all() as any[]).map(migrationFromRow);
}
/** 软删除迁移记录（保留历史，供普通模式历史页展示「已删除」） */
export function softDeleteMigration(id: number, scope: 'local' | 'remote', by: string): MigrationRecord | undefined {
  const r = db.prepare(`UPDATE migrations SET deleted_at=datetime('now','localtime'), deleted_scope=?, deleted_by=? WHERE id=?`).run(scope, by, id);
  return r.changes ? getMigration(id) : undefined;
}
const migrationFromRow = (r: any): MigrationRecord => ({
  id: r.id, flowId: r.flow_id, status: r.status, stage: r.stage,
  sourceJson: r.source_json, parsedSummary: r.parsed_summary, dsl: r.dsl,
  warnings: r.warnings, apiMappingSummary: r.api_mapping_summary,
  targetCodeFinal: r.target_code_final, codeSuffixed: r.code_suffixed,
  targetWorkflowId: r.target_workflow_id, versionId: r.version_id, versionNumber: r.version_number,
  verifySummary: r.verify_summary, lastDryRun: r.last_dry_run, isTest: Number(r.is_test ?? 0), error: r.error,
  startedAt: r.started_at, updatedAt: r.updated_at,
  deletedAt: r.deleted_at ?? null, deletedScope: r.deleted_scope ?? null, deletedBy: r.deleted_by ?? null,
});
/** 标记/取消标记测试迁移记录（仅本地元数据，不触碰 2.0） */
export function setMigrationsTest(ids: number[], isTest: boolean) {
  if (!ids.length) return 0;
  const stmt = db.prepare(`UPDATE migrations SET is_test=?, updated_at=datetime('now','localtime') WHERE id=?`);
  let n = 0;
  for (const id of ids) n += Number(stmt.run(isTest ? 1 : 0, id).changes);
  return n;
}
export function createMigration(flowId: number): MigrationRecord {
  const r = db.prepare('INSERT INTO migrations(flow_id) VALUES(?)').run(flowId);
  return getMigration(Number(r.lastInsertRowid))!;
}
export function updateMigration(id: number, fields: Partial<MigrationRecord>) {
  const sets: string[] = [];
  const vals: any[] = [];
  const map: Record<string, string> = {
    status: 'status', stage: 'stage', sourceJson: 'source_json', parsedSummary: 'parsed_summary',
    dsl: 'dsl', warnings: 'warnings', apiMappingSummary: 'api_mapping_summary',
    targetCodeFinal: 'target_code_final', codeSuffixed: 'code_suffixed',
    targetWorkflowId: 'target_workflow_id', versionId: 'version_id', versionNumber: 'version_number',
    verifySummary: 'verify_summary', lastDryRun: 'last_dry_run', error: 'error',
  };
  for (const [k, v] of Object.entries(fields)) {
    const col = map[k];
    if (col && v !== undefined) { sets.push(`${col}=?`); vals.push(v); }
  }
  if (!sets.length) return;
  sets.push(`updated_at=datetime('now','localtime')`);
  vals.push(id);
  db.prepare(`UPDATE migrations SET ${sets.join(',')} WHERE id=?`).run(...vals);
}
export function resetMigrationForRetry(id: number) {
  db.prepare(`UPDATE migrations SET status='read_ok', stage='parse', target_workflow_id=NULL, version_id=NULL, version_number=NULL,
    verify_summary=NULL, error=NULL, last_dry_run=0, updated_at=datetime('now','localtime') WHERE id=?`).run(id);
  db.prepare('DELETE FROM migration_logs WHERE migration_id=?').run(id);
}

// ---------- logs ----------
export function addLog(l: { migrationId: number; stage: string; level: string; message: string; httpStatus?: number | null; bizCode?: number | null; durationMs?: number | null; requestSummary?: string | null; responsePreview?: string | null; raw?: unknown }) {
  const r = db.prepare(`INSERT INTO migration_logs(migration_id,stage,level,message,http_status,biz_code,duration_ms,request_summary,response_preview,raw)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    l.migrationId, l.stage, l.level, l.message, l.httpStatus ?? null, l.bizCode ?? null,
    l.durationMs ?? null, l.requestSummary ?? null, l.responsePreview ?? null,
    l.raw === undefined || l.raw === null ? null : JSON.stringify(l.raw));
  return Number(r.lastInsertRowid);
}
export function listLogs(migrationId: number, filters?: { stage?: string; level?: string; q?: string }): MigrationLog[] {
  let sql = 'SELECT * FROM migration_logs WHERE migration_id=?';
  const vals: any[] = [migrationId];
  if (filters?.stage) { sql += ' AND stage=?'; vals.push(filters.stage); }
  if (filters?.level) { sql += ' AND level=?'; vals.push(filters.level); }
  if (filters?.q) { sql += ' AND message LIKE ?'; vals.push(`%${filters.q}%`); }
  sql += ' ORDER BY id';
  return (db.prepare(sql).all(...vals) as any[]).map(r => ({
    id: r.id, migrationId: r.migration_id, stage: r.stage, level: r.level, message: r.message,
    httpStatus: r.http_status, bizCode: r.biz_code, durationMs: r.duration_ms,
    requestSummary: r.request_summary, responsePreview: r.response_preview, raw: r.raw,
    createdAt: r.created_at,
  }));
}

// ---------- deps ----------
export function upsertDep(d: Omit<DepRecord, 'id' | 'createdAt' | 'updatedAt'>): DepRecord {
  const existing = db.prepare('SELECT * FROM deps WHERE kind=? AND key=?').get(d.kind, d.key) as any;
  if (existing) {
    db.prepare(`UPDATE deps SET name=?, source=?, target_id=?, version_id=?, status=?, missing_fields=?, to_fill=?, updated_at=datetime('now','localtime') WHERE id=?`)
      .run(d.name, d.source, d.targetId, d.versionId, d.status, d.missingFields, d.toFill, existing.id);
    return getDep(existing.id)!;
  }
  const r = db.prepare(`INSERT INTO deps(kind,key,name,source,target_id,version_id,status,missing_fields,to_fill)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(d.kind, d.key, d.name, d.source, d.targetId, d.versionId, d.status, d.missingFields, d.toFill);
  return getDep(Number(r.lastInsertRowid))!;
}
export function getDep(id: number): DepRecord | undefined {
  const r = db.prepare('SELECT * FROM deps WHERE id=?').get(id) as any;
  return r ? depFromRow(r) : undefined;
}
export function getDepByKey(kind: string, key: string): DepRecord | undefined {
  const r = db.prepare('SELECT * FROM deps WHERE kind=? AND key=?').get(kind, key) as any;
  return r ? depFromRow(r) : undefined;
}
export function listDeps(kind?: string): DepRecord[] {
  const rows = kind ? db.prepare('SELECT * FROM deps WHERE kind=? ORDER BY id').all(kind) as any[]
    : db.prepare('SELECT * FROM deps ORDER BY id').all() as any[];
  return rows.map(depFromRow);
}
const depFromRow = (r: any): DepRecord => ({
  id: r.id, kind: r.kind, key: r.key, name: r.name, source: r.source,
  targetId: r.target_id, versionId: r.version_id, status: r.status,
  missingFields: r.missing_fields, toFill: r.to_fill, createdAt: r.created_at, updatedAt: r.updated_at,
});

// ---------- node mappings ----------
export function saveNodeMappings(migrationId: number, rows: Array<Omit<NodeMapping, 'id' | 'migrationId' | 'createdAt'>>) {
  const del = db.prepare('DELETE FROM node_mappings WHERE migration_id=?');
  const ins = db.prepare(`INSERT INTO node_mappings(migration_id,source_node_id,source_code,source_type,source_title,target_node_id,target_type,api_status,missing_fields,llm,api,subflow,confirmed,edits)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  try {
    del.run(migrationId);
    for (const m of rows) ins.run(migrationId, m.sourceNodeId, m.sourceCode, m.sourceType, m.sourceTitle, m.targetNodeId, m.targetType, m.apiStatus, m.missingFields, m.llm, m.api, m.subflow, m.confirmed, m.edits);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export function listNodeMappings(migrationId: number): NodeMapping[] {
  return (db.prepare('SELECT * FROM node_mappings WHERE migration_id=? ORDER BY id').all(migrationId) as any[]).map(r => ({
    id: r.id, migrationId: r.migration_id, sourceNodeId: r.source_node_id, sourceCode: r.source_code,
    sourceType: r.source_type, sourceTitle: r.source_title, targetNodeId: r.target_node_id, targetType: r.target_type,
    apiStatus: r.api_status, missingFields: r.missing_fields, llm: r.llm ?? null, api: r.api ?? null, subflow: r.subflow ?? null,
    confirmed: r.confirmed, edits: r.edits, createdAt: r.created_at,
  }));
}
export function updateNodeMapping(id: number, fields: { confirmed?: number; edits?: string | null }) {
  db.prepare('UPDATE node_mappings SET confirmed=COALESCE(?,confirmed), edits=COALESCE(?,edits) WHERE id=?')
    .run(fields.confirmed ?? null, fields.edits ?? null, id);
}

// ---------- test cases / compare ----------
export function listTestCases(): TestCase[] {
  return (db.prepare('SELECT * FROM test_cases ORDER BY id DESC').all() as any[]).map(r => ({
    id: r.id, name: r.name, inputsText: r.inputs_text, createdAt: r.created_at,
  }));
}
export function createTestCase(name: string, inputsText: string): TestCase {
  const r = db.prepare('INSERT INTO test_cases(name, inputs_text) VALUES(?,?)').run(name, inputsText);
  return db.prepare('SELECT * FROM test_cases WHERE id=?').get(Number(r.lastInsertRowid)) as any as TestCase;
}
export function deleteTestCase(id: number) {
  db.prepare('DELETE FROM test_cases WHERE id=?').run(id);
}
export function addCompareRecord(rec: { flowId: number; testCaseId: number | null; inputsText: string; result10: string; result20: string; diffJson: string }) {
  const r = db.prepare('INSERT INTO compare_records(flow_id,test_case_id,inputs_text,result10,result20,diff_json) VALUES(?,?,?,?,?,?)')
    .run(rec.flowId, rec.testCaseId, rec.inputsText, rec.result10, rec.result20, rec.diffJson);
  return getCompareRecord(Number(r.lastInsertRowid))!;
}
export function getCompareRecord(id: number): CompareRecord | undefined {
  const r = db.prepare('SELECT * FROM compare_records WHERE id=?').get(id) as any;
  return r ? compareFromRow(r) : undefined;
}
export function listCompareRecords(flowId?: number): CompareRecord[] {
  const rows = flowId ? db.prepare('SELECT * FROM compare_records WHERE flow_id=? ORDER BY id DESC').all(flowId) as any[]
    : db.prepare('SELECT * FROM compare_records ORDER BY id DESC').all() as any[];
  return rows.map(compareFromRow);
}
export function updateCompareVerdict(id: number, verdict: string, note: string) {
  db.prepare('UPDATE compare_records SET verdict=?, note=? WHERE id=?').run(verdict, note, id);
}
const compareFromRow = (r: any): CompareRecord => ({
  id: r.id, flowId: r.flow_id, testCaseId: r.test_case_id, inputsText: r.inputs_text,
  result10: r.result10, result20: r.result20, diffJson: r.diff_json,
  verdict: r.verdict, note: r.note, operator: r.operator, createdAt: r.created_at,
});

// ---------- import sessions ----------
export function saveImportSession(s: ImportSession) {
  db.prepare(`INSERT INTO import_sessions(id,file_name,total,rows,header_ok,header_issues,committed) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET rows=excluded.rows, committed=excluded.committed`).run(
    s.id, s.fileName, s.total, JSON.stringify(s.rows), s.headerOk ? 1 : 0, JSON.stringify(s.headerIssues), s.committed);
}
export function getImportSession(id: string): ImportSession | undefined {
  const r = db.prepare('SELECT * FROM import_sessions WHERE id=?').get(id) as any;
  if (!r) return undefined;
  return {
    id: r.id, fileName: r.file_name, total: r.total, rows: JSON.parse(r.rows),
    headerOk: !!r.header_ok, headerIssues: JSON.parse(r.header_issues), createdAt: r.created_at, committed: r.committed,
  };
}

// ---------- build tasks（AgentFlow 构建模块） ----------
const buildTaskFromRow = (r: any): BuildTask => ({
  id: r.id, name: r.name, code: r.code, appType: r.app_type,
  category: r.category, folderId: r.folder_id, visibility: r.visibility,
  description: r.description, tags: r.tags ? safeJson(r.tags) : [],
  requirement: r.requirement ? safeJson(r.requirement) : null,
  ir: r.ir ? safeJson(r.ir) : null,
  dsl: r.dsl,
  baselineDsl: r.baseline_dsl ?? null,
  checks: r.checks ? safeJson(r.checks) : [],
  status: r.status,
  workflowId: r.workflow_id, versionId: r.version_id, versionNumber: r.version_number,
  verify: r.verify_json ? safeJson(r.verify_json) : null,
  report: r.report,
  source: r.source === 'platform' ? 'platform' : r.source === 'import' ? 'import' : r.source === 'chat' ? 'chat' : 'form',
  plan: r.plan ? safeJson(r.plan) : null,
  attempts: r.attempts ?? 0,
  error: r.error,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

function safeJson(s: string): any { try { return JSON.parse(s); } catch { return null; } }

export function listBuildTasks(): BuildTask[] {
  return (db.prepare('SELECT * FROM build_tasks ORDER BY updated_at DESC, id DESC').all() as any[]).map(buildTaskFromRow);
}
export function getBuildTask(id: number): BuildTask | undefined {
  const r = db.prepare('SELECT * FROM build_tasks WHERE id=?').get(id) as any;
  return r ? buildTaskFromRow(r) : undefined;
}
export function createBuildTask(input: { name: string; code?: string; appType?: string; source?: 'form' | 'chat' | 'import' | 'platform'; folderId?: string | null }): BuildTask {
  const r = db.prepare('INSERT INTO build_tasks(name, code, app_type, source, folder_id) VALUES(?,?,?,?,?)')
    .run(input.name, input.code ?? '', input.appType ?? 'chatbot', input.source ?? 'form', input.folderId ?? null);
  return getBuildTask(Number(r.lastInsertRowid))!;
}
export function updateBuildTask(id: number, fields: Partial<Omit<BuildTask, 'id' | 'createdAt' | 'updatedAt'>>) {
  const map: Record<string, [string, (v: any) => any]> = {
    name: ['name', v => v], code: ['code', v => v], appType: ['app_type', v => v],
    category: ['category', v => v], folderId: ['folder_id', v => v],
    visibility: ['visibility', v => v], description: ['description', v => v],
    tags: ['tags', v => JSON.stringify(v ?? [])],
    requirement: ['requirement', v => (v == null ? null : JSON.stringify(v))],
    ir: ['ir', v => (v == null ? null : JSON.stringify(v))],
    dsl: ['dsl', v => v],
    baselineDsl: ['baseline_dsl', v => v],
    checks: ['checks', v => JSON.stringify(v ?? [])],
    status: ['status', v => v],
    workflowId: ['workflow_id', v => v], versionId: ['version_id', v => v],
    versionNumber: ['version_number', v => v],
    verify: ['verify_json', v => (v == null ? null : JSON.stringify(v))],
    report: ['report', v => v], source: ['source', v => v], error: ['error', v => v],
    plan: ['plan', v => (v == null ? null : JSON.stringify(v))],
    attempts: ['attempts', v => v ?? 0],
  };
  const sets: string[] = [];
  const vals: any[] = [];
  for (const [k, v] of Object.entries(fields)) {
    const m = map[k];
    if (m && v !== undefined) { sets.push(`${m[0]}=?`); vals.push(m[1](v)); }
  }
  if (!sets.length) return;
  sets.push(`updated_at=datetime('now','localtime')`);
  vals.push(id);
  db.prepare(`UPDATE build_tasks SET ${sets.join(',')} WHERE id=?`).run(...vals);
}
export function deleteBuildTask(id: number) {
  db.prepare('DELETE FROM build_tasks WHERE id=?').run(id);
  db.prepare('DELETE FROM build_chat_messages WHERE task_id=?').run(id);
}

// ---------- 构建对话消息（M0 持久化） ----------
const chatMessageFromRow = (r: any): BuildChatMessage => ({
  id: r.id, taskId: r.task_id, role: r.role === 'assistant' ? 'assistant' : 'user',
  content: r.content, patch: r.patch ? safeJson(r.patch) : null,
  clarifications: r.clarifications ? (safeJson(r.clarifications) ?? []) : [],
  usedModel: r.used_model, engine: r.engine === 'llm' ? 'llm' : 'rules',
  createdAt: r.created_at,
});

export function listBuildChatMessages(taskId: number): BuildChatMessage[] {
  return (db.prepare('SELECT * FROM build_chat_messages WHERE task_id=? ORDER BY id ASC').all(taskId) as any[]).map(chatMessageFromRow);
}
export function appendBuildChatMessage(input: {
  taskId: number; role: 'user' | 'assistant'; content: string; patch?: Record<string, unknown> | null;
  clarifications?: BuildChatMessage['clarifications']; usedModel?: string | null; engine?: 'llm' | 'rules';
}): BuildChatMessage {
  const r = db.prepare(`INSERT INTO build_chat_messages(task_id, role, content, patch, clarifications, used_model, engine)
    VALUES(?,?,?,?,?,?,?)`).run(
    input.taskId, input.role, input.content,
    input.patch ? JSON.stringify(input.patch) : null,
    JSON.stringify(input.clarifications ?? []),
    input.usedModel ?? null,
    input.engine ?? 'rules',
  );
  const row = db.prepare('SELECT * FROM build_chat_messages WHERE id=?').get(Number(r.lastInsertRowid)) as any;
  return chatMessageFromRow(row);
}
export function clearBuildChatMessages(taskId: number) {
  db.prepare('DELETE FROM build_chat_messages WHERE task_id=?').run(taskId);
}

// ---------- 文书模板登记（M4，本地维护；平台解析接口【待确认】） ----------
const docTemplateFromRow = (r: any): DocTemplate => ({
  id: r.id, name: r.name, platformTemplateId: r.platform_template_id ?? '',
  placeholders: r.placeholders ? (safeJson(r.placeholders) ?? []) : [],
  note: r.note ?? '', createdAt: r.created_at,
});
export function listDocTemplates(): DocTemplate[] {
  return (db.prepare('SELECT * FROM doc_templates ORDER BY created_at DESC, id DESC').all() as any[]).map(docTemplateFromRow);
}
export function upsertDocTemplate(t: { id: string; name: string; platformTemplateId?: string; placeholders?: string[]; note?: string }): DocTemplate {
  db.prepare(`INSERT INTO doc_templates(id, name, platform_template_id, placeholders, note) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, platform_template_id=excluded.platform_template_id,
      placeholders=excluded.placeholders, note=excluded.note`).run(
    t.id, t.name, t.platformTemplateId ?? '', JSON.stringify(t.placeholders ?? []), t.note ?? '');
  return docTemplateFromRow(db.prepare('SELECT * FROM doc_templates WHERE id=?').get(t.id));
}
export function deleteDocTemplate(id: string) {
  db.prepare('DELETE FROM doc_templates WHERE id=?').run(id);
}

// ---------- 提示词版本（pw_*） ----------
export interface PwCollect {
  operatorName?: string; id: number; mode: string; status: string; incremental: number; error: string | null; statsJson: string; sourceUrl: string | null; startedAt: string; finishedAt: string | null }
export interface PwWorkflow { id: string; mode: string; category: number; folderId: string | null; folderPath: string | null; name: string; code: string; description: string; publishedVersion: number; lastCollectId: number | null; updatedAt: string | null }
export interface PwVersion { id: string; workflowId: string; versionNumber: number; publishDescription: string | null; versionStatus: string | null; createdAt: string | null; llmNodeCount: number; promptCount: number; createdByName?: string }
export interface PwPrompt { id: number; collectId: number | null; workflowId: string; versionId: string; nodeId: string; nodeName: string; role: string; content: string; contentHash: string; contentLen: number; model: string | null; createdAt: string }

export function createPwCollect(mode: string, incremental: boolean, sourceUrl: string): number {
  const r = db.prepare(`INSERT INTO pw_collects (mode, status, incremental, source_url) VALUES (?, 'running', ?, ?)`).run(mode, incremental ? 1 : 0, sourceUrl);
  return Number(r.lastInsertRowid);
}
export function updatePwCollect(id: number, fields: { status?: string; error?: string | null; statsJson?: string; finishedAt?: string | null }) {
  const sets: string[] = []; const vals: any[] = [];
  if (fields.status !== undefined) { sets.push('status=?'); vals.push(fields.status); }
  if (fields.error !== undefined) { sets.push('error=?'); vals.push(fields.error); }
  if (fields.statsJson !== undefined) { sets.push('stats_json=?'); vals.push(fields.statsJson); }
  if (fields.finishedAt !== undefined) { sets.push('finished_at=?'); vals.push(fields.finishedAt); }
  if (!sets.length) return;
  vals.push(id);
  db.prepare(`UPDATE pw_collects SET ${sets.join(',')} WHERE id=?`).run(...vals);
}
export function getPwCollect(id: number) {
  const r = db.prepare('SELECT * FROM pw_collects WHERE id=?').get(id) as any;
  if (!r) return null;
  return { id: r.id, mode: r.mode, status: r.status, incremental: r.incremental, error: r.error, statsJson: r.stats_json, sourceUrl: r.source_url, startedAt: r.started_at, finishedAt: r.finished_at } as PwCollect;
}
export function listPwCollects(limit = 20): PwCollect[] {
  return (db.prepare('SELECT * FROM pw_collects ORDER BY id DESC LIMIT ?').all(limit) as any[]).map(r => ({
    id: r.id, mode: r.mode, status: r.status, incremental: r.incremental, error: r.error,
    statsJson: r.stats_json, sourceUrl: r.source_url, startedAt: r.started_at, finishedAt: r.finished_at,
    operatorName: r.operator_name ?? '',
  }));
}
/** 运行中/未完成的采集批次（用于重启恢复与互斥） */
export function listPwCollectsActive(): PwCollect[] {
  return (db.prepare(`SELECT * FROM pw_collects WHERE status='running' ORDER BY id`).all() as any[]).map(r => ({
    id: r.id, mode: r.mode, status: r.status, incremental: r.incremental, error: r.error,
    statsJson: r.stats_json, sourceUrl: r.source_url, startedAt: r.started_at, finishedAt: r.finished_at,
    operatorName: r.operator_name ?? '',
  }));
}

export function upsertPwWorkflow(w: PwWorkflow) {
  db.prepare(`INSERT INTO pw_workflows (id, mode, category, folder_id, folder_path, name, code, description, published_version, last_collect_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET mode=excluded.mode, category=excluded.category, folder_id=excluded.folder_id,
      folder_path=excluded.folder_path, name=excluded.name, code=excluded.code, description=excluded.description,
      published_version=excluded.published_version, last_collect_id=excluded.last_collect_id, updated_at=excluded.updated_at`)
    .run(w.id, w.mode, w.category, w.folderId, w.folderPath, w.name, w.code, w.description, w.publishedVersion, w.lastCollectId, w.updatedAt);
}
export function getPwWorkflow(id: string) {
  const r = db.prepare('SELECT * FROM pw_workflows WHERE id=?').get(id) as any;
  return r ? { id: r.id, mode: r.mode, category: r.category, folderId: r.folder_id, folderPath: r.folder_path, name: r.name, code: r.code, description: r.description, publishedVersion: r.published_version, lastCollectId: r.last_collect_id, updatedAt: r.updated_at } as PwWorkflow : null;
}
export function listPwWorkflows(mode: string): PwWorkflow[] {
  return (db.prepare('SELECT * FROM pw_workflows WHERE mode=? ORDER BY name').all(mode) as any[]).map(r => ({
    id: r.id, mode: r.mode, category: r.category, folderId: r.folder_id, folderPath: r.folder_path, name: r.name, code: r.code, description: r.description, publishedVersion: r.published_version, lastCollectId: r.last_collect_id, updatedAt: r.updated_at,
  }));
}
export function listPwWorkflowIds(mode: string): string[] {
  return (db.prepare('SELECT id FROM pw_workflows WHERE mode=?').all(mode) as any[]).map(r => r.id);
}

export function upsertPwVersion(v: PwVersion) {
  db.prepare(`INSERT INTO pw_versions (id, workflow_id, version_number, publish_description, version_status, created_at, llm_node_count, prompt_count, created_by_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET workflow_id=excluded.workflow_id, version_number=excluded.version_number,
      publish_description=excluded.publish_description, version_status=excluded.version_status, created_at=excluded.created_at,
      llm_node_count=excluded.llm_node_count, prompt_count=excluded.prompt_count,
      created_by_name=CASE WHEN excluded.created_by_name<>'' THEN excluded.created_by_name ELSE pw_versions.created_by_name END`)
    .run(v.id, v.workflowId, v.versionNumber, v.publishDescription, v.versionStatus, v.createdAt, v.llmNodeCount, v.promptCount, v.createdByName ?? '');
}
export function listPwVersions(workflowId: string): PwVersion[] {
  return (db.prepare('SELECT * FROM pw_versions WHERE workflow_id=? ORDER BY version_number DESC').all(workflowId) as any[]).map(r => ({
    id: r.id, workflowId: r.workflow_id, versionNumber: r.version_number, publishDescription: r.publish_description,
    versionStatus: r.version_status, createdAt: r.created_at, llmNodeCount: r.llm_node_count, promptCount: r.prompt_count,
    createdByName: r.created_by_name ?? '',
  }));
}
export function getPwVersion(id: string) {
  const r = db.prepare('SELECT * FROM pw_versions WHERE id=?').get(id) as any;
  return r ? { id: r.id, workflowId: r.workflow_id, versionNumber: r.version_number, publishDescription: r.publish_description, versionStatus: r.version_status, createdAt: r.created_at, llmNodeCount: r.llm_node_count, promptCount: r.prompt_count, createdByName: r.created_by_name ?? '' } as PwVersion : null;
}
export function listPwVersionIds(workflowId: string): string[] {
  return (db.prepare('SELECT id FROM pw_versions WHERE workflow_id=?').all(workflowId) as any[]).map(r => r.id);
}

export function replacePwPrompts(collectId: number, workflowId: string, versionId: string, rows: Array<{ nodeId: string; nodeName: string; role: string; content: string; contentHash: string; contentLen: number; model: string | null }>) {
  const del = db.prepare('DELETE FROM pw_prompts WHERE version_id=?');
  const ins = db.prepare('INSERT INTO pw_prompts (collect_id, workflow_id, version_id, node_id, node_name, role, content, content_hash, content_len, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    del.run(versionId);
    for (const p of rows) ins.run(collectId, workflowId, versionId, p.nodeId, p.nodeName, p.role, p.content, p.contentHash, p.contentLen, p.model);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function listPwPrompts(versionId: string): PwPrompt[] {
  return (db.prepare('SELECT * FROM pw_prompts WHERE version_id=? ORDER BY node_name, role').all(versionId) as any[]).map(r => ({
    id: r.id, collectId: r.collect_id, workflowId: r.workflow_id, versionId: r.version_id, nodeId: r.node_id, nodeName: r.node_name,
    role: r.role, content: r.content, contentHash: r.content_hash, contentLen: r.content_len, model: r.model, createdAt: r.created_at,
  }));
}
/** 某工作流全部提示词（按版本号升序），供 diff/历史推导 */
export function listPwPromptsByWorkflow(workflowId: string): Array<PwPrompt & { versionNumber: number }> {
  return (db.prepare(`SELECT p.*, v.version_number AS vn FROM pw_prompts p JOIN pw_versions v ON v.id = p.version_id
    WHERE p.workflow_id=? ORDER BY v.version_number, p.node_name, p.role`).all(workflowId) as any[]).map(r => ({
    id: r.id, collectId: r.collect_id, workflowId: r.workflow_id, versionId: r.version_id, nodeId: r.node_id, nodeName: r.node_name,
    role: r.role, content: r.content, contentHash: r.content_hash, contentLen: r.content_len, model: r.model, createdAt: r.created_at, versionNumber: r.vn,
  }));
}

export function deletePwData(mode?: string) {
  const filter = mode ? ' WHERE mode=?' : '';
  const args = mode ? [mode] : [];
  const wfIds = mode
    ? (db.prepare('SELECT id FROM pw_workflows WHERE mode=?').all(mode) as any[]).map(r => r.id)
    : (db.prepare('SELECT id FROM pw_workflows').all() as any[]).map(r => r.id);
  const vidIds = wfIds.length
    ? (db.prepare(`SELECT id FROM pw_versions WHERE workflow_id IN (${wfIds.map(() => '?').join(',')})`).all(...wfIds) as any[]).map(r => r.id)
    : [];
  db.exec('BEGIN');
  try {
    if (vidIds.length) db.prepare(`DELETE FROM pw_prompts WHERE version_id IN (${vidIds.map(() => '?').join(',')})`).run(...vidIds);
    if (wfIds.length) db.prepare(`DELETE FROM pw_versions WHERE workflow_id IN (${wfIds.map(() => '?').join(',')})`).run(...wfIds);
    if (mode) db.prepare('DELETE FROM pw_workflows WHERE mode=?').run(mode); else db.prepare('DELETE FROM pw_workflows').run();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
/** 清空采集批次记录（reset 时用；全量重采内部不删记录，否则会删掉本次运行记录） */
export function clearPwCollects(mode?: string) {
  if (mode) db.prepare('DELETE FROM pw_collects WHERE mode=?').run(mode);
  else db.prepare('DELETE FROM pw_collects').run();
}
/** 提示词台账统计（按模式聚合） */
export function pwStats(): Record<string, { workflows: number; versions: number; prompts: number; llmNodes: number; lastCollectAt: string | null }> {
  const modes = ['workflow', 'chatbot'] as const;
  const out: Record<string, any> = {};
  for (const m of modes) {
    const wf = db.prepare('SELECT COUNT(*) c FROM pw_workflows WHERE mode=?').get(m) as any;
    const ver = db.prepare('SELECT COUNT(*) c FROM pw_versions v JOIN pw_workflows w ON w.id=v.workflow_id WHERE w.mode=?').get(m) as any;
    const pr = db.prepare('SELECT SUM(prompt_count) p, SUM(llm_node_count) n FROM pw_versions v JOIN pw_workflows w ON w.id=v.workflow_id WHERE w.mode=?').get(m) as any;
    const last = db.prepare(`SELECT finished_at FROM pw_collects WHERE mode=? AND status='done' ORDER BY id DESC LIMIT 1`).get(m) as any;
    out[m] = { workflows: wf.c, versions: ver.c, prompts: pr.p ?? 0, llmNodes: pr.n ?? 0, lastCollectAt: last?.finished_at ?? null };
  }
  return out;
}


// ============ 片段库（snippets）============

export interface SnippetRow {
  id: string;
  name: string;
  category: string;
  params: string;
  builtin: number;
  validated: number;
  version: number;
  updated_at: string;
}

export function listSnippetRows(): SnippetRow[] {
  return db.prepare('SELECT * FROM snippets ORDER BY id').all() as unknown as SnippetRow[];
}

export function upsertSnippetRow(input: {
  id: string; name: string; category?: string; params?: unknown;
  builtin?: number; validated?: number; version?: number;
}) {
  db.prepare(`
    INSERT INTO snippets (id, name, category, params, builtin, validated, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, category = excluded.category, params = excluded.params,
      builtin = excluded.builtin, validated = excluded.validated, version = excluded.version,
      updated_at = datetime('now','localtime')
  `).run(
    input.id, input.name, input.category ?? 'process',
    JSON.stringify(input.params ?? []), input.builtin ?? 0,
    input.validated ?? 0, input.version ?? 1,
  );
}


// ============ AI 构建（Agent 协作）============

export interface AibuildJob {
  id: number;
  task_id: number | null;
  name: string;
  code: string;
  app_type: string;
  agent: string;
  status: string;
  job_json: string | null;
  result_json: string | null;
  dsl: string | null;
  checks: string;
  workflow_id: string | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export function listAibuildJobs(): AibuildJob[] {
  return db.prepare('SELECT * FROM aibuild_jobs ORDER BY id DESC').all() as unknown as AibuildJob[];
}

export function getAibuildJob(id: number): AibuildJob | undefined {
  return db.prepare('SELECT * FROM aibuild_jobs WHERE id = ?').get(id) as unknown as AibuildJob | undefined;
}

export function createAibuildJob(input: {
  taskId?: number | null; name: string; code?: string; appType?: string;
  agent?: string; jobJson: unknown;
}): number {
  const r = db.prepare(`
    INSERT INTO aibuild_jobs (task_id, name, code, app_type, agent, status, job_json)
    VALUES (?, ?, ?, ?, ?, 'draft', ?)
  `).run(
    input.taskId ?? null, input.name, input.code ?? '', input.appType ?? 'chatbot',
    input.agent ?? 'dsh', JSON.stringify(input.jobJson ?? {}),
  );
  return Number(r.lastInsertRowid);
}

export function updateAibuildJob(id: number, fields: Partial<Omit<AibuildJob, 'id' | 'created_at' | 'updated_at'>>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map(k => `${k} = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  db.prepare(`UPDATE aibuild_jobs SET ${sets}, updated_at = datetime('now','localtime') WHERE id = ?`).run(...vals, id);
}


// ============ AI 构建（提示词生成 + 结果登记）============

export interface AibuildTask {
  id: number; name: string; code: string; app_type: string; agent: string;
  status: string; verify_status: string; work_status: string;
  requirement: string; prompt: string; report_json: string | null;
  workflow_id: string | null; version_number: number | null;
  node_count: number | null; edge_count: number | null; doc_url: string;
  summary: string; cross_check: string; meta_json: string | null; task_id: number | null;
  require_raw: string | null; require_polished: string | null; require_normalized: string | null;
  created_at: string; updated_at: string;
}

export function listAibuildTasks(): AibuildTask[] {
  return db.prepare('SELECT * FROM aibuild_tasks ORDER BY id DESC').all() as unknown as AibuildTask[];
}
export function getAibuildTask(id: number): AibuildTask | undefined {
  return db.prepare('SELECT * FROM aibuild_tasks WHERE id = ?').get(id) as unknown as AibuildTask | undefined;
}
export function findAibuildByWorkflow(workflowId: string): AibuildTask | undefined {
  if (!workflowId) return undefined;
  return db.prepare('SELECT * FROM aibuild_tasks WHERE workflow_id = ? ORDER BY id DESC LIMIT 1').get(workflowId) as unknown as AibuildTask | undefined;
}
export function createAibuildTask(input: {
  name: string; code?: string; appType?: string; agent?: string;
  requirement?: string; prompt?: string; status?: string;
}): number {
  const r = db.prepare(`
    INSERT INTO aibuild_tasks (name, code, app_type, agent, status, requirement, prompt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.name, input.code ?? '', input.appType ?? 'chatbot', input.agent ?? '',
    input.status ?? 'prompt', input.requirement ?? '', input.prompt ?? '',
  );
  return Number(r.lastInsertRowid);
}
export function updateAibuildTask(id: number, fields: Partial<Omit<AibuildTask, 'id' | 'created_at' | 'updated_at'>>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map(k => `${k} = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  db.prepare(`UPDATE aibuild_tasks SET ${sets}, updated_at = datetime('now','localtime') WHERE id = ?`).run(...vals, id);
}


export function deleteAibuildTask(id: number) {
  db.prepare('DELETE FROM aibuild_tasks WHERE id = ?').run(id);
}


// ============ 用户权限 / 会话 / 角色 ============

export interface UserPermRow {
  platform_user_id: string; username: string; display_name: string;
  role: string; enabled: number; granted_by: string;
  last_login_at: string | null; updated_at: string;
}
export interface SessionRow {
  sid: string; platform_user_id: string; username: string; display_name: string;
  role: string; created_at: string; expires_at: string; ip: string; user_agent: string;
}
export interface RoleRow {
  id: string; name: string; description: string; perms_json: string;
  builtin: number; updated_at: string;
}

export function listUserPerms(): UserPermRow[] {
  return db.prepare('SELECT * FROM user_perms ORDER BY updated_at DESC').all() as unknown as UserPermRow[];
}
export function getUserPerm(platformUserId: string): UserPermRow | undefined {
  return db.prepare('SELECT * FROM user_perms WHERE platform_user_id = ?').get(platformUserId) as unknown as UserPermRow | undefined;
}
export function upsertUserPerm(input: {
  platformUserId: string; username: string; displayName?: string;
  role: string; enabled?: number; grantedBy?: string;
}): void {
  db.prepare(`
    INSERT INTO user_perms (platform_user_id, username, display_name, role, enabled, granted_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(platform_user_id) DO UPDATE SET
      username = excluded.username,
      display_name = excluded.display_name,
      role = excluded.role,
      enabled = excluded.enabled,
      granted_by = excluded.granted_by,
      updated_at = datetime('now','localtime')
  `).run(
    input.platformUserId, input.username, input.displayName ?? '',
    input.role, input.enabled ?? 1, input.grantedBy ?? '',
  );
}
export function touchUserLogin(platformUserId: string): void {
  db.prepare("UPDATE user_perms SET last_login_at = datetime('now','localtime') WHERE platform_user_id = ?").run(platformUserId);
}
export function deleteUserPerm(platformUserId: string): void {
  db.prepare('DELETE FROM user_perms WHERE platform_user_id = ?').run(platformUserId);
}

export function createSession(row: SessionRow): void {
  db.prepare(`INSERT INTO sessions (sid, platform_user_id, username, display_name, role, created_at, expires_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.sid, row.platform_user_id, row.username, row.display_name, row.role,
    row.created_at, row.expires_at, row.ip ?? '', row.user_agent ?? '',
  );
}
export function getSessionBySid(sid: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM sessions WHERE sid = ?').get(sid) as unknown as SessionRow | undefined;
}
export function deleteSession(sid: string): void {
  db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
}
export function deleteSessionsOfUser(platformUserId: string): void {
  db.prepare('DELETE FROM sessions WHERE platform_user_id = ?').run(platformUserId);
}
export function purgeExpiredSessions(): void {
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now','localtime')").run();
}

export function listRoles(): RoleRow[] {
  return db.prepare('SELECT * FROM roles ORDER BY builtin DESC, id').all() as unknown as RoleRow[];
}
export function getRole(id: string): RoleRow | undefined {
  return db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as unknown as RoleRow | undefined;
}
export function upsertRole(row: { id: string; name: string; description?: string; perms: string[]; builtin?: number }): void {
  db.prepare(`
    INSERT INTO roles (id, name, description, perms_json, builtin, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, description = excluded.description,
      perms_json = excluded.perms_json, updated_at = datetime('now','localtime')
  `).run(row.id, row.name, row.description ?? '', JSON.stringify(row.perms), row.builtin ?? 0);
}
export function deleteRole(id: string): void {
  db.prepare('DELETE FROM roles WHERE id = ? AND builtin = 0').run(id);
}


// ============ 审计日志 ============

export interface AuditRow {
  id: number; at: string; user_id: string; username: string;
  action: string; target_type: string; target_id: string;
  method: string; path: string; ip: string; status: string; detail: string;
}

export function insertAudit(row: {
  userId?: string; username?: string; action: string;
  targetType?: string; targetId?: string;
  method?: string; path?: string; ip?: string;
  status?: string; detail?: string;
}): void {
  db.prepare(`
    INSERT INTO audit_logs (user_id, username, action, target_type, target_id, method, path, ip, status, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.userId ?? '', row.username ?? '', row.action,
    row.targetType ?? '', row.targetId ?? '',
    row.method ?? '', row.path ?? '', row.ip ?? '',
    row.status ?? 'ok', row.detail ?? '',
  );
}

export function listAuditLogs(opts: {
  from?: string; to?: string; username?: string; action?: string;
  limit?: number; offset?: number;
}): { rows: AuditRow[]; total: number } {
  const where: string[] = [];
  const args: any[] = [];
  if (opts.from) { where.push('at >= ?'); args.push(opts.from); }
  if (opts.to) { where.push('at <= ?'); args.push(opts.to + (opts.to.length <= 10 ? ' 23:59:59' : '')); }
  if (opts.username) { where.push('username = ?'); args.push(opts.username); }
  if (opts.action) { where.push('action = ?'); args.push(opts.action); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${w}`).get(...args) as any)?.n ?? 0;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const rows = db.prepare(`SELECT * FROM audit_logs ${w} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as unknown as AuditRow[];
  return { rows, total };
}

export function distinctAuditActions(): string[] {
  return (db.prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action').all() as any[]).map(r => String(r.action));
}

/** 清理超期审计（默认保留 90 天） */
export function purgeAuditLogs(keepDays = 90): number {
  const r = db.prepare(`DELETE FROM audit_logs WHERE at < datetime('now','localtime','-${Number(keepDays)} days')`).run();
  return Number(r.changes ?? 0);
}


export function setPwCollectOperator(id: number, name: string): void {
  db.prepare('UPDATE pw_collects SET operator_name = ? WHERE id = ?').run(name, id);
}
export function listPwCollectsWithOperator(limit = 50): Array<{ id: number; mode: string; status: string; incremental: number; error: string | null; statsJson: string; sourceUrl: string | null; startedAt: string; finishedAt: string | null; operatorName: string }> {
  return (db.prepare('SELECT * FROM pw_collects ORDER BY id DESC LIMIT ?').all(limit) as any[]).map(r => ({
    id: r.id, mode: r.mode, status: r.status, incremental: r.incremental, error: r.error,
    statsJson: r.stats_json, sourceUrl: r.source_url, startedAt: r.started_at,
    finishedAt: r.finished_at, operatorName: r.operator_name ?? '',
  }));
}


/** 仅回填版本作者（增量采集不重拉详情时使用） */
export function updatePwVersionAuthor(id: string, createdByName: string): void {
  db.prepare("UPDATE pw_versions SET created_by_name = ? WHERE id = ? AND (created_by_name IS NULL OR created_by_name = '')")
    .run(createdByName, id);
}
