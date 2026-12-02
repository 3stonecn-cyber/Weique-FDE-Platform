#!/usr/bin/env bash
# FDE 控制台启动脚本（带健康自检）
# 用法：./start.sh            启动（缺依赖/产物会自动安装与构建）
#       PORT=4780 ./start.sh  指定端口
#       DATA_DIR=... ./start.sh 指定数据目录
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-4780}"
DATA_DIR="${DATA_DIR:-$PWD/data}"
LOG_DIR="${LOG_DIR:-$PWD/logs}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-20}"

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "[错误] 需要 Node.js >= 22.5（node:sqlite），当前: $(node -v 2>/dev/null || echo 未安装)"; exit 1
fi

if [ ! -d node_modules ]; then echo "[setup] 安装依赖…"; npm install; fi
if [ ! -f dist/server/src/index.js ] || [ ! -f dist/client/index.html ]; then
  echo "[setup] 构建…"; npm run build
fi

mkdir -p "$DATA_DIR" "$LOG_DIR"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[错误] 端口 $PORT 已被占用，请先停止或换 PORT"; exit 1
fi

echo "[start] PORT=$PORT DATA_DIR=$DATA_DIR"
PORT="$PORT" DATA_DIR="$DATA_DIR" nohup node --disable-warning=ExperimentalWarning dist/server/src/index.js > "$LOG_DIR/server-$PORT.log" 2>&1 &
echo $! > "$LOG_DIR/server-$PORT.pid"

for i in $(seq 1 "$HEALTH_TIMEOUT"); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "[ok] 已启动：http://127.0.0.1:$PORT/  (pid $(cat "$LOG_DIR/server-$PORT.pid"))"
    exit 0
  fi
  sleep 1
done
echo "[失败] 健康检查超时（${HEALTH_TIMEOUT}s），日志：$LOG_DIR/server-$PORT.log"
tail -20 "$LOG_DIR/server-$PORT.log" || true
exit 1
