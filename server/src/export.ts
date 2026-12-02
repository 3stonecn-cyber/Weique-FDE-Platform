// 通用报表导出：XLSX / CSV / Markdown，带生成时间与环境标识
import ExcelJS from 'exceljs';
import { getSettings, listFlows, listMigrations, listDeps, getFlow, listCompareRecords, getImportSession, listLogs } from './db';
import { diffSummary } from './compare/diff';
import { truncate } from './httpClient';

export interface TableSpec {
  name: string;
  columns: Array<{ header: string; key: string; width?: number }>;
  rows: Record<string, any>[];
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function envLabel(): string {
  const s = getSettings();
  return `${s.envLabel || '未命名环境'}(生产环境)`;
}

function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\s]+/g, '_');
}

export async function tableToXlsx(specs: TableSpec[], meta: { title: string }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const spec of specs) {
    const ws = wb.addWorksheet(spec.name.slice(0, 31));
    const metaRow = ws.addRow([`${meta.title} ｜ 生成时间: ${new Date().toLocaleString('zh-CN')} ｜ 环境: ${envLabel()}`]);
    metaRow.font = { bold: true, color: { argb: 'FF666666' } };
    ws.addRow([]);
    const header = ws.addRow(spec.columns.map(c => c.header));
    header.font = { bold: true };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
    spec.columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width ?? 16; });
    for (const r of spec.rows) {
      ws.addRow(spec.columns.map(c => {
        const v = r[c.key];
        if (v === null || v === undefined) return '';
        if (typeof v === 'object') return JSON.stringify(v);
        return v;
      }));
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function csvCell(v: any): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/[",\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function tableToCsv(specs: TableSpec[], meta: { title: string }): string {
  const parts: string[] = [];
  for (const spec of specs) {
    parts.push(`# ${meta.title} ｜ ${spec.name} ｜ 生成时间: ${new Date().toLocaleString('zh-CN')} ｜ 环境: ${envLabel()}`);
    parts.push(spec.columns.map(c => csvCell(c.header)).join(','));
    for (const r of spec.rows) {
      parts.push(spec.columns.map(c => csvCell(r[c.key])).join(','));
    }
    parts.push('');
  }
  return '\ufeff' + parts.join('\n'); // BOM 便于 Excel 打开中文
}

export function tableToMarkdown(specs: TableSpec[], meta: { title: string }): string {
  const parts: string[] = [`# ${meta.title}\n> 生成时间: ${new Date().toLocaleString('zh-CN')} ｜ 环境: ${envLabel()}`];
  for (const spec of specs) {
    parts.push(`## ${spec.name}`);
    parts.push('| ' + spec.columns.map(c => c.header).join(' | ') + ' |');
    parts.push('| ' + spec.columns.map(() => '---').join(' | ') + ' |');
    for (const r of spec.rows) {
      parts.push('| ' + spec.columns.map(c => {
        let s = r[c.key] === null || r[c.key] === undefined ? '' : String(typeof r[c.key] === 'object' ? JSON.stringify(r[c.key]) : r[c.key]);
        return s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
      }).join(' | ') + ' |');
    }
    parts.push('');
  }
  return parts.join('\n');
}

export async function exportTables(specs: TableSpec[], name: string, fmt: 'xlsx' | 'csv' | 'md'): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const meta = { title: name };
  const filename = `${safeName(name)}_${safeName(envLabel())}_${timestamp()}.${fmt === 'md' ? 'md' : fmt}`;
  if (fmt === 'xlsx') {
    return { buffer: await tableToXlsx(specs, meta), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename };
  }
  if (fmt === 'csv') {
    return { buffer: Buffer.from(tableToCsv(specs, meta), 'utf8'), contentType: 'text/csv; charset=utf-8', filename };
  }
  return { buffer: Buffer.from(tableToMarkdown(specs, meta), 'utf8'), contentType: 'text/markdown; charset=utf-8', filename };
}

// ============ 各类报表 ============

export function flowsReportSpecs(): TableSpec[] {
  const rows = listFlows().map(f => ({
    源编码: f.sourceCode, 源名称: f.sourceName, 源流程id: f.sourceId,
    目标编码: f.targetCode || f.sourceCode, 目标名称: f.targetName || f.sourceName,
    目标文件夹: f.targetFolder || '未归入文件夹', 权限: f.visibility === 1 ? '共享(1)' : '私有(0)',
    描述: f.remark, 创建时间: f.createdAt,
  }));
  return [{
    name: '流程清单',
    columns: ['源编码', '源名称', '源流程id', '目标编码', '目标名称', '目标文件夹', '权限', '描述', '创建时间'].map(h => ({ header: h, key: h })),
    rows,
  }];
}

export function migrationResultsSpecs(): TableSpec[] {
  const rows = listMigrations().map(m => {
    const flow = getFlow(m.flowId);
    const api = m.apiMappingSummary ? JSON.parse(m.apiMappingSummary) : null;
    const parsed = m.parsedSummary ? JSON.parse(m.parsedSummary) : null;
    const verify = m.verifySummary ? JSON.parse(m.verifySummary) : null;
    const logs = summaryLogs(m.id);
    return {
      源编码: flow?.sourceCode ?? '', 目标编码: m.targetCodeFinal ?? flow?.targetCode ?? flow?.sourceCode ?? '',
      工作流id: m.targetWorkflowId ?? '', 发布版本: m.versionNumber ?? '',
      节点数: verify ? `${verify.target?.nodeCount}/${verify.source?.nodeCount}` : (parsed?.nodeCount ?? ''),
      边数: verify ? `${verify.target?.edgeCount}/${verify.source?.edgeCount}` : (parsed?.edgeCount ?? ''),
      API状态: api ? `mapped=${api.mapped}/degraded=${api.degraded}/failed=${api.failed}` : '',
      状态: statusLabel(m.status), 关键日志: truncate(logs, 300), 更新时间: m.updatedAt,
    };
  });
  return [{
    name: '迁移结果总表',
    columns: ['源编码', '目标编码', '工作流id', '发布版本', '节点数', '边数', 'API状态', '状态', '关键日志', '更新时间'].map(h => ({ header: h, key: h })),
    rows,
  }];
}

function statusLabel(s: string): string {
  return ({ not_started: '未开始', read_ok: '读取成功', mapped: '映射完成', deps_ready: '占位完成', written: '已写入', published: '已发布', failed: '失败' } as Record<string, string>)[s] ?? s;
}

function summaryLogs(migrationId: number): string {
  const logs = listLogs(migrationId);
  const warns = logs.filter(l => l.level === 'warn' || l.level === 'error').slice(0, 3).map(l => `[${l.stage}]${l.message}`).join('; ');
  return warns || '无告警';
}

export function placeholderReportSpecs(): TableSpec[] {
  const rows = listDeps().filter(d => d.kind !== 'loopbody').map(d => ({
    类型: { api: 'API', llm: '大模型', subflow: '子流程', loopbody: '循环体' }[d.kind] ?? d.kind,
    配置id: d.targetId ?? '（未创建）', 版本id: d.versionId ?? '',
    名称: d.name, 位置: d.kind === 'api' ? '未分类(categoryId=null)' : '未归入文件夹(folderId=null)',
    是否待补全: d.toFill ? '是 [待补全]' : '否', 状态: d.status, 缺失字段: d.missingFields,
  }));
  return [{
    name: '占位汇总表',
    columns: ['类型', '配置id', '版本id', '名称', '位置', '是否待补全', '状态', '缺失字段'].map(h => ({ header: h, key: h })),
    rows,
  }];
}

export function toFillReportSpecs(): TableSpec[] {
  const rows = listDeps().filter(d => d.toFill === 1).map(d => ({
    类型: d.kind, 名称: d.name, 目标id: d.targetId ?? '',
    位置: d.kind === 'api' ? '未分类' : '未归入文件夹',
    待回填内容: (JSON.parse(d.missingFields || '[]') as string[]).join('；') || '—',
  }));
  return [{ name: '待回填项清单', columns: ['类型', '名称', '目标id', '位置', '待回填内容'].map(h => ({ header: h, key: h })), rows }];
}

export function residualReportSpecs(): TableSpec[] {
  const rows: Record<string, any>[] = [];
  for (const m of listMigrations()) {
    const flow = getFlow(m.flowId);
    const warnings: string[] = JSON.parse(m.warnings || '[]');
    const problems = warnings.filter(w => /残留|死节点|未接线|无法解析|无法映射|待确认|缺失/.test(w));
    for (const p of problems) {
      rows.push({ 流程编码: flow?.sourceCode ?? '', 迁移记录: `#${m.id}`, 状态: statusLabel(m.status), 问题: p });
    }
    if (m.error) rows.push({ 流程编码: flow?.sourceCode ?? '', 迁移记录: `#${m.id}`, 状态: statusLabel(m.status), 问题: `执行失败: ${m.error}` });
  }
  return [{ name: '残留问题清单', columns: ['流程编码', '迁移记录', '状态', '问题'].map(h => ({ header: h, key: h })), rows }];
}

export function compareReportSpecs(flowId?: number): TableSpec[] {
  const rows = listCompareRecords(flowId).map(r => {
    const flow = getFlow(r.flowId);
    const diff = JSON.parse(r.diffJson || '[]');
    const s = diffSummary(diff);
    return {
      记录id: r.id, 流程: `${flow?.sourceCode ?? ''}(${flow?.sourceName ?? ''})`, 时间: r.createdAt,
      判定: r.verdict || '未判定', 备注: r.note,
      diff统计: `新增${s.added}/删除${s.removed}/变更${s.changed}`, 操作人: r.operator,
    };
  });
  return [{ name: '对比测试记录', columns: ['记录id', '流程', '时间', '判定', '备注', 'diff统计', '操作人'].map(h => ({ header: h, key: h })), rows }];
}

export function importErrorsSpecs(sessionId: string): TableSpec[] {
  const session = getImportSession(sessionId);
  if (!session) return [];
  const rows = session.rows.filter(r => r.status === '失败' || r.status === '警告' || r.status === '跳过').map(r => ({
    原行号: r.rowNo, 状态: r.status,
    源编码: r.fields['源编码'] ?? '', 源名称: r.fields['源名称'] ?? '', 源流程id: r.fields['源流程 id'] ?? '',
    问题: r.issues.join('；'),
  }));
  return [{ name: '导入错误报告', columns: ['原行号', '状态', '源编码', '源名称', '源流程id', '问题'].map(h => ({ header: h, key: h })), rows }];
}
