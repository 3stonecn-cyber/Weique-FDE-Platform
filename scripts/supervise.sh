#!/usr/bin/env bash
# 进程守护：崩溃自动拉起 + 日志按大小轮转（默认 20MB × 5 份）
set -u
NEW="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-4795}"
DATA_DIR="${DATA_DIR:-$NEW/data}"
LOG_DIR="${LOG_DIR:-$NEW/logs}"
MAX_MB="${LOG_MAX_MB:-20}"
KEEP="${LOG_KEEP:-5}"
INTERVAL="${RESTART_DELAY:-3}"

mkdir -p "$LOG_DIR" "$DATA_DIR"
LOG="$LOG_DIR/server-$PORT.log"

rotate() {
  [ -f "$LOG" ] || return 0
  local mb=$(( $(wc -c < "$LOG") / 1024 / 1024 ))
  if [ "$mb" -lt "$MAX_MB" ]; then return 0; fi
  for i in $(seq $((KEEP - 1)) -1 1); do
    [ -f "$LOG.$i" ] && mv -f "$LOG.$i" "$LOG.$((i + 1))"
  done
  mv -f "$LOG" "$LOG.1"
}

echo "[supervise] PORT=${PORT} DATA_DIR=${DATA_DIR} 崩溃自动重启，Ctrl+C 退出"
trap 'echo "[supervise] 收到停止信号"; kill "${child:-0}" 2>/dev/null; exit 0' INT TERM
while true; do
  rotate
  PORT="$PORT" DATA_DIR="$DATA_DIR" node --disable-warning=ExperimentalWarning \
    "$NEW/dist/server/src/index.js" >> "$LOG" 2>&1 &
  child=$!
  echo "[supervise] 启动 pid=${child} $(date '+%F %T')" | tee -a "$LOG"
  wait "$child"
  code=$?
  echo "[supervise] 进程退出 code=$code，${INTERVAL}s 后重启 $(date '+%F %T')" | tee -a "$LOG"
  sleep "$INTERVAL"
done
