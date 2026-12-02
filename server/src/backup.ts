// 备份：SQLite 一致性快照 + data 目录 + 保留轮转；供脚本与进程内定时器共用
import { DatabaseSync } from 'node:sqlite';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface BackupResult {
  ok: boolean; dir?: string; dbBytes?: number; kept?: number; error?: string;
}

export function dataDirOf(root: string): string {
  return process.env.DATA_DIR || join(root, 'data');
}
export function backupRootOf(root: string): string {
  return process.env.BACKUP_DIR || join(root, 'backups');
}

/** 立刻执行一次备份 */
export function runBackup(opts?: { root?: string; keep?: number }): BackupResult {
  const root = opts?.root ?? process.cwd();
  const dataDir = dataDirOf(root);
  const outRoot = backupRootOf(root);
  const keep = Number(process.env.BACKUP_KEEP ?? opts?.keep ?? 14);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  const dbPath = join(dataDir, 'wmc.db');
  if (!existsSync(dbPath)) return { ok: false, error: `找不到数据库: ${dbPath}` };

  try {
    const outDir = join(outRoot, stamp);
    mkdirSync(outDir, { recursive: true });

    // 1) WAL checkpoint，避免 -wal 膨胀并保证快照完整
    try {
      const db = new DatabaseSync(dbPath);
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
      // 2) 一致性快照
      db.exec(`VACUUM INTO '${join(outDir, 'wmc.db').replace(/'/g, "''")}'`);
      db.close();
    } catch (e: any) {
      return { ok: false, error: `快照失败: ${e?.message ?? e}` };
    }

    // 3) 其余数据文件（排除 db 家族）
    for (const name of readdirSync(dataDir)) {
      if (name.startsWith('wmc.db')) continue;
      try { cpSync(join(dataDir, name), join(outDir, name), { recursive: true }); } catch { /* 单文件失败不阻断 */ }
    }

    // 4) 清理超期
    const dirs = readdirSync(outRoot).filter(d => /^\d{4}-\d{2}-\d{2}T/.test(d)).sort();
    while (dirs.length > keep) {
      const old = dirs.shift()!;
      try { rmSync(join(outRoot, old), { recursive: true, force: true }); } catch { /* ignore */ }
    }

    let dbBytes = 0;
    try { dbBytes = statSync(join(outDir, 'wmc.db')).size; } catch { /* ignore */ }
    return { ok: true, dir: outDir, dbBytes, kept: dirs.length };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

/** 列出备份 */
export function listBackups(root: string): Array<{ name: string; dir: string; at: string; dbBytes: number }> {
  const outRoot = backupRootOf(root);
  if (!existsSync(outRoot)) return [];
  return readdirSync(outRoot)
    .filter(d => /^\d{4}-\d{2}-\d{2}T/.test(d))
    .sort().reverse()
    .map(name => {
      const dir = join(outRoot, name);
      let dbBytes = 0;
      try { dbBytes = statSync(join(dir, 'wmc.db')).size; } catch { /* ignore */ }
      return { name, dir, at: name.replace('T', ' ').replace(/-(\d{2})-(\d{2})-(\d{2})$/, ':$1:$2'), dbBytes };
    });
}
