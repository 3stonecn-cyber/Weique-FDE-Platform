// SSE 事件总线
import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(200);

export interface MigrationEvent {
  event: 'stage' | 'flow' | 'batch';
  migrationId?: number;
  flowId?: number;
  stage?: string;
  level?: string;
  message?: string;
  durationMs?: number | null;
  httpStatus?: number | null;
  bizCode?: number | null;
  requestSummary?: string | null;
  responsePreview?: string | null;
  status?: string;
  error?: string | null;
  total?: number;
  done?: number;
}

export function emitMigrationEvent(e: MigrationEvent) {
  bus.emit('migration', e);
}
