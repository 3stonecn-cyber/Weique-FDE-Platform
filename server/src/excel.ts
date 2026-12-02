// Excel 模板导出 / 上传解析 / 逐行校验 / 错误报告
import ExcelJS from 'exceljs';
import * as crypto from 'node:crypto';
import type { ImportSession, ImportRow, RowStatus } from './types';
import { findFlowByTargetCode, listFlows, insertFlow, saveImportSession } from './db';
import { exportTables, importErrorsSpecs } from './export';

export const LIST_HEADERS = ['源编码', '源名称', '源流程 id', '目标编码', '目标名称', '目标文件夹', '权限', '描述'];

const INSTRUCTIONS: Array<[string, string, string]> = [
  ['列名', '必填', '说明'],
  ['源编码', '是', '1.0 流程编码，如 JC_08_22；非空'],
  ['源名称', '否', '1.0 流程名称，留空沿用目标名称不生效时按源编码处理'],
  ['源流程 id', '是', '1.0 流程 id（flowDesign?id=），数字或字符串；非空；重复会告警'],
  ['目标编码', '否', '留空沿用源编码；与已有清单或文件内重复会告警'],
  ['目标名称', '否', '留空沿用源名称'],
  ['目标文件夹', '否', '留空/未归入文件夹 = 不归入；需存在于 2.0 folders（执行时校验，不存在告警）'],
  ['权限', '否', '0/私有 = 私有(0)；1/共享 = 共享(1)；留空默认私有'],
  ['描述', '否', '写入 2.0 目标工作流的「描述」栏（原手工作业固定写 Deepseek建立，现取本列值）；留空时写入 Deepseek建立'],
  ['', '', ''],
  ['常见错误', '', '1) 源流程 id 为空 2) 权限填了 0/1 以外的值 3) 目标编码重复 4) 表头列名写错'],
];

/** 一键导出模板 */
export async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws1 = wb.addWorksheet('填写说明');
  for (const row of INSTRUCTIONS) ws1.addRow(row);
  ws1.getColumn(1).width = 14;
  ws1.getColumn(2).width = 8;
  ws1.getColumn(3).width = 70;
  ws1.getRow(1).font = { bold: true };

  const ws2 = wb.addWorksheet('流程清单');
  const header = ws2.addRow(LIST_HEADERS);
  header.font = { bold: true };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
  ws2.addRow(['JC_08_22', '材料OCR流程', '4b3db89e41616ec706cde67e5968adff', '', '材料OCR流程', '未归入文件夹', '0', '示例行：请按实际流程修改后再导入']);
  LIST_HEADERS.forEach((_, i) => { ws2.getColumn(i + 1).width = i === 2 ? 36 : 16; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** 解析上传文件 → 校验 → 预览会话 */
export async function parseUpload(buffer: Buffer, fileName: string): Promise<ImportSession> {
  const session: ImportSession = {
    id: crypto.randomUUID().slice(0, 8),
    fileName,
    total: 0,
    rows: [],
    headerOk: true,
    headerIssues: [],
    createdAt: new Date().toISOString(),
    committed: 0,
  };

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as any);

  // 定位「流程清单」sheet
  let sheet = wb.getWorksheet('流程清单');
  if (!sheet) {
    sheet = wb.worksheets.find(ws => ws.name !== '填写说明') ?? wb.worksheets[0];
  }
  if (!sheet) throw new Error('Excel 中未找到工作表');

  // 表头校验
  const headerRow = sheet.getRow(1);
  const headerVals = (headerRow.values as any[]).slice(1).map((v: any) => String(v ?? '').trim());
  const missing = LIST_HEADERS.filter(h => !headerVals.includes(h));
  if (missing.length) {
    session.headerOk = false;
    session.headerIssues.push(`缺少必需列: ${missing.join('、')}（实际表头: ${headerVals.join(' | ') || '(空)'}）`);
  }
  const idx = LIST_HEADERS.map(h => headerVals.indexOf(h));

  // 逐行校验
  const existing = listFlows();
  const existingCodes = new Set(existing.map(f => f.targetCode || f.sourceCode));
  const existingSourceIds = new Set(existing.map(f => f.sourceId));
  const seenCodes = new Map<string, number>(); // targetCode → 首次行号
  const seenSourceIds = new Map<string, number>();

  sheet.eachRow((row, rowNo) => {
    if (rowNo === 1) return;
    const cells = (row.values as any[]).slice(1).map((v: any) => {
      if (v === null || v === undefined) return '';
      if (typeof v === 'object') {
        if (v.text !== undefined) return String(v.text).trim();
        if (v.result !== undefined) return String(v.result).trim();
        return String(v).trim();
      }
      return String(v).trim();
    });
    if (cells.every(c => c === '')) return; // 空行
    const fields: Record<string, string> = {};
    LIST_HEADERS.forEach((h, i) => { fields[h] = idx[i] >= 0 ? (cells[idx[i]] ?? '') : ''; });
    const issues: string[] = [];
    const rowNoExcel = rowNo;

    // 必填与格式
    if (!fields['源编码']) issues.push('源编码 为空');
    if (!fields['源流程 id']) issues.push('源流程 id 为空');
    const perm = fields['权限'];
    if (perm && !['0', '1', '私有', '共享'].includes(perm)) issues.push(`权限「${perm}」不合法（允许 0/1/私有/共享/空）`);

    // 重复源 id 告警
    const sid = fields['源流程 id'];
    if (sid) {
      if (seenSourceIds.has(sid) || existingSourceIds.has(sid)) {
        issues.push(`源流程 id「${sid}」重复（文件内/清单中已存在）→ 警告`);
      }
      seenSourceIds.set(sid, rowNoExcel);
    }

    // 目标编码唯一性
    const tcode = fields['目标编码'] || fields['源编码'];
    if (tcode) {
      if (seenCodes.has(tcode) || existingCodes.has(tcode)) {
        issues.push(`目标编码「${tcode}」重复（执行时会自动加 v2 后缀）→ 警告`);
      }
      seenCodes.set(tcode, rowNoExcel);
    }

    const hasErrors = issues.some(i => !i.includes('警告'));
    const status: RowStatus = hasErrors ? '失败' : issues.length ? '警告' : '通过';
    session.rows.push({ rowNo: rowNoExcel, fields, status, issues });
    session.total++;
  });

  if (!session.headerOk) {
    session.rows = session.rows.map(r => ({ ...r, status: '跳过' as RowStatus, issues: [...r.issues, `表头异常: ${session.headerIssues.join('；')}`] }));
  }
  return session;
}

/** 确认入库（仅合法行） */
export function commitImport(session: ImportSession, acceptedRowNos: number[]): { imported: number; skipped: number; failed: number; rows: ImportRow[] } {
  let imported = 0, skipped = 0, failed = 0;
  const existingCodes = new Set(listFlows().map(f => f.targetCode || f.sourceCode));
  for (const r of session.rows) {
    if (r.status === '失败' || r.status === '跳过') {
      failed++;
      continue;
    }
    if (acceptedRowNos.length && !acceptedRowNos.includes(r.rowNo)) {
      r.status = '跳过';
      skipped++;
      continue;
    }
    const perm = r.fields['权限'];
    const visibility = perm === '1' || perm === '共享' ? 1 : 0;
    insertFlow({
      sourceCode: r.fields['源编码'],
      sourceName: r.fields['源名称'],
      sourceId: r.fields['源流程 id'],
      targetCode: r.fields['目标编码'] || r.fields['源编码'],
      targetName: r.fields['目标名称'] || r.fields['源名称'] || r.fields['源编码'],
      targetFolder: r.fields['目标文件夹'] || '',
      visibility,
      remark: r.fields['描述'],
    });
    existingCodes.add(r.fields['目标编码'] || r.fields['源编码']);
    r.status = '已导入';
    imported++;
  }
  session.committed += imported;
  saveImportSession(session);
  return { imported, skipped, failed, rows: session.rows };
}

/** 错误报告导出 */
export async function exportImportErrors(sessionId: string, fmt: 'xlsx' | 'csv' | 'md') {
  const specs = importErrorsSpecs(sessionId);
  return exportTables(specs, '导入错误报告', fmt);
}
