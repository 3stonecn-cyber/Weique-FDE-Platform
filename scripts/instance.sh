#!/usr/bin/env bash
# 多实例 / 多租户管理：每个实例 = 独立端口 + 独立数据目录 + 独立日志（租户间数据物理隔离）
# 用法：
#   ./scripts/instance.sh list
#   ./scripts/instance.sh start  <name> --port 4796 [--data /path] 
#   ./scripts/instance.sh stop   <name>
#   ./scripts/instance.sh status <name>
#   ./scripts/instance.sh logs   <name>
set -u
NEW="$(cd "$(dirname "$0")/.." && pwd)"
REG="$NEW/instances"
mkdir -p "$REG"

pidfile() { echo "$REG/$1.pid"; }
envfile() { echo "$REG/$1.env"; }
running() { local p; p=$(cat "$(pidfile "$1")" 2>/dev/null || true); [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }

cmd_start() {
  local name=$1 port=$2 data=$3
  if running "$name"; then echo "[instance] $name 已在运行（pid $(cat "$(pidfile "$name")")）"; return 0; fi
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then echo "[instance] 端口 $port 已被占用"; return 1; fi
  mkdir -p "$data" "$NEW/logs"
  printf 'PORT=%s\nDATA_DIR=%s\n' "$port" "$data" > "$(envfile "$name")"
  nohup env PORT="$port" DATA_DIR="$data" LOG_DIR="$NEW/logs/instances" ./scripts/supervise.sh \
    >> "$NEW/logs/instances-$name.out" 2>&1 &
  echo $! > "$(pidfile "$name")"
  sleep 5
  if curl -s -m 3 -o /dev/null "http://127.0.0.1:$port/api/health"; then
    echo "[instance] $name 已启动 -> http://127.0.0.1:${port}  data=${data}"
  else
    echo "[instance] $name 启动失败，查看 logs/instances-$name.out"; return 1
  fi
}

cmd_stop() {
  local name=$1 p
  p=$(cat "$(pidfile "$name")" 2>/dev/null || true)
  if [ -z "$p" ]; then echo "[instance] $name 未登记"; return 0; fi
  # 先停 node 子进程，再停守护循环
  pkill -P "$p" 2>/dev/null || true
  kill "$p" 2>/dev/null || true
  rm -f "$(pidfile "$name")"
  local port; port=$(sed -n 's/^PORT=//p' "$(envfile "$name")" 2>/dev/null)
  [ -n "$port" ] && { local np; np=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1); [ -n "$np" ] && kill "$np" 2>/dev/null; }
  echo "[instance] $name 已停止"
}

cmd_list() {
  printf "%-14s %-7s %-9s %-40s %s\n" NAME PORT STATUS DATA PID
  for f in "$REG"/*.env; do
    [ -e "$f" ] || continue
    local name port data pid st
    name=$(basename "$f" .env)
    port=$(sed -n 's/^PORT=//p' "$f"); data=$(sed -n 's/^DATA_DIR=//p' "$f")
    pid=$(cat "$(pidfile "$name")" 2>/dev/null || echo '-')
    if running "$name"; then st="running"; else st="stopped"; fi
    printf "%-14s %-7s %-9s %-40s %s\n" "$name" "$port" "$st" "$data" "$pid"
  done
}

case "${1:-list}" in
  start)  shift; cmd_start "${1:?name}" "${3:-4796}" "${5:-$NEW/data-$1}" ;;
  stop)   shift; cmd_stop "${1:?name}" ;;
  status) shift; if running "$1"; then echo "$1 running pid=$(cat "$(pidfile "$1")")"; else echo "$1 stopped"; fi ;;
  logs)   shift; tail -40 "$NEW/logs/instances-$1.out" 2>/dev/null ;;
  list|*) cmd_list ;;
esac
