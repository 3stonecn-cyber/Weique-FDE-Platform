// 本地密钥加密（AES-256-GCM），密钥文件放在数据目录，不落明文密码
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PASSWORD_MASK } from './constants';

let keyBuf: Buffer | null = null;
let dataDir = '';

export function initCrypto(dir: string) {
  dataDir = dir;
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, '.wmc.key');
  if (fs.existsSync(keyFile)) {
    keyBuf = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  } else {
    keyBuf = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, keyBuf.toString('hex'), { mode: 0o600 });
  }
}

export function encrypt(plain: string): string {
  if (!plain) return '';
  if (plain.startsWith('enc:')) return plain; // 已加密
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf!, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('base64')}`;
}

export function decrypt(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith('enc:')) return stored; // 兼容明文历史值（首次迁移）
  const [, ivHex, tagHex, dataB64] = stored.split(':');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf!, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function maskPassword(stored: string): string {
  return stored ? PASSWORD_MASK : '';
}

export function isMasked(v: string): boolean {
  return v === PASSWORD_MASK;
}

/** 密钥文件运维信息：路径/权限/大小/创建时间/指纹（指纹不含密钥内容，仅用于识别是哪一把） */
export function getKeyInfo(): {
  path: string; exists: boolean; mode: string | null; size: number | null;
  createdAt: string | null; algorithm: string; keyId: string | null;
} {
  const keyFile = path.join(dataDir, '.wmc.key');
  const base = { path: keyFile, exists: false, mode: null as string | null, size: null as number | null, createdAt: null as string | null, algorithm: 'AES-256-GCM', keyId: null as string | null };
  if (!keyFile || !fs.existsSync(keyFile)) return base;
  try {
    const st = fs.statSync(keyFile);
    const raw = fs.readFileSync(keyFile);
    return {
      ...base,
      exists: true,
      mode: (st.mode & 0o777).toString(8).padStart(3, '0'),
      size: st.size,
      createdAt: st.birthtime && st.birthtime.getTime() > 0 ? st.birthtime.toISOString() : null,
      // 指纹 = SHA-256(密钥文件) 前 12 位；用于确认备份/轮换前后是否为同一把密钥
      keyId: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12),
    };
  } catch {
    return base;
  }
}
