// 兼容入口：实际逻辑在 server/src/backup.ts（供服务内定时器共用）
import { register } from 'node:module';
console.log('[backup] 请使用 npm run backup（走 server/src/backup.ts 同一实现）');
